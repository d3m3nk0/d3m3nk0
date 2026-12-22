'use strict';

/**
 * Боковая панель справа: сервер модели, терминал и монитор PolyStrata.
 * Числа, оболочка и страница монитора живут в главном процессе (side-panel.js).
 * Опрос и анимация идут, только пока их видно: видеокарта нужна модели.
 * $, el, tr, fmt — из app.js.
 */

const DOCK = { def: 360, min: 300, maxShare: 0.6, chat: 420, key: 'd3m3nk0.dock' };
const dock = $('dock');
const dockSaved = (() => {
  try {
    return JSON.parse(localStorage.getItem(DOCK.key)) || {};
  } catch {
    return {};
  }
})();
let dockTab = ['server', 'terminal', 'monitor'].includes(dockSaved.tab) ? dockSaved.tab : 'server';
let dockWidth = Number(dockSaved.width) || DOCK.def;
let hasMonitor = false;

const dockOpen = () => !dock.hidden;
const saveDock = () => localStorage.setItem(DOCK.key, JSON.stringify({ open: dockOpen(), tab: dockTab, width: dockWidth }));

/* ------------------------------ открыть и закрыть ----------------------------- */

function layoutDock() {
  const w = Math.round(Math.min(Math.max(dockWidth, DOCK.min), window.innerWidth * DOCK.maxShare));
  document.body.style.setProperty('--dock-w', `${w}px`);
  const left = $('nav').offsetWidth + $('sidebar').offsetWidth;
  document.body.classList.toggle('dock-over', dockOpen() && window.innerWidth - left - w < DOCK.chat);
  placeMonitor();
}

function showDock(tab) {
  if (tab) dockTab = tab;
  if (dockTab === 'monitor' && !hasMonitor) dockTab = 'server';
  dock.hidden = false;
  drawDock();
  if (dockTab === 'terminal') openTerminal();
  tickServer();
}

function hideDock() {
  const inside = dock.contains(document.activeElement);
  dock.hidden = true;
  drawDock();
  if (inside) input.focus();
}

/** Кнопка слева: открыть свою вкладку, а повторное нажатие закрывает панель. */
function toggleDock(tab) {
  if (dockOpen() && (dockTab === tab || (tab === 'server' && dockTab === 'monitor'))) hideDock();
  else showDock(tab);
}

function drawDock() {
  document.body.classList.toggle('dock-open', dockOpen());
  $('dock-tab-monitor').hidden = !hasMonitor;
  for (const b of dock.querySelectorAll('[data-tab]')) {
    const on = b.dataset.tab === dockTab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    $(`dock-${b.dataset.tab}`).hidden = !on;
  }
  for (const b of document.querySelectorAll('#nav [data-dock]')) {
    b.setAttribute('aria-pressed', String(dockOpen() && (b.dataset.dock === 'terminal') === (dockTab === 'terminal')));
  }
  saveDock();
  layoutDock();
  window.dispatchEvent(new Event('resize')); // звёздный фон — под новую ширину чата
}

for (const b of document.querySelectorAll('#nav [data-dock]')) b.onclick = () => toggleDock(b.dataset.dock);
for (const b of dock.querySelectorAll('[data-tab]')) b.onclick = () => showDock(b.dataset.tab);
$('dock-close').onclick = hideDock;

dock.querySelector('.dock-tabs').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const tabs = [...dock.querySelectorAll('[data-tab]')].filter((b) => !b.hidden);
  const next = tabs[(tabs.findIndex((b) => b.dataset.tab === dockTab) + step + tabs.length) % tabs.length];
  showDock(next.dataset.tab);
  next.focus();
});

document.addEventListener('keydown', (e) => {
  // code, а не key: сочетание не зависит от раскладки.
  if (!e.ctrlKey || e.altKey || e.code !== 'KeyJ' || e.repeat || document.querySelector('dialog[open]') || $('splash')) return;
  e.preventDefault();
  toggleDock(e.shiftKey ? 'terminal' : 'server');
});

/* ------------------------------------ ширина ---------------------------------- */

