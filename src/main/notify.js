'use strict';

/**
 * Уведомление системы «ответ готов»: когда ход окончен, а окно свёрнуто или не
 * в фокусе. Когда ход окончен совсем (очередь сообщений пуста), решает страница.
 *
 * Живёт не больше одного уведомления: новое заменяет старое, а когда человек
 * вернулся в окно, оно убирается и из центра уведомлений.
 */

const TITLES = {
  done: 'd3m3nk0: ответ готов',
  error: 'd3m3nk0: ответ прерван ошибкой',
  guard: 'd3m3nk0: агент остановился и ждёт вас',
};

/** Окно перед глазами: видно, не свёрнуто и в фокусе. */
const isWatched = (win) => win.isVisible() && !win.isMinimized() && win.isFocused();

/**
 * @param Notification класс Electron (в тестах — подмена)
 * @param getWindow    () => BrowserWindow | null
 * @param tr           перевод
 * @param onOpen       (sessionId) => void: по уведомлению кликнули, окно уже показано
 */
function createNotifier({ Notification, getWindow, tr, onOpen }) {
  let current = null; // ссылка нужна и для того, чтобы сборщик мусора не унёс обработчик клика

  function clear() {
    const n = current;
    current = null;
    n?.close();
  }

  /** Ход окончен. true — уведомление показано. «Стоп» нажал сам человек — молчим. */
  function turnDone({ outcome, sessionId, chat }) {
    const win = getWindow();
    if (!Object.hasOwn(TITLES, outcome) || !win || win.isDestroyed() || isWatched(win) || !Notification.isSupported()) return false;
    clear();
    const n = new Notification({ title: tr(TITLES[outcome]), body: chat || '' });
    current = n;
    n.on('click', () => {
      if (current === n) current = null;
      const w = getWindow();
      if (!w || w.isDestroyed()) return;
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      onOpen(sessionId);
    });
    n.show();
    return true;
  }

  return { turnDone, clear };
}

module.exports = { createNotifier, TITLES };
