'use strict';

/**
 * Питомцы: каталог Petdex (https://github.com/crafter-station/petdex) и папка установленных.
 *
 * Питомец — это pet.json и лист кадров: 8 столбцов по 192×208, 9 или 11 строк. Каталог —
 * один файл на все 5000+ записей, поиска по сети у него нет: ищем здесь, окну отдаём частями.
 *
 * Всё из каталога — чужие данные. Адреса — только https и только узлы Petdex, размер
 * ограничен, картинка проверяется до записи на диск. Из pet.json берём несколько полей
 * и пишем свой файл; исполнять в питомце нечего.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { tr } = require('../i18n/i18n');
const { HOME } = require('./config');

const PETS_DIR = path.join(HOME, 'pets');
const OWN = '@cat'; // свой кот; такое имя папки невозможно

const CATALOG = 'https://petdex.dev/api/manifest'; // перенаправляет на ASSETS/manifests/…
const ASSETS = 'https://assets.petdex.dev';
const HOSTS = new Set([new URL(CATALOG).origin, ASSETS]);

const LIMITS = { catalog: 16 << 20, json: 64 << 10, sheet: 16 << 20, thumb: 256 << 10 };
const TIMEOUT_MS = 60000;
const FRESH_MS = 10 * 60 * 1000; // столько список каталога не спрашиваем заново
const PAGE = 24;
const SHEET = { width: 1536, heights: [1872, 2288] };
const THUMB_SIDE = 512;

// Известные Petdex лицензии (src/lib/pet-pack-v3.ts); «unspecified» и прочее — «не указана».
const LICENSES = new Set(['cc0', 'cc-by', 'cc-by-sa', 'cc-by-nc', 'all-rights-reserved']);

/* ------------------------------- проверка ------------------------------- */

// Имена устройств Windows: папку «con» или «nul» создать нельзя.
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/** Имя питомца годится как имя папки: строчные буквы, цифры, дефис — и ничего больше. */
const isSlug = (s) => typeof s === 'string' && s.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s) && !DEVICE.test(s);

/** Одна строка обычного текста: без управляющих и невидимых знаков, смены направления письма. */
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const flat = value.slice(0, max * 8).replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '').trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : flat;
}

const licenseOf = (raw) => (LICENSES.has(raw) ? raw : null);

/** Адрес файла питомца: https, узел с файлами Petdex, одна из папок с питомцами. Иначе null. */
function assetUrl(raw) {
  try {
    const u = new URL(raw);
    return u.origin === ASSETS && !u.username && /^\/(pets|community|curated)\//.test(u.pathname) ? u.href : null;
  } catch {
    return null;
  }
}

/** Записи каталога, которым можно верить; негодные молча пропускаются. */
function parseCatalog(text) {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw?.pets)) throw new Error(tr('Каталог питомцев ответил непонятно'));
  const pets = new Map();
  for (const p of raw.pets) {
    if (!p || !isSlug(p.slug) || pets.has(p.slug)) continue;
    const sheet = assetUrl(p.spritesheetUrl);
    const json = assetUrl(p.petJsonUrl);
    if (!sheet || !json) continue;
    pets.set(p.slug, { id: p.slug, name: cleanText(p.displayName, 80) || p.slug, author: cleanText(p.submittedBy, 60), license: licenseOf(p.license), sheet, json });
  }
  return [...pets.values()];
}

/** Поля pet.json, которые нам нужны. Остальное не читаем: размеры говорит сама картинка. */
function parsePet(text) {
  const raw = JSON.parse(String(text).replace(/^\ufeff/, ''));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(tr('Каталог питомцев ответил непонятно'));
  return { name: cleanText(raw.displayName, 80), author: cleanText(raw.submittedBy, 60), license: licenseOf(raw.license) };
}

function pngSize(buf) {
  let at = 8;
  let size = null;
  while (at + 12 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    if (at + 12 + len > buf.length || type === 'acTL') return null;
    if (!size) {
      if (type !== 'IHDR' || len !== 13) return null;
      size = { type: 'png', width: buf.readUInt32BE(at + 8), height: buf.readUInt32BE(at + 12) };
    }
    at += 12 + len;
    if (type === 'IEND') return at === buf.length ? size : null;
  }
  return null;
}

