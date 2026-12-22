'use strict';

/**
 * Иконка окна и панели задач: у основной копии — белая с чёрным котом, у
 * песочницы — чёрная с белым, чтобы не путать два открытых окна.
 *
 * Песочница — копия, у которой папка настроек (D3M3NK0_HOME) лежит внутри
 * папки самой программы. Отдельной настройки нет.
 *
 * С моделью без отказов — «плохой кот»: с рожками, у основной копии на красном,
 * у песочницы красный на чёрном. Иконка окна меняется на ходу, ярлыка — нет.
 */

const path = require('node:path');

function isSandboxCopy(home, root) {
  const rel = path.relative(path.resolve(root), path.resolve(home));
  return rel !== '' && rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel);
}

/** В .ico есть мелкие размеры для панели задач; вне Windows Electron берёт PNG. */
function iconFile(home, root, platform = process.platform, bad = false) {
  const name = (isSandboxCopy(home, root) ? 'icon-sandbox' : 'icon') + (bad ? '-bad' : '');
  return path.join(__dirname, `${name}.${platform === 'win32' ? 'ico' : 'png'}`);
}

module.exports = { isSandboxCopy, iconFile };
