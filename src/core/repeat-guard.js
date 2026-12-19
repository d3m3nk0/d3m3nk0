'use strict';
const { tr } = require('../i18n/i18n');

/**
 * Защита от зацикливания в рассуждении.
 *
 * Локальная модель иногда повторяет в рассуждении одно и то же. Каждый новый
 * кусок сбрасывает тайм-аут тишины, поэтому сам такой запрос кончался только
 * на пределе длины ответа. ReasoningGuard читает поток рассуждения и узнаёт
 * повтор двумя способами:
 *   - хвост целиком состоит из одного куска, повторённого не меньше PERIOD_REPEATS раз;
 *   - почти всё в последних словах — фразы, которые уже звучали PHRASE_REPEATS раз
 *     (длинный абзац по кругу, две чередующиеся мысли).
 * Сравнение дословное и вместе с числами: строки таблицы или INSERT с разными
 * данными — не повтор. Порог намеренно высокий: лучше остановить позже, чем
 * оборвать обычное долгое рассуждение. Текст ответа не проверяется: повтор в
 * нём может быть тем, о чём просили.
 */

const TAIL_CHARS = 2400; // по более короткому куску не судим
const PERIOD_REPEATS = 5;
const HISTORY_WORDS = 4000;
const WINDOW_WORDS = 600;
const PHRASE_WORDS = 8;
const PHRASE_REPEATS = 4;
const COVERAGE = 0.9;
const CHECK_EVERY = 400; // символов между проверками
const KEEP_CHARS = 40000;

/** Наименьший период строки (префикс-функция): abcabcab → 3; без повтора — её длина. */
function smallestPeriod(s) {
  const pi = new Int32Array(s.length);
  for (let i = 1, k = 0; i < s.length; i++) {
    while (k && s[i] !== s[k]) k = pi[k - 1];
    if (s[i] === s[k]) k++;
    pi[i] = k;
  }
  return s.length - (pi[s.length - 1] || 0);
}

/** Доля последних слов, которые входят во фразы, звучавшие не меньше PHRASE_REPEATS раз. */
function phraseCoverage(text) {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).slice(-HISTORY_WORDS);
  const start = words.length - WINDOW_WORDS;
  if (start < 0 || words.slice(start).join(' ').length < TAIL_CHARS) return 0;
  const phrases = [];
  const counts = new Map();
  for (let i = 0; i + PHRASE_WORDS <= words.length; i++) {
    const p = words.slice(i, i + PHRASE_WORDS).join(' ');
    phrases.push(p);
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  let covered = 0;
  let next = start; // первое ещё не учтённое слово
  for (let i = start; i < phrases.length; i++) {
    if (counts.get(phrases[i]) < PHRASE_REPEATS) continue;
    covered += i + PHRASE_WORDS - Math.max(i, next);
    next = i + PHRASE_WORDS;
  }
  return covered / WINDOW_WORDS;
}

/** Ходит ли конец текста по кругу. */
function isLooping(text) {
  const tail = text.slice(-TAIL_CHARS);
  if (tail.length < TAIL_CHARS) return false;
  return smallestPeriod(tail) * PERIOD_REPEATS <= TAIL_CHARS || phraseCoverage(text) >= COVERAGE;
}

class ReasoningGuard {
  constructor() {
    this.text = '';
    this.unchecked = 0;
  }

  /** Добавить кусок рассуждения; true — модель зациклилась. */
  feed(delta) {
    this.text += delta;
    this.unchecked += delta.length;
    if (this.unchecked < CHECK_EVERY) return false;
    this.unchecked = 0;
    if (this.text.length > KEEP_CHARS) this.text = this.text.slice(-KEEP_CHARS);
    return isLooping(this.text);
  }
}

/**
 * Обернуть onReasoning одного потокового запроса: при повторе — ошибка
 * D3_REASONING_LOOP. Она выходит из чтения потока и закрывает соединение,
 * поэтому сервер перестаёт генерировать.
 */
function watchReasoning(onReasoning) {
  const guard = new ReasoningGuard();
  return (delta) => {
    onReasoning?.(delta);
    if (guard.feed(delta)) throw Object.assign(new Error(tr('модель зациклилась: повторяет в рассуждении одно и то же')), { code: 'D3_REASONING_LOOP' });
  };
}

module.exports = { ReasoningGuard, watchReasoning, isLooping, phraseCoverage, smallestPeriod };
