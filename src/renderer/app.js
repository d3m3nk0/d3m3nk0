'use strict';

/* UI-слой. Никакой логики агента здесь нет: только отрисовка событий. */

const $ = (id) => document.getElementById(id);
const transcript = $('transcript');
const permissionArea = $('permission-area');
const input = $('input');
const sendBtn = $('send');
const stopBtn = $('stop');
const hint = $('hint');

let currentAssistant = null;
const toolCards = new Map();
let busy = false;

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

/* ------------------------------- язык окна ------------------------------- */

// Перевод: src/i18n (window.I18N). tr('русский текст', { переменные }).
const tr = (ru, vars) => window.I18N.tr(ru, vars);

// Статичный текст разметки: запоминаем русские оригиналы один раз и при смене
// языка переводим их заново. Динамические части перерисовываются отдельно.
const STATIC_TEXT = [];
(function collectStatic() {
  const cyr = /[А-Яа-яЁё]/;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest('#transcript, #sessions, #permission-area, script, style')) continue;
    const ru = n.nodeValue.trim();
    if (ru && cyr.test(ru)) STATIC_TEXT.push({ node: n, ru, raw: n.nodeValue });
  }
  // Подсказки этих двух бейджей окно задаёт само (модель с адресом, путь).
  for (const node of document.querySelectorAll('[placeholder], [title], [aria-label]')) {
    if (node.id === 'model-badge' || node.id === 'mode-badge' || node.id === 'workdir-badge') continue;
    for (const attr of ['placeholder', 'title', 'aria-label']) {
      const ru = node.getAttribute(attr);
      if (ru && cyr.test(ru)) STATIC_TEXT.push({ node, attr, ru });
    }
  }
})();

function translateStatic() {
  for (const item of STATIC_TEXT) {
    if (item.attr) item.node.setAttribute(item.attr, tr(item.ru));
    else item.node.nodeValue = item.raw.replace(item.ru, tr(item.ru));
  }
  document.documentElement.lang = window.I18N.getLang();
}

const langSwitch = $('lang-switch');

/**
 * Применить язык окна: статичный текст переводится сразу. Возвращает true,
 * если язык сменился (тогда вызывающий перерисовывает динамические части).
 */
function applyLanguage(lang) {
  const before = window.I18N.getLang();
  const now = window.I18N.setLang(lang);
  langSwitch.value = now;
  const first = !document.documentElement.dataset.langReady;
  document.documentElement.dataset.langReady = '1';
  if (now === before && !first) return false;
  translateStatic();
  return now !== before;
}

const scrollDown = () => {
  transcript.scrollTop = transcript.scrollHeight;
};

// Поле ввода растёт вместе с текстом и отнимает место у чата: если был виден конец
// разговора, он остаётся виден. Само изменение высоты события scroll не даёт.
let atEnd = true;
transcript.addEventListener('scroll', () => {
  atEnd = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
});
new ResizeObserver(() => atEnd && scrollDown()).observe(document.querySelector('.composer'));

function addUser(text) {
  leaveStart();
  // Служебный список вложений видит только модель: в чате — миниатюры и карточки.
  const view = window.AttachView.parseAttachments(text);
  const node = el('div', 'msg user');
  node.append(el('div', 'msg-text', view.text));
  if (view.items.length) node.append(window.AttachView.renderAttachmentsView(view.items, attachHooks));
  rawText.set(node, view.text);
  attachmentsOf.set(node, view.items);
  sentText.set(node, text);
  transcript.append(node);
  messageTools(node, 'user');
  scrollDown();
}

const attachmentsOf = new WeakMap(); // пузырь пользователя -> его вложения
const sentText = new WeakMap(); // пузырь пользователя -> текст, ушедший модели (со списком вложений)

async function revealAttachment(a) {
  const res = await window.d3.revealAttachment(a.rel);
  if (!res.ok) addError(tr('Не удалось открыть: {error}', { error: res.error }));
}

/**
 * Картинка крупно поверх окна: клик мимо, ✕ или Esc закрывают.
 * view, reveal, fail — откуда её брать и куда писать об ошибке (библиотека даёт свои).
 */
async function openImage(a, from, { view = () => window.d3.viewAttachment(a.rel, true), reveal = () => revealAttachment(a), fail = addError } = {}) {
  const res = await view();
  if (!res.ok) return fail(tr('Не удалось открыть: {error}', { error: res.error }));
  const box = $('lightbox');
  if (box.open) return;
  $('lightbox-img').src = res.data;
  $('lightbox-img').alt = a.name;
  $('lightbox-name').textContent = a.name;
  $('lightbox-reveal').onclick = reveal;
  box.onclose = () => {
    $('lightbox-img').removeAttribute('src');
    from?.focus();
  };
  box.showModal();
}
$('lightbox-close').onclick = () => $('lightbox').close();
$('lightbox').onclick = (e) => {
  if (e.target === $('lightbox')) $('lightbox').close();
};

const attachHooks = { tr, thumb: (a) => window.d3.viewAttachment(a.rel), openImage, reveal: revealAttachment };

function addInfo(text) {
  transcript.append(el('div', 'msg info', text));
  scrollDown();
}

window.StartScreen.say = addInfo; // заставка (splash.js) закрыта — о сервере расскажет чат
window.StartScreen.modelChosen = () => refreshConfig(); // на заставке выбрали модель — обновить шапку

function addError(text) {
  transcript.append(el('div', 'msg error', text));
  scrollDown();
}

/* ------------------------- ответы модели в Markdown ------------------------ */

const mdHooks = { openLink: (url) => window.d3.openExternal(url) };
const rawText = new WeakMap(); // пузырь ответа -> его исходный текст
const pendingRender = new Set();
let renderQueued = false;

/** Перерисовать пузырь из rawText. Во время стриминга — не чаще раза за кадр. */
function renderAssistant(node, now = false) {
  if (now) {
    pendingRender.delete(node);
    window.Markdown.renderMarkdownInto(node, rawText.get(node) || '', mdHooks);
    return;
  }
  pendingRender.add(node);
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    for (const n of pendingRender) window.Markdown.renderMarkdownInto(n, rawText.get(n) || '', mdHooks);
    pendingRender.clear();
    scrollDown();
  });
}

function addAssistant(text, usage) {
  const node = el('div', 'msg assistant md');
  rawText.set(node, text);
  renderAssistant(node, true);
  transcript.append(node);
  // Готовый текст (история) — сразу с кнопками, даже если расход не записан.
  if (text) messageTools(node, 'assistant');
  // Строка расхода — отдельным узлом после ответа: сама карточка перерисовывается
  // при стриме, и всё, что внутри неё, стёрлось бы.
  if (usage !== undefined) addUsage(node, usage);
  return node;
}

/** «токены: ↑ 1 234 · ↓ 567 · кэш 900»; без usage от провайдера — прочерк. */
function usageText(u) {
  if (!u) return tr('токены: —');
  const parts = [`↑ ${fmt(u.input)}`, `↓ ${fmt(u.output)}`];
  if (u.cacheRead) parts.push(tr('кэш {n}', { n: fmt(u.cacheRead) }));
  if (u.cacheWrite) parts.push(tr('в кэш {n}', { n: fmt(u.cacheWrite) }));
  return tr('токены: {parts}', { parts: parts.join(' · ') });
}

/* ------------------------ кнопки под сообщением ------------------------- */

const toolRows = new WeakMap(); // пузырь -> строка кнопок под ним

function toolButton(icon, label, onclick) {
  const b = el('button', 'msg-tool');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(window.StartScreen.icon(icon));
  b.onclick = () => onclick(b);
  return b;
}

/** Скопировать исходный текст сообщения; у ответа — Markdown, как прислала модель. */
async function copyMessage(node, button) {
  let ok = true;
  try {
    await navigator.clipboard.writeText(rawText.get(node) || '');
  } catch {
    ok = false;
  }
  const label = button.title;
  const note = tr(ok ? 'Скопировано' : 'Не вышло');
  button.classList.add(ok ? 'done' : 'failed');
  button.replaceChildren(window.StartScreen.icon(ok ? 'check' : 'warn'));
  button.title = note;
  button.setAttribute('aria-label', note);
  button.disabled = true;
  setTimeout(() => {
    button.classList.remove('done', 'failed');
    button.replaceChildren(window.StartScreen.icon('copy'));
    button.title = label;
    button.setAttribute('aria-label', label);
    button.disabled = false;
  }, 1500);
}

/** Прошлое сообщение — в поле ввода, к уже набранному: черновик не теряется. */
function reuseMessage(text, items = []) {
  for (const a of items) if (!pending.some((p) => p.rel === a.rel)) pending.push({ ...a, note: tr(window.AttachView.NOTES[a.kind]) });
  if (items.length) renderAttachments();
  const draft = input.value.trimEnd();
  input.value = draft ? `${draft}\n\n${text}` : text;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/**
 * Строка кнопок под сообщением: отдельный узел, потому что карточка ответа
 * при стриме перерисовывается целиком. Повторный вызов вернёт ту же строку.
 */
function messageTools(node, role) {
  let row = toolRows.get(node);
  if (row) return row;
  row = el('div', `msg-tools ${role}`);
  row.append(toolButton('copy', tr('Копировать сообщение'), (b) => copyMessage(node, b)));
  if (role === 'assistant') row.append(toolButton('speaker', tr('Прочитать вслух'), (b) => toggleSpeak(node, b)));
  if (role === 'user') row.append(toolButton('pencil', tr('Вставить в поле ввода'), () => reuseMessage(rawText.get(node) || '', attachmentsOf.get(node))));
  toolRows.set(node, row);
  node.after(row);
  return row;
}

/**
 * «Повторить ответ» — одна на чат, в конце последнего хода: в строке кнопок
 * ответа, а если ход кончился ошибкой или «Стопом» — отдельной строкой с подписью.
 * Пока агент работает, кнопки нет.
 */
function placeRetry() {
  const old = transcript.querySelector('.msg-retry');
  (old?.closest('.retry-row') || old)?.remove();
  if (busy || !transcript.querySelector('.msg.user')) return;
  const button = toolButton('retry', tr('Повторить ответ'), retryLast);
  button.classList.add('msg-retry');
  let row = transcript.lastElementChild;
  if (!row.matches('.msg-tools.assistant')) {
    row = el('div', 'msg-tools assistant retry-row');
    button.append(el('span', null, tr('Повторить ответ')));
    transcript.append(row);
  }
  row.append(button);
}

/** То же сообщение с теми же вложениями — новым ходом; история остаётся целой. */
function retryLast() {
  const last = [...transcript.querySelectorAll('.msg.user')].at(-1);
  if (!busy && last) submit(sentText.get(last));
}

function addUsage(afterNode, usage) {
  const meta = el('span', 'msg-meta', usageText(usage));
  meta.title =
    tr('Вход — история, правила и схемы инструментов; выход — ответ модели; кэш — часть входа, прочитанная из кэша провайдера (дешевле обычного входа).');
  const atBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
  messageTools(afterNode, 'assistant').append(meta);
  // Строка токенов — последняя в ответе: докрутить, чтобы её не закрывал кот над полем ввода.
  if (atBottom) scrollDown();
  return meta;
}

function ensureAssistant() {
  if (!currentAssistant) {
    currentAssistant = addAssistant('');
  }
  return currentAssistant;
}

function endAssistant() {
  // Прерванный ответ («Стоп», обрыв) остаётся без строки расхода, но копировать его можно.
  if (currentAssistant && rawText.get(currentAssistant)) messageTools(currentAssistant, 'assistant');
  currentAssistant = null;
}

/* ----------------------- рассуждение и вызовы инструментов --------------------- */

let currentReasoning = null; // тело открытого блока «Рассуждение» текущего шага
const pendingTools = new Map(); // id вызова -> строка «Вызываю инструмент…»

/** Блок «Рассуждение» шага: свёрнут по умолчанию, текст дописывается по мере прихода. */
function ensureReasoning() {
  if (!currentReasoning) {
    const box = el('details', 'reasoning');
    box.append(el('summary', null, tr('Рассуждение')));
    currentReasoning = el('div', 'reasoning-body', '');
    box.append(currentReasoning);
    transcript.append(box);
  }
  return currentReasoning;
}

function endReasoning() {
  currentReasoning = null;
}

function addPendingTool(id, name) {
  const line = el('div', 'msg pending-tool', tr('▸ Вызываю инструмент: {name}…', { name }));
  line.dataset.name = name;
  pendingTools.set(id, line);
  transcript.append(line);
  scrollDown();
}

/** Убрать строку ожидания: по id, а если провайдер сменил id — по имени. */
function removePendingTool(id, name) {
  let key = pendingTools.has(id) ? id : null;
  if (!key) for (const [k, line] of pendingTools) if (line.dataset.name === name) { key = k; break; }
  if (key == null) return;
  pendingTools.get(key).remove();
  pendingTools.delete(key);
}

function clearPendingTools() {
  for (const line of pendingTools.values()) line.remove();
  pendingTools.clear();
}

/* ---------------------------- строка состояния ---------------------------- */

// Что сейчас делает агент. Фаза меняется по последнему событию, таймер тикает
// раз в секунду, чтобы тишина не выглядела как зависание.
let phase = null; // { text, since }
let phaseTimer = null;

function renderPhase() {
  if (!phase) {
    hint.textContent = '';
    return;
  }
  const sec = Math.floor((Date.now() - phase.since) / 1000);
  hint.textContent = sec >= 1 ? tr('{text} {sec} с', { text: phase.text, sec }) : phase.text;
}

function setPhase(text) {
  if (!text) {
    phase = null;
    clearInterval(phaseTimer);
    phaseTimer = null;
  } else {
    if (phase?.text !== text) phase = { text, since: Date.now() };
    if (!phaseTimer) phaseTimer = setInterval(renderPhase, 1000);
  }
  renderPhase();
}

// Значок инструмента в шапке карточки.
const TOOL_ICONS = {
  read_file: '📄',
  write_file: '📝',
  edit_file: '✏️',
  list_dir: '📁',
  glob_search: '🗂️',
  grep_search: '🔍',
  run_command: '⌨️',
  read_pdf: '📕',
  view_image: '🖼️',
  memory: '🧠',
  todo: '⏰',
  web_search: '🌐',
  web_read: '🌐',
  skill_read: '🎓',
  skill_save: '🎓',
  security_scan: '🛡️',
  security_known: '🛡️',
  file_check: '🛡️',
  network_check: '🛡️',
  reverse_open: '🛡️',
};

/** Главный аргумент вызова одной строкой: путь, команда или шаблон поиска. */
function toolArg(name, input = {}) {
  if (!input || typeof input !== 'object') return '';
  if (name === 'run_command') return String(input.command ?? '');
  if (name === 'glob_search' || name === 'grep_search') return [input.pattern, input.path].filter(Boolean).join('  ·  ');
  if (name === 'todo') return [input.action, input.text, ...[input.id, input.ids].flat().filter(Boolean).map((id) => `№${id}`)].filter(Boolean).join('  ·  ');
  if (name === 'web_read') return [input.url, input.part > 1 && tr('часть {n}', { n: input.part })].filter(Boolean).join('  ·  ');
  if (name === 'security_scan') return Array.isArray(input.sections) ? input.sections.join(', ') : '';
  if (name === 'security_known') return [input.action, ...(Array.isArray(input.ids) ? input.ids : [])].join(' ');
  if (input.path != null) return String(input.path);
  const first = Object.values(input).find((v) => typeof v === 'string');
  return first ? first.slice(0, 120) : '';
}

/** «0,4 с» / «850 мс» — сколько шёл вызов. */
function toolTime(ms) {
  if (ms < 1000) return tr('{n} мс', { n: Math.max(1, Math.round(ms)) });
  return tr('{n} с', { n: (ms / 1000).toLocaleString(window.I18N.getLang(), { maximumFractionDigits: 1 }) });
}

/**
 * Изменения файла строками: общее начало и конец — контекст, середина —
 * удалённое (-) и добавленное (+). Для write_file всё содержимое — «+».
 */
function diffLines(before, after, context = 2) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const rows = [];
  for (const line of a.slice(Math.max(0, head - context), head)) rows.push([' ', line]);
  for (const line of a.slice(head, a.length - tail)) rows.push(['-', line]);
  for (const line of b.slice(head, b.length - tail)) rows.push(['+', line]);
  for (const line of a.slice(a.length - tail, a.length - tail + context)) rows.push([' ', line]);
  return rows;
}

