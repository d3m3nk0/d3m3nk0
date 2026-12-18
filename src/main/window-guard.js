'use strict';

/**
 * Защита окна «в глубину»: страница не уходит со своего адреса и не открывает
 * новых окон. Чужая страница на месте нашей получила бы мост window.d3.
 *
 * Внешние ссылки сюда не попадают: app.js и markdown.js перехватывают клик и
 * просят главный процесс открыть адрес в браузере (shell:open).
 */

const { fileURLToPath } = require('node:url');

/** Тот же файл страницы? Якорь и параметры не важны, перезагрузка разрешена. */
function isOwnPage(url, pageFile) {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' && fileURLToPath(u) === pageFile;
  } catch {
    return false; // не адрес файла — не наша страница
  }
}

/** Подключать до loadFile(): сама загрузка из главного процесса этих событий не вызывает. */
function guardWindow(contents, pageFile) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const stay = (e) => {
    if (!isOwnPage(e.url, pageFile)) e.preventDefault();
  };
  // will-frame-navigate — ещё и вложенные фреймы, will-redirect — перенаправления сервера.
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) contents.on(event, stay);
}

module.exports = { guardWindow, isOwnPage };
