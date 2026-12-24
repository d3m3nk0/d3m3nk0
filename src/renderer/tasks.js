'use strict';

/**
 * Раздел «Дела»: просрочено, сегодня, позже, без срока, сделано. Добавить, изменить,
 * отметить и отложить можно руками, без модели. Даты и повторы считает ядро
 * (src/core/tasks.js), окно только показывает. $, el, tr — из app.js, showPage — из pages.js.
 */

const TASK_GROUPS = [['overdue', 'Просрочено'], ['today', 'Сегодня'], ['later', 'Позже'], ['none', 'Без срока'], ['done', 'Сделано']];
const TASK_REPEATS = [['none', 'Не повторять'], ['day', 'Каждый день'], ['weekdays', 'По будням'], ['week', 'Каждую неделю'], ['month', 'Каждый месяц']];
const TASK_SNOOZE = [['10m', '10 минут'], ['1h', 'Час'], ['morning', 'Завтра утром']];
const DONE_STEP = 10;

let taskView = null;
let taskEditing = null; // номер дела, открытого на правку: список под ним не перерисовывается
let taskHot = []; // дела из уведомления, по которому кликнули
let doneShown = DONE_STEP;

async function loadTasksPage() {
  const view = await window.d3.tasks();
  return () => drawTasks(view);
}

/** Выполнить правку; ошибка — над списком, форма остаётся. true — получилось. */
async function changeTask(op, id, input) {
  pageError('');
  const res = await window.d3.taskChange(op, id, input);
  if (!res.ok) {
    pageError(res.error);
    return false;
  }
  if (op !== 'edit' && op !== 'add') taskHot = taskHot.filter((x) => x !== id);
  if (currentPage === 'tasks') drawTasks(res.view);
  else drawOverdue(res.view);
  return true;
}

function drawOverdue(view) {
  const n = view.overdue.length;
  $('nav-overdue').hidden = !n;
  $('nav-overdue').textContent = n > 99 ? '99+' : String(n);
  $('nav-overdue').title = `${tr('Просрочено')}: ${n}`;
}

function field(tag, name, label, value) {
  const f = el(tag, `task-field task-${name}`);
  f.name = name;
  f.setAttribute('aria-label', label);
  f.title = label;
  if (value != null) f.value = value;
  return f;
}

/** Форма дела: новая (task = null) или правка. При правке уходит только изменённое. */
function taskForm(task) {
  const form = el('form', 'task-form');
  form.dataset.lang = window.I18N.getLang();
  const text = field('input', 'text', tr('Что сделать'), task?.text);
  text.placeholder = tr('Новое дело или напоминание');
  text.maxLength = 500;
  const date = field('input', 'date', tr('День'));
  date.type = 'date';
  date.value = task?.date || '';
  const time = field('input', 'time', tr('Время'));
  time.type = 'time';
  time.value = task?.time || '';
  const repeat = field('select', 'repeat', tr('Повтор'));
  repeat.append(...TASK_REPEATS.map(([value, label]) => new Option(tr(label), value)));
  repeat.value = task?.repeat || 'none';
  date.onchange = () => {
    if (date.value && !time.value) time.value = '09:00'; // без времени напоминать некогда
  };
  const save = el('button', null, tr(task ? 'Сохранить' : 'Добавить'));
  save.type = 'submit';
  form.append(text, date, time, repeat, save);
  if (task) {
    const cancel = el('button', 'ghost', tr('Отмена'));
    cancel.type = 'button';
    cancel.onclick = () => endTaskEdit(task.id);
    form.append(cancel);
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    const input = {};
    if (!task || text.value.trim() !== task.text) input.text = text.value;
    if (!task || date.value !== task.date || time.value !== task.time) {
      Object.assign(input, task && !date.value && !time.value ? { date: 'none' } : { date: date.value, time: time.value });
    }
    if (input.date !== 'none' && repeat.value !== (task?.repeat || 'none')) input.repeat = repeat.value;
    if (task && !Object.keys(input).length) return endTaskEdit(task.id);
    if (task && 'text' in input && !text.value.trim()) {
      pageError(tr('Нет текста дела'));
      save.disabled = false;
      return text.focus();
    }
    const wasEditing = taskEditing;
    if (task) taskEditing = null; // ответ перерисует список уже без формы
    const ok = await changeTask(task ? 'edit' : 'add', task?.id, input);
    save.disabled = false;
    if (!ok) {
      taskEditing = wasEditing;
      return text.focus();
    }
    if (task) return focusTask(task.id);
    form.reset();
    text.focus();
  };
  form.onkeydown = (e) => {
    if (e.key !== 'Escape' || !task) return;
    e.stopPropagation(); // Esc закрывает правку, а не страницу
    endTaskEdit(task.id);
  };
  return form;
}

function endTaskEdit(id) {
  taskEditing = null;
  pageError('');
  drawTasks(taskView);
  focusTask(id);
}

const focusTask = (id) => pageBody.querySelector(`.task[data-id="${id}"] .task-check`)?.focus();

