'use strict';

/**
 * Палитра команд (Ctrl+K) и окно «Готовые фразы».
 *
 * Своей логики у действий нет: палитра нажимает те же кнопки и зовёт те же функции, что и
 * окно, поэтому вопросы, запреты и ошибки — прежние. Разделы, настройки и сочетания берутся
 * из разметки: новая кнопка или настройка появится здесь сама. Поиск — command-search.js.
 * $, el, tr, busy и остальное — из app.js, settings.js, pages.js, dock.js.
 */

const commandsDlg = $('commands');
const commandsInput = $('commands-input');
const commandsList = $('commands-list');
const USED_KEY = 'd3m3nk0.commands';
const FIRST = ['act:new', 'act:search', 'nav:tasks', 'nav:settings', 'act:model', 'act:phrases']; // пока ничего не выбирали
const SHOWN = { recent: 6, chats: 5, phrases: 3, found: 40 };

let chatsCache = [];
let phrasesCache = [];
let shownItems = [];
let selectedId = null;
let openedFrom = null; // где стоял фокус
let openedAt = [0, 0]; // курсор в поле ввода: возврат фокуса иногда ставит его в начало
let enterHeld = false;

const loadUsed = () => {
  try {
    const used = JSON.parse(localStorage.getItem(USED_KEY));
    return used && typeof used === 'object' ? used : {};
  } catch {
    return {};
  }
};

/* ----------------------------------- пункты ---------------------------------- */

/** Название и сочетание из подсказки кнопки: «Дела (Ctrl+4)». */
function titleOf(node) {
  const [, label, keys] = /^(.*?)(?:\s*\(((?:Ctrl|Shift|Alt)\b[^)]*)\))?$/.exec(node.title.split('\n')[0]);
  return { label, keys };
}

const busyOff = () => (busy ? tr('Агент сейчас работает. Остановите его и повторите.') : '');

