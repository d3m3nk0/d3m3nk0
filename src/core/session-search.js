'use strict';

/**
 * Поиск по всем чатам: подстрока без учёта регистра в тексте сообщений
 * (вопросы и ответы; вывод инструментов не ищем — там целые файлы).
 * Без модели и без индекса: журналы читаются по одному, не держа окно.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { SESSIONS_DIR } = require('./config');

const MIN_QUERY = 2;
const AROUND = 48; // символов до и после найденного в отрывке

const fold = (s) => String(s).toLowerCase().replace(/ё/g, 'е');

/** Отрывок вокруг первого совпадения одной строкой: { before, match, after }. */
function snippet(text, at, length) {
  const flat = (s) => s.replace(/\s+/g, ' ');
  const from = Math.max(0, at - AROUND);
  const to = Math.min(text.length, at + length + AROUND);
  return {
    before: (from > 0 ? '…' : '') + flat(text.slice(from, at)).trimStart(),
    match: flat(text.slice(at, at + length)),
    after: flat(text.slice(at + length, to)).trimEnd() + (to < text.length ? '…' : ''),
  };
}

/** → [{ id, count, snippet }], count — в скольких сообщениях нашлось. */
async function searchSessions(query, { dir = SESSIONS_DIR } = {}) {
  const q = fold(String(query ?? '').trim());
  if (q.length < MIN_QUERY) return [];
  const files = (await fsp.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.jsonl'));
  const out = [];
  for (const f of files) {
    const raw = await fsp.readFile(path.join(dir, f), 'utf8').catch(() => '');
    const hit = { id: f.replace(/\.jsonl$/, ''), count: 0, snippet: null };
    for (const line of raw.split('\n')) {
      if (!line.includes('"kind":"message"')) continue;
      let message;
      try {
        message = JSON.parse(line).entry?.message;
      } catch {
        continue; // битая строка не должна ломать поиск
      }
      const text = (message?.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const at = fold(text).indexOf(q);
      if (at < 0) continue;
      hit.count += 1;
      hit.snippet ??= snippet(text, at, q.length);
    }
    if (hit.count) out.push(hit);
  }
  return out;
}

module.exports = { searchSessions, MIN_QUERY };
