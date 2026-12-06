'use strict';

/**
 * Папки-проекты в левой колонке окна: список config.folders.
 *
 * Папка попадает в список, когда её выбрали («Новая папка») или открыли в ней
 * чат. Пути сравниваются без учёта регистра на Windows и без хвостового
 * разделителя: «C:\proj\» и «c:\Proj» — одна папка.
 */

const path = require('node:path');

const MAX_FOLDERS = 30;

function folderKey(dir, platform = process.platform) {
  const s = String(dir || '').replace(/[\\/]+$/, '');
  return platform === 'win32' ? s.toLowerCase().replace(/\//g, '\\') : s;
}

const sameDir = (a, b, platform) => !!a && !!b && folderKey(a, platform) === folderKey(b, platform);

/** Новая папка — в начало списка; повтор поднимается наверх; не больше MAX_FOLDERS. */
function addFolder(list, dir, platform) {
  const clean = path.resolve(String(dir));
  const rest = (Array.isArray(list) ? list : []).filter((d) => typeof d === 'string' && d && !sameDir(d, clean, platform));
  return [clean, ...rest].slice(0, MAX_FOLDERS);
}

function removeFolder(list, dir, platform) {
  return (Array.isArray(list) ? list : []).filter((d) => typeof d === 'string' && !sameDir(d, dir, platform));
}

module.exports = { MAX_FOLDERS, folderKey, sameDir, addFolder, removeFolder };
