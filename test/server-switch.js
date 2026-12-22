'use strict';

/**
 * Смена локальной модели (src/core/server-switch.js): какой процесс считается
 * сервером профиля, что останавливаем, а что нет. Процессы подставные.
 *   node test/server-switch.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { switchServer, choicesFor, findServers } = require('../src/core/server-switch');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-switch-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const bat = (name) => {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, '');
  return file;
};
const URL8 = 'http://127.0.0.1:8080/v1';
const good = { id: 'g', name: 'Q4', baseUrl: URL8, model: 'q4', startCommand: bat('run-q4.bat') };
const evil = { id: 'b', name: 'Heretic', baseUrl: 'http://localhost:8080/v1', model: 'heretic', startCommand: bat('run-heretic.bat') };
const cloud = { id: 'c', name: 'Облако', baseUrl: 'https://api.example.com/v1', model: 'x' };
const all = [good, evil, cloud];

const shell = (pid, file) => ({ pid, parent: 1, name: 'cmd.exe', command: `C:\\WINDOWS\\system32\\cmd.exe /K "${file}"`, exe: 'C:\\WINDOWS\\system32\\cmd.exe' });
const python = (pid, parent) => ({ pid, parent, name: 'python.exe', command: 'python server.py', exe: 'C:\\py\\python.exe' });

/** Подставной компьютер: процессы и модель, которая отвечает на порту. */
function machine({ procs = [], serving = null, broken = null, stubborn = false } = {}) {
  const m = { procs, serving, killed: [], launched: [] };
  m.opts = {
    pollMs: 0, timeoutMs: 40, stopTimeoutMs: 40,
    sleep: () => new Promise((r) => setTimeout(r, 1)),
    probe: async (p) => (m.serving === null ? { ok: false, reachable: false, error: 'нет соединения' } : m.serving === p.model ? { ok: true, models: 1 } : { ok: false, mismatch: true, error: `Модель «${p.model}» не найдена` }),
    list: async () => m.procs,
    kill: async (pid) => {
      m.killed.push(pid);
      if (stubborn) return;
      m.procs = m.procs.filter((p) => p.pid !== pid && p.parent !== pid);
      m.serving = null;
    },
    launch: (file) => {
      m.launched.push(file);
      const p = all.find((x) => x.startCommand === file);
      if (p.id !== broken) m.serving = p.model;
    },
  };
  return m;
}

