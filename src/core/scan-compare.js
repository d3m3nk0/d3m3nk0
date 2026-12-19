'use strict';

/**
 * Что изменилось с прошлого осмотра компьютера и список «это моё» (режим «Защитник»).
 *
 * Снимок — { version, at, skipped, parts: { часть: { at, items, admin? } } }, файл в
 * security/ папки настроек. Запись: { key, label, value, sign, on, owner }, где key — что
 * это (имя, порт), value — путь или команда, null — путь не виден.
 *
 *  - Часть, которую в этот раз не собирали или не прочитали, переходит в новый снимок со
 *    своей прежней датой: она не «пропала», и следующая сверка будет с ней.
 *  - Не видно пути, подпись не проверена, прав стало больше или меньше — не изменение.
 *  - compare() и baseOf() — чистые функции: тесты дают им подставные данные.
 *  - Известное помнится вместе с путём и подписью: сменились — показываем снова.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SECURITY_DIR } = require('./config');
const { tr } = require('../i18n/i18n');

const VERSION = 1;
const KEEP = 10;
const SNAPSHOT_RE = /^snapshot-[\dTZ-]+\.json$/;
const KNOWN_FILE = 'known.json';
const IDS_MAX = 10; // за один вопрос: карточку должно быть можно прочитать

// Порядок важности. listen — открытые порты, items — запущенные программы.
const PARTS = ['antivirus', 'firewalls', 'profiles', 'entries', 'tasks', 'services', 'listen', 'items'];
const MARKABLE = new Set(['entries', 'tasks', 'services', 'listen', 'items']); // антивирус «своим» не объявить

/* ---------------------------------- тексты ---------------------------------- */

/** Строка с компьютера — данные: одна строка, без управляющих и разворачивающих символов. */
function clean(s, max = 160) {
  const text = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const partName = (part) => ({
  entries: tr('автозагрузка'), tasks: tr('планировщик'), services: tr('служба'), antivirus: tr('антивирус'), firewalls: tr('брандмауэры'),
  profiles: tr('брандмауэр Windows'), update: tr('обновления'), listen: tr('открытые порты'), connections: tr('соединения'), udp: 'UDP', items: tr('программы'),
})[part] || clean(part, 40);

/** Подпись словами. sign: ok:Издатель | store | none | bad | missing; иное — не проверена. */
function signLabel(sign) {
  if (sign?.startsWith('ok:')) return tr('подписан: {who}', { who: clean(sign.slice(3), 60) || '?' });
  if (sign === 'store') return tr('из Microsoft Store');
  if (sign === 'none') return tr('подписи нет');
  if (sign === 'bad') return tr('подпись не подтверждена');
  if (sign === 'missing') return tr('файла нет');
  return tr('подпись не проверена');
}

const onLabel = (on) => (on === false ? tr('выключено') : tr('включено'));

function when(at) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** full — для карточки вопроса: длиннее и с пометкой, что подпись не проверена. */
function describe(part, item, full = false) {
  const about = MARKABLE.has(part)
    ? [item.owner && clean(item.owner, 60), item.value === null ? tr('путь не виден') : clean(item.value, full ? 1000 : 160), (item.sign || (full && item.value !== null)) && signLabel(item.sign), item.on === false && onLabel(false)]
    : [onLabel(item.on)];
  return `${partName(part)}: ${clean(item.label, 100)} — ${about.filter(Boolean).join(', ')}`;
}

/* --------------------------------- сравнение --------------------------------- */

const low = (s) => String(s ?? '').toLowerCase();
const signFits = (a, b) => !a || !b || a === b;
const ownerFits = (a, b) => !a || !b || low(a) === low(b);
const sameValue = (a, b) => a.value !== null && b.value !== null && low(a.value) === low(b.value);

/** Номер записи для «это моё» — вместе с путём и подписью: подтверждают ровно то, что показано. */
function idOf(part, i) {
  const text = JSON.stringify([part, i.key, low(i.value), i.value === null, i.sign || '', low(i.owner)]);
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 6);
}