const DIFF_MAX_ROWS = 400;

/** Тело правки файла как diff или null, если вызов — не правка. */
function diffView(name, input) {
  let rows;
  if (name === 'edit_file' && typeof input?.old_string === 'string') rows = diffLines(input.old_string, input.new_string, 1);
  else if (name === 'write_file' && typeof input?.content === 'string') rows = input.content.split('\n').map((l) => ['+', l]);
  else return null;
  const box = el('div', 'diff');
  for (const [sign, line] of rows.slice(0, DIFF_MAX_ROWS)) {
    const row = el('div', `diff-row ${sign === '+' ? 'add' : sign === '-' ? 'del' : 'ctx'}`);
    row.append(el('span', 'diff-sign', sign), el('span', 'diff-text', line || ' '));
    box.append(row);
  }
  if (rows.length > DIFF_MAX_ROWS) box.append(el('div', 'diff-more', tr('… и ещё {n} строк', { n: rows.length - DIFF_MAX_ROWS })));
  return box;
}

function setToolOpen(c, open) {
  c.card.classList.toggle('open', open);
  c.head.setAttribute('aria-expanded', String(open));
}

function addToolCard(id, name, input) {
  const card = el('div', 'tool running');
  card.dataset.id = id;
  card.dataset.tool = name;
  if ((name === 'edit_file' || name === 'write_file') && input?.path) card.dataset.file = String(input.path);

  // Шапка — одна строка: значок, имя, главный аргумент, время, статус.
  // Клик раскрывает аргументы и вывод; ошибка раскрывается сама.
  const head = el('button', 'tool-head');
  head.type = 'button';
  head.append(el('span', 'tool-icon', TOOL_ICONS[name] || (name.startsWith('mcp__') ? '🧩' : '🔧')));
  head.append(el('span', 'tool-name', name));
  const arg = toolArg(name, input);
  if (arg) {
    const a = el('span', 'tool-arg', arg);
    a.title = arg;
    head.append(a);
  }
  const time = el('span', 'tool-time', '');
  const status = el('span', 'tool-status', tr('выполняется…'));
  head.append(time, status, el('span', 'tool-chev', '›'));
  card.append(head);

  const body = el('div', 'tool-body');
  const diff = diffView(name, input);
  if (diff) {
    body.append(el('div', 'tool-label', tr('изменения')), diff);
  } else if (input && Object.keys(input).length) {
    body.append(el('pre', 'tool-input', JSON.stringify(input, null, 2)));
  }
  body.append(el('div', 'tool-label', tr('вывод')));
  const out = el('pre', 'tool-output', '');
  body.append(out);
  card.append(body);

  const c = { card, head, status, out, body, time, started: Date.now(), hasDiff: !!diff };
  head.onclick = () => setToolOpen(c, !card.classList.contains('open'));
  setToolOpen(c, false);
  transcript.append(card);
  toolCards.set(id, c);
  scrollDown();
}

/* ------------------------------ откат правок ------------------------------ */

/**
 * Кнопка возврата. После нажатия она же отменяет возврат: main отвечает номерами
 * записей о нём, и следующий щелчок возвращает уже их.
 */
function undoButton(selector, label, title) {
  const b = el('button', 'undo-edit', label);
  b.type = 'button';
  b.title = title;
  let next = selector;
  let undone = false;
  b.onclick = async () => {
    b.disabled = true;
    const res = await window.d3.undoEdits(next).catch((e) => ({ ok: false, error: e.message }));
    b.disabled = false;
    if (res.cancelled) return;
    if (!res.ok) return addError(tr('Не удалось вернуть: {error}', { error: res.error }));
    for (const f of res.failed) addError(tr('Не удалось вернуть: {error}', { error: `${f.file} — ${f.error}` }));
    if (!res.done.length) {
      if (!res.failed.length) addInfo(tr(res.same ? 'Возвращать нечего: файлы уже такие' : 'Сохранённых копий больше нет: они хранятся 30 дней'));
      return;
    }
    next = { ids: res.done.map((f) => f.id) };
    undone = !undone;
    b.textContent = undone ? tr('Отменить возврат') : label;
    const names = res.done.map((f) => `${f.file.split(/[\\/]/).pop()}${f.removed ? ` (${tr('файла больше нет')})` : ''}`);
    addInfo(tr(undone ? 'Возвращено как было: {files}' : 'Возврат отменён: {files}', { files: names.join(', ') }));
  };
  return b;
}

/** Под каждым ответом, где менялись файлы, — кнопка на все его правки сразу. */
function placeUndo() {
  const turns = [];
  for (const n of transcript.children) {
    if (n.matches('.msg.user') || !turns.length) turns.push([]);
    turns.at(-1).push(n);
  }
  for (const nodes of turns) {
    if (nodes.some((n) => n.querySelector('.undo-turn'))) continue;
    const cards = nodes.flatMap((n) => (n.matches('.tool') ? [n] : [...n.querySelectorAll('.tool')])).filter((c) => c.dataset.turn);
    if (!cards.length) continue;
    const files = new Set(cards.map((c) => c.dataset.file)).size;
    const b = undoButton(
      { turn: cards[0].dataset.turn },
      tr('Вернуть файлы как было: {n}', { n: files }),
      tr('Вернёт файлы к виду до этого ответа. Изменения, сделанные командами и плагинами, не возвращаются.'),
    );
    b.classList.add('undo-turn');
    let row = nodes.findLast((n) => n.matches('.msg-tools.assistant'));
    if (!row) {
      row = el('div', 'msg-tools assistant retry-row');
      nodes.at(-1).after(row);
    }
    row.append(b);
  }
}

function updateToolCard(id, ok, output, image, { live = true, edit = null } = {}) {
  const c = toolCards.get(id);
  if (!c) return;
  if (edit) {
    c.card.dataset.turn = edit.turn;
    const row = el('div', 'undo-row');
    row.append(undoButton({ ids: [edit.id] }, tr('Вернуть как было'), tr('Вернёт файл к виду до этой правки')));
    c.body.append(row);
  }
  c.card.classList.remove('running');
  c.card.classList.add(ok ? 'ok' : 'err');
  c.status.textContent = ok ? tr('готово') : tr('ошибка');
  c.status.classList.add(ok ? 'ok' : 'err');
  // Время — только для вызова, который шёл у нас на глазах (не из истории).
  if (live) c.time.textContent = toolTime(Date.now() - c.started);
  c.out.textContent = output || tr('(пусто)');
  // Раскрыто: ошибка — чтобы видеть причину, правка файла — чтобы видеть diff.
  setToolOpen(c, !ok || c.hasDiff);
  // view_image: показать, что именно увидела модель. В старых сессиях
  // данных картинки нет (в журнал она не пишется) — только подпись.
  if (image) {
    if (image.data && /^image\/(png|jpeg|gif|webp)$/.test(image.media_type)) {
      const img = el('img', 'tool-image');
      img.alt = image.path || tr('картинка');
      img.src = `data:${image.media_type};base64,${image.data}`;
      img.onclick = () => img.classList.toggle('big');
      img.title = tr('Клик — крупнее');
      c.card.insertBefore(img, c.body); // картинка видна и в свёрнутой карточке
    } else {
      c.card.insertBefore(el('div', 'tool-image-note', `🖼 ${tr('{path} (в истории не хранится)', { path: image.path || tr('картинка') })}`), c.body);
    }
  }
  scrollDown();
}

/**
 * Принять правила проекта (agent.permissions.json): показываем по-человечески,
 * что файл разрешает без вопроса, чтобы «да» было осознанным.
 */
function showRulesTrust(req) {
  const box = el('div', 'perm');
  box.append(el('div', 'perm-title', tr('Принять правила проекта?')));
  box.append(el('div', 'perm-reason', tr('Этот проект ({file}) разрешает агенту без вопроса:', { file: req.name })));
  const list = el('ul', 'perm-list');
  for (const line of req.input?.allow || []) list.append(el('li', null, line));
  box.append(list);
  // allow для интерпретаторов не действует: показываем отдельно, а не как разрешённое.
  const ignored = req.input?.ignored || [];
  if (ignored.length) {
    box.append(el('div', 'perm-reason', tr('Не действует: интерпретаторы и оболочки (python, node, powershell…) спрашивают всегда, правило их не разрешает:')));
    const ign = el('ul', 'perm-list');
    for (const line of ignored) ign.append(el('li', null, line));
    box.append(ign);
  }
  box.append(el('div', 'perm-reason', tr('Запреты (deny) и вопросы (ask) из файла действуют и без принятия. Изменится файл — спрошу снова.')));
  const actions = el('div', 'perm-actions');
  const no = el('button', 'ghost', tr('Не принимать'));
  const yes = el('button', null, tr('Принять'));
  no.onclick = () => {
    window.d3.replyPermission(req.id, false);
    box.remove();
  };
  yes.onclick = () => {
    window.d3.replyPermission(req.id, true);
    box.remove();
  };
  actions.append(no, yes);
  box.append(actions);
  permissionArea.append(box);
  scrollDown();
}

/** Что покажет карточка. Память и скилл — текстом: в JSON переносы строк нечитаемы. */
function permissionText({ name, input = {} }) {
  if (name === 'memory') {
    const file = input.target === 'user' ? 'USER.md' : 'MEMORY.md';
    return [file, input.old && `− ${input.old}`, input.action !== 'remove' && `+ ${input.text ?? ''}`].filter(Boolean).join('\n');
  }
  if (name === 'web_search') return String(input.query ?? '');
  if (name === 'web_read') return String(input.url ?? '');
  if (name === 'skill_save') return `${input.name}\n${input.description}\n\n${input.content}`;
  return JSON.stringify(input, null, 2);
}

/** Пояснение простыми словами. Его пишет код (command-risks.js), а не модель. */
function permissionExplain({ items, more }) {
  const box = el('div', 'perm-explain');
  for (const { what, risk, undo } of items) {
    const item = el('div', 'perm-explain-item');
    for (const [label, text] of [[tr('Что сделает:'), what], [tr('Чем грозит:'), risk], [tr('Можно вернуть:'), undo]]) {
      const line = el('div');
      line.append(el('b', null, label), ` ${text}`);
      item.append(line);
    }
    box.append(item);
  }
  if (more) box.append(el('div', 'perm-explain-more', tr('… и ещё действий: {n}', { n: more })));
  return box;
}

function showPermission(req) {
  if (req.kind === 'rules_trust') return showRulesTrust(req);
  const box = el('div', 'perm');
  const cloud = req.kind === 'history_cloud'; // не вызов инструмента: показывать нечего, кроме причины
  box.append(el('div', 'perm-title', cloud ? tr('Отправить историю в облако?') : tr('Запрос доступа: {name}', { name: req.name })));
  // Почему спрашиваем вопреки режиму: правило проекта, путь наружу, опасное.
  if (req.explain) box.append(permissionExplain(req.explain));
  if (req.reason) box.append(el('div', 'perm-reason', req.reason));
  if (!cloud) box.append(el('pre', null, permissionText(req)));

  const actions = el('div', 'perm-actions');
  const deny = el('button', 'ghost', tr('Отклонить'));
  const allow = el('button', null, tr('Разрешить'));
  actions.append(deny);
  // «Разрешать всегда» предлагается не всегда: команда со склейкой (&, |, >…)
  // спрашивает каждый раз — правило на неё не создаётся.
  if (req.always) {
    const always = el('button', 'ghost', tr('Разрешать всегда: {rule}', { rule: req.always }));
    always.title = tr('Такие вызовы больше не будут спрашивать. Отменить — Настройки → Работа и доступ');
    always.onclick = () => {
      window.d3.replyPermission(req.id, true, true);
      box.remove();
    };
    actions.append(always);
  }
  actions.append(allow);
  box.append(actions);

  deny.onclick = () => {
    window.d3.replyPermission(req.id, false);
    box.remove();
  };
  allow.onclick = () => {
    window.d3.replyPermission(req.id, true);
    box.remove();
  };

  permissionArea.append(box);
  scrollDown();
}

/** Пустое состояние: без него первый экран — просто пустая область. */
/* ---------------------------- стартовый экран ---------------------------- */

// Пока в сессии нет сообщений, по центру — кот, чипы папки и режима и поле
// ввода, за ними — анимированный фон. Первое сообщение возвращает обычный вид.
const startBg = window.StartScreen.startBackground($('start-bg'), $('snow-cap'), document.querySelector('.composer'));
const MODE_TEXT = {
  ask: 'Правки файлов и команды спрашивают подтверждение (режим ask).',
  'allow-edits': 'Правки файлов без спроса; замена файла целиком, команды и MCP — с подтверждением (режим allow-edits).',
  yolo: 'Агент ничего не спрашивает (режим yolo). Осторожно.',
};

function folderName(dir) {
  const parts = String(dir || '').split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || String(dir || '—');
}

// Чипы зависят от настроек: обновляются и при их смене, пока экран открыт.
/**
 * «Плохой кот»: у модели убраны отказы, и окно показывает это целиком — красный оттенок
 * и рожки у кота (style.css, data-cat). Метка внизу говорит, включён ли «Осторожный режим».
 */
function showBadCat(cur) {
  const bad = !!cur.uncensored;
  const careful = !!cur.cautious?.active;
  if (bad) document.documentElement.dataset.cat = 'bad';
  else delete document.documentElement.dataset.cat;
  const badge = $('cautious-badge');
  badge.hidden = !bad && !careful;
  badge.classList.toggle('off', bad && !careful);
  badge.textContent = !bad ? tr('Осторожно') : careful ? tr('Плохой кот · осторожный режим') : tr('Плохой кот · осторожный режим выключен');
  badge.title = careful
    ? tr('Осторожный режим: модель без отказов. Команды спрашивают каждый раз, ваши файлы — один раз за чат, yolo закрыт.')
    : tr('У модели убраны отказы, а «Осторожный режим» выключен. Включить — «Настройки → Профили провайдеров».');
}

function updateStartChips() {
  const box = transcript.querySelector('.start-chips');
  if (!box) return;
  const cur = currentConfig?.live || currentConfig || {};
  transcript.querySelector('.start h3').textContent = cur.uncensored ? tr('Что натворим?') : tr('Чем займёмся?');
  transcript.querySelector('.start-sub').textContent = cur.uncensored
    ? tr('С вами «плохой кот» — модель без отказов. Важные и чужие файлы лучше открывать на обычной.')
    : tr('Опишите задачу — агент сам прочитает нужные файлы и покажет, что делает.');
  const dir = cur.workdir || currentConfig?.workdir || '';
  const mode = shownMode();
  const chip = (icon, text, title, tab) => {
    const b = el('button', 'start-chip');
    b.type = 'button';
    b.title = title;
    b.append(window.StartScreen.icon(icon, 'start-chip-icon'), el('span', 'start-chip-text', text));
    b.onclick = () => openSettings(tab);
    return b;
  };
  box.replaceChildren(
    chip('folder', folderName(dir), `${tr('Рабочая папка')}: ${dir}`, 'work'),
    chip({ yolo: 'warn', 'allow-edits': 'edit' }[mode] || 'shield', mode, tr(MODE_TEXT[mode] || MODE_TEXT.ask), 'work'),
  );
}

function showEmptyState() {
  if (transcript.querySelector('.empty')) return;
  // init() асинхронный: если пользователь успел отправить сообщение раньше,
  // стартовый экран дорисовался бы под ним.
  if (transcript.querySelector('.msg.user, .msg.assistant')) return;
  const box = el('div', 'empty start');
  box.append(window.LiveCat.create('start-cat'));
  box.append(el('h3'), el('p', 'start-sub')); // текст зависит от модели: updateStartChips
  box.append(el('div', 'start-chips'));
  transcript.append(box);
  updateStartChips();
  document.body.classList.add('starting');
  syncBackground();
  syncBrief(); // brief.js
}

// Что кот чувствует (cat-state.js). Работу и вопросы сообщает syncAgentCard, итог хода — событие idle.
const catState = window.CatState.create();
window.LiveCat.watch(catState);

// Кот-спутник: в чатах сидит на краю поля ввода и всегда на виду; хвостом
// машет быстрее, пока агент работает (body.busy). На стартовом экране спрятан —
// там большой кот, и при первом сообщении он «перепрыгивает» на своё место.
const companion = el('div', 'companion clickable');
companion.setAttribute('role', 'button');
companion.tabIndex = 0;
companion.append(window.LiveCat.create('companion-cat'));
document.querySelector('main > footer').prepend(companion);

