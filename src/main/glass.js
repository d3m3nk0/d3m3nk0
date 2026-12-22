'use strict';

/**
 * Прозрачность окна: материал acrylic из Windows 11 (размытый рабочий стол за
 * окном). Насколько он виден, решает страница (look.js, style.css). Без фокуса
 * и при выключенных «Эффектах прозрачности» Windows сама рисует сплошной фон.
 *
 * Linux: окно прозрачное без размытия и только с рождения, поэтому включение
 * действует после перезапуска, а уже прозрачному окну сплошной фон даёт страница.
 */

const os = require('node:os');

const MODES = new Set(['off', 'light', 'strong', 'max']);
const CLEAR = '#00000000';

/** Материалы окна есть с Windows 11 22H2 (сборка 22621). */
function glassSupported(platform = process.platform, release = os.release()) {
  if (platform !== 'win32') return false;
  const [major, , build] = release.split('.').map(Number);
  return major >= 10 && build >= 22621;
}

/** Параметры BrowserWindow для Linux; пусто — обычное окно. */
function clearWindowOptions(wanted, platform = process.platform) {
  return platform === 'linux' && wanted === true ? { transparent: true, backgroundColor: CLEAR } : {};
}

/** Linux: что показать странице. clear — окно создано прозрачным; restart — нужен перезапуск. */
function clearWindowGlass(mode, clear) {
  if (!MODES.has(mode)) return { ok: false, on: false, restart: false };
  const wanted = mode !== 'off';
  return { ok: true, on: wanted && clear, restart: wanted && !clear };
}

/** Включить или выключить стекло. Возвращает { ok, on }: on — фон окна прозрачный. */
function applyGlass(win, mode, opaque, supported = glassSupported()) {
  if (!MODES.has(mode)) return { ok: false, on: false };
  const on = supported && mode !== 'off';
  win.setBackgroundColor(on ? CLEAR : opaque);
  if (supported) win.setBackgroundMaterial(on ? 'acrylic' : 'none');
  return { ok: true, on };
}

module.exports = { glassSupported, applyGlass, clearWindowOptions, clearWindowGlass };
