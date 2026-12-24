'use strict';

/** Сводка дня: часы, незаконченные чаты разных видов (новые и старые журналы), итог хода в журнале. Всё — во временной папке. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-brief-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');
const { SESSIONS_DIR, ensureHome } = require('../src/core/config');
const { Session } = require('../src/core/session');
const { Agent } = require('../src/core/agent');
const { unfinishedChats } = require('../src/core/brief');
const { t, LANGS } = require('../src/i18n/i18n');
const { cleanSettings } = require('../src/core/settings');
const BriefDay = require('../src/renderer/brief-day');
const { startFakeLlm } = require('./helpers/fake-llm');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.stack}`);
  }
}

const NOW = Date.now();
const HOUR = 3600000;
const say = (role, ...blocks) => ({ kind: 'message', message: { role, blocks: blocks.map((b) => (typeof b === 'string' ? { type: 'text', text: b } : b)) } });
const turn = (outcome) => ({ kind: 'turn', outcome });
const call = { type: 'tool_use', id: 'c1', name: 'read_file', input: {} };
const result = { type: 'tool_result', id: 'c1', content: 'ок' };

/** Журнал: записи entries, последняя — ago мс назад. */
function journal(id, entries, { ago = HOUR, tail = '' } = {}) {
  const ts = NOW - ago;
  const file = path.join(SESSIONS_DIR, `${id}.jsonl`);
  fs.writeFileSync(file, entries.map((entry) => `${JSON.stringify({ ts, entry })}\n`).join('') + tail);
  fs.utimesSync(file, ts / 1000, ts / 1000);
}
const clear = () => fs.readdirSync(SESSIONS_DIR).forEach((f) => fs.rmSync(path.join(SESSIONS_DIR, f)));
const reasons = async (opts) => Object.fromEntries((await unfinishedChats({ now: NOW, limit: 50, ...opts })).map((c) => [c.id, c.reason]));