/** Всё, что можно выбрать сейчас. off — почему нельзя, on — уже выбрано. */
function commandItems() {
  const items = [];
  const cfg = currentConfig || {};
  const live = cfg.live || cfg;
  const add = (id, icon, label, run, more = {}) => items.push({ id, icon, label, run, ...more });
  const button = (id, icon, node, more) => add(id, icon, titleOf(node).label, () => node.click(), { keys: titleOf(node).keys, ...more });

  /* Чат */
  add('act:new', 'chat-plus', tr('Новая сессия'), () => $('new-session').click(), { off: busyOff(), words: tr('новый чат') });
  add('act:folder', 'folder-plus', tr('Новая папка'), () => $('new-folder').click(), { off: busyOff(), hint: tr('Выбрать папку проекта, в ней начнётся новый чат') });
  add('act:search', 'search', titleOf(chatSearch).label, openChatSearch, { keys: titleOf(chatSearch).keys });
  add('act:find', 'search', tr('Найти в чате'), () => openFind(), { keys: 'Ctrl+F' });
  const current = $('sessions').querySelector('.session.active');
  add('act:chat', 'chat', tr('Этот чат: переименовать, закрепить, удалить…'), () => {
    showPage('chats');
    setRail(false);
    closeChatSearch();
    current.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); // то же меню и тот же вопрос
  }, { off: current ? '' : tr('Чат ещё пуст') });
  add('act:compact', 'gauge', tr('Сжать разговор сейчас'), () => {
    showPage('chats');
    compactChat();
  }, { off: busyOff(), words: '/compact' });
  add('act:memory', 'book', tr('Что я помню о сессии'), openMemory);
  if (busy) add('act:stop', 'square', tr('Остановить ответ'), () => stopBtn.click());
  button('act:mic', 'mic', micBtn, { off: micBtn.disabled ? tr('Микрофон сейчас занят') : '' });
  button('act:talk', 'talk', talkBtn, { on: talking });

  add('act:brief', 'sun', tr('Сводка дня'), openBrief, { off: onStart() ? '' : busyOff(), hint: tr('Дела на сегодня и незаконченные чаты. Откроется на стартовом экране нового чата'), words: tr('утренняя сводка') });

  /* Фразы */
  add('act:phrase-new', 'pencil', tr('Новая фраза…'), () => openPhrases(true), { hint: tr('Набранное в поле ввода станет её текстом') });
  add('act:phrases', 'pencil', tr('Готовые фразы…'), () => openPhrases(), { hint: tr('Создать, изменить, удалить') });
  for (const p of phrasesCache) {
    add(`phrase:${p.id}`, 'copy', p.title || p.text.replace(/\s+/g, ' ').slice(0, 60), () => {
      showPage('chats');
      insertText(p.text, input.selectionEnd); // выделенное не заменяем
    }, { kind: 'phrase', group: tr('Фраза'), hint: p.text.replace(/\s+/g, ' ').slice(0, 300) });
  }

  /* Разделы и панели — кнопки слева */
  for (const b of document.querySelectorAll('#nav .nav-item')) {
    if (b.dataset.open && navTitle(b.dataset.open) === titleOf(b).label) continue; // тот же раздел есть среди настроек
    button(`nav:${b.dataset.page || b.dataset.dock || b.dataset.open || 'settings'}`, b.dataset.icon, b, {
      on: b.getAttribute('aria-current') === 'page' || b.getAttribute('aria-pressed') === 'true',
    });
  }
  if (hasMonitor) add('nav:monitor', 'server', tr('Монитор'), () => showDock('monitor'));
  button('act:rail', 'panel', railBtn, { words: tr('Боковая панель') });
  button('act:nav', 'panel', navBtn);

  /* Модель */
  add('act:model', 'chip', tr('Сменить модель'), () => $('model-badge').click(), { off: busyOff(), hint: $('model-badge').textContent });
  const profileOff = busy ? tr('Агент сейчас отвечает — смените профиль после ответа') : $('prov-active').disabled ? tr('Модель уже меняется') : '';
  if (cfg.profiles?.length) {
    for (const p of [...cfg.profiles, { id: null, name: tr('без профиля'), model: cfg.model }]) {
      const on = (cfg.activeProfile || null) === p.id;
      add(`model:${p.id || ''}`, 'chip', `${tr('Модель')}: ${p.name}`, () => on || switchFromPalette(p.id), { off: on ? '' : profileOff, on, hint: p.model });
    }
  }

  /* Доступ и режимы */
  for (const mode of Object.keys(MODE_TEXT)) {
    const on = mode === shownMode();
    const off = on ? ''
      : live.defender ? tr('В режиме «Защитник» доступ всегда ask. Выключите режим, чтобы выбрать другой.')
        : busy ? tr('Агент сейчас отвечает — смените режим после ответа')
          : mode === 'yolo' && live.cautious?.noYolo ? tr('Для этой модели yolo закрыт: у неё убраны отказы, или вы включили «Осторожный режим»') : '';
    add(`mode:${mode}`, { yolo: 'warn', 'allow-edits': 'edit' }[mode] || 'shield', `${tr('Режим доступа')}: ${mode}`, () => {
      if (on) return;
      if (mode !== 'yolo') return chooseMode(mode);
      // yolo — только из своего меню, вторым нажатием: рядом написано, чем он опасен.
      setModeMenu(true);
      modeMenu.querySelector('[data-mode="yolo"]')?.focus();
    }, { on, off, hint: tr(MODE_TEXT[mode]) });
  }
  for (const [name, icon, label, off] of [
    ['creator', 'pencil', tr('Режим создателя'), tr('Режим создателя переключается, когда агент не занят.')],
    ['defender', 'shield', tr('Режим «Защитник»'), tr('Режим «Защитник» переключается, когда агент не занят.')],
  ]) add(`act:${name}`, icon, label, () => $(`${name}-toggle`).click(), { on: !!live[name], off: busy ? off : '', hint: tr('Включить или выключить') });

  /* Вид и язык */
  for (const o of window.Look.OPTIONS.theme) {
    add(`theme:${o.value}`, 'palette', `${tr('Тема')}: ${tr(o.label)}`, () => renderLook(window.Look.set('theme', o.value)), { on: window.Look.load().theme === o.value });
  }
  for (const o of langSwitch.options) {
    const on = o.value === window.I18N.getLang();
    add(`lang:${o.value}`, 'chat', `${tr('Язык')}: ${window.I18N.LANG_NAMES[o.value]}`, () => {
      if (on) return;
      langSwitch.value = o.value;
      return langSwitch.onchange();
    }, { on, off: on ? '' : busyOff(), words: 'language langue' });
  }

  /* Агенты: пункты меню карточки */
  if (cfg.agents?.length > 1) {
    for (const a of cfg.agents) {
      const on = a.id === cfg.activeAgent;
      add(`agent:${a.id}`, 'user', `${tr('Агент')}: ${a.name || mainName()}`, () => useAgent(a.id), { on, off: on ? '' : busyOff() });
    }
  }
  for (const [act, icon, label] of [
    ['add', 'user', tr('Новый агент')], ['rename', 'pencil', tr('Переименовать агента')], ['remove', 'trash', tr('Удалить агента')],
    ['update', 'download', tr('Проверить обновление')], ['about', 'info', tr('О программе')],
  ]) {
    if (act === 'remove' && !activeExtra()) continue;
    add(`act:${act}`, icon, label, () => agentMenu.querySelector(`[data-act="${act}"]`).click(), { off: ['add', 'remove'].includes(act) ? busyOff() : '' });
  }
  for (const [place, icon, label] of [['workdir', 'folder', tr('Открыть рабочую папку')], ['help', 'help', tr('Помощь (README)')]]) {
    add(`act:${place}`, icon, label, async () => {
      const res = await window.d3.openPlace(place);
      if (!res.ok) addError(tr('Не удалось открыть: {error}', { error: res.error || place }));
    });
  }

  /* Настройки: разделы и отдельные строки */
  for (const b of settingsNav) {
    add(`tab:${b.dataset.tab}`, b.dataset.icon, navTitle(b.dataset.tab), () => openSettings(b.dataset.tab), { group: tr('Настройки'), hint: b.querySelector('.pane-note').textContent });
  }
  for (const pane of settingsPanes) {
    const tab = pane.dataset.pane;
    for (const row of pane.querySelectorAll('.look-row')) {
      const label = row.querySelector('.lr-title');
      if (!label || row.closest('.plugin-add') || row.hidden || getComputedStyle(row).display === 'none') continue;
      add(`set:${label.htmlFor || `${tab}/${label.id || [...pane.querySelectorAll('.look-row')].indexOf(row)}`}`, 'gear', label.textContent.trim(), () => openSetting(tab, row), {
        kind: 'setting', group: tr('Настройки'), hint: navTitle(tab), words: row.querySelector('.pane-note')?.textContent,
      });
    }
  }

  /* Чаты */
  for (const s of chatsCache) {
    const isOpen = s.current; // а не по списку слева: после смены чата он обновляется позже
    add(`chat:${s.id}`, 'chat', s.name || s.title || s.id, () => openSession(s.id), {
      kind: 'chat', group: tr('Чат'), on: isOpen, words: `${s.title || ''}\n${s.id}`,
      hint: [busy && !isOpen && tr('Ответ агента прервётся'), s.workdir && folderName(s.workdir)].filter(Boolean).join(' · '),
    });
  }
  return items;
}

