'use strict';

/**
 * Проверка полноты перевода по исходникам, без запуска окна.
 *
 *  - keysUsed(): все литералы-ключи в вызовах tr(...) / t(...) / I18N.tr(...)
 *    (и в тернарных внутри них) — каждый должен быть в словаре;
 *  - untranslated(): русские строковые литералы в коде интерфейса и сообщений,
 *    которых нет в словаре, — строка, забытая без tr();
 *  - htmlTexts(): русский текст разметки окна (текст и placeholder/title/aria-label).
 *
 * Комментарии вырезаются. Не всё русское в коде — интерфейс: описания
 * инструментов для модели, имя папки «Вложения», регулярные выражения,
 * транслитерация. Их список — в IGNORE (по файлу).
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const CYR = /[А-Яа-яЁё]/;

const FILES = [
  'cli.js',
  'src/main/main.js',
  'src/main/notify.js',
  'src/main/reminders.js',
  'src/main/pets.js',
  'src/main/tray.js',
  'src/main/server-tray.js',
  'src/main/side-panel.js',
  'src/renderer/app.js',
  'src/renderer/cat-state.js',
  'src/renderer/commands.js',
  'src/renderer/dock.js',
  'src/renderer/attach-view.js',
  'src/renderer/learn.js',
  'src/renderer/live-cat.js',
  'src/renderer/look.js',
  'src/renderer/markdown.js',
  'src/renderer/pages.js',
  'src/renderer/pet.js',
  'src/renderer/pets.js',
  'src/renderer/search.js',
  'src/renderer/settings.js',
  'src/renderer/snow.js',
  'src/renderer/splash.js',
  'src/renderer/tasks.js',
  'src/renderer/voice.js',
  'src/renderer/work-fold.js',
  'src/core/voice.js',
  'src/core/tts.js',
  'src/core/azure-tts.js',
  'src/core/agent.js',
  'src/core/agents.js',
  'src/core/profiles.js',
  'src/core/providers.js',
  'src/core/resilience.js',
  'src/core/attachments.js',
  'src/core/mcp.js',
  'src/core/session.js',
  'src/core/memory.js',
  'src/core/tasks.js',
  'src/core/skills.js',
  'src/core/tools.js',
  'src/core/autostart.js',
  'src/core/server-switch.js',
  'src/core/creator.js',
  'src/core/creator-guard.js',
  'src/core/summarizer.js',
  'src/core/rules.js',
  'src/core/security-scan.js',
  'src/core/scan-compare.js',
  'src/core/file-check.js',
  'src/core/network-check.js',
  'src/core/pets.js',
  'src/core/phrases.js',
  'src/core/settings.js',
  'src/core/updater.js',
  'src/core/web-page.js',
  'src/core/web-search.js',
];

// Русские литералы, которые намеренно не переводятся.
const IGNORE = {
  // Отладочные строки снимка и самопроверки окна: их читает только разработчик.
  'src/main/main.js': [/^SCREENSHOT/, /^SMOKE/, /^пустой кадр$/],
  // Подсказка модели о картинках, открытых view_image: модель понимает и так.
  'src/core/providers.js': [/^\[Не сообщение пользователя/],
  // Сетевые ошибки узнаются ещё и по старому тексту (журналы прошлых версий).
  'src/core/resilience.js': [/Сеть недоступна\|/],
  // Имя подпапки и запасное имя файла на диске — не интерфейс.
  'src/core/attachments.js': [/^Вложения$/, /^вложение$/],
  // Описания инструментов и параметров — для модели (JSON-схемы), не для человека.
  'src/core/tools.js': ['description'],
  // Буквы для поиска без учёта «ё».
  'src/renderer/search.js': [/^[её]$/],
  'src/core/memory.js': ['description'],
  // Слова для дат, которые понимает инструмент, — на всех языках сразу.
  'src/core/tasks.js': ['description', /^(?:сегодня|завтра|послезавтра|[а-я]{2}|понедельник|вторник|сред[ау]|четверг|пятниц[ау]|суббот[ау]|воскресенье)$/],
  // Журнал программы, не интерфейс.
  'src/main/reminders.js': [/Напоминания: /],
  'src/core/skills.js': ['description'],
  'src/core/security-scan.js': ['description'],
  'src/core/scan-compare.js': ['description'],
  'src/core/file-check.js': ['description'],
  'src/core/network-check.js': ['description'],
  'src/core/web-search.js': ['description'],
  // Слово «код» в списке языков подсветки: метка блока без языка.
  // Обратные кавычки Markdown (```) в коде парсера сбивают простой разбор литералов.
  'src/renderer/markdown.js': [/^~\]/, /buildInline/],
};

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/** Строковые литералы с позициями: '…', "…", `…` (без вложенных ${}). */
function literals(src) {
  const out = [];
  const re = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
  for (let m; (m = re.exec(src)); ) {
    const raw = m[1] ?? m[2] ?? m[3];
    const kind = m[1] != null ? "'" : m[2] != null ? '"' : '`';
    out.push({ raw, kind, index: m.index });
  }
  return out;
}

