'use strict';

/**
 * Обновление программы с GitHub: каждая копия (основная, песочница, Linux) обновляет сама себя.
 *
 *  1. checkUpdate()  — git fetch ветки main и сравнение: что новее, можно ли поставить.
 *                      Файлы программы не меняются.
 *  2. applyUpdate()  — после согласия пользователя: git merge --ff-only ровно на тот коммит,
 *                      который показали. Свои правки и чужие ветки не трогает — отказывается.
 *  3. finishUpdate() — в scripts/launch.js, когда окно уже закрыто: библиотеки через npm install.
 *                      При открытом окне Windows не даёт заменить файлы Electron.
 *                      Не получилось — возвращается прежняя версия.
 *
 * Между шагами состояние лежит в .git/d3m3nk0-update.json: обновление, прерванное на шаге 3,
 * закончится при следующем запуске, а окно узнаёт из него итог.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { tr } = require('../i18n/i18n');

const APP_ROOT = path.resolve(__dirname, '..', '..');
const BRANCH = 'main';
const REMOTE_REF = `refs/remotes/origin/${BRANCH}`;
const RESTART_CODE = 75; // код выхода окна: «запусти меня заново» (scripts/launch.js)
const MAX_CHANGES = 12;

function git(root, args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, ...args], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024,
      // Окно не терминал: вопрос о пароле повис бы невидимым.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, missing: err?.code === 'ENOENT', out: String(stdout || '').trim(), err: String(stderr || err?.message || '').trim() });
    });
  });
}

const jsonVersion = (text) => {
  try {
    return String(JSON.parse(text).version || '');
  } catch {
    return '';
  }
};
const diskVersion = (root) => {
  try {
    return jsonVersion(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return '';
  }
};

/** Сравнить «0.6.0» и «0.6.0.1» по числам: <0, 0, >0. */
function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Пункты CHANGELOG новее версии from — простым текстом, по одному на строку. */
function changesSince(changelog, from) {
  const out = [];
  let on = false;
  let item = null;
  for (const line of String(changelog).split(/\r?\n/)) {
    const head = line.match(/^## (.+)/);
    if (head) {
      const version = head[1].match(/^\d+(\.\d+)+/)?.[0];
      on = !!version && compareVersions(version, from) > 0;
      item = null;
    } else if (on && /^- /.test(line)) {
      item = out.push(line.slice(2)) - 1;
    } else if (on && item !== null && /^\s+\S/.test(line)) {
      out[item] += ` ${line.trim()}`;
    } else {
      item = null;
    }
  }
  return out.map((s) => s.replace(/\x60|\*\*/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'));
}

/** Изменились ли библиотеки. Номер самой программы в package-lock.json не считается. */
function sameDeps(lockA, lockB) {
  const bare = (text) => {
    const lock = JSON.parse(text);
    delete lock.version;
    if (lock.packages?.['']) delete lock.packages[''].version;
    return JSON.stringify(lock);
  };
  try {
    return bare(lockA) === bare(lockB);
  } catch {
    return false;
  }
}

/**
 * Есть ли на GitHub версия новее.
 *   running — версия открытого окна: на диске может уже лежать новее.
 * @returns {{ok:false, error}|{ok:true, state, current, latest?, sha?, changes?, more?, deps?, blocked?}}
 *   state: latest — последняя, ahead — здесь новее, restart — уже скачано, available — есть новее.
 *   blocked — почему нельзя поставить (при available).
 */
async function checkUpdate({ root = APP_ROOT, running = diskVersion(root) } = {}) {
  const top = await git(root, ['rev-parse', '--show-prefix']);
  if (top.missing) return { ok: false, error: tr('Не найден git: без него обновить программу нельзя') };
  // Непустой префикс — программа лежит внутри чужого репозитория.
  if (top.code || top.out) return { ok: false, error: tr('Папка программы — не копия с GitHub (git clone), обновить её отсюда нельзя: {dir}', { dir: root }) };

  const fetched = await git(root, ['fetch', '--quiet', 'origin', `+refs/heads/${BRANCH}:${REMOTE_REF}`]);
  if (fetched.code) return { ok: false, error: tr('Не удалось связаться с GitHub: {out}', { out: fetched.err.slice(0, 300) }) };

  const show = async (ref, file) => (await git(root, ['show', `${ref}:${file}`])).out;
  const sha = (await git(root, ['rev-parse', REMOTE_REF])).out;
  const latest = jsonVersion(await show(sha, 'package.json'));
  if (!sha || !latest) return { ok: false, error: tr('На GitHub не нашлась версия программы') };

  const disk = diskVersion(root);
  if (compareVersions(latest, disk) <= 0) {
    // Программу обновили мимо этой кнопки (git pull), а окно открыто со старым кодом.
    if (compareVersions(disk, running) > 0) return { ok: true, state: 'restart', current: running, latest: disk };
    return { ok: true, state: compareVersions(latest, disk) < 0 ? 'ahead' : 'latest', current: running, latest };
  }

  const changes = changesSince(await show(sha, 'docs/CHANGELOG.md'), running);
  return {
    ok: true, state: 'available', current: running, latest, sha,
    changes: changes.slice(0, MAX_CHANGES),
    more: Math.max(0, changes.length - MAX_CHANGES),
    deps: !sameDeps(await show('HEAD', 'package-lock.json'), await show(sha, 'package-lock.json')),
    blocked: await whyBlocked(root, sha),
  };
}

/** Почему обновление нельзя поставить; пусто — можно. */
async function whyBlocked(root, sha) {
  const branch = (await git(root, ['branch', '--show-current'])).out;
  if (branch !== BRANCH) return tr('Папка программы на ветке «{branch}», а обновляется только {main}', { branch: branch || 'HEAD', main: BRANCH });
  const dirty = await git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty.code || dirty.out) return tr('В папке программы есть незакоммиченные правки — обновление их не трогает');
  if ((await git(root, ['merge-base', '--is-ancestor', 'HEAD', sha])).code) return tr('В папке программы есть свои коммиты, которых нет на GitHub — объединить их нужно вручную');
  return '';
}

/**
 * Поставить показанную версию: код сразу, библиотеки — в finishUpdate() после закрытия окна.
 * После успеха окно нужно перезапустить.
 */
async function applyUpdate({ root = APP_ROOT, sha, deps, latest }) {
  if (!/^[0-9a-f]{40,64}$/.test(String(sha))) return { ok: false, error: tr('На GitHub не нашлась версия программы') };
  const blocked = await whyBlocked(root, sha); // пока читали список, папка могла измениться
  if (blocked) return { ok: false, error: blocked };
  const from = (await git(root, ['rev-parse', 'HEAD'])).out;
  const version = diskVersion(root);
  // Библиотеки прошлого обновления ещё не ставились: их ставим вместе с этими, а возвращаемся туда, где всё работало.
  const before = readState(root);
  const waiting = before?.stage === 'install' && before.to === from ? before : null;
  // Запись — до замены файлов: обрыв между ними не оставит новый код со старыми библиотеками.
  writeState(root, { stage: deps || waiting ? 'install' : 'done', from: waiting?.from || from, to: sha, version: waiting?.version || version, latest });
  // Свой файл из .gitignore или .git/info/exclude git по умолчанию молча заменил бы одноимённым новым.
  const merged = await git(root, ['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', sha], 120000);
  if (merged.code) {
    if (waiting) writeState(root, waiting);
    else clearState(root);
    return { ok: false, error: tr('Не удалось обновить: {out}', { out: merged.err.slice(0, 400) }) };
  }
  return { ok: true };
}

/* ------------------------------- состояние ------------------------------- */

const stateFile = (root) => path.join(root, '.git', 'd3m3nk0-update.json');
const writeState = (root, state) => fs.writeFileSync(stateFile(root), JSON.stringify(state));
const clearState = (root) => fs.rmSync(stateFile(root), { force: true });
function readState(root) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(root), 'utf8'));
  } catch {
    return null; // обновления не было
  }
}