/* ---------------- кот помнит сессию: панель резюме (кот-суммаризатор) ---------------- */

function setCompanionLabel(info) {
  const label = tr('Что я помню о сессии');
  companion.title = label;
  companion.setAttribute('aria-label', label);
  companion.classList.toggle('remembers', !!info?.covered);
  companion.classList.toggle('thinking', !!info?.running);
}

function memoryMetaText(info) {
  if (!info?.covered) {
    return tr('Пока ничего не сжато: разговор целиком помещается в контекст. Резюме появится, когда история займёт {n}% бюджета.', { n: info?.threshold || 70 });
  }
  const when = new Date(info.at).toLocaleString(window.I18N.locale());
  const parts = [tr('Сжато сообщений: {n}', { n: info.covered }), tr('обновлено: {when}', { when })];
  if (info.edited) parts.push(tr('правлено вручную'));
  if (info.running) parts.push(tr('сейчас обновляю…'));
  const bg = info.background;
  if (bg && (bg.free.requests || bg.paid.requests)) {
    parts.push(tr('фоновые запросы: бесплатно {free}, платно {paid}', { free: bg.free.requests, paid: bg.paid.requests }));
  }
  return parts.join(' · ');
}

function renderMemory(info) {
  setCompanionLabel(info);
  $('memory-meta').textContent = memoryMetaText(info);
  $('memory-text').value = info?.text || '';
  $('memory-text').disabled = !info?.covered;
  $('memory-save').disabled = !info?.covered;
  $('memory-error').hidden = true;
}

async function openMemory() {
  renderMemory(await window.d3.memory());
  $('memory-dialog').showModal();
}

companion.addEventListener('click', openMemory);
companion.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openMemory();
  }
});

$('memory-save').onclick = async () => {
  const res = await window.d3.saveMemory($('memory-text').value);
  if (!res.ok) {
    $('memory-error').textContent = res.error;
    $('memory-error').hidden = false;
    return;
  }
  renderMemory(res.info);
  $('memory-meta').textContent += ` · ${tr('правка сохранена')}`;
};

window.d3.memory().then(setCompanionLabel).catch(() => setCompanionLabel(null));

