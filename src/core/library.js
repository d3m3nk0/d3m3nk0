'use strict';

/**
 * «Библиотека»: картинки, файлы и ссылки из всех чатов. Источник — журналы
 * сессий: вложения пользователя, файлы, которые агент успешно записал или
 * поправил, и ссылки из текста. Без модели и индекса, как поиск по чатам.
 *
 * Одна вещь — одна строка: повтор в другом чате оставляет самую свежую запись.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { SESSIONS_DIR } = require('./config');
const { kindOf } = require('./attachments');
const { isWithin } = require('./tools');
const { parseAttachments, niceName } = require('../renderer/attach-view'); // разбор без DOM

const WRITES = new Set(['write_file', 'edit_file']);
const URL_RE = /\bhttps?:\/\/[^\s<>"'`«»\\|{}]+/gi;

/** Ссылки из текста: без знаков препинания и лишней закрывающей скобки в конце. */
function linksOf(text) {
  const out = [];
  for (let url of String(text).match(URL_RE) || []) {
    for (let prev = ''; prev !== url; ) {
      prev = url;
      url = url.replace(/[.,;:!?*_…\]]+$/, '');
      // «(https://a.b/c)» — скобка не наша; «…/wiki/Foo_(bar)» — наша.
      if (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
    }
    if (URL.canParse(url)) out.push(url);
  }
  return out;
}

const NETWORK = /^[\\/]{2}/;
/** Путь вложения из сообщения — внутри папки чата. «\» — разделитель и в Linux: журнал мог прийти из Windows. */
const staysInside = (rel) => isWithin(path.resolve('/d3'), path.resolve('/d3', rel.replace(/\\/g, '/')));

/** Настоящий путь файла или null: без папки чата или сетевой (к серверу не обращаемся). */
function resolveFile(workdir, file) {
  if (typeof file !== 'string' || !file.trim()) return null;
  if (NETWORK.test(file)) return null; // и до resolve: на Linux «\\host\share» — просто имя файла
  if (!path.isAbsolute(file) && !workdir) return null;
  const abs = path.resolve(workdir || '', file);
  return NETWORK.test(abs) ? null : abs;
}

const idOf = (type, key) => crypto.createHash('sha1').update(`${type}\n${key}`).digest('hex').slice(0, 16);

/**
 * @param {{ id: string, name?: string, title?: string, workdir?: string }[]} sessions — Session.list()
 * @returns {Promise<object[]>} свежие сверху: { id, type: 'image'|'file'|'link', name, ts, chat, url | abs, workdir, exists }
 */
async function collectLibrary(sessions, { dir = SESSIONS_DIR, creatorRepo = '' } = {}) {
  const found = new Map();
  const add = (type, key, item) => {
    const id = idOf(type, key);
    if (!(found.get(id)?.ts > item.ts)) found.set(id, { id, type, ...item });
  };
  for (const s of sessions) {
    const raw = await fsp.readFile(path.join(dir, `${s.id}.jsonl`), 'utf8').catch(() => '');
    const chat = { id: s.id, name: s.name || s.title || s.id };
    const writing = new Map(); // вызов инструмента → путь, до его результата
    const addFile = (file, ts, workdir = s.workdir) => {
      const abs = resolveFile(workdir, file);
      if (!abs) return;
      const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
      add(kindOf(abs) === 'image' ? 'image' : 'file', key, { name: niceName(abs), abs, workdir: workdir || null, ts, chat });
    };
    // Вложение из режима создателя лежит в копии d3m3nk0, а не в папке чата.
    const addAttachment = (rel, ts) => {
      const inChat = resolveFile(s.workdir, rel);
      const inCopy = creatorRepo ? resolveFile(creatorRepo, rel) : null;
      addFile(rel, ts, inCopy && !(inChat && fs.existsSync(inChat)) && fs.existsSync(inCopy) ? creatorRepo : s.workdir);
    };
    for (const line of raw.split('\n')) {
      if (!line.includes('"kind":"message"')) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // битая строка не должна ломать список
      }
      const ts = Number(rec.ts) || 0;
      const message = rec.entry?.message;
      for (const b of message?.blocks || []) {
        if (b.type === 'text') {
          const { text, items } = message.role === 'user' ? parseAttachments(b.text) : { text: b.text, items: [] };
          for (const a of items) if (staysInside(a.rel)) addAttachment(a.rel, ts);
          for (const url of linksOf(text)) add('link', url, { name: new URL(url).hostname.replace(/^www\./, ''), url, ts, chat });
        } else if (b.type === 'tool_use' && WRITES.has(b.name)) {
          writing.set(b.id, b.input?.path);
        } else if (b.type === 'tool_result' && writing.has(b.id)) {
          if (!b.is_error) addFile(writing.get(b.id), ts);
          writing.delete(b.id);
        }
      }
    }
  }
  const list = [...found.values()].sort((a, b) => b.ts - a.ts);
  await Promise.all(list.map(async (x) => {
    if (x.abs) x.exists = await fsp.stat(x.abs).then((st) => st.isFile(), () => false);
  }));
  return list;
}

module.exports = { collectLibrary, linksOf };