/** Открыть настройку: раздел, её строка на виду, фокус — в поле. */
async function openSetting(tab, row) {
  await openSettings(tab);
  if (!settingsDlg.open || currentTab !== tab) return; // уже ушли
  for (let d = row.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  row.scrollIntoView({ block: 'center' });
  (row.querySelector('[role="radio"][aria-checked="true"]') || [...row.querySelectorAll('input, select, textarea, button')].find((n) => n.checkVisibility()))?.focus({ preventScroll: true });
  row.classList.add('row-hit');
  setTimeout(() => row.classList.remove('row-hit'), 1600);
}

/** Смена профиля вне настроек: ход дела — под чатом, ошибка — в чате. */
async function switchFromPalette(id) {
  showPage('chats');
  await switchProfile(id, (text, kind) => {
    if (kind === 'err' || kind === 'warn') (kind === 'err' ? addError : addInfo)(text);
    if (!busy) setPhase(kind ? null : text || null);
  });
}

/* ----------------------------------- список ---------------------------------- */

function commandSections() {
  const items = commandItems();
  const used = loadUsed();
  const query = commandsInput.value;
  if (query.trim()) return [['', window.CommandSearch.search(items, query, used).slice(0, SHOWN.found)]];
  const byId = new Map(items.map((x) => [x.id, x]));
  const weight = (x) => window.CommandSearch.weight(used, x.id);
  const recent = items.filter((x) => weight(x) > 0).sort((a, b) => weight(b) - weight(a)).slice(0, SHOWN.recent);
  for (const id of FIRST) if (recent.length < SHOWN.recent && !recent.includes(byId.get(id))) recent.push(byId.get(id));
  const rest = (kind) => items.filter((x) => x.kind === kind && !x.on && !recent.includes(x)).slice(0, SHOWN[`${kind}s`]);
  return [[tr('Недавнее и частое'), recent], [tr('Чаты'), rest('chat')], [tr('Готовые фразы'), rest('phrase')]];
}

function commandRow(x, n) {
  const row = el('div', 'cmd-item');
  row.id = `cmd-${n}`;
  row.dataset.id = x.id;
  row.setAttribute('role', 'option');
  if (x.off) row.setAttribute('aria-disabled', 'true');
  const text = el('span', 'cmd-text');
  text.append(el('span', 'cmd-label', x.label));
  if (x.off || x.hint) text.append(el('span', 'cmd-hint', x.off || x.hint));
  row.append(window.StartScreen.icon(x.icon), text);
  if (x.on) row.append(el('span', 'cmd-on', tr('сейчас')));
  if (x.group && commandsInput.value.trim()) row.append(el('span', 'cmd-group', x.group));
  if (x.keys) row.append(el('kbd', null, x.keys));
  return row;
}

/** keep — остаться на том же пункте: список обновился сам, а не из-за набранного. */
function drawCommands({ keep = false } = {}) {
  const sections = commandSections().filter(([, list]) => list.length);
  shownItems = sections.flatMap(([, list]) => list);
  let n = 0;
  commandsList.replaceChildren(...sections.flatMap(([title, list]) => {
    const rows = list.map((x) => commandRow(x, n++));
    if (!title) return rows;
    const box = el('div', 'cmd-section');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', title);
    const head = el('div', 'cmd-title', title);
    head.setAttribute('aria-hidden', 'true');
    box.append(head, ...rows);
    return [box];
  }));
  $('commands-empty').hidden = !!shownItems.length;
  $('commands-status').textContent = !shownItems.length ? tr('Ничего не найдено') : commandsInput.value.trim() ? tr('Найдено: {n}', { n: shownItems.length }) : '';
  if (!keep) commandsList.scrollTop = 0;
  selectCommand(keep ? Math.max(0, shownItems.findIndex((x) => x.id === selectedId)) : 0, keep);
}

function selectCommand(at, quiet = false) {
  selectedId = shownItems[at]?.id ?? null;
  for (const row of commandsList.querySelectorAll('.cmd-item')) {
    const on = row.id === `cmd-${at}`;
    row.setAttribute('aria-selected', String(on));
    if (on && !quiet) (at === 0 ? commandsList.firstChild : row).scrollIntoView({ block: 'nearest' });
  }
  if (selectedId) commandsInput.setAttribute('aria-activedescendant', `cmd-${at}`);
  else commandsInput.removeAttribute('aria-activedescendant');
}

function stepCommand(by, wrap) {
  const count = shownItems.length;
  if (!count) return;
  const at = shownItems.findIndex((x) => x.id === selectedId) + by;
  selectCommand(wrap ? (at + count) % count : Math.min(count - 1, Math.max(0, at)));
}

/* ------------------------------ открыть и закрыть ----------------------------- */

function openCommands() {
  openedFrom = document.activeElement;
  openedAt = [input.selectionStart, input.selectionEnd];
  for (const open of [setProfileMenu, setAgentMenu, setModeMenu, setContextMenu]) open(false);
  commandsInput.value = '';
  commandsDlg.showModal();
  commandsInput.focus();
  drawCommands();
  const later = (promise, put) => promise.then((v) => {
    put(v);
    if (commandsDlg.open) drawCommands({ keep: true });
  }).catch(() => {}); // чатов или фраз не будет, действия остаются
  later(window.d3.listSessions(), (list) => (chatsCache = list));
  later(window.d3.phrases(), (view) => (phrasesCache = view.items));
}

/** Фокус возвращает сам диалог; то место спряталось (было в меню) — в поле ввода или на страницу. */
function closeCommands() {
  commandsDlg.close();
  commandsInput.blur(); // возвращать было некуда — фокус до следующего кадра остался бы в спрятанной строке, и Ctrl+K пропал бы
  if (openedFrom && openedFrom !== document.body && document.activeElement !== openedFrom) (currentPage === 'chats' ? input : $('page-title')).focus();
  openedFrom = null;
  input.setSelectionRange(...openedAt);
}

async function runCommand(id) {
  const item = commandItems().find((x) => x.id === id); // пока выбирали, агент мог начать или закончить
  if (!item || item.off) {
    drawCommands({ keep: true });
    $('commands-status').textContent = item?.off || '';
    return;
  }
  // yolo среди недавних не предлагаем: первый пункт выбирают не глядя.
  if (id !== 'mode:yolo') localStorage.setItem(USED_KEY, JSON.stringify(window.CommandSearch.touch(loadUsed(), id)));
  closeCommands();
  try {
    await item.run();
  } catch (e) {
    addError(String(e.message || e));
  }
}

commandsInput.addEventListener('input', () => drawCommands());

commandsDlg.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.ctrlKey && e.key === ',') return closeCommands(); // дальше это сочетание открывает настройки
  const act = {
    Escape: closeCommands,
    Enter: () => {
      if (e.repeat || !selectedId) return;
      enterHeld = true;
      runCommand(selectedId);
    },
    ArrowDown: () => stepCommand(1, true),
    ArrowUp: () => stepCommand(-1, true),
    PageDown: () => stepCommand(8),
    PageUp: () => stepCommand(-8),
    Tab: () => {}, // кроме строки, фокусу здесь стоять негде
  }[e.key] || (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyK' ? () => e.repeat || closeCommands() : null);
  if (!act) return;
  e.preventDefault();
  e.stopPropagation(); // Esc закрывает палитру, а не страницу под ней
  act();
});

