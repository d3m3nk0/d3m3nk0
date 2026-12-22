'use strict';

/**
 * Значок в трее: сервер локальной модели работает без окна, и видно его только здесь.
 *
 * Пока модель работает, закрытое окно d3m3nk0 прячется в трей: иначе остался бы
 * невидимый процесс на десятки гигабайт. Повторный запуск той же копии не открывает
 * вторую, а показывает спрятанное окно: копии находят друг друга по именованному
 * каналу. Замок Electron не подходит — у основной копии и песочницы он общий.
 */

const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

/** Короткое имя копии по её папке настроек: у песочницы — другое. */
const copyId = (home) => crypto.createHash('sha1').update(path.resolve(home).toLowerCase()).digest('hex').slice(0, 8);
const pipeOf = (id) => `\\\\.\\pipe\\d3m3nk0-${id}`;

/** Есть ли та же копия, спрятанная в трей. Да — она показала своё окно. */
function wakeHidden(id, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect(pipeOf(id));
    const done = (v) => {
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('data', (d) => done(String(d) === 'shown'));
    socket.on('error', () => done(false));
    socket.on('end', () => done(false));
  });
}

/** Отвечать новым запускам. onWake() → true, если окно было спрятано и теперь показано. */
function answerWakes(id, onWake) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.end(onWake() ? 'shown' : 'visible');
  });
  server.on('error', () => {}); // копию открыли второй раз: отвечает первая
  server.listen(pipeOf(id));
  server.unref();
}

/**
 * @param Tray, Menu классы Electron
 * @param tr        перевод
 * @param getState  () => { icon, model, running, busy, several }
 * @param actions   { open, pick, log, stop, quit }
 */
function createTray({ Tray, Menu, tr, getState, actions }) {
  let tray = null;

  function menu() {
    const s = getState();
    return Menu.buildFromTemplate([
      { label: s.running ? tr('Работает: {name}', { name: s.model }) : tr('Модель остановлена'), enabled: false },
      { type: 'separator' },
      { label: tr('Открыть d3m3nk0'), click: actions.open },
      { label: !s.running ? tr('Запустить модель…') : tr('Сменить модель…'), click: actions.pick, enabled: !s.busy, visible: !s.running || s.several },
      { label: tr('Журнал сервера'), click: actions.log },
      { label: tr('Остановить модель'), click: actions.stop, enabled: s.running && !s.busy },
      { type: 'separator' },
      { label: s.running ? tr('Выйти и остановить модель') : tr('Выйти'), click: actions.quit },
    ]);
  }

  return {
    /** Показать или обновить значок. */
    update() {
      const s = getState();
      if (!tray) {
        tray = new Tray(s.icon);
        tray.on('click', actions.open);
        tray.on('right-click', () => tray.popUpContextMenu(menu())); // меню строится заново: состояние меняется
      } else tray.setImage(s.icon);
      tray.setToolTip(`${s.running ? s.model : tr('Модель остановлена')} · d3m3nk0`);
    },
    remove() {
      tray?.destroy();
      tray = null;
    },
    get shown() {
      return !!tray;
    },
    menu,
  };
}

// Другие каналы той же копии: отдельный значок сервера (server-tray.js), его выход, показ окна.
const SERVER = '-server';
const SERVER_QUIT = '-server-quit';
const FOCUS = '-focus';

module.exports = { SERVER, SERVER_QUIT, FOCUS, createTray, copyId, wakeHidden, answerWakes };