async function main() {
  ensureHome();

  await check('часы: раз в день, смена даты в полночь, приветствие по времени', () => {
    const at = (s) => new Date(s);
    assert.strictEqual(BriefDay.due(null, at('2026-12-25T09:00')), true);
    const seen = BriefDay.key(at('2026-12-25T09:00'));
    assert.strictEqual(seen, '2026-12-25');
    assert.strictEqual(BriefDay.due(seen, at('2026-12-25T23:59:59')), false);
    assert.strictEqual(BriefDay.due(seen, at('2026-12-26T00:00')), true);
    assert.strictEqual(BriefDay.due(BriefDay.key(at('2026-12-31T23:00')), at('2027-01-01T00:01')), true);
    const hello = (h) => BriefDay.hello(at(`2026-12-25T${h}`));
    assert.deepStrictEqual(['04:59', '05:00', '11:59', '12:00', '17:59', '18:00', '23:30'].map(hello), ['Добрый вечер!', 'Доброе утро!', 'Доброе утро!', 'Добрый день!', 'Добрый день!', 'Добрый вечер!', 'Добрый вечер!']);
  });

  await check('итог хода в журнале: каждый вид; обычный завершённый чат — не в списке', async () => {
    clear();
    const ask = say('user', 'вопрос');
    for (const o of ['stopped', 'error', 'guard', 'length', 'ask']) journal(o, [ask, say('assistant', 'часть'), turn(o)]);
    journal('done', [ask, say('assistant', 'ответ'), turn('done')]);
    journal('question', [ask, say('assistant', 'Готово. Сделать ещё что-нибудь?'), turn('done')]);
    journal('fixed', [ask, say('assistant', 'часть'), turn('error'), ask, say('assistant', 'ответ'), turn('done')]);
    journal('killed', [ask, say('assistant', 'ответ'), turn('done'), ask]); // программу сняли посреди второго хода
    journal('renamed', [ask, say('assistant', 'часть'), turn('stopped'), { kind: 'meta', meta: { name: 'Имя', source: 'manual' } }, { kind: 'summary', summary: {} }, { kind: 'background', background: {} }]);
    journal('quoted', [ask, say('assistant', 'Пометка выглядит так:\n\n[прервано пользователем]'), turn('done')]);
    journal('empty', [{ kind: 'meta', meta: { name: 'x' } }]);
    assert.deepStrictEqual(await reasons(), { stopped: 'stopped', error: 'error', guard: 'guard', length: 'length', ask: 'ask', killed: 'cut', renamed: 'stopped' });
  });

  await check('старые журналы без итога: вид последнего сообщения и пометка на трёх языках', async () => {
    clear();
    const ask = say('user', 'вопрос');
    journal('done', [ask, say('assistant', 'ответ')]);
    journal('list', [ask, say('assistant', 'Список:\n\n[1, 2, 3]')]);
    journal('noreply', [ask]);
    journal('tool', [ask, say('assistant', 'смотрю', call)]);
    journal('results', [ask, say('assistant', call), say('user', result)]);
    journal('torn', [ask], { tail: '{"ts":1,"entry":{"kind":"mess' });
    const want = { noreply: 'cut', tool: 'cut', results: 'cut', torn: 'cut' };
    for (const lang of LANGS) {
      const notes = {
        stopped: `[${t(lang, 'прервано пользователем')}]`,
        error: `[${t(lang, 'прервано: {error}', { error: 'socket\nhang up' })}]`,
        length: `[${t(lang, 'ответ обрезан: достигнут предел длины ответа')}]`,
        guard: t(lang, '[Остановлено защитой от метаний: {reason}]', { reason: 'круг' }),
      };
      for (const [reason, note] of Object.entries(notes)) {
        journal(`${lang}-${reason}`, [ask, say('assistant', `часть ответа\n\n${note}`)]);
        want[`${lang}-${reason}`] = reason;
      }
      journal(`${lang}-closed`, [ask, say('assistant', `[${t(lang, 'прервано: окно закрыто')}]`)]);
      want[`${lang}-closed`] = 'stopped';
    }
    assert.deepStrictEqual(await reasons(), want);
  });

  await check('последние три, свежие первыми; открытый чат, старше недели и удалённая папка — нет; чей чат', async () => {
    clear();
    const chat = (name, agent) => [say('user', name), { kind: 'meta', meta: { name, ...(agent && { agent }) } }, turn('stopped')];
    for (let i = 1; i <= 5; i++) journal(`c${i}`, chat(`чат ${i}`, i === 2 && 'a-two'), { ago: i * HOUR });
    journal('old', chat('старый'), { ago: 8 * 24 * HOUR });
    // Переименовали сегодня, а разговор старый: файл свежий, чат — нет.
    fs.utimesSync(path.join(SESSIONS_DIR, 'old.jsonl'), NOW / 1000, NOW / 1000);
    const list = await unfinishedChats({ now: NOW, skip: 'c1' });
    assert.deepStrictEqual(list.map((c) => [c.id, c.name, c.agent]), [['c2', 'чат 2', 'a-two'], ['c3', 'чат 3', null], ['c4', 'чат 4', null]]);
    assert.deepStrictEqual(await unfinishedChats({ dir: path.join(TMP, 'нет') }), []);
  });

  await check('длинная последняя строка читается целиком, кириллица на стыке не мешает', async () => {
    clear();
    const big = { ...result, content: 'ж'.repeat(400000) };
    journal('big', [say('user', 'вопрос'), say('assistant', call), say('user', big)]);
    journal('big-done', [say('user', big), say('assistant', 'щ'.repeat(200001)), turn('done')]);
    assert.deepStrictEqual(await reasons(), { big: 'cut' });
  });

  await check('много чатов: 1500 журналов по 200 КБ — быстро, целиком не читаются', async () => {
    clear();
    const pad = say('assistant', 'x'.repeat(200000));
    for (let i = 0; i < 1500; i++) journal(`m${i}`, [say('user', 'в'), pad, turn('done')], { ago: HOUR + i * 1000 });
    const from = performance.now();
    assert.deepStrictEqual(await unfinishedChats({ now: NOW }), []);
    const took = performance.now() - from;
    console.log(`     ${Math.round(took)} мс`);
    assert.ok(took < 5000, `${took} мс`);
    clear();
  });

  await check('агент сам пишет итог хода: готово, ошибка, обрезан, «Стоп», окно закрыто на вопросе', async () => {
    const work = path.join(TMP, 'work');
    fs.mkdirSync(work, { recursive: true });
    const run = async (text, { ask, during } = {}) => {
      const fake = await startFakeLlm({ chunkDelayMs: 5 });
      const session = new Session();
      const config = { provider: 'openai', model: 'model-ok', baseUrl: fake.url('stream'), apiKey: 'x', workdir: work, permissionMode: 'ask', maxTokens: 500, retryDelayMs: 1, fallbackModels: [], memory: false };
      let agent;
      agent = new Agent({ config, session, emit: (ev) => during?.(ev, agent), askPermission: ask && (() => ask(agent)) });
      await agent.send(text);
      await fake.close?.();
      const { entries } = Session.load(session.id);
      return { last: entries.filter((e) => ['message', 'turn'].includes(e.entry.kind)).pop().entry, id: session.id };
    };
    assert.deepStrictEqual((await run('привет')).last, turn('done'));
    let once = false;
    const cut = await run('упрись в предел');
    assert.deepStrictEqual(cut.last, turn('length'));
    const stop = await run('привет', { during: (ev, a) => ev.type === 'assistant_text' && !once && (once = true) && a.abort() });
    assert.deepStrictEqual(stop.last, turn('stopped'));
    const closed = await run('вызови {"name":"run_command","input":{"command":"echo 1"}}', { ask: async (a) => (a.shutdown(), false) });
    assert.deepStrictEqual(closed.last, turn('ask'));
    const list = await reasons();
    assert.strictEqual(list[stop.id], 'stopped');
    assert.strictEqual(list[closed.id], 'ask');
    assert.strictEqual(list[cut.id], 'length');
    assert.strictEqual(Object.keys(list).length, 3);
    const s = new Session();
    const broken = new Agent({ config: { provider: 'openai', model: 'm', baseUrl: 'http://127.0.0.1:9', apiKey: 'x', workdir: work, permissionMode: 'ask', retryDelayMs: 1, fallbackModels: [], memory: false }, session: s, emit: () => {} });
    await broken.send('привет');
    assert.strictEqual((await reasons())[s.id], 'error');
  });

  await check('настройка: по умолчанию включена, выключается', () => {
    assert.strictEqual(require('../src/core/config').DEFAULTS.brief, true);
    assert.strictEqual(cleanSettings({ brief: false }).brief, false);
    assert.strictEqual(cleanSettings({ brief: 'x' }).brief, true);
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nсводка дня: провалено ${failed}` : '\nсводка дня: всё прошло');
  process.exit(failed ? 1 : 0);
}

main();