function leaveStart() {
  const big = transcript.querySelector('.start-cat');
  const from = big?.getBoundingClientRect();
  transcript.querySelector('.empty')?.remove();
  dropBrief(); // brief.js
  document.body.classList.remove('starting');
  syncBackground();
  if (!from?.width || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // FLIP: кот стартует с места большого кота и долетает до поля ввода.
  const to = companion.getBoundingClientRect();
  if (!to.width) return;
  const scale = from.width / to.width;
  companion.animate(
    [
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${scale})`, offset: 0 },
      { transform: `translate(${(from.left - to.left) * 0.45}px, ${(from.top - to.top) * 0.45 - 60}px) scale(${(scale + 1) / 2})`, offset: 0.55 },
      { transform: 'none', offset: 1 },
    ],
    { duration: 650, easing: 'cubic-bezier(.3,.7,.4,1)' },
  );
}

// Фон рисуется, только когда он виден: настройка «Звёздный фон» (Look, data-bg).
function syncBackground() {
  const mode = document.documentElement.dataset.bg || 'chats';
  const on = !document.body.classList.contains('on-page') && (mode === 'chats' || (mode === 'start' && document.body.classList.contains('starting')));
  if (on) startBg.start();
  else startBg.stop();
}
new MutationObserver(syncBackground).observe(document.documentElement, { attributes: true, attributeFilter: ['data-bg'] });

/* ------------------------- контекст в строке состояния ------------------------ */

// Сколько окна модели займёт следующий запрос: полоска и процент справа внизу.
// Обновляется после каждого хода и при смене сессии; подробно — «Использование».
async function refreshContext() {
  const box = $('ctx-status');
  let u;
  try {
    u = await window.d3.usage();
  } catch {
    return;
  }
  if (!u?.budget) {
    box.hidden = true;
    return;
  }
  const share = Math.min(100, Math.round((u.contextTokens / u.budget) * 100));
  $('ctx-fill').style.width = `${share}%`;
  box.classList.toggle('high', share >= 80);
  $('ctx-text').textContent = tr('контекст {share}%', { share });
  box.title = `${tr('Контекст следующего запроса: ~{used} из {budget} токенов', { used: fmt(u.contextTokens), budget: fmt(u.budget) })}\n${tr('Клик — что его занимает')}`;
  box.hidden = false;
  return u;
}

const CTX_PARTS = {
  system: 'Инструкция агента',
  rules: 'Правила проекта',
  tools: 'Встроенные инструменты',
  mcp: 'Плагины (MCP)',
  memory: 'Память о вас',
  skills: 'Список скиллов',
  summary: 'Резюме старой части чата',
  history: 'Сообщения чата',
};
const ctxBtn = $('ctx-status');
const ctxMenu = $('ctx-menu');

/** Клик по полоске: из чего состоит следующий запрос. */
async function setContextMenu(open) {
  ctxMenu.hidden = true;
  ctxBtn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  const u = await refreshContext();
  if (!u) return;
  const bar = el('div', 'ctx-bar');
  const list = el('div', 'ctx-list');
  const row = (key, name, tokens, detail) => {
    const r = el('div', 'ctx-row');
    r.dataset.part = key;
    const text = el('span', 'ctx-name', name);
    if (detail) text.append(el('span', 'pane-note', detail));
    r.append(el('i', `ctx-dot p-${key}`), text, el('span', 'ctx-num', fmt(tokens)));
    list.append(r);
  };
  for (const p of u.contextParts) {
    const seg = el('i', `p-${p.key}`);
    seg.style.width = `${(p.tokens / u.budget) * 100}%`;
    bar.append(seg);
    row(p.key, tr(CTX_PARTS[p.key]), p.tokens, p.detail);
  }
  row('reserve', tr('Место под ответ'), u.reserve);
  row('free', tr('Свободно'), Math.max(0, u.budget - u.contextTokens - u.reserve));
  const compact = el('button', 'ghost', tr('Сжать разговор сейчас'));
  compact.type = 'button';
  compact.id = 'ctx-compact';
  compact.title = tr('То же, что команда /compact: старая часть чата — в резюме, последний ход — дословно');
  compact.disabled = busy;
  compact.onclick = () => {
    setContextMenu(false);
    compactChat();
  };
  ctxMenu.replaceChildren(
    el('div', 'pop-head', tr('~{used} из {budget} токенов ({share}%)', { used: fmt(u.contextTokens), budget: fmt(u.budget), share: Math.round((u.contextTokens / u.budget) * 100) })),
    bar,
    list,
    el('div', 'pane-note', tr('Когда занято {n}%, старая часть чата сжимается в резюме. Числа — оценка.', { n: u.threshold })),
    compact,
  );
  ctxMenu.hidden = false;
}

ctxBtn.onclick = () => setContextMenu(ctxMenu.hidden);

let chatEpoch = 0; // растёт при смене чата: голос, начатый в одном, не отправится в другой

function renderHistory(messages) {
  chatEpoch++;
  closeFind();
  queuePaused = queue.length > 0; // очередь писали для другого чата
  renderQueue();
  stopTalk(); // сказанное для одного чата не должно уйти в другой
  window.Voice.stopSpeaking();
  refreshContext();
  leaveStart();
  transcript.replaceChildren();
  toolCards.clear();
  pendingTools.clear();
  currentAssistant = null; // пузырь ушёл вместе с прежней лентой
  endReasoning();
  if (!messages.length) {
    showEmptyState();
    return;
  }
  // Результат — в сообщении сразу после вызова. По всему чату искать нельзя: сервер без
  // своих id даёт «call_0» каждому ходу (providers.js).
  const resultOf = (at, id) => messages[at + 1]?.blocks?.find((b) => b.type === 'tool_result' && b.id === id);
  for (const [at, m] of messages.entries()) {
    for (const b of m.blocks || []) {
      if (b.type === 'text' && b.text.trim()) {
        if (b.note) continue; // пометка для модели о возвращённых файлах
        if (m.role === 'user') {
          foldWork(transcript); // прошлый ход закончен
          addUser(b.text);
        } else addAssistant(b.text, m.usage);
      } else if (b.type === 'tool_use') {
        addToolCard(b.id, b.name, b.input);
        const res = resultOf(at, b.id);
        if (res) updateToolCard(b.id, !res.is_error, res.content, res.image, { live: false, edit: messages[at + 1].edits?.[b.id] });
      }
    }
  }
  if (!busy) foldWork(transcript);
  if (!busy) placeUndo();
  placeRetry();
  scrollDown();
  window.d3.memory().then(setCompanionLabel).catch(() => {});
}

/* ------------------------------ настройки -------------------------------- */

let currentConfig = null;

// Правила «Разрешать всегда» в настройках: правятся крестиком, сохраняются по «Сохранить».
let alwaysDraft = [];

function renderAlways() {
  const list = $('always-list');
  list.replaceChildren();
  if (!alwaysDraft.length) {
    list.append(el('div', 'pane-note', tr('Пока ничего: агент спрашивает про каждую команду.')));
    return;
  }
  alwaysDraft.forEach((r, i) => {
    const row = el('div', 'plugin');
    const text = el('div', 'plugin-text');
    text.append(el('div', 'plugin-name', r.tool === 'run_command' ? r.program : r.tool));
    text.append(el('div', 'plugin-sub', tr(r.tool === 'run_command' ? 'команда без вопроса' : 'инструмент без вопроса')));
    const del = el('button', 'ghost icon-btn', '✕');
    del.type = 'button';
    del.title = tr('Снова спрашивать');
    del.setAttribute('aria-label', tr('Убрать правило {rule}', { rule: r.program || r.tool }));
    del.onclick = () => {
      alwaysDraft.splice(i, 1);
      renderAlways();
      renderDirty();
    };
    row.append(text, del);
    list.append(row);
  });
}

/* ------------------- режим доступа в строке состояния ------------------- */

const modeBtn = $('mode-badge');
const modeMenu = $('mode-menu');

/** Действующий доступ: в «Защитнике» — ask, что бы ни было выбрано; где yolo закрыт — allow-edits. */
function shownMode() {
  if (currentConfig?.live?.defender) return 'ask';
  const mode = currentConfig?.permissionMode || 'ask';
  return mode === 'yolo' && currentConfig?.live?.cautious?.noYolo ? 'allow-edits' : mode;
}

function renderMode(mode) {
  modeBtn.textContent = mode;
  modeBtn.dataset.mode = mode;
  modeBtn.title = `${tr('Режим доступа')}\n${tr(MODE_TEXT[mode] || MODE_TEXT.ask)}`;
}

async function chooseMode(mode) {
  const res = await window.d3.setMode(mode);
  if (!res.ok) return addError(res.error);
  await refreshConfig();
}

function setModeMenu(open) {
  if (open && currentConfig?.live?.defender) return addInfo(tr('В режиме «Защитник» доступ всегда ask. Выключите режим, чтобы выбрать другой.'));
  modeMenu.hidden = !open;
  modeBtn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  modeMenu.replaceChildren(...Object.keys(MODE_TEXT).map((mode) => {
    const on = mode === shownMode();
    const item = el('button', 'pop-item mode-item');
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(on));
    item.dataset.mode = mode;
    const text = el('span');
    text.append(el('b', null, mode), el('span', 'pane-note', tr(MODE_TEXT[mode])));
    item.append(text, el('span', null, on ? '✓' : ''));
    item.onclick = () => {
      setModeMenu(false);
      if (!on) chooseMode(mode);
    };
    return item;
  }));
  // Узкое окно: меню не уходит за правый край.
  modeMenu.style.left = '0';
  modeMenu.style.left = `${Math.min(0, window.innerWidth - 12 - modeMenu.getBoundingClientRect().right)}px`;
  (modeMenu.querySelector('[aria-checked="true"]') || modeMenu.firstChild).focus();
}

modeBtn.onclick = () => setModeMenu(modeMenu.hidden);

$('mcp-badge').onclick = () => openSettings('plugins');
let newVersion = null; // есть на GitHub, но ещё не поставлена
$('sb-version').onclick = () => (newVersion ? checkUpdate() : showAbout());

// Всплывающие меню строки состояния и поля ввода: клик мимо и Esc закрывают.
document.addEventListener('click', (e) => {
  if (!modeMenu.hidden && !e.target.closest('.mode-wrap')) setModeMenu(false);
  if (!ctxMenu.hidden && !e.target.closest('.ctx-wrap')) setContextMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modeMenu.hidden) {
    setModeMenu(false);
    modeBtn.focus();
  }
  if (e.key === 'Escape' && !ctxMenu.hidden) {
    setContextMenu(false);
    ctxBtn.focus();
  }
});

let mcpToolsKnown = false;

/** Рабочая папка сменилась: приложенное, но не отправленное агент открыл бы только в прежней. */
async function carryAttachments() {
  for (const a of [...pending, ...queue.flatMap((m) => m.items)]) {
    if (!a.abs) continue; // из старого сообщения: известен только путь внутри той папки
    const res = await window.d3.attachFile(a.abs);
    if (res.ok) Object.assign(a, res);
  }
  renderAttachments();
}

async function refreshConfig() {
  const cfg = await window.d3.getConfig();
  const before = currentConfig?.live?.workdir;
  currentConfig = cfg;
  if (before && dirKey(before) !== dirKey(cfg.live?.workdir)) await carryAttachments();
  // Язык — первым: ниже тексты уже на нём.
  const langChanged = applyLanguage(cfg.language);
  // Шапка — по действующим настройкам: активный профиль поверх «Модель и ключ».
  const cur = cfg.live || cfg;
  $('model-badge').textContent = `${cur.profile || cur.provider} · ${cur.model}`;
  $('model-badge').title = `${tr('Сменить модель')}${cur.baseUrl ? `\n${cur.baseUrl}` : ''}`;
  const note = $('model-profile-note');
  note.hidden = !cur.profile;
  note.textContent = cur.profile
    ? tr('Сейчас активен профиль «{profile}». Поля ниже используются, когда в «Профилях провайдеров» выбрано «Без профиля».', { profile: cur.profile })
    : '';
  // В режиме создателя агент работает в копии d3m3nk0 — это видно в шапке.
  const workdir = cur.workdir || cfg.workdir;
  $('workdir-badge').textContent = cur.creator ? `${tr('Создатель')} · ${workdir}` : workdir;
  $('workdir-badge').title = cur.creator ? tr('Режим создателя: агент правит копию d3m3nk0 в {dir}', { dir: workdir }) : workdir;
  $('workdir-badge').classList.toggle('creator', !!cur.creator);
  renderMode(shownMode());
  showBadCat(cur);
  syncAgentCard();
  updateStartChips();
  // Переключатель в шапке и рамка окна: режим видно всегда, не только в настройках.
  for (const mode of ['creator', 'defender']) {
    $(`${mode}-toggle`).classList.toggle('on', !!cur[mode]);
    $(`${mode}-toggle`).setAttribute('aria-checked', String(!!cur[mode]));
    document.body.classList.toggle(mode, !!cur[mode]);
  }
  // Пока MCP не прислал статус, показываем число серверов; потом — число
  // инструментов, и повторное открытие настроек его не затирает.
  if (!mcpToolsKnown) $('mcp-badge').textContent = `MCP: ${Object.keys(cfg.mcpServers || {}).length}`;

  fillSettings(cfg); // settings.js
  if (langChanged) await rerenderForLanguage();
}

/** После смены языка: перерисовать то, что окно строит само (чат, списки, меню). */
async function rerenderForLanguage() {
  syncAgentCard();
  await refreshSessions();
  await refreshProfile();
  const brief = keepBrief(); // brief.js
  if (!busy) renderHistory(await window.d3.history());
  brief();
  if ($('memory-dialog').open) renderMemory(await window.d3.memory());
  await refreshPage(); // pages.js
  if ($('settings').open) {
    renderLook();
    renderVoice();
    if (!$('settings').querySelector('[data-pane="plugins"]').hidden) renderPlugins();
  }
}

langSwitch.onchange = async () => {
  if (busy) return;
  await window.d3.setConfig({ language: langSwitch.value });
  await refreshConfig();
  addInfo(tr('Язык: {name}', { name: window.I18N.LANG_NAMES[window.I18N.getLang()] }));
};

// Режим создателя одним кликом. Папки копии ещё нет — открываем раздел
// настроек, где её указывают (там же подсказана найденная песочница).
$('creator-toggle').onclick = async () => {
  if (busy) {
    addInfo(tr('Режим создателя переключается, когда агент не занят.'));
    return;
  }
  const turnOn = !currentConfig?.live?.creator;
  if (turnOn && !currentConfig?.creatorRepo) {
    addInfo(tr('Укажите папку копии d3m3nk0 и включите режим.'));
    await openSettings('creator');
    $('s-creator').checked = true;
    $('s-creator').dispatchEvent(new Event('change', { bubbles: true })); // снимет «Защитника» и отметит правку
    return;
  }
  const btn = $('creator-toggle');
  btn.disabled = true;
  try {
    const res = await window.d3.setConfig({ creatorMode: turnOn });
    if (!res.ok) {
      addError(res.error || tr('Не удалось переключить режим создателя'));
      await openSettings('creator');
      return;
    }
    await refreshConfig();
    addInfo(
      turnOn
        ? tr('Режим создателя включён: агент правит копию d3m3nk0 в {dir}', { dir: res.workdir })
        : tr('Режим создателя выключен: обычная работа в {dir}', { dir: res.workdir })
    );
  } finally {
    btn.disabled = false;
  }
};

// Режим «Защитник» одним кликом. «Создателя» при включении выключает главный процесс.
$('defender-toggle').onclick = async () => {
  if (busy) {
    addInfo(tr('Режим «Защитник» переключается, когда агент не занят.'));
    return;
  }
  const turnOn = !currentConfig?.live?.defender;
  const btn = $('defender-toggle');
  btn.disabled = true;
  try {
    const res = await window.d3.setConfig({ defenderMode: turnOn });
    if (!res.ok) return addError(res.error || tr('Не удалось переключить режим «Защитник»'));
    await refreshConfig();
    addInfo(
      turnOn
        ? tr('Режим «Защитник» включён: помогаю с безопасностью компьютера и сети. Команды и правки спрашивают каждый раз.')
        : tr('Режим «Защитник» выключен')
    );
  } finally {
    btn.disabled = false;
  }
};

for (const icon of document.querySelectorAll('.ct-icon')) icon.append(window.StartScreen.icon(icon.dataset.icon));

/**
 * Переименование прямо в списке: кнопка сессии меняется на поле ввода.
 * Enter или уход фокуса — сохранить, Esc — отмена. Пустое имя не сохраняется:
 * по Enter — подсказка и поле остаётся, по уходу фокуса — отмена.
 */
function startRename(btn, s) {
  const field = el('input', 'session-rename');
  field.value = s.name || s.title || '';
  field.maxLength = 80;
  field.setAttribute('aria-label', tr('Новое имя сессии'));
  field.title = tr('Enter — сохранить, Esc — отмена');
  btn.replaceWith(field);
  field.focus();
  field.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    if (save && !field.value.trim()) {
      field.classList.add('invalid');
      field.placeholder = tr('Имя не может быть пустым');
      field.value = '';
      return false;
    }
    done = true;
    if (save) {
      const res = await window.d3.renameSession(s.id, field.value);
      if (!res.ok) addError(tr('Не переименовано: {error}', { error: res.error }));
    }
    refreshSessions();
    return true;
  };
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  field.addEventListener('input', () => field.classList.remove('invalid'));
  field.addEventListener('blur', () => finish(field.value.trim() ? true : false));
}

// Папки-проекты слева: под каждой — её чаты. Пути сравниваются как в folders.js
// (без регистра на Windows и без хвостового «\»).
const dirKey = (d) => String(d || '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
const COLLAPSED_KEY = 'd3m3nk0.collapsedFolders';
const collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]'));

/**
 * Группы для списка: папки по свежести чатов (порядок не прыгает при открытии
 * чата), новая пустая текущая — сверху, другие пустые ниже; чаты без папки
 * (старые журналы) — в конце.
 */
function groupSessions(list, known, current) {
  const groups = new Map();
  const group = (dir) => {
    const key = dir ? dirKey(dir) : '';
    if (!groups.has(key)) groups.set(key, { key, dir: dir || null, sessions: [], mtime: 0 });
    return groups.get(key);
  };
  if (current) group(current);
  for (const s of list) {
    const g = group(s.workdir);
    g.sessions.push(s);
    g.mtime = Math.max(g.mtime, s.mtime || 0);
  }
  for (const d of known || []) group(d);
  const cur = current ? groups.get(dirKey(current)) : null;
  if (cur && !cur.sessions.length) cur.mtime = Infinity;
  return [...groups.values()].sort((x, y) => Number(!x.dir) - Number(!y.dir) || y.mtime - x.mtime);
}

function setCollapsed(key, on) {
  if (on) collapsed.add(key);
  else collapsed.delete(key);
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
}

// После смены папки или агента (чат из другой папки, новая папка): шапка, карточка и стартовый экран — по ним.
async function afterFolderSwitch(res) {
  const moved = res?.workdir && dirKey(res.workdir) !== dirKey((currentConfig?.live || currentConfig)?.workdir);
  if (moved || (res?.agent && res.agent !== currentConfig?.activeAgent)) await refreshConfig();
}

async function newChatIn(dir) {
  stopTalk();
  const res = await window.d3.newSession(dir ? { workdir: dir } : undefined);
  if (res?.ok === false) {
    if (res.error) addError(res.error);
    return;
  }
  showPage('chats');
  await afterFolderSwitch(res);
  renderHistory([]);
  refreshSessions();
}

/** Открыть чат в его папке. */
async function openSession(id) {
  stopTalk();
  const res = await window.d3.loadSession(id);
  showPage('chats');
  if (res.same) return; // этот чат и открыт, в нём идёт ответ
  await afterFolderSwitch(res);
  renderHistory(res.messages);
  if (res.missing) addError(tr('Папка этого чата не найдена: {dir}. Чат открыт в текущей рабочей папке.', { dir: res.missing }));
  refreshSessions();
}

function sessionButton(s, box) {
  // Короткое имя (session-name.js) — в списке; начало сообщения и id — при наведении.
  const btn = el('button', 'session', s.name || s.title || s.id);
  const owner = currentConfig?.agents?.find((a) => a.name && a.id === s.agent);
  btn.title = `${s.title ? `${s.title}\n` : ''}${s.id}\n${owner ? `${tr('Агент: {name}', { name: owner.name })}\n` : ''}${tr('Правый клик — переименовать, закрепить или удалить')}`;
  btn.dataset.id = s.id;
  if (s.pinned) btn.classList.add('pinned');
  if (s.current) btn.classList.add('active');
  btn.onclick = async () => {
    await openSession(s.id);
    for (const b of box.querySelectorAll('.session')) b.classList.remove('active');
    btn.classList.add('active');
  };
  btn.oncontextmenu = async (e) => {
    e.preventDefault();
    const res = await window.d3.sessionMenu(s.id, s.pinned);
    if (res.error) addError(res.error);
    if (!res.action) return;
    if (res.action === 'rename') {
      startRename(btn, s);
      return;
    }
    if (res.action === 'delete') {
      if (res.wasCurrent) {
        renderHistory([]);
        addInfo(tr('Сессия удалена, начата новая {id}', { id: res.newId }));
      } else {
        addInfo(tr('Сессия перемещена в Корзину'));
      }
    }
    refreshSessions();
  };
  return btn;
}

async function refreshSessions() {
  const list = await window.d3.listSessions();
  const box = $('sessions');
  const cur = currentConfig?.workdir;
  box.replaceChildren();
  for (const g of groupSessions(list, currentConfig?.folders, cur)) {
    const wrap = el('div', 'folder');
    const isCur = g.dir && dirKey(g.dir) === dirKey(cur);
    const shut = collapsed.has(g.key) && !isCur;
    wrap.classList.toggle('current', !!isCur);
    wrap.classList.toggle('collapsed', shut);
    const head = el('div', 'folder-head');
    const toggle = el('button', 'folder-toggle');
    toggle.setAttribute('aria-expanded', String(!shut));
    toggle.title = g.dir || tr('Чаты, начатые до появления папок');
    // Значок: открытая папка — развёрнута, закрытая — свёрнута; текущая закрашена.
    const ico = window.StartScreen.icon(!g.dir ? 'chat' : shut ? 'folder' : 'folder-open', 'folder-icon');
    if (isCur) ico.classList.add('solid');
    toggle.append(ico, el('span', 'folder-name', g.dir ? folderName(g.dir) : tr('Прочие чаты')));
    if (g.sessions.length) toggle.append(el('span', 'folder-count', String(g.sessions.length)));
    toggle.onclick = () => {
      setCollapsed(g.key, !wrap.classList.contains('collapsed'));
      wrap.classList.toggle('collapsed');
      const open = !wrap.classList.contains('collapsed');
      toggle.setAttribute('aria-expanded', String(open));
      if (g.dir) {
        const next = window.StartScreen.icon(open ? 'folder-open' : 'folder', 'folder-icon');
        if (isCur) next.classList.add('solid');
        ico.replaceWith(next);
      }
    };
    head.append(toggle);
    if (g.dir) {
      const add = el('button', 'folder-add', '+');
      add.title = tr('Новый чат в этой папке');
      add.setAttribute('aria-label', add.title);
      add.onclick = () => newChatIn(g.dir);
      head.append(add);
      toggle.oncontextmenu = async (e) => {
        e.preventDefault();
        const res = await window.d3.folderMenu(g.dir, !g.sessions.length);
        if (res.error) addError(res.error);
        if (res.action === 'new') newChatIn(g.dir);
        if (res.action === 'forget') {
          await refreshConfig();
          refreshSessions();
        }
      };
    }
    const items = el('div', 'folder-items');
    for (const s of g.sessions) items.append(sessionButton(s, box));
    if (!g.sessions.length) items.append(el('div', 'folder-empty', tr('Пока нет чатов')));
    wrap.append(head, items);
    box.append(wrap);
  }
}

/* --------------------------------- события ------------------------------- */

window.d3.onEvent((ev) => {
  switch (ev.type) {
    case 'assistant_text': {
      const node = ensureAssistant();
      rawText.set(node, (rawText.get(node) || '') + ev.text);
      renderAssistant(node);
      setPhase(null); // текст виден сам, индикатор не нужен
      break;
    }
    case 'assistant_reasoning': {
      const body = ensureReasoning();
      body.textContent += ev.text;
      setPhase(tr('модель думает…'));
      scrollDown();
      break;
    }
    case 'stream_open':
      setPhase(tr('модель думает…'));
      break;
    case 'tool_call_start':
      endAssistant(); // текст после вызова пойдёт новым пузырём
      endReasoning();
      addPendingTool(ev.id, ev.name);
      setPhase(tr('▸ Вызываю инструмент: {name}…', { name: ev.name }));
      break;
    case 'assistant_message': {
      const text = (ev.message.blocks || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const node = text ? ensureAssistant() : null;
      if (node) {
        rawText.set(node, text);
        renderAssistant(node, true);
        scrollDown();
      }
      endAssistant();
      lastAnswer = node;
      // Прочерк вместо цифр, если провайдер usage не прислал, — но строка есть
      // всегда: по ней видно, что расход не показан, а не что его нет.
      if (node) addUsage(node, ev.usage);
      break;
    }
    case 'tool_start':
      lastAnswer = null; // вслух — только итог, а не слова между вызовами
      removePendingTool(ev.id, ev.name); // строку ожидания сменяет обычная карточка
      // После перезагрузки страницы карточка этого вызова уже построена по журналу.
      if (toolCards.get(ev.id)?.card.classList.contains('running')) toolCards.get(ev.id).card.remove();
      addToolCard(ev.id, ev.name, ev.input);
      setPhase(tr('выполняется {name}…', { name: ev.name }));
      break;
    case 'tool_end':
      removePendingTool(ev.id, ev.name); // вызов отклонён — карточки не было
      updateToolCard(ev.id, ev.ok, ev.output, ev.image, { edit: ev.edit });
      break;
    case 'turn_start':
      endReasoning(); // у каждого шага свой блок рассуждения
      setPhase(tr('ждём ответ сервера…'));
      break;
    case 'info':
      addInfo(ev.message);
      break;
    case 'guard_stop': {
      // Защита от метаний: заметная плашка — агент ждёт подсказки.
      const box = el('div', 'msg guard', `⚠ ${ev.message}`);
      transcript.append(box);
      scrollDown();
      break;
    }
    case 'error':
      lastAnswer = null;
      addError(ev.message);
      break;
    case 'memory_status':
      // Фоновое сжатие истории: в чат не пишем, только точка на коте и панель.
      window.d3.memory().then((info) => {
        setCompanionLabel(info);
        if ($('memory-dialog').open && document.activeElement !== $('memory-text')) renderMemory(info);
      });
      break;
    case 'mcp_status':
      mcpToolsKnown = true;
      $('mcp-badge').textContent = tr('MCP: {n} инстр.', { n: ev.servers.reduce((n, s) => n + s.tools, 0) });
      break;
    case 'idle':
      // Ход окончен (в том числе «Стопом»): незакрытые запросы доступа больше никто не ждёт.
      permissionArea.replaceChildren();
      endAssistant(); // после «Стоп» следующий ответ не должен приклеиться к прерванному
      endReasoning();
      clearPendingTools();
      setPhase(null);
      // Кот узнаёт итог до setBusy: из работы — сразу в радость или огорчение, без мига покоя.
      // «Стоп» мог опоздать к самому концу ответа; если дальше очередь, ход ещё не последний.
      if (!(queue.length && !queuePaused && ev.outcome === 'done')) catState.finish(stopped ? 'stopped' : ev.outcome);
      setBusy(false);
      finishTurn();
      refreshSessions();
      refreshContext();
      refreshPage(); // в библиотеке могли появиться новые файлы
      if (queue.length && !queuePaused && ev.outcome === 'done') lastAnswer = null; // дальше идёт следующее сообщение
      speakLastAnswer(ev.outcome);
      continueQueue(ev.outcome);
      if (!busy) window.d3.turnDone(ev.outcome); // очередь не пошла дальше: ответ и правда готов
      break;
  }
});

window.d3.onPermission((req) => {
  showPermission(req);
  if (talking) speakText(tr('Нужно ваше решение: посмотрите на экран.')); // голосом не подтверждается
});

// Звук уведомления. В разговоре без рук его услышал бы микрофон, а вслух прочитанный
// ответ и так слышно.
window.d3.onSound(({ kind, style, text }) => {
  if (talking && kind === 'remind') return speakText(`${tr('Напоминание')}. ${text}`); // в разговоре на экран не смотрят
  if (talking || (kind === 'ready' && voiceCfg().speak)) return;
  window.Sounds.play(kind, style);
});
// В настройках выбранный вариант сразу слышно; нажать ещё раз — повторить.
for (const s of document.querySelectorAll('[data-sound]')) s.addEventListener('change', () => window.Sounds.play(s.dataset.sound, s.value));

// Вышла новая версия: пометка у номера внизу остаётся, пока не обновят.
window.d3.onUpdateAvailable((version) => {
  newVersion = version;
  refreshProfile();
});
window.d3.onUpdateOpen(() => checkUpdate());

// Клик по уведомлению «ответ готов». Пока агент занят другим чатом, чат не меняем:
// загрузка чата прервала бы ответ.
window.d3.onOpenChat(async ({ id, current }) => {
  if (current || busy) return showPage('chats');
  try {
    await openSession(id);
  } catch (e) {
    addError(String(e.message || e)); // чат успели удалить
  }
});

/* -------------------------------- действия ------------------------------- */

function setBusy(value) {
  busy = value;
  document.body.classList.toggle('busy', value); // кот машет хвостом быстрее, пока агент работает
  // Поле остаётся живым: написанное во время работы агента встаёт в очередь.
  sendBtn.firstChild.nodeValue = tr(value ? 'В очередь' : 'Отправить');
  stopBtn.hidden = !value;
  placeRetry();
  syncMic();
  syncAgentCard();
  langSwitch.disabled = value; // смена языка пересобирает агента: только между ответами
  // Фокус — в поле, но не из-под рук: человек мог открыть переименование или поиск.
  if (!value && [document.body, null, stopBtn].includes(document.activeElement)) input.focus();
}

/* -------------------------------- вложения -------------------------------- */

// Скриншот (Ctrl+V) или файл, перетащенный в окно, — в рабочую папку агента
// (подпапка «Вложения»). Над полем ввода — «чипы» с превью; при отправке
// к сообщению дописывается список вложений с подсказкой, чем их открыть.
const attachBox = $('attachments');
let pending = [];

function renderAttachments() {
  attachBox.replaceChildren();
  attachBox.hidden = !pending.length;
  pending.forEach((a, i) => {
    const chip = el('div', 'chip');
    chip.title = a.rel;
    if (a.thumb) {
      const img = el('img');
      img.src = a.thumb;
      img.alt = '';
      chip.append(img);
    } else {
      chip.append(el('span', 'chip-icon', { pdf: 'PDF', image: '🖼' }[a.kind] || '📄'));
    }
    chip.append(el('span', 'chip-name', a.name.replace(/^\d{8}-\d{6}-/, '')));
    const x = el('button', 'ghost icon-btn', '✕');
    x.type = 'button';
    x.setAttribute('aria-label', tr('Убрать вложение {name}', { name: a.name }));
    x.onclick = () => {
      pending.splice(i, 1);
      renderAttachments();
    };
    chip.append(x);
    attachBox.append(chip);
  });
}

async function addAttachment(promise) {
  const res = await promise;
  if (!res.ok) return addError(tr('Вложение не добавлено: {error}', { error: res.error }));
  pending.push(res);
  renderAttachments();
}

input.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.items || [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
  if (!files.length) return; // обычный текст вставляется как обычно
  e.preventDefault();
  for (const f of files) {
    const p = window.d3.pathForFile(f);
    if (p) addAttachment(window.d3.attachFile(p));
    else {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      f.arrayBuffer().then((buf) => addAttachment(window.d3.attachBytes(f.name && f.name !== 'image.png' ? f.name : `${tr('скриншот')}.${ext}`, new Uint8Array(buf))));
    }
  }
});

// Файл, брошенный в окно, Electron иначе открыл бы вместо приложения.
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.toggle('dropping', [...(e.dataTransfer?.types || [])].includes('Files'));
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dropping');
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  for (const f of e.dataTransfer?.files || []) {
    const p = window.d3.pathForFile(f);
    if (p) addAttachment(window.d3.attachFile(p));
  }
  input.focus();
});

let turnStarted = 0;

/** Ход окончен: сложить шаги под одну строку, не дёргая ленту под глазами. */
function finishTurn() {
  const atBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
  foldWork(transcript, turnStarted ? Date.now() - turnStarted : 0);
  placeUndo();
  turnStarted = 0;
  if (atBottom) scrollDown();
}

async function send() {
  // В разговоре набранное уходит сразу: ждать конца фразы незачем.
  if (talkTurn && (input.value.trim() || pending.length)) {
    typedFirst = true;
    recording?.cancel();
    return;
  }
  // Enter во время записи: сначала дослушать и распознать, потом отправить.
  if (voiceState === 'recording') {
    recording.sendAfter = true;
    recording.stop();
    return;
  }
  if (voiceState !== 'idle') return;
  const typed = input.value.trim();
  if (!typed && !pending.length) return;
  input.value = '';
  post(typed);
}

/** Сообщение с приложенными файлами: агент свободен — сразу, занят — в очередь. */
function post(typed) {
  const msg = { typed, items: pending };
  pending = [];
  renderAttachments();
  if (busy) {
    queue.push(msg);
    renderQueue();
    return;
  }
  dispatch(msg);
}

/* Очередь: сообщения, написанные, пока агент работал. Уходят по одному после
   каждого удачного хода. «Стоп», ошибка, защита от метаний или смена чата ставят
   её на паузу: продолжать вслепую нельзя, а текст не должен пропасть. */
const queueBox = $('queue');
const queue = []; // { typed, items }
let queuePaused = false;

function renderQueue() {
  if (!queue.length) queuePaused = false;
  queueBox.hidden = !queue.length;
  queueBox.replaceChildren();
  if (!queue.length) return;
  const head = el('div', 'queue-head', queuePaused ? tr('Очередь на паузе') : tr('В очереди — уйдёт, когда агент закончит'));
  if (queuePaused && !busy) {
    const go = el('button', 'ghost', tr('Отправить очередь'));
    go.type = 'button';
    go.onclick = () => {
      queuePaused = false;
      nextInQueue();
    };
    head.append(go);
  }
  queueBox.append(head);
  queue.forEach((m, i) => {
    const row = el('div', 'queue-row');
    const text = el('span', 'queue-text', m.typed || tr('Посмотри вложения.'));
    text.title = m.typed;
    row.append(text);
    if (m.items.length) row.append(el('span', 'queue-files', `📎 ${m.items.length}`));
    row.append(
      toolButton('pencil', tr('Изменить: вернуть в поле ввода'), () => editQueued(i)),
      toolButton('cross', tr('Убрать из очереди'), () => {
        queue.splice(i, 1);
        renderQueue();
      }),
    );
    queueBox.append(row);
  });
}

function editQueued(i) {
  const [m] = queue.splice(i, 1);
  renderQueue();
  reuseMessage(m.typed, m.items);
}

function nextInQueue() {
  if (busy || !queue.length) return;
  const m = queue.shift();
  renderQueue();
  dispatch(m);
}

/** Ход окончен: следующее из очереди — только после удачного хода. */
function continueQueue(outcome) {
  if (outcome !== 'done') queuePaused = true;
  renderQueue();
  if (!queuePaused) nextInQueue();
}

function dispatch({ typed, items }) {
  if (typed === '/compact' && !items.length) return compactChat();
  // Подсказку по каждому вложению присылает окно из ядра (attach:bytes/attach:file),
  // поэтому текст для модели собирается здесь из готовых строк, без своей таблицы.
  const text = (typed || tr('Посмотри вложения.')) + (items.length ? `\n\n${tr('Вложения:')}\n${items.map((a) => `- ${a.rel} (${a.note || tr('файл — read_file')})`).join('\n')}` : '');
  return submit(text);
}

/** Новый ход: text уходит модели как есть. */
async function submit(text) {
  window.Voice.stopSpeaking();
  lastAnswer = null;
  addUser(text);
  turnStarted = Date.now();
  setBusy(true);
  setPhase(tr('ждём ответ сервера…'));
  try {
    const res = await window.d3.send(text);
    if (res.moved) { // чат сменили раньше, чем агент начал: сообщение писали не для этого
      const { text: typed, items } = window.AttachView.parseAttachments(text);
      reuseMessage(typed, items);
    }
  } catch (e) {
    addError(String(e.message || e));
    catState.finish('error');
    setBusy(false);
  }
}

/**
 * Команда /compact: сжать старую часть разговора в резюме сейчас. Чат на экране
 * остаётся целым, меняется то, что видит модель. Очередь потом идёт дальше.
 */
async function compactChat() {
  if (busy) return;
  const epoch = chatEpoch;
  let res;
  leaveStart();
  setBusy(true);
  setPhase(tr('сжимаю разговор…'));
  try {
    res = await window.d3.compact();
  } catch (e) {
    res = { outcome: 'error', message: String(e.message || e) };
  }
  stopped = false; // «Стоп» относился к сжатию, а не к следующему ответу
  setPhase(null);
  if (epoch === chatEpoch) (res.outcome === 'error' ? addError : addInfo)(res.message);
  if (res.outcome === 'error' && epoch === chatEpoch) catState.finish('error'); // удачное сжатие — не ответ, радоваться нечему
  setBusy(false);
  refreshContext();
  continueQueue(res.outcome);
}

sendBtn.onclick = send;
stopBtn.onclick = () => {
  stopped = true; // прерванный ответ вслух не читаем
  window.d3.abort();
};

/* ---------------------------------- голос --------------------------------- */

// Запись и озвучка — window.Voice (voice.js), распознавание — главный процесс.
const micBtn = $('mic');
let voiceState = 'idle'; // idle | starting | recording | working
let recording = null; // { stop, cancel, sendAfter }
let lastAnswer = null; // пузырь последнего ответа хода: его читаем вслух
let stopped = false;

const voiceCfg = () => currentConfig?.voice || {};

function syncMic() {
  const on = voiceState === 'recording';
  micBtn.classList.toggle('on', on);
  micBtn.setAttribute('aria-pressed', String(on));
  micBtn.disabled = voiceState === 'starting' || voiceState === 'working';
  micBtn.replaceChildren(window.StartScreen.icon(on ? 'square' : 'mic'));
  if (!on) micBtn.style.removeProperty('--level');
}

function setVoiceState(state, text = null) {
  voiceState = state;
  syncMic();
  if (!busy) setPhase(text);
}

/** Причина, по которой микрофон не включился, человеческим языком. */
function micError(e) {
  if (e.name === 'NotFoundError') return tr('Микрофон не найден');
  if (e.name === 'NotAllowedError') return tr('Нет доступа к микрофону: Параметры Windows → Конфиденциальность → Микрофон');
  return tr('Микрофон не включился: {error}', { error: e.message });
}

/** Текст — в поле ввода на место курсора (выделенного), с пробелом от соседних слов. */
function insertText(text, from = input.selectionStart, to = input.selectionEnd) {
  const before = input.value.slice(0, from);
  const after = input.value.slice(to);
  const add = `${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}`;
  input.setRangeText(add, from, to, 'end');
  input.focus();
  if (!after) input.scrollTop = input.scrollHeight;
}

async function dictate() {
  if (voiceState === 'recording') return recording.stop();
  if (talking) return window.Voice.stopSpeaking(); // дослушал — снова очередь пользователя
  if (voiceState !== 'idle') return;
  if (!voiceCfg().hasKey) return openSettings('voice');
  showPage('chats'); // текст появится в поле ввода
  window.Voice.stopSpeaking();
  setVoiceState('starting');
  const epoch = chatEpoch;
  let rec;
  try {
    rec = await window.Voice.record({ onLevel: (v) => micBtn.style.setProperty('--level', v.toFixed(2)) });
  } catch (e) {
    setVoiceState('idle');
    return addError(micError(e));
  }
  recording = rec;
  setVoiceState('recording', tr('слушаю…'));
  let text = '';
  let sendAfter = false;
  try {
    const result = await rec.done;
    sendAfter = !!rec.sendAfter;
    if (result?.silent) addInfo(tr('Ничего не слышно: проверьте микрофон'));
    if (result?.data) {
      setVoiceState('working', tr('распознаю речь…'));
      const res = await window.d3.transcribe(result.data, result.mime);
      if (!res.ok) addError(res.error);
      else if (!res.text) addInfo(tr('Речь не распознана'));
      else text = res.text;
    }
  } catch (e) {
    addError(String(e.message || e));
  } finally {
    recording = null;
    setVoiceState('idle');
  }
  if (!text) return input.focus();
  insertText(text);
  if ((sendAfter || voiceCfg().autoSend) && epoch === chatEpoch) send();
}

micBtn.onclick = dictate;
syncMic();

/* Разговор без рук: слушаю → распознаю → агент отвечает → читаю ответ → снова слушаю.
   Что делать сейчас, решает talkPhase() (voice.js) по состоянию окна — его проверяет
   таймер. Любой сбой микрофона, распознавания или озвучки выключает разговор. */
const talkBtn = $('talk');
const TALK_LABELS = {
  confirm: 'Жду вашего решения на экране',
  read: 'Читаю ответ',
  think: 'Агент работает',
  transcribe: 'Распознаю речь',
  pause: 'Пауза: вернитесь в чат',
  listen: 'Слушаю',
};
const TALK_MISSES = 3; // столько раз подряд звук был, а речи не нашлось — это шум
let talking = false;
let talkTimer = null;
let talkTurn = false; // идёт запись или распознавание для разговора
let typedFirst = false; // во время записи нажали Enter: сказанное отбросить, набранное отправить
let quietSince = 0; // с какого момента можно слушать
let misses = 0;

function syncTalk() {
  const phase = window.Voice.talkPhase({
    confirming: permissionArea.childElementCount > 0,
    speaking: window.Voice.isSpeaking(),
    busy,
    transcribing: voiceState === 'working',
    away: !!document.querySelector('dialog[open]') || document.body.classList.contains('on-page'),
  });
  const label = tr(TALK_LABELS[phase]);
  if ($('talk-state').textContent !== label) $('talk-state').textContent = label; // иначе диктор читал бы каждый тик
  $('talk-bar').dataset.phase = phase;
  if (phase !== 'listen') {
    quietSince = 0;
    if (talkTurn) recording?.cancel();
    return;
  }
  quietSince ||= Date.now();
  // Звук из колонок ещё доигрывает, когда чтение уже закончилось.
  if (voiceState === 'idle' && Date.now() - quietSince >= 400) talkListen();
}

function startTalk() {
  if (talking) return;
  if (!voiceCfg().hasKey) return openSettings('voice');
  showPage('chats');
  talking = true;
  misses = 0;
  quietSince = 0;
  talkTimer = setInterval(syncTalk, 150);
  showTalk();
  syncTalk();
}

/** Выключить разговор. Микрофон гаснет сразу, недослушанное не отправляется. */
function stopTalk(reason = '') {
  if (!talking) return;
  talking = false;
  clearInterval(talkTimer);
  if (talkTurn) recording?.cancel();
  showTalk();
  if (!reason) return;
  const text = tr('{reason}. Разговор выключен.', { reason });
  addInfo(text);
  speakText(text); // на экран могут не смотреть
}

window.d3.onModelChanged(() => refreshConfig());
window.d3.onHidden(() => { // окно ушло в трей: микрофон не слушает
  stopTalk();
  recording?.cancel();
});

function showTalk() {
  $('talk-bar').hidden = !talking;
  talkBtn.classList.toggle('on', talking);
  talkBtn.setAttribute('aria-pressed', String(talking));
}

/** Одна реплика пользователя: запись до паузы, распознавание, отправка. */
async function talkListen() {
  const epoch = chatEpoch;
  const alive = () => talking && epoch === chatEpoch;
  let text = '';
  talkTurn = true;
  setVoiceState('starting');
  try {
    recording = await window.Voice.record({
      detector: window.Voice.pauseDetector({ pauseMs: voiceCfg().pauseMs || 1800 }),
      onLevel: (v) => micBtn.style.setProperty('--level', v.toFixed(2)),
    }).catch((e) => {
      throw new Error(micError(e));
    });
    if (!alive() || typedFirst) recording.cancel(); // пока микрофон включался, разговор закончили
    setVoiceState('recording');
    const result = await recording.done;
    recording = null;
    if (result?.idle) stopTalk(tr('Долго тихо'));
    if (result?.data && alive()) {
      setVoiceState('working');
      const res = await window.d3.transcribe(result.data, result.mime, { speechOnly: true });
      if (!res.ok) throw new Error(res.error);
      text = res.text;
      misses = text ? 0 : misses + 1;
      if (misses >= TALK_MISSES) stopTalk(tr('Слышу шум, но не речь'));
    }
  } catch (e) {
    stopTalk(String(e.message || e));
  } finally {
    recording = null;
    talkTurn = false;
    setVoiceState('idle');
  }
  // Черновик в поле ввода не трогаем: сказанное уходит отдельным сообщением.
  if (text && alive()) post(text);
  if (typedFirst) {
    typedFirst = false;
    if (epoch === chatEpoch) send();
  }
}

talkBtn.append(window.StartScreen.icon('talk'));
talkBtn.onclick = $('talk-stop').onclick = () => {
  if (!talking) return startTalk();
  stopTalk();
  window.Voice.stopSpeaking();
};

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  // code, а не key: в русской раскладке key этой клавиши — «ь».
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyM') {
    e.preventDefault();
    if (!e.repeat) dictate();
  } else if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyM') {
    e.preventDefault();
    if (!e.repeat) talkBtn.click();
  } else if (e.key === 'Escape') {
    stopTalk();
    recording?.cancel();
    window.Voice.stopSpeaking();
  }
});

/** Звук куска нейронным или онлайн-голосом: готовит главный процесс. */
async function synthVoice(name, text) {
  const res = await window.d3.say(name, text);
  if (!res.ok) throw new Error(res.error);
  return res;
}

/** Прочитать текст (Markdown) вслух голосом агента (характер или настройки); нет голоса — false. */
function speakText(markdown, onEnd, onError, voiceName = voiceCfg().active ?? voiceCfg().voiceName) {
  const text = window.Voice.speakable(markdown, tr('Код — на экране.'));
  const { rate } = voiceCfg();
  const lang = window.I18N.getLang();
  // Онлайн-голос не ответил — дочитывает скачанный нейронный (они русские), потом голос Windows.
  const local = window.Voice.isOnline(voiceName) && lang === 'ru' && voiceCfg().neural?.find((x) => x.installed);
  return window.Voice.speak(text, { lang, voiceName, backup: local ? `neural:${local.id}` : '', rate, synth: synthVoice, onEnd, onError });
}

function toggleSpeak(node, button) {
  if (button.classList.contains('on')) return window.Voice.stopSpeaking();
  if (talkTurn) recording?.cancel(); // иначе микрофон услышит чтение
  else if (voiceState === 'recording') return;
  const show = (on) => {
    button.classList.toggle('on', on);
    const label = tr(on ? 'Остановить чтение' : 'Прочитать вслух');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.replaceChildren(window.StartScreen.icon(on ? 'square' : 'speaker'));
  };
  const failed = (e) => addInfo(tr('{error}. Дочитывает запасной голос.', { error: e.message }));
  const ended = (broken) => {
    show(false);
    if (broken) stopTalk(tr('Озвучка не сработала'));
  };
  if (speakText(rawText.get(node) || '', ended, failed)) return show(true);
  addInfo(tr('Прочитать не получилось: нет текста или голоса для этого языка в Windows'));
  if (window.Voice.speakable(rawText.get(node))) stopTalk(tr('Озвучка не сработала'));
}

function speakLastAnswer(outcome) {
  const node = lastAnswer;
  const skip = stopped;
  lastAnswer = null;
  stopped = false;
  // В разговоре на экран могут не смотреть: о сбое — тоже вслух.
  if (talking && !skip && ['error', 'guard'].includes(outcome)) {
    speakText(tr('Агент остановился. Подробности на экране.'));
    return;
  }
  if (!node || skip || voiceState !== 'idle' || !(voiceCfg().speak || talking)) return;
  const button = toolRows.get(node)?.querySelector('.msg-tool:nth-child(2)');
  if (button) toggleSpeak(node, button);
}

/* ----------------------------- настройки: голос ---------------------------- */

function setVoiceKeyState(text, kind = '') {
  const s = $('voice-key-state');
  s.textContent = text;
  s.className = `pane-note${kind ? ` prov-${kind}` : ''}`;
}

let voiceLoading = null; // id голоса, который скачивается

function setVoiceNameState(text, kind = '') {
  const s = $('voice-name-state');
  s.textContent = text;
  s.className = `pane-note${kind ? ` prov-${kind}` : ''}`;
}

/** Поля голоса, набранные, но не сохранённые. */
function typedVoice() {
  const ids = ['voice-key', 'voice-azure-key'].filter((id) => $(id).value.trim());
  if ($('voice-azure-region').value.trim() !== (voiceCfg().azureRegion || '')) ids.push('voice-azure-region');
  return ids;
}

/** Ключи в окно не приходят: поле пустое, пока не набрали новый. */
function clearVoiceFields() {
  $('voice-key').value = '';
  $('voice-azure-key').value = '';
  $('voice-azure-region').value = voiceCfg().azureRegion || '';
}

/** Список голосов: общий выбор и выбор характера. first — подпись пустого значения. */
function fillVoices(sel, first) {
  const v = voiceCfg();
  const group = (label, options) => {
    const g = document.createElement('optgroup');
    g.label = label;
    g.append(...options);
    return g;
  };
  const local = speechSynthesis.getVoices().filter((x) => x.localService);
  sel.replaceChildren(
    new Option(first, ''),
    group(tr('Нейронные, русский'), (v.neural || []).map((x) => new Option(x.installed ? x.name : tr('{name} — не скачан', { name: x.name }), `neural:${x.id}`))),
    group(tr('Онлайн, Azure'), (v.azure || []).map((x) => new Option(x.name, `azure:${x.id}`))),
    group('Windows', local.map((x) => new Option(x.name, x.name)))
  );
}

/** Набранное в полях ключей не трогает: его стирает clearVoiceFields() после сохранения. */
function renderVoice() {
  const v = voiceCfg();
  setVoiceKeyState(tr(v.hasKey ? 'Ключ задан, голосовой ввод готов.' : 'Ключа нет: голосовой ввод выключен.'), v.hasKey ? 'ok' : 'warn');
  $('voice-key-clear').hidden = !v.hasKey;
  $('voice-autosend').checked = !!v.autoSend;
  $('voice-speak').checked = !!v.speak;
  fillVoices($('voice-name'), tr('По языку окна'));
  const sel = $('voice-name');
  const neural = v.neural || [];
  sel.value = v.voiceName || '';
  if (sel.selectedIndex < 0) sel.value = ''; // голос удалили из Windows
  $('voice-azure').hidden = !window.Voice.isOnline(v.voiceName);
  $('voice-azure-key').placeholder = tr(v.hasAzureKey ? 'ключ сохранён; новый заменит его' : 'ключ хранится в ~/.d3m3nk0/config.json');
  $('voice-azure-clear').hidden = !v.hasAzureKey;
  const chosen = neural.find((x) => `neural:${x.id}` === v.voiceName);
  const get = $('voice-get');
  get.hidden = !chosen || chosen.installed;
  get.disabled = !!voiceLoading;
  get.textContent = chosen ? tr('Скачать голос ({mb} МБ)', { mb: chosen.mb }) : tr('Скачать голос');
  $('voice-rate').value = String(v.rate || 1);
  $('voice-pause').value = String(v.pauseMs || 1800);
  syncSegments();
  renderDirty();
}
// Список голосов Chromium отдаёт не сразу.
speechSynthesis.addEventListener('voiceschanged', () => settingsDlg.open && renderVoice());
speechSynthesis.getVoices();

async function saveVoice(promise) {
  const res = await promise;
  if (!res.ok) return setVoiceKeyState(res.error, 'err');
  currentConfig.voice = res.voice;
  renderVoice();
  return res;
}

$('voice-key-save').onclick = async () => {
  const apiKey = $('voice-key').value.trim();
  if (!apiKey || !(await saveVoice(window.d3.saveVoice({ apiKey })))) return;
  $('voice-key').value = '';
  renderDirty();
};
// Enter в поле ключа — сохранить только ключ.
$('voice-key').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  $('voice-key-save').click();
});
$('voice-key-clear').onclick = () => saveVoice(window.d3.saveVoice({ apiKey: '' }));
$('voice-key-hermes').onclick = () => saveVoice(window.d3.voiceKeyFromHermes());
$('voice-autosend').onchange = (e) => saveVoice(window.d3.saveVoice({ autoSend: e.target.checked }));
$('voice-speak').onchange = (e) => saveVoice(window.d3.saveVoice({ speak: e.target.checked }));
$('voice-name').onchange = (e) => {
  if (!voiceLoading) setVoiceNameState('');
  saveVoice(window.d3.saveVoice({ voiceName: e.target.value }));
};
/**
 * Сохранить ключи и регион, введённые, но не сохранённые своей кнопкой: общая
 * «Сохранить» и «Прослушать» иначе молча их теряли. null — нечего сохранять.
 */
async function saveTypedVoice() {
  const patch = {};
  const apiKey = $('voice-key').value.trim();
  const azureKey = $('voice-azure-key').value.trim();
  const azureRegion = $('voice-azure-region').value.trim();
  if (apiKey) patch.apiKey = apiKey;
  if (azureKey) patch.azureKey = azureKey;
  if (azureRegion !== (voiceCfg().azureRegion || '')) patch.azureRegion = azureRegion;
  if (!Object.keys(patch).length) return null;
  const res = await window.d3.saveVoice(patch);
  if (!res.ok) {
    setVoiceNameState(res.error, 'err');
    return res;
  }
  currentConfig.voice = res.voice;
  clearVoiceFields();
  renderVoice();
  return res;
}

$('voice-azure-save').onclick = async () => {
  const res = (await saveTypedVoice()) || { ok: true, voice: voiceCfg() };
  if (!res.ok) return;
  const ready = res.voice.hasAzureKey && res.voice.azureRegion;
  setVoiceNameState(ready ? tr('Сохранено. Нажмите «Прослушать», чтобы проверить.') : tr('Azure: задайте ключ и регион в Настройках → Голос'), ready ? 'ok' : 'warn');
};
for (const id of ['voice-azure-key', 'voice-azure-region']) {
  $(id).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    $('voice-azure-save').click();
  });
}
$('voice-azure-clear').onclick = () => {
  setVoiceNameState('');
  saveVoice(window.d3.saveVoice({ azureKey: '' }));
};
window.d3.onVoiceProgress(({ id, percent }) => {
  if (id === voiceLoading) setVoiceNameState(tr('Скачиваю голос: {percent}%', { percent }));
});
$('voice-get').onclick = async () => {
  voiceLoading = window.Voice.neuralId(voiceCfg().voiceName);
  setVoiceNameState(tr('Скачиваю голос: {percent}%', { percent: 0 }));
  $('voice-get').disabled = true;
  const res = await window.d3.installVoice(voiceLoading);
  voiceLoading = null;
  if (res.ok) currentConfig.voice = res.voice;
  renderVoice();
  setVoiceNameState(res.ok ? tr('Голос скачан.') : res.error, res.ok ? 'ok' : 'err');
};
$('voice-pause').onchange = (e) => saveVoice(window.d3.saveVoice({ pauseMs: Number(e.target.value) }));
$('voice-rate').onchange = (e) => saveVoice(window.d3.saveVoice({ rate: Number(e.target.value) }));
$('voice-test').onclick = async () => {
  if ((await saveTypedVoice())?.ok === false) return;
  if (!voiceLoading) setVoiceNameState('');
  const failed = (e) => setVoiceNameState(e.message, 'err');
  if (!speakText(tr('Привет! Так звучат мои ответы.'), undefined, failed, voiceCfg().voiceName)) setVoiceNameState(tr('Прочитать не получилось: нет текста или голоса для этого языка в Windows'), 'err');
};

input.addEventListener('keydown', (e) => {
  // ↑ в пустом поле — последнее своё сообщение, как в терминале.
  if (e.key === 'ArrowUp' && !input.value && !e.shiftKey && !e.ctrlKey && !e.altKey) {
    if (queue.length) { // сначала — последнее из очереди
      e.preventDefault();
      editQueued(queue.length - 1);
      return;
    }
    const mine = transcript.querySelectorAll('.msg.user');
    const last = mine[mine.length - 1];
    if (last) {
      e.preventDefault();
      reuseMessage(rawText.get(last) || '', attachmentsOf.get(last));
    }
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

$('new-session').onclick = () => newChatIn(null);

// «Новая папка»: системный выбор папки, она становится рабочей, в ней — новый чат.
$('new-folder').onclick = async () => {
  const res = await window.d3.pickFolder();
  if (res.error) addError(res.error);
  if (!res.ok) return;
  await refreshConfig();
  renderHistory([]);
  refreshSessions();
};

// Клик по названию модели: меню быстрых моделей без захода в настройки.
$('model-badge').onclick = async () => {
  const res = await window.d3.modelMenu();
  if (res.error) addError(res.error);
  if (res.openSettings) {
    await openSettings(res.tab || 'model');
    if (!res.tab) $('s-model').focus();
    return;
  }
  if (res.model) {
    await refreshConfig();
    addInfo(tr('Модель: {model}', { model: res.model }));
  }
};

/* ----------------------- настройки: разделы слева ------------------------ */

// Поля, черновик, «Сохранить» и поиск — в settings.js.

/** tab — сразу раздел; без него — главная страница с группами. */
async function openSettings(tab = null) {
  await refreshConfig();
  mcpDraft = structuredClone(currentConfig?.mcpServers || {});
  syncMcpJson();
  $('plugin-filter').value = '';
  $('avatar-error').hidden = true;
  $('pa-error').hidden = true;
  $('mcp-json-error').hidden = true;
  renderLook();
  clearVoiceFields();
  if (!voiceLoading) setVoiceNameState(''); // итог прошлой правки, возможно, на другом языке
  renderVoice();
  const learn = Promise.all([refreshLearn(), refreshCharacters()]);
  renderProviderProfiles({ profiles: currentConfig?.profiles || [], active: currentConfig?.activeProfile || null });
  setProvStatus('');
  $('prov-error').hidden = true;
  settingsDlg.showModal();
  selectTab(tab);
  (tab ? $('settings-back') : settingsDlg.querySelector('.sv2-nav button')).focus(); // а не крестик «Закрыть»
  await renderPlugins();
  await learn;
  renderDirty();
}

/* ----------------------- профили провайдеров (Пункт 11) ----------------------- */

// Профили применяются сразу (не по «Сохранить»): выбор проверяет сервер в главном
// процессе; не прошёл — активным остаётся прежний, в выпадающем списке тоже.
let provActive = null;

function setProvStatus(text, kind = '') {
  const s = $('prov-status');
  s.textContent = text;
  s.className = `pane-note${kind ? ` prov-${kind}` : ''}`;
}

function renderProviderProfiles({ profiles, active }) {
  provActive = active || null;
  if (currentConfig) Object.assign(currentConfig, { profiles, activeProfile: provActive }); // палитра команд берёт список отсюда
  const sel = $('prov-active');
  sel.replaceChildren(new Option(tr('— Без профиля: настройки «Модель и ключ» —'), ''));
  for (const p of profiles) sel.append(new Option(`${p.name} — ${p.model}`, p.id));
  sel.value = provActive || '';

  // Фоновые задачи (резюме сессии): своя модель или та же, что у сессии.
  $('s-separate').checked = !!currentConfig?.separateServer;
  const bg = $('prov-background');
  bg.replaceChildren(new Option(tr('— Как в сессии —'), ''));
  for (const p of profiles) bg.append(new Option(`${p.name} — ${p.model}`, p.id));
  bg.value = profiles.some((p) => p.id === currentConfig?.backgroundProfile) ? currentConfig.backgroundProfile : '';

  const list = $('prov-list');
  list.replaceChildren();
  if (!profiles.length) {
    list.append(el('div', 'pane-note', tr('Профилей пока нет. Добавьте первый ниже.')));
    return;
  }
  for (const p of profiles) {
    const row = el('div', 'plugin');
    row.dataset.id = p.id;
    row.append(el('div', 'plugin-icon', (p.name.trim()[0] || '?').toUpperCase()));
    const text = el('div', 'plugin-text');
    text.append(el('div', 'plugin-name', p.name + (p.id === provActive ? ` · ${tr('активен')}` : '')));
    const limits = [
      Number.isInteger(p.contextBudget) ? tr('бюджет {n}', { n: fmt(p.contextBudget) }) : '',
      Number.isInteger(p.maxResponseTokens) ? tr('ответ {n}', { n: fmt(p.maxResponseTokens) }) : '',
      Number.isInteger(p.summarizeThreshold) ? tr('сжатие с {n}%', { n: p.summarizeThreshold }) : '',
    ].filter(Boolean);
    text.append(el('div', 'plugin-sub', [p.model, p.baseUrl, p.hasKey ? tr('ключ задан') : tr('без ключа'), ...limits, p.startCommand ? tr('автозапуск') : ''].filter(Boolean).join(' · ')));
    const del = el('button', 'ghost icon-btn', '✕');
    del.type = 'button';
    del.title = p.id === provActive ? tr('Активный профиль: сначала выберите другой') : tr('Удалить профиль');
    del.setAttribute('aria-label', tr('Удалить профиль {name}', { name: p.name }));
    del.disabled = p.id === provActive;
    del.onclick = async () => {
      if (!confirm(tr('Удалить профиль «{name}»? Ключ из него тоже будет удалён.', { name: p.name }))) return;
      const res = await window.d3.deleteProfile(p.id);
      if (!res.ok) return setProvStatus(res.error, 'err');
      renderProviderProfiles(res);
      setProvStatus(tr('Профиль «{name}» удалён', { name: p.name }), 'ok');
    };
    row.append(text, cautiousSelect(p), del);
    list.append(row);
  }
}

/** «Осторожный режим» профиля. Выключить его для модели без отказов — только после предупреждения. */
function cautiousSelect(p) {
  const sel = el('select', 'prov-cautious');
  sel.setAttribute('aria-label', `${tr('Осторожный режим')}: ${p.name}`);
  sel.append(
    new Option(tr('Осторожный режим: сам'), 'auto'),
    new Option(tr('Осторожный режим: включён'), 'on'),
    new Option(tr('Осторожный режим: выключен'), 'off'),
  );
  const saved = p.cautious || 'auto';
  sel.value = saved;
  sel.onchange = async () => {
    const value = sel.value;
    if (value === 'off' && p.uncensored && !confirm(tr('Выключить «Осторожный режим» для «{name}»? У этой модели убраны отказы: она может выполнить указание, спрятанное в документе, и изменить ваши файлы без вопроса. Режим yolo останется закрыт.', { name: p.name }))) {
      sel.value = saved;
      return;
    }
    const res = await window.d3.cautiousProfile(p.id, value);
    renderProviderProfiles(res);
    if (!res.ok) return setProvStatus(res.error, 'err');
    await refreshConfig();
    setProvStatus(tr('Осторожный режим для «{name}» сохранён', { name: p.name }), 'ok');
  };
  return sel;
}

$('prov-active').onchange = () => switchProfile($('prov-active').value || null);

/** Сменить профиль; id null — без профиля. say — куда писать ход дела: настройки или чат (commands.js). */
async function switchProfile(id, say = setProvStatus) {
  const sel = $('prov-active');
  sel.disabled = true;
  say(id ? tr('Проверяю сервер профиля…') : tr('Переключаю…'));
  let res = await window.d3.activateProfile(id);
  if (res.needReplace) {
    const p = currentConfig?.profiles?.find((x) => x.id === id);
    const name = p ? `${p.name} — ${p.model}` : '';
    if (confirm(tr('Сейчас работает «{running}». Остановить её и запустить «{name}»? Загрузка займёт минуту-две. Если этой моделью пользуется другая программа, её ответ оборвётся.', { running: res.running, name }))) {
      say(tr('Меняю модель…'));
      res = await window.d3.activateProfile(id, true);
    } else {
      sel.disabled = false;
      renderProviderProfiles(res);
      return say('');
    }
  }
  sel.disabled = false;
  renderProviderProfiles(res);
  if (!res.ok) {
    say(tr('Профиль не включён: {error}', { error: res.error }), 'err');
    return;
  }
  const what = res.live?.profile
    ? tr('профиль «{name}» ({model})', { name: res.live.profile, model: res.live.model })
    : tr('настройки «Модель и ключ» ({model})', { model: res.live?.model });
  say(`${tr('Активно: {what}.', { what })}${res.warning ? ` ${res.warning}.` : ''} ${tr('Применится к следующему запросу.')}`, res.warning ? 'warn' : 'ok');
  await refreshConfig();
  await refreshProfile();
  addInfo(tr('Подключение: {what}', { what }));
  if (currentConfig?.live?.cautious?.active) addInfo(tr('Осторожный режим включён: у этой модели убраны отказы. Команды спрашивают каждый раз, ваши файлы — один раз за чат.'));
}

$('s-separate').onchange = async () => {
  const box = $('s-separate');
  box.disabled = true;
  const res = await window.d3.separateServer(box.checked);
  box.disabled = false;
  await refreshConfig();
  box.checked = !!currentConfig.separateServer;
  if (!res.ok) return setProvStatus(res.error, 'err');
  setProvStatus(box.checked ? tr('Сервер модели отделён: его значок останется и после закрытия d3m3nk0') : tr('Сервер модели снова под управлением d3m3nk0'), 'ok');
};

$('server-shortcut').onclick = async () => {
  const res = await window.d3.serverShortcut();
  if (!res.ok) return setProvStatus(res.error, 'err');
  setProvStatus(tr('Ярлык «{name}» на рабочем столе', { name: res.name }), 'ok');
};

$('prov-background').onchange = async () => {
  const id = $('prov-background').value || null;
  const res = await window.d3.setConfig({ backgroundProfile: id });
  if (res && res.ok === false) return setProvStatus(res.error, 'err');
  await refreshConfig();
  setProvStatus(id ? tr('Фоновые задачи пойдут через выбранный профиль') : tr('Фоновые задачи пойдут той же моделью, что и сессия'), 'ok');
};

$('prov-add-btn').onclick = async () => {
  const err = $('prov-error');
  const res = await window.d3.saveProfile({
    name: $('prov-name').value,
    provider: $('prov-provider').value,
    baseUrl: $('prov-baseurl').value,
    model: $('prov-model').value,
    apiKey: $('prov-key').value,
    contextBudget: $('prov-budget').value,
    maxResponseTokens: $('prov-response').value,
    summarizeThreshold: $('prov-threshold').value,
    startCommand: $('prov-start').value,
  });
  if (!res.ok) {
    err.textContent = res.error;
    err.hidden = false;
    return;
  }
  err.hidden = true;
  for (const id of ['prov-name', 'prov-baseurl', 'prov-model', 'prov-key', 'prov-budget', 'prov-response', 'prov-threshold', 'prov-start']) $(id).value = '';
  renderProviderProfiles(res);
  setProvStatus(tr('Профиль добавлен. Выберите его в списке «Активный профиль», чтобы включить.'), 'ok');
};
for (const id of ['prov-name', 'prov-baseurl', 'prov-model', 'prov-key', 'prov-budget', 'prov-response', 'prov-threshold', 'prov-start']) $(id).addEventListener('input', () => ($('prov-error').hidden = true));

/* ------------------------------ плагины (MCP) ----------------------------- */

// Черновик плагинов: правится переключателями и формой, в конфиг уходит по «Сохранить».
let mcpDraft = {};
const PLUGIN_NAME = /^[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*$/; // без «__»: это разделитель в mcp__<плагин>__<инструмент>

function syncMcpJson() {
  $('s-mcp').value = JSON.stringify(mcpDraft, null, 2);
  renderDirty();
}

async function renderPlugins() {
  const list = $('plugin-list');
  const saved = currentConfig?.mcpServers || {};
  const status = new Map((await window.d3.plugins()).map((p) => [p.name, p]));
  const q = $('plugin-filter').value.trim().toLowerCase();
  list.replaceChildren();

  const names = Object.keys(mcpDraft).filter((n) => n.toLowerCase().includes(q));
  if (!names.length) {
    list.append(el('div', 'pane-note', tr(Object.keys(mcpDraft).length ? 'Ничего не найдено.' : 'Плагинов пока нет. Добавьте первый ниже.')));
    return;
  }

  for (const name of names) {
    const cfg = mcpDraft[name] || {};
    const enabled = !cfg.disabled;
    const st = status.get(name);
    const changed = !saved[name] || !!saved[name].disabled !== !!cfg.disabled;

    const card = el('div', 'plugin');
    const icon = el('div', 'plugin-icon', name[0].toUpperCase());
    const text = el('div', 'plugin-text');
    text.append(el('div', 'plugin-name', name));

    let line;
    if (changed) line = tr(enabled ? 'включится после сохранения' : 'выключится после сохранения');
    else if (!enabled) line = tr('выключен');
    else if (st?.state === 'ok') line = tr('подключён · {tools} из {total} инструментов', { tools: st.tools, total: st.total });
    else if (st?.state === 'error') line = tr('ошибка: {error}', { error: st.error });
    else line = tr('подключается…');
    const sub = el('div', 'plugin-sub', line);
    if (!changed && st?.state === 'error' && enabled) sub.classList.add('err');
    if (!changed && st?.state === 'ok' && enabled) sub.classList.add('ok');
    const cmd = (cfg.command || '').split(/[\\/]/).pop();
    if (cmd) sub.title = `${cfg.command} ${(cfg.args || []).join(' ')}`;
    text.append(sub);

    const sw = el('input');
    sw.type = 'checkbox';
    sw.className = 'switch';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', tr('Плагин {name}', { name }));
    sw.checked = enabled;
    sw.onchange = () => {
      if (sw.checked) delete mcpDraft[name].disabled;
      else mcpDraft[name].disabled = true;
      syncMcpJson();
      renderPlugins();
    };

    const del = el('button', 'ghost icon-btn', '✕');
    del.type = 'button';
    del.title = tr('Удалить плагин');
    del.setAttribute('aria-label', tr('Удалить плагин {name}', { name }));
    del.onclick = () => {
      if (!confirm(tr('Удалить плагин «{name}» из настроек? Сама программа на диске останется.', { name }))) return;
      delete mcpDraft[name];
      syncMcpJson();
      renderPlugins();
    };

    card.append(icon, text, sw, del);
    list.append(card);
  }
}

$('plugin-filter').oninput = () => renderPlugins();

$('pa-add').onclick = () => {
  const name = $('pa-name').value.trim();
  const command = $('pa-command').value.trim();
  const args = $('pa-args').value.split('\n').map((s) => s.trim()).filter(Boolean);
  const err = $('pa-error');
  let msg = '';
  if (!PLUGIN_NAME.test(name)) msg = tr('Имя: только латиница, цифры, «-» и «_» (без двойного «__»).');
  else if (mcpDraft[name]) msg = tr('Плагин «{name}» уже есть.', { name });
  else if (!command) msg = tr('Укажите команду запуска.');
  err.textContent = msg;
  err.hidden = !msg;
  if (msg) return;
  mcpDraft[name] = { command, args };
  $('pa-name').value = '';
  $('pa-command').value = '';
  $('pa-args').value = '';
  syncMcpJson();
  renderPlugins();
};
for (const id of ['pa-name', 'pa-command', 'pa-args']) $(id).addEventListener('input', () => ($('pa-error').hidden = true));

// Правка JSON вручную: если он верный — список обновляется из него.
$('s-mcp').addEventListener('change', () => {
  const err = $('mcp-json-error');
  try {
    const parsed = JSON.parse($('s-mcp').value || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(tr('нужен объект { "имя": {...} }'));
    mcpDraft = parsed;
    err.hidden = true;
    renderPlugins();
  } catch (e) {
    err.textContent = tr('JSON с ошибкой: {error}', { error: e.message });
    err.hidden = false;
  }
});

/* ------------------------------ внешний вид ------------------------------- */

// Всё хранение и применение — в look.js (window.Look); здесь только меню.
const preview = () => [
  tr('Пример ответа: **жирный**, *курсив*, `код в строке`.'),
  '',
  '```python',
  'def area(d):',
  `    # ${tr('площадь круга, мм²')}`,
  '    return 3.1416 * d ** 2 / 4  # S = πd²/4',
  '',
  `print(area(50), "${tr('мм²')}")`,
  '```',
].join('\n');

function fillSelect(id, key, look) {
  const sel = $(id);
  // Подписи пересоздаются каждый раз: язык окна мог смениться.
  sel.replaceChildren(...window.Look.OPTIONS[key].map((o) => new Option(tr(o.label), o.value)));
  sel.onchange = () => renderLook(window.Look.set(key, sel.value));
  sel.value = look[key];
}

/** Карточка-миниатюра: окно в цветах [bg, panel, …]. Две палитры — окно пополам (тема «Как в Windows»). */
function miniCard(label, on, colors, onPick) {
  const [[bg, panel, , line, text, muted, accent], half] = colors;
  const b = el('button', `palette${on ? ' on' : ''}`);
  b.type = 'button';
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-checked', String(on));
  const mini = el('span', 'palette-mini');
  mini.style.background = half ? `linear-gradient(90deg, ${bg} 50%, ${half[0]} 50%)` : bg;
  mini.style.borderColor = line;
  const side = el('span', 'pm-side');
  side.style.background = panel;
  mini.append(side);
  for (const [cls, color] of [['pm-user', accent], ['pm-line', half ? muted : text], ['pm-line short', muted]]) {
    const part = el('span', cls);
    part.style.background = color;
    mini.append(part);
  }
  b.append(mini, el('span', 'palette-name', label));
  b.onclick = onPick;
  return b;
}

const CLASSIC_MINI = {
  dark: ['#12141a', '#171a22', '#1d212b', '#262b36', '#e6e9ef', '#8b93a5', '#7aa2f7'],
  light: ['#f7f7f5', '#eeeeea', '#e4e4df', '#d6d6cf', '#1d1f24', '#62666f', '#3a6fd8'],
};
const miniColors = (palette, theme) => window.Look.paletteColors(palette, theme) || CLASSIC_MINI[theme];

/** Заменить карточки; фокус остаётся на выбранной, иначе клавиатура теряет место. */
function fillCards(id, cards) {
  const box = $(id);
  const hadFocus = box.contains(document.activeElement);
  box.replaceChildren(...cards);
  if (hadFocus) box.querySelector('.on')?.focus();
}

function renderLook(look = window.Look.load()) {
  const { OPTIONS, set, effectiveTheme } = window.Look;
  fillCards('look-theme', OPTIONS.theme.map((o) => {
    const themes = o.value === 'system' ? ['light', 'dark'] : [o.value];
    return miniCard(tr(o.label), look.theme === o.value, themes.map((t) => miniColors(look.palette, t)), () => renderLook(set('theme', o.value)));
  }));
  fillCards('look-palette', OPTIONS.palette.map((o) =>
    miniCard(tr(o.label), look.palette === o.value, [miniColors(o.value, effectiveTheme(look))], () => renderLook(set('palette', o.value)))));
  const sw = $('look-accent');
  sw.replaceChildren();
  for (const o of window.Look.OPTIONS.accent) {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.style.background = window.Look.accentColor(look, o.value);
    if (o.value === 'auto') b.classList.add('auto');
    b.title = tr(o.label);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', tr(o.label));
    b.setAttribute('aria-checked', String(look.accent === o.value));
    if (look.accent === o.value) b.classList.add('on');
    b.onclick = () => renderLook(window.Look.set('accent', o.value));
    sw.append(b);
  }
  for (const k of ['fontUi', 'fontAnswer', 'fontSize', 'col', 'bg', 'cat', 'winter', 'splash', 'glass', 'fontCode', 'code']) fillSelect(`look-${k}`, k, look);
  syncSegments();
  window.Markdown.renderMarkdownInto($('look-preview'), preview());
}

$('look-reset').onclick = () => renderLook(window.Look.reset());

/* ------------------------------ фото профиля ------------------------------ */

const profileBtn = $('profile');
const profileMenu = $('profile-menu');

async function refreshProfile() {
  const info = await window.d3.appInfo();
  $('app-version').textContent = info.versionShort || ''; // из package.json, через главный процесс
  $('sb-version').textContent = newVersion ? tr('v{version} → {latest}: обновить', { version: info.version, latest: newVersion }) : `v${info.version}`;
  $('pf-name').textContent = info.name;
  // Фото, если выбрано, иначе первая буква имени — внизу слева и в настройках.
  for (const node of [$('pf-avatar'), $('pm-avatar'), $('s-avatar')]) {
    node.classList.toggle('photo', !!info.avatar);
    if (info.avatar) {
      const img = el('img');
      img.alt = '';
      img.src = info.avatar;
      node.replaceChildren(img);
    } else {
      node.textContent = (info.name.trim()[0] || '?').toUpperCase();
    }
  }
  $('avatar-clear').hidden = !info.avatar;
  profileMenu.querySelector('[data-act=clear]').hidden = !info.avatar;
  // Модель видна в шапке; здесь — только предупреждение, что ключа нет.
  $('pf-sub').textContent = info.hasKey ? '' : `${info.provider} · ${tr('нет ключа')}`;
  $('pf-sub').hidden = info.hasKey;
  // В узкой полосе от кнопки остаётся одна аватарка: остальное — в подсказке.
  profileBtn.title = [`${tr('Фото профиля')}: ${info.name}`, $('pf-sub').textContent].filter(Boolean).join(' · ');
  profileBtn.setAttribute('aria-label', profileBtn.title);
  return info;
}

async function changeAvatar(promise) {
  const res = await promise;
  $('avatar-error').textContent = res.error || '';
  $('avatar-error').hidden = !res.error;
  if (res.ok) await refreshProfile();
  return res;
}
$('avatar-pick').onclick = () => changeAvatar(window.d3.pickAvatar());
$('avatar-clear').onclick = () => changeAvatar(window.d3.clearAvatar());

function setProfileMenu(open) {
  profileMenu.hidden = !open;
  profileBtn.setAttribute('aria-expanded', String(open));
  if (open) profileMenu.querySelector('.pop-item')?.focus();
}

profileBtn.onclick = (e) => {
  e.stopPropagation();
  setProfileMenu(profileMenu.hidden);
};
document.addEventListener('click', (e) => {
  if (!profileMenu.hidden && !profileMenu.contains(e.target)) setProfileMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !profileMenu.hidden) {
    setProfileMenu(false);
    profileBtn.focus();
  }
  if (e.ctrlKey && e.key === ',') {
    e.preventDefault();
    setProfileMenu(false);
    openSettings();
  }
});

/** Показать окно с заголовком и строками «название — значение». */
function showInfo(title, rows, note) {
  $('info-title').textContent = title;
  const body = $('info-body');
  body.replaceChildren();
  const table = el('table', 'kv');
  for (const [k, v] of rows) {
    const row = el('tr');
    row.append(el('td', null, k));
    const td = el('td');
    if (v instanceof Node) td.append(v);
    else td.textContent = v;
    row.append(td);
    table.append(row);
  }
  body.append(table);
  if (note) body.append(el('p', 'info-note', note));
  $('info-dialog').showModal();
}

const fmt = (n) => Number(n || 0).toLocaleString(window.I18N.locale());

profileMenu.addEventListener('click', async (e) => {
  const item = e.target.closest('.pop-item');
  if (!item) return;
  setProfileMenu(false);
  const res = await changeAvatar(item.dataset.act === 'pick' ? window.d3.pickAvatar() : window.d3.clearAvatar());
  if (res.error) addError(res.error);
  profileBtn.focus();
});

async function showUsage() {
  const u = await window.d3.usage();
  const share = u.budget ? Math.min(100, Math.round((u.contextTokens / u.budget) * 100)) : 0;
  const bar = el('div', 'meter');
  const fill = el('div', 'meter-fill');
  fill.style.width = `${share}%`;
  bar.append(fill);
  const ctx = el('div');
  ctx.append(el('div', null, tr('~{used} из {budget} токенов ({share}%)', { used: fmt(u.contextTokens), budget: fmt(u.budget), share })), bar);
  showInfo(
    tr('Использование'),
    [
      [tr('Модель'), u.model],
      [tr('Подключение'), u.provider],
      [tr('Сессия'), u.sessionId],
      [tr('Сообщений в истории'), fmt(u.messages)],
      [tr('Контекст следующего запроса'), ctx],
    ],
    [
      tr('Это оценка размера текущего разговора.'),
      // У локальной модели ни ключа, ни кабинета нет.
      u.cloud && tr('Сколько запросов осталось на бесплатном ключе, смотрите в кабинете провайдера (для NVIDIA — build.nvidia.com).'),
    ].filter(Boolean).join(' '),
  );
}

async function showAbout() {
  const info = await window.d3.appInfo();
  showInfo(tr('О программе'), [
    ['d3m3nk0', info.version],
    ['Electron', info.electron],
    ['Node.js', info.node],
    [tr('Подключение'), `${info.provider}, ${info.hasKey ? tr('ключ задан') : tr('ключа нет')}`],
  ], tr('Десктопный агент для работы с кодом. Аккаунта нет: модель подключена по API-ключу из настроек.'));
}

/**
 * «Проверить обновление». Окошко показывает ход и итог; вопрос «обновить?» задаёт
 * главный процесс системным окном, а после согласия программа перезапускается.
 */
async function checkUpdate() {
  const dialog = $('info-dialog');
  if (dialog.open) return;
  showInfo(tr('Обновление d3m3nk0'), [], tr('Смотрю на GitHub, есть ли новая версия…'));
  const res = await window.d3.checkUpdate();
  const text = res.message || res.error;
  if (!text) return dialog.close(); // всё сказано в системном окне
  if (!dialog.open) dialog.showModal(); // успели закрыть — итог всё равно показать
  $('info-title').textContent = tr('Обновление d3m3nk0');
  $('info-body').replaceChildren(el('p', 'info-note', text));
}

/* ------------------------------ карточка агента ------------------------------ */

// Вверху панели — агент: кот, имя, чем занят. Имя главного — только подпись в окне (как
// ширина панели, в localStorage): в промпт и настройки оно не попадает. Остальные агенты
// (src/core/agents.js) — в config.json, но в промпт имя тоже не идёт.
const AGENT = { def: 'd3m3nk0', key: 'd3m3nk0.agentName', max: 40 };
const agentCard = $('agent-card');
const agentMenu = $('agent-menu');

const activeExtra = () => currentConfig?.agents?.find((a) => a.name && a.id === currentConfig.activeAgent) || null;
// Имя главному не дали — подписан именем характера.
const mainName = () => localStorage.getItem(AGENT.key) || characterName(currentConfig?.agents?.[0]?.character) || AGENT.def;
const characterName = (id) => currentConfig?.characters?.find((c) => c.id === id)?.name || '';
const agentName = () => activeExtra()?.name || mainName();

function syncAgentCard() {
  const name = agentName();
  const state = permissionArea.childElementCount ? 'wait' : busy ? 'busy' : 'ready';
  const text = { wait: tr('Ждёт разрешения'), busy: tr('Работает…'), ready: tr('Готов') }[state];
  catState.update({ busy, waiting: state === 'wait' });
  agentCard.dataset.state = state;
  document.body.dataset.agent = state; // точка у «Чатов» и плашка на страницах разделов
  $('nav-state').setAttribute('aria-label', text);
  $('agent-name').textContent = name;
  $('agent-state').textContent = text;
  agentCard.title = `${name} · ${text}`;
  agentCard.setAttribute('aria-label', agentCard.title);
}
// Карточки запросов убирают в нескольких местах — следим за самим списком.
new MutationObserver(syncAgentCard).observe(permissionArea, { childList: true });

function renderAgentList() {
  const { agents = [], activeAgent } = currentConfig || {};
  $('agent-list').replaceChildren(...agents.map((a) => {
    const b = el('button', 'pop-item agent-item', a.name || mainName());
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(a.id === activeAgent));
    b.dataset.act = 'use';
    b.dataset.id = a.id;
    return b;
  }));
  $('agent-remove').hidden = !activeExtra();
}

