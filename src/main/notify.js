'use strict';

/**
 * Уведомления системы. «Ответ готов» и «агент ждёт решения» — когда окно свёрнуто
 * или не в фокусе; «вышла новая версия» — всегда. Когда ход окончен совсем
 * (очередь сообщений пуста), решает страница.
 *
 * Живёт не больше одного уведомления: новое заменяет старое, а когда человек
 * вернулся в окно, оно убирается и из центра уведомлений.
 *
 * Звук — свой (src/renderer/sounds.js), поэтому системный выключен.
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
 * @param onOpen       (sessionId) => void: по уведомлению о чате кликнули, окно уже показано
 * @param onUpdate     () => void: кликнули по уведомлению о новой версии
 * @param onSound      ('ready' | 'ask' | 'update') => void: уведомление показано, нужен звук
 */
function createNotifier({ Notification, getWindow, tr, onOpen, onUpdate = () => {}, onSound = () => {} }) {
  let current = null; // ссылка нужна и для того, чтобы сборщик мусора не унёс обработчик клика

  function clear() {
    const n = current;
    current = null;
    n?.close();
  }

  function show({ title, body, sound, onClick, always = false }) {
    const win = getWindow();
    if (!win || win.isDestroyed() || (!always && isWatched(win)) || !Notification.isSupported()) return false;
    clear();
    const n = new Notification({ title, body, silent: true });
    current = n;
    n.on('click', () => {
      if (current === n) current = null;
      const w = getWindow();
      if (!w || w.isDestroyed()) return;
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      onClick();
    });
    n.show();
    if (sound) onSound(sound);
    return true;
  }

  /** Ход окончен. true — уведомление показано. «Стоп» нажал сам человек — молчим. */
  function turnDone({ outcome, sessionId, chat }) {
    if (!Object.hasOwn(TITLES, outcome)) return false;
    return show({ title: tr(TITLES[outcome]), body: chat || '', sound: outcome === 'done' ? 'ready' : 'ask', onClick: () => onOpen(sessionId) });
  }

  /** Агент спрашивает разрешение и дальше без ответа не пойдёт. */
  const question = ({ sessionId, chat }) =>
    show({ title: tr('d3m3nk0: нужно ваше решение'), body: chat || '', sound: 'ask', onClick: () => onOpen(sessionId) });

  /** На GitHub новая версия. */
  const updateFound = (version) =>
    show({ title: tr('d3m3nk0: вышла версия {version}', { version }), body: tr('Нажмите, чтобы посмотреть, что нового, и обновить'), sound: 'update', onClick: onUpdate, always: true });

  /** Окно закрыли, а модель работает: где теперь искать программу. */
  const inTray = () =>
    show({ title: tr('d3m3nk0 остался в трее'), body: tr('Модель работает. Выйти совсем и остановить её — правый щелчок по значку модели возле часов.'), onClick: () => {}, always: true });

  return { turnDone, question, updateFound, inTray, clear };
}

module.exports = { createNotifier, TITLES };
