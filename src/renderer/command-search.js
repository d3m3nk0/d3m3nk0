'use strict';

/**
 * Поиск палитры команд: неполные слова, другая раскладка, недавнее и частое.
 * Только логика, без DOM: окно — commands.js.
 *
 *   CommandSearch.search(items, 'yfcnh')  → подходящие, лучшие сверху
 *   CommandSearch.touch(used, id)         → запомнить выбор
 *   CommandSearch.weight(used, id)        → насколько он недавний и частый
 *
 * Пункт: { id, label, hint, words } — label важнее, чем hint и words.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CommandSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Одни и те же клавиши в двух раскладках; Shift с ними — тоже.
  const EN = '`qwertyuiop[]asdfghjkl;\'zxcvbnm,.~{}:"<>';
  const RU = 'ёйцукенгшщзхъфывапролджэячсмитьбюёхъжэбю';
  const TO_RU = new Map([...EN].map((c, i) => [c, RU[i]]));
  const TO_EN = new Map([...RU].map((c, i) => [c, EN[i]]).reverse()); // «ё» — это ` , а не ~

  /** Без регистра, ё и надстрочных знаков: «parametres» находит «Paramètres». */
  const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('’', "'");

  const swap = (s) => {
    const low = s.toLowerCase();
    const map = /[а-яё]/.test(low) ? TO_EN : TO_RU;
    return [...low].map((c) => map.get(c) ?? c).join('');
  };

  const inWord = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

  /** 4 — начало строки, 3 — начало слова, 1 — внутри слова, 0 — нет. */
  function rate(text, word) {
    let best = 0;
    for (let at = text.indexOf(word); at >= 0 && best < 3; at = text.indexOf(word, at + 1)) {
      best = Math.max(best, at === 0 ? 4 : !inWord(text[at - 1]) ? 3 : word.length > 2 ? 1 : 0);
    }
    return best;
  }

  /** Насколько пункт подходит; 0 — нет. Найтись должно каждое слово запроса. */
  function score(item, query) {
    const label = fold(item.label);
    const rest = fold([item.hint, item.words].filter(Boolean).join('\n'));
    let sum = 0;
    for (const word of query.trim().split(/\s+/)) {
      const typed = fold(word);
      const other = fold(swap(word));
      const of = (w) => (w ? Math.max(rate(label, w), Math.min(1, rate(rest, w)) * 0.6) : 0);
      // Набранное как есть важнее: в другой раскладке совпадение бывает случайным.
      const got = Math.max(of(typed), of(other) * 0.8);
      if (!got) return 0;
      sum += got;
    }
    if ([fold(query.trim()), fold(swap(query.trim()))].includes(label)) sum += 4; // название целиком
    return sum;
  }

  function search(items, query, used = {}, now = Date.now()) {
    return items
      .map((item, i) => ({ item, i, s: score(item, query) }))
      .filter((x) => x.s > 0)
      .map((x) => ({ ...x, s: x.s + Math.min(0.9, weight(used, x.item.id, now) * 0.3) }))
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((x) => x.item);
  }

  /* Недавнее и частое: каждый выбор — единица, за неделю она тает вдвое. */
  const HALF_MS = 7 * 24 * 3600 * 1000;
  const KEEP = 80;
  const own = (used, id) => (Object.hasOwn(used, id) ? used[id] : null);

  function weight(used, id, now = Date.now()) {
    const u = own(used, id);
    return u && Number.isFinite(u.v) && Number.isFinite(u.at) ? u.v * 0.5 ** (Math.max(0, now - u.at) / HALF_MS) : 0;
  }

  function touch(used, id, now = Date.now()) {
    const next = { ...used, [id]: { v: weight(used, id, now) + 1, at: now } };
    const keep = Object.keys(next).sort((a, b) => weight(next, b, now) - weight(next, a, now)).slice(0, KEEP);
    if (!keep.includes(id)) keep.push(id);
    return Object.fromEntries(keep.map((k) => [k, next[k]]));
  }

  return { search, score, swap, fold, weight, touch };
});