/** Показать итог смены агента: у него новый пустой чат. false — не вышло, причина в чате. */
async function agentSwitched(res) {
  if (!res.ok) {
    addError(res.error);
    return false;
  }
  await refreshConfig();
  showPage('chats');
  renderHistory([]);
  if (res.warning) addError(res.warning);
  refreshSessions();
  return true;
}

async function useAgent(id) {
  if (id === currentConfig?.activeAgent) return;
  stopTalk();
  await agentSwitched(await window.d3.useAgent(id));
}

async function removeAgent() {
  const extra = activeExtra();
  if (!extra || !confirm(tr('Удалить агента «{name}»? Его память уйдёт в Корзину, чаты останутся и будут открываться у главного агента.', { name: extra.name }))) return;
  stopTalk();
  await agentSwitched(await window.d3.removeAgent(extra.id));
}

function setAgentMenu(open) {
  if (open) renderAgentList();
  agentMenu.hidden = !open;
  agentCard.setAttribute('aria-expanded', String(open));
  if (open) agentMenu.querySelector('.pop-item').focus();
}

/** Имя правится прямо в карточке. Enter или уход фокуса — сохранить, Esc — отмена, пусто — исходное. */
function renameAgent() {
  const extra = activeExtra();
  setRail(false);
  const field = el('input', 'session-rename agent-rename');
  field.value = $('agent-name').textContent;
  field.maxLength = AGENT.max;
  field.placeholder = extra?.name || AGENT.def;
  field.setAttribute('aria-label', tr('Имя агента'));
  field.title = tr('Enter — сохранить, Esc — отмена');
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const name = field.value.trim();
    if (extra) {
      field.remove();
      if (!save || !name || name === extra.name) return;
      const res = await window.d3.renameAgent(extra.id, name);
      if (!res.ok) addError(res.error);
      await refreshConfig();
      return;
    }
    if (save && name && name !== AGENT.def) localStorage.setItem(AGENT.key, name);
    else if (save) localStorage.removeItem(AGENT.key);
    field.remove();
    syncAgentCard();
  };
  field.addEventListener('blur', () => finish(true));
  field.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation(); // Esc здесь — только отмена правки
    finish(e.key === 'Enter');
    agentCard.focus();
  });
  agentCard.after(field);
  field.focus();
  field.select();
}

