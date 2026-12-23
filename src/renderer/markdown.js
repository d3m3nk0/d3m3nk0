'use strict';

/**
 * Маленький Markdown для ответов модели.
 *
 * Безопасность: текст модели никогда не идёт в innerHTML. Сначала он
 * разбирается в дерево (parseBlocks / parseInline), потом дерево строится
 * через createElement + textContent. Поэтому <script> или <img onerror> из
 * ответа модели показываются как обычный текст.
 *
 * Поддержано: абзацы, заголовки #–######, списки (-, *, +, 1.), цитаты >,
 * линия ---, таблицы |a|b|, блоки ```кода``` (и внутри пунктов списка, и незакрытые —
 * во время стриминга), а в строке: `код`, **жирный**, *курсив*, _курсив_, ссылки.
 */

const SAFE_URL = /^(https?:|mailto:)/i;

/* ------------------------------ подсветка кода ------------------------------ */

// Простая подсветка без внешних библиотек: строки, комментарии, числа,
// ключевые слова, вызовы функций и $переменные. Возвращает куски текста с
// типом; склеенные обратно, они дают ровно исходный код (это проверяет тест).

const NO_HIGHLIGHT = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'md', 'markdown', 'log', 'output', 'код']);
const HASH_COMMENTS = new Set(['py', 'python', 'sh', 'bash', 'shell', 'zsh', 'ps', 'ps1', 'powershell', 'pwsh', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'r', 'dockerfile', 'ini', 'conf']);
const KEYWORDS = new Set(
  ('const let var function return if else elif for while do break continue class new import from export default ' +
    'try catch finally throw async await def lambda in of is not and or None True False null true false undefined ' +
    'this self print echo param foreach switch case public private protected static void int string bool float ' +
    'double struct enum interface type extends implements yield with as pass raise except global fn mut use pub ' +
    'impl match where select begin end then local require module exports package go func defer range map')
    .split(' '),
);