const dockResizer = $('dock-resizer');
function setDockWidth(w) {
  dockWidth = Math.round(Math.min(Math.max(w, DOCK.min), window.innerWidth * DOCK.maxShare));
  layoutDock();
}
dockResizer.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const startX = e.clientX;
  const startW = dock.offsetWidth;
  document.body.classList.add('resizing', 'dock-sizing');
  placeMonitor(); // страница монитора забрала бы мышь себе
  const move = (ev) => setDockWidth(startW - ev.clientX + startX);
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    window.removeEventListener('blur', up);
    document.body.classList.remove('resizing', 'dock-sizing');
    drawDock();
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  window.addEventListener('blur', up);
});
dockResizer.addEventListener('dblclick', () => {
  setDockWidth(DOCK.def);
  saveDock();
});
dockResizer.addEventListener('keydown', (e) => {
  const step = { ArrowLeft: 20, ArrowRight: -20 }[e.key];
  if (!step) return;
  e.preventDefault();
  setDockWidth(dock.offsetWidth + step);
  saveDock();
});
window.addEventListener('resize', layoutDock);
new ResizeObserver(layoutDock).observe($('sidebar'));

/* ------------------------------------ монитор --------------------------------- */

let monitorShown = false;
/** Сказать главному процессу, где место страницы. Под диалогом и заставкой её прячем: она лежит выше всего. */
function placeMonitor() {
  const on = dockOpen() && dockTab === 'monitor' && hasMonitor;
  if (!on && !monitorShown) return;
  monitorShown = on;
  if (!on) return window.d3.placeMonitor(null);
  const r = $('dock-monitor').getBoundingClientRect();
  const free = !document.querySelector('dialog[open]') && !$('splash') && !document.body.classList.contains('resizing');
  window.d3.placeMonitor({ x: r.x + 1, y: r.y + 1, width: r.width - 1, height: r.height - 1 }, free);
}
new ResizeObserver(placeMonitor).observe($('dock-monitor'));
for (const d of document.querySelectorAll('dialog')) new MutationObserver(placeMonitor).observe(d, { attributeFilter: ['open'] });

/* ------------------------------------ сервер ---------------------------------- */

const navServer = document.querySelector('#nav [data-dock="server"]');
const GIB = 1024 ** 3;
const one = (n) => Number(n).toLocaleString(window.I18N.locale(), { maximumFractionDigits: 1 });
let serverTimer = null;
let serverSeq = 0;

function serverTitle(s) {
  switch (s.state) {
    case 'idle': return tr('Ждёт задачу');
    case 'on': return tr('Сервер работает');
    case 'loading': return tr('Загружает модель');
    case 'reading': return s.promptTotal && s.promptRead != null ? tr('Читает запрос · {p}%', { p: Math.min(100, Math.round((100 * s.promptRead) / s.promptTotal)) }) : tr('Читает запрос');
    case 'generating': return s.tokS ? tr('Пишет · {n} ток/с', { n: one(s.tokS) }) : tr('Пишет');
    case 'none': return tr('Локального сервера нет');
    default: return tr('Модель спит');
  }
}

function serverSub(s) {
  if (s.state === 'none') return tr('Сейчас отвечает облачная модель. Профиль с локальной моделью добавляется в «Настройки → Профили провайдеров».');
  if (s.state === 'on') return `${s.model} — ${tr('подробностей о работе этот сервер не отдаёт')}`;
  return s.model || s.name || '';
}

