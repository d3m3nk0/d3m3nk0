'use strict';

/**
 * Смена локальной модели: остановить сервер одного профиля и поднять сервер другого.
 *
 * Два профиля с файлами запуска на одном адресе (PolyStrata с двумя моделями)
 * одновременно не работают: порт и видеопамять одни. Поэтому перед запуском
 * второго первый нужно закрыть.
 *
 * Останавливаем только то, что узнали: процесс, который выполняет файл запуска
 * (startCommand) одного из профилей. Кто запустил его — d3m3nk0 или человек
 * двойным щелчком, — не важно. Любая другая программа на этом порту остаётся
 * работать, а человек получает просьбу закрыть её самому. Только Windows.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { tr } = require('../i18n/i18n');
const { probeProfile } = require('./profiles');
const { ensureServer, launchServer, trayMark } = require('./autostart');

const PROBE_MS = 3000;
const STOP_TIMEOUT_MS = 20000;

/** Порт локального сервера профиля; null — сервер не на этом компьютере. */
function localPort(profile) {
  try {
    const u = new URL(profile.baseUrl);
    if (!/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(u.hostname)) return null;
    return u.port || (u.protocol === 'https:' ? '443' : '80');
  } catch {
    return null;
  }
}

const fileKey = (file) => path.win32.normalize(String(file || '')).toLowerCase();

/** Профили, которые делят с этим один локальный адрес и сами запускают свой сервер (вместе с ним). */
function neighbours(profile, all) {
  const port = profile?.startCommand ? localPort(profile) : null;
  if (!port) return [];
  return (Array.isArray(all) ? all : []).filter((p) => p?.startCommand && localPort(p) === port);
}

/** Из чего выбирать при запуске: по одному профилю на модель. Меньше двух — спрашивать не о чем. */
function choicesFor(profile, all) {
  const list = neighbours(profile, all);
  // Два профиля одной модели (разные пределы) — один сервер: важнее активный.
  const unique = list.filter((p, i) => p.id === profile.id || (fileKey(p.startCommand) !== fileKey(profile.startCommand) && list.findIndex((q) => fileKey(q.startCommand) === fileKey(p.startCommand)) === i));
  return unique.length > 1 ? unique : [];
}