function webpSize(buf) {
  if (buf.readUInt32LE(4) + 8 !== buf.length) return null;
  let canvas = null;
  let image = null;
  for (let at = 12; at < buf.length; ) {
    if (at + 8 > buf.length) return null;
    const type = buf.toString('latin1', at, at + 4);
    const len = buf.readUInt32LE(at + 4);
    const d = at + 8;
    if (d + len > buf.length || type === 'ANIM' || type === 'ANMF') return null;
    if (type === 'VP8X' && len >= 10) canvas = [buf.readUIntLE(d + 4, 3) + 1, buf.readUIntLE(d + 7, 3) + 1];
    else if (type === 'VP8L' || type === 'VP8 ') {
      if (image || len < 10) return null;
      if (type === 'VP8L') {
        if (buf[d] !== 0x2f) return null;
        const bits = buf.readUInt32LE(d + 1);
        image = [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
      } else {
        if (buf.toString('hex', d + 3, d + 6) !== '9d012a') return null;
        image = [buf.readUInt16LE(d + 6) & 0x3fff, buf.readUInt16LE(d + 8) & 0x3fff];
      }
    }
    at = d + len + (len % 2);
  }
  if (!image || (canvas && canvas.some((n, i) => n !== image[i]))) return null;
  return { type: 'webp', width: image[0], height: image[1] };
}

/** Что это за картинка: { type, width, height } или null — не PNG и не WebP, обрезана, с анимацией. */
function imageInfo(buf) {
  if (buf.length < 30) return null;
  if (buf.toString('hex', 0, 8) === '89504e470d0a1a0a') return pngSize(buf);
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return webpSize(buf);
  return null;
}

/** Лист кадров: { type, rows }. Другой размер — ошибка. */
function checkSheet(buf) {
  const info = imageInfo(buf);
  if (!info) throw new Error(tr('Файл питомца повреждён или это не картинка'));
  if (info.width !== SHEET.width || !SHEET.heights.includes(info.height)) {
    throw new Error(tr('У питомца неподходящий размер картинки: {size}', { size: `${info.width}×${info.height}` }));
  }
  return { type: info.type, rows: info.height / 208 };
}

/** Миниатюра для окна: data URL или null. */
function thumbData(buf) {
  const info = buf && buf.length <= LIMITS.thumb ? imageInfo(buf) : null;
  if (!info || info.width > THUMB_SIDE || info.height > THUMB_SIDE) return null;
  return `data:image/${info.type};base64,${buf.toString('base64')}`;
}

/* --------------------------------- сеть --------------------------------- */

/** Скачать не больше max байт. Каждый адрес, и после перенаправления, — из HOSTS. */
async function download(url, max) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop < 4; hop++) {
    if (!HOSTS.has(new URL(url).origin)) throw new Error(tr('Каталог питомцев отправил на чужой адрес'));
    const res = await fetch(url, { redirect: 'manual', credentials: 'omit', signal });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), url).href;
      await res.body?.cancel();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const parts = [];
    let size = 0;
    // Длине из заголовка не верим: считаем то, что пришло. Выход из цикла обрывает загрузку.
    for await (const part of res.body) {
      size += part.length;
      if (size > max) throw new Error(tr('Файл питомца слишком большой'));
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  throw new Error(tr('Каталог питомцев отправил на чужой адрес'));
}

/** Ошибка сети — человеческими словами; остальные понятны и так. */
function explain(e) {
  if (e.name === 'TimeoutError' || /^(HTTP \d+|fetch failed|terminated)$/.test(e.message)) return tr('Каталог питомцев недоступен. Установленные питомцы работают и без него.');
  if (e instanceof SyntaxError) return tr('Каталог питомцев ответил непонятно');
  return e.message;
}

/* --------------------------- папка и каталог ----------------------------- */

