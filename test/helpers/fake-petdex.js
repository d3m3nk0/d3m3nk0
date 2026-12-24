'use strict';

/**
 * Поддельный каталог Petdex: два узла (сайт и файлы) на одном локальном сервере.
 * Рисунки свои, нарисованы кодом: чужих питомцев в репозитории нет.
 *
 *   const petdex = await startFakePetdex();
 *   globalThis.fetch = petdex.fetch;     // https-адреса каталога ведут на поддельный сервер
 *   petdex.files.set('/pets/x/sprite.png', { body, type, status });
 *   petdex.requests                       // что спрашивали
 */

const http = require('node:http');
const zlib = require('node:zlib');

const SITE = 'https://petdex.dev';
const ASSETS = 'https://assets.petdex.dev';

/** PNG с прозрачностью; colorAt(x, y) → [r, g, b, a]. */
function rgbaPng(width, height, colorAt) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6], 8);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(colorAt(x, y), y * (width * 4 + 1) + 1 + x * 4);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

const TINT = [[90, 160, 240], [90, 200, 120], [70, 180, 100], [240, 200, 80], [250, 150, 200], [220, 80, 80], [240, 160, 60], [150, 120, 240], [120, 200, 220]];

/** Лист кадров: в каждой клетке круг, цвет — номер строки. В последней клетке строки пусто. */
function sheetPng(rows = 9) {
  return rgbaPng(1536, rows * 208, (x, y) => {
    const [col, row] = [Math.floor(x / 192), Math.floor(y / 208)];
    const inside = Math.hypot((x % 192) - 96, (y % 208) - 120 + (col % 2) * 6) < 70;
    return inside && col < 7 ? [...(TINT[row] || [128, 128, 128]), 255] : [0, 0, 0, 0];
  });
}

/** Заголовок WebP без настоящих данных: проверкам размера этого хватает. */
function webpHeader(width, height, { animated = false } = {}) {
  const data = Buffer.alloc(20);
  data[0] = 0x2f;
  data.writeUInt32LE((width - 1) | ((height - 1) << 14), 1);
  const chunk = (type, body) => {
    const h = Buffer.alloc(8);
    h.write(type, 'latin1');
    h.writeUInt32LE(body.length, 4);
    return Buffer.concat([h, body]);
  };
  const body = Buffer.concat([...(animated ? [chunk('ANIM', Buffer.alloc(6))] : []), chunk('VP8L', data)]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 'latin1');
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write('WEBP', 8, 'latin1');
  return Buffer.concat([riff, body]);
}

/** Запись каталога, как её отдаёт Petdex. */
const entry = (slug, more = {}) => ({
  slug, displayName: slug, kind: 'creature', submittedBy: 'Автор',
  spritesheetUrl: `${ASSETS}/pets/${slug}-0a1b/sprite.png`, petJsonUrl: `${ASSETS}/pets/${slug}-0a1b/petjson.json`, zipUrl: `${ASSETS}/pets/${slug}-0a1b/zip.zip`,
  spriteVersionNumber: 1, ...more,
});

async function startFakePetdex() {
  const files = new Map();
  const requests = [];
  const state = { down: false };
  const server = http.createServer((req, res) => {
    const file = files.get(decodeURIComponent(req.url));
    if (!file) return res.writeHead(404).end();
    res.writeHead(file.status || 200, { 'content-type': file.type || 'application/octet-stream', ...file.headers });
    res.end(file.body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const real = globalThis.fetch;

  const setCatalog = (pets) => files.set('/site/api/manifest', { status: 307, headers: { location: `${ASSETS}/manifests/petdex-v1.json` } })
    && files.set('/manifests/petdex-v1.json', { body: JSON.stringify({ generatedAt: '2026-12-24T00:00:00Z', total: pets.length, pets }) });
  const addPet = (slug, { sheet, json = {}, thumb } = {}) => {
    files.set(`/pets/${slug}-0a1b/sprite.png`, { body: sheet });
    files.set(`/pets/${slug}-0a1b/petjson.json`, { body: typeof json === 'string' ? json : JSON.stringify({ id: slug, displayName: slug, ...json }) });
    if (thumb) files.set(`/pets/${slug}/thumb.webp`, { body: thumb });
  };

  return {
    files, requests, state, base, setCatalog, addPet,
    fetch(url, opts) {
      requests.push(String(url));
      if (state.down) return Promise.reject(new TypeError('fetch failed'));
      const u = new URL(url);
      if (u.origin !== SITE && u.origin !== ASSETS) return Promise.reject(new Error(`чужой адрес: ${url}`));
      return real(`${base}${u.origin === SITE ? '/site' : ''}${u.pathname}`, opts);
    },
    /** То же для главного процесса окна: код для inMain(). Адреса — в globalThis.asked. */
    mainFetch: `const real = globalThis.fetch; globalThis.asked = []; globalThis.petdexDown = false;
      globalThis.fetch = (url, opts) => {
        const u = new URL(url);
        if (!['${SITE}', '${ASSETS}'].includes(u.origin)) return real(url, opts);
        globalThis.asked.push(String(url));
        if (globalThis.petdexDown) return Promise.reject(new TypeError('fetch failed'));
        return real('${base}' + (u.origin === '${SITE}' ? '/site' : '') + u.pathname, opts);
      };`,
    close: () => new Promise((r) => {
      server.closeAllConnections();
      server.close(r);
    }),
  };
}

module.exports = { SITE, ASSETS, rgbaPng, sheetPng, webpHeader, entry, startFakePetdex };
