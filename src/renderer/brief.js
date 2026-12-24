'use strict';

/**
 * Сводка дня на стартовом экране: приветствие, просроченные дела, дела на сегодня и
 * незаконченные чаты. Сама — раз в день (brief-day.js), снова — из палитры команд.
 * Данные собирает главный процесс без модели и сети (src/core/brief.js, tasks.js).
 * Названия чатов и тексты дел — чужие данные: только textContent.
 * $, el, tr, input, insertText, openSession — из app.js, taskButton, openTasksAt — из tasks.js.
 */

const BRIEF_KEY = 'd3m3nk0.brief'; // день последнего показа
const BRIEF_TASKS = 4; // строк в каждой группе; остальное — в разделе «Дела»
const BRIEF_WHY = {
  stopped: 'ответ прерван',
  error: 'ответ кончился ошибкой',
  cut: 'ответ оборвался',
  length: 'ответ обрезан по длине',
  guard: 'агент остановился и ждёт подсказки',
  ask: 'агент ждал вашего решения',
};

let briefShown = null; // { manual, closed, data } — пока сводка на экране
let briefSeq = 0;

const onStart = () => document.body.classList.contains('starting') && !!transcript.querySelector('.empty.start');

/** Пора — показать; уже показана — обновить. Зовут при каждом возврате к стартовому экрану. */
function syncBrief() {
  const splash = $('splash');
  if (!onStart() || currentPage !== 'chats' || document.hidden || (splash && !splash.classList.contains('leaving'))) return;
  if (currentConfig?.brief !== false && window.BriefDay.due(localStorage.getItem(BRIEF_KEY))) showBrief();
  else refreshBrief();
}

async function showBrief({ manual = false } = {}) {
  localStorage.setItem(BRIEF_KEY, window.BriefDay.key()); // до ответа: второй сигнал подряд не покажет её ещё раз
  briefShown = { manual, closed: false, data: null };
  const mine = briefShown;
  await refreshBrief();
  if (briefShown === mine && !manual && !busy) catState.finish('done'); // кот рад встрече
}

/** Перечитать показанную: дело отметили, срок подошёл. Не изменилась — не трогаем: в ней может стоять фокус. */
async function refreshBrief() {
  if (!briefShown || !onStart()) return;
  const seq = ++briefSeq;
  const data = await window.d3.brief().catch((e) => ({ overdue: [], today: [], chats: [], note: String(e.message || e) }));
  if (seq !== briefSeq || !briefShown || !onStart()) return;
  if (briefShown.data && transcript.querySelector('.brief-hello') && JSON.stringify(data) === JSON.stringify(briefShown.data)) return;
  briefShown.data = data;
  drawBrief();
}

/** Со стартового экрана ушли: в новом чате того же дня сводка сама не появится. */
function dropBrief() {
  briefShown = null;
}

/** Экран строят заново (сменился язык): вернуть показанную сводку. */
function keepBrief() {
  const was = onStart() ? briefShown : null;
  return () => {
    if (!was || !onStart()) return;
    briefShown = was;
    drawBrief();
    refreshBrief(); // даты дел — уже на новом языке
  };
}

/** Из палитры: на пустом экране, а из разговора — в новом чате. */
async function openBrief() {
  showPage('chats');
  if (!onStart()) await newChatIn();
  if (!onStart()) return; // новый чат не начался: причина уже в чате
  await showBrief({ manual: true });
  transcript.querySelector('.brief')?.focus();
}

function closeBrief() {
  briefShown.closed = true;
  drawBrief();
  input.focus();
}

const isMine = (chat) => chat.agent === (currentConfig?.activeAgent || 'main');
const chatOwner = (chat) => {
  const list = currentConfig?.agents || [];
  return list.length > 1 ? list.find((a) => a.id === chat.agent)?.name || mainName() : '';
};

/** Текст для «Обсудить с агентом». Чаты других агентов сюда не входят: память у каждого своя. */
function briefText({ overdue, today, chats }) {
  const part = (title, lines) => (lines.length ? `\n\n${title}:\n${lines.map((x) => `- ${x}`).join('\n')}` : '');
  const lists = part(tr('Просрочено'), overdue.map((x) => `${x.text} (${x.when})`))
    + part(tr('Сегодня'), today.map((x) => `${x.time} — ${x.text}`))
    + part(tr('Незаконченные чаты'), chats.filter(isMine).map((c) => `${c.name} — ${tr(BRIEF_WHY[c.reason])}`));
  return lists && tr('Помоги спланировать день: с чего начать и что можно отложить?') + lists;
}

