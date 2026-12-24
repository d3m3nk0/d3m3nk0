'use strict';

/**
 * Состояния кота — одно место для всех, кто его рисует: живой кот в окне (live-cat.js),
 * питомцы. Здесь только логика, без рисунка и DOM.
 *
 *   idle  — покой;            work  — агент работает;
 *   wait  — нужен человек: карточка с вопросом или агент остановился и ждёт подсказки;
 *   happy — ответ готов;      error — ход кончился ошибкой;
 *   sleep — долго ничего не происходит.
 *
 * Что главнее: вопрос → работа → настроение после хода (само проходит) → сон → покой.
 *
 *   const cat = CatState.create();
 *   const off = cat.on((state, before) => …); // сразу зовёт с текущим; off() — отписаться
 *   cat.update({ busy, waiting });            // что делает агент
 *   cat.finish('done');                       // чем кончился ход: done | error | guard | stopped;
 *                                             // звать до update({ busy: false }) — без мига покоя
 *   cat.activity();                           // мышь, клавиши: будит и отодвигает сон
 *   cat.state;                                // одно из CatState.STATES
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CatState = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const STATES = ['idle', 'work', 'wait', 'happy', 'error', 'sleep'];
  const SLEEP_AFTER_MS = 4 * 60 * 1000;
  // Настроение после хода и сколько оно держится. «Стоп» (stopped) — не радость и не ошибка.
  const MOODS = {
    done: { state: 'happy', ms: 2600 },
    error: { state: 'error', ms: 7000 },
    guard: { state: 'wait', ms: 7000 },
  };

  function create({ sleepAfterMs = SLEEP_AFTER_MS, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    const listeners = new Set();
    let busy = false;
    let waiting = false;
    let mood = null;
    let moodTimer = null;
    let asleep = false;
    let sleepTimer = null;
    let lastActive = now();
    let state = 'idle';

    function sync() {
      const next = waiting ? 'wait' : busy ? 'work' : mood || (asleep ? 'sleep' : 'idle');
      if (next === state) return;
      const before = state;
      state = next;
      for (const fn of [...listeners]) fn(state, before);
    }

    function setMood(next) {
      clearTimer(moodTimer);
      moodTimer = null;
      mood = next?.state || null;
      if (next) moodTimer = setTimer(() => {
        setMood(null);
        sync();
      }, next.ms);
    }

    // Мышь двигается сотни раз в секунду, поэтому таймер не перезаводится на каждое движение:
    // он срабатывает, смотрит, сколько ещё осталось, и ждёт остаток.
    function planSleep() {
      clearTimer(sleepTimer);
      sleepTimer = null;
      if (busy || waiting || asleep) return;
      const left = lastActive + sleepAfterMs - now();
      if (left > 0) sleepTimer = setTimer(planSleep, left);
      else {
        asleep = true;
        sync();
      }
    }

    function activity() {
      lastActive = now();
      if (!asleep) return;
      asleep = false;
      planSleep();
      sync();
    }

    planSleep();

    return {
      get state() {
        return state;
      },
      on(fn) {
        listeners.add(fn);
        fn(state, state);
        return () => listeners.delete(fn);
      },
      update(next) {
        const was = busy || waiting;
        busy = !!(next.busy ?? busy);
        waiting = !!(next.waiting ?? waiting);
        const active = busy || waiting;
        if (active) setMood(null); // начался новый ход: прошлый уже не важен
        if (active !== was) {
          asleep = false;
          lastActive = now(); // время до сна считается с конца работы
          planSleep();
        }
        sync();
      },
      finish(outcome) {
        setMood(Object.hasOwn(MOODS, outcome) ? MOODS[outcome] : null);
        activity();
        sync();
      },
      activity,
      /** Через сколько мс без действий засыпать. */
      sleepAfter(ms) {
        sleepAfterMs = ms;
        planSleep();
      },
    };
  }

  return { STATES, SLEEP_AFTER_MS, MOODS, create };
});