function drawSpeed(speed) {
  const box = $('srv-speed');
  const top = Math.max(0, ...(speed || []));
  box.hidden = !top;
  if (!top) return;
  $('srv-peak').textContent = tr('до {n} ток/с', { n: one(top) });
  const step = 300 / Math.max(1, speed.length - 1);
  const line = speed.map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)} ${(54 - (50 * v) / top).toFixed(1)}`).join('');
  $('srv-line').setAttribute('d', line);
  $('srv-area').setAttribute('d', `${line}L300 56L0 56Z`);
}

/** Полоски и плитки: узлы те же, меняются только числа — иначе ширина не перетекала бы плавно. */
function fillRows(box, rows, make, fill) {
  while (box.children.length > rows.length) box.lastChild.remove();
  rows.forEach((row, i) => fill(box.children[i] || box.appendChild(make()), row));
}

function makeMeter() {
  const node = el('div', 'srv-meter');
  const head = el('div');
  head.append(el('span'), el('b'));
  const bar = el('div', 'srv-bar');
  bar.append(el('span'));
  node.append(head, bar);
  return node;
}

function makeFact() {
  const node = el('div', 'srv-fact');
  node.append(el('b'), el('span'));
  return node;
}

function drawServer(s) {
  navServer.dataset.server = s.state;
  navServer.title = `${tr('Сервер модели (Ctrl+J)')}\n${serverTitle(s)}`;
  dock.dataset.state = s.state;
  if (hasMonitor !== !!s.monitor) {
    hasMonitor = !!s.monitor;
    if (dockOpen() && dockTab === 'monitor' && !hasMonitor) dockTab = 'server'; // сервер закрылся
    if (dockOpen()) drawDock();
  }
  if (!dockOpen() || dockTab !== 'server') return;

  // Шаг сервачка — по скорости модели: 37 ток/с — рысца, 90 — бежит со всех ног. Мелкие
  // колебания не трогаем: смена длительности дёргает анимацию.
  const buddy = $('buddy');
  if (s.state === 'generating') {
    const run = Math.min(1.1, Math.max(0.2, 17 / (s.tokS || 20)));
    const was = Number(buddy.dataset.run) || 0;
    if (Math.abs(run - was) > was * 0.2) {
      buddy.dataset.run = run;
      buddy.style.setProperty('--run', `${run.toFixed(2)}s`);
    }
  } else {
    delete buddy.dataset.run;
    buddy.style.removeProperty('--run');
  }

  const title = serverTitle(s);
  if ($('srv-title').textContent !== title) $('srv-title').textContent = title;
  $('srv-sub').textContent = serverSub(s);
  const reading = s.state === 'reading' && s.promptTotal && s.promptRead != null;
  $('srv-read').hidden = !reading;
  if (reading) $('srv-read').firstElementChild.style.width = `${Math.min(100, (100 * s.promptRead) / s.promptTotal)}%`;
  drawSpeed(s.speed);

  const gib = (m) => tr('{a} из {b} ГБ', { a: one(m.used / GIB), b: one(m.total / GIB) });
  const meters = [
    s.context && [tr('Контекст'), s.context, `${fmt(s.context.used)} / ${fmt(s.context.total)}`],
    s.vram && [tr('Память видеокарты'), s.vram, gib(s.vram)],
    s.ram && [tr('Память компьютера'), s.ram, gib(s.ram)],
  ].filter(Boolean);
  fillRows($('srv-meters'), meters, makeMeter, (node, [name, m, text]) => {
    const part = Math.min(100, (100 * m.used) / m.total);
    node.querySelector('span').textContent = name;
    node.querySelector('b').textContent = text;
    node.querySelector('.srv-bar').classList.toggle('high', part > 92);
    node.querySelector('.srv-bar span').style.width = `${part}%`;
  });

  const facts = [
    s.generated != null && s.state === 'generating' && [fmt(s.generated), tr('токенов в ответе')],
    s.state === 'idle' && s.lastTokS && [one(s.lastTokS), tr('ток/с в прошлом ответе')],
    s.queued > 0 && [fmt(s.queued), tr('в очереди')],
    s.gpu != null && [`${Math.round(s.gpu)}%`, tr('видеокарта')],
    s.temp != null && [`${Math.round(s.temp)}°`, tr('температура')],
    s.cpu != null && [`${Math.round(s.cpu)}%`, tr('процессор')],
    s.requests != null && [fmt(s.requests), tr('запросов с запуска')],
    s.output != null && [fmt(s.output), tr('токенов написано')],
  ].filter(Boolean);
  fillRows($('srv-facts'), facts, makeFact, (node, [value, name]) => {
    node.firstChild.textContent = value;
    node.lastChild.textContent = name;
  });

  const asleep = ['off', 'unloaded', 'none'].includes(s.state);
  $('srv-start').hidden = !(asleep && s.canStart);
  $('srv-stop').hidden = asleep || !s.canStart;
  $('srv-log').hidden = !s.log;
  const log = $('srv-log-text');
  if (s.log && log.textContent !== s.log) {
    const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    log.textContent = s.log;
    if (atEnd) log.scrollTop = log.scrollHeight;
  }
}

/** Открытую вкладку обновляем раз в секунду, один значок — раз в три; спрятанное окно не спрашивает. */
async function tickServer() {
  clearTimeout(serverTimer);
  if (document.hidden) return;
  const seq = ++serverSeq;
  const full = dockOpen() && dockTab === 'server';
  try {
    const s = await window.d3.serverState(full);
    if (seq !== serverSeq) return;
    drawServer(s);
    if (dockTab === 'monitor') placeMonitor(); // заставка могла только что уйти
  } catch {
    // главный процесс закрывается
  }
  if (seq === serverSeq) serverTimer = setTimeout(tickServer, full ? 1000 : 3000);
}
document.addEventListener('visibilitychange', tickServer);

async function serverAction(btn, act) {
  btn.disabled = true;
  $('srv-error').hidden = true;
  try {
    const r = await act();
    $('srv-error').textContent = r.error || '';
    $('srv-error').hidden = !!r.ok;
  } finally {
    btn.disabled = false;
    tickServer();
  }
}
$('srv-start').onclick = () => serverAction($('srv-start'), window.d3.serverStart);
$('srv-stop').onclick = () => serverAction($('srv-stop'), window.d3.serverStop);

/* ----------------------------------- терминал --------------------------------- */

const TERM_KEEP = 200000; // как в side-panel.js
const termOut = $('term-out');
const termIn = $('term-in');
const termHistory = [];
let termAt = 0;
let termReady = null;

function termPrint(text) {
  const atEnd = termOut.scrollTop + termOut.clientHeight >= termOut.scrollHeight - 12;
  termOut.append(text);
  if (termOut.childNodes.length > 400 || termOut.textContent.length > TERM_KEEP * 1.2) termOut.textContent = termOut.textContent.slice(-TERM_KEEP);
  if (atEnd) termOut.scrollTop = termOut.scrollHeight;
}

function termState({ busy: running, cwd }) {
  $('term-stop').hidden = !running;
  $('term-cwd').textContent = cwd ? `\u2066${cwd}\u2069` : ''; // обрезаем слева: важнее конец пути
  $('term-cwd').title = cwd || '';
  $('term-prompt').textContent = running ? '…' : '›';
}

function openTerminal() {
  termReady ||= window.d3.terminal().then((t) => {
    termOut.textContent = t.text;
    termOut.scrollTop = termOut.scrollHeight;
    $('term-window').hidden = !t.windows;
    termState(t);
    window.d3.onTerminalOutput(termPrint);
    window.d3.onTerminalState(termState);
  });
  termIn.focus();
}

const sizeTermIn = () => {
  termIn.style.height = 'auto';
  termIn.style.height = `${termIn.scrollHeight}px`;
};
termIn.addEventListener('input', sizeTermIn);
termIn.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    const text = termIn.value;
    if (!text.trim() && $('term-stop').hidden) return;
    if (text.trim() && termHistory.at(-1) !== text) termHistory.push(text);
    termAt = termHistory.length;
    termIn.value = '';
    termOut.scrollTop = termOut.scrollHeight;
    window.d3.terminalRun(text);
  } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !termIn.value.includes('\n')) {
    e.preventDefault();
    termAt = Math.min(termHistory.length, Math.max(0, termAt + (e.key === 'ArrowUp' ? -1 : 1)));
    termIn.value = termHistory[termAt] || '';
  } else if (e.ctrlKey && e.code === 'KeyC' && termIn.selectionStart === termIn.selectionEnd && !String(getSelection())) {
    e.preventDefault();
    window.d3.terminalStop();
  } else return;
  sizeTermIn();
});
$('term-stop').onclick = () => {
  window.d3.terminalStop();
  termIn.focus();
};
$('term-clear').onclick = () => {
  window.d3.terminalClear();
  termOut.textContent = '';
  termIn.focus();
};
$('term-window').onclick = () => window.d3.terminalWindow();

/* ------------------------------------- старт ---------------------------------- */

if (dockSaved.open) {
  showDock();
  input.focus();
} else {
  layoutDock();
  tickServer();
}
