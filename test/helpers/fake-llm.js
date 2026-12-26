'use strict';

/**
 * Поддельный OpenAI-совместимый сервер для регрессионных тестов.
 * Слушает порт 0 (ОС выдаёт свободный), поэтому параллельные запуски не конфликтуют.
 *
 * Режим выбирается так:
 *   - по пути baseUrl: http://127.0.0.1:<port>/<path>/v1
 *       /nostream/v1  — запрос со stream: true получает 400 «stream is not supported»,
 *                       запрос без stream — обычный JSON
 *       /json/v1      — stream: true молча игнорируется, ответ — обычный JSON
 *       /stream/v1    — SSE (по умолчанию)
 *       /nousage/v1   — SSE без usage: провайдер «не умеет» считать токены
 *       /novision/v1  — 500 на любой запрос с картинкой, как llama.cpp без mmproj
 *       /nooptions/v1 — 400 на stream_options: старый сервер, стриминг работает
 *   - для SSE:
 *       системный промпт кота-суммаризатора («### TASK») — резюме SUMMARY_TEXT;
 *                           «сожми медленно» в истории — сначала пауза headerDelayMs
 *       последнее сообщение — результат инструмента (role: tool) — AFTER_TOOL_TEXT
 *     иначе по тексту последнего сообщения пользователя:
 *       содержит «запиши» — вызов write_file (требует подтверждения в режиме ask)
 *       содержит «посмотри» — вызов view_image для pic.png
 *       «вызови {"name": …, "input": …}» — вызов любого инструмента
 *       содержит «жди»    — пауза headerDelayMs до заголовков, потом обычный ответ
 *       содержит «долго»  — длинный поток (slowChunks кусков), для «Стоп»
 *       содержит «оборви» — несколько кусков и обрыв соединения
 *       содержит «зациклись» — рассуждение по кругу без конца (пока клиент не уйдёт);
 *                           «зациклись после текста» — то же, но сначала кусок ответа
 *       содержит «думай подробно» — LONG_REASONING (код, таблица, план), потом LONG_ANSWER
 *       иначе             — короткий ответ из STREAM_CHUNKS
 *
 * Паузы между кусками щедрые (сотни мс) и задаются параметрами, чтобы
 * проверки «пришло несколькими кусками в разные моменты» не флаковали.
 */

const http = require('node:http');

const STREAM_CHUNKS = ['Первый ', 'кусок, ', 'второй ', 'кусок, ', 'третий кусок.'];
const WHOLE_TEXT = 'Ответ целиком без стриминга.';
const AFTER_TOOL_TEXT = 'Продолжаю после инструмента.';
// usage «как у OpenAI»: вход с частью из кэша, выход. Приходит последним чанком
// с пустым choices — только если клиент попросил include_usage.
const USAGE = {
  prompt_tokens: 1200,
  completion_tokens: 34,
  total_tokens: 1234,
  prompt_tokens_details: { cached_tokens: 900 },
};
const SUMMARY_TEXT = ['### TASK', 'Проверка сжатия', '### DONE', '—', '### FILES', '—', '### DECISIONS', '—', '### TODO', '—'].join('\n');
const VIEW_CALL = { name: 'view_image', arguments: JSON.stringify({ path: 'pic.png' }) };
const WRITE_CALL = { name: 'write_file', arguments: JSON.stringify({ path: 'denied.txt', content: 'не должно появиться' }) };

// Обычное долгое рассуждение: похожие, но разные строки — код, INSERT, таблица, проверка шагов.
const LONG_REASONING = [
  'Сначала прикину таблицу.\n| n | n² | чётность |\n|---|---|---|\n',
  ...Array.from({ length: 120 }, (_, i) => `| ${i} | ${i * i} | ${i % 2 ? 'нечётное' : 'чётное'} |\n`),
  'Теперь скрипт.\n```sql\n',
  ...Array.from({ length: 80 }, (_, i) => `INSERT INTO users (id, name, email, created_at) VALUES (${i}, 'user${i}', 'user${i}@example.com', '2026-12-19');\n`),
  '```\nПроверю по шагам.\n',
  ...Array.from({ length: 80 }, (_, i) => `Шаг ${i + 1}: сравниваю элемент ${i * 7 % 31} с опорным ${i * 5 % 23}, меняю местами и перехожу к следующему элементу массива.\n`),
  // Тот же черновик кода трижды: перечитывание — ещё не зацикливание.
  ...Array(3).fill('```js\nfor (let i = 0; i < rows.length; i++) {\n  if (!rows[i]) continue;\n  total += rows[i].sum;\n}\nreturn total;\n```\nПроверим ещё раз.\n'),
];
// В самом ответе повтор законен: его могли попросить.
const LONG_ANSWER = 'одна и та же строка\n'.repeat(400);