function createPetStore(dir = PETS_DIR) {
  let list = [];
  let loadedAt = 0;
  let loading = null;
  const thumbs = new Map(); // id → data URL; только на время работы программы
  let installing = null;

  async function catalog() {
    if (list.length && Date.now() - loadedAt < FRESH_MS) return list;
    loading ||= download(CATALOG, LIMITS.catalog)
      .then((buf) => {
        list = parseCatalog(buf.toString('utf8'));
        loadedAt = Date.now();
        return list;
      })
      .finally(() => (loading = null));
    return loading;
  }

  /** Папка питомца, если это настоящая папка внутри dir (не ссылка наружу). */
  function folder(id) {
    if (!isSlug(id)) return null;
    const at = path.join(dir, id);
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    return st?.isDirectory() ? at : null;
  }

  function readFile(file, max) {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    return st?.isFile() && st.size <= max ? fs.readFileSync(file) : null;
  }

  /** Лист кадров установленного питомца: { data, type, rows } или null. Проверяется при каждом чтении. */
  function sheet(id) {
    const at = folder(id);
    if (!at) return null;
    for (const type of ['webp', 'png']) {
      try {
        const data = readFile(path.join(at, `spritesheet.${type}`), LIMITS.sheet);
        if (data) return { data, ...checkSheet(data) };
      } catch {
        // испорченный файл — как будто его нет
      }
    }
    return null;
  }

  function read(id) {
    const at = folder(id);
    if (!at || !['webp', 'png'].some((t) => fs.existsSync(path.join(at, `spritesheet.${t}`)))) return null;
    let info = {};
    try {
      info = parsePet(readFile(path.join(at, 'pet.json'), LIMITS.json) || '{}');
    } catch {
      // без описания питомец всё равно работает
    }
    return { id, author: '', license: null, ...info, name: info.name || id, thumb: thumbData(readFile(path.join(at, 'thumb.webp'), LIMITS.thumb)) };
  }

  /** Установленные, по имени. */
  function installed() {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return []; // папки ещё нет
    }
    return names.map(read).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Часть каталога: { items, total, more }. */
  async function search(query = '', offset = 0) {
    const all = await catalog();
    const words = cleanText(String(query), 80).toLowerCase().split(' ').filter(Boolean);
    const found = words.length ? all.filter((p) => ((text) => words.every((w) => text.includes(w)))(`${p.name} ${p.id} ${p.author}`.toLowerCase())) : all;
    const from = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
    const items = found.slice(from, from + PAGE).map(({ id, name, author, license }) => ({ id, name, author, license, installed: !!folder(id) }));
    return { items, total: found.length, more: from + PAGE < found.length };
  }

  const thumbUrl = (id) => `${ASSETS}/pets/${id}/thumb.webp`;

  /** Миниатюра из каталога: data URL или null. */
  async function thumb(id) {
    if (!isSlug(id)) return null;
    if (!thumbs.has(id)) {
      const data = thumbData(await download(thumbUrl(id), LIMITS.thumb).catch(() => null));
      if (!data) return null;
      if (thumbs.size >= 500) thumbs.delete(thumbs.keys().next().value);
      thumbs.set(id, data);
    }
    return thumbs.get(id);
  }

  async function fetchPet(id) {
    const pet = (await catalog()).find((p) => p.id === id);
    if (!pet) throw new Error(tr('Такого питомца в каталоге нет'));
    const [json, data, small] = await Promise.all([
      download(pet.json, LIMITS.json),
      download(pet.sheet, LIMITS.sheet),
      download(thumbUrl(id), LIMITS.thumb).catch(() => null), // без миниатюры можно
    ]);
    const { type } = checkSheet(data);
    const info = parsePet(json);
    const own = {
      id,
      displayName: info.name || pet.name,
      submittedBy: pet.author || info.author,
      license: info.license || pet.license || 'unspecified',
      source: `https://petdex.dev/pets/${id}`,
      spritesheetPath: `spritesheet.${type}`,
    };

    // Сначала рядом, потом переименовать: полупитомца не бывает.
    fs.mkdirSync(dir, { recursive: true });
    const draft = path.join(dir, `.tmp-${crypto.randomUUID()}`);
    try {
      fs.mkdirSync(draft);
      fs.writeFileSync(path.join(draft, 'pet.json'), JSON.stringify(own, null, 2));
      fs.writeFileSync(path.join(draft, own.spritesheetPath), data);
      if (thumbData(small)) fs.writeFileSync(path.join(draft, 'thumb.webp'), small);
      fs.rmSync(path.join(dir, id), { recursive: true, force: true }); // испорченный прежний
      fs.renameSync(draft, path.join(dir, id));
    } finally {
      fs.rmSync(draft, { recursive: true, force: true });
    }
  }

  /** Скачать питомца из каталога. Уже стоит и цел — ничего не делает. */
  async function install(id) {
    if (!isSlug(id)) throw new Error(tr('Такого питомца в каталоге нет'));
    if (sheet(id)) return;
    if (installing) throw new Error(tr('Другой питомец ещё скачивается'));
    installing = fetchPet(id);
    try {
      await installing;
    } finally {
      installing = null;
    }
  }

  /** Удалить папку питомца. Ссылка вместо папки — убирается сама ссылка, не то, на что она ведёт. */
  function remove(id) {
    if (!isSlug(id)) return false;
    fs.rmSync(path.join(dir, id), { recursive: true, force: true, maxRetries: 3 });
    return true;
  }

  return { installed, search, thumb, install, remove, sheet };
}

module.exports = { OWN, PETS_DIR, LIMITS, CATALOG, ASSETS, isSlug, cleanText, parseCatalog, parsePet, imageInfo, checkSheet, explain, createPetStore };
