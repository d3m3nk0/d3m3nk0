'use strict';

/**
 * Обновление с GitHub (src/core/updater.js): вместо GitHub — git-репозиторий во
 * временной папке, вместо npm — подмена. Сеть не нужна.
 *   node test/updater.js
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-updater-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');
const up = require('../src/core/updater');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    process.exitCode = 1;
    console.log(`FAIL ${name}: ${e.stack || e.message}`);
  }
}

const g = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const version = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;

/** Выпустить версию: package.json, package-lock.json и CHANGELOG, коммит. */
function release(dir, v, { deps = { a: '1' }, log = '' } = {}) {
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'd3m3nk0', version: v }));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ version: v, packages: { '': { version: v }, deps } }));
  fs.writeFileSync(path.join(dir, 'docs', 'CHANGELOG.md'), `# Журнал\n\n## Не выпущено\n\n- секрет\n\n${log}## 1.0 — вчера\n\n- старое\n`);
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', v);
}
let n = 0;
function pair() {
  const base = path.join(TMP, `p${++n}`);
  const hub = path.join(base, 'hub');
  const copy = path.join(base, 'copy');
  fs.mkdirSync(hub, { recursive: true });
  const me = (dir) => {
    g(dir, 'config', 'user.email', 'test@example.invalid');
    g(dir, 'config', 'user.name', 'test');
  };
  g(hub, 'init', '-q', '-b', 'main');
  me(hub);
  release(hub, '1.0');
  execFileSync('git', ['clone', '-q', hub, copy], { windowsHide: true });
  me(copy);
  return { hub, copy };
}
const LOG = '## 1.0.1 — сегодня\n\n### Добавлено\n\n- Кнопка `раз`\n  и **два**.\n- [Ссылка](x.md)\n\n';