// Enter ещё держат, а палитры уже нет: повторы не должны отправить сообщение или нажать пункт меню.
document.addEventListener('keydown', (e) => {
  if (!enterHeld || e.key !== 'Enter') return;
  if (!e.repeat) return (enterHeld = false);
  e.preventDefault();
  e.stopPropagation();
}, true);
document.addEventListener('keyup', (e) => {
  if (e.key === 'Enter') enterHeld = false;
}, true);

commandsDlg.addEventListener('mousedown', (e) => {
  if (e.target !== commandsInput) e.preventDefault(); // фокус остаётся в строке
});
commandsDlg.addEventListener('click', (e) => {
  e.stopPropagation(); // иначе открытое отсюда меню тут же закрылось бы «кликом мимо»
  if (e.target === commandsDlg) return closeCommands();
  const row = e.target.closest('.cmd-item');
  if (row) runCommand(row.dataset.id);
});
// mousemove, а не mouseover: список, прокрученный стрелками под стоящей мышью, выбор не меняет.
commandsList.addEventListener('mousemove', (e) => {
  const row = e.target.closest('.cmd-item');
  if (row && row.dataset.id !== selectedId && (e.movementX || e.movementY)) selectCommand(Number(row.id.slice(4)), true);
});

document.addEventListener('keydown', (e) => {
  // code, а не key: сочетание не зависит от раскладки.
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.code !== 'KeyK') return;
  e.preventDefault();
  if (!e.repeat && !document.querySelector('dialog[open]') && !$('splash')) openCommands();
});

