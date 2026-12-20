'use strict';

/**
 * Окружение дочерних процессов (issue #6): run_command и MCP-серверы получают
 * только белый список переменных, ключи из окружения d3m3nk0 — никогда.
 * Модель и сеть не нужны. Значения «ключей» здесь выдуманные.
 * Запуск: node test/env-allowlist.js (входит в npm test).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-env-'));
const HOME = path.join(TMP, 'home');
fs.mkdirSync(path.join(HOME, 'sessions'), { recursive: true });
process.env.D3M3NK0_HOME = HOME;

// Выдуманные «секреты» в окружении самого d3m3nk0.
const FAKE = 'fake-value-for-test-only';
process.env.D3M3NK0_TEST_API_KEY = FAKE;
process.env.D3M3NK0_TEST_GITHUB_TOKEN = FAKE;
process.env.D3M3NK0_TEST_DB_PASSWORD = FAKE;
process.env.D3M3NK0_TEST_PLAIN = 'plain-value';

const { childEnv, parsePassthrough, isBaseAllowed } = require('../src/core/child-env');
const { runTool } = require('../src/core/tools');
const { McpManager } = require('../src/core/mcp');
const { DEFAULTS } = require('../src/core/config');

let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    failed = true;
  }
}

/** Окружение, которое увидела команда: печатаем его из node в JSON. */
async function envSeenByCommand(ctxExtra = {}) {
  const script = path.join(TMP, 'print-env.js');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.env))');
  const out = await runTool('run_command', { command: `"${process.execPath}" "${script}"` }, { workdir: TMP, ...ctxExtra });
  const m = String(out).match(/stdout:\n([\s\S]*)$/);
  assert.ok(m, `нет stdout: ${out}`);
  return JSON.parse(m[1].trim());
}

/** Есть ли имя в объекте без учёта регистра (Windows). */
function hasName(env, name) {
  return Object.keys(env).some((k) => k.toUpperCase() === name.toUpperCase());
}

const WIN_BASE = {
  Path: 'C:\\Windows\\system32;C:\\Program Files\\nodejs',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  SystemRoot: 'C:\\Windows',
  SystemDrive: 'C:',
  windir: 'C:\\Windows',
  ComSpec: 'C:\\Windows\\system32\\cmd.exe',
  TEMP: 'C:\\Temp',
  TMP: 'C:\\Temp',
  USERPROFILE: 'C:\\Users\\someone',
  APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  NUMBER_OF_PROCESSORS: '8',
  DriverData: 'C:\\Windows\\System32\\Drivers\\DriverData',
  CUDA_PATH: 'C:\\Program Files\\NVIDIA GPU Computing Toolkit\\CUDA\\v13.0',
  CUDA_PATH_V13_0: 'C:\\Program Files\\NVIDIA GPU Computing Toolkit\\CUDA\\v13.0',
  JAVA_HOME: 'C:\\Program Files\\Java',
  OLLAMA_FLASH_ATTENTION: '1',
  ANTHROPIC_API_KEY: FAKE,
  OPENAI_API_KEY: FAKE,
  NVIDIA_API_KEY: FAKE,
  GITHUB_TOKEN: FAKE,
  AWS_SECRET_ACCESS_KEY: FAKE,
  SOME_OTHER_VAR: 'x',
};