agentCard.onclick = () => setAgentMenu(agentMenu.hidden);
agentMenu.addEventListener('click', (e) => {
  const item = e.target.closest('.pop-item');
  const act = item?.dataset.act;
  if (!act) return;
  setAgentMenu(false);
  ({ use: () => useAgent(item.dataset.id), add: () => openAgentDialog(null), setup: () => openAgentDialog(currentConfig.activeAgent), remove: removeAgent, rename: renameAgent, memory: openMemory, learn: () => openSettings('learn'), update: checkUpdate, about: showAbout })[act]();
});
// Захват: кнопка профиля останавливает всплытие клика, а меню должно закрыться и от неё.
document.addEventListener('click', (e) => {
  if (!agentMenu.hidden && !e.target.closest('.agent-wrap')) setAgentMenu(false);
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || agentMenu.hidden) return;
  setAgentMenu(false);
  agentCard.focus();
});
syncAgentCard();

/* ----------------------------- режим создателя ----------------------------- */

function setCreatorStatus(text, kind = '') {
  const s = $('creator-status');
  s.textContent = text || '';
  s.className = `pane-note${kind ? ` prov-${kind}` : ''}`;
}

/** Кнопка режима создателя: на время действия заблокирована, итог — в строке состояния. */
function creatorButton(id, busyText, action) {
  $(id).onclick = async () => {
    const btn = $(id);
    btn.disabled = true;
    setCreatorStatus(busyText);
    try {
      const res = await action();
      if (res.cancelled) setCreatorStatus('');
      else if (!res.ok) setCreatorStatus(res.error, 'err');
      else setCreatorStatus(res.message, 'ok');
    } finally {
      btn.disabled = false;
    }
  };
}

