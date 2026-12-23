'use strict';

/**
 * Режим создателя: агент дорабатывает собственный код — но копию, а не
 * запущенную программу (обычно песочницу d3m3nk0_sandbox).
 *
 *  - рабочая папка агента = папка копии, правила разработки берутся из её AGENTS.md;
 *  - yolo понижается до allow-edits: команды всегда с подтверждением;
 *  - закрыто: папки настроек с ключами (.d3m3nk0, D3M3NK0_HOME) и опасные
 *    git-команды (push, reset --hard, clean, удаление веток, смена remote) —
 *    сами запреты живут в creator-guard.js;
 *  - «Перенести в основную версию» — после тестов копии и с подтверждения
 *    пользователя: git fetch и merge --ff-only из копии в репозиторий запущенной программы.
 *
 * Править саму запущенную программу нельзя: одна ошибка — и чинить её некому.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { tr } = require('../i18n/i18n');
const { creatorBlock } = require('./creator-guard');
const { isWithin, realPath } = require('./tools');

const APP_ROOT = path.resolve(__dirname, '..', '..');

/** Лежит ли target в dir по настоящим путям: ссылка на запущенную программу — не копия. */
const within = (dir, target) => isWithin(realPath(path.resolve(dir)), realPath(path.resolve(target)));

/** Папка копии для режима создателя. Пусто — можно (режим просто не включится). */
function checkCreatorRepo(raw, appRoot = APP_ROOT) {
  const dir = String(raw ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
  if (!dir) return '';
  if (!path.isAbsolute(dir)) throw new Error(tr('Режим создателя: нужен полный путь к копии d3m3nk0'));
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    // ниже — понятная ошибка
  }
  if (pkg?.name !== 'd3m3nk0') throw new Error(tr('Режим создателя: в папке {dir} нет копии d3m3nk0 (package.json)', { dir }));
  if (within(dir, appRoot) || within(appRoot, dir)) {
    throw new Error(tr('Режим создателя: это папка запущенного агента. Нужна отдельная копия, например песочница'));
  }
  return path.resolve(dir);
}

/** Настройки с учётом режима создателя (поверх профиля). */
function creatorConfig(config) {
  if (!config?.creatorMode || !config.creatorRepo) return { ...config, creatorActive: false };
  return {
    ...config,
    workdir: config.creatorRepo,
    permissionMode: config.permissionMode === 'yolo' ? 'allow-edits' : config.permissionMode,
    creatorActive: true,
  };
}

/* ----------------------- запуск копии и перенос правок ----------------------- */

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024, timeout: opts.timeoutMs || 600000, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}${stderr || ''}` });
    });
  });
}
const git = (dir, args) => run('git', ['-C', dir, ...args]);

let copyPid = null;

/** Запустить (или перезапустить) окно копии со своими настройками (.d3m3nk0 копии). */
async function startCopy(repo) {
  await stopCopy();
  const env = { ...process.env, D3M3NK0_HOME: path.join(repo, '.d3m3nk0') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.platform === 'win32' ? 'cmd.exe' : 'npm', process.platform === 'win32' ? ['/d', '/c', 'npm start'] : ['start'], {
    cwd: repo, env, detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.on('error', () => {});
  // Окно копии закрыли руками: её номер Windows может отдать чужой программе, а stopCopy() завершил бы её.
  child.on('exit', () => {
    if (copyPid === child.pid) copyPid = null;
  });
  child.unref();
  copyPid = child.pid;
  return copyPid;
}

async function stopCopy() {
  if (!copyPid) return false;
  const pid = copyPid;
  copyPid = null;
  if (process.platform === 'win32') await run('taskkill', ['/pid', String(pid), '/T', '/F']);
  else {
    try {
      process.kill(-pid);
    } catch {
      // уже закрыто
    }
  }
  return true;
}

/**
 * Перенести правки копии в основную версию.
 * Условия: в копии всё закоммичено, тесты копии проходят, основная версия
 * без незакоммиченных правок, истории не разошлись (fast-forward).
 *   runTests(repo, onStatus) → { ok, out } — подменяется в тестах.
 */
async function transfer(repo, { appRoot = APP_ROOT, onStatus = () => {}, runTests = runCopyTests } = {}) {
  const dirty = await git(repo, ['status', '--porcelain']);
  if (dirty.code) return { ok: false, error: tr('Копия не git-репозиторий: {out}', { out: dirty.out.trim().slice(0, 300) }) };
  if (dirty.out.trim()) return { ok: false, error: tr('В копии есть незакоммиченные правки — попросите агента закоммитить их или отмените') };
  const mainDirty = await git(appRoot, ['status', '--porcelain', '--untracked-files=no']);
  if (mainDirty.out.trim()) return { ok: false, error: tr('В основной версии есть незакоммиченные правки — перенос остановлен') };
  const before = (await git(appRoot, ['rev-parse', 'HEAD'])).out.trim();
  const copyHead = (await git(repo, ['rev-parse', 'HEAD'])).out.trim();
  if (before === copyHead) return { ok: true, count: 0, message: tr('Переносить нечего: основная версия уже совпадает с копией') };

  onStatus(tr('Запускаю тесты копии…'));
  const tests = await runTests(repo, onStatus);
  if (!tests.ok) return { ok: false, error: tr('Тесты копии не прошли — перенос остановлен'), details: tests.out };

  onStatus(tr('Переношу правки…'));
  // Переносим ровно то, что проверили тесты: пока они шли, агент мог закоммитить или поправить ещё.
  const fetched = await git(appRoot, ['fetch', '--quiet', repo, 'HEAD']);
  const got = fetched.code ? '' : (await git(appRoot, ['rev-parse', 'FETCH_HEAD'])).out.trim();
  const edited = (await git(repo, ['status', '--porcelain', '--untracked-files=no'])).out.trim();
  if (got && (got !== copyHead || edited)) return { ok: false, error: tr('Копия изменилась, пока шли тесты, — перенос остановлен. Повторите его') };
  const merged = fetched.code ? fetched : await git(appRoot, ['merge', '--ff-only', '--no-overwrite-ignore', copyHead]);
  if (merged.code) return { ok: false, error: tr('Не удалось перенести (истории разошлись?): {out}', { out: merged.out.trim().slice(0, 400) }) };
  const count = Number((await git(appRoot, ['rev-list', '--count', `${before}..HEAD`])).out.trim()) || 0;
  return { ok: true, count, message: tr('Перенесено коммитов: {n}. Перезапустите d3m3nk0, чтобы изменения заработали', { n: count }) };
}

async function runCopyTests(repo, onStatus) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  let out = '';
  for (const script of ['test', 'test:regression']) {
    onStatus(tr('Тесты копии: npm run {script}…', { script }));
    const r = await run(npm, ['run', script], { cwd: repo, shell: process.platform === 'win32' });
    out += r.out.slice(-4000);
    if (r.code) return { ok: false, out };
  }
  return { ok: true, out };
}

/** Копия по умолчанию: соседняя папка d3m3nk0_sandbox, если она есть. */
function suggestRepo(appRoot = APP_ROOT) {
  const guess = path.join(path.dirname(appRoot), 'd3m3nk0_sandbox');
  try {
    return checkCreatorRepo(guess, appRoot);
  } catch {
    return '';
  }
}

module.exports = { APP_ROOT, checkCreatorRepo, creatorConfig, creatorBlock, startCopy, stopCopy, transfer, suggestRepo };
