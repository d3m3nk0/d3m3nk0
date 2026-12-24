'use strict';

/**
 * Питомец на рабочем столе: своё маленькое прозрачное окно и команды раздела «Питомцы».
 *
 * Окно — отдельная страница (src/renderer/pet.html) со своим узким мостом: ни настроек,
 * ни чата, ни сети ей не видно. Что чувствует питомец, решает cat-state.js в основном
 * окне; оно присылает готовое состояние. Где питомец стоит и куда идёт — решается здесь.
 *
 * Клики сквозь прозрачное: в Windows окно пропускает мышь, пока страница не скажет, что
 * курсор над рисунком; в Linux это не работает, там окну задаётся форма по рисунку.
 */

const fs = require('node:fs');
const path = require('node:path');
const { guardWindow } = require('./window-guard');
const { STATES, SLEEP_AFTER_MS } = require('../renderer/cat-state');
const { OWN, createPetStore, explain } = require('../core/pets');

const RENDERER = path.join(__dirname, '..', 'renderer');
const PAGE = path.join(RENDERER, 'pet.html');
const SIZE = { width: 132, height: 143 }; // кадр Petdex 192×208, уменьшенный
const STEP_MS = 33;
// Когда и как гуляет: пауза между прогулками, мс; скорость, px/с.
const WALK = { idle: { pause: [15000, 45000], speed: 45 }, work: { pause: [2000, 7000], speed: 120 } };
const WALK_PX = [80, 320];

/** Место окна целиком внутри области area. */
function clampTo(area, { x, y }) {
  const fit = (v, from, room, own) => Math.round(Math.min(Math.max(v, from), from + Math.max(0, room - own)));
  return { x: fit(x, area.x, area.width, SIZE.width), y: fit(y, area.y, area.height, SIZE.height) };
}

/** Куда идти по горизонтали: у края разворачивается. null — идти некуда. */
function walkTarget(area, x, random = Math.random) {
  const px = WALK_PX[0] + random() * (WALK_PX[1] - WALK_PX[0]);
  const side = random() < 0.5 ? -1 : 1;
  for (const s of [side, -side]) {
    const to = clampTo(area, { x: x + s * px, y: area.y }).x;
    if (Math.abs(to - x) >= WALK_PX[0] / 2) return to;
  }
  return null;
}

/** Почему питомца здесь показать нельзя: русский текст (ключ перевода) или null. */
function unsupported({ platform = process.platform, env = process.env, ozone = '' } = {}) {
  if (platform === 'win32' || platform === 'darwin') return null;
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || (!!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'x11');
  if (ozone === 'x11' && env.DISPLAY) return null;
  if (wayland || ozone === 'wayland') return 'Питомец на рабочем столе не работает в Wayland: программам там нельзя самим двигать свои окна. Войдите в сеанс X11.';
  return env.DISPLAY ? null : 'Питомцу нужен рабочий стол X11.';
}

/** Рисунок своего кота — из той же разметки, что и в окне. */
function ownCat() {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  return html.match(/<template id="cat-live">\s*(<svg[\s\S]*?<\/svg>)\s*<\/template>/)[1];
}

/**
 * @param electron  { ipcMain, app, BrowserWindow, Menu, screen, powerMonitor }
 * @param getConfig () => настройки; питомец — в config.pet: { on, id, x, y }
 * @param save      (patch) => void
 * @param getWindow () => основное окно | null
 * @param openMain  () => void: показать основное окно
 */