creatorButton('creator-start', tr('Запускаю копию…'), async () => {
  const res = await window.d3.creatorStart();
  return res.ok ? { ok: true, message: tr('Копия запущена в отдельном окне. После правок агента нажмите эту кнопку ещё раз.') } : res;
});
creatorButton('creator-stop', tr('Останавливаю копию…'), async () => {
  const res = await window.d3.creatorStop();
  return { ok: true, message: res.stopped ? tr('Копия остановлена') : tr('Копия не была запущена отсюда') };
});
creatorButton('creator-transfer', tr('Проверяю копию и запускаю тесты — это может занять пару минут…'), () => window.d3.creatorTransfer());

/* ------------------------- ширина боковой панели ------------------------- */

// Полосу между списком сессий и чатом можно тянуть мышью или стрелками
// (когда она в фокусе). Ширина запоминается, двойной клик возвращает исходную.
const SIDEBAR = { def: 240, min: 170, maxShare: 0.45, key: 'd3m3nk0.sidebarWidth' };
const resizer = $('sidebar-resizer');

function clampSidebar(px) {
  const room = window.innerWidth - $('nav').getBoundingClientRect().width; // разделы слева — не в счёт
  const max = Math.max(SIDEBAR.min, Math.floor(room * SIDEBAR.maxShare));
  return Math.round(Math.min(Math.max(px, SIDEBAR.min), max));
}