function drawBrief() {
  const start = transcript.querySelector('.empty.start');
  const { data, manual, closed } = briefShown;
  const old = start.querySelector('.brief');
  const focus = old?.contains(document.activeElement) ? { key: document.activeElement.dataset.key } : null;
  const scroll = old?.scrollTop || 0;
  for (const n of start.querySelectorAll('.brief, .brief-hello')) n.remove();
  start.querySelector('h3').before(el('p', 'brief-hello', tr(window.BriefDay.hello())));
  const { overdue, today, chats, note } = data;
  const some = overdue.length || today.length || chats.length || note;
  start.classList.toggle('with-brief', !closed && !!(some || manual));
  if (closed || !(some || manual)) {
    if (focus) input.focus();
    return;
  }

  const box = el('section', 'brief');
  box.tabIndex = -1;
  box.setAttribute('aria-label', tr('Сводка дня'));
  const close = taskButton('msg-tool brief-close', 'close', tr('Закрыть сводку'), closeBrief, 'cross');
  const text = briefText(data);
  const foot = el('div', 'brief-foot');
  if (text) {
    foot.append(taskButton('ghost', 'discuss', tr('Обсудить с агентом'), () => {
      if (!input.value.includes(text)) insertText(text, input.value.length, input.value.length);
      input.focus();
    }));
  }
  if (overdue.length || today.length) foot.append(taskButton('ghost', 'tasks', tr('Все дела'), () => showPage('tasks')));

  const list = el('div', 'brief-list');
  const group = (name, title, all, row, max = all.length) => {
    if (!all.length) return;
    const part = el('div', 'brief-part');
    part.dataset.group = name;
    const head = el('h4', null, title);
    head.append(el('span', 'page-count', String(all.length)));
    part.append(head, ...all.slice(0, max).map(row));
    if (all.length > max) part.append(taskButton('brief-more', 'more', tr('Ещё {n}', { n: all.length - max }), () => showPage('tasks')));
    list.append(part);
  };
  const taskLine = (x) => {
    const row = el('div', `brief-row task-${x.group}`);
    const done = taskButton('task-check', 'done', `${tr('Отметить сделанным')}: ${x.text}`, async () => {
      done.disabled = true;
      const res = await window.d3.taskChange('done', x.id, true).catch((e) => ({ ok: false, error: String(e.message || e) }));
      if (res.ok) drawOverdue(res.view);
      else addError(res.error);
      done.disabled = false;
      refreshBrief();
    }, 'check');
    done.dataset.key = `done:${x.id}`;
    const open = taskButton('brief-open', 'open', '', () => openTasksAt([x.id]));
    open.title = tr('Открыть в разделе «Дела»');
    open.dataset.key = `task:${x.id}`;
    open.append(el('span', 'brief-name', x.text), el('span', 'brief-note', x.group === 'today' ? x.time : x.when));
    row.append(done, open);
    return row;
  };
  group('overdue', tr('Просрочено'), overdue, taskLine, BRIEF_TASKS);
  group('today', tr('Сегодня'), today, taskLine, BRIEF_TASKS);
  group('chats', tr('Незаконченные чаты'), chats, (c) => {
    const open = taskButton('brief-open brief-chat', 'chat', '', () => openSession(c.id).catch((e) => addError(String(e.message || e))));
    open.title = tr('Открыть чат');
    open.dataset.key = `chat:${c.id}`;
    open.append(window.StartScreen.icon('chat'), el('span', 'brief-name', c.name), el('span', 'brief-note', [chatOwner(c), tr(BRIEF_WHY[c.reason])].filter(Boolean).join(' · ')));
    return open;
  });
  if (note) list.append(el('p', 'pane-note warn-note', note));
  if (today.length && !data.on) list.append(el('p', 'pane-note', tr('Напоминания выключены: в срок уведомление не придёт.')));
  if (!some) list.append(el('p', 'pane-note', tr('Всё спокойно: на сегодня дел нет, незаконченных чатов тоже.')));
  box.append(close, list);
  if (foot.childElementCount) box.append(foot);
  start.querySelector('.start-chips').before(box);
  list.scrollTop = scroll;
  if (focus) (box.querySelector(`[data-key="${focus.key}"]`) || box.querySelector('.task-check, .brief-open') || input).focus({ preventScroll: true });
}

// Когда человек вернулся: окно показали или выбрали, заставка ушла, шевельнули мышью после паузы.
window.addEventListener('focus', syncBrief);
window.addEventListener('splash-closed', syncBrief);
document.addEventListener('visibilitychange', syncBrief);
catState.on((_state, before) => {
  if (before === 'sleep') syncBrief();
});