function taskButton(className, act, label, onclick, icon) {
  const b = el('button', className, icon ? null : label);
  b.type = 'button';
  b.dataset.act = act;
  if (icon) {
    b.append(window.StartScreen.icon(icon));
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  b.onclick = onclick;
  return b;
}

function taskRow(x) {
  const row = el('div', `task task-${x.group}`);
  row.dataset.id = x.id;
  if (taskHot.includes(x.id)) row.classList.add('task-hot');
  const check = taskButton('task-check', 'done', tr(x.done ? 'Вернуть в список' : 'Отметить сделанным'), () => changeTask('done', x.id, !x.done), 'check');
  check.setAttribute('aria-pressed', String(!!x.done));
  const body = el('div', 'task-body');
  body.append(el('div', 'task-text', x.text));
  const meta = [x.when, x.repeatText, x.snoozed && tr('отложено')].filter(Boolean).join(' · ');
  if (meta) body.append(el('div', 'task-when', meta));
  const tools = el('div', 'task-tools');
  if (x.group === 'overdue') {
    const box = el('span', 'task-snooze');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', tr('Отложить'));
    box.append(el('span', 'task-snooze-label', tr('Отложить:')), ...TASK_SNOOZE.map(([kind, label]) => taskButton('ghost', kind, tr(label), () => changeTask('snooze', x.id, kind))));
    tools.append(box);
  }
  if (!x.done) {
    tools.append(taskButton('msg-tool', 'edit', tr('Изменить'), () => {
      taskEditing = null;
      drawTasks(taskView);
      taskEditing = x.id;
      const form = taskForm(x);
      pageBody.querySelector(`.task[data-id="${x.id}"]`).replaceChildren(form);
      form.elements.text.focus();
    }, 'pencil'));
  }
  // Удаление не вернуть: второй щелчок — подтверждение.
  const del = taskButton('msg-tool', 'delete', tr('Удалить'), () => {
    if (del.classList.contains('sure')) return changeTask('delete', x.id);
    del.classList.add('sure');
    del.replaceChildren(tr('Удалить?'));
  }, 'trash');
  del.onblur = () => {
    del.classList.remove('sure');
    del.replaceChildren(window.StartScreen.icon('trash'));
  };
  tools.append(del);
  row.append(check, body, tools);
  return row;
}

function drawTasks(view) {
  taskView = view;
  drawOverdue(view);
  // Обещать напоминания, пока они выключены, нельзя.
  $('page-sub').textContent = tr(view.on ? PAGES.tasks.sub : 'Напоминания выключены: уведомления не приходят, агент с делами не работает. Список можно вести руками.');
  let host = pageBody.querySelector('.task-host');
  if (host && host.dataset.lang !== window.I18N.getLang()) host = null;
  if (!host) {
    taskEditing = null;
    host = el('div', 'task-host');
    host.dataset.lang = window.I18N.getLang();
    const add = el('div', 'page-col task-add');
    add.append(taskForm(null));
    pageBody.replaceChildren(add, host);
  }
  if (taskEditing != null && host.querySelector('.task-form')) return; // набранное не теряем
  const focused = host.contains(document.activeElement) ? document.activeElement : null;
  const back = focused && { id: focused.closest('.task')?.dataset.id, act: focused.dataset.act };

  const parts = [];
  if (!view.on) {
    const turnOn = el('div', 'page-col task-off');
    turnOn.append(taskButton('ghost', 'enable', tr('Включить напоминания…'), () => openSettings('work')));
    parts.push(turnOn);
  }
  if (view.note) parts.push(el('p', 'page-col pane-note warn-note', view.note));
  for (const [key, label] of TASK_GROUPS) {
    const list = key === 'done' ? view.done.slice(0, doneShown) : view[key];
    if (!list.length) continue;
    const part = el('section', 'page-col lib-part');
    part.dataset.group = key;
    const head = el('div', 'lib-head');
    const h = el('h2', null, tr(label));
    h.append(el('span', 'page-count', String(view[key].length)));
    head.append(h);
    const box = el('div', 'lib-list');
    box.append(...list.map(taskRow));
    part.append(head, box);
    if (list.length < view[key].length) {
      part.append(taskButton('ghost lib-more', 'more', tr('Показать ещё'), () => {
        doneShown += 5 * DONE_STEP;
        drawTasks(taskView);
      }));
    }
    parts.push(part);
  }
  if (!TASK_GROUPS.some(([key]) => view[key].length)) parts.push(el('p', 'page-col page-empty', tr(view.on ? 'Дел пока нет. Добавьте здесь или скажите агенту: «напомни завтра в 9 про отчёт».' : 'Дел пока нет.')));
  host.replaceChildren(...parts);
  if (back) (host.querySelector(`.task[data-id="${back.id}"] [data-act="${back.act}"]`) || host.querySelector('.task-check') || pageBody.querySelector('.task-form input'))?.focus();
}

function refreshTasks() {
  refreshBrief(); // brief.js
  if (currentPage === 'tasks') return refreshPage();
  return window.d3.tasks().then(drawOverdue).catch(() => {}); // файл не читается: скажет сам раздел
}

window.d3.onTasksChanged(refreshTasks);
window.d3.onEvent((ev) => {
  if (ev.type === 'tool_end' && ev.name === 'todo') refreshTasks();
});

/** Клик по напоминанию: раздел «Дела», нужное дело подсвечено. Открытое окно настроек сначала закроет человек. */
window.d3.onTasksOpen(openTasksAt);

async function openTasksAt(ids) {
  const dialog = document.querySelector('dialog[open]');
  if (dialog) await new Promise((done) => dialog.addEventListener('close', done, { once: true }));
  taskHot = ids;
  if (currentPage === 'tasks') await refreshPage();
  else await showPage('tasks');
  const first = pageBody.querySelector('.task-hot');
  first?.scrollIntoView({ block: 'center' });
  first?.querySelector('.task-check')?.focus({ preventScroll: true });
}