// Агент начал или закончил, пока палитра открыта: доступное меняется.
new MutationObserver(() => commandsDlg.open && drawCommands({ keep: true })).observe(document.body, { attributeFilter: ['class'] });
$('commands-icon').append(window.StartScreen.icon('search'));

/* -------------------------------- готовые фразы ------------------------------- */

const phrasesDlg = $('phrases-dialog');
const phraseName = $('phrase-name');
const phraseText = $('phrase-text');
let phraseEditing = null; // номер фразы, открытой на правку; null — новая
let phraseBase = '\n'; // что было в форме: отличие — несохранённая правка

const phraseTyped = () => `${phraseName.value}\n${phraseText.value}`;

function phraseError(text = '') {
  $('phrases-error').textContent = text;
  $('phrases-error').hidden = !text;
}

function fillPhrase(p = null) {
  phraseEditing = p?.id ?? null;
  phraseName.value = p?.title || '';
  phraseText.value = p?.text || '';
  phraseBase = phraseTyped();
  $('phrases-mode').textContent = tr(p ? 'Изменить фразу' : 'Новая фраза');
  $('phrase-save').textContent = tr(p ? 'Сохранить' : 'Добавить');
  $('phrase-cancel').hidden = !p;
  phraseError();
}

/** Набранное и не сохранённое теряем только после вопроса. */
const dropPhrase = () => phraseTyped() === phraseBase || confirm(tr('Не сохранять набранную фразу?'));

