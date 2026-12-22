'use strict';

/**
 * Отдельный значок сервера модели: своя маленькая программа без окна (Windows).
 * Запускает, меняет и останавливает модель, когда d3m3nk0 закрыт, — сервером могут
 * пользоваться и другие программы. Включается в «Настройки → Профили провайдеров».
 *
 *   electron src/main/server-tray.js [--home=папка настроек] [--pick]
 *
 * Модели — профили с файлом запуска; настройки только читаются. --pick (ярлык на
 * рабочем столе): модель не работает — спросить, какую поднять. Второй такой значок
 * не появляется: новый запуск передаёт просьбу первому (каналы — tray.js).
 */

const homeArg = process.argv.find((a) => a.startsWith('--home='));
if (homeArg) process.env.D3M3NK0_HOME = homeArg.slice('--home='.length);

const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, Tray, Menu, dialog, shell } = require('electron');
const { HOME, loadConfig } = require('../core/config');
const I18N = require('../i18n/i18n');
const { isUncensored } = require('../core/cautious');
const { launchServer, serverFailed } = require('../core/autostart');
const { switchServer, findServers, listProcesses, killTree } = require('../core/server-switch');
const { serverIcon } = require('./app-icon');
const { copyId, wakeHidden, answerWakes, SERVER, SERVER_QUIT, FOCUS } = require('./tray');

const tr = I18N.tr;
const ID = copyId(HOME);
const LOG = path.join(HOME, 'server.log');
const ROOT = path.join(__dirname, '..', '..');
app.setPath('userData', path.join(HOME, 'server-tray')); // папка окна занята окном

let tray = null;
let current = null; // работающая модель: { pid, profile }
let starting = null; // профиль, который поднимаем
let runNo = 0;

const models = () => (loadConfig().profiles || []).filter((p) => p?.startCommand);
const alive = () => {
  if (!current) return false;
  try {
    process.kill(current.pid, 0);
    return true;
  } catch {
    current = null;
    return false;
  }
};

function update() {
  const p = starting || (alive() ? current.profile : null);
  tray.setImage(serverIcon({ running: !!p, bad: !!p && isUncensored(p.model, p.name) }));
  tray.setToolTip(starting ? tr('Загружается: {name}', { name: starting.name }) : p ? p.name : tr('Модель остановлена'));
}

let looking = null;
/** Найти работающий сервер, кто бы его ни запустил: d3m3nk0, этот значок или человек. */
function look() {
  looking ||= (async () => {
    const procs = await listProcesses();
    if (!procs.length) return;
    const found = findServers(models(), procs)[0];
    current = found ? { pid: found.pid, profile: found.profile } : null;
    update();
  })().finally(() => (looking = null));
  return looking;
}

const say = (title, content) => tray.displayBalloon({ title, content, icon: serverIcon({ running: true }) });

async function start(profile) {
  const run = ++runNo;
  starting = profile;
  update();
  let launchedAt = 0;
  const r = await switchServer(profile, models(), {
    replace: true,
    launch: (file, opts) => {
      launchedAt = Date.now();
      launchServer(file, { ...opts, tray: ID, logFile: LOG });
    },
    isGone: () => launchedAt > 0 && serverFailed(LOG),
  }).catch((e) => ({ ok: false, error: String(e.message || e) }));
  if (run !== runNo) return; // уже выбрали другую или остановили
  starting = null;
  await look();
  if (r.ok) say(profile.name, tr('Модель готова'));
  else say(tr('Модель не запустилась'), r.error);
}

async function stop() {
  runNo++;
  starting = null;
  await look();
  if (alive()) await killTree(current.pid);
  current = null;
  update();
}

function openAgent() {
  wakeHidden(ID + FOCUS).then((shown) => {
    if (shown) return;
    const env = { ...process.env, D3M3NK0_HOME: HOME };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn('cmd.exe', ['/d', '/c', 'npm start'], { cwd: ROOT, env, detached: true, stdio: 'ignore', windowsHide: true }).on('error', (e) => say('d3m3nk0', e.message)).unref();
  });
}

function menu() {
  const on = alive();
  const now = starting || (on ? current.profile : null);
  return Menu.buildFromTemplate([
    { label: starting ? tr('Загружается: {name}', { name: starting.name }) : on ? tr('Работает: {name}', { name: now.name }) : tr('Модель остановлена'), enabled: false },
    { type: 'separator' },
    ...models().map((p) => ({ label: p.name, type: 'checkbox', checked: now?.id === p.id, click: () => now?.id !== p.id && start(p) })),
    { type: 'separator' },
    { label: tr('Открыть d3m3nk0'), click: openAgent },
    { label: tr('Журнал сервера'), click: () => shell.openPath(LOG) },
    { label: tr('Остановить модель'), enabled: !!now, click: stop },
    { type: 'separator' },
    { label: now ? tr('Выйти и остановить модель') : tr('Выйти'), click: () => stop().then(() => app.exit(0)) },
  ]);
}

let asking = false;
/** Запущено ярлыком: модель не работает — спросить, какую поднять. */
async function pick() {
  await look();
  const list = models();
  if (asking) return;
  if (starting) return say(starting.name, tr('Загружается: {name}', { name: starting.name }));
  if (alive()) return say(current.profile.name, tr('Модель уже работает'));
  if (!list.length) return say(tr('Модель остановлена'), tr('Нет профилей с файлом запуска: добавьте его в настройках d3m3nk0'));
  asking = true;
  const { response } = await dialog.showMessageBox({
    type: 'question', noLink: true, icon: path.join(__dirname, 'icon.png'), title: tr('Сервер модели'), message: tr('Какую модель запустить?'),
    buttons: [...list.map((p) => p.name), tr('Отмена')], defaultId: 0, cancelId: list.length,
  });
  asking = false;
  if (list[response]) start(list[response]);
}

app.on('window-all-closed', () => {}); // окон нет, программа живёт значком

app.whenReady().then(async () => {
  I18N.setLang(loadConfig().language);
  if (await wakeHidden(ID + (process.argv.includes('--pick') ? SERVER : `${SERVER}-alive`))) return app.exit(0);
  // Настройку выключили, пока мы загружались: значок снова ведёт d3m3nk0. Ярлык работает и без неё.
  if (!process.argv.includes('--pick') && !loadConfig().separateServer) return app.exit(0);
  answerWakes(ID + SERVER, () => {
    pick();
    return true;
  });
  answerWakes(`${ID}${SERVER}-alive`, () => {
    look(); // d3m3nk0 только что запустил или сменил модель
    return true;
  });
  answerWakes(ID + SERVER_QUIT, () => {
    setTimeout(() => app.exit(0), 100); // ответ должен успеть уйти
    return true;
  });
  tray = new Tray(serverIcon({ running: false }));
  tray.on('click', () => tray.popUpContextMenu(menu()));
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  update();
  if (process.argv.includes('--pick')) pick();
  else look();
  // Модель закрыли или сменили без нас: следим за процессом, а пустой список перечитываем реже.
  let ticks = 0;
  setInterval(() => {
    const was = !!current;
    const on = alive();
    if (was && !on) update();
    if (!on && !starting && (was || ++ticks % 6 === 0)) look();
  }, 5000);
});