/**
 * Есть ли у записи x пара среди others. mine — записи с тем же ключом рядом с x.
 * Путь не виден — сравнивать нечего. Виден, а раньше был скрыт — пара, только если
 * скрытых рядом не осталось: иначе под скрытым lsass.exe спрятался бы чужой с тем же именем.
 */
function paired(x, others, mine) {
  const hiddenNear = mine.some((m) => m.value === null && ownerFits(m.owner, x.owner));
  return others.some((o) => (o.on !== false) === (x.on !== false) && signFits(o.sign, x.sign) && ownerFits(o.owner, x.owner)
    && (x.value === null || sameValue(o, x) || (o.value === null && !hiddenNear)));
}

function byKey(items) {
  const map = new Map();
  for (const i of items) map.set(i.key, [...(map.get(i.key) || []), i]);
  return map;
}

/**
 * Чем next отличается от base. → { first, at, changes: [{ type, part, item, from? }], older, fresh, skipped, rights }
 *   type: new | changed | gone; older — части, сверенные с более ранним осмотром;
 *   fresh — сравнить не с чем; skipped — не собраны; rights — права были другими.
 */
function compare(base, next) {
  const res = { first: !base, at: null, changes: [], older: [], fresh: [], skipped: next.skipped || [], rights: false };
  if (!base) return res;
  const parts = PARTS.filter((p) => next.parts[p]);
  const common = parts.filter((p) => base.parts[p]);
  res.fresh = parts.filter((p) => !base.parts[p]);
  res.at = common.map((p) => base.parts[p].at).sort().at(-1) || null;
  res.older = common.filter((p) => base.parts[p].at !== res.at).map((p) => ({ part: p, at: base.parts[p].at }));
  for (const part of common) {
    const b = base.parts[part];
    const n = next.parts[part];
    // Без прав администратора часть задач не видна: сменились права — сменился и список.
    const otherRights = b.admin !== undefined && n.admin !== undefined && b.admin !== n.admin;
    if (otherRights) res.rights = true;
    const was = byKey(b.items);
    const now = byKey(n.items);
    for (const key of new Set([...now.keys(), ...was.keys()])) {
      const old = was.get(key) || [];
      const cur = now.get(key) || [];
      if (otherRights && !(n.admin ? old : cur).length) continue;
      const lost = old.filter((x) => !paired(x, cur, old));
      for (const item of cur.filter((x) => !paired(x, old, cur))) {
        // Пару с тем же путём — первой: тогда видно, что сменилась подпись, а не путь.
        const [from] = lost.splice(Math.max(0, lost.findIndex((x) => sameValue(x, item))), 1);
        res.changes.push(from ? { type: 'changed', part, item, from } : { type: 'new', part, item });
      }
      // Закрытая программа — не изменение.
      if (part !== 'items') for (const item of lost) res.changes.push({ type: 'gone', part, item });
    }
  }
  return res;
}

/**
 * С чем сравнивать: последний снимок, но программы — из всех (history — от нового к
 * старому): открыл редактор, закрыл и снова открыл — он не «появился».
 */
function baseOf(history) {
  const [last] = history;
  if (!last) return null;
  if (!last.parts.items) return last;
  const seen = new Map();
  for (const snap of [...history].reverse()) {
    for (const i of snap.parts.items?.items || []) {
      const id = `${i.key}|${low(i.value)}`;
      seen.set(id, { ...i, sign: i.sign || seen.get(id)?.sign || null });
    }
  }
  return { ...last, parts: { ...last.parts, items: { ...last.parts.items, items: [...seen.values()] } } };
}

/** Снимок для записи: чего в этот раз не собрали и чью подпись не проверили — из прежнего. */
function carry(base, next) {
  if (!base) return next;
  const parts = { ...base.parts };
  for (const [part, p] of Object.entries(next.parts)) {
    const was = byKey(base.parts[part]?.items || []);
    const signBefore = (i) => (was.get(i.key) || []).find((o) => o.sign && sameValue(o, i) && ownerFits(o.owner, i.owner))?.sign || null;
    parts[part] = { ...p, items: p.items.map((i) => (i.sign ? i : { ...i, sign: signBefore(i) })) };
  }
  return { ...next, parts };
}

