'use strict';

/**
 * Разделы окна: полоса навигации слева и страницы «Библиотека», «Память и
 * скиллы» и «Дела» (tasks.js). Страница ложится поверх чата; чат под ней не пересобирается, агент
 * продолжает работать. Настройки, плагины и модели — прежние диалоги.
 * $, el, tr, fmt, showInfo, openSettings, openSession — из app.js.
 */

/* --------------------------------- навигация -------------------------------- */

const NAV_KEY = 'd3m3nk0.navCollapsed';
const NAV_ROOMY = 1100; // в окне уже этого разделы при первом запуске — только значки
const navBtn = $('nav-toggle');

function setNav(collapsed) {
  if (document.body.classList.contains('resizing')) return; // ширину соседней панели ещё тянут
  document.body.classList.toggle('nav-icons', collapsed);
  navBtn.setAttribute('aria-expanded', String(!collapsed));
  window.dispatchEvent(new Event('resize')); // доля панели с чатами и звёздный фон — по новой ширине
}

navBtn.onclick = () => {
  const collapsed = !document.body.classList.contains('nav-icons');
  localStorage.setItem(NAV_KEY, collapsed ? '1' : '0');
  setNav(collapsed);
};

/* ---------------------------------- страницы --------------------------------- */

const PAGES = {
  library: { title: 'Библиотека', sub: 'Картинки, файлы и ссылки из всех чатов — в одном месте.', load: loadLibrary },
  memory: { title: 'Память и скиллы', sub: 'Что агент помнит о вас и о работе и какие инструкции себе написал.', load: loadMemoryPage },
  tasks: { title: 'Дела', sub: 'Напоминания приходят, пока d3m3nk0 запущен. Пропущенные он покажет при следующем запуске.', load: loadTasksPage },
};
const pageBox = $('page');
const pageBody = $('page-body');
let currentPage = 'chats';
let pageSeq = 0;

function pageError(text) {
  $('page-error').textContent = text || '';
  $('page-error').hidden = !text;
}

/** Показать раздел: 'chats' — чат, иначе страница из PAGES. */
function showPage(name) {
  if (name === currentPage) return;
  currentPage = name;
  const page = PAGES[name];
  document.body.classList.toggle('on-page', !!page);
  pageBox.hidden = !page;
  syncNav();
  syncBackground();
  if (!page) {
    pageSeq++; // ответ, который ещё грузится, уже не нужен
    pageBody.replaceChildren();
    window.StartScreen.slideIn(transcript, -1);
    input.focus();
    syncBrief(); // brief.js: дела могли измениться
    return;
  }
  for (const open of [setProfileMenu, setAgentMenu, setModeMenu, setContextMenu]) open(false);
  closeFind();
  pageBody.replaceChildren();
  $('page-tabs').replaceChildren();
  pageBody.scrollTop = 0;
  window.StartScreen.slideIn(pageBox, 1);
  const ready = refreshPage();
  $('page-title').focus(); // экранный диктор читает, куда попали; Tab идёт дальше по странице
  return ready;
}

/** Перечитать открытую страницу: сменился язык, агент закончил ход, закрыли настройки. */
async function refreshPage() {
  const page = PAGES[currentPage];
  if (!page) return;
  const seq = ++pageSeq;
  $('page-title').textContent = tr(page.title);
  $('page-sub').textContent = tr(page.sub);
  $('page-search').hidden = currentPage !== 'library';
  $('page-edit').hidden = currentPage !== 'memory';
  pageError('');
  try {
    const draw = await page.load();
    if (seq === pageSeq) draw();
  } catch (e) {
    if (seq === pageSeq) pageError(String(e.message || e));
  }
}

function syncNav() {
  for (const b of document.querySelectorAll('#nav [data-page]')) {
    if (b.dataset.page === currentPage) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

for (const b of document.querySelectorAll('#nav .nav-item')) {
  b.prepend(window.StartScreen.icon(b.dataset.icon));
  if (b.dataset.dock) continue; // кнопки боковой панели — dock.js
  b.onclick = () => {
    if (b.dataset.page) showPage(b.dataset.page);
    else if (b.dataset.open === 'usage') showUsage();
    else openSettings(b.dataset.open || null); // «Настройки» — главная с группами
  };
}
navBtn.append(window.StartScreen.icon('panel'));
$('page-wait').onclick = () => showPage('chats');
$('page-edit').onclick = () => openSettings('learn');
$('settings').addEventListener('close', () => refreshPage());

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  // code, а не key: сочетания не зависят от раскладки.
  if (e.ctrlKey && !e.altKey) {
    const page = !e.shiftKey && { Digit1: 'chats', Digit2: 'library', Digit3: 'memory', Digit4: 'tasks' }[e.code];
    if (page) {
      e.preventDefault();
      showPage(page);
    } else if (e.shiftKey && e.code === 'KeyB') {
      e.preventDefault();
      if (!e.repeat) navBtn.click();
    }
  } else if (e.key === 'Escape' && currentPage !== 'chats') {
    showPage('chats');
  }
});

