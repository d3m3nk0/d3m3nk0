'use strict';

/**
 * Питомец на рабочем столе: рисует свой кот (live-cat.js) или лист кадров Petdex и говорит
 * главному процессу, над рисунком ли мышь. Состояние и прогулки приходят оттуда же
 * (src/main/pets.js). В покое кадры идут изредка, во сне стоят.
 */
(function () {
  const root = document.documentElement;
  const canvas = document.getElementById('sprite');
  const catBox = document.getElementById('cat');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const { send } = window.pet;

  const CELL = { w: 192, h: 208, cols: 8 };
  // Строки листа Petdex (src/lib/pet-states.ts): номер, кадров, длительность круга в мс.
  const ROWS = {
    idle: [0, 6, 1100], right: [1, 8, 1060], left: [2, 8, 1060], jump: [4, 5, 840],
    failed: [5, 8, 1220], waiting: [6, 6, 1010], running: [7, 6, 820],
  };
  const BY_MOOD = { idle: 'idle', work: 'running', wait: 'waiting', happy: 'jump', error: 'failed', sleep: 'idle' };
  const REST_MS = 5000; // пауза между кругами в покое и пока ждёт человека
  const LIVE_MS = 3500; // сколько свой кот шевелится между паузами

  let mood = 'idle';
  let walk = 0;
  let sheet = null; // { image, frames: сколько непустых кадров в каждой строке }
  let byShape = false;
  let turn = 0; // номер показа: опоздавшая картинка прежнего питомца не нужна
  let timer = null;
  let frame = 0;
  let pointer = null;
  let over = false;
  let dragging = false;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  /* ------------------------------ кадры ------------------------------- */

  function rowNow() {
    const name = walk ? (walk > 0 ? 'right' : 'left') : BY_MOOD[mood];
    return sheet.frames[ROWS[name][0]] ? ROWS[name] : ROWS.idle; // строка пустая — спокойный вид
  }

  function draw() {
    const [row] = rowNow();
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(sheet.image, frame * CELL.w, row * CELL.h, CELL.w, CELL.h, 0, 0, width, height);
  }

  function next() {
    const [row, , ms] = rowNow();
    const count = Math.max(1, sheet.frames[row]);
    frame = (frame + 1) % count;
    draw();
    checkOver();
    const rest = frame === 0 && !walk && ['idle', 'wait'].includes(mood);
    timer = setTimeout(next, rest ? REST_MS : ms / count);
  }

  /** Свой кот: пожить немного и замереть. */
  function breathe() {
    const live = 'live' in root.dataset;
    root.toggleAttribute('data-live', !live);
    timer = setTimeout(breathe, live ? REST_MS : LIVE_MS);
  }

  /** Состояние сменилось: начать его движение сначала. */
  function restart() {
    clearTimeout(timer);
    frame = 0;
    root.toggleAttribute('data-walk', walk !== 0);
    const calm = !walk && ['idle', 'wait'].includes(mood);
    const quiet = motion.matches || (mood === 'sleep' && !walk);
    root.toggleAttribute('data-live', !quiet);
    if (sheet) {
      draw();
      if (!quiet) timer = setTimeout(next, calm ? 400 : 60);
    } else if (!quiet && calm) timer = setTimeout(breathe, LIVE_MS);
    if (byShape) requestAnimationFrame(sendShape);
    checkOver();
  }

  /** Сколько кадров с рисунком в каждой строке: пустые клетки в конце мигали бы. */
  function countFrames(image, rows) {
    const small = new OffscreenCanvas(CELL.cols * 12, rows * 13);
    const s = small.getContext('2d', { willReadFrequently: true });
    s.drawImage(image, 0, 0, small.width, small.height);
    const { data } = s.getImageData(0, 0, small.width, small.height);
    const filled = (col, row) => {
      for (let y = row * 13; y < (row + 1) * 13; y++) for (let x = col * 12; x < (col + 1) * 12; x++) if (data[(y * small.width + x) * 4 + 3] > 24) return true;
      return false;
    };
    const frames = Array(rows).fill(0);
    for (const [row, max] of Object.values(ROWS)) while (frames[row] < max && filled(frames[row], row)) frames[row]++;
    return frames;
  }

  async function show(data) {
    const mine = ++turn;
    byShape = data.byShape;
    let image = null;
    if (data.sheet) {
      try {
        image = await createImageBitmap(new Blob([data.sheet], { type: `image/${data.type}` }));
      } catch {
        if (mine === turn) send('broken');
        return;
      }
      if (mine !== turn) return image.close();
    }
    sheet?.image.close();
    sheet = image && { image, frames: countFrames(image, data.rows) };
    canvas.hidden = !sheet;
    catBox.hidden = !!sheet;
    catBox.replaceChildren();
    if (!sheet) catBox.append(document.importNode(new DOMParser().parseFromString(data.cat, 'text/html').querySelector('svg'), true));
    restart();
    requestAnimationFrame(() => send('drawn'));
  }

  /* ------------------------------- мышь ------------------------------- */

  /** Есть ли рисунок в точке окна. */
  function hit(x, y) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    if (!sheet) return !!document.elementFromPoint(x, y)?.closest('#cat svg *');
    const k = canvas.width / innerWidth;
    return ctx.getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data[3] > 24;
  }

  function checkOver() {
    const now = dragging || (!!pointer && hit(pointer.x, pointer.y));
    if (now === over) return;
    over = now;
    root.style.cursor = over ? 'grab' : '';
    send('over', over);
  }

  addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (dragging) send('drag', 'move');
    else checkOver();
  });
  const leave = () => {
    pointer = null;
    checkOver();
  };
  root.addEventListener('mouseleave', leave);
  addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !hit(e.clientX, e.clientY)) return;
    dragging = true;
    root.setPointerCapture(e.pointerId);
    send('drag', 'start');
  });
  const drop = () => {
    if (!dragging) return;
    dragging = false;
    send('drag', 'end');
    checkOver();
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) addEventListener(type, drop);
  addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (hit(e.clientX, e.clientY)) send('menu');
  });

  /**
   * Linux: форма окна — клетки, где рисунок бывает в этом состоянии, с запасом на движение.
   * Всё за её пределами и не рисуется, и пропускает клики.
   */
  function sendShape() {
    const STEP = 6;
    const [cols, rows] = [Math.ceil(innerWidth / STEP), Math.ceil(innerHeight / STEP)];
    const on = new Set();
    const PAD = sheet ? 1 : 2; // кот подпрыгивает, кадры листа уже учтены все
    const mark = (c, r) => {
      for (let y = r - PAD; y <= r + PAD; y++) for (let x = c - PAD; x <= c + PAD; x++) if (x >= 0 && y >= 0 && x < cols && y < rows) on.add(y * cols + x);
    };
    if (sheet) {
      const was = frame;
      for (frame = 0; frame < sheet.frames[rowNow()[0]]; frame++) {
        draw();
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const k = canvas.width / innerWidth;
        for (let i = 3; i < data.length; i += 16) if (data[i] > 24) mark(Math.floor((((i - 3) / 4) % canvas.width) / k / STEP), Math.floor(Math.floor((i - 3) / 4 / canvas.width) / k / STEP));
      }
      frame = was;
      draw();
    } else {
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (hit((c + 0.5) * STEP, (r + 0.5) * STEP)) mark(c, r);
    }
    for (const n of document.querySelectorAll('.lc-mark, #zzz')) {
      const b = n.getBoundingClientRect();
      if (b.width) for (let y = b.top; y <= b.bottom; y += STEP) for (let x = b.left; x <= b.right; x += STEP) mark(Math.floor(x / STEP), Math.floor(y / STEP));
    }
    const rects = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!on.has(r * cols + c)) continue;
        const from = c;
        while (c + 1 < cols && on.has(r * cols + c + 1)) c++;
        rects.push({ x: from * STEP, y: r * STEP, width: (c - from + 1) * STEP, height: STEP });
      }
    }
    send('shape', rects);
  }

  /* ------------------------------ связь ------------------------------- */

  // live-cat.js ждёт источник состояний: здесь это сообщения из основного окна.
  let feel = () => {};
  window.LiveCat.watch({ on: (fn) => (feel = fn), activity() {} });
  feel(mood);

  window.pet.on((type, data) => {
    if (type === 'pet') return show(data);
    if (type === 'leave') return leave();
    if (type === 'walk') {
      if (walk === data) return;
      walk = data;
      return restart();
    }
    if (type !== 'mood') return;
    root.toggleAttribute('data-winter', data.winter);
    if (data.bad) root.dataset.cat = 'bad';
    else delete root.dataset.cat;
    if (mood === data.mood) {
      if (byShape) requestAnimationFrame(sendShape); // надели шапку или выросли рожки
      return;
    }
    mood = data.mood;
    feel(mood);
    restart();
  });

  function fit() {
    canvas.width = Math.round(innerWidth * devicePixelRatio);
    canvas.height = Math.round(innerHeight * devicePixelRatio);
    ctx.imageSmoothingQuality = 'high';
    if (sheet) draw();
  }
  addEventListener('resize', fit); // и смена масштаба при переходе на другой монитор
  fit();

  const sayStill = () => {
    send('still', motion.matches);
    if (sheet || catBox.firstChild) restart();
  };
  motion.addEventListener('change', sayStill);
  sayStill();
  send('ready');
})();
