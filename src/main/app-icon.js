'use strict';

/**
 * Иконка окна и панели задач: у основной копии — белая с чёрным котом, у
 * песочницы — чёрная с белым, чтобы не путать два открытых окна.
 *
 * Песочница — копия, у которой папка настроек (D3M3NK0_HOME) лежит внутри
 * папки самой программы. Отдельной настройки нет.
 *
 * С моделью без отказов — «плохой кот»: с рожками, тот же белый кот на чёрном,
 * рожки красные; у песочницы ещё и красная рамка. Иконка окна меняется на ходу, ярлыка — нет.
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

/** Значок сервера модели в трее (только Windows): три пласта; красные — модель без отказов, серые — остановлена. */
const serverIcon = ({ running, bad }) => path.join(__dirname, `server${!running ? '-off' : bad ? '-bad' : ''}.ico`);

module.exports = { isSandboxCopy, iconFile, serverIcon };
