'use strict';

/**
 * Ярлык d3m3nk0 для Linux: в меню приложений и на рабочем столе.
 *
 *   npm run shortcut
 *
 * В файле .desktop нужны полные пути этого компьютера, поэтому он не лежит в
 * репозитории готовым, а создаётся здесь. Повторный запуск перезаписывает его.
 * У песочницы (D3M3NK0_HOME внутри папки программы) свой ярлык и своя иконка.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isSandboxCopy, iconFile } = require('../src/main/app-icon');

/** Строка в .desktop: обратная косая удваивается, переносов быть не может. */
const value = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\');
/** Аргумент Exec в кавычках; % там — начало подстановки, поэтому удваивается. */
const arg = (s) => `"${String(s).replace(/[\\"`$]/g, '\\$&').replace(/%/g, '%%')}"`;

function desktopEntry({ name, node, root, icon, home }) {
  const exec = [arg(node), arg(`${root}/scripts/launch.js`), 'app'];
  if (home) exec.unshift('env', arg(`D3M3NK0_HOME=${home}`));
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${value(name)}`,
    'Comment=Desktop coding agent',
    `Exec=${value(exec.join(' '))}`,
    `Path=${value(root)}`,
    `Icon=${value(icon)}`,
    'Terminal=false',
    'Categories=Development;',
    'StartupWMClass=d3m3nk0',
    '',
  ].join('\n');
}

/** Записать ярлык в каждую папку; вернуть пути файлов. */
function install({ dirs, root, home, node = process.execPath }) {
  const sandbox = !!home && isSandboxCopy(home, root);
  const id = sandbox ? 'd3m3nk0-sandbox' : 'd3m3nk0';
  const text = desktopEntry({ name: sandbox ? 'd3m3nk0 sandbox' : 'd3m3nk0', node, root, icon: iconFile(home || os.homedir(), root, 'linux'), home });
  return dirs.map((dir) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.desktop`);
    fs.writeFileSync(file, text);
    fs.chmodSync(file, 0o755); // иначе рабочий стол откроет его как текст
    return file;
  });
}

/** Папка рабочего стола («Desktop», «Рабочий стол», «Bureau»…) или null. */
function desktopDir() {
  const r = spawnSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8' });
  const dir = r.status === 0 ? r.stdout.trim() : path.join(os.homedir(), 'Desktop');
  // Без рабочего стола xdg-user-dir отвечает домашней папкой — туда не кладём.
  return dir && path.resolve(dir) !== os.homedir() && fs.existsSync(dir) ? dir : null;
}

function main() {
  if (process.platform !== 'linux') {
    console.error('Эта команда — для Linux.');
    process.exit(1);
  }
  const menu = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications');
  const desk = desktopDir();
  const home = process.env.D3M3NK0_HOME ? path.resolve(process.env.D3M3NK0_HOME) : null;
  const files = install({ dirs: desk ? [menu, desk] : [menu], root: path.join(__dirname, '..'), home });
  // GNOME просит отметить ярлык доверенным; в других оболочках команда просто не сработает.
  if (desk) spawnSync('gio', ['set', files[1], 'metadata::trusted', 'true'], { stdio: 'ignore' });
  for (const f of files) console.log(`Ярлык создан: ${f}`);
  if (!desk) console.log('Папка рабочего стола не найдена — ярлык только в меню приложений.');
}

module.exports = { desktopEntry, install };
if (require.main === module) main();
