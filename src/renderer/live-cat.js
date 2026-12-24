'use strict';

/**
 * Кот в окне: «Живой» или «Классический» (Look, data-cat-look). Рисунки — шаблоны cat-live и
 * cat-logo в index.html, движение — style.css. Что кот чувствует, решает cat-state.js:
 * состояние стоит в data-mood у <html>, стили живого кота смотрят на него.
 *
 * Отсюда живому коту нужен только взгляд: --gx и --gy, от -1 до 1. Кадр просится лишь
 * после движения мыши, поэтому в покое скрипт не работает.
 */
(function () {
  const root = document.documentElement;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const REACH = 260; // на таком расстоянии от кота взгляд отведён до упора, px

  /** Кот по выбору пользователя. place — класс места: 'start-cat', 'companion-cat'. */
  function create(place) {
    const live = root.dataset.catLook !== 'classic';
    const svg = window.StartScreen.catLogo(place, live ? 'cat-live' : 'cat-logo');
    svg.dataset.place = place;
    return svg;
  }

  // Выбор сменили: коты меняются на своих местах.
  new MutationObserver(() => {
    for (const old of document.querySelectorAll('svg.cat[data-place]')) old.replaceWith(create(old.dataset.place));
  }).observe(root, { attributes: true, attributeFilter: ['data-cat-look'] });

  let pointer = null; // { x, y } в окне; null — курсора в окне нет
  let raf = 0;

  function look() {
    raf = 0;
    for (const svg of document.querySelectorAll('svg.cat-live')) {
      const box = svg.getBoundingClientRect();
      let [x, y] = [0, 0];
      if (pointer && !still.matches) {
        x = pointer.x - (box.left + box.width / 2);
        y = pointer.y - (box.top + box.height * 0.28); // глаза, а не середина кота
        const k = 1 / Math.max(REACH, Math.hypot(x, y));
        x *= k;
        y *= k;
      }
      svg.style.setProperty('--gx', x.toFixed(2));
      svg.style.setProperty('--gy', y.toFixed(2));
    }
  }

  function lookSoon() {
    if (!raf && !document.hidden) raf = requestAnimationFrame(look);
  }

  /** Связать кота с состояниями: настроение — на <html>, мышь и клавиши — обратно в cat. */
  function watch(cat) {
    cat.on((state) => (root.dataset.mood = state));
    const quiet = { passive: true, capture: true };
    let last = '';
    window.addEventListener('pointermove', (e) => {
      const at = `${e.screenX},${e.screenY}`;
      if (at === last) return; // страница сдвинулась под мышью, а мышь стоит
      last = at;
      pointer = { x: e.clientX, y: e.clientY };
      cat.activity();
      lookSoon();
    }, quiet);
    for (const type of ['pointerdown', 'wheel', 'keydown', 'input']) window.addEventListener(type, () => cat.activity(), quiet);
    root.addEventListener('mouseleave', () => {
      pointer = null;
      lookSoon();
    });
  }

  const syncHidden = () => root.toggleAttribute('data-hidden', document.hidden);
  document.addEventListener('visibilitychange', syncHidden);
  syncHidden();
  still.addEventListener('change', lookSoon);

  window.LiveCat = { create, watch };
})();