/* --------------------------------- библиотека -------------------------------- */

const LIB_TABS = [['all', 'Всё'], ['image', 'Картинки'], ['file', 'Файлы'], ['link', 'Ссылки']];
const LIB_FEW = { image: 8, file: 6, link: 6 }; // на вкладке «Всё»
const LIB_STEP = 60; // на своей вкладке: сразу и по кнопке «Показать ещё»
let library = [];
let libTab = 'all';
let libShown = LIB_STEP;

async function loadLibrary() {
  const list = await window.d3.library();
  return () => {
    library = list;
    drawLibrary();
  };
}

const libWhen = (ts) => (ts ? new Date(ts).toLocaleString(window.I18N.locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

/** Из какого чата вещь: клик открывает его. */
function chatLink(x) {
  const b = el('button', 'lib-chat');
  b.type = 'button';
  b.title = tr('Открыть чат');
  b.append(el('span', 'lib-chat-name', x.chat.name), el('span', 'lib-when', libWhen(x.ts)));
  // Открытый чат не перезагружаем: загрузка прервала бы идущий ответ.
  b.onclick = () => (x.current ? showPage('chats') : openSession(x.chat.id));
  return b;
}

async function revealLibrary(x) {
  pageError('');
  const res = await window.d3.revealLibrary(x.id);
  if (!res.ok) pageError(tr('Не удалось открыть: {error}', { error: res.error }));
}

function imageCard(x) {
  const card = el('div', 'lib-card');
  const pic = el('button', 'lib-pic');
  pic.type = 'button';
  pic.title = x.path;
  pic.setAttribute('aria-label', tr('Открыть картинку {name}', { name: x.name }));
  const missing = () => {
    pic.disabled = true;
    pic.replaceChildren(el('span', 'pane-note', tr('файла нет')));
  };
  if (x.exists) {
    window.d3.viewLibrary(x.id).then((res) => {
      if (!res.ok) return missing();
      const img = el('img');
      img.alt = '';
      img.src = res.data;
      pic.append(img);
    });
    pic.onclick = () => openImage(x, pic, { view: () => window.d3.viewLibrary(x.id, true), reveal: () => revealLibrary(x), fail: pageError });
  } else missing();
  const name = el('div', 'lib-name', x.name);
  name.title = x.name;
  card.append(pic, name, chatLink(x));
  return card;
}

function row(x) {
  const line = el('div', 'lib-row');
  const main = el(x.type === 'link' ? 'a' : 'button', 'lib-main');
  const ext = x.type === 'link' ? null : (/\.([a-z0-9]{1,5})$/i.exec(x.name)?.[1] || '—').toUpperCase();
  const badge = el('span', 'lib-ext', ext);
  if (!ext) badge.append(window.StartScreen.icon('link'));
  const text = el('span', 'lib-text');
  text.append(el('span', 'lib-name', x.name), el('span', 'lib-path', x.type === 'link' ? x.url : x.exists ? x.path : `${x.path} — ${tr('файла нет')}`));
  main.append(badge, text);
  if (x.type === 'link') {
    main.href = x.url; // откроет браузер: openLinkOutside в app.js
    main.title = x.url;
  } else {
    main.type = 'button';
    main.disabled = !x.exists;
    main.title = `${tr('Показать в папке')}\n${x.path}`;
    main.onclick = () => revealLibrary(x);
  }
  const copy = el('button', 'msg-tool');
  copy.type = 'button';
  copy.title = tr(x.type === 'link' ? 'Копировать ссылку' : 'Копировать путь');
  copy.setAttribute('aria-label', copy.title);
  copy.append(window.StartScreen.icon('copy'));
  copy.onclick = async () => {
    const ok = await navigator.clipboard.writeText(x.url || x.path).then(() => true, () => false);
    copy.replaceChildren(window.StartScreen.icon(ok ? 'check' : 'cross'));
    setTimeout(() => copy.replaceChildren(window.StartScreen.icon('copy')), 1200);
  };
  line.append(main, copy, chatLink(x));
  return line;
}

function drawLibrary() {
  const q = foldCase($('page-search').value.trim());
  const hits = library.filter((x) => !q || foldCase([x.name, x.path, x.url, x.chat.name].filter(Boolean).join('\n')).includes(q));
  const of = (type) => (type === 'all' ? hits : hits.filter((x) => x.type === type));

  $('page-tabs').replaceChildren(...LIB_TABS.map(([key, label]) => {
    const b = el('button', 'page-tab', tr(label));
    b.type = 'button';
    b.dataset.tab = key;
    b.setAttribute('aria-pressed', String(key === libTab));
    b.append(el('span', 'page-count', String(of(key).length)));
    b.onclick = () => openLibTab(key);
    return b;
  }));

  const parts = [];
  for (const [type, label] of LIB_TABS.slice(1)) {
    const list = of(type);
    if (!list.length || (libTab !== 'all' && libTab !== type)) continue;
    const shown = list.slice(0, libTab === 'all' ? LIB_FEW[type] : libShown);
    const part = el('section', 'page-col lib-part');
    if (libTab === 'all') {
      const head = el('div', 'lib-head');
      head.append(el('h2', null, tr(label)));
      if (shown.length < list.length) {
        const all = el('button', 'ghost', tr('Показать все: {n}', { n: list.length }));
        all.type = 'button';
        all.onclick = () => openLibTab(type);
        head.append(all);
      }
      part.append(head);
    }
    const box = el('div', type === 'image' ? 'lib-grid' : 'lib-list');
    box.append(...shown.map(type === 'image' ? imageCard : row));
    part.append(box);
    if (libTab !== 'all' && shown.length < list.length) {
      const more = el('button', 'ghost lib-more', tr('Показать ещё'));
      more.type = 'button';
      more.onclick = () => {
        libShown += LIB_STEP;
        drawLibrary();
      };
      part.append(more);
    }
    parts.push(part);
  }
  if (!parts.length) parts.push(el('p', 'page-col page-empty', tr(q ? 'Ничего не найдено' : 'Пока пусто. Здесь появятся вложения, файлы, которые записал агент, и ссылки из чатов.')));
  pageBody.replaceChildren(...parts);
}

function openLibTab(key) {
  libTab = key;
  libShown = LIB_STEP;
  drawLibrary();
  pageBody.scrollTop = 0;
  $('page-tabs').querySelector(`[data-tab=${key}]`).focus(); // кнопки построены заново
}

$('page-search').addEventListener('input', () => {
  libShown = LIB_STEP;
  drawLibrary();
});
$('page-search').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !e.target.value) return;
  e.stopPropagation(); // первый Esc очищает поиск, второй — закрывает страницу
  e.preventDefault();
  e.target.value = '';
  drawLibrary();
});

