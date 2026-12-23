'use strict';

/**
 * Боковая панель окна, сторона главного процесса: что делает сервер модели,
 * терминал человека и страница монитора PolyStrata.
 *
 * Монитор — отдельная страница (WebContentsView) поверх пустого места панели, а не
 * фрейм внутри нашей: моста window.d3 у неё нет, сессия своя, уйти с адреса сервера
 * и открыть окно она не может.
 */

const fs = require('node:fs');
const os = require('node:os');
const { WebContentsView } = require('electron');
const { createShell, openWindow } = require('../core/shell');
const { pickServer, readStats } = require('../core/server-stats');

const LOG_BYTES = 6000;
const KEEP_CHARS = 200000; // столько вывода терминала помнит панель

/** Конец журнала сервера. Нет файла — пусто. */
function logTail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, LOG_BYTES));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    const text = buf.toString('utf8');
    return size > LOG_BYTES ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

/**
 * @param getWindow   () => BrowserWindow | null
 * @param getCurrent  () => действующие настройки (live)
 * @param getProfiles () => профили
 * @param isLoading   () => сервер запущен и ещё не отвечает
 * @param canStart    () => у активного профиля есть файл запуска
 * @param start, stop действия с сервером
 */
function createSidePanel({ ipcMain, getWindow, getCurrent, getProfiles, isLoading, canStart, start, stop, logFile, tr }) {
  const send = (channel, data) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  };

  /* ------------------------------ сервер ------------------------------ */

  let last = null; // последний полный ответ: занятый сервер может не успеть ответить
  let asking = null;

  async function serverState() {
    const profile = pickServer(getCurrent(), getProfiles());
    if (!profile) return { state: 'none' };
    let s = await readStats(profile).catch(() => ({ state: 'off' }));
    if (s.state === 'slow') s = last && last.url === profile.baseUrl && Date.now() - last.at < 20000 ? last.stats : { state: 'on' };
    else last = { url: profile.baseUrl, at: Date.now(), stats: s };
    if (s.state === 'off' && isLoading()) s = { state: 'loading' };
    monitorUrl = s.monitor || null;
    return { ...s, name: profile.activeProfileName || profile.name || '', model: s.model || profile.model, canStart: canStart() };
  }

  ipcMain.handle('panel:server', async (_e, withLog) => {
    asking ||= serverState().finally(() => (asking = null));
    const s = await asking;
    return withLog ? { ...s, log: logTail(logFile) } : s;
  });
  ipcMain.handle('panel:serverStart', () => start());
  ipcMain.handle('panel:serverStop', () => stop());

  /* ------------------------------ монитор ----------------------------- */

  let monitorUrl = null; // адрес только от самого сервера: страница прислать свой не может
  let view = null;

  function closeMonitor() {
    if (!view) return;
    const old = view;
    view = null;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(old);
    if (!old.webContents.isDestroyed()) old.webContents.close();
  }

  const noDownload = (e) => e.preventDefault();

  function openMonitor(win, url) {
    const origin = new URL(url).origin;
    const v = new WebContentsView({ webPreferences: { partition: 'server-monitor', sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const wc = v.webContents;
    wc.session.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const stay = (e) => {
      if (URL.parse(e.url)?.origin !== origin) e.preventDefault();
    };
    for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) wc.on(event, stay);
    // Сессия у монитора одна на все открытия вкладки: обработчик нужен тоже один.
    if (!wc.session.listeners('will-download').includes(noDownload)) wc.session.on('will-download', noDownload);
    v.origin = origin;
    win.contentView.addChildView(v);
    wc.loadURL(url).catch(() => {}); // сервер закрылся: панель сама уберёт страницу
    return v;
  }

  // rect — место в панели; null — вкладку закрыли; visible: false — на время диалога или растягивания.
  ipcMain.handle('panel:monitor', (_e, rect, visible = true) => {
    const win = getWindow();
    if (!rect || !monitorUrl || !win || win.isDestroyed()) {
      closeMonitor();
      return { ok: false };
    }
    if (view && view.origin !== new URL(monitorUrl).origin) closeMonitor();
    view ||= openMonitor(win, monitorUrl);
    const zoom = win.webContents.getZoomFactor();
    const px = (v) => Math.max(0, Math.round((Number(v) || 0) * zoom));
    view.setBounds({ x: px(rect.x), y: px(rect.y), width: px(rect.width), height: px(rect.height) });
    view.setVisible(visible === true);
    return { ok: true };
  });

  /* ------------------------------ терминал ---------------------------- */

  let screen = '';
  let fresh = '';
  let timer = null;

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (fresh) send('terminal:output', fresh);
    fresh = '';
  }
  const print = (text) => {
    screen = (screen + text).slice(-KEEP_CHARS);
    fresh = (fresh + text).slice(-KEEP_CHARS);
    timer ||= setTimeout(flush, 40); // быстрый вывод — пачками, а не тысячами сообщений
  };
  const shell = createShell({
    onOutput: print,
    onState: (s) => {
      if (s.stopped) print(`${tr('Остановлено. Папка прежняя, переменные сброшены.')}\n`);
      else if (s.closed) print(`${s.error || tr('Терминал закрыт. Следующая команда откроет новый.')}\n`);
      else if (s.code > 0) print(`${tr('Код выхода: {code}', { code: s.code })}\n`);
      flush();
      send('terminal:state', { busy: s.busy, cwd: s.cwd });
    },
  });
  const workdir = () => {
    const dir = getCurrent().workdir;
    return dir && fs.existsSync(dir) ? dir : os.homedir();
  };

  ipcMain.handle('terminal:get', () => {
    flush();
    return { text: screen, busy: shell.busy, cwd: shell.cwd || workdir(), windows: process.platform === 'win32' };
  });
  ipcMain.handle('terminal:run', (_e, text) => {
    if (typeof text !== 'string' || text.length > 100000) return { ok: false };
    print(shell.busy ? `${text}\n` : `${shell.cwd || workdir()}> ${text}\n`);
    shell.run(text, workdir());
    return { ok: true };
  });
  ipcMain.handle('terminal:stop', () => shell.interrupt());
  ipcMain.handle('terminal:clear', () => {
    flush();
    screen = '';
  });
  ipcMain.handle('terminal:window', () => {
    if (process.platform !== 'win32') return { ok: false };
    openWindow(shell.cwd && fs.existsSync(shell.cwd) ? shell.cwd : workdir());
    return { ok: true };
  });

  return {
    closeMonitor,
    /** Программа закрывается: терминал и всё, что в нём запущено, — тоже. */
    quit() {
      closeMonitor();
      clearTimeout(timer);
      shell.stop({ sync: true });
    },
  };
}

module.exports = { createSidePanel, logTail };