function drawPhrases({ items, note }) {
  phrasesCache = items;
  $('phrases-note').textContent = note || '';
  $('phrases-note').hidden = !note;
  const list = $('phrases-list');
  list.replaceChildren(...items.map((p) => {
    const row = el('div', 'phr-row');
    row.dataset.id = p.id;
    const text = el('div', 'cmd-text');
    if (p.title) text.append(el('span', 'cmd-label', p.title));
    text.append(el('span', p.title ? 'cmd-hint' : 'cmd-label', p.text));
    text.title = p.text;
    const tool = (act, icon, label, onclick) => {
      const b = taskButton('msg-tool', act, label, onclick, icon);
      b.setAttribute('aria-label', `${label}: ${p.title || p.text.slice(0, 60)}`);
      return b;
    };
    const edit = tool('edit', 'pencil', tr('Изменить'), () => {
      if (!dropPhrase()) return;
      fillPhrase(p);
      phraseText.focus();
    });
    const del = tool('delete', 'trash', tr('Удалить'), () => {
      if (del.classList.contains('sure')) return changePhrase('delete', p.id);
      del.classList.add('sure'); // удаление не вернуть: второй щелчок — подтверждение
      del.replaceChildren(tr('Удалить?'));
    });
    del.onblur = () => {
      del.classList.remove('sure');
      del.replaceChildren(window.StartScreen.icon('trash'));
    };
    row.append(text, edit, del);
    return row;
  }));
  if (!items.length) list.append(el('p', 'pane-note', tr('Фраз пока нет.')));
}

async function changePhrase(op, id, input) {
  phraseError();
  const res = await window.d3.phraseChange(op, id, input);
  if (!res.ok) return phraseError(res.error);
  if (op !== 'delete' || id === phraseEditing) fillPhrase();
  drawPhrases(res.view);
  (op === 'delete' ? $('phrases-close') : phraseText).focus();
}

/** fresh — сразу новая фраза; её текстом станет набранное в поле ввода. */
async function openPhrases(fresh = false) {
  fillPhrase();
  if (fresh) phraseText.value = input.value.trim();
  $('phrases-list').replaceChildren();
  phrasesDlg.showModal();
  (fresh ? phraseName : $('phrases-close')).focus();
  try {
    drawPhrases(await window.d3.phrases());
  } catch (e) {
    phraseError(String(e.message || e));
  }
}

$('phrases-form').onsubmit = async (e) => {
  e.preventDefault();
  const save = $('phrase-save');
  if (save.disabled) return;
  save.disabled = true;
  await changePhrase(phraseEditing == null ? 'add' : 'edit', phraseEditing, { title: phraseName.value, text: phraseText.value }).finally(() => (save.disabled = false));
};
$('phrase-cancel').onclick = () => {
  if (!dropPhrase()) return;
  fillPhrase();
  phraseText.focus();
};
$('phrases-close').onclick = () => dropPhrase() && phrasesDlg.close();
phrasesDlg.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault(); // иначе второй Esc подряд закрыл бы окно в обход вопроса
  e.stopPropagation();
  $('phrases-close').click();
});
