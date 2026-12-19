'use strict';

/**
 * Окно без системной полосы заголовка: страница занимает всё окно, а кнопки
 * «свернуть, развернуть, закрыть» Windows рисует поверх шапки. На Linux и
 * macOS остаётся обычная рамка: там overlay зависит от оконного менеджера.
 */

const HEIGHT = 44; // высота шапки — --titlebar-h в style.css
const HEX = /^#[0-9a-f]{6}$/i;

const overlaySupported = (platform = process.platform) => platform === 'win32';

/**
 * Под кнопками виден фон страницы, поэтому цвет фона полностью прозрачный. Сам
 * тон всё же нужен: от него Electron считает подсветку кнопки под мышью.
 * null — цвет не в виде #rrggbb.
 */
function overlayColors(colors) {
  const { bg, text } = colors || {};
  if (![bg, text].every((c) => typeof c === 'string' && HEX.test(c))) return null;
  const rgb = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
  return { color: `rgba(${rgb.join(', ')}, 0)`, symbolColor: text };
}

/** Параметры BrowserWindow; пусто — обычная рамка. */
function titleBarOptions(colors, supported = overlaySupported()) {
  if (!supported) return {};
  return { titleBarStyle: 'hidden', titleBarOverlay: { ...overlayColors(colors), height: HEIGHT } };
}

/** Перекрасить кнопки под тему и палитру. Возвращает { ok }. */
function paintTitleBar(win, colors, supported = overlaySupported()) {
  const overlay = overlayColors(colors);
  if (!overlay) return { ok: false };
  if (supported) win.setTitleBarOverlay({ ...overlay, height: HEIGHT });
  return { ok: true };
}

module.exports = { HEIGHT, titleBarOptions, paintTitleBar };
