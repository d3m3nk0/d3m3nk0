'use strict';

/**
 * Electron-оболочка: окно, IPC-мост, жизненный цикл агента.
 *
 * Вся логика агента живёт в главном процессе (Node), рендерер — только UI.
 * Это принципиально: у рендерера нет доступа к файловой системе и процессам.
 */

const { app, BrowserWindow, ipcMain, Menu, dialog, shell, nativeTheme, nativeImage, Notification, Tray, screen, powerMonitor } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOME, loadConfig, saveConfig } = require('../core/config');
const { iconFile, serverIcon } = require('./app-icon');
const I18N = require('../i18n/i18n');

const tr = I18N.tr;
const profiles = require('../core/profiles');
const agents = require('../core/agents');
const characters = require('../core/characters');
const { spawn } = require('node:child_process');
const { launchServer, serverFailed } = require('../core/autostart');
const { switchServer, choicesFor, trayServer, listProcesses, killTree } = require('../core/server-switch');
const { createTray, copyId, wakeHidden, answerWakes, SERVER_QUIT, FOCUS } = require('./tray');
const creator = require('../core/creator');
const updater = require('../core/updater');
const { defenderConfig, cloudReceivers } = require('../core/defender');
const { cautiousState, isUncensored } = require('../core/cautious');
const { Session } = require('../core/session');
const { pruneHistory } = require('../core/edit-history');
const { searchSessions } = require('../core/session-search');
const { unfinishedChats } = require('../core/brief');
const { collectLibrary } = require('../core/library');
const memory = require('../core/memory');
const skills = require('../core/skills');
const folders = require('../core/folders');
const { McpManager, describePlugins } = require('../core/mcp');
const { Agent } = require('../core/agent');
const { NVIDIA_FAST_MODELS } = require('../core/resilience');
const attachments = require('../core/attachments');
const voice = require('../core/voice');
const tts = require('../core/tts');
const azure = require('../core/azure-tts');
const { cropPlan, killRunning, isWithin } = require('../core/tools');
const { guardWindow } = require('./window-guard');
const { applyGlass, clearWindowOptions, clearWindowGlass } = require('./glass');
const { titleBarOptions, paintTitleBar } = require('./titlebar');
const { createNotifier } = require('./notify');
const { createReminders } = require('./reminders');
const tasks = require('../core/tasks');
const phrases = require('../core/phrases');
const { createSidePanel } = require('./side-panel');
const { createPets } = require('./pets');
const { cleanSettings } = require('../core/settings');

const PAGE = path.join(__dirname, '..', 'renderer', 'index.html');

// Режим скриншота: GPU-композитинг в удалённой сессии не отдаёт кадр
// (capturePage падает с UnknownVizError), поэтому рисуем программно.
if (process.env.D3M3NK0_SCREENSHOT) app.disableHardwareAcceleration();

let win = null;
let config = loadConfig();
I18N.setLang(config.language); // язык меню, диалогов и сообщений ядра
// Настройки, по которым идут запросы: активный профиль провайдера поверх обычных полей.
// Профиль и агент (его память и характер) поверх настроек, затем режим создателя (рабочая папка — копия d3m3nk0) или «Защитник» (доступ ask).
const live = () => defenderConfig(creator.creatorConfig(agents.agentConfig(profiles.effectiveConfig(config))));
// Новая сессия запоминает папку, в которой начата: по ней чаты группируются слева.
const freshSession = () => new Session(undefined, { workdir: config.workdir, agent: live().agentId });
let session = freshSession();
let mcp = new McpManager();
let agent = null;
let mcpReport = []; // последний отчёт подключения MCP — для раздела «Плагины»
const pendingPermissions = new Map();

/**
 * Уменьшить картинку для view_image (nativeImage есть только в Electron).
 * null — картинка и так подходит (или Electron её не понял: отправим как есть).
 */
function resizeImage(buf, { maxSide, maxBytes }) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const long = Math.max(width, height);
  if (long <= maxSide && buf.length <= maxBytes) return null;
  const k = Math.min(1, maxSide / long);
  const w = Math.max(1, Math.round(width * k));
  const h = Math.max(1, Math.round(height * k));
  const small = k < 1 ? img.resize({ width: w, height: h, quality: 'good' }) : img;
  // PNG бережёт тонкие линии схем; если он всё ещё тяжёлый — JPEG.
  const png = small.toPNG();
  if (png.length <= maxBytes) return { data: png, mediaType: 'image/png', width: w, height: h };
  return { data: small.toJPEG(85), mediaType: 'image/jpeg', width: w, height: h };
}

/**
 * Обрезать картинку для view_image с region (только окно: nativeImage — часть Electron).
 * Геометрию (границы, увеличение) считает cropPlan из ядра; за краем — ошибка с размером.
 * null — Electron не прочитал файл как картинку.
 */
function cropImage(buf, region) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  const plan = cropPlan(region, img.getSize());
  let part = img.crop(plan.rect);
  if (plan.scale > 1) part = part.resize({ width: plan.outWidth, height: plan.outHeight, quality: 'best' });
  const { width, height } = part.getSize();
  // PNG: на чертежах и схемах тонкие линии и мелкий текст — JPEG их размывает.
  return { data: part.toPNG(), mediaType: 'image/png', width, height, rect: plan.rect, clamped: plan.clamped, scale: plan.scale, imageWidth: plan.imageWidth, imageHeight: plan.imageHeight };
}

function emit(event) {
  if (win && !win.isDestroyed()) win.webContents.send('agent:event', event);
}

// Ход запуска для заставки (src/renderer/splash.js). Этапы: off — заставки нет (снимок,
// самопроверка), idle — ждать нечего, check → [choose] → [stop] → start → load → ready | error —
// сервер модели; choose — ждём, какую модель выберет человек.
let startup = { stage: 'idle' };
function setStartup(next) {
  startup = { ...next, lang: config.language };
  if (win && !win.isDestroyed()) win.webContents.send('startup', startup);
}

const SOUND_KEYS = { ready: 'soundReady', ask: 'soundAsk', update: 'soundUpdate', remind: 'soundRemind' };
const notifier = createNotifier({
  Notification,
  getWindow: () => win,
  tr,
  onOpen: (id) => win.webContents.send('chat:open', { id, current: id === session.id }),
  onUpdate: () => win.webContents.send('update:open'),
  onTasks: (ids) => win.webContents.send('tasks:open', ids),
  onSound: (kind, text) => config.notifySound !== false && win.webContents.send('sound', { kind, style: config[SOUND_KEYS[kind]], text }),
});
// Напоминания приходят и при выключенных уведомлениях: о каждом человек попросил сам.
const reminders = createReminders({
  canShow: () => config.reminders === true && notifier.canShow() && !win.webContents.isLoading(),
  show: notifier.reminder,
  onChange: () => win && !win.isDestroyed() && win.webContents.send('tasks:changed'),
});
const chatName = () => Session.list().find((s) => s.id === session.id)?.name;

function askPermission(req) {
  return new Promise((resolve) => {
    pendingPermissions.set(req.id, { req, resolve });
    if (!win || win.isDestroyed()) return resolve(false);
    win.webContents.send('permission:request', req);
    if (config.notify !== false) notifier.question({ sessionId: session.id, chat: chatName() });
  });
}

/** Ход окончен: вопросы без ответа — отказ, ждать их больше некому. */
function dropPermissions() {
  for (const { resolve } of pendingPermissions.values()) resolve(false);
  pendingPermissions.clear();
}

/**
 * Промис идущей сборки агента. Сборка переподключает MCP-серверы и длится
 * секунды; два параллельных прогона дают двойное подключение и затирают
 * друг другу записи в McpManager. Поэтому сборки выстраиваются в очередь.
 */
let building = null;

/**
 * Собрать агента.
 *  - buildAgent()          — «нужен готовый агент»: если сборка уже идёт,
 *                            присоединиться к ней, а не запускать вторую.
 *  - buildAgent({history} или функция) — явная пересборка (настройки, новая/загруженная
 *                            сессия): ждёт предыдущую и выполняется после неё.
 */
function buildAgent(opts) {
  if (building && opts === undefined) return building;

  const prev = building;
  const run = (async () => {
    if (prev) await prev.catch(() => {}); // ошибка прошлой сборки не блокирует новую
    return doBuildAgent(opts);
  })();

  building = run;
  run.then(
    () => { if (building === run) building = null; },
    () => { if (building === run) building = null; }
  );
  return run;
}

/** Идущий ход: промис, который заканчивается, когда агент всё дописал в журнал. */
let turn = Promise.resolve();
const TURN_END_MS = 5000; // инструмент может не послушаться отмены — вечно не ждём

/** Оборвать идущий ответ и дождаться, пока агент запишет, на чём остановился. */
async function endTurn() {
  agent?.abort();
  await mcp.closeAll(); // вызов плагина на отмену не отвечает — его обрывает закрытие
  if (!agent?.busy) return;
  await Promise.race([turn, new Promise((r) => setTimeout(r, TURN_END_MS))]);
  if (!agent.busy) return;
  agent.shutdown(tr('прервано пользователем')); // остаток в журнал уже не попадёт
  emit({ type: 'idle', outcome: 'stopped' });
}