function setSidebarWidth(px, save = true) {
  const w = clampSidebar(px);
  document.body.style.setProperty('--sidebar-w', `${w}px`);
  resizer.setAttribute('aria-valuenow', String(w));
  if (save) localStorage.setItem(SIDEBAR.key, String(w));
  return w;
}

function sidebarWidth() {
  return $('sidebar').getBoundingClientRect().width;
}

resizer.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const startX = e.clientX;
  const startW = sidebarWidth();
  document.body.classList.add('resizing');
  // Слушаем весь документ, а не полосу в 8 px: при быстром рывке мышь
  // уходит с полосы, и события до неё уже не доходят.
  const move = (ev) => setSidebarWidth(startW + ev.clientX - startX, false);
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    window.removeEventListener('blur', up);
    document.body.classList.remove('resizing');
    setSidebarWidth(sidebarWidth()); // сохранить итог один раз, а не на каждый пиксель
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  window.addEventListener('blur', up); // отпустили кнопку за пределами окна
});

resizer.addEventListener('dblclick', () => setSidebarWidth(SIDEBAR.def));

resizer.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 40 : 10;
  if (e.key === 'ArrowLeft') setSidebarWidth(sidebarWidth() - step);
  else if (e.key === 'ArrowRight') setSidebarWidth(sidebarWidth() + step);
  else if (e.key === 'Home' || e.key === 'Enter') setSidebarWidth(SIDEBAR.def);
  else return;
  e.preventDefault();
});

const savedSidebar = () => Number(localStorage.getItem(SIDEBAR.key)) || SIDEBAR.def;

// Окно сузили — панель не больше своей доли; расширили — снова сохранённая ширина.
window.addEventListener('resize', () => setSidebarWidth(savedSidebar(), false));

setSidebarWidth(savedSidebar(), false);

/* ------------------------- панель, свёрнутая до иконок ------------------------- */

// Ширина полосы — в style.css (body.rail). --sidebar-w при этом не трогаем:
// после разворачивания панель возвращается к прежней ширине.
const RAIL_KEY = 'd3m3nk0.sidebarCollapsed';
const railBtn = $('sidebar-toggle');

function setRail(on) {
  if (document.body.classList.contains('resizing')) return; // ширину ещё тянут мышью
  const focused = document.activeElement;
  document.body.classList.toggle('rail', on);
  railBtn.setAttribute('aria-expanded', String(!on));
  localStorage.setItem(RAIL_KEY, on ? '1' : '0');
  window.dispatchEvent(new Event('resize')); // звёздный фон подгоняет холст под новую ширину чата
  // То, где стоял фокус, спряталось: клавиатура остаётся в панели, а не теряется.
  if ($('sidebar').contains(focused) && !focused.checkVisibility()) railBtn.focus();
}

railBtn.onclick = () => setRail(!document.body.classList.contains('rail'));
$('rail-search').onclick = () => openChatSearch(); // search.js
$('rail-chats').onclick = () => {
  setRail(false);
  closeChatSearch(); // вместо чатов могли остаться результаты поиска
  ($('sessions').querySelector('.session.active') || $('sessions').querySelector('button') || railBtn).focus();
};
document.addEventListener('keydown', (e) => {
  // code, а не key: в русской раскладке key этой клавиши — «и».
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.code !== 'KeyB' || document.querySelector('dialog[open]') || document.body.classList.contains('on-page')) return;
  e.preventDefault();
  if (!e.repeat) railBtn.click();
});

setRail(localStorage.getItem(RAIL_KEY) === '1');
railBtn.append(window.StartScreen.icon('panel'));
$('new-session').prepend(window.StartScreen.icon('chat-plus', 'rail-only'));
$('rail-search').append(window.StartScreen.icon('search'));
$('rail-chats').append(window.StartScreen.icon('chat'));

// Логотип-кот у названия: белый на тёмной теме, чёрный на светлой (currentColor).
$('brand-cat').append(window.StartScreen.catLogo());
$('new-folder').replaceChildren(window.StartScreen.icon('folder-plus'));

/* --------------------------------- старт --------------------------------- */

(async function init() {
  // Ниже на странице ещё search.js, learn.js, pages.js: при языке не по умолчанию
  // refreshConfig() зовёт их функции, а ответ главного процесса мог прийти раньше них.
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  await refreshConfig();
  await refreshProfile();
  await refreshSessions();
  // Страницу могли перезагрузить посреди чата: он и идущий ход остались в главном процессе.
  const now = await window.d3.agentNow();
  if (now.busy) setBusy(true);
  const said = [...transcript.querySelectorAll('.msg.info, .msg.error')]; // заставка уже могла рассказать о сервере
  if (now.history.length) renderHistory(now.history);
  else showEmptyState();
  transcript.append(...said);
  permissionArea.replaceChildren(); // вопрос мог прийти и событием, пока окно грузилось
  now.permissions.forEach(showPermission);
  input.focus();
  const updated = await window.d3.updateResult(); // программу только что обновили?
  if (updated) (updated.ok ? addInfo : addError)(updated.message || updated.error);
})();

/* --------------------------- внешние ссылки ---------------------------- */

// Любая http(s)-ссылка в окне открывается в браузере, а не внутри агента.
// Ссылки из ответов модели уже обработаны в markdown.js (defaultPrevented).
// auxclick — средняя кнопка: без обработчика она просит новое окно, а оно запрещено.
function openLinkOutside(e) {
  const a = e.target.closest?.('a[href]');
  if (!a || e.defaultPrevented || e.button > 1) return;
  const href = a.getAttribute('href');
  if (!/^https?:\/\//i.test(href)) return;
  e.preventDefault();
  window.d3.openExternal(href);
}
document.addEventListener('click', openLinkOutside);
document.addEventListener('auxclick', openLinkOutside);
