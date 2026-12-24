'use strict';

/**
 * Сводка дня: какие чаты остались незаконченными. Решает код по хвосту журнала, без
 * модели и сети. Дела для сводки — tasksForToday() (tasks.js), показ — src/renderer/brief.js.
 *
 * Незаконченный: последний ход прерван, упал с ошибкой, обрезан по длине, остановлен
 * защитой, ждал решения или оборвался (после последнего сообщения нет итога). Чат, где
 * агент ответил до конца, законченный — даже если в ответе вопрос: угадывать не берёмся.
 *
 * Итог хода — запись { kind: 'turn', outcome } (session.js). В журналах до 0.6.1.11 её
 * нет: там смотрим на вид последнего сообщения и на пометку, которую агент ставил в конец.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { SESSIONS_DIR } = require('./config');
const { Session } = require('./session');
const { LANGS, t } = require('../i18n/i18n');

const DAYS = 7; // старше — уже не «последние»: брошенный чат не напоминает о себе вечно
const LIMIT = 3;
const TAIL = 64 * 1024; // обычно хватает; строка длиннее — читаем больше
const BATCH = 16;

const OUTCOMES = new Set(['done', 'stopped', 'error', 'guard', 'length', 'ask']);

// Пометки в конце ответа: на языке, который стоял тогда.
const NOTES = [
  ['прервано пользователем', 'stopped'],
  ['прервано: окно закрыто', 'stopped'], // раньше следующей: начало у них одно
  ['прервано: {error}', 'error'],
  ['ответ обрезан: достигнут предел длины ответа', 'length'],
  ['[Остановлено защитой от метаний: {reason}]', 'guard'],
  ['Остановлено: {reason}', 'guard'],
].flatMap(([key, reason]) => LANGS.map((lang) => ({ start: `[${t(lang, key).replace(/^\[/, '').split('{')[0]}`, reason })));

function byNote(text) {
  if (!text.endsWith(']')) return null;
  // Пометка — вся последняя часть ответа, после пустой строки (или весь ответ).
  const at = text.lastIndexOf('\n\n[');
  const last = at < 0 ? text : text.slice(at + 2);
  return NOTES.find((n) => last.startsWith(n.start))?.reason || null;
}

/** По последней записи журнала: почему чат не закончен; null — закончен. */
function reasonOf(entry) {
  if (entry.kind === 'turn') return entry.outcome === 'done' ? null : entry.outcome;
  const { role, blocks = [] } = entry.message;
  if (role !== 'assistant' || blocks.some((b) => b.type === 'tool_use')) return 'cut';
  return byNote(blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trimEnd());
}

const decides = (e) => (e?.kind === 'message' && !!e.message) || (e?.kind === 'turn' && OUTCOMES.has(e.outcome));

/** Последнее сообщение или итог хода: { ts, entry }. Читается только конец файла. */
async function lastRecord(file) {
  const fd = await fsp.open(file, 'r');
  try {
    const { size } = await fd.stat();
    for (let want = TAIL; ; want *= 4) {
      const length = Math.min(size, want);
      const { buffer, bytesRead } = await fd.read(Buffer.alloc(length), 0, length, size - length);
      const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
      if (length < size) lines.shift(); // начало строки осталось за краем
      for (const line of lines.reverse()) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line);
          if (decides(rec.entry)) return rec;
        } catch {
          // оборванная строка: решает то, что записано до неё
        }
      }
      if (length === size) return null;
    }
  } finally {
    await fd.close();
  }
}

/**
 * Последние незаконченные чаты: [{ id, name, agent, reason, ts }], свежие первыми.
 * reason — stopped | error | guard | length | ask | cut. skip — id открытого чата.
 */
async function unfinishedChats({ now = Date.now(), dir = SESSIONS_DIR, skip = null, limit = LIMIT, days = DAYS } = {}) {
  const since = now - days * 86400000;
  const names = (await fsp.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.jsonl') && f !== `${skip}.jsonl`);
  const files = (await Promise.all(names.map(async (f) => ({ f, mtime: await fsp.stat(path.join(dir, f)).then((s) => s.mtimeMs, () => 0) }))))
    .filter((x) => x.mtime >= since)
    .sort((a, b) => b.mtime - a.mtime);
  let found = [];
  for (let i = 0; i < files.length; i += BATCH) {
    // Записи не новее самого файла: дальше свежее уже найденных ничего не будет.
    if (found.length >= limit && files[i].mtime < found[limit - 1].ts) break;
    const part = await Promise.all(files.slice(i, i + BATCH).map(async ({ f }) => {
      const rec = await lastRecord(path.join(dir, f)).catch(() => null); // удалили или занят
      const reason = rec && rec.ts >= since ? reasonOf(rec.entry) : null;
      return reason && { id: f.replace(/\.jsonl$/, ''), reason, ts: rec.ts };
    }));
    found = [...found, ...part.filter(Boolean)].sort((a, b) => b.ts - a.ts).slice(0, limit);
  }
  return found.map((c) => {
    const { name, title, agent } = Session.info(c.id);
    return { ...c, name: name || title || c.id, agent };
  });
}

module.exports = { unfinishedChats, reasonOf, DAYS, LIMIT };