/** opts — { history, summary, backgroundUsage } или функция: её зовут, когда прежний ход уже закончен. */
async function doBuildAgent(opts = {}) {
  await endTurn();
  const { history = [], summary = null, backgroundUsage = null } = typeof opts === 'function' ? opts() : opts;
  const report = await mcp.connectAll(config.mcpServers, { envPassthrough: config.envPassthrough });
  mcpReport = report;
  for (const r of report) {
    if (!r.ok) {
      emit({ type: 'info', message: tr('MCP {server}: ошибка — {error}', { server: r.server, error: r.error }) });
      continue;
    }
    const kTokens = Math.ceil(r.tokens / 1000);
    emit({
      type: 'info',
      message:
        tr('MCP {server}: {tools} из {total} инструментов (~{k}k токенов)', { server: r.server, tools: r.tools, total: r.total, k: kTokens }) +
        (kTokens > 40 ? ` — ${tr('много, ограничьте набор через "tools" в настройках')}` : ''),
    });
  }
  let self = null;
  const own = (event) => (!self || self === agent) && emit(event); // прежний агент в новый чат не пишет
  agent = self = new Agent({
    config: live(), session, mcp, emit: own, askPermission, imageResizer: resizeImage, imageCropper: cropImage,
    onConfigChange: (patch) => {
      config = saveConfig(patch);
    },
  });
  agent.loadHistory(history, { summary, backgroundUsage });
  emit({ type: 'mcp_status', servers: mcp.status });
  return agent;
}

// Тема окна Windows (рамка, меню, фон до загрузки) — последняя выбранная во «Внешнем виде».
const THEMES = new Set(['system', 'light', 'dark']);
nativeTheme.themeSource = THEMES.has(config.uiTheme) ? config.uiTheme : 'system';
let glassOn = false; // прозрачность окна включает страница: glass:set
let clearWindow = false; // Linux: окно создано прозрачным, его фон не закрашиваем
const windowBg = () => (nativeTheme.shouldUseDarkColors ? '#12141a' : '#f7f7f5');
const windowText = () => (nativeTheme.shouldUseDarkColors ? '#e6e9ef' : '#1d1f24');

// Версия — только в package.json: app.getVersion() читает её оттуда.
// В сайдбаре и заголовке окна — коротко, «0.2» (major.minor).
const VERSION = app.getVersion();
const VERSION_SHORT = VERSION.split('.').slice(0, 2).join('.');

// Модель без отказов — иконка с «плохим котом» на панели задач и в трее.
const catIcon = () => {
  const cur = live();
  return iconFile(HOME, app.getAppPath(), process.platform, isUncensored(cur.model, cur.activeProfileName));
};
let shownIcon = null;
function paintIcons() {
  const icon = catIcon();
  if (!win || win.isDestroyed() || icon === shownIcon) return;
  shownIcon = icon;
  win.setIcon(icon);
}

function createWindow() {
  glassOn = false;
  const clear = clearWindowOptions(config.uiGlass);
  clearWindow = !!clear.transparent;
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: windowBg(),
    ...clear,
    ...titleBarOptions({ bg: windowBg(), text: windowText() }), // до загрузки страницы; дальше — titlebar:set
    title: `d3m3nk0 ${VERSION_SHORT}`,
    icon: (shownIcon = catIcon()), // кот: окно и панель задач
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // preload.js берёт из electron только то, что доступно в песочнице
    },
  });
  // Своё имя окна для Windows: под общим «electron.app.Electron» панель задач берёт
  // иконку из ярлыка «Electron» в меню «Пуск», а не из окна. Имя всей программы не
  // меняем: от него зависят уведомления.
  if (process.platform === 'win32') win.setAppDetails({ appId: `d3m3nk0.${COPY_ID}` });
  // Модель работает без окна: закрытая программа остаётся в трее, иначе её не остановить.
  win.on('close', (e) => {
    if (quitting || config.separateServer || !serverAlive()) return;
    e.preventDefault();
    win.webContents.send('window:hidden');
    win.hide();
    if (!config.trayNoted && notifier.inTray()) config = saveConfig({ trayNoted: true });
  });
  win.on('query-session-end', () => (quitting = true)); // выключение Windows не задерживаем
  // Electron по умолчанию разрешает странице всё. Окну нужны только микрофон
  // (голосовой ввод, без камеры) и запись текста в буфер обмена.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const types = details?.mediaTypes || [];
    const micOnly = permission === 'media' && types.length > 0 && types.every((t) => t === 'audio');
    callback(micOnly || permission === 'clipboard-sanitized-write');
  });
  guardWindow(win.webContents, PAGE);
  win.webContents.on('did-start-loading', () => { // страница начинается заново
    pageNo++;
    sidePanel.closeMonitor();
  });
  win.loadFile(PAGE);
  // <title> страницы иначе заменил бы заголовок окна с версией.
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('focus', () => {
    notifier.clear(); // вернулись в окно — уведомление больше не нужно
    followServer();
  });
  win.on('closed', () => {
    notifier.clear();
    win = null;
    pets?.close(); // иначе окно питомца не дало бы программе закрыться
  });
}

/** Выполнить fn, когда страница уже загружена (или сразу, если загрузка прошла). */
function onRendererReady(fn) {
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', fn);
  else fn();
}

/* ------------------------- сервер без окна и значок в трее ------------------------ */

const COPY_ID = copyId(HOME);
const SERVER_LOG = path.join(HOME, 'server.log');
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
  reminders.stop();
});

// Сервер, запущенный этой копией без окна: { pid, name, bad }. pid — null, пока процесс не найден.
let trayModel = null;
let launchNo = 0; // список процессов, снятый до нового запуска, уже ничего не значит

const serverTray = createTray({
  Tray, Menu, tr,
  getState: () => {
    const active = profiles.findProfile(config, config.activeProfile);
    const running = serverAlive();
    return { icon: serverIcon({ running, bad: trayModel?.bad }), model: trayModel?.name || '', running, busy: !!agent?.busy, several: choicesFor(active, config.profiles).length > 1 };
  },
  actions: {
    open: () => showWindow(),
    pick: () => pickModel(),
    log: () => shell.openPath(SERVER_LOG),
    stop: () => stopTrayModel(),
    quit: async () => {
      quitting = true;
      await stopTrayModel();
      app.quit();
    },
  },
});

function serverAlive() {
  if (trayModel?.pid) {
    try {
      process.kill(trayModel.pid, 0); // сигнал 0 ничего не шлёт — только проверка
    } catch {
      trayModel = null;
    }
  }
  return !!trayModel;
}

/** Найти свой сервер среди процессов: после запуска и если его поднял прошлый запуск d3m3nk0. */
async function findTrayModel() {
  if (process.platform !== 'win32') return;
  const no = launchNo;
  const procs = await listProcesses();
  if (!procs.length || no !== launchNo) return; // список не получен — прежнее остаётся
  const found = trayServer((config.profiles || []).filter((p) => p.startCommand), procs, COPY_ID);
  trayModel = found ? { pid: found.pid, name: found.profile.name, bad: isBad(found.profile) } : null;
  showServerIcon();
}

const SERVER_TRAY = path.join(__dirname, 'server-tray.js');
const serverTrayArgs = () => [SERVER_TRAY, `--home=${path.resolve(HOME)}`];

/** Значок сервера: свой — или отдельной программы, если так выбрано в настройках. */
function showServerIcon() {
  if (!config.separateServer) {
    if (trayModel || serverTray.shown) serverTray.update();
    return;
  }
  serverTray.remove();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Значок уже есть — вторая программа передаст ему «посмотри, что работает» и выйдет.
  spawn(process.execPath, serverTrayArgs(), { env, detached: true, stdio: 'ignore' }).on('error', (e) => emit({ type: 'error', message: e.message })).unref();
}

ipcMain.handle('server:separate', async (_e, on) => {
  if (process.platform !== 'win32') return { ok: false, error: tr('Отдельный значок работает только в Windows') };
  config = saveConfig({ separateServer: on === true });
  if (!config.separateServer) await wakeHidden(COPY_ID + SERVER_QUIT);
  await findTrayModel();
  return { ok: true };
});

