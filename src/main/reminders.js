'use strict';

/**
 * Напоминания в срок: следит за tasks.json, пока открыта программа (и в трее тоже).
 *
 * Таймер спит до ближайшего срока, но не дольше POLL_MS, и каждый раз сверяется с
 * часами: так замечаются сон компьютера, перевод часов и дела, добавленные из CLI
 * или другой копии. Всё, что пришлось на одну проверку, — одно общее уведомление:
 * после запуска или сна пачки не будет. Что уже показано, помнит файл (tasks.js, claimDue).
 */

const fs = require('node:fs');
const tasks = require('../core/tasks');

const POLL_MS = 15000;
const LATE_MS = 2 * 60000; // позже срока на столько — «пропущено»

/**
 * @param canShow  () => есть ли кому показать: иначе дела не забираются и подождут
 * @param show     ({ items, late }) => показать уведомление
 * @param onChange () => дела изменились, наступил срок или новый день: окну пора перечитать
 */
function createReminders({ canShow, show, onChange = () => {}, now = Date.now, file = tasks.FILE }) {
  let timer = null;
  let seen = '';
  let stopped = true;

  /** Отпечаток: файл и день («завтра» в полночь становится «сегодня»). */
  function state() {
    let stamp = '';
    try {
      const s = fs.statSync(file);
      stamp = `${s.mtimeMs}:${s.size}`;
    } catch {
      // файла ещё нет
    }
    return `${stamp}|${new Date(now()).toDateString()}`;
  }

  function check() {
    const at = now();
    const items = canShow() ? tasks.claimDue({ now: at, file }) : [];
    if (items.length) show({ items, late: items.some((x) => at - Date.parse(x.due) > LATE_MS) });
    const fresh = state();
    if (items.length || (seen && fresh !== seen)) onChange();
    seen = fresh;
  }

  function tick() {
    clearTimeout(timer);
    let wait = POLL_MS;
    try {
      check();
      const next = tasks.nextDue({ now: now(), file });
      if (next != null) wait = Math.min(POLL_MS, Math.max(50, next - now()));
    } catch (e) {
      console.error(`Напоминания: ${e.message}`); // файл занят или не читается: повторим
    }
    if (!stopped) timer = setTimeout(tick, wait);
  }

  return {
    start() {
      stopped = false;
      tick();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    /** Проверить сейчас: дело добавили в окне, компьютер проснулся. */
    wake: () => !stopped && tick(),
    check,
  };
}

module.exports = { createReminders };