/** Шаблон `…${…}…`: статичный текст отдельно, выражения ${…} отдельно (со вложенными скобками). */
function splitTemplate(raw) {
  let stat = '';
  const exprs = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\') {
      stat += raw.slice(i, i + 2);
      i++;
    } else if (raw[i] === '$' && raw[i + 1] === '{') {
      let depth = 1;
      let j = i + 2;
      for (; j < raw.length && depth; j++) {
        const c = raw[j];
        if (c === "'" || c === '"' || c === '`') {
          for (j++; j < raw.length && raw[j] !== c; j++) if (raw[j] === '\\') j++;
        } else if (c === '{') depth++;
        else if (c === '}') depth--;
      }
      exprs.push(raw.slice(i + 2, j - 1));
      i = j - 1;
    } else stat += raw[i];
  }
  return { stat, exprs };
}

const unescape = (s) => s.replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n');

/** Литерал внутри описания инструмента (поле description: '…' + '…'). */
function inDescription(src, index) {
  const before = src.slice(Math.max(0, index - 400), index);
  const d = before.lastIndexOf('description:');
  if (d < 0) return false;
  // между description: и литералом — только другие литералы, плюсы, пробелы и ${…}
  const tail = before.slice(d + 'description:'.length);
  return /^(\s|\+|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*")*$/.test(tail);
}

function read(file) {
  return stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

/** Ключи из вызовов перевода: tr('…'), t('…'), I18N.tr('…'), в том числе tr(x ? '…' : '…'). */
function keysUsed() {
  const keys = [];
  for (const file of FILES) {
    const src = read(file);
    const re = /\b(?:tr|t|I18N\.tr|I18N\.t)\(\s*(?:lang\s*,\s*)?/g;
    for (let m; (m = re.exec(src)); ) {
      // аргумент до первой запятой верхнего уровня или закрывающей скобки
      let depth = 0;
      let i = re.lastIndex;
      let end = i;
      for (; end < src.length; end++) {
        const c = src[end];
        if (c === "'" || c === '"' || c === '`') {
          const q = c;
          for (end++; end < src.length && src[end] !== q; end++) if (src[end] === '\\') end++;
          continue;
        }
        if (c === '(' || c === '{' || c === '[') depth++;
        else if (c === ')' || c === '}' || c === ']') {
          if (depth === 0) break;
          depth--;
        } else if (c === ',' && depth === 0) break;
      }
      const arg = src.slice(i, end);
      for (const l of literals(arg)) {
        if (l.kind === '`' && l.raw.includes('${')) continue;
        if (CYR.test(l.raw)) keys.push({ file, key: unescape(l.raw) });
      }
    }
  }
  return keys;
}

/** Русские литералы, которых нет в словаре (has — проверка ключа словаря). */
function untranslated(has) {
  const bad = [];
  for (const file of FILES) {
    const src = read(file);
    const ignore = IGNORE[file] || [];
    for (const l of literals(src)) {
      if (!CYR.test(l.raw)) continue;
      const text = unescape(l.raw);
      if (ignore.includes('description') && inDescription(src, l.index)) continue;
      if (ignore.some((r) => r instanceof RegExp && r.test(text))) continue;
      if (l.kind === '`' && /\$\{/.test(l.raw)) {
        // Шаблон: русский текст вне ${…} — забытая строка; внутри ${…} — свои литералы.
        const { stat, exprs } = splitTemplate(l.raw);
        if (CYR.test(stat)) bad.push({ file, text: `шаблон с русским текстом: ${stat.slice(0, 80)}` });
        for (const e of exprs) {
          for (const inner of literals(e)) {
            const t = unescape(inner.raw);
            if (CYR.test(t) && !(inner.kind === '`' && t.includes('${')) && !has(t)) bad.push({ file, text: t });
          }
        }
        continue;
      }
      if (!has(text)) bad.push({ file, text });
    }
  }
  return bad;
}

/** Русский текст разметки окна, как его увидит DOM (сущности раскрыты). */
function htmlTexts() {
  const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const decode = (s) => s.replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"');
  const out = [];
  for (const m of html.matchAll(/>([^<>]+)</g)) {
    const t = decode(m[1]).trim();
    if (t && CYR.test(t)) out.push(t);
  }
  for (const m of html.matchAll(/(?:placeholder|title|aria-label)="([^"]*)"/g)) {
    const t = decode(m[1]);
    if (CYR.test(t)) out.push(t);
  }
  return out;
}

module.exports = { keysUsed, untranslated, htmlTexts, FILES };