/** Процессы Windows: [{ pid, parent, name, command, exe }]. Не вышло — пустой список. */
function listProcesses() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; command = $_.CommandLine; exe = $_.ExecutablePath } } | ConvertTo-Json -Compress`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000, maxBuffer: 64 * 1024 * 1024 }, (_e, out) => {
      try {
        resolve([].concat(JSON.parse(out)));
      } catch {
        resolve([]);
      }
    });
  });
}

/** Остановить процесс вместе с потомками. */
function killTree(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }, (e) => resolve(!e));
  });
}

/** Процесс выполняет этот файл: cmd.exe с полным путём к .bat/.cmd или сам .exe. */
function runsFile(proc, file) {
  const key = fileKey(file);
  if (/\.exe$/.test(key)) return !!proc.exe && fileKey(proc.exe) === key;
  if (!/^cmd\.exe$/i.test(proc.name || '')) return false;
  const line = String(proc.command || '').replace(/\//g, '\\').toLowerCase();
  const at = line.indexOf(key);
  // Путь целиком: «run.bat» не должен найтись в «run.bat.old» или «my run.bat».
  return at > 0 && /[\s"]/.test(line[at - 1]) && /^(?:["\s]|$)/.test(line.slice(at + key.length));
}

/**
 * Работающие серверы профилей: [{ profile, pid, command }]. Окно cmd, в котором программа
 * уже завершилась (в нём остался текст ошибки), сервером не считается.
 */
function findServers(profiles, procs) {
  const out = [];
  for (const proc of procs) {
    const profile = profiles.find((p) => runsFile(proc, p.startCommand));
    if (!profile) continue;
    const busy = /d3m3nk0-tray-/.test(proc.command) || /\.exe$/i.test(profile.startCommand) || procs.some((p) => p.parent === proc.pid && p.pid !== proc.pid && !/^conhost\.exe$/i.test(p.name || ''));
    if (busy) out.push({ profile, pid: proc.pid, command: String(proc.command || '') });
  }
  return out;
}

/** Сервер, который эта копия d3m3nk0 запустила без окна (метка — autostart.js); null — нет такого. */
function trayServer(profiles, procs, id) {
  return findServers(profiles, procs).find((s) => s.command.includes(trayMark(id))) || null;
}

/**
 * Поднять сервер профиля; если адрес занят сервером другого профиля — сменить его.
 * Возвращает то же, что ensureServer, и ещё:
 *   needReplace: true, running — работает другая модель, а replace не разрешён;
 *   restored — новая не поднялась, прежняя запускается снова (restore).
 * replace — человек согласился остановить работающую модель.
 * onStage: к этапам ensureServer добавляется 'stop'.
 * probe, launch, list, kill, sleep — подменяются в тестах.
 */
async function switchServer(profile, all, opts = {}) {
  const {
    replace = false, restore = false, onStage = () => {}, onStatus = () => {},
    probe = probeProfile, launch = launchServer, list = listProcesses, kill = killTree,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stopTimeoutMs = STOP_TIMEOUT_MS,
  } = opts;
  const start = (extra) => ensureServer(profile, { ...opts, probe, launch, sleep, ...extra });

  const mates = neighbours(profile, all);
  const isOwn = (s) => fileKey(s.profile.startCommand) === fileKey(profile.startCommand);
  if (!mates.some((p) => !isOwn({ profile: p }))) return start();

  const first = await probe(profile, { timeoutMs: PROBE_MS });
  if (first.ok || (first.reachable !== false && !first.mismatch && !first.loading)) return first;

  const servers = findServers([profile, ...mates], await list());
  const others = servers.filter((s) => !isOwn(s));
  // Свой сервер уже читает модель (окно закрыли и открыли снова) — ждём его, а не запускаем второй.
  const resume = servers.some(isOwn) ? { launch: () => {} } : {};
  if (!others.length) {
    if (first.mismatch && servers.length) return first; // свой сервер, но имя модели в профиле другое
    if (first.mismatch) return { ...first, error: `${first.error}. ${tr('Этот сервер запущен не из профилей d3m3nk0 — закройте его сами и повторите.')}` };
    return start(resume);
  }

  const running = others[0].profile;
  if (!replace) return { ok: false, needReplace: true, running: running.name, error: tr('Сейчас работает «{name}» — сначала её нужно остановить', { name: running.name }) };
  // Проверить до остановки: иначе остались бы без обеих моделей.
  if (!fs.existsSync(profile.startCommand)) return { ok: false, error: tr('Файл запуска сервера не найден: {file}', { file: profile.startCommand }) };

  onStage('stop');
  onStatus(tr('Останавливаю модель «{name}»', { name: running.name }));
  for (const s of others) await kill(s.pid);
  const left = findServers(others.map((s) => s.profile), await list());
  let answer = await probe(profile, { timeoutMs: PROBE_MS });
  for (const end = Date.now() + stopTimeoutMs; answer.reachable !== false && Date.now() < end; ) {
    await sleep(500);
    answer = await probe(profile, { timeoutMs: PROBE_MS });
  }
  if (left.length || answer.reachable !== false) return { ok: false, error: tr('Не удалось остановить «{name}» — закройте окно её сервера и повторите', { name: running.name }) };

  const res = await start(resume);
  if (res.ok || !restore) return res;
  // Новая модель не поднялась: убрать её остатки и вернуть прежнюю.
  for (const s of findServers([profile], await list())) await kill(s.pid);
  try {
    launch(running.startCommand, { onError: () => {} });
  } catch {
    return res;
  }
  return { ...res, restored: running.name, error: `${res.error}. ${tr('Запускаю прежнюю модель «{name}»', { name: running.name })}` };
}

module.exports = { localPort, switchServer, choicesFor, neighbours, findServers, trayServer, listProcesses, killTree };