(async () => {
  await check('childEnv: системные переменные Windows проходят, ключи — нет', () => {
    const env = childEnv({ base: WIN_BASE, platform: 'win32' });
    for (const k of ['Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS']) {
      assert.strictEqual(env[k], WIN_BASE[k], `нет ${k}`);
    }
    for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'NVIDIA_API_KEY', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'SOME_OTHER_VAR']) {
      assert.ok(!(k in env), `${k} не должен проходить`);
    }
  });

  await check('childEnv: видеокарта — DriverData и CUDA_PATH* проходят, OLLAMA_* только через envPassthrough', () => {
    const env = childEnv({ base: WIN_BASE, platform: 'win32' });
    for (const k of ['DriverData', 'CUDA_PATH', 'CUDA_PATH_V13_0', 'JAVA_HOME']) assert.strictEqual(env[k], WIN_BASE[k], `нет ${k}`);
    assert.ok(!('OLLAMA_FLASH_ATTENTION' in env), 'личная настройка прошла без envPassthrough');
    const withPass = childEnv({ base: WIN_BASE, platform: 'win32', passthrough: ['OLLAMA_FLASH_ATTENTION'] });
    assert.strictEqual(withPass.OLLAMA_FLASH_ATTENTION, '1');
  });

  await check('childEnv: POSIX — HOME, PATH, LANG, LC_* проходят', () => {
    const env = childEnv({ base: { HOME: '/home/u', PATH: '/usr/bin', LANG: 'ru_RU.UTF-8', LC_ALL: 'C', SHELL: '/bin/sh', OPENAI_API_KEY: FAKE }, platform: 'linux' });
    assert.deepStrictEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'LC_ALL', 'PATH', 'SHELL']);
  });

  await check('childEnv: envPassthrough пропускает обычное имя, имя-секрет — никогда', () => {
    const base = { PATH: '/bin', MY_PROJECT_DIR: '/p', GITHUB_TOKEN: FAKE, MY_API_KEY: FAKE };
    const env = childEnv({ base, passthrough: ['my_project_dir', 'GITHUB_TOKEN', 'MY_API_KEY'], platform: 'linux' });
    assert.strictEqual(env.MY_PROJECT_DIR, '/p');
    assert.ok(!('GITHUB_TOKEN' in env));
    assert.ok(!('MY_API_KEY' in env));
    assert.deepStrictEqual(parsePassthrough(['A', 'GITHUB_TOKEN', 'x_secret', 'DB_PASSWORD', '', 5]).rejected, ['GITHUB_TOKEN', 'x_secret', 'DB_PASSWORD']);
  });

  await check('childEnv: env из конфига MCP проходит как есть и заменяет Path без дубля (Windows)', () => {
    const env = childEnv({ base: WIN_BASE, platform: 'win32', extra: { PATH: 'D:\\tools', SERVER_API_KEY: 'from-config', N: 5 } });
    assert.strictEqual(env.PATH, 'D:\\tools');
    assert.ok(!('Path' in env), 'остался второй Path');
    assert.strictEqual(env.SERVER_API_KEY, 'from-config');
    assert.strictEqual(env.N, '5');
    assert.ok(!('ANTHROPIC_API_KEY' in env));
  });

  await check('childEnv: функции bash не передаются', () => {
    const env = childEnv({ base: { PATH: '/bin', TERM: '() { :; }; echo pwned' }, platform: 'linux' });
    assert.ok(!('TERM' in env));
  });

  await check('isBaseAllowed без учёта регистра', () => {
    assert.ok(isBaseAllowed('Path') && isBaseAllowed('comspec') && isBaseAllowed('SystemRoot'));
    assert.ok(!isBaseAllowed('ANTHROPIC_API_KEY') && !isBaseAllowed('D3M3NK0_HOME'));
  });

  await check('config: envPassthrough по умолчанию пустой', () => {
    assert.deepStrictEqual(DEFAULTS.envPassthrough, []);
  });

  await check('run_command не видит ключи из окружения d3m3nk0, PATH видит', async () => {
    const env = await envSeenByCommand();
    assert.ok(hasName(env, 'PATH'), 'нет PATH');
    for (const k of ['D3M3NK0_TEST_API_KEY', 'D3M3NK0_TEST_GITHUB_TOKEN', 'D3M3NK0_TEST_DB_PASSWORD', 'D3M3NK0_TEST_PLAIN', 'D3M3NK0_HOME']) {
      assert.ok(!hasName(env, k), `${k} утёк в команду`);
    }
    assert.ok(!JSON.stringify(env).includes(FAKE), 'значение ключа утекло');
  });

  await check('run_command: envPassthrough из конфига доходит до команды, имя-секрет — нет', async () => {
    const env = await envSeenByCommand({ envPassthrough: ['D3M3NK0_TEST_PLAIN', 'D3M3NK0_TEST_API_KEY'] });
    assert.strictEqual(env.D3M3NK0_TEST_PLAIN, 'plain-value');
    assert.ok(!hasName(env, 'D3M3NK0_TEST_API_KEY'));
  });

  await check('MCP-сервер не получает ключи из окружения, но получает свой env из конфига', async () => {
    const mcp = new McpManager();
    try {
      const report = await mcp.connectAll(
        {
          envsrv: {
            command: process.execPath,
            args: [path.join(__dirname, 'helpers', 'env-mcp.js')],
            env: { SERVER_SETTING: 'from-config' },
          },
        },
        { envPassthrough: ['D3M3NK0_TEST_PLAIN'] },
      );
      assert.ok(report[0]?.ok, `сервер не подключился: ${JSON.stringify(report)}`);
      const env = JSON.parse(await mcp.call('mcp__envsrv__env_names', {}));
      assert.strictEqual(env.SERVER_SETTING, 'from-config');
      assert.strictEqual(env.D3M3NK0_TEST_PLAIN, 'plain-value');
      assert.ok(hasName(env, 'PATH'), 'нет PATH');
      for (const k of ['D3M3NK0_TEST_API_KEY', 'D3M3NK0_TEST_GITHUB_TOKEN', 'D3M3NK0_TEST_DB_PASSWORD', 'D3M3NK0_HOME']) {
        assert.ok(!hasName(env, k), `${k} утёк в MCP-сервер`);
      }
    } finally {
      await mcp.closeAll();
    }
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) {
    console.log('\nЕсть ошибки');
    process.exit(1);
  }
  console.log('\nОкружение дочерних процессов: всё в порядке');
})();