const sse = (o) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (content) => sse({ choices: [{ index: 0, delta: { content } }] });
const thought = (reasoning_content) => sse({ choices: [{ index: 0, delta: { reasoning_content } }] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function lastUserText(payload) {
  const users = (payload.messages || []).filter((m) => m.role === 'user');
  const last = users[users.length - 1];
  return typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content || '');
}

/**
 * @param {object} [opts]
 * @param {number} [opts.chunkDelayMs=300] пауза между кусками обычного ответа
 * @param {number} [opts.slowChunks=60]    сколько кусков в длинном ответе
 * @param {number} [opts.slowDelayMs=300]  пауза между кусками длинного ответа
 * @param {number} [opts.cutAfter=3]       сколько кусков до обрыва соединения
 * @param {number} [opts.headerDelayMs=1500] пауза до заголовков в режиме «жди»
 */
function startFakeLlm(opts = {}) {
  const chunkDelayMs = opts.chunkDelayMs ?? 300;
  const slowChunks = opts.slowChunks ?? 60;
  const slowDelayMs = opts.slowDelayMs ?? 300;
  const cutAfter = opts.cutAfter ?? 3;
  const headerDelayMs = opts.headerDelayMs ?? 1500;
  const requests = [];
  let loopsClosed = 0; // сколько бесконечных рассуждений клиент оборвал сам
  // Список моделей (GET /v1/models, как у Ollama) — для проверки профиля при выборе.
  const models = opts.models ?? ['model-ok'];
  const modelListRequests = [];

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const mode = req.url.split('/')[1];
    if (req.method === 'GET' && /\/models\/?$/.test(req.url)) {
      modelListRequests.push({ mode, authorization: req.headers.authorization ?? null });
      if (mode === 'nomodels') {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'not found' } }));
      }
      if (mode === 'badkey') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
    }
    // Панель сервера (server-stats.js) спрашивает по таймеру: это не запрос к модели.
    if (req.method === 'GET' && /\/metrics$/.test(req.url)) {
      res.writeHead(404);
      return res.end();
    }
    const payload = JSON.parse(body || '{}');
    // Для проверок картинок: порядок ролей и data-URL всех image_url в запросе.
    const msgsIn = payload.messages || [];
    const images = msgsIn.flatMap((m) => (Array.isArray(m.content) ? m.content : []).filter((c) => c.type === 'image_url').map((c) => c.image_url.url));
    requests.push({
      mode,
      // Заголовок ключа: для профиля без ключа его не должно быть вовсе.
      authorization: req.headers.authorization ?? null,
      model: payload.model,
      maxTokens: payload.max_tokens ?? null, // резерв под ответ (бюджет профиля)
      stream: !!payload.stream,
      streamOptions: payload.stream_options ?? null,
      text: lastUserText(payload),
      system: String(msgsIn.find((m) => m.role === 'system')?.content || ''),
      roles: msgsIn.map((m) => m.role),
      images,
    });

    // Поведение по имени модели (тесты устойчивости):
    //   model-silent — не отвечает вовсе, пока клиент не оборвёт соединение;
    //   model-429    — всегда «перегружено».
    if (payload.model === 'model-silent') {
      req.on('close', () => res.destroy());
      return;
    }
    if (payload.model === 'model-429') {
      res.writeHead(429, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Too Many Requests' } }));
    }
    // Как Ollama, когда модель не скачана.
    if (payload.model === 'model-404') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'model "model-404" not found, try pulling it first' } }));
    }

    const withUsage = mode !== 'nousage' && mode !== 'nooptions'; // без usage: проверка прочерка
    const whole = () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: WHOLE_TEXT }, finish_reason: 'stop' }],
          ...(withUsage ? { usage: USAGE } : {}),
        })
      );
    };

    if (mode === 'nostream') {
      if (payload.stream) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'stream is not supported by this model' } }));
      }
      return whole();
    }
    // Некоторые OpenAI-совместимые серверы (старый vLLM, шлюзы) не знают
    // stream_options и отвечают 400. Стриминг при этом работает.
    if (mode === 'nooptions' && payload.stream_options) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'unknown parameter: stream_options' } }));
    }
    if (mode === 'novision' && images.length) {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj' } }));
    }
    if (mode === 'json') return whole();

    const text = lastUserText(payload);
    if (String(msgsIn[0]?.content).includes('### TASK')) {
      if (/сожми медленно/.test(text)) await sleep(headerDelayMs);
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(delta(SUMMARY_TEXT));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
      return res.end('data: [DONE]\n\n');
    }
    // «жди» — сервер молчит до заголовков: «Стоп» попадает в ожидание fetch().
    if (/жди/.test(text)) await sleep(headerDelayMs);
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // Клиент мог уйти (Стоп) — дальше не пишем.
    const alive = () => !res.destroyed && !res.writableEnded;
    const msgs = payload.messages || [];
    const done = () => {
      // Как настоящий API: расход приходит последним чанком, с пустым choices.
      if (withUsage) res.write(sse({ choices: [], usage: USAGE }));
      res.write('data: [DONE]\n\n');
      res.end();
    };

    // Защита от метаний: «упрямо» — всегда вызывать падающий инструмент,
    // «кругами» — всегда один и тот же успешный вызов (даже после результата).
    if (/упрямо|кругами/.test(text)) {
      const fn = /упрямо/.test(text)
        ? { name: 'view_image', arguments: JSON.stringify({ path: 'нет-такой.png' }) }
        : { name: 'list_dir', arguments: JSON.stringify({ path: '.' }) };
      const id = 'call_loop_' + msgs.length;
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: fn }] } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
      return done();
    }
    // После результата инструмента (в том числе отказа) модель продолжает ход текстом.
    if (msgs[msgs.length - 1]?.role === 'tool') {
      res.write(delta(AFTER_TOOL_TEXT));
      return done();
    }
    // «зациклись» — рассуждение по кругу: без защиты кончилось бы только тайм-аутом теста.
    if (/зациклись/.test(text)) {
      if (/после текста/.test(text)) res.write(delta('Начало ответа.'));
      res.write(thought('Нужно найти файл настроек и поправить порт.\n'));
      while (alive()) {
        res.write(thought('Хм, подождите. Проверим ещё раз: порт указан '));
        res.write(thought('в настройках, значит, ответ верный.\n'));
        await sleep(1);
      }
      loopsClosed += 1;
      return;
    }
    if (/думай подробно/.test(text)) {
      for (const c of LONG_REASONING) res.write(thought(c));
      res.write(delta(LONG_ANSWER));
      return done();
    }
    // «обрежь» — view_image с region: правая половина crop.png 40×30;
    // «обрежь за краем» — region за пределами картинки (ожидается ошибка).
    if (/обрежь/.test(text)) {
      const region = /за краем/.test(text) ? [500, 500, 10, 10] : [20, 0, 20, 30];
      const fn = { name: 'view_image', arguments: JSON.stringify({ path: 'crop.png', region }) };
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_crop', type: 'function', function: fn }] } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
      return done();
    }
    // «упрись в предел» — текст обрывается на finish_reason length;
    // «упрись в предел файлом» — то же посреди write_file (аргументы не дописаны).
    if (/упрись в предел/.test(text) && msgs[msgs.length - 1]?.role !== 'tool') {
      res.write(delta('Начало длинного ответа, который '));
      if (/файлом/.test(text)) {
        const fn = { name: 'write_file', arguments: '{"path":"half.txt","content":"полови' };
        res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_cut', type: 'function', function: fn }] } }] }));
      }
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }));
      return done();
    }
    // «долгая команда» — run_command на полминуты: окно закрывают, пока она идёт.
    if (/долгая команда/.test(text)) {
      const command = process.platform === 'win32' ? 'ping -n 30 127.0.0.1' : 'sleep 30';
      const fn = { name: 'run_command', arguments: JSON.stringify({ command }) };
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_long', type: 'function', function: fn }] } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
      return done();
    }
    // «вызови {"name": …, "input": {…}}» — любой вызов инструмента (тесты правил доступа).
    const custom = text.match(/вызови (\{[\s\S]*\})\s*$/);
    if (custom) {
      const { name, input } = JSON.parse(custom[1]);
      const fn = { name, arguments: JSON.stringify(input || {}) };
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_custom_' + msgs.length, type: 'function', function: fn }] } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
      return done();
    }
    if (/посмотри/.test(text)) {
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_view', type: 'function', function: VIEW_CALL }] } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
      return done();
    }
    if (/запиши/.test(text)) {
      res.write(sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_write', type: 'function', function: WRITE_CALL }] } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
      return done();
    }
    if (/оборви/.test(text)) {
      for (let i = 0; i < cutAfter && alive(); i++) {
        res.write(delta(`часть${i + 1} `));
        await sleep(chunkDelayMs);
      }
      return res.socket.destroy();
    }
    if (/долго/.test(text)) {
      for (let i = 0; i < slowChunks && alive(); i++) {
        res.write(delta(`слово${i + 1} `));
        await sleep(slowDelayMs);
      }
    } else {
      for (const c of STREAM_CHUNKS) {
        if (!alive()) break;
        res.write(delta(c));
        await sleep(chunkDelayMs);
      }
    }
    if (alive()) done();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        url: (mode = 'stream') => `http://127.0.0.1:${port}/${mode}/v1`,
        requests,
        modelListRequests,
        loopsClosed: () => loopsClosed,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

module.exports = { startFakeLlm, STREAM_CHUNKS, WHOLE_TEXT, AFTER_TOOL_TEXT, USAGE, LONG_REASONING, LONG_ANSWER };