/* ----------------------------------- файлы ----------------------------------- */

/** Запись через временный файл: сбой не оставит половину. */
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

function snapshotNames(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => SNAPSHOT_RE.test(n)).sort().reverse();
  } catch {
    return []; // осмотров ещё не было
  }
}

/** Снимки от нового к старому; испорченные пропускаем. */
function loadSnapshots(dir = SECURITY_DIR) {
  return snapshotNames(dir).flatMap((name) => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const ok = s.version === VERSION && s.at && Object.values(s.parts).every((p) => p.at && p.items.every((i) => typeof i.key === 'string'));
      return ok ? [s] : [];
    } catch {
      return [];
    }
  });
}

/** Имя — время по Гринвичу: перевод часов не меняет порядок. */
function saveSnapshot(snap, dir = SECURITY_DIR) {
  writeJson(path.join(dir, `snapshot-${snap.at.replace(/[:.]/g, '-')}.json`), snap);
  for (const old of snapshotNames(dir).slice(KEEP)) fs.rmSync(path.join(dir, old), { force: true });
}

/* --------------------------------- «это моё» --------------------------------- */

/** → { items, error }. Нет файла — пустой список. */
function loadKnown(dir = SECURITY_DIR) {
  try {
    const { items } = JSON.parse(fs.readFileSync(path.join(dir, KNOWN_FILE), 'utf8'));
    if (!Array.isArray(items) || !items.every((i) => i && MARKABLE.has(i.part) && typeof i.key === 'string')) throw new Error(tr('не тот формат'));
    return { items, error: null };
  } catch (e) {
    return { items: [], error: e.code === 'ENOENT' ? null : e.message };
  }
}

/** Известное ли. Подтвердили непроверенную подпись, а она оказалась плохой — уже нет. */
function isKnown(known, part, item) {
  const signOk = (k) => !item.sign || k.sign === item.sign || (!k.sign && /^(?:ok:|store)/.test(item.sign));
  return known.some((k) => k.part === part && k.key === item.key && signOk(k) && ownerFits(k.owner, item.owner)
    && (sameValue(k, item) || (k.value === null && item.value === null)));
}

