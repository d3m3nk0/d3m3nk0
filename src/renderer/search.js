'use strict';

/**
 * Поиск в окне: Ctrl+F — по открытому чату, Ctrl+Shift+F — по всем чатам.
 *
 * Совпадения подсвечивает CSS Custom Highlight API: разметка чата не меняется,
 * поэтому поиск не мешает ответу, который в это время дописывается. Найденное в
 * сложенной работе агента раскрывается само. $, el, tr, transcript — из app.js.
 */

/* ------------------------------ по открытому чату ------------------------------ */

const findBar = $('find-bar');
const findInput = $('find-input');
let findRanges = [];
let findAt = -1;

// Длина строки сохраняется: позиции в ней — позиции в исходном тексте.
const foldCase = (s) => [...s].map((c) => { const l = c.toLowerCase(); return l.length === c.length ? l.replace('ё', 'е') : c; }).join('');

/** Совпадения в чате; слово может идти через границы <code>, <b> и ссылок. */
function collectRanges(query) {
  const q = foldCase(query);
  const ranges = [];
  if (!q) return ranges;
  for (const box of transcript.querySelectorAll('.msg, .reasoning-body, .tool-arg, .tool-input, .tool-output, .diff')) {
    const nodes = [];
    let text = '';
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push({ n, from: text.length });
      text += n.nodeValue;
    }
    const low = foldCase(text);
    const point = (pos, end) => {
      let i = nodes.findLastIndex((x) => x.from < pos || (!end && x.from === pos));
      if (i < 0) i = 0;
      return [nodes[i].n, pos - nodes[i].from];
    };
    for (let at = low.indexOf(q); at >= 0; at = low.indexOf(q, at + q.length)) {
      const r = new Range();
      r.setStart(...point(at, false));
      r.setEnd(...point(at + q.length, true));
      ranges.push(r);
    }
  }
  return ranges;
}

function paintFind() {
  CSS.highlights.delete('find');
  CSS.highlights.delete('find-now');
  if (findRanges.length) {
    CSS.highlights.set('find', new Highlight(...findRanges));
    const now = new Highlight(findRanges[findAt]);
    now.priority = 1;
    CSS.highlights.set('find-now', now);
  }
  $('find-count').textContent = findInput.value.trim() ? `${findRanges.length ? findAt + 1 : 0} / ${findRanges.length}` : '';
}

/** Показать текущее совпадение: раскрыть то, что его прячет, и прокрутить. */
function revealFind() {
  const node = findRanges[findAt]?.startContainer.parentElement;
  if (!node) return;
  for (let d = node.closest('details:not([open])'); d; d = d.parentElement.closest('details:not([open])')) d.open = true;
  const tool = node.closest('.tool:not(.open)');
  if (tool && node.closest('.tool-body')) tool.querySelector('.tool-head').click();
  node.scrollIntoView({ block: 'center' });
}

/** Искать заново. keep — остаться у того же номера (чат дописался). */
function runFind({ keep = false } = {}) {
  findRanges = collectRanges(findInput.value.trim());
  // Сначала — последнее совпадение: свежее в чате внизу.
  findAt = keep ? Math.min(Math.max(findAt, 0), findRanges.length - 1) : findRanges.length - 1;
  paintFind();
  if (!keep) revealFind();
}

function stepFind(by) {
  const at = findAt;
  runFind({ keep: true });
  if (!findRanges.length) return;
  findAt = (at + by + findRanges.length) % findRanges.length;
  paintFind();
  revealFind();
}

function openFind(query) {
  showPage('chats');
  findBar.hidden = false;
  if (query != null) findInput.value = query;
  findInput.focus();
  findInput.select();
  runFind();
}

function closeFind() {
  if (findBar.hidden) return;
  findBar.hidden = true;
  findRanges = [];
  paintFind();
  if (findBar.contains(document.activeElement) || document.activeElement === document.body) input.focus();
}

findInput.addEventListener('input', () => runFind());
findBar.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    stepFind(e.shiftKey ? 1 : -1); // Enter — к более старым, Shift+Enter — обратно
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    closeFind();
  }
});
$('find-prev').onclick = () => stepFind(-1);
$('find-next').onclick = () => stepFind(1);
$('find-close').onclick = closeFind;

/* -------------------------------- по всем чатам -------------------------------- */

const chatSearch = $('chat-search');
const chatResults = $('chat-results');
let searchTimer = null;
let searchSeq = 0;

function showChatResults(on) {
  chatResults.hidden = !on;
  $('sessions').hidden = on;
}

async function runChatSearch() {
  const query = chatSearch.value.trim();
  const seq = ++searchSeq;
  if (query.length < 2) return showChatResults(false);
  const found = await window.d3.searchSessions(query);
  if (seq !== searchSeq) return; // пока искали, набрали дальше
  chatResults.replaceChildren();
  for (const s of found) {
    const b = el('button', 'chat-hit');
    b.type = 'button';
    b.title = s.workdir || '';
    const text = el('span', 'chat-hit-text');
    text.append(s.snippet.before, el('mark', null, s.snippet.match), s.snippet.after);
    const head = el('span', 'chat-hit-head');
    head.append(el('b', null, s.name || s.title || s.id), el('span', null, String(s.count)));
    b.append(head, text);
    b.onclick = async () => {
      await openSession(s.id);
      openFind(query);
    };
    chatResults.append(b);
  }
  if (!found.length) chatResults.append(el('div', 'folder-empty', tr('Ничего не найдено')));
  showChatResults(true);
}

/** Поле поиска по чатам; из свёрнутой панели — сначала развернуть её. */
function openChatSearch() {
  showPage('chats');
  setRail(false);
  chatSearch.focus();
  chatSearch.select();
}

function closeChatSearch() {
  chatSearch.value = '';
  runChatSearch();
}

chatSearch.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runChatSearch, 200);
});
chatSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeChatSearch();
    input.focus();
  } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
    e.preventDefault();
    chatResults.querySelector('.chat-hit')?.focus();
  }
});

document.addEventListener('keydown', (e) => {
  // code, а не key: в русской раскладке key этой клавиши — «а».
  if (!e.ctrlKey || e.altKey || e.code !== 'KeyF' || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (e.shiftKey) {
    openChatSearch();
  } else if (currentPage === 'library') {
    $('page-search').select(); // на странице ищем по ней, а не по чату под ней
  } else {
    openFind();
  }
});