/** Итог прошлого обновления для окна — один раз. null — сказать нечего. */
function takeResult(root = APP_ROOT) {
  const s = readState(root);
  if (!s || s.stage === 'install') return null;
  clearState(root);
  // Запись делается до замены файлов: если на ней всё оборвалось, программа осталась прежней.
  if (s.stage === 'done' && compareVersions(diskVersion(root), s.latest) < 0) return null;
  return s.stage === 'done' ? { ok: true, version: s.latest } : { ok: false, version: s.version, latest: s.latest, error: s.error };
}

/* ------------------------- библиотеки (окно закрыто) ------------------------- */

/** npm install по package-lock.json. Не npm ci: тот стирает и то, что не менялось, вместе с Electron. */
function npmInstall(root) {
  const env = { ...process.env, ONNXRUNTIME_NODE_INSTALL: 'skip' }; // без файлов для NVIDIA: они не используются
  // Ярлык запускает node полным путём: npm лежит рядом с ним, а в PATH может не быть.
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = `${path.dirname(process.execPath)}${path.delimiter}${env[key] || ''}`;
  const r = spawnSync('npm install --no-save --no-audit --no-fund', { cwd: root, env, shell: true, stdio: 'inherit' });
  if (r.status !== 0) return { ok: false, error: `npm install: ${r.error?.message || `exit ${r.status}`}` };
  return ensureElectron(root);
}