/* ------------------------------ память и скиллы ------------------------------ */

async function loadMemoryPage() {
  const view = await window.d3.learn();
  return () => {
    $('page-tabs').replaceChildren();
    const part = (title, count, cards, empty) => {
      const box = el('section', 'page-col lib-part');
      const head = el('div', 'lib-head');
      const h = el('h2', null, title);
      if (count) h.append(el('span', 'page-count', count));
      head.append(h);
      const grid = el('div', 'mem-grid');
      grid.append(...cards);
      box.append(head, cards.length ? grid : el('p', 'pane-note', empty));
      return box;
    };
    // Записи разделяет строка «§» — как в src/core/memory.js.
    const notes = (key) => view[key].split(/\n?^§[ \t]*$\n?/m).map((t) => t.trim()).filter(Boolean).map((t) => el('div', 'mem-card', t));
    const used = (key) => tr('{n} из {max} знаков', { n: fmt(view[key].length), max: fmt(view.limits[key]) });
    const skill = (s) => {
      const b = el('button', 'mem-card mem-skill');
      b.type = 'button';
      b.append(el('b', null, s.name), el('span', null, s.description));
      b.onclick = async () => {
        const res = await window.d3.readSkill(s.name);
        if (!res.ok) return pageError(res.error);
        showInfo(s.name, [], s.description);
        $('info-body').append(el('pre', 'skill-text', res.text));
      };
      return b;
    };
    const parts = [
      part(tr('О вас'), used('user'), notes('user'), tr('Пока пусто. Скажите агенту: «запомни, что…».')),
      part(tr('Заметки агента'), used('notes'), notes('notes'), tr('Пока пусто. Скажите агенту: «запомни, что…».')),
      part(tr('Скиллы'), view.skills.length ? String(view.skills.length) : '', view.skills.map(skill), tr('Пока нет: агент сохранит первый после сложной задачи.')),
    ];
    if (currentConfig?.agents?.length > 1) parts.unshift(el('p', 'page-col pane-note', tr('Память агента «{name}». Скиллы общие для всех агентов.', { name: agentName() })));
    if (!view.enabled) parts.unshift(el('p', 'page-col pane-note warn-note', tr('Память выключена: агент этого сейчас не видит. Включить — кнопка «Изменить».')));
    pageBody.replaceChildren(...parts);
  };
}

/* ----------------------------------- старт ----------------------------------- */

const savedNav = localStorage.getItem(NAV_KEY);
setNav(savedNav == null ? window.innerWidth < NAV_ROOMY : savedNav === '1');
syncNav();
refreshTasks(); // число просроченных у «Дел»