function createPets({ electron, tr, getConfig, save, getWindow, openMain, store = createPetStore() }) {
  const { ipcMain, app, BrowserWindow, Menu, screen, powerMonitor } = electron;
  const why = unsupported({ ozone: app.commandLine.getSwitchValue('ozone-platform') });
  const byShape = process.platform === 'linux';

  let win = null;
  let ready = false; // страница загружена и рисует
  let look = { mood: 'idle', bad: false, winter: false };
  let shown = 'idle'; // состояние, которое видно на питомце
  let still = false; // «уменьшение движения»
  let hover = false;
  let grab = null; // за какую точку тащат: сдвиг курсора от угла окна
  let menuOpen = false;
  let place = null;
  let timer = null; // следующая прогулка или шаг
  let sleepTimer = null;

  const settings = () => ({ on: false, id: OWN, ...getConfig().pet });
  const patch = (next) => save({ pet: { ...settings(), ...next } });
  const tell = (type, data) => {
    if (win && ready) win.webContents.send('pet', type, data);
  };

  /* ------------------------------ место ------------------------------- */

  const areaAt = ({ x, y }) => screen.getDisplayNearestPoint({ x: Math.round(x + SIZE.width / 2), y: Math.round(y + SIZE.height / 2) }).workArea;

  function moveTo(next) {
    place = clampTo(areaAt(next), next);
    // setBounds, а не setPosition: при масштабе экрана не 100% тот понемногу растягивает окно.
    win?.setBounds({ ...place, ...SIZE });
  }

  function startPlace() {
    const { x, y } = settings();
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
    const a = screen.getPrimaryDisplay().workArea;
    return { x: a.x + a.width - SIZE.width - 40, y: a.y + a.height - SIZE.height };
  }

  function savePlace() {
    const s = settings();
    if (place && (s.x !== place.x || s.y !== place.y)) patch(place);
  }

  // Монитор отключили, сменили разрешение или масштаб — вернуться на видимый экран.
  const onScreens = () => {
    if (!win) return;
    stopWalk();
    moveTo(place);
    planWalk();
  };
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, onScreens);

  /* ----------------------------- прогулки ----------------------------- */

  const canWalk = () => win && ready && !still && !hover && !grab && !menuOpen && Object.hasOwn(WALK, shown);

  function stopWalk() {
    clearTimeout(timer);
    timer = null;
    tell('walk', 0);
  }

  function planWalk() {
    clearTimeout(timer);
    timer = null;
    if (!canWalk()) return;
    const [from, to] = WALK[shown].pause;
    timer = setTimeout(walk, from + Math.random() * (to - from));
  }

  function walk() {
    const to = walkTarget(areaAt(place), place.x);
    if (to === null) return planWalk();
    const side = Math.sign(to - place.x);
    const from = place.x;
    const speed = WALK[shown].speed;
    const t0 = Date.now();
    tell('walk', side);
    const step = () => {
      const gone = Math.min(Math.abs(to - from), ((Date.now() - t0) / 1000) * speed);
      moveTo({ x: from + side * gone, y: place.y });
      if (gone < Math.abs(to - from)) timer = setTimeout(step, STEP_MS);
      else {
        stopWalk();
        planWalk();
      }
    };
    step();
  }

  const replan = () => {
    stopWalk();
    planWalk();
  };

  /* ---------------------------- состояние ----------------------------- */

  // Кот в окне засыпает, когда в самом окне тихо. Питомец виден всегда: пока человек
  // работает в других программах, спать ему рано.
  function syncMood() {
    clearTimeout(sleepTimer);
    sleepTimer = null;
    if (!win) return;
    let next = look.mood;
    if (next === 'sleep') {
      if (powerMonitor.getSystemIdleTime() * 1000 < SLEEP_AFTER_MS) next = 'idle';
      sleepTimer = setTimeout(syncMood, next === 'idle' ? 30000 : 5000);
    }
    tell('mood', { ...look, mood: next });
    if (next === shown) return;
    shown = next;
    replan();
  }

  /* ------------------------------- окно ------------------------------- */

  function showPet() {
    const { id } = settings();
    const sheet = id === OWN ? null : store.sheet(id);
    // Папку удалили или испортили — на экране свой кот.
    tell('pet', { byShape, ...(sheet ? { sheet: sheet.data, type: sheet.type, rows: sheet.rows } : { cat: ownCat() }) });
  }

  function open() {
    if (win || why) return;
    ready = false;
    win = new BrowserWindow({
      ...SIZE, ...clampTo(areaAt(startPlace()), startPlace()),
      show: false, transparent: true, backgroundColor: '#00000000', frame: false, hasShadow: false, resizable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: false, // в X11 focusable: false — и поверх всех
      title: 'd3m3nk0',
      webPreferences: { preload: path.join(__dirname, 'pet-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const own = win;
    moveTo(startPlace());
    if (!byShape) win.setIgnoreMouseEvents(true, { forward: true });
    guardWindow(win.webContents, PAGE);
    win.webContents.on('render-process-gone', () => own.destroy());
    win.on('closed', () => {
      if (win !== own) return;
      win = null;
      savePlace(); // ушёл гулять — запомнить, где остановился
      ready = hover = menuOpen = false;
      grab = null;
      clearTimeout(timer);
      clearTimeout(sleepTimer);
    });
    win.loadFile(PAGE);
  }

  function close() {
    win?.destroy();
  }

  /** Привести окно в соответствие с настройками. */
  function sync() {
    if (!settings().on) return close();
    if (win) showPet();
    else open();
  }

  function menu() {
    menuOpen = true;
    stopWalk();
    Menu.buildFromTemplate([
      { label: tr('Открыть d3m3nk0'), click: openMain },
      { label: tr('Спрятать питомца'), click: () => {
        patch({ on: false });
        sync();
        const main = getWindow();
        if (main && !main.isDestroyed()) main.webContents.send('pets:changed');
      } },
    ]).popup({ window: win, callback: () => {
      menuOpen = false;
      tell('leave'); // пока открыто меню, страница не видит, что мышь ушла
      planWalk();
    } });
  }

  function drag(phase) {
    const at = screen.getCursorScreenPoint();
    if (phase === 'start') {
      grab = { x: at.x - place.x, y: at.y - place.y };
      stopWalk();
    } else if (grab) {
      moveTo({ x: at.x - grab.x, y: at.y - grab.y });
      if (phase !== 'end') return;
      grab = null;
      savePlace();
      planWalk();
    }
  }

  // Прямоугольники рисунка (Linux): целые числа внутри окна.
  function shape(rects) {
    if (!byShape || !Array.isArray(rects) || rects.length > 2000) return;
    const ok = rects.filter((r) => r && ['x', 'y', 'width', 'height'].every((k) => Number.isInteger(r[k]) && r[k] >= 0 && r[k] <= 1000));
    if (ok.length) win.setShape(ok.map(({ x, y, width, height }) => ({ x, y, width, height })));
  }

  const ACTIONS = {
    ready: () => {
      ready = true;
      showPet();
      shown = null;
      syncMood();
    },
    drawn: () => win.isVisible() || win.showInactive(),
    broken: () => tell('pet', { byShape, cat: ownCat() }), // картинка не раскрылась
    still: (on) => {
      still = on === true;
      replan();
    },
    over: (on) => {
      hover = on === true;
      if (!byShape) win.setIgnoreMouseEvents(!hover, { forward: true });
      replan();
    },
    drag,
    shape,
    menu,
  };
  ipcMain.on('pet', (e, type, data) => {
    if (win && e.sender === win.webContents && Object.hasOwn(ACTIONS, type)) ACTIONS[type](data);
  });

  /* ------------------------ раздел «Питомцы» ------------------------- */

  const state = () => {
    const { on, id } = settings();
    const pets = store.installed();
    return { ok: true, why: why && tr(why), on: on && !why, id: pets.some((p) => p.id === id) ? id : OWN, own: OWN, pets };
  };
  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      return { ok: false, error: explain(e) };
    }
  });
  const choose = (id) => {
    patch({ id, on: !why });
    sync();
    return state();
  };

  handle('pets:get', state);
  handle('pets:on', (on) => {
    patch({ on: on === true && !why });
    sync();
    return state();
  });
  handle('pets:use', (id) => (id === OWN || store.sheet(id) ? choose(id) : { ok: false, error: tr('Файл питомца повреждён или это не картинка') }));
  handle('pets:search', async (query, offset) => ({ ok: true, ...(await store.search(query, offset)) }));
  handle('pets:thumb', (id) => store.thumb(id));
  handle('pets:install', async (id) => {
    await store.install(id);
    return choose(id);
  });
  handle('pets:remove', (id) => {
    store.remove(id);
    if (settings().id === id) patch({ id: OWN });
    if (win) showPet();
    return state();
  });

  ipcMain.on('pets:mood', (e, next) => {
    if (e.sender !== getWindow()?.webContents || !STATES.includes(next?.mood)) return;
    look = { mood: next.mood, bad: next.bad === true, winter: next.winter === true };
    syncMood();
  });

  return { sync, close };
}

module.exports = { SIZE, PAGE, clampTo, walkTarget, unsupported, createPets };