/** Electron скачивается не при npm install, а при первом запуске: делаем это здесь, чтобы заметить сбой. */
function ensureElectron(root) {
  const dir = path.join(root, 'node_modules', 'electron');
  if (!fs.existsSync(dir)) return { ok: true }; // установка без окна (--omit=dev)
  const r = spawnSync(process.execPath, [path.join(dir, 'install.js')], { cwd: root, stdio: 'inherit' });
  if (r.status === 0) return { ok: true };
  if (process.platform === 'linux' && unpackElectron(dir)) return { ok: true };
  return { ok: false, error: tr('Electron не распаковался') };
}

/**
 * Старый процессор (docs/LINUX.md): архив Electron скачан, но его распаковщик падает.
 * Распаковать системным unzip — только архив с верной суммой sha256.
 */
function unpackElectron(dir, cache = process.env.electron_config_cache || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'electron')) {
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const name = `electron-v${version}-linux-${process.arch}.zip`;
    const want = JSON.parse(fs.readFileSync(path.join(dir, 'checksums.json'), 'utf8'))[name];
    const zip = fs.readdirSync(cache, { recursive: true }).map((f) => path.join(cache, f)).find((f) => path.basename(f) === name && sha256(f) === want);
    if (!want || !zip) return false;
    const dist = path.join(dir, 'dist');
    fs.rmSync(dist, { recursive: true, force: true });
    if (spawnSync('unzip', ['-q', '-o', zip, '-d', dist], { stdio: 'inherit' }).status !== 0) return false;
    fs.writeFileSync(path.join(dir, 'path.txt'), 'electron');
    return true;
  } catch {
    return false;
  }
}
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Закончить обновление перед запуском окна. Без записи об обновлении — ничего не делает.
 * Библиотеки не встали — вернуть прежний код: git reset --keep не тронет чужие правки,
 * а возврат — только если с тех пор никто не сдвинул ветку.
 */
async function finishUpdate({ root = APP_ROOT, install = npmInstall, log = console.log } = {}) {
  const s = readState(root);
  if (s?.stage !== 'install') return;
  const head = (await git(root, ['rev-parse', 'HEAD'])).out;
  if (head !== s.to) return clearState(root); // код не заменился или его уже сдвинули руками
  log(tr('d3m3nk0 {version}: обновляю библиотеки. Окно откроется само, это может занять несколько минут…', { version: s.latest }));
  const r = install(root);
  if (r.ok) return writeState(root, { ...s, stage: 'done' });
  log(tr('Обновление не установилось, возвращаю версию {version}', { version: s.version }));
  const back = await git(root, ['reset', '--keep', s.from]);
  const again = back.code ? { ok: true } : install(root);
  const byHand = again.ok ? '' : tr('библиотеки прежней версии тоже не установились, выполните npm install в папке программы');
  if (byHand) log(byHand); // без библиотек окно может и не открыться
  writeState(root, { ...s, stage: 'failed', error: [r.error, back.err.slice(0, 300), byHand].filter(Boolean).join('; ') });
}

module.exports = { APP_ROOT, RESTART_CODE, checkUpdate, applyUpdate, finishUpdate, takeResult, compareVersions, changesSince, sameDeps, unpackElectron };
