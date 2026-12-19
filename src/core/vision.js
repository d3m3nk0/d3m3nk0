'use strict';

/**
 * Зрение без окна: размер картинки по заголовку файла, уменьшение и страница
 * PDF картинкой. Рисует @napi-rs/canvas — он приходит вместе с pdfjs-dist как
 * необязательная зависимость и работает и в Node (CLI), и в Electron.
 */

const path = require('node:path');
const { tr } = require('../i18n/i18n');

// Во сколько раз фрагмент страницы можно показать крупнее, чем на целой странице.
// Страница PDF рисуется заново, поэтому увеличение добавляет деталей.
const PDF_ZOOM_MAX = 4;

function loadCanvas() {
  try {
    return require('@napi-rs/canvas');
  } catch {
    return null; // установили без необязательных зависимостей или нет сборки под систему
  }
}

/** Размер картинки из заголовка PNG, GIF или JPEG; null — формат не разобран. */
function imageSize(buf) {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length >= 10 && buf.toString('latin1', 0, 4) === 'GIF8') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 <= buf.length; ) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++; // байт-заполнитель
      continue;
    }
    // SOF0–SOF15 — кадр с размером; C4, C8 и CC — таблицы из того же диапазона.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** PNG бережёт тонкие линии схем; тяжёлый (скан, фото) — JPEG. */
async function encode(canvas, maxBytes) {
  const size = { width: canvas.width, height: canvas.height };
  const png = await canvas.encode('png');
  if (png.length <= maxBytes) return { data: png, mediaType: 'image/png', ...size };
  return { data: await canvas.encode('jpeg', 85), mediaType: 'image/jpeg', ...size };
}

/**
 * Уменьшить картинку в CLI (в окне это делает nativeImage).
 * null — картинка подходит как есть, не читается или рисовать нечем.
 */
async function shrinkImage(buf, { maxSide, maxBytes }) {
  const size = imageSize(buf);
  if (size && Math.max(size.width, size.height) <= maxSide && buf.length <= maxBytes) return null;
  const lib = loadCanvas();
  if (!lib) return null;
  let img;
  try {
    img = await lib.loadImage(buf);
  } catch {
    return null;
  }
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (k === 1 && buf.length <= maxBytes) return null;
  const canvas = lib.createCanvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; // прозрачный фон в JPEG стал бы чёрным
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  return encode(canvas, maxBytes);
}

/**
 * Страница PDF картинкой: длинная сторона — maxSide. region — фрагмент в
 * пикселях этой картинки: рисуется заново и крупнее, а не растягивается.
 * plan — cropPlan из tools.js (границы фрагмента и ошибки считает он).
 */
async function renderPdfPage(data, pageNumber, { maxSide, maxBytes, region = null, plan, signal }) {
  const lib = loadCanvas();
  if (!lib) throw new Error(tr('Страницу PDF не показать картинкой: не установлен пакет @napi-rs/canvas. Выполните npm install без --omit=optional.'));
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const dir = (name) => `${path.join(root, name).replace(/\\/g, '/')}/`;
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
    // Сканы бывают в JBIG2 и JPEG 2000: их декодеры — в wasm.
    wasmUrl: dir('wasm'),
    cMapUrl: dir('cmaps'),
    standardFontDataUrl: dir('standard_fonts'),
  });
  try {
    const doc = await task.promise;
    const total = doc.numPages;
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > total) {
      throw new Error(tr('Страница {page} вне документа (в нём {total} стр.)', { page: pageNumber, total }));
    }
    const page = await doc.getPage(pageNumber);
    const unit = page.getViewport({ scale: 1 });
    const scale = maxSide / Math.max(unit.width, unit.height);
    const full = { width: Math.max(1, Math.round(unit.width * scale)), height: Math.max(1, Math.round(unit.height * scale)) };
    const crop = region ? plan(region, full) : null;
    const rect = crop ? crop.rect : { x: 0, y: 0, ...full };
    const zoom = crop ? Math.min(PDF_ZOOM_MAX, maxSide / Math.max(rect.width, rect.height)) : 1;
    const canvas = lib.createCanvas(Math.max(1, Math.round(rect.width * zoom)), Math.max(1, Math.round(rect.height * zoom)));
    const viewport = page.getViewport({ scale: scale * zoom, offsetX: -rect.x * zoom, offsetY: -rect.y * zoom });
    const render = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
    const stop = () => render.cancel();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      if (signal?.aborted) stop();
      await render.promise;
    } catch (e) {
      throw signal?.aborted ? new Error(tr('прервано')) : e;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
    return { ...(await encode(canvas, maxBytes)), total, full, rect: crop && rect, clamped: !!crop?.clamped };
  } finally {
    await task.destroy().catch(() => {});
  }
}

module.exports = { imageSize, shrinkImage, renderPdfPage, PDF_ZOOM_MAX };