function highlightCode(code, lang) {
  const text = String(code ?? '');
  const l = String(lang || '').toLowerCase();
  if (NO_HIGHLIGHT.has(l)) return [{ t: null, v: text }];
  const isJson = l === 'json' || l === 'jsonc';
  const hash = HASH_COMMENTS.has(l);
  const out = [];
  const push = (t, v) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.t === t) last.v += v;
    else out.push({ t, v });
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if ((m = rest.match(/^\/\*[\s\S]*?(\*\/|$)/)) || (m = rest.match(/^<!--[\s\S]*?(-->|$)/))) push('com', m[0]);
    else if ((m = rest.match(/^\/\/[^\n]*/)) && !isJson) push('com', m[0]);
    else if (hash && (m = rest.match(/^#[^\n]*/))) push('com', m[0]);
    else if ((m = rest.match(/^("""|''')[\s\S]*?(\1|$)/))) push('str', m[0]);
    else if ((m = rest.match(/^"(?:[^"\\\n]|\\.)*"?/)) || (m = rest.match(/^'(?:[^'\\\n]|\\.)*'?/)) || (m = rest.match(/^`(?:[^`\\]|\\.)*`?/))) push('str', m[0]);
    else if ((m = rest.match(/^(0x[0-9a-fA-F]+|\d+(?:[.,]\d+)?(?:e[+-]?\d+)?)\b/)) && !/[\w$]$/.test(text.slice(0, i))) push('num', m[0]);
    else if ((m = rest.match(/^\$[A-Za-z_][\w:]*/))) push('fn', m[0]);
    else if ((m = rest.match(/^[A-Za-z_][\w-]*/u))) {
      const word = m[0].includes('-') && !/^[A-Z][a-z]+-[A-Z]/.test(m[0]) ? m[0].match(/^[A-Za-z_]\w*/)[0] : m[0];
      const after = text.slice(i + word.length);
      if (isJson ? /^(true|false|null)$/.test(word) : KEYWORDS.has(word)) push('kw', word);
      else if (/^\s*\(/.test(after) || /^[A-Z][a-z]+-[A-Z]\w*$/.test(word)) push('fn', word); // вызов или Командлет-PowerShell
      else push(null, word);
      i += word.length;
      continue;
    } else push(null, text[i]);
    i += m ? m[0].length : 1;
  }
  return out;
}

/* --------------------------------- разбор строки -------------------------------- */

// Открывающие метки, закрывающую пару для которых ищем до конца текста
// ($$…$$, \[…\], \(…\), **…**, __…__). Если от позиции i пары нет, то и от
// любой позиции дальше её нет (искать приходится в хвосте того же текста).
// Без этой памяти каждый лишний «**» снова просматривал весь хвост, и длинный
// ответ разбирался за квадратичное время: окно подтормаживало на каждом куске стрима.
function parseInline(text) {
  const out = [];
  let buf = '';
  const dead = new Set(); // метки, для которых пары дальше в тексте уже нет
  const lazy = (rest, re, opener, needsNonSpace) => {
    if (!rest.startsWith(opener) || dead.has(opener)) return null;
    const m = rest.match(re);
    // Помечаем, только если поиск правда шёл до конца: для ** и __ сразу за
    // меткой нужен непробельный символ, иначе регулярка отказывает сразу.
    if (!m && (!needsNonSpace || /\S/.test(rest[opener.length] || ' '))) dead.add(opener);
    return m;
  };
  // Ссылка [текст](адрес): текст тянется до первой «]» или конца строки. Если
  // от «[» в позиции i ссылки нет, то и от любой «[» до этой «]» её нет —
  // запоминаем, докуда не пробовать (иначе «[» без пары — снова квадрат).
  let linkDeadUntil = 0;
  const link = (rest, at) => {
    const m = rest.match(/^\[([^\]\n]+)\]\(([^)\s]+)\)/);
    if (!m || !SAFE_URL.test(m[2])) {
      const stop = rest.slice(1).search(/[\]\n]/);
      linkDeadUntil = stop < 0 ? text.length : at + 1 + stop;
    }
    return m;
  };
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if ((m = rest.match(/^(`+)([\s\S]*?[^`])\1(?!`)/))) {
      flush();
      out.push({ t: 'code', v: m[2].trim() === '' ? m[2] : m[2].replace(/^ (.*) $/, '$1') });
      i += m[0].length;
    } else if ((m = lazy(rest, /^\$\$([\s\S]+?)\$\$/, '$$')) || (m = lazy(rest, /^\\\[([\s\S]+?)\\\]/, '\\['))) {
      flush();
      out.push({ t: 'math', v: m[1].trim(), display: true });
      i += m[0].length;
    } else if ((m = lazy(rest, /^\\\(([\s\S]+?)\\\)/, '\\('))) {
      flush();
      out.push({ t: 'math', v: m[1].trim(), display: false });
      i += m[0].length;
    } else if ((m = rest.match(/^\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?!\d)/)) && !/\d$/.test(buf)) {
      // $…$ как в Pandoc: после «$» не пробел, перед закрывающим не пробел, за ним не цифра —
      // поэтому «10$ и 20$» и «$p = …» остаются текстом.
      flush();
      out.push({ t: 'math', v: m[1], display: false });
      i += m[0].length;
    } else if (text[i] === '[' && i >= linkDeadUntil && (m = link(rest, i)) && SAFE_URL.test(m[2])) {
      flush();
      out.push({ t: 'link', text: m[1], href: m[2] });
      i += m[0].length;
    } else if ((m = lazy(rest, /^(\*\*)(?=\S)([\s\S]*?\S)\1/, '**', true) || lazy(rest, /^(__)(?=\S)([\s\S]*?\S)\1/, '__', true))) {
      flush();
      out.push({ t: 'bold', children: parseInline(m[2]) });
      i += m[0].length;
    } else if ((m = rest.match(/^\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/))) {
      flush();
      out.push({ t: 'italic', children: parseInline(m[1]) });
      i += m[0].length;
    } else if ((m = rest.match(/^_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}])/u)) && !/[\p{L}\p{N}]$/u.test(buf)) {
      flush();
      out.push({ t: 'italic', children: parseInline(m[1]) });
      i += m[0].length;
    } else {
      buf += text[i];
      i += 1;
    }
  }
  flush();
  return out;
}

/* --------------------------------- разбор блоков -------------------------------- */

// После ``` может идти не только язык: ```js title="a.js", ```{.python}. Обратных кавычек там
// нет — иначе это код в строке.
const RE_FENCE = /^\s{0,3}(`{3,}(?=[^`]*$)|~{3,})[ \t]*(.*)$/;
const RE_MATH_OPEN = /^\s{0,3}(\$\$|\\\[)/;
const RE_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const RE_UL = /^(\s*)[-*+]\s+(.*)$/;
const RE_OL = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const RE_QUOTE = /^\s{0,3}>\s?(.*)$/;
const RE_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function isBlockStart(line, next) {
  return (
    RE_FENCE.test(line) ||
    RE_MATH_OPEN.test(line) ||
    RE_HEADING.test(line) ||
    RE_HR.test(line) ||
    RE_UL.test(line) ||
    RE_OL.test(line) ||
    RE_QUOTE.test(line) ||
    (line.includes('|') && next !== undefined && RE_TABLE_SEP.test(next))
  );
}

/** Язык из строки после ```: первое слово, без «{.…}» и параметров вида title=…. */
const fenceLang = (info) => info.match(/^\{?\.?([^\s{}=,]+)(?![^\s{},])/)?.[1] || '';

/**
 * Блок кода, чья открывающая ``` стоит в строке lines[at] с отступом indent: столько же
 * убирается у кода. Закрывающей ещё нет (ответ печатается) — код идёт до конца текста.
 */
function readFence(lines, at, indent, [, fence, info]) {
  const close = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
  const lead = new RegExp(`^[ \\t]{0,${indent}}`);
  const body = [];
  let i = at + 1;
  while (i < lines.length && !close.test(lines[i])) body.push(lines[i++].replace(lead, ''));
  return { block: { type: 'code', lang: fenceLang(info), text: body.join('\n') }, next: i + 1 };
}

function parseBlocks(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Формула отдельным блоком: $$ … $$ или \[ … \] (в одну строку или в несколько).
    if (RE_MATH_OPEN.test(line)) {
      const t = line.trim();
      const close = t.startsWith('$$') ? '$$' : '\\]';
      const first = t.slice(2);
      const endHere = first.indexOf(close);
      if (endHere >= 0 && first.slice(endHere + 2).trim() === '') {
        blocks.push({ type: 'math', tex: first.slice(0, endHere).trim() });
        i += 1;
        continue;
      }
      if (endHere < 0) {
        const body = [first];
        let j = i + 1;
        while (j < lines.length && !lines[j].includes(close)) body.push(lines[j++]);
        if (j < lines.length) {
          body.push(lines[j].slice(0, lines[j].indexOf(close)));
          blocks.push({ type: 'math', tex: body.join('\n').trim() });
          i = j + 1;
          continue;
        }
        // Не закрыта (ответ ещё печатается) — пока показываем как текст.
      }
    }

    if ((m = line.match(RE_FENCE))) {
      const { block, next } = readFence(lines, i, line.search(/\S/), m);
      blocks.push(block);
      i = next;
      continue;
    }

    if ((m = line.match(RE_HEADING))) {
      blocks.push({ type: 'heading', level: m[1].length, inline: parseInline(m[2]) });
      i += 1;
      continue;
    }

    if (RE_HR.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line).map(parseInline);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]).map(parseInline));
        i += 1;
      }
      blocks.push({ type: 'table', head, rows });
      continue;
    }

    if (RE_UL.test(line) || RE_OL.test(line)) {
      const ordered = !RE_UL.test(line);
      const start = ordered ? Number(line.match(RE_OL)[2]) : 1;
      const items = [];
      const levels = []; // отступы открытых уровней: «1. » сдвигает вложенное на 3 пробела, «- » — на 2
      const base = (line.match(/^\s*/)[0]).replace(/\t/g, '  ').length;
      while (i < lines.length) {
        const l = lines[i];
        const um = l.match(RE_UL);
        const om = l.match(RE_OL);
        const last = items.at(-1);
        // Код внутри пункта: с отступом под ним или сразу после «- ».
        const text = um ? um[2] : om ? om[3] : last && /^\s{2,}/.test(l) ? l.trim() : '';
        const fence = text.match(RE_FENCE);
        const code = fence && readFence(lines, i, l.length - text.length, fence);
        if (um || om) {
          const indent = (um ? um[1] : om[1]).replace(/\t/g, '  ').length;
          while (levels.length > 1 && indent < levels.at(-1)) levels.pop();
          if (!levels.length || indent >= levels.at(-1) + 2) levels.push(indent);
          items.push({ depth: levels.length - 1, ordered: !um, num: um ? 1 : Number(om[2]), inline: code ? '' : text, blocks: code ? [code.block] : [] });
          i = code ? code.next : i + 1;
        } else if (code) {
          last.blocks.push(code.block);
          i = code.next;
        } else if (text) { // продолжение пункта
          const after = last.blocks.at(-1); // текст после кода — отдельным абзацем
          if (after?.type === 'code') last.blocks.push({ type: 'para', inline: text });
          else if (after) after.inline += `\n${text}`;
          else last.inline += `\n${text}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({
        type: 'list',
        ordered,
        start,
        shift: Math.min(Math.floor(base / 2), 4), // список после пустой строки: отступ без внешнего пункта
        items: items.map((it) => ({
          ...it,
          inline: parseInline(it.inline),
          blocks: it.blocks.map((b) => (b.type === 'para' ? { ...b, inline: parseInline(b.inline) } : b)),
        })),
      });
      continue;
    }

    if (RE_QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        body.push(lines[i].match(RE_QUOTE)[1]);
        i += 1;
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(body.join('\n')) });
      continue;
    }

    const para = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'para', inline: parseInline(para.join('\n')) });
  }
  return blocks;
}

/* -------------------------------- построение DOM -------------------------------- */

/**
 * Формула через KaTeX (window.katex из node_modules). trust: false — команды
 * вроде \href и \includegraphics запрещены, так что формула модели не может
 * вставить ссылку или картинку. Ошибка в TeX — красный текст формулы, не падение.
 */
function renderTex(tex, display) {
  const el = document.createElement(display ? 'div' : 'span');
  el.className = display ? 'math math-block' : 'math';
  const k = typeof window !== 'undefined' ? window.katex : null;
  if (!k) {
    el.textContent = display ? `$$${tex}$$` : `$${tex}$`;
    return el;
  }
  try {
    k.render(tex, el, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', output: 'htmlAndMathml' });
  } catch {
    el.textContent = tex;
  }
  el.title = tex; // исходный TeX — при наведении
  return el;
}

function buildInline(tokens, parent, hooks) {
  for (const tk of tokens) {
    if (tk.t === 'text') parent.append(document.createTextNode(tk.v));
    else if (tk.t === 'math') parent.append(renderTex(tk.v, tk.display));
    else if (tk.t === 'code') {
      const c = document.createElement('code');
      c.textContent = tk.v;
      parent.append(c);
    } else if (tk.t === 'bold' || tk.t === 'italic') {
      const n = document.createElement(tk.t === 'bold' ? 'strong' : 'em');
      buildInline(tk.children, n, hooks);
      parent.append(n);
    } else if (tk.t === 'link') {
      const a = document.createElement('a');
      a.textContent = tk.text;
      a.href = tk.href;
      a.title = tk.href;
      a.onclick = (e) => {
        e.preventDefault();
        hooks.openLink?.(tk.href);
      };
      parent.append(a);
    }
  }
}

function buildBlocks(blocks, parent, hooks) {
  for (const b of blocks) {
    if (b.type === 'math') {
      parent.append(renderTex(b.tex, true));
    } else if (b.type === 'para') {
      const p = document.createElement('p');
      buildInline(b.inline, p, hooks);
      parent.append(p);
    } else if (b.type === 'heading') {
      const h = document.createElement(`h${Math.min(b.level + 2, 6)}`); // h1 модели → h3: не кричать
      buildInline(b.inline, h, hooks);
      parent.append(h);
    } else if (b.type === 'hr') {
      parent.append(document.createElement('hr'));
    } else if (b.type === 'quote') {
      const q = document.createElement('blockquote');
      buildBlocks(b.blocks, q, hooks);
      parent.append(q);
    } else if (b.type === 'list') {
      // Вложенный список — свой <ol>/<ul> внутри пункта: у него свой счёт.
      const open = []; // [{ list, ordered, li }] по уровням
      for (const it of b.items) {
        open.length = Math.min(open.length, it.depth + 1);
        let level = open[it.depth];
        if (!level || level.ordered !== it.ordered) {
          const list = document.createElement(it.ordered ? 'ol' : 'ul');
          if (it.ordered && it.num !== 1) list.start = it.num;
          if (!it.depth && b.shift) list.style.marginLeft = `${b.shift * 18}px`;
          (it.depth ? open[it.depth - 1].li : parent).append(list);
          level = open[it.depth] = { list, ordered: it.ordered };
        }
        level.li = document.createElement('li');
        buildInline(it.inline, level.li, hooks);
        buildBlocks(it.blocks, level.li, hooks);
        level.list.append(level.li);
      }
    } else if (b.type === 'table') {
      const wrap = document.createElement('div');
      wrap.className = 'md-table';
      const table = document.createElement('table');
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const cell of b.head) {
        const th = document.createElement('th');
        buildInline(cell, th, hooks);
        hr.append(th);
      }
      thead.append(hr);
      const tbody = document.createElement('tbody');
      for (const row of b.rows) {
        const tr = document.createElement('tr');
        for (const cell of row) {
          const td = document.createElement('td');
          buildInline(cell, td, hooks);
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      parent.append(wrap);
    } else if (b.type === 'code') {
      const box = document.createElement('div');
      box.className = 'codeblock';
      const head = document.createElement('div');
      head.className = 'code-head';
      const lang = document.createElement('span');
      lang.textContent = b.lang || window.I18N.tr('код');
      const copy = document.createElement('button');
      copy.type = 'button'; // внутри формы (пример в настройках) иначе закрывает окно
      copy.className = 'ghost copy';
      copy.textContent = window.I18N.tr('Копировать');
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(b.text);
          copy.textContent = window.I18N.tr('Скопировано');
        } catch {
          copy.textContent = window.I18N.tr('Не вышло');
        }
        setTimeout(() => (copy.textContent = window.I18N.tr('Копировать')), 1500);
      };
      head.append(lang, copy);
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      for (const tk of highlightCode(b.text, b.lang)) {
        if (!tk.t) code.append(document.createTextNode(tk.v));
        else {
          const span = document.createElement('span');
          span.className = `tk-${tk.t}`;
          span.textContent = tk.v;
          code.append(span);
        }
      }
      pre.append(code);
      box.append(head, pre);
      parent.append(box);
    }
  }
}

/** Отрисовать Markdown в элемент target (старое содержимое заменяется). */
function renderMarkdownInto(target, text, hooks = {}) {
  const frag = document.createDocumentFragment();
  buildBlocks(parseBlocks(text), frag, hooks);
  target.replaceChildren(frag);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseBlocks, parseInline, highlightCode };
} else {
  window.Markdown = { renderMarkdownInto, parseBlocks, parseInline, highlightCode };
}