/** Что изменит вызов: записи, которые добавит или уберёт. Номера — только из снимков или из самого списка. */
function resolveKnown({ action, ids } = {}, dir = SECURITY_DIR) {
  const known = loadKnown(dir);
  if (known.error) throw new Error(tr('Список известного не прочитан: {error}', { error: clean(known.error, 120) }));
  if (action === 'list') return { known: known.items, picked: [] };
  if (action !== 'add' && action !== 'remove') throw new Error(tr('Список известного: action — add, remove или list'));
  const wanted = [...new Set([].concat(ids ?? []).map((x) => low(x).replace(/^#/, '').trim()))].filter(Boolean);
  if (!wanted.length || wanted.length > IDS_MAX) throw new Error(tr('Список известного: нужны номера из итога осмотра, от 1 до {max}', { max: IDS_MAX }));
  const pool = action === 'remove'
    ? known.items
    : loadSnapshots(dir).flatMap((s) => [...MARKABLE].flatMap((part) => (s.parts[part]?.items || []).map((i) => ({ ...i, part, id: idOf(part, i) }))));
  const picked = wanted.map((id) => {
    const hit = pool.find((i) => i.id === id);
    if (!hit) throw new Error(tr('Список известного: нет записи с номером {id}', { id: clean(id, 20) }));
    return hit;
  });
  return { known: known.items, picked };
}

/** Текст вопроса. Всё — из снимка, а не со слов модели. */
function knownQuestion(input) {
  const { picked } = resolveKnown(input);
  const head = input.action === 'add'
    ? tr('Считать своим и не показывать в осмотрах, пока не сменится путь или подпись:')
    : tr('Убрать из известного и снова показывать в осмотрах:');
  return [head, ...picked.map((i) => `  • ${describe(i.part, i, true)}`)].join('\n');
}

function editKnown(input, dir = SECURITY_DIR) {
  const { known, picked } = resolveKnown(input, dir);
  if (input.action === 'list') {
    return known.length ? known.map((i) => `#${i.id} ${describe(i.part, i)}`).join('\n') : tr('Список известного пуст');
  }
  const ids = new Set(picked.map((i) => i.id));
  const items = known.filter((i) => !ids.has(i.id));
  if (input.action === 'add') items.push(...picked.map(({ id, part, key, label, value, sign, owner }) => ({ id, part, key, label, value, sign, owner })));
  writeJson(path.join(dir, KNOWN_FILE), { items });
  return tr('Список известного сохранён, записей: {n}', { n: items.length });
}

const tool = {
  name: 'security_known',
  description:
    'Список «это моё» для осмотра: add — больше не показывать записи с этими номерами (#… из итога), remove — снова показывать, ' +
    'list — что в списке. Менять, только когда пользователь сам сказал, что узнаёт программу.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'remove', 'list'] },
      ids: { type: 'array', items: { type: 'string' }, description: 'Номера записей' },
    },
    required: ['action'],
  },
  run: async (input) => editKnown(input || {}),
};

/* ------------------------------ раздел для итога ------------------------------ */

const SIGNS = { new: '+', gone: '−', changed: '~' };

function changeLine({ type, part, item, from, known }) {
  let text = describe(part, item);
  if (type === 'changed') {
    const diff = [];
    if (from.value !== null && item.value !== null && !sameValue(from, item)) diff.push(`${clean(from.value)} → ${clean(item.value)}`);
    if (!ownerFits(from.owner, item.owner)) diff.push(`${clean(from.owner, 60)} → ${clean(item.owner, 60)}`);
    if (!signFits(from.sign, item.sign)) diff.push(`${signLabel(from.sign)} → ${signLabel(item.sign)}`);
    if ((from.on !== false) !== (item.on !== false)) diff.push(`${onLabel(from.on)} → ${onLabel(item.on)}`);
    const place = sameValue(from, item) ? ` — ${clean(item.value)}` : ''; // путь прежний, но назвать его нужно
    text = `${partName(part)}: ${clean(item.label, 100)}${place}: ${diff.join('; ')}`;
  }
  const id = type !== 'gone' && MARKABLE.has(part) ? ` #${idOf(part, item)}` : '';
  return `${SIGNS[type]} ${text}${id}${known ? ` (${tr('известное')})` : ''}`;
}

/** Заголовок раздела «Что изменилось» и пояснения под ним. */
function changesHead(res) {
  const title = `## ${tr('Что изменилось')}`;
  if (res.first) return [`${title}: ${tr('это первый осмотр, сравнивать не с чем')}`];
  const shown = res.changes.filter((c) => !c.known);
  const hidden = res.changes.length - shown.length;
  const counts = PARTS.flatMap((part) => {
    const n = (type) => shown.filter((c) => c.part === part && c.type === type).length;
    const marks = Object.keys(SIGNS).filter(n).map((type) => `${SIGNS[type]}${n(type)}`);
    return marks.length ? [`${partName(part)} ${marks.join(' ')}`] : [];
  });
  const names = (parts) => parts.map(partName).join(', ');
  return [
    res.at
      ? `${title} ${tr('с осмотра {date}', { date: when(res.at) })}: ${counts.join('; ') || tr('без изменений')}`
      : `${title}: ${tr('сравнивать не с чем')}`,
    hidden && tr('Известное, не показано: {n}', { n: hidden }),
    res.older.length && tr('Сверено с более ранним осмотром: {list}', { list: res.older.map((o) => `${partName(o.part)} (${when(o.at)})`).join(', ') }),
    res.at && res.fresh.length && tr('Раньше не собиралось, сравнить не с чем: {list}', { list: names(res.fresh) }),
    res.skipped.length && tr('Не сравнивались, потому что не прочитаны: {list}', { list: names(res.skipped) }),
    res.rights && tr('Права администратора были другими: новые и пропавшие задачи планировщика не показаны.'),
  ].filter(Boolean);
}

module.exports = {
  tool, clean, partName, signLabel, when, sameValue, idOf, compare, baseOf, carry, loadSnapshots, saveSnapshot,
  loadKnown, isKnown, knownQuestion, editKnown, changeLine, changesHead,
};