/** Ярлык на рабочем столе: запускает модель без d3m3nk0. */
ipcMain.handle('server:shortcut', () => {
  if (process.platform !== 'win32') return { ok: false, error: tr('Отдельный значок работает только в Windows') };
  const own = (config.profiles || []).filter((p) => p.startCommand);
  const name = own.length && own.every((p) => /polystrata/i.test(p.startCommand)) ? 'PolyStrata' : tr('Сервер модели');
  const file = path.join(app.getPath('desktop'), `${name}.lnk`);
  try {
    // Чужой ярлык с таким именем не трогаем.
    if (fs.existsSync(file) && !shell.readShortcutLink(file).args.includes('server-tray.js')) return { ok: false, error: tr('На рабочем столе уже есть другой ярлык «{name}»', { name }) };
    const args = [...serverTrayArgs(), '--pick'].map((a) => `"${a}"`).join(' ');
    const ok = shell.writeShortcutLink(file, 'create', { target: process.execPath, args, cwd: app.getAppPath(), icon: serverIcon({ running: true }), iconIndex: 0, description: tr('Запустить модель без d3m3nk0') });
    return ok ? { ok: true, name } : { ok: false, error: tr('Не удалось создать ярлык') };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/** Запуск сервера для окна: без своего окна, со значком в трее. */
function launchInTray(file, opts) {
  launchServer(file, { ...opts, tray: COPY_ID, logFile: SERVER_LOG });
  if (process.platform !== 'win32') return;
  launchNo++;
  const p = (config.profiles || []).find((x) => x.startCommand === file);
  trayModel = { pid: null, name: p?.name || path.basename(file), bad: !!p && isBad(p) };
  if (!config.separateServer) serverTray.update(); // отдельный значок покажет findTrayModel
}

/** Настройки запуска для switchServer: ход, поиск процесса и «закрылся сам». */
function trayLaunch(onStage = () => {}) {
  let launched = false;
  let looked = null;
  return {
    launch: (file, opts) => {
      launched = true;
      looked = null;
      launchInTray(file, opts);
    },
    onStage: (stage) => {
      if (stage === 'load' && launched) looked ||= findTrayModel();
      onStage(stage);
    },
    isGone: () => launched && !!looked && process.platform === 'win32' && !serverAlive() && serverFailed(SERVER_LOG),
  };
}

async function stopTrayModel() {
  if (trayModel && !trayModel.pid) await findTrayModel();
  if (!serverAlive()) return;
  startRun++; // если модель ещё грузилась, её ожидание больше не нужно
  launchNo++;
  await killTree(trayModel.pid);
  trayModel = null;
  if (!config.separateServer) serverTray.update();
  if (['stop', 'start', 'load'].includes(startup.stage)) setStartup({ stage: 'idle' }); // заставке ждать больше нечего
  if (quitting) return;
  if (win?.isVisible()) emit({ type: 'info', message: tr('Модель остановлена. Запустить снова — правый щелчок по значку модели возле часов.') });
  else app.quit();
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.setAlwaysOnTop(true); // иначе Windows может открыть окно позади других
  win.show();
  win.setAlwaysOnTop(false);
  win.focus();
}

/** Снова спросить на заставке, какую модель поднять. Чат остаётся: страница читает его заново. */
function pickModel() {
  if (agent?.busy || !win || win.isDestroyed()) return;
  startRun++;
  setStartup({ stage: 'wait' });
  win.webContents.once('did-finish-load', () => startActiveServer({ ask: true }));
  win.webContents.reload();
  showWindow();
}

// Сервер закрылся сам: значок обновить, а спрятанную программу не держать.
setInterval(() => {
  if (!trayModel || serverAlive()) return;
  if (config.separateServer) return;
  serverTray.update();
  if (win && !win.isDestroyed() && !win.isVisible() && !agent?.busy) app.quit();
}, 5000).unref();

/**
 * Модель на сервере сменила другая копия d3m3nk0 или человек — переходим на её профиль.
 * Иначе окно показывало бы «хорошего кота» и не включило «Осторожный режим», а отвечал бы
 * Heretic: сервер на чужое имя модели либо отказывает, либо отвечает той, что загружена. Проверка — раз в 10 с, пока окно
 * видно, при возврате в него и перед каждым запросом.
 */
let changing = false; // модель меняем мы сами
async function followServer() {
  const settled = () => !changing && !agent?.busy && ['ready', 'error', 'idle'].includes(startup.stage);
  const was = config.activeProfile;
  const active = profiles.findProfile(config, was);
  const others = choicesFor(active, config.profiles).filter((p) => p.id !== was);
  if (!settled() || !others.length) return;
  const probe = (p) => profiles.probeProfile(p, { timeoutMs: 1500 }).catch(() => ({}));
  if (!(await probe(active)).mismatch) return;
  for (const p of others) {
    const r = await probe(p);
    if (!r.ok || r.warning) continue;
    if (!settled() || config.activeProfile !== was) return;
    config = saveConfig({ activeProfile: p.id });
    agent?.updateConfig(live());
    paintIcons();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('model:changed');
    emit({ type: 'info', message: tr('На сервере теперь работает «{name}» — d3m3nk0 перешёл на неё', { name: p.name }) });
    return;
  }
}
setInterval(() => win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && followServer(), 10000).unref();

const isBad = (p) => isUncensored(p.model, p.name);

// Боковая панель: сервер модели, терминал человека, монитор PolyStrata.
const sidePanel = createSidePanel({
  ipcMain, tr, logFile: SERVER_LOG,
  getWindow: () => win,
  getCurrent: live,
  getProfiles: () => config.profiles,
  isLoading: () => ['start', 'load'].includes(startup.stage) || serverAlive(),
  canStart: () => !!profiles.findProfile(config, config.activeProfile)?.startCommand,
  start: () => {
    if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — попробуйте после ответа') };
    pickModel();
    return { ok: true };
  },
  stop: async () => {
    if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — попробуйте после ответа') };
    if (!serverAlive()) await findTrayModel();
    if (!serverAlive()) return { ok: false, error: tr('Этот сервер запущен не отсюда — закройте его окно сами') };
    await stopTrayModel();
    return { ok: true };
  },
});
// Питомец на рабочем столе; screen работает только после app.whenReady().
let pets = null;
const startPets = () => {
  pets = createPets({
    electron: { ipcMain, app, BrowserWindow, Menu, screen, powerMonitor }, tr,
    getConfig: () => config,
    save: (patch) => (config = saveConfig(patch)),
    getWindow: () => win,
    openMain: showWindow,
  });
};

let startRun = 0; // номер запуска: ответ прежнего после нового выбора не нужен

/**
 * Поднять сервер активного профиля, если у него задан файл запуска. Окно не ждёт:
 * ход показывает заставка, а когда её закрыли — строки в чате.
 *   ask — несколько моделей на одном адресе: сначала спросить на заставке, какую;
 *   replace — модель выбрал человек: работающую другую можно остановить.
 */
async function startActiveServer({ ask = false, replace = false } = {}) {
  const run = ++startRun;
  const active = profiles.findProfile(config, config.activeProfile);
  if (!active?.startCommand) return;
  const t0 = Date.now();
  const about = { name: active.name, model: active.model, bad: isBad(active), since: t0 };
  setStartup({ stage: 'check', ...about });
  const list = choicesFor(active, config.profiles);
  const choices = list.map((p) => ({ id: p.id, name: p.name, model: p.model, bad: isBad(p), last: p.id === active.id }));
  if (ask && choices.length) {
    const answers = await Promise.all(list.map((p) => profiles.probeProfile(p, { timeoutMs: 1000 }).catch(() => ({}))));
    if (run !== startRun) return;
    const marked = choices.map((c, i) => ({ ...c, running: !!answers[i].ok }));
    // Модель уже работает (её подняла другая копия или прошлый запуск) — предлагаем её.
    const first = marked.find((c) => c.running) || marked.find((c) => c.last);
    setStartup({ stage: 'choose', ...about, bad: first.bad, first: first.id, choices: marked });
    return;
  }
  const r = await switchServer(active, config.profiles, {
    replace,
    ...trayLaunch((stage) => run === startRun && startup.stage !== stage && setStartup({ stage, ...about })),
  }).catch((e) => ({ ok: false, error: String(e.message || e) }));
  if (run !== startRun) return;
  findTrayModel();
  if (!r.ok) setStartup({ stage: 'error', ...about, error: r.error, choices });
  else setStartup({ stage: 'ready', ...about, sec: r.started ? Math.round((Date.now() - t0) / 1000) : 0 });
}

app.whenReady().then(async () => {
  setTimeout(pruneHistory, 5000); // старые копии для отката правок
  if (process.env.D3M3NK0_SCREENSHOT || process.env.D3M3NK0_SMOKE) startup = { stage: 'off' };
  else if (process.platform === 'win32') {
    // Та же копия спрятана в трее: она показала своё окно, второе не нужно.
    if (await wakeHidden(COPY_ID)) return app.exit(0);
    answerWakes(COPY_ID, () => {
      if (!win || win.isDestroyed() || win.isVisible()) return false;
      showWindow();
      return true;
    });
    answerWakes(COPY_ID + FOCUS, () => {
      showWindow();
      return true;
    });
  }
  startPets(); // до окна: страница сразу спрашивает о питомцах
  createWindow();
  if (startup.stage !== 'off') {
    pets.sync();
    onRendererReady(() => reminders.start());
    powerMonitor.on('resume', reminders.wake);
  }

  // Обработчики регистрируются до buildAgent(): подключение MCP занимает
  // секунды, и окно успевает загрузиться раньше, теряя событие.
  const screenshotTo = process.env.D3M3NK0_SCREENSHOT;
  const smoke = !!process.env.D3M3NK0_SMOKE;

  if (screenshotTo) {
    // Снимок настоящего окна для документации (docs/screenshots/).
    onRendererReady(async () => {
      const out = path.resolve(screenshotTo);
      let saved = false;

      // Необязательный сценарий: отправить запрос и дождаться ответа,
      // чтобы снимок показывал живой диалог, а не пустое окно.
      const prompt = process.env.D3M3NK0_SHOT_PROMPT;
      if (prompt) {
        try {
          // Идём через UI, а не через IPC: так работают и пузырь пользователя,
          // и блокировка ввода, по которой видно завершение хода.
          await win.webContents.executeJavaScript(
            `(() => {
               const input = document.getElementById('input');
               input.value = ${JSON.stringify(prompt)};
               document.getElementById('send').click();
               return true;
             })()`
          );
          for (let i = 0; i < 240; i++) {
            await new Promise((r) => setTimeout(r, 500));
            const busy = await win.webContents.executeJavaScript("document.body.classList.contains('busy')");
            if (!busy) break;
          }
        } catch (e) {
          console.log('SCREENSHOT: сценарий не выполнен —', e.message);
        }
      }

      for (let attempt = 1; attempt <= 5 && !saved; attempt++) {
        try {
          await new Promise((r) => setTimeout(r, 600)); // дать UI дорисоваться
          const image = await win.webContents.capturePage();
          const size = image.getSize();
          if (!size.width || !size.height) throw new Error('пустой кадр');
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, image.toPNG());
          console.log('SCREENSHOT:', out, JSON.stringify(size));
          saved = true;
        } catch (e) {
          console.log(`SCREENSHOT: попытка ${attempt} не удалась — ${e.message}`);
        }
      }
      app.exit(saved ? 0 : 1);
    });
  }

  if (smoke) {
    // Самопроверка: приложение должно подняться и корректно закрыться.
    onRendererReady(async () => {
      console.log('SMOKE: renderer загружен');
      setTimeout(async () => {
        try {
          const badge = await win.webContents.executeJavaScript(
            "document.getElementById('model-badge').textContent"
          );
          console.log('SMOKE: model-badge =', badge);
        } catch (e) {
          console.log('SMOKE: ошибка проверки —', e.message);
        }
        app.quit();
      }, 1200);
    });
    setTimeout(() => {
      console.log('SMOKE: жёсткий таймаут, выходим');
      app.quit();
    }, 8000);
  }

  // Сервер модели поднимается, пока подключаются плагины: ждать их ему незачем.
  if (startup.stage !== 'off') {
    findTrayModel(); // модель могла остаться от прошлого запуска
    startActiveServer({ ask: true });
  }
  await buildAgent();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  // Окно закрыли посреди ответа: показанное сохраняется в журнал сразу,
  // синхронно — до выхода асинхронная отмена дойти не успеет.
  agent?.shutdown();
  try {
    await mcp.closeAll();
  } catch {
    // закрытие MCP не должно блокировать выход
  }
});

/* ---------------------------------- IPC ---------------------------------- */

ipcMain.handle('startup:get', () => ({ ...startup, lang: config.language }));

// Модель выбрали на заставке (или null — закрыли, не выбирая: прежняя, без остановки чужой).
ipcMain.handle('startup:choose', (_e, id) => {
  if (startup.stage !== 'choose' && startup.stage !== 'error') return { ok: false };
  if (id == null && startup.stage === 'choose') id = startup.choices.find((c) => c.running)?.id ?? null; // не выбрали — та, что уже работает
  if (id != null) {
    if (agent?.busy || !startup.choices?.some((c) => c.id === id) || !profiles.findProfile(config, id)) return { ok: false };
    config = saveConfig({ activeProfile: id });
    agent?.updateConfig(live());
  }
  startActiveServer({ replace: id != null });
  return { ok: true };
});

ipcMain.handle('config:get', () => {
  const cur = live();
  paintIcons(); // окно перечитывает настройки после каждой смены модели
  return {
    ...config,
    apiKey: config.apiKey ? '••••••••' : '',
    hasKey: !!config.apiKey,
    voice: voiceView(),
    profiles: profiles.maskProfiles(config.profiles), // ключи профилей в окно не уходят
    live: { provider: cur.provider, model: cur.model, baseUrl: cur.baseUrl, profile: cur.activeProfileName, workdir: cur.workdir, creator: cur.creatorActive, defender: cur.defenderActive, cautious: cautiousState(cur), uncensored: isUncensored(cur.model, cur.activeProfileName) },
    agents: agents.listAgents(config),
    activeAgent: agents.activeId(config),
    characters: characters.listCharacters().map(({ id, name, text, assistant }) => ({ id, name, text, assistant })),
    creatorSuggest: creator.suggestRepo(),
  };
});

ipcMain.handle('config:set', async (_e, patch) => {
  let clean;
  try {
    clean = cleanSettings(patch, config); // границы значений
  } catch (e) {
    return { ok: false, error: e.message, field: e.field };
  }
  if (!clean.apiKey || clean.apiKey.startsWith('••')) delete clean.apiKey;
  // Профили меняются только своими командами (profiles:*) — с проверкой и без ключей в окне.
  delete clean.profiles;
  delete clean.activeProfile;
  delete clean.agents; // агенты — через agents:*
  delete clean.activeAgent;
  delete clean.character; // характер — через agents:setup и characters:*
  delete clean.characterVoices;
  delete clean.voice; // голос — через voice:save
  delete clean.pet; // питомец — через pets:*
  if ('backgroundProfile' in clean && clean.backgroundProfile != null && !profiles.findProfile(config, clean.backgroundProfile)) {
    return { ok: false, error: tr('Профиль для фоновых задач не найден') };
  }
  if ('creatorRepo' in clean) {
    try {
      clean.creatorRepo = creator.checkCreatorRepo(clean.creatorRepo);
    } catch (e) {
      return { ok: false, error: e.message, field: 'creatorRepo' };
    }
  }
  if (clean.creatorMode && !(clean.creatorRepo ?? config.creatorRepo)) {
    return { ok: false, error: tr('Режим создателя: укажите папку копии d3m3nk0'), field: 'creatorRepo' };
  }
  config = saveConfig(clean);
  // Имя и уведомление агента не касаются: пересборка прервала бы ответ.
  if (Object.keys(clean).every((k) => ['displayName', 'notify', 'notifySound', ...Object.values(SOUND_KEYS)].includes(k))) return { ok: true };
  if (clean.reminders) reminders.wake(); // просроченное за время, пока были выключены, — одним уведомлением
  I18N.setLang(config.language);
  await buildAgent(journalHistory); // читается после прерванного ответа: он тоже нужен модели
  const cur = live();
  return { ok: true, workdir: cur.workdir, model: cur.model, provider: cur.provider };
});

// Режим доступа из шапки: сразу, без пересборки агента и переподключения MCP.
ipcMain.handle('mode:set', (_e, mode) => {
  if (!['ask', 'allow-edits', 'yolo'].includes(mode)) return { ok: false, error: tr('Неизвестный режим доступа') };
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — смените режим после ответа') };
  if (mode === 'yolo' && cautiousState(live()).noYolo) return { ok: false, error: tr('Для этой модели yolo закрыт: у неё убраны отказы, или вы включили «Осторожный режим»') };
  config = saveConfig({ permissionMode: mode });
  agent?.updateConfig(live());
  return { ok: true };
});

/* ----------------------------- режим создателя ----------------------------- */

const creatorRepoOrError = () => {
  const cur = live();
  if (!cur.creatorActive) throw new Error(tr('Режим создателя выключен'));
  return cur.creatorRepo;
};

ipcMain.handle('creator:start', async () => {
  try {
    const pid = await creator.startCopy(creatorRepoOrError());
    return { ok: true, pid };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('creator:stop', async () => ({ ok: true, stopped: await creator.stopCopy() }));

ipcMain.handle('creator:transfer', async () => {
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — перенесите после ответа') };
  try {
    const repo = creatorRepoOrError();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: [tr('Перенести'), tr('Отмена')],
      defaultId: 1,
      cancelId: 1,
      message: tr('Перенести правки копии в основную версию?'),
      detail: tr('Сначала пройдут тесты копии. Основная версия: {app}. Копия: {repo}', { app: creator.APP_ROOT, repo }),
    });
    if (response !== 0) return { ok: false, cancelled: true, error: tr('Отменено') };
    return await creator.transfer(repo, { onStatus: (message) => emit({ type: 'info', message }) });
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

app.on('will-quit', () => {
  sidePanel.quit();
  serverTray.remove();
  creator.stopCopy();
  // Команды агента (cmd.exe и потомки) иначе переживают закрытие окна.
  killRunning();
  speaker.stop();
});

/* -------------------------------- обновление -------------------------------- */

let updating = false;
let restartAfterQuit = false;

/** Закрыть окно и открыть заново — через launch.js: он поставит библиотеки, пока окна нет. */
async function restartApp() {
  restartAfterQuit = true;
  if (config.separateServer) await wakeHidden(COPY_ID + SERVER_QUIT); // его программа мешала бы обновить Electron; вернётся сам
  app.quit();
}
// Последним из will-quit: app.exit() выходит сразу, остальная уборка уже сделана выше.
app.on('will-quit', () => {
  if (restartAfterQuit) app.exit(updater.RESTART_CODE);
});

/** «Проверить обновление»: проверить, показать, что нового, и после согласия поставить. */
async function updateFlow() {
  const ask = async (options) => (await dialog.showMessageBox(win, { noLink: true, title: tr('Обновление d3m3nk0'), ...options })).response;
  const r = await updater.checkUpdate({ running: VERSION });
  if (!r.ok) return r;
  if (r.state === 'latest') return { ok: true, message: tr('Установлена последняя версия: {version}', { version: r.current }) };
  if (r.state === 'ahead') return { ok: true, message: tr('Обновлений нет: здесь версия {version}, на GitHub — {latest}', { version: r.current, latest: r.latest }) };

  const launched = process.env.D3M3NK0_LAUNCHER === '1';
  const byHand = tr('Закройте окно и запустите d3m3nk0 командой npm start: запущенное иначе окно не может перезапустить себя');
  if (r.state === 'restart') {
    const message = tr('Версия {latest} уже скачана, а открыта {version}', { latest: r.latest, version: r.current });
    if (!launched) return { ok: true, message: `${message}. ${byHand}` };
    if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — обновите после ответа') };
    const yes = await ask({ type: 'question', buttons: [tr('Перезапустить'), tr('Позже')], defaultId: 0, cancelId: 1, message, detail: tr('Чаты и настройки сохранятся.') });
    if (yes === 0) restartApp();
    return { ok: true, message: '' };
  }

  const message = tr('Есть новая версия: {latest}. Сейчас — {version}', { latest: r.latest, version: r.current });
  const news = [
    ...r.changes.map((c) => `• ${c.length > 160 ? `${c.slice(0, 159)}…` : c}`),
    ...(r.more ? [tr('…и ещё {n}', { n: r.more })] : []),
  ].join('\n');
  const stop = r.blocked || (launched ? '' : byHand);
  if (stop) {
    await ask({ type: 'info', buttons: [tr('Закрыть')], message, detail: [stop, news].filter(Boolean).join('\n\n') });
    return { ok: true, message: '' };
  }
  const how = r.deps
    ? tr('Окно закроется, скачаются новые библиотеки, и оно откроется само — это может занять несколько минут. Чаты и настройки сохранятся.')
    : tr('Окно закроется и сразу откроется снова. Чаты и настройки сохранятся.');
  const yes = await ask({ type: 'question', buttons: [tr('Обновить и перезапустить'), tr('Позже')], defaultId: 0, cancelId: 1, message, detail: [news, how].filter(Boolean).join('\n\n') });
  if (yes !== 0) return { ok: true, message: '' };
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — обновите после ответа') };
  const done = await updater.applyUpdate(r);
  if (done.ok) restartApp();
  return done.ok ? { ok: true, message: '' } : done;
}

ipcMain.handle('update:check', async () => {
  if (updating) return { ok: true, message: '' }; // второй клик, пока идёт первый
  updating = true;
  try {
    return await updateFlow();
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    updating = false;
  }
});

/**
 * Проверка без вопроса: вскоре после запуска и раз в 6 часов. Ничего не ставит, только
 * сообщает; о каждой версии уведомление одно. Папку, которую обновить нельзя (своя
 * ветка, правки), не беспокоит. Выключается вместе с уведомлениями.
 */
async function lookForUpdate() {
  if (updating || config.notify === false) return;
  const r = await updater.checkUpdate({ running: VERSION }).catch(() => null);
  if (!r?.ok || r.state !== 'available' || r.blocked || !win || win.isDestroyed()) return;
  win.webContents.send('update:available', r.latest);
  if (config.updateNotified !== r.latest && notifier.updateFound(r.latest)) config = saveConfig({ updateNotified: r.latest });
}
// Только у обычного запуска: тесты и снимки окна в сеть не ходят.
if (process.env.D3M3NK0_LAUNCHER === '1' && !process.env.D3M3NK0_SCREENSHOT && !process.env.D3M3NK0_SMOKE) {
  setTimeout(lookForUpdate, 20 * 1000);
  setInterval(lookForUpdate, 6 * 3600 * 1000);
}

// Чем кончилось прошлое обновление: окно спрашивает при запуске, ответ — один раз.
ipcMain.handle('update:result', () => {
  const r = updater.takeResult();
  if (!r) return null;
  return r.ok
    ? { ok: true, message: tr('d3m3nk0 обновлён до версии {version}', { version: r.version }) }
    : { ok: false, error: tr('Версия {latest} не установилась, возвращена {version}: {error}', r) };
});

/* ------------------------- профили провайдеров (Пункт 11) ------------------------ */

const profilesView = () => ({ profiles: profiles.maskProfiles(config.profiles), active: config.activeProfile || null });

// Добавить профиль. Ключ остаётся только в config.json — в окно возвращается без него.
ipcMain.handle('profiles:save', (_e, raw) => {
  try {
    const p = profiles.normalizeProfile(raw);
    config = saveConfig({ profiles: [...(Array.isArray(config.profiles) ? config.profiles : []), p] });
    return { ok: true, id: p.id, ...profilesView() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('profiles:delete', (_e, id) => {
  if (id && id === config.activeProfile) return { ok: false, error: tr('Это активный профиль — сначала выберите другой') };
  config = saveConfig({ profiles: (config.profiles || []).filter((p) => p.id !== id) });
  return { ok: true, ...profilesView() };
});

// «Осторожный режим» профиля: 'on', 'off' или 'auto'. Предупреждение перед 'off' показывает окно.
ipcMain.handle('profiles:cautious', (_e, id, value) => {
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — смените профиль после ответа'), ...profilesView() };
  if (!profiles.findProfile(config, id)) return { ok: false, error: tr('Профиль не найден'), ...profilesView() };
  try {
    config = saveConfig({ profiles: profiles.withCautious(config.profiles, id, value) });
  } catch (e) {
    return { ok: false, error: e.message, ...profilesView() };
  }
  if (id === config.activeProfile) agent?.updateConfig(live());
  return { ok: true, ...profilesView() };
});

/**
 * Выбрать активный профиль (null — обычные настройки «Модель и ключ»).
 * Сначала проверка сервера: недоступен, неверный адрес, нет модели — профиль НЕ
 * включается, остаётся прежний (автопереключения нет). Посреди ответа — отказ.
 * Применяется к следующему запросу без перезапуска: история и MCP остаются.
 * На адресе работает модель другого профиля — ответ needReplace: окно спрашивает
 * человека и повторяет с replace. Новая не поднялась — возвращается прежняя.
 */
ipcMain.handle('profiles:activate', async (_e, id, replace) => {
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас отвечает — смените профиль после ответа'), ...profilesView() };
  let warning = null;
  if (id) {
    const p = profiles.findProfile(config, id);
    if (!p) return { ok: false, error: tr('Профиль не найден'), ...profilesView() };
    // Сервер не запущен, а у профиля есть файл запуска — поднимаем и ждём.
    changing = true;
    const probe = await switchServer(p, config.profiles, { replace: replace === true, restore: true, ...trayLaunch(), onStatus: (message) => emit({ type: 'info', message }) }).finally(() => (changing = false));
    setTimeout(findTrayModel, probe.restored ? 1500 : 0); // прежняя модель только что запущена снова
    if (!probe.ok) return { ok: false, error: probe.error, needReplace: probe.needReplace, running: probe.running, ...profilesView() };
    warning = probe.warning || null;
  }
  if (agent?.busy) return { ok: false, error: tr('Агент начал отвечать — смените профиль после ответа'), ...profilesView() };
  config = saveConfig({ activeProfile: id || null });
  agent?.updateConfig(live());
  const cur = live();
  return { ok: true, warning, live: { provider: cur.provider, model: cur.model, profile: cur.activeProfileName }, ...profilesView() };
});

ipcMain.handle('session:list', () => Session.list().map((s) => ({ ...s, current: s.id === session.id })));

// Поиск по всем чатам: найденное — с именем и папкой, свежие сверху.
ipcMain.handle('session:search', async (_e, query) => {
  const found = new Map((await searchSessions(query)).map((h) => [h.id, h]));
  if (!found.size) return [];
  return Session.list().filter((s) => found.has(s.id)).sort((a, b) => b.mtime - a.mtime).slice(0, 50).map((s) => ({ ...s, ...found.get(s.id) }));
});

// Быстрые модели NVIDIA — общий список в core/resilience.js (они же запасные).

function quickModels(cfg) {
  const list = Array.isArray(cfg.models) && cfg.models.length ? cfg.models : /nvidia/i.test(cfg.baseUrl) ? NVIDIA_FAST_MODELS : [];
  return [...new Set([cfg.model, ...list].filter((m) => typeof m === 'string' && m.trim()))];
}

// Клик по названию модели в шапке: быстрая смена без пересборки MCP.
ipcMain.handle('model:menu', () => {
  return new Promise((resolve) => {
    let choice = null;
    const cur = live();
    // С профилем модель задаётся в профиле: в меню только она, смена — в «Профилях провайдеров».
    const template = (cur.activeProfileName ? [cur.model] : quickModels(config)).map((m) => ({
      label: m,
      type: 'radio',
      checked: m === cur.model,
      click: () => (choice = { model: m }),
    }));
    template.push(
      { type: 'separator' },
      cur.activeProfileName
        ? { label: tr('Профиль «{name}» — сменить…', { name: cur.activeProfileName }), click: () => (choice = { openSettings: true, tab: 'profiles' }) }
        : { label: tr('Другая модель… (Настройки)'), click: () => (choice = { openSettings: true }) },
    );
    Menu.buildFromTemplate(template).popup({
      window: win,
      callback: () => {
        if (!choice?.model || choice.model === cur.model) return resolve(choice || {});
        if (agent?.busy) return resolve({ error: tr('Агент сейчас работает. Остановите его и смените модель.') });
        config = saveConfig({ model: choice.model });
        agent?.setModel(config.model);
        resolve({ model: config.model });
      },
    });
  });
});

/**
 * История для пересборки агента — из журнала, а не из agent.history: в
 * активной истории начало может быть заменено резюме, а номера сообщений
 * журнала нужны агенту, чтобы резюме восстановилось после перезапуска.
 */
function journalHistory() {
  if (session && Session.exists(session.id)) {
    const loaded = Session.load(session.id);
    return { history: loaded.messages, summary: loaded.summary, backgroundUsage: loaded.backgroundUsage };
  }
  return { history: agent?.history || [] };
}

/** Подпись провайдера для меню профиля: по адресу API, без ключей и путей. */
function providerLabel(cfg) {
  let host = '';
  try {
    host = new URL(cfg.baseUrl).hostname;
  } catch {
    return cfg.provider;
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(host)) return tr('локальная модель');
  const known = { nvidia: 'NVIDIA', anthropic: 'Anthropic', openrouter: 'OpenRouter', deepseek: 'DeepSeek', openai: 'OpenAI' };
  const hit = Object.keys(known).find((k) => host.includes(k));
  return hit ? known[hit] : host;
}

// Фото профиля: квадрат 256×256 в папке настроек. В окно уходит data URL.
const AVATAR = path.join(HOME, 'avatar.png');
const AVATAR_SIDE = 256;

function avatarData() {
  try {
    return `data:image/png;base64,${fs.readFileSync(AVATAR).toString('base64')}`;
  } catch {
    return null; // фото не выбрано — в окне первая буква имени
  }
}

ipcMain.handle('avatar:pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: tr('Фото профиля'),
    properties: ['openFile'],
    filters: [{ name: tr('Картинки'), extensions: ['png', 'jpg', 'jpeg'] }],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false };
  const img = nativeImage.createFromPath(res.filePaths[0]);
  if (img.isEmpty()) return { ok: false, error: tr('Не удалось прочитать картинку. Подойдёт PNG или JPEG') };
  // Середина по короткой стороне: лицо обычно в центре.
  const { width, height } = img.getSize();
  const side = Math.min(width, height);
  const rect = { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side };
  try {
    fs.writeFileSync(AVATAR, img.crop(rect).resize({ width: AVATAR_SIDE, height: AVATAR_SIDE, quality: 'best' }).toPNG());
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: true };
});

ipcMain.handle('avatar:clear', () => {
  fs.rmSync(AVATAR, { force: true });
  return { ok: true };
});

// Профиль внизу слева: имя, фото, через кого подключена модель, есть ли ключ.
ipcMain.handle('app:info', () => ({
  name: (config.displayName || '').trim() || os.userInfo().username,
  avatar: avatarData(),
  provider: live().activeProfileName || providerLabel(live()),
  // Профиль без ключа (локальная модель) — нормально, предупреждение «нет ключа» не нужно.
  hasKey: !!live().apiKey || !!live().activeProfileName,
  version: VERSION,
  versionShort: VERSION_SHORT,
  electron: process.versions.electron,
  node: process.versions.node,
}));

// «Использование»: оценка текущей сессии (как её видит модель), без сетевых запросов.
ipcMain.handle('usage:get', () => ({
  sessionId: session.id,
  messages: agent ? agent.history.length : 0,
  contextTokens: agent ? agent.requestTokens() : 0,
  contextParts: agent ? agent.contextParts() : [],
  reserve: agent ? agent.requestLimits().reserve : 0, // место под ответ
  threshold: live().summarizeThreshold || 70,
  // Бюджет активного профиля (у локальной модели окно меньше), как в agent.js.
  budget: live().contextBudget || 120000,
  // Фоновые запросы (кот-суммаризатор) — отдельно, по маршруту free/paid.
  background: agent ? agent.memoryInfo().background : null,
  model: live().model,
  provider: live().activeProfileName || providerLabel(live()),
  cloud: cloudReceivers(live()).length > 0, // хоть что-то уходит в сеть: там есть и ключ, и его предел
}));

// Вложения: вставленный скриншот (байты) или перетащенный файл (путь) → в рабочую папку.
// Для картинок — маленькое превью (data URL) для «чипа» над полем ввода,
// и подсказка noteFor() — одна и та же, что в тексте сообщения для модели.
function withThumb(info) {
  const out = { ...info, note: attachments.noteFor(info.kind) };
  if (info.kind !== 'image') return out;
  try {
    const img = nativeImage.createFromPath(info.abs);
    if (!img.isEmpty()) return { ...out, thumb: img.resize({ height: 64, quality: 'good' }).toDataURL() };
  } catch {
    // без превью — не страшно
  }
  return out;
}

ipcMain.handle('attach:bytes', async (_e, { name, data }) => {
  try {
    return { ok: true, ...withThumb(await attachments.saveBytes({ workdir: live().workdir, name, data })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('attach:file', async (_e, src) => {
  try {
    if (typeof src !== 'string' || !path.isAbsolute(src)) throw new Error(tr('нет пути к файлу'));
    return { ok: true, ...withThumb(await attachments.attachFile({ workdir: live().workdir, src })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Картинка из сообщения: миниатюра (big: false) или крупно. Путь приходит из
// окна, поэтому только картинка и только внутри рабочей папки (findInside).
const VIEW_SIDE = { small: 360, big: 2400 };
const VIEW_RAW_MAX = 12 * 1048576; // gif и webp nativeImage не читает: отдаём как есть
async function viewImage(workdir, rel, big) {
  try {
    const file = await attachments.findInside(workdir, rel);
    if (attachments.kindOf(file) !== 'image') throw new Error(tr('Не картинка'));
    const { size } = await fs.promises.stat(file);
    const side = big ? VIEW_SIDE.big : VIEW_SIDE.small;
    const img = size <= 40 * 1048576 ? nativeImage.createFromPath(file) : nativeImage.createEmpty();
    if (!img.isEmpty()) {
      const { width, height } = img.getSize();
      const k = Math.min(1, side / Math.max(width, height));
      return { ok: true, data: (k < 1 ? img.resize({ width: Math.max(1, Math.round(width * k)), quality: 'good' }) : img).toDataURL() };
    }
    const type = { '.gif': 'image/gif', '.webp': 'image/webp' }[path.extname(file).toLowerCase()];
    if (!type || size > VIEW_RAW_MAX) throw new Error(tr('Не картинка'));
    return { ok: true, data: `data:${type};base64,${(await fs.promises.readFile(file)).toString('base64')}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Папка, где лежит вложение из сообщения: рабочая папка агента, а если режим
 * создателя с тех пор включили или выключили — другая из двух (чат, копия).
 */
async function attachmentDir(rel) {
  const dirs = [...new Set([live().workdir, config.workdir, config.creatorRepo].filter(Boolean))];
  for (const dir of dirs) if (await attachments.findInside(dir, rel).catch(() => null)) return dir;
  return dirs[0];
}
ipcMain.handle('attach:view', async (_e, { rel, big } = {}) => viewImage(await attachmentDir(rel), rel, big));

// Файл из сообщения — показать в проводнике. Не открываем: вложением может быть программа.
ipcMain.handle('attach:reveal', async (_e, rel) => {
  try {
    shell.showItemInFolder(await attachments.findInside(await attachmentDir(rel), rel));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/* -------------------------------- библиотека ------------------------------- */

// Окно получает пути только для показа, а просит файл по id: сам путь берётся
// отсюда, из последнего чтения журналов.
let library = new Map();
const homeShort = (file) => (isWithin(os.homedir(), file) ? `~${path.sep}${path.relative(os.homedir(), file)}` : file);

ipcMain.handle('library:list', async () => {
  const list = await collectLibrary(Session.list(), { creatorRepo: config.creatorRepo });
  library = new Map(list.map((x) => [x.id, x]));
  return list.map(({ abs, workdir, ...x }) => ({ ...x, path: abs ? homeShort(abs) : null, current: x.chat.id === session.id }));
});

const libraryFile = (id) => {
  const x = library.get(id);
  if (!x?.abs) throw new Error(tr('Файл не найден'));
  return x;
};

ipcMain.handle('library:view', async (_e, { id, big } = {}) => {
  try {
    const { abs, workdir } = libraryFile(id);
    return await viewImage(workdir || path.dirname(abs), abs, big);
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Как у вложений: показать в проводнике, а не открыть.
ipcMain.handle('library:reveal', (_e, id) => {
  try {
    const { abs } = libraryFile(id);
    if (!fs.existsSync(abs)) throw new Error(tr('Файл не найден'));
    shell.showItemInFolder(abs);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Открыть в проводнике только известные места: окно не передаёт сюда путь.
ipcMain.handle('shell:openPlace', async (_e, place) => {
  const places = {
    workdir: config.workdir,
    help: path.join(__dirname, '..', '..', 'docs', { ru: 'INSTALL.ru.md', fr: 'INSTALL.fr.md' }[I18N.getLang()] || 'INSTALL.md'),
    memory: memoryDir(),
    characters: characters.DIR,
    skills: skills.DIR,
  };
  const target = places[place];
  if (!target) return { ok: false };
  if (['memory', 'skills', 'characters'].includes(place)) fs.mkdirSync(target, { recursive: true });
  const err = await shell.openPath(target);
  return err ? { ok: false, error: err } : { ok: true };
});

// Ссылки из ответов модели открываются в браузере, а не в окне агента.
ipcMain.handle('shell:open', async (_e, url) => {
  if (typeof url !== 'string' || !/^(https?:|mailto:)/i.test(url)) return { ok: false };
  await shell.openExternal(url);
  return { ok: true };
});

/** Показать меню, вернуть выбранный пункт ('pin' | 'unpin' | 'delete') или null. */
function popupMenu(items) {
  return new Promise((resolve) => {
    let choice = null;
    const menu = Menu.buildFromTemplate(
      items.map(([label, value]) => (value ? { label, click: () => (choice = value) } : { type: 'separator' })),
    );
    menu.popup({ window: win, callback: () => resolve(choice) });
  });
}

// Правый клик по сессии в списке: закрепить / открепить / удалить.
// Ручное имя сессии: запись meta с source: 'manual' (Session.rename). Пустое — отказ.
ipcMain.handle('session:rename', (_e, { id, name }) => {
  try {
    const saved = Session.rename(id, name);
    // Открытая сессия: её объект тоже знает новое имя и авто-имя уже не пишет.
    if (id === session.id) {
      session.meta = { name: saved };
      session.named = true;
    }
    return { ok: true, name: saved };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('session:menu', async (_e, { id, pinned }) => {
  const choice = await popupMenu([
    [tr('Переименовать…'), 'rename'],
    [tr(pinned ? 'Открепить' : 'Закрепить'), pinned ? 'unpin' : 'pin'],
    ['-'],
    [tr('Удалить…'), 'delete'],
  ]);
  if (!choice) return { action: null };

  // Имя вводится прямо в списке (окно), сохраняет его session:rename.
  if (choice === 'rename') return { action: 'rename' };

  if (choice === 'pin' || choice === 'unpin') {
    Session.setPinned(id, choice === 'pin');
    return { action: choice };
  }

  const isCurrent = id === session.id;
  if (isCurrent && agent?.busy) {
    return { action: null, error: tr('Агент сейчас работает в этой сессии. Остановите его и повторите.') };
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [tr('Удалить'), tr('Отмена')],
    defaultId: 1,
    cancelId: 1,
    title: tr('Удалить сессию'),
    message: tr('Удалить эту сессию?'),
    detail: tr('Журнал сессии будет перемещён в Корзину Windows, оттуда его можно восстановить.'),
  });
  if (response !== 0) return { action: null };

  try {
    await Session.remove(id, { trash: (file) => shell.trashItem(file) });
  } catch (e) {
    return { action: null, error: tr('Не удалось удалить: {error}', { error: e.message || e }) };
  }
  if (isCurrent) {
    session = freshSession();
    await buildAgent({ history: [] });
  }
  return { action: 'delete', wasCurrent: isCurrent, newId: isCurrent ? session.id : null };
});

/**
 * Сделать папку рабочей и запомнить её в списке слева. Несуществующая папка
 * (удалили, отключили диск) — отказ: рабочая папка остаётся прежней.
 * @returns {boolean} папка сменилась
 */
function switchWorkdir(dir) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
  const changed = !folders.sameDir(dir, config.workdir);
  config = saveConfig({ workdir: changed ? path.resolve(dir) : config.workdir, folders: folders.addFolder(config.folders, dir) });
  return changed;
}

// { workdir } — новый чат в этой папке (кнопка «+» у папки слева).
ipcMain.handle('session:new', async (_e, opts) => {
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас работает. Остановите его и повторите.') };
  if (opts?.workdir && !switchWorkdir(opts.workdir) && !folders.sameDir(opts.workdir, config.workdir)) {
    return { ok: false, error: tr('Папка не найдена: {dir}', { dir: opts.workdir }) };
  }
  session = freshSession();
  await buildAgent({ history: [] });
  return { ok: true, id: session.id, workdir: config.workdir };
});

// Чат открывается в своей папке и у своего агента: они становятся текущими.
// Агента удалили — чат продолжает главный.
ipcMain.handle('session:load', async (_e, id) => {
  // Щелчок по открытому чату посреди ответа: загрузка прервала бы его, а показывать нечего нового.
  if (id === session.id && (agent?.busy || sending)) return { id, same: true };
  const loaded = Session.load(id);
  const dir = loaded.meta.workdir;
  const missing = dir && !switchWorkdir(dir) && !folders.sameDir(dir, config.workdir) ? dir : null;
  const own = agents.findAgent(config, loaded.meta.agent)?.id || agents.MAIN;
  if (own !== agents.activeId(config)) config = saveConfig(agents.useAgent(config, own));
  session = new Session(id, { workdir: dir || config.workdir, agent: live().agentId });
  await buildAgent({ history: loaded.messages, summary: loaded.summary, backgroundUsage: loaded.backgroundUsage });
  return { id, messages: loaded.messages, workdir: config.workdir, agent: own, missing };
});

// «Новая папка»: системный выбор папки, она становится рабочей, в ней — новый чат.
ipcMain.handle('folder:pick', async () => {
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас работает. Остановите его и повторите.') };
  const res = await dialog.showOpenDialog(win, {
    title: tr('Папка проекта'),
    defaultPath: config.workdir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false };
  switchWorkdir(res.filePaths[0]);
  session = freshSession();
  await buildAgent({ history: [] });
  return { ok: true, id: session.id, workdir: config.workdir };
});

// Правый клик по папке слева. empty — в папке нет чатов, её можно убрать из списка.
ipcMain.handle('folder:menu', async (_e, { dir, empty }) => {
  const items = [
    [tr('Новый чат в этой папке'), 'new'],
    [tr('Открыть в проводнике'), 'open'],
  ];
  if (empty) items.push(['-'], [tr('Убрать из списка'), 'forget']);
  const choice = await popupMenu(items);
  if (choice === 'open') {
    const err = await shell.openPath(dir);
    return { action: null, error: err || null };
  }
  if (choice === 'forget') config = saveConfig({ folders: folders.removeFolder(config.folders, dir) });
  return { action: choice };
});

// История текущей сессии — чтобы окно перерисовало чат на новом языке.
// В окно — все сообщения журнала: резюме кота заменяет начало только в том,
// что уходит модели, а чат показывает разговор целиком.
ipcMain.handle('agent:history', () => journalHistory().history);

// Страница началась заново (Ctrl+R, смена модели): чат, идёт ли ход и на что ждут ответа.
let pageNo = 0; // итог /compact, начатого прежней страницей, новая узнает из события
ipcMain.handle('agent:now', () => ({
  history: journalHistory().history,
  busy: !!(agent?.busy || sending),
  permissions: [...pendingPermissions.values()].map((p) => p.req),
}));

// Кот-суммаризатор: что агент помнит о сессии и правка резюме из панели.
ipcMain.handle('memory:get', () => (agent ? agent.memoryInfo() : null));
ipcMain.handle('memory:save', (_e, text) => {
  try {
    return { ok: true, info: agent.editSummary(String(text ?? '')) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/* ----------------------------- дела и напоминания ---------------------------- */

const tasksView = () => ({ ...tasks.listTasks(), note: tasks.brokenNote(), on: config.reminders === true });
const TASK_OPS = {
  add: (_id, input) => tasks.addTask(input),
  edit: (id, input) => tasks.editTask(id, input),
  done: (id, input) => tasks.doneTask(id, input !== false),
  snooze: (id, input) => tasks.snoozeTask(id, input),
  delete: (id) => tasks.deleteTasks([id])[0],
};
ipcMain.handle('tasks:get', tasksView);
ipcMain.handle('tasks:change', (_e, { op, id, input } = {}) => {
  try {
    if (!Object.hasOwn(TASK_OPS, op)) throw new Error(`tasks: ${op}`);
    const task = TASK_OPS[op](id, input ?? {});
    reminders.wake(); // срок мог стать ближайшим
    return { ok: true, task, view: tasksView() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Сводка дня: без модели и сети. Дела не читаются — чаты всё равно показываем.
ipcMain.handle('brief:get', async () => {
  const out = { overdue: [], today: [], note: null, on: config.reminders === true, chats: [] };
  try {
    Object.assign(out, tasks.tasksForToday(), { note: tasks.brokenNote() });
  } catch (e) {
    out.note = e.message;
  }
  // Чат удалённого агента откроется у главного — им и подписан.
  out.chats = (await unfinishedChats({ skip: session.id })).map((c) => ({ ...c, agent: agents.findAgent(config, c.agent)?.id || agents.MAIN }));
  return out;
});

/* ---------------------------------- агенты --------------------------------- */

/** Правка списка агентов. fresh — сменился текущий: ему новый чат, прежний остаётся в журнале. */
async function agentsChange(patchOf, { fresh = false } = {}) {
  if (fresh && agent?.busy) return { ok: false, error: tr('Агент сейчас работает. Остановите его и повторите.') };
  try {
    config = saveConfig(patchOf());
  } catch (e) {
    return { ok: false, error: e.message };
  }
  if (fresh) {
    session = freshSession();
    await buildAgent({ history: [] });
  }
  return { ok: true };
}

ipcMain.handle('agents:use', (_e, id) => agentsChange(() => agents.useAgent(config, id), { fresh: true }));
ipcMain.handle('agents:add', (_e, name, opts) => agentsChange(() => agents.addAgent(config, name, opts), { fresh: true }));
// Имя, характер и память: чат остаётся, текущий агент отвечает по-новому со следующего сообщения.
ipcMain.handle('agents:setup', async (_e, id, next) => {
  if (agent?.busy) return { ok: false, error: tr('Агент сейчас работает. Остановите его и повторите.') };
  const res = await agentsChange(() => agents.setupAgent(config, id, next));
  if (res.ok) agent?.updateConfig(live());
  return res;
});
ipcMain.handle('agents:rename', (_e, id, name) => agentsChange(() => agents.renameAgent(config, id, name)));
// Память удалённого агента — в Корзину, его чаты остаются и открываются у главного.
ipcMain.handle('agents:remove', async (_e, id) => {
  const known = agents.findAgent(config, id);
  const res = await agentsChange(() => agents.removeAgent(config, id), { fresh: id === agents.activeId(config) });
  if (!res.ok || !known || !fs.existsSync(agents.agentDir(id))) return res;
  try {
    await shell.trashItem(agents.agentDir(id));
    return res;
  } catch (e) {
    return { ...res, warning: tr('Агент удалён, но его память осталась на диске: {error}', { error: e.message }) };
  }
});

/* ----------------------------- память и скиллы ----------------------------- */

const memoryDir = () => live().memoryDir || memory.DIR; // у каждого агента своя, у shared — главного
const dirOfAgent = (id) => agents.agentConfig({ ...config, activeAgent: id === agents.MAIN ? null : id }).memoryDir || memory.DIR;
const learnView = () => ({ agent: agents.activeId(config), shared: !!agents.findAgent(config, config.activeAgent)?.shared, enabled: config.memory !== false, limits: memory.LIMITS, ...memory.readMemory(memoryDir()), skills: skills.listSkills() });

/** Правка памяти или скиллов из настроек. Текущий чат видит её сразу, если агент свободен. */
async function learnChange(fn) {
  try {
    await fn();
    if (agent && !agent.busy) agent.updateConfig(live());
    return { ok: true, ...learnView() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/* --------------------------------- характеры -------------------------------- */

const charactersView = () => ({
  items: characters.listCharacters().map((c) => ({ ...c, voice: typeof config.characterVoices?.[c.id] === 'string' ? config.characterVoices[c.id] : null })),
  current: live().characterId,
  max: characters.MAX,
});

/** Правка характеров. Текущий чат видит её сразу, если агент свободен. */
async function charactersChange(fn) {
  try {
    if (agent?.busy) throw new Error(tr('Агент сейчас отвечает — повторите после ответа'));
    await fn();
    agent?.updateConfig(live());
    return { ok: true, voice: voiceView(), ...charactersView() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Текстовый файл, который выбрал человек; отмена — null. Путь окно не передаёт. */
async function pickText(title) {
  const res = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name: tr('Текст'), extensions: ['md', 'txt'] }] });
  return res.canceled || !res.filePaths[0] ? null : characters.readCharacterFile(res.filePaths[0]);
}

ipcMain.handle('characters:get', charactersView);
ipcMain.handle('characters:save', (_e, id, input) => charactersChange(() => characters.saveCharacter(id, input)));
ipcMain.handle('characters:reset', (_e, id) => charactersChange(async () => {
  // Только встроенный: у своего характера исходного текста нет, файл — единственный.
  if (characters.getCharacter(id).changed) await shell.trashItem(characters.fileOf(id));
}));
// Файл только показывается в полях: сохраняет человек, прочитав текст.
ipcMain.handle('characters:load', async () => {
  try {
    const found = await pickText(tr('Файл характера'));
    return found ? { ok: true, ...found } : { ok: true, canceled: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('characters:voice', (_e, id, name) => charactersChange(() => {
  if (!characters.known(id)) throw new Error(tr('Характер не найден'));
  const voices = { ...config.characterVoices };
  if (typeof name === 'string') voices[id] = name.slice(0, 200);
  else delete voices[id];
  config = saveConfig({ characterVoices: voices });
}));
// Готовые фразы (src/core/phrases.js).
ipcMain.handle('phrases:get', () => phrases.listPhrases());
ipcMain.handle('phrases:change', (_e, { op, id, input } = {}) => {
  try {
    return { ok: true, view: phrases.changePhrase(op, id, input) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('learn:get', learnView);
ipcMain.handle('learn:save', (_e, next) => learnChange(() => memory.saveMemory({ user: String(next?.user ?? ''), notes: String(next?.notes ?? '') }, memoryDir())));
ipcMain.handle('learn:enable', (_e, on) => learnChange(() => {
  if (agent?.busy) throw new Error(tr('Агент сейчас отвечает — повторите после ответа'));
  config = saveConfig({ memory: !!on });
}));
ipcMain.handle('learn:hermes', () => learnChange(() => {
  const found = memory.hermesMemory();
  if (!found) throw new Error(tr('Память Hermes не найдена'));
  memory.mergeMemory(found, memoryDir());
}));
// Добавить к памяти этого агента копию чужой: from — 'file' (выбранный файл) или id агента.
ipcMain.handle('learn:import', async (_e, from) => {
  let canceled = false;
  const res = await learnChange(async () => {
    let extra;
    if (from === 'file') {
      const text = await pickText(tr('Файл с памятью'));
      if (!text) return void (canceled = true);
      extra = { user: text.text, notes: '' };
    } else {
      if (from !== agents.MAIN && !agents.findAgent(config, from)) throw new Error(tr('Агент не найден'));
      extra = memory.readMemory(dirOfAgent(from));
      if (!extra.user && !extra.notes) throw new Error(tr('Там пусто: добавлять нечего'));
    }
    memory.mergeMemory(extra, memoryDir());
  });
  return { ...res, canceled };
});
ipcMain.handle('learn:skill', (_e, name) => {
  try {
    return { ok: true, text: skills.readSkill(name) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('learn:deleteSkill', (_e, name) => learnChange(() => shell.trashItem(path.dirname(skills.skillFile(name, skills.DIR)))));

// Сообщение, которое ещё не дошло до агента: он пересобирается или проверяется сервер.
let sending = null;

/**
 * Дождаться готового агента. Во время пересборки прежний ещё на месте, но сообщение ему
 * терять нельзя: новый о нём не узнает. false — пока ждали, нажали «Стоп» или сменили чат.
 */
async function agentReady(what) {
  const own = (sending = { what, session });
  try {
    await followServer();
    while (building || !agent) await buildAgent();
    return sending === own && own.session === session;
  } finally {
    if (sending === own) sending = null;
  }
}

ipcMain.handle('agent:send', async (_e, text) => {
  const from = session;
  if (!(await agentReady('send'))) {
    if (from !== session) emit({ type: 'idle', outcome: 'stopped' });
    return { ok: false, moved: from !== session };
  }
  turn = agent.send(text).catch((e) => emit({ type: 'error', message: String(e.message || e) })).finally(dropPermissions);
  return { ok: true };
});

// Команда /compact. Итог показывает страница: { outcome, message }.
ipcMain.handle('agent:compact', async () => {
  const page = pageNo;
  if (!(await agentReady('compact'))) return { outcome: 'stopped', message: tr('Остановлено пользователем') };
  const result = agent.compact();
  turn = result.then((r) => page !== pageNo && emit({ type: 'idle', outcome: r.outcome }), () => {});
  return result;
});

/**
 * «Вернуть как было»: { turn } — все файлы ответа, { ids } — отдельные правки.
 * Файл с тех пор менялся — сначала вопрос: пропадут и более поздние изменения.
 */
ipcMain.handle('edits:undo', async (_e, raw) => {
  const selector = typeof raw?.turn === 'string' ? { turn: raw.turn } : { ids: Array.isArray(raw?.ids) ? raw.ids.map(String) : [] };
  const own = agent;
  const working = () => ({ ok: false, error: tr('Агент сейчас отвечает — попробуйте после ответа') });
  if (!own?.edits || own.busy || sending) return working();
  const changed = own.edits.plan(selector).filter((f) => f.changed).map((f) => f.file);
  if (changed.length) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      noLink: true,
      buttons: [tr('Вернуть'), tr('Отмена')],
      defaultId: 1,
      cancelId: 1,
      message: tr('После этой правки файлы менялись ещё. Всё равно вернуть?'),
      detail: `${changed.slice(0, 10).join('\n')}${changed.length > 10 ? `\n${tr('и ещё {n}', { n: changed.length - 10 })}` : ''}\n\n${tr('Более поздние изменения в них тоже уйдут. Возврат можно отменить той же кнопкой.')}`,
    });
    if (response !== 0) return { ok: false, cancelled: true };
  }
  if (own !== agent || own.busy || sending) return working();
  try {
    return { ok: true, ...own.undoEdits(selector) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Ход окончен и очередь пуста: уведомить, если на окно не смотрят.
ipcMain.handle('turn:done', (_e, outcome) => {
  if (config.notify === false) return false; // выключено в настройках
  return notifier.turnDone({ outcome, sessionId: session.id, chat: chatName() });
});

ipcMain.handle('agent:abort', () => {
  agent?.abort();
  // Ход ещё не начался — и не начнётся. Об остановке /compact скажет его собственный ответ.
  if (sending?.what === 'send') {
    emit({ type: 'info', message: tr('Остановлено пользователем') });
    emit({ type: 'idle', outcome: 'stopped' });
  }
  sending = null;
  // Агент больше не ждёт этих ответов (см. untilAborted в agent.js): закрываем их отказом.
  dropPermissions();
  return { ok: true };
});

ipcMain.handle('mcp:status', () => mcp.status);

// «Внешний вид» → тема Windows для рамки и меню; запоминается для следующего запуска.
ipcMain.handle('theme:set', (_e, theme) => {
  if (!THEMES.has(theme)) return { ok: false };
  nativeTheme.themeSource = theme;
  if (win && !win.isDestroyed() && !glassOn && !clearWindow) win.setBackgroundColor(windowBg());
  if (config.uiTheme !== theme) config = saveConfig({ uiTheme: theme });
  return { ok: true };
});

// «Внешний вид» → «Прозрачность окна»; значение хранит страница, как палитру.
// На Linux оно нужно ещё до страницы, при создании окна: uiGlass в config.json.
ipcMain.handle('glass:set', (_e, mode) => {
  if (!win || win.isDestroyed()) return { ok: false, on: false };
  if (process.platform === 'linux') {
    const res = clearWindowGlass(mode, clearWindow);
    const wanted = mode !== 'off';
    if (res.ok && (config.uiGlass === true) !== wanted) config = saveConfig({ uiGlass: wanted });
    return res;
  }
  const res = applyGlass(win, mode, windowBg());
  if (res.ok) glassOn = res.on;
  return res;
});

// Кнопки окна в шапке — в тон палитре; цвета присылает страница (look.js).
ipcMain.handle('titlebar:set', (_e, colors) => {
  if (!win || win.isDestroyed()) return { ok: false };
  return paintTitleBar(win, colors);
});

/* ---------------------------------- голос --------------------------------- */

const speaker = new tts.Speaker();
const installing = new Set(); // голоса, которые сейчас скачиваются
// Для окна: без ключей, со списком голосов.
// active — чем говорит этот агент: голос характера или общий из настроек.
const voiceView = () => {
  const shown = voice.publicVoice(config);
  const neural = tts.listVoices();
  const active = characters.voiceOf(config, live().characterId, { ...shown, installed: neural.filter((x) => x.installed).map((x) => x.id) });
  return { ...shown, active, neural, azure: azure.VOICES };
};

// Настройки голоса не касаются агента: сохраняются сразу, без его пересборки.
function saveVoice(patch) {
  config = saveConfig({ voice: voice.mergeVoice(config, patch) });
  return { ok: true, voice: voiceView() };
}

ipcMain.handle('voice:save', (_e, patch) => {
  try {
    return saveVoice(patch && typeof patch === 'object' ? patch : {});
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Ключ Groq из Hermes: только по кнопке, значение в окно не уходит.
ipcMain.handle('voice:hermesKey', () => {
  try {
    const apiKey = voice.hermesGroqKey();
    if (!apiKey) return { ok: false, error: tr('В настройках Hermes нет ключа Groq') };
    return saveVoice({ apiKey });
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('voice:transcribe', async (_e, { data, mime, speechOnly }) => {
  try {
    return { ok: true, text: await voice.transcribe({ config, data, mime, speechOnly, language: I18N.getLang() }) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Нейронный голос: скачать по кнопке, озвучить кусок ответа.
ipcMain.handle('voice:install', async (e, id) => {
  let shown = -1;
  let folder = null; // у голосов Vosk одна загрузка на всех
  try {
    ({ folder } = tts.packOf(id));
    if (installing.has(folder)) {
      folder = null;
      throw new Error(tr('Голос уже скачивается'));
    }
    installing.add(folder);
    await tts.installVoice(id, {
      onProgress: (part) => {
        const percent = Math.floor(part * 100);
        if (percent === shown || e.sender.isDestroyed()) return;
        shown = percent;
        e.sender.send('voice:progress', { id, percent });
      },
    });
    return { ok: true, voice: voiceView() };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (folder) installing.delete(folder);
  }
});

ipcMain.handle('voice:say', async (_e, { name, text }) => {
  try {
    const v = voice.voiceConfig(config);
    const [kind, id] = String(name).split(':');
    if (kind !== 'azure') return { ok: true, ...(await speaker.say(id, text, v.rate)) };
    // В сеть текст уходит, только пока онлайн-голос выбран в настройках.
    if (v.voiceName !== name && voiceView().active !== name) throw new Error(tr('Неизвестный голос'));
    return { ok: true, ...(await azure.say({ key: v.azureKey, region: v.azureRegion, id, text, rate: v.rate })) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('mcp:plugins', () => describePlugins(config.mcpServers, mcpReport));

ipcMain.on('permission:reply', (_e, { id, approved, always }) => {
  const asked = pendingPermissions.get(id);
  if (asked) {
    pendingPermissions.delete(id);
    asked.resolve(always ? 'always' : !!approved);
  }
});