let failed = 0;
let total = 0;
async function check(name, fn) {
  total++;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

(async () => {
  await check('выбор: только профили с файлом запуска на том же локальном порту; один сервер — не спрашиваем', () => {
    assert.deepStrictEqual(choicesFor(good, all).map((p) => p.id), ['g', 'b']);
    assert.deepStrictEqual(choicesFor(cloud, all), []);
    assert.deepStrictEqual(choicesFor(good, [good, cloud]), []);
    assert.deepStrictEqual(choicesFor(good, [good, { ...good, id: 'g2' }]), []); // та же модель, другие пределы
    assert.deepStrictEqual(choicesFor(good, [good, { ...evil, baseUrl: 'http://127.0.0.1:9090/v1' }]), []);
    assert.deepStrictEqual(choicesFor(good, [good, { ...evil, baseUrl: 'http://192.168.1.5:8080/v1' }]), []);
    assert.deepStrictEqual(choicesFor(undefined, all), []);
  });

  await check('процесс сервера узнаётся по полному пути файла; похожие имена, редактор и пустое окно — нет', () => {
    const found = (...procs) => findServers([good, evil], procs).map((s) => s.pid);
    assert.deepStrictEqual(found(shell(10, good.startCommand), python(11, 10)), [10]);
    assert.deepStrictEqual(found(shell(10, good.startCommand.toUpperCase()), python(11, 10)), [10]);
    assert.deepStrictEqual(found(shell(10, `${good.startCommand}.old`), python(11, 10)), []);
    assert.deepStrictEqual(found(shell(10, `C:\\x${good.startCommand}`), python(11, 10)), []);
    assert.deepStrictEqual(found({ ...shell(10, good.startCommand), name: 'notepad.exe' }, python(11, 10)), []);
    assert.deepStrictEqual(found(shell(10, good.startCommand), { ...python(11, 10), name: 'conhost.exe' }), []);
  });

  await check('работает другая модель, согласия нет — ничего не трогаем, говорим, какая', async () => {
    const m = machine({ procs: [shell(10, good.startCommand), python(11, 10)], serving: 'q4' });
    const r = await switchServer(evil, all, m.opts);
    assert.deepStrictEqual([r.ok, r.needReplace, r.running], [false, true, 'Q4']);
    assert.deepStrictEqual([m.killed, m.launched], [[], []]);
  });

  await check('с согласия: прежний сервер остановлен, новый поднят, этапы по порядку', async () => {
    const m = machine({ procs: [shell(10, good.startCommand), python(11, 10), python(77, 1)], serving: 'q4' });
    const stages = [];
    const r = await switchServer(evil, all, { ...m.opts, replace: true, onStage: (s) => stages.push(s) });
    assert.ok(r.ok && r.started, JSON.stringify(r));
    assert.deepStrictEqual([m.killed, m.launched], [[10], [evil.startCommand]]);
    assert.deepStrictEqual(stages.slice(0, 2), ['stop', 'start']);
  });

  await check('прежняя ещё загружается (порт закрыт) — тоже останавливаем: вдвоём не поместятся', async () => {
    const m = machine({ procs: [shell(10, good.startCommand), python(11, 10)] });
    const r = await switchServer(evil, all, { ...m.opts, replace: true });
    assert.ok(r.ok);
    assert.deepStrictEqual(m.killed, [10]);
  });

  await check('чужая программа на порту: даже с согласия не останавливаем', async () => {
    const m = machine({ procs: [python(50, 1)], serving: 'other' });
    const r = await switchServer(evil, all, { ...m.opts, replace: true });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /не из профилей/);
    assert.deepStrictEqual([m.killed, m.launched], [[], []]);
  });

  await check('нужная модель уже читается с диска — ждём её, второй копии нет', async () => {
    const m = machine({ procs: [shell(20, evil.startCommand), python(21, 20)] });
    setTimeout(() => (m.serving = 'heretic'), 10);
    const r = await switchServer(evil, all, { ...m.opts, replace: true, timeoutMs: 2000 });
    assert.ok(r.ok);
    assert.deepStrictEqual([m.killed, m.launched], [[], []]);
  });

  await check('файла запуска новой нет — прежняя продолжает работать', async () => {
    const m = machine({ procs: [shell(10, good.startCommand), python(11, 10)], serving: 'q4' });
    const gone = { ...evil, startCommand: path.join(TMP, 'нет.bat') };
    const r = await switchServer(gone, [good, gone], { ...m.opts, replace: true });
    assert.match(r.error, /не найден/);
    assert.deepStrictEqual(m.killed, []);
  });

  await check('прежняя не остановилась — новую не запускаем', async () => {
    const m = machine({ procs: [shell(10, good.startCommand), python(11, 10)], serving: 'q4', stubborn: true });
    const r = await switchServer(evil, all, { ...m.opts, replace: true });
    assert.match(r.error, /Не удалось остановить/);
    assert.deepStrictEqual(m.launched, []);
  });

  await check('новая не поднялась: restore возвращает прежнюю, без него — нет', async () => {
    const start = () => machine({ procs: [shell(10, good.startCommand), python(11, 10)], serving: 'q4', broken: 'b' });
    const m = start();
    const r = await switchServer(evil, all, { ...m.opts, replace: true, restore: true });
    assert.deepStrictEqual([r.ok, r.restored], [false, 'Q4']);
    assert.deepStrictEqual(m.launched, [evil.startCommand, good.startCommand]);
    const n = start();
    await switchServer(evil, all, { ...n.opts, replace: true });
    assert.deepStrictEqual(n.launched, [evil.startCommand]);
  });

  console.log(`\nсмена модели: ${total - failed}/${total} проверок пройдено`);
  process.exit(failed ? 1 : 0);
})();