(async () => {
  await check('версии сравниваются числами, в том числе четвёртым', () => {
    assert.ok(up.compareVersions('0.6.0.1', '0.6.0') > 0);
    assert.ok(up.compareVersions('0.5.9.10', '0.5.9.9') > 0);
    assert.ok(up.compareVersions('0.5.10', '0.6.0') < 0);
    assert.strictEqual(up.compareVersions('0.6', '0.6.0'), 0);
  });

  await check('проверка: последняя версия; есть новее — что нового; файлы при этом не меняются', async () => {
    const { hub, copy } = pair();
    assert.deepStrictEqual(await up.checkUpdate({ root: copy }), { ok: true, state: 'latest', current: '1.0', latest: '1.0' });
    release(hub, '1.0.1', { log: LOG });
    const r = await up.checkUpdate({ root: copy });
    assert.deepStrictEqual([r.state, r.current, r.latest, r.deps, r.blocked, r.more], ['available', '1.0', '1.0.1', false, '', 0]);
    assert.deepStrictEqual(r.changes, ['Кнопка раз и два.', 'Ссылка']);
    assert.strictEqual(version(copy), '1.0');
  });

  await check('установка: код сразу, чужой неотслеживаемый файл цел, итог — один раз', async () => {
    const { hub, copy } = pair();
    fs.writeFileSync(path.join(copy, 'start-agent.bat'), 'mine');
    release(hub, '1.0.1');
    const r = await up.checkUpdate({ root: copy });
    release(hub, '1.0.2'); // вышло, пока человек читал: ставится то, что показали
    assert.deepStrictEqual(await up.applyUpdate({ root: copy, ...r }), { ok: true });
    assert.strictEqual(version(copy), '1.0.1');
    assert.strictEqual(fs.readFileSync(path.join(copy, 'start-agent.bat'), 'utf8'), 'mine');
    let installs = 0;
    await up.finishUpdate({ root: copy, install: () => (installs++, { ok: true }), log: () => {} });
    assert.strictEqual(installs, 0, 'библиотеки те же, а npm запустился');
    assert.deepStrictEqual(up.takeResult(copy), { ok: true, version: '1.0.1' });
    assert.strictEqual(up.takeResult(copy), null);
    assert.strictEqual((await up.checkUpdate({ root: copy, running: '1.0.0' })).state, 'available');
  });

  await check('новые библиотеки ставятся при следующем запуске; сбой возвращает прежнюю версию', async () => {
    const { hub, copy } = pair();
    release(hub, '1.0.1', { deps: { a: '2' } });
    const r = await up.checkUpdate({ root: copy });
    assert.strictEqual(r.deps, true);
    await up.applyUpdate({ root: copy, ...r });
    assert.strictEqual(up.takeResult(copy), null, 'итог раньше установки библиотек');
    const seen = [];
    const broken = (root) => (seen.push(version(root)), { ok: seen.length > 1, error: 'нет сети' });
    await up.finishUpdate({ root: copy, install: broken, log: () => {} });
    assert.deepStrictEqual(seen, ['1.0.1', '1.0']);
    assert.strictEqual(version(copy), '1.0');
    assert.deepStrictEqual(up.takeResult(copy), { ok: false, version: '1.0', latest: '1.0.1', error: 'нет сети' });
    // Со второго раза — получилось.
    await up.applyUpdate({ root: copy, ...(await up.checkUpdate({ root: copy })) });
    await up.finishUpdate({ root: copy, install: () => ({ ok: true }), log: () => {} });
    assert.deepStrictEqual([version(copy), up.takeResult(copy)], ['1.0.1', { ok: true, version: '1.0.1' }]);
  });

  await check('библиотеки не встали и при возврате — об этом сказано, а не «всё возвращено»', async () => {
    const { hub, copy } = pair();
    release(hub, '1.0.1', { deps: { a: '2' } });
    await up.applyUpdate({ root: copy, ...(await up.checkUpdate({ root: copy })) });
    const lines = [];
    await up.finishUpdate({ root: copy, install: () => ({ ok: false, error: 'нет сети' }), log: (l) => lines.push(l) });
    assert.strictEqual(version(copy), '1.0');
    assert.match(up.takeResult(copy).error, /^нет сети; .*npm install/);
    assert.match(lines.at(-1), /npm install/);
  });

  await check('второе обновление раньше перезапуска не отменяет установку библиотек первого', async () => {
    const { hub, copy } = pair();
    const next = async () => up.applyUpdate({ root: copy, ...(await up.checkUpdate({ root: copy })) });
    release(hub, '1.0.1', { deps: { a: '2' } });
    await next();
    release(hub, '1.0.2', { deps: { a: '2' } });
    assert.deepStrictEqual(await next(), { ok: true });
    const seen = [];
    await up.finishUpdate({ root: copy, install: (root) => (seen.push(version(root)), { ok: seen.length > 1, error: 'нет сети' }), log: () => {} });
    assert.deepStrictEqual(seen, ['1.0.2', '1.0'], 'возврат — к версии, чьи библиотеки стоят');
    assert.deepStrictEqual(up.takeResult(copy), { ok: false, version: '1.0', latest: '1.0.2', error: 'нет сети' });
  });

  await check('обрыв до замены файлов — окно не говорит, что обновилось', async () => {
    const { hub, copy } = pair();
    release(hub, '1.0.1');
    const r = await up.checkUpdate({ root: copy });
    await up.applyUpdate({ root: copy, ...r });
    g(copy, 'reset', '-q', '--hard', 'HEAD~1'); // запись есть, а код прежний
    assert.strictEqual(up.takeResult(copy), null);
    assert.strictEqual((await up.checkUpdate({ root: copy })).state, 'available');
  });

  await check('свои правки, другая ветка и свои коммиты — обновление отказывается', async () => {
    const { hub, copy } = pair();
    release(hub, '1.0.1');
    const refuse = async (re) => {
      const r = await up.checkUpdate({ root: copy });
      assert.match(r.blocked, re);
      assert.match((await up.applyUpdate({ root: copy, ...r })).error, re);
      assert.strictEqual(version(copy), '1.0');
    };
    fs.appendFileSync(path.join(copy, 'docs', 'CHANGELOG.md'), 'моё');
    await refuse(/незакоммиченные/);
    g(copy, 'checkout', '-q', '--', '.');
    g(copy, 'switch', '-q', '-c', 'idea');
    await refuse(/idea/);
    g(copy, 'switch', '-q', 'main');
    g(copy, 'commit', '-q', '--allow-empty', '-m', 'mine');
    await refuse(/свои коммиты/);
  });

  await check('свой игнорируемый файл с именем нового файла — отказ, а не замена', async () => {
    const { hub, copy } = pair();
    fs.appendFileSync(path.join(copy, '.git', 'info', 'exclude'), '\nNOTES.md\n');
    fs.writeFileSync(path.join(copy, 'NOTES.md'), 'моё');
    fs.writeFileSync(path.join(hub, 'NOTES.md'), 'чужое');
    release(hub, '1.0.1');
    const r = await up.applyUpdate({ root: copy, ...(await up.checkUpdate({ root: copy })) });
    assert.strictEqual(fs.readFileSync(path.join(copy, 'NOTES.md'), 'utf8'), 'моё');
    assert.match(r.error, /NOTES\.md/);
    assert.deepStrictEqual([version(copy), up.takeResult(copy)], ['1.0', null]);
  });

  await check('здесь новее, чем на GitHub; скачано мимо кнопки — только перезапуск', async () => {
    const { copy } = pair();
    release(copy, '1.0.1');
    assert.strictEqual((await up.checkUpdate({ root: copy })).state, 'ahead');
    const r = await up.checkUpdate({ root: copy, running: '1.0' });
    assert.deepStrictEqual([r.state, r.current, r.latest], ['restart', '1.0', '1.0.1']);
  });

  await check('нет связи, не git и папка внутри чужого репозитория — понятная ошибка', async () => {
    const { copy } = pair();
    const inside = path.join(copy, 'docs');
    assert.match((await up.checkUpdate({ root: inside })).error, /git clone/);
    g(copy, 'remote', 'set-url', 'origin', path.join(TMP, 'нет такой'));
    assert.match((await up.checkUpdate({ root: copy })).error, /GitHub/);
    assert.match((await up.checkUpdate({ root: TMP })).error, /git clone/);
  });

  await check('старый процессор: Electron распаковывается из кэша только с верной суммой', () => {
    if (process.platform !== 'linux' || spawnSync('zip', ['-v']).status !== 0 || spawnSync('unzip', ['-v']).status !== 0) return;
    const dir = path.join(TMP, 'electron');
    const cache = path.join(TMP, 'cache', 'x');
    fs.mkdirSync(dir);
    fs.mkdirSync(cache, { recursive: true });
    const name = `electron-v9.9.9-linux-${process.arch}.zip`;
    fs.writeFileSync(path.join(TMP, 'electron-bin'), 'bin');
    execFileSync('zip', ['-q', '-j', path.join(cache, name), path.join(TMP, 'electron-bin')]);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"version":"9.9.9"}');
    const sums = (sum) => fs.writeFileSync(path.join(dir, 'checksums.json'), JSON.stringify({ [name]: sum }));
    sums('0'.repeat(64));
    assert.strictEqual(up.unpackElectron(dir, path.join(TMP, 'cache')), false);
    sums(crypto.createHash('sha256').update(fs.readFileSync(path.join(cache, name))).digest('hex'));
    assert.strictEqual(up.unpackElectron(dir, path.join(TMP, 'cache')), true);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'dist', 'electron-bin'), 'utf8'), 'bin');
  });

  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `\nобновление: провалов — ${failed}` : '\nобновление: все проверки прошли');
})();
