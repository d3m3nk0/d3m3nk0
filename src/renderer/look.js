'use strict';

/**
 * Внешний вид d3m3nk0: тема, акцент, шрифты, схема кода, размер текста,
 * ширина чата. Хранится в localStorage этого компьютера.
 *
 * Файл подключается в <head> ДО style.css-зависимой отрисовки: тема
 * применяется сразу, и светлая тема не мигает тёмным при запуске.
 */

(function () {
  const KEY = 'd3m3nk0.look';
  const LINUX = window.d3?.platform === 'linux';
  if (LINUX) document.documentElement.dataset.os = 'linux';

  // Варианты для меню. value — то, что хранится; css — что попадает в стиль.
  const OPTIONS = {
    theme: [
      { value: 'system', label: 'Как в Windows' },
      { value: 'light', label: 'Светлая' },
      { value: 'dark', label: 'Тёмная' },
    ],
    // Палитры: фон, панели, рамки, текст и свой акцент — отдельно для тёмной и
    // светлой темы. colors: [bg, panel, panel-2, line, text, muted, accent, on-accent].
    // У «Классики» цветов нет: действуют исходные из style.css. Настроения
    // подсказаны скинами открытого Hermes Agent (MIT), цвета подобраны свои.
    palette: [
      { value: 'classic', label: 'Классика' },
      {
        value: 'gold',
        label: 'Золото',
        dark: ['#15120b', '#1c1810', '#262015', '#3a3120', '#f6eeda', '#ab9d7c', '#e8b53a', '#1d1503'],
        light: ['#fbf7ec', '#f3ecd9', '#e9dfc5', '#d8caa6', '#2c2412', '#6f6140', '#8f6408', '#ffffff'],
      },
      {
        value: 'crimson',
        label: 'Багрянец',
        dark: ['#170f10', '#1f1516', '#2a1c1d', '#402a2b', '#f4e8e1', '#b39690', '#ee7565', '#240705'],
        light: ['#fcf5f3', '#f5e9e6', '#ecdbd7', '#dcc2bd', '#2d1715', '#775650', '#b0362a', '#ffffff'],
      },
      {
        value: 'ocean',
        label: 'Океан',
        dark: ['#0b141d', '#101c28', '#162636', '#223a50', '#e6f3fb', '#86a3b8', '#58c1ea', '#03202e'],
        light: ['#f2f9fc', '#e4f0f6', '#d3e5ee', '#b4cfdd', '#0f2430', '#4b6979', '#0b6f9c', '#ffffff'],
      },
      {
        value: 'midnight',
        label: 'Полночь',
        dark: ['#0b0f24', '#11162f', '#1a2040', '#2a3260', '#e8ebfb', '#949dc8', '#7d93ff', '#060b24'],
        light: ['#f5f6fd', '#e9ebf8', '#dadef1', '#bfc6e4', '#141a38', '#545c85', '#3346c4', '#ffffff'],
      },
      {
        value: 'ember',
        label: 'Вулкан',
        dark: ['#16100c', '#1f1712', '#2b1f17', '#443024', '#fbeee0', '#b59b87', '#f5954a', '#2a1002'],
        light: ['#fdf7f1', '#f7ebdf', '#efdccb', '#dfc3aa', '#301c0e', '#78593f', '#ad4c0a', '#ffffff'],
      },
      {
        value: 'forest',
        label: 'Лес',
        dark: ['#0d1511', '#131d18', '#1a2821', '#283d32', '#e6f2ea', '#8ba898', '#6fcf97', '#04200f'],
        light: ['#f4f9f5', '#e7f1ea', '#d6e6db', '#b9d1c1', '#14261b', '#506b5a', '#1a7a45', '#ffffff'],
      },
      {
        value: 'graphite',
        label: 'Графит',
        dark: ['#111111', '#181818', '#212121', '#333333', '#ececec', '#9a9a9a', '#d0d0d0', '#111111'],
        light: ['#fafafa', '#f0f0f0', '#e3e3e3', '#cccccc', '#1a1a1a', '#5f5f5f', '#444444', '#ffffff'],
      },
    ],
    accent: [
      { value: 'auto', label: 'Как в теме' },
      { value: 'blue', label: 'Синий', dark: '#7aa2f7', light: '#3a6fd8' },
      { value: 'violet', label: 'Фиолетовый', dark: '#b392f0', light: '#7c4dcc' },
      { value: 'green', label: 'Зелёный', dark: '#6fcf97', light: '#1e8a4f' },
      { value: 'orange', label: 'Оранжевый', dark: '#f0a35e', light: '#c2620f' },
      { value: 'pink', label: 'Розовый', dark: '#f28fb5', light: '#c43c78' },
    ],
    fontUi: [
      { value: 'segoe', label: 'Segoe UI (как Windows)', css: '"Segoe UI", system-ui, sans-serif' },
      { value: 'calibri', label: 'Calibri', css: 'Calibri, "Segoe UI", sans-serif' },
      { value: 'verdana', label: 'Verdana — крупный и разборчивый', css: 'Verdana, "Segoe UI", sans-serif' },
      { value: 'georgia', label: 'Georgia — с засечками', css: 'Georgia, "Times New Roman", serif' },
    ],
    fontAnswer: [
      { value: 'ui', label: 'Как интерфейс', css: 'var(--font-ui)' },
      { value: 'georgia', label: 'Georgia — с засечками', css: 'Georgia, "Times New Roman", serif' },
      { value: 'cambria', label: 'Cambria — книжный', css: 'Cambria, Georgia, serif' },
      { value: 'verdana', label: 'Verdana — разборчивый', css: 'Verdana, "Segoe UI", sans-serif' },
    ],
    fontCode: [
      { value: 'cascadia', label: 'Cascadia Mono', css: '"Cascadia Mono", Consolas, monospace' },
      { value: 'consolas', label: 'Consolas', css: 'Consolas, "Cascadia Mono", monospace' },
      { value: 'courier', label: 'Courier New', css: '"Courier New", Courier, monospace' },
      { value: 'lucida', label: 'Lucida Console', css: '"Lucida Console", Consolas, monospace' },
    ],
    code: [
      { value: 'auto', label: 'Под тему окна' },
      { value: 'night', label: 'Ночная' },
      { value: 'paper', label: 'Бумага (светлая)' },
      { value: 'solar', label: 'Солнечная' },
      { value: 'forest', label: 'Лес' },
      { value: 'contrast', label: 'Высокий контраст' },
    ],
    fontSize: [
      { value: '13', label: 'Мелкий' },
      { value: '14', label: 'Обычный' },
      { value: '15.5', label: 'Крупный' },
      { value: '17', label: 'Очень крупный' },
    ],
    col: [
      { value: '720', label: 'Узкая' },
      { value: '820', label: 'Обычная' },
      { value: '1000', label: 'Широкая' },
      { value: '100%', label: 'Во всю ширину' },
    ],
    // Прозрачность окна (src/main/glass.js), доли фона — style.css. «Почти стекло» — не для
    // Linux: там фон за окном не размыт, и текст было бы не прочитать.
    glass: [
      { value: 'off', label: 'Выключена' },
      { value: 'light', label: 'Лёгкая' },
      { value: 'strong', label: 'Сильная' },
      { value: 'max', label: 'Почти стекло' },
    ].filter((o) => !LINUX || o.value !== 'max'),
    // Заставка при запуске (splash.js): всегда, только пока поднимается сервер модели или никогда.
    splash: [
      { value: 'always', label: 'Всегда' },
      { value: 'server', label: 'Пока запускается модель' },
      { value: 'off', label: 'Выключена' },
    ],
    // Звёздный фон (start.js): во всех чатах, только на стартовом экране или выключен.
    bg: [
      { value: 'chats', label: 'Во всех чатах' },
      { value: 'start', label: 'Только на стартовом экране' },
      { value: 'off', label: 'Выключен' },
    ],
    // Кот на стартовом экране и у поля ввода (live-cat.js).
    cat: [
      { value: 'live', label: 'Живой' },
      { value: 'classic', label: 'Классический' },
    ],
    // Зимняя тема: снег вместо звёзд (snow.js) и шапка у кота. Когда праздники — isHolidays.
    winter: [
      { value: 'auto', label: 'Сама в праздники' },
      { value: 'always', label: 'Всегда' },
      { value: 'off', label: 'Выключена' },
    ],
  };

  const DEFAULTS = {
    theme: 'system',
    palette: 'classic',
    accent: 'blue',
    fontUi: 'segoe',
    fontAnswer: 'ui',
    fontCode: 'cascadia',
    code: 'auto',
    fontSize: '14',
    col: '820',
    bg: 'chats',
    cat: 'live',
    winter: 'auto',
    splash: 'always',
    glass: 'off',
  };

  function load() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
    } catch {
      saved = {};
    }
    // Старые ключи прошлой версии (размер текста и ширина колонки).
    const oldFont = localStorage.getItem('d3m3nk0.fontSize');
    const oldCol = localStorage.getItem('d3m3nk0.chatColumn');
    if (oldFont && !saved.fontSize) saved.fontSize = oldFont;
    if (oldCol && !saved.col) saved.col = oldCol;
    const look = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) {
      if (OPTIONS[k].some((o) => o.value === saved[k])) look[k] = saved[k];
    }
    return look;
  }

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const pick = (k, v) => OPTIONS[k].find((o) => o.value === v) || OPTIONS[k][0];

  /** Какая тема на самом деле: system → по Windows. */
  function effectiveTheme(look) {
    if (look.theme === 'system') return media.matches ? 'dark' : 'light';
    return look.theme;
  }

  const PALETTE_VARS = ['--bg', '--panel', '--panel-2', '--line', '--text', '--muted'];

  // «Классика» живёт в style.css; эти два цвета нужны и кнопкам окна.
  const CLASSIC = { dark: { bg: '#12141a', text: '#e6e9ef' }, light: { bg: '#f7f7f5', text: '#1d1f24' } };

  /** Цвета палитры для темы 'dark' | 'light'; null — исходные из style.css. */
  function paletteColors(value, theme) {
    return pick('palette', value)[theme] || null;
  }

  /** Цвет акцента; 'auto' — свой у палитры, у «Классики» — синий. */
  function accentColor(look, value) {
    const theme = effectiveTheme(look);
    if (value === 'auto') {
      const colors = paletteColors(look.palette, theme);
      if (colors) return colors[6];
      value = 'blue';
    }
    return pick('accent', value)[theme];
  }

  /** Праздники: с 15 декабря по 14 января включительно (названы и в пояснении к настройке). */
  function isHolidays(date) {
    const month = date.getMonth();
    return (month === 11 && date.getDate() >= 15) || (month === 0 && date.getDate() <= 14);
  }

  /** Включить или выключить зиму: на data-winter смотрят style.css и start.js. */
  function applyWinter(look) {
    const root = document.documentElement;
    const on = look.winter === 'always' || (look.winter === 'auto' && isHolidays(new Date()));
    if (on === 'winter' in root.dataset) return;
    if (on) root.dataset.winter = '';
    else delete root.dataset.winter;
  }

  let glassAsk = 0;

  /** Фон страницы становится полупрозрачным, только когда главный процесс включил стекло. */
  async function applyGlass(mode) {
    const root = document.documentElement;
    const ask = ++glassAsk;
    if (mode === 'off') delete root.dataset.glass;
    const res = await window.d3?.setGlass?.(mode).catch(() => null);
    if (ask !== glassAsk) return; // уже выбрали другое
    if (res?.on) root.dataset.glass = mode;
    else delete root.dataset.glass;
    if (res?.restart) root.dataset.glassRestart = ''; // подсказка в настройках
    else delete root.dataset.glassRestart;
  }

  function apply(look = load()) {
    const root = document.documentElement;
    const theme = effectiveTheme(look);
    root.dataset.theme = theme;
    if (look.code === 'auto') delete root.dataset.code;
    else root.dataset.code = look.code;
    const colors = paletteColors(look.palette, theme);
    PALETTE_VARS.forEach((name, i) => {
      if (colors) root.style.setProperty(name, colors[i]);
      else root.style.removeProperty(name);
    });
    root.style.setProperty('--accent', accentColor(look, look.accent));
    // Цвет текста на кнопке акцента подобран только для своего акцента палитры.
    if (colors && look.accent === 'auto') root.style.setProperty('--on-accent', colors[7]);
    else root.style.removeProperty('--on-accent');
    root.style.setProperty('--font-ui', pick('fontUi', look.fontUi).css);
    root.style.setProperty('--font-answer', pick('fontAnswer', look.fontAnswer).css);
    root.style.setProperty('--font-code', pick('fontCode', look.fontCode).css);
    root.style.setProperty('--font-size', `${Number(look.fontSize) || 14}px`);
    root.dataset.bg = look.bg || DEFAULTS.bg;
    root.dataset.catLook = look.cat;
    applyWinter(look);
    root.dataset.splash = look.splash;
    root.style.setProperty('--col', look.col === '100%' ? '100%' : `${Number(look.col) || 820}px`);
    // Меню Windows и кнопки окна — в тон теме и палитре (через главный процесс).
    window.d3?.setTheme?.(look.theme);
    window.d3?.setTitleBar?.(colors ? { bg: colors[0], text: colors[4] } : CLASSIC[theme]);
    applyGlass(look.glass);
    return look;
  }

  function set(key, value) {
    const look = load();
    if (!OPTIONS[key]?.some((o) => o.value === value)) return look;
    look[key] = value;
    // Новая палитра приходит со своим акцентом; другой можно выбрать после.
    if (key === 'palette') look.accent = 'auto';
    localStorage.setItem(KEY, JSON.stringify(look));
    return apply(look);
  }

  function reset() {
    localStorage.setItem(KEY, JSON.stringify(DEFAULTS));
    return apply({ ...DEFAULTS });
  }

  // Windows переключил день/ночь — тема «Как в Windows» следует за ним.
  media.addEventListener('change', () => {
    if (load().theme === 'system') apply();
  });

  // Окно может быть открыто неделями: праздники начинаются и кончаются без перезапуска.
  window.setInterval?.(() => applyWinter(load()), 10 * 60 * 1000);

  window.Look = { OPTIONS, DEFAULTS, isHolidays, load, apply, set, reset, effectiveTheme, paletteColors, accentColor };
  apply();
})();
