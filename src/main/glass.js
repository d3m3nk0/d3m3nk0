'use strict';

/**
 * Прозрачность окна: материал acrylic из Windows 11 (размытый рабочий стол за
 * окном). Насколько он виден, решает страница (look.js, style.css). Без фокуса
 * и при выключенных «Эффектах прозрачности» Windows сама рисует сплошной фон.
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

/** Включить или выключить стекло. Возвращает { ok, on }: on — фон окна прозрачный. */
function applyGlass(win, mode, opaque, supported = glassSupported()) {
  if (!MODES.has(mode)) return { ok: false, on: false };
  const on = supported && mode !== 'off';
  win.setBackgroundColor(on ? CLEAR : opaque);
  if (supported) win.setBackgroundMaterial(on ? 'acrylic' : 'none');
  return { ok: true, on };
}

module.exports = { glassSupported, applyGlass };
