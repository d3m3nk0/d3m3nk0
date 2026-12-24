'use strict';

/**
 * Заставка запуска: объёмный кот из точек и ход запуска сервера модели.
 *
 * Этапы присылает главный процесс (setStartup в src/main/main.js). Ждать нечего —
 * заставка уходит сама через полторы секунды; сервер поднимается — держится до
 * «готово»; ошибка остаётся на экране, пока её не закроют. Закрыть раньше можно
 * всегда: клавиша или «Открыть окно», дальше о сервере расскажут строки в чате.
 *
 * Кот рисуется на обычном canvas: фигура задана формулой (catShape), по её
 * поверхности штрихами лежат точки, каждый кадр они поворачиваются и освещаются.
 * При «уменьшении движения» в системе — один неподвижный кадр.
 *
 * Локальных моделей несколько — сначала вопрос, какую поднять (этап choose): карточки,
 * стрелки, цифры, Enter. У модели без отказов кот «плохой»: красный и с рожками.
 */
(function () {
  const box = document.getElementById('splash');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mode = document.documentElement.dataset.splash || 'always';
  const SHOW_MS = still ? 600 : 1600; // короткая заставка, когда ждать нечего
  const READY_MS = still ? 300 : 800; // сколько видно «Готово» после долгого запуска
  const LEAVE_MS = still ? 0 : 600; // растворение; столько же в style.css (#splash.leaving)
  const LAST_KEY = 'd3m3nk0.modelStartSec'; // сколько секунд модель грузилась в прошлый раз

  // Окно под заставкой краснеет от «плохого кота» (data-cat), а у карточек и кота цвет свой.
  box.style.setProperty('--accent', document.documentElement.style.getPropertyValue('--accent'));

  let state = { stage: 'wait' };
  let lang = 'ru';
  let shownAt = performance.now();
  let closed = false;
  let told = false; // о запуске сервера уже сказано в чате
  let cat = null;
  let timer = 0;
  let bad = false; // кот «плохой»: у выбранной модели убраны отказы
  const tr = (ru, vars) => window.I18N.t(lang, ru, vars);
  const part = (name) => document.getElementById(`splash-${name}`);

  /* ------------------------------- кот из точек ------------------------------ */

  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  // Мягкое слияние двух форм: без складки на стыке, k — ширина перехода.
  const blend = (a, b, k) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.min(a, b) - (h * h * k) / 4;
  };
  const ball = (x, y, z, rx, ry, rz) => {
    const k = Math.hypot(x / rx, y / ry, z / rz);
    return ((k - 1) * k) / (Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz)) || 1e-6);
  };
  /** Сужающийся «палец» от a к b с радиусами ra → rb. */
  const limb = (x, y, z, a, b, ra, rb) => {
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz)));
    return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t, z - a[2] - dz * t) - (ra + (rb - ra) * t);
  };

  /**
   * Фигура сидящего кота: расстояние от точки до поверхности (минус — внутри).
   * x вправо, y вниз, z к зрителю; кот симметричен, поэтому считаем одну половину.
   */
  function catShape(px, y, z) {
    const x = Math.abs(px);
    let d = ball(x, y + 14, z - 3, 10.4, 8.8, 9); // череп
    d = blend(d, ball(x - 4.6, y + 10.4, z - 7.4, 4.4, 3.9, 4.2), 3); // щёки
    d = blend(d, ball(x - 1.5, y + 9.3, z - 12, 2.5, 2.1, 2.3), 1.8); // подушечки усов
    d = blend(d, ball(x, y + 7, z - 10.6, 2.3, 1.5, 2), 1.4); // подбородок
    d = blend(d, limb(x, y, z, [0, -17.5, 10.6], [0, -11.4, 13.2], 1.9, 1.1), 2.2); // переносица
    // Ухо: конус, сплюснутый спереди назад, с впадиной внутри.
    let ear = limb(x, y, (z - 2) * 1.7 + 2, [5.8, -18.5, 2], [9.6, -30.5, 2], 5.6, 0.5) * 0.75;
    ear = Math.max(ear, -limb(x, y, (z - 4.4) * 1.5 + 4.4, [6, -19.5, 4.4], [9.2, -28, 4.4], 4.1, 0.3) * 0.7);
    d = blend(d, ear, 1.2);
    d = blend(d, ball(x, y + 2, z - 0.5, 6.6, 8, 6.4), 3.5); // шея
    d = blend(d, ball(x, y - 8, z - 1.2, 9, 14, 8.4), 4); // грудь
    d = blend(d, ball(x, y - 17, z + 4, 11, 11.5, 9.5), 4); // спина и живот
    d = blend(d, ball(x - 9, y - 19.5, z - 0.5, 5.4, 8.6, 8.6), 1.6); // бёдра
    d = blend(d, limb(x, y, z, [4.1, 5, 5.4], [3.5, 25, 8.6], 3.7, 2.5), 1.3); // передние лапы
    d = blend(d, ball(x - 3.7, y - 26.6, z - 10.6, 3.2, 2.1, 3.7), 1); // их стопы
    return blend(d, ball(x - 10.4, y - 27, z - 7, 3, 1.8, 4.6), 1); // задние стопы
  }

  const EYE = { x: 4.35, y: -14.2, rx: 2.75, ry: 1.85, tilt: 0.24 };
  /** Место точки в глазу: |u|, |v| ≤ 1 — внутри миндалины с поднятым внешним углом. */
  function inEye(x, y) {
    const [dx, dy] = [Math.abs(x) - EYE.x, y - EYE.y];
    const u = (dx * Math.cos(EYE.tilt) - dy * Math.sin(EYE.tilt)) / EYE.rx;
    const v = (dx * Math.sin(EYE.tilt) + dy * Math.cos(EYE.tilt)) / EYE.ry;
    return { u, v, r: Math.abs(v) + u * u }; // парабола сверху и снизу: острые уголки
  }

  function normal(x, y, z) {
    const e = 0.08;
    const n = [catShape(x + e, y, z) - catShape(x - e, y, z), catShape(x, y + e, z) - catShape(x, y - e, z), catShape(x, y, z + e) - catShape(x, y, z - e)];
    const len = Math.hypot(...n) || 1;
    return n.map((c) => c / len);
  }

  /** Поставить точку на поверхность; null — не сошлось. */
  function settle(x, y, z) {
    for (let i = 0; i < 4; i++) {
      const d = catShape(x, y, z);
      const n = normal(x, y, z);
      if (Math.abs(d) < 0.04) return { x, y, z, nx: n[0], ny: n[1], nz: n[2] };
      x -= n[0] * d;
      y -= n[1] * d;
      z -= n[2] * d;
    }
    return null;
  }

  /** Поверхность спереди в точке (x, y) — для глаз, носа и усов. */
  function front(x, y, lift) {
    let z = 22;
    for (let i = 0; i < 40; i++) {
      const d = catShape(x, y, z);
      if (d < 0.05) break;
      z -= d * 0.8;
    }
    const [nx, ny, nz] = normal(x, y, z);
    return { x, y, z: z + lift, nx, ny, nz };
  }

  /** Шерсть: короткие штрихи из точек. Ложатся по телу вниз, на морде — от носа. */
  function fur(out, strokes) {
    for (let made = 0, tries = 0; made < strokes && tries < strokes * 40; tries++) {
      const [x, y, z] = [(Math.random() - 0.5) * 38, -33 + Math.random() * 63, -16 + Math.random() * 33];
      if (Math.abs(catShape(x, y, z)) > 0.9) continue; // тонкий слой у поверхности: точки ложатся ровно
      const p = settle(x, y, z);
      if (!p || (p.nz < -0.55 && Math.random() < 0.6)) continue; // спину почти не видно
      const face = p.y < -5;
      if (!face && Math.random() < 0.3) continue; // на морде штрихи мельче и гуще
      made++;
      let [gx, gy, gz] = face ? [p.x, (p.y + 11) * 0.9, -4] : [p.x * 0.25, 10, 1.5];
      const along = gx * p.nx + gy * p.ny + gz * p.nz;
      gx += (Math.random() - 0.5) * 3.5 - along * p.nx;
      gy += (Math.random() - 0.5) * 3.5 - along * p.ny;
      gz -= along * p.nz;
      const len = Math.hypot(gx, gy, gz) || 1;
      const step = (face ? 0.22 : 0.34) / len;
      const inner = p.y < -20 && p.z > 1.5 && p.nz > 0.2; // внутри уха темнее
      const tint = (inner ? 0.55 : 0.8) + Math.random() * 0.36; // волоски разной яркости
      const loose = Math.random() < 0.09 ? 0.25 + Math.random() * 0.35 : 0;
      for (let i = 0; i < 4; i++) {
        const q = { ...p, x: p.x + gx * step * i, y: p.y + gy * step * i, z: p.z + gz * step * i, tint: tint * (1 - i * 0.09), loose };
        if (q.nz > 0 && q.y < -10 && q.y > -19 && inEye(q.x, q.y).r < 1.25) continue; // вокруг глаза — тёмная обводка
        // Рот: от носа вниз и дугами в стороны.
        const mx = Math.abs(q.x);
        if (q.z > 11 && ((mx < 0.16 && q.y > -10.6 && q.y < -8.3) || (mx < 3 && Math.abs(q.y + 8.2 + 0.24 * (mx - 1.5) ** 2) < 0.17))) continue;
        out.push(q);
      }
    }
  }

  function face(out) {
    for (const side of [-1, 1]) {
      for (let n = 0; n < 520; n++) {
        const [x, y] = [side * (EYE.x + (Math.random() - 0.5) * 6), EYE.y + (Math.random() - 0.5) * 5];
        const { u, v, r } = inEye(x, y);
        if (r > 0.96 || Math.abs(u + 0.06) < 0.17 * Math.sqrt(1 - Math.min(1, Math.abs(v)))) continue; // просвет — зрачок
        const glint = Math.hypot(x - side * EYE.x + 0.75, (y - EYE.y + 0.6) * 1.2) < 0.42;
        out.push({ ...front(x, y, 0.25), eye: glint ? 'glint' : 'iris', tint: 0.55 + 0.45 * Math.min(1, Math.abs(u) + (v + 1) * 0.3) });
      }
      // Усы: растут из подушечек, к кончику тоньше.
      for (let w = 0; w < 4; w++) {
        const root = front(side * 2.4, -9.9 + w * 0.6, 0);
        for (let i = 0; i < 34; i++) {
          const s = i / 33;
          out.push({ ...root, x: root.x + side * s * (13 - w * 0.6), y: root.y + s * (w * 2 - 3.6) + s * s * 2.6, z: root.z - s * s * 5, nx: 0, ny: 0, nz: 1, whisker: s, tint: 0.95 - s * 0.6 });
        }
      }
    }
    for (let n = 0; n < 170; n++) { // нос — треугольник углом вниз
      const v = Math.random();
      const x = (Math.random() - 0.5) * 2.5 * (1 - v * 0.85);
      out.push({ ...front(x, -12 + v * 1.4, 0.12), eye: 'nose', tint: 0.75 + Math.random() * 0.25 });
    }
  }

  // Хвост длиннее, чем в логотипе: по нему видно и объём, и улетающую пыль.
  const TAIL = [[-6, 23], [-22, 33], [-41, 24], [-36, 9], [-33, 0], [-37, -9], [-45, -7]];
  function tailPoint(s) {
    const k = s < 0.6 ? 0 : 3;
    const t = s < 0.6 ? s / 0.6 : (s - 0.6) / 0.4;
    const [a, b, c, d] = TAIL.slice(k, k + 4);
    const u = 1 - t;
    return [0, 1].map((i) => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i]);
  }

  function tail(out, strokes) {
    for (let n = 0; n < strokes; n++) {
      const from = Math.random();
      const turn = Math.random() * Math.PI * 2;
      const tint = 0.74 + Math.random() * 0.36;
      for (let i = 0; i < 4; i++) {
        const s = Math.min(1, from + i * 0.0055);
        const [x, y] = tailPoint(s);
        const [x2, y2] = tailPoint(Math.min(1, s + 0.01));
        const [x1, y1] = tailPoint(Math.max(0, s - 0.01));
        const len = Math.hypot(x2 - x1, y2 - y1) || 1;
        const nx = (-(y2 - y1) / len) * Math.cos(turn);
        const ny = ((x2 - x1) / len) * Math.cos(turn);
        const nz = Math.sin(turn);
        const r = 2.9 - 0.9 * s;
        out.push({ x: x + nx * r, y: y + ny * r, z: nz * r - 5 + 5 * s, nx, ny, nz, s, tint, loose: smooth(0.3, 1, s) });
      }
    }
  }

  /** Частицы внутри фигуры: кружат каждая по своей петле и просвечивают сквозь шерсть. */
  function atoms(out, count) {
    for (let made = 0, tries = 0; made < count && tries < count * 60; tries++) {
      const [x, y, z] = [(Math.random() - 0.5) * 34, -30 + Math.random() * 58, -13 + Math.random() * 26];
      if (catShape(x, y, z) > -1) continue;
      if (z > 4 && y < -8 && Math.random() < 0.7) continue; // мордочка остаётся разборчивой
      made++;
      out.push({ x, y, z, nx: 0, ny: 0, nz: 1, atom: 1.2 + Math.random() * 2.6, speed: (0.5 + Math.random() * 1.1) * (Math.random() < 0.5 ? -1 : 1), tint: 0.35 + Math.random() * 0.65 });
    }
  }

  /** Рожки «плохого» кота: растут между ушами, s — от корня к кончику. */
  function horns(out) {
    for (const side of [-1, 1]) {
      for (let n = 0; n < 520; n++) {
        const s = Math.random();
        const turn = Math.random() * Math.PI * 2;
        const r = 1.35 * (1 - s) + 0.12;
        const [nx, nz] = [Math.cos(turn), Math.sin(turn)];
        const x = side * (2.5 + 2.6 * Math.sin(s * 2.3)); // изгиб наружу и обратно внутрь
        out.push({ x: x + nx * r, y: -20.5 - s * 10.5, z: 5.5 + s * 1.5 + nz * r, nx, ny: -0.2, nz, horn: s, tint: 0.45 + s * 0.4 + Math.random() * 0.2 });
      }
    }
  }

  function buildCat() {
    const points = [];
    fur(points, 3900);
    atoms(points, 1700);
    face(points);
    tail(points, 800);
    horns(points);
    for (const p of points) {
      p.loose = p.loose || 0;
      p.head = p.s === undefined ? 1 - smooth(-7, -1, p.y) : 0; // насколько точка идёт за головой
      p.phase = Math.random();
      p.rate = 0.14 + Math.random() * 0.2;
      p.size = p.whisker === undefined ? 0.65 + Math.random() * 0.5 : 0.6;
      p.float = p.eye || p.horn !== undefined || p.whisker !== undefined || p.atom ? 0 : 0.35 + Math.random() ** 3 * 1.9; // большинство держит форму, часть парит над ней
      // Откуда точка прилетает при появлении и куда улетает в конце.
      const a = Math.random() * Math.PI * 2;
      const b = Math.acos(2 * Math.random() - 1);
      const far = 45 + Math.random() * 60;
      p.fx = Math.sin(b) * Math.cos(a) * far;
      p.fy = Math.sin(b) * Math.sin(a) * far;
      p.fz = Math.cos(b) * far * 0.8;
      p.wait = Math.random() * 0.35;
    }
    // Два кольца-кометы вокруг кота: агент «думает».
    const orbit = [];
    for (let n = 0; n < 420; n++) orbit.push({ ring: n % 2, lag: Math.pow(Math.random(), 1.6), spread: (Math.random() - 0.5) * 1.6, size: 0.6 + Math.random() * 0.8 });
    return { points, orbit };
  }

  const LIGHT = [-0.48, -0.62, 0.62];
  const SHADES = 12;
  const FAR = 230; // камера: чем ближе, тем сильнее перспектива
  const CELL = 1.6; // клетка глубины: ближние точки закрывают дальние
  const COLS = 80;
  const PAD = 90; // запас холста сверху и снизу, px: пыль не обрезается (столько же в style.css)

  function startCat(canvas) {
    const ctx = canvas.getContext('2d');
    const { points, orbit } = buildCat();
    const depth = new Float32Array(COLS * COLS);
    // Место точки на экране и её нормаль: один массив на все кадры, без мусора в памяти.
    const STEP = 7;
    const seen = new Float32Array(points.length * STEP);
    const at = [0, 0, 0];
    const t0 = performance.now();
    const aim = { x: 0, y: 0 };
    const lean = { x: 0, y: 0 };
    let leaving = 0;
    let raf = 0;
    let stopped = false;
    let colors = [];
    let eyeColors = [];
    let lightTheme = false;
    let evil = bad ? 1 : 0; // насколько кот «плохой»: цвет и рожки меняются плавно
    let w = 0;
    let h = 0;

    function paint() {
      const css = getComputedStyle(box);
      const rgb = (name) => {
        ctx.fillStyle = '#7aa2f7';
        ctx.fillStyle = css.getPropertyValue(name).trim();
        const n = parseInt(ctx.fillStyle.slice(1), 16);
        return [n >> 16, (n >> 8) & 255, n & 255];
      };
      lightTheme = document.documentElement.dataset.theme === 'light';
      const [good, red] = [rgb('--accent'), rgb('--evil')];
      const accent = state.stage === 'error' ? rgb('--err') : good.map((c, j) => Math.round(c + (red[j] - c) * evil));
      const ink = rgb('--strong');
      colors = Array.from({ length: SHADES }, (_, i) => {
        const k = i / (SHADES - 1);
        const mix = accent.map((c, j) => Math.round(c + (ink[j] - c) * k * 0.75));
        return `rgba(${mix.join(', ')}, ${(0.08 + 0.92 * k).toFixed(2)})`;
      });
      eyeColors = [0.45, 0.7, 1].map((a) => `rgba(${accent.join(', ')}, ${a})`);
      eyeColors.push('#ffffff');
    }

    function resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function frame(now = performance.now()) {
      raf = 0;
      const t = still ? 3 : Math.max(0, now - t0) / 1000;
      const want = bad ? 1 : 0;
      if (evil !== want) {
        evil = still || Math.abs(want - evil) < 0.02 ? want : evil + (want - evil) * 0.12;
        paint();
      }
      const born = still ? 9 : t / 1.15;
      // Время кадра бывает чуть раньше закрытия, а без движения растворения нет вовсе.
      const gone = leaving && LEAVE_MS ? Math.min(1, Math.max(0, now - leaving) / LEAVE_MS) : 0;
      const unit = Math.min(w / 112, (h - 2 * PAD) / 74);
      const cx = w / 2 + 8 * unit;
      const cy = h / 2 + unit;
      lean.x += (aim.x - lean.x) * 0.06;
      lean.y += (aim.y - lean.y) * 0.06;
      const yaw = Math.sin(t * 0.6 - 0.6) * 0.5 + lean.x * 0.25;
      const pitch = 0.1 + Math.sin(t * 0.5) * 0.05 + lean.y * 0.12;
      const [sy, cyaw, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
      // Голова живёт отдельно: оглядывается, следит за мышью, чуть склоняется.
      const look = Math.sin(t * 0.83 + 0.7) * 0.3 + lean.x * 0.35;
      const tip = Math.sin(t * 0.47) * 0.07;
      const breath = 0.015 + Math.sin(t * 1.5) * 0.03;
      const gust = 0.75 + 0.25 * Math.sin(t * 0.9);
      const beat = t % 4.6;
      const lid = still ? 0 : beat > 4.3 ? 1 - Math.abs(beat - 4.45) / 0.15 : 0;
      const dot = Math.max(0.9, unit * 0.22);

      ctx.clearRect(0, 0, w, h);
      const shades = colors.map(() => []);
      const eyes = eyeColors.map(() => []);
      const solid = born > 1.3 && !gone; // фигура собрана: дальние точки закрыты ближними
      if (solid) depth.fill(-1e6);

      const project = (x, y, z) => {
        const x1 = x * cyaw + z * sy;
        const z1 = z * cyaw - x * sy;
        const y2 = y * cp - z1 * sp;
        const z2 = y * sp + z1 * cp;
        const k = FAR / (FAR - z2);
        at[0] = cx + x1 * k * unit;
        at[1] = cy + y2 * k * unit;
        at[2] = z2;
      };
      const cellOf = (px, py) => {
        const c = Math.floor((px - cx) / unit / CELL) + COLS / 2;
        const r = Math.floor((py - cy) / unit / CELL) + COLS / 2;
        return c < 1 || r < 1 || c > COLS - 2 || r > COLS - 2 ? -1 : r * COLS + c;
      };

      for (let n = 0; n < points.length; n++) {
        const p = points[n];
        const i = n * STEP;
        seen[i + 6] = 0; // яркость 0 — не рисуем
        if (p.horn > evil || (p.horn !== undefined && !evil)) continue;
        let { x, y, z, nx, ny, nz } = p;
        let dim = 1;
        if (p.atom) {
          const a = t * p.speed + p.phase * 6.3;
          x += Math.cos(a) * p.atom;
          y += Math.sin(a * 0.8 + p.phase * 9) * p.atom * 1.3 - Math.sin(t * 0.6 + p.phase * 6.3);
          z += Math.sin(a) * p.atom;
          dim = 0.55 + 0.45 * Math.sin(t * 2.2 + p.phase * 40);
        } else if (p.float) {
          // Раздувается волной снизу вверх, и каждая точка плывёт в общем медленном потоке.
          const calm = 1 - (p.s === undefined ? 0.6 * (1 - smooth(-7, -1, p.y)) : 0.3); // морда спокойнее
          const puff = (0.35 + 0.65 * Math.sin(t * 1.5 + p.y * 0.11)) * p.float * 1.1 * calm;
          const flow = p.float * 0.8 * calm;
          x += nx * puff + Math.sin(t * 1.1 + p.y * 0.32 + p.phase * 2) * flow;
          y += ny * puff + Math.sin(t * 0.9 + p.x * 0.3 + p.phase * 3) * flow * 0.8;
          z += nz * puff + Math.cos(t * 1.2 + p.y * 0.27 + p.phase * 2) * flow;
        }
        if (p.s !== undefined) {
          // Волна по хвосту: основание на месте, кончик отстаёт.
          const a = (Math.sin(t * 1.9 - p.s * 2.8) * 0.36 + Math.sin(t * 0.7) * 0.14) * p.s;
          const [dx, dy] = [x - TAIL[0][0], y - TAIL[0][1]];
          x = TAIL[0][0] + dx * Math.cos(a) - dy * Math.sin(a);
          y = TAIL[0][1] + dx * Math.sin(a) + dy * Math.cos(a);
          const flick = p.s * p.s * 4; // кончик подёргивается сам по себе
          x += Math.sin(t * 3.1 - p.s * 6) * flick;
          y += Math.cos(t * 2.6 - p.s * 5) * flick * 0.6;
          z += Math.sin(t * 1.3 - p.s * 2.4) * 11 * p.s;
        } else {
          if (p.eye && p.eye !== 'nose') y = EYE.y + 0.5 + (y - EYE.y - 0.5) * (1 - lid * 0.94);
          if (p.whisker) y += Math.sin(t * 2.1 + p.whisker * 2) * 0.5 * p.whisker;
          const grow = 1 + breath * (1 - p.head);
          x *= grow;
          z *= grow;
          if (p.head) {
            const ca = Math.cos(look * p.head);
            const sa = Math.sin(look * p.head);
            const cb = Math.cos(tip * p.head);
            const sb = Math.sin(tip * p.head);
            const x1 = x * ca + z * sa;
            z = z * ca - x * sa;
            const n1 = nx * ca + nz * sa;
            nz = nz * ca - nx * sa;
            nx = n1;
            x = x1 * cb - (y + 4) * sb;
            y = x1 * sb + (y + 4) * cb - 4;
          }
        }
        if (p.loose) {
          // Пыль: точку сносит вверх и вбок, она гаснет и появляется на своём месте.
          const life = (t * p.rate + p.phase) % 1;
          const go = p.loose * p.loose * life * life * gust;
          x += go * (-20 + 12 * Math.sin(p.phase * 40 + t));
          y += go * (-24 + 9 * Math.cos(p.phase * 60 + t * 1.2));
          z += go * 22 * Math.sin(p.phase * 90);
          dim = Math.min(1, life * 8) * (1 - life * Math.min(1, p.loose * 1.1));
        }
        if (born < 1.4) {
          const q = 1 - smooth(p.wait, p.wait + 0.95, born);
          const swirl = q * 1.8;
          const [fx, fz] = [p.fx * Math.cos(swirl) - p.fz * Math.sin(swirl), p.fx * Math.sin(swirl) + p.fz * Math.cos(swirl)];
          x += fx * q * q;
          y += p.fy * q * q;
          z += fz * q * q;
          dim *= 1 - q * 0.85;
        }
        if (gone) {
          x += p.fx * gone * gone * 0.9;
          y += (p.fy - 14) * gone * gone * 0.9;
          z += p.fz * gone * gone;
          dim *= 1 - gone;
        }
        const nx1 = nx * cyaw + nz * sy;
        const nz0 = nz * cyaw - nx * sy;
        const ny1 = ny * cp - nz0 * sp;
        const nz1 = ny * sp + nz0 * cp;
        if (nz1 < -0.02 && !p.loose && solid) continue; // обратная сторона закрыта самим котом
        project(x, y, z);
        if (solid && !p.loose && !p.atom && p.whisker === undefined) {
          const c = cellOf(at[0], at[1]);
          if (c >= 0 && at[2] > depth[c]) depth[c] = at[2];
        }
        seen[i] = at[0];
        seen[i + 1] = at[1];
        seen[i + 2] = at[2];
        seen[i + 3] = nx1;
        seen[i + 4] = ny1;
        seen[i + 5] = nz1;
        seen[i + 6] = dim;
      }

      for (let n = 0; n < points.length; n++) {
        const i = n * STEP;
        const dim = seen[i + 6];
        if (dim <= 0) continue;
        const p = points[n];
        const px = seen[i];
        const py = seen[i + 1];
        const pz = seen[i + 2];
        if (solid && !p.atom) {
          // Голова перед шеей, лапы перед грудью, тело перед хвостом.
          const c = cellOf(px, py);
          if (c >= 0 && depth[c] - pz > 4.6) continue;
        }
        const size = dot * p.size * (1 + pz / 120);
        if (p.horn !== undefined) {
          if (dim > 0.3) eyes[Math.min(2, Math.floor(p.tint * 3))].push(px, py, size * 1.2);
          continue;
        }
        if (p.eye) {
          if (dim < 0.3) continue;
          eyes[p.eye === 'glint' ? 3 : Math.min(2, Math.floor(p.tint * 3))].push(px, py, size * (p.eye === 'nose' ? 1 : 1.25));
          continue;
        }
        const lit = Math.max(0, seen[i + 3] * LIGHT[0] + seen[i + 4] * LIGHT[1] + seen[i + 5] * LIGHT[2]);
        const rim = Math.pow(1 - Math.min(1, Math.abs(seen[i + 5])), 2.5) * 0.5;
        const tone = p.whisker !== undefined || p.atom ? p.tint : ((lightTheme ? 0.98 - lit * 0.72 : 0.2 + lit * lit * 0.3 + lit * 0.5) + rim) * p.tint;
        const shade = Math.round(Math.min(1, tone) * dim * (SHADES - 1));
        if (shade > 0) shades[shade].push(px, py, size);
      }

      if (state.stage !== 'error') {
        const spin = still ? 1 : smooth(0.8, 1.6, born) * (1 - gone);
        for (const o of orbit) {
          const a = t * (o.ring ? -1.25 : 1.6) + (o.ring ? 1 : -1) * o.lag * 2.6;
          const r = (o.ring ? 45 : 39) + o.spread * (1 + o.lag);
          const tilt = o.ring ? 0.42 : -0.3;
          const [ox, oz] = [Math.cos(a) * r, Math.sin(a) * r];
          project(ox * Math.cos(tilt), ox * Math.sin(tilt) + oz * 0.2, oz);
          const [px, py, pz] = at;
          const c = cellOf(px, py);
          if (c >= 0 && depth[c] > pz) continue; // за котом кольцо не видно
          const shade = Math.round((1 - o.lag) * spin * (pz < 0 ? 0.45 : 0.85) * (SHADES - 1));
          if (shade > 0) shades[shade].push(px, py, dot * o.size * (1 + pz / 120));
        }
      }

      const draw = (list, i, palette) => {
        ctx.fillStyle = palette[i];
        for (let k = 0; k < list.length; k += 3) ctx.fillRect(list[k], list[k + 1], list[k + 2], list[k + 2]);
      };
      shades.forEach((list, i) => draw(list, i, colors));
      eyes.forEach((list, i) => draw(list, i, eyeColors));
      if (!still && !stopped) raf = requestAnimationFrame(frame);
    }

    const redraw = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const onResize = () => {
      resize();
      redraw();
    };
    const onMove = (e) => {
      aim.x = (e.clientX / window.innerWidth) * 2 - 1;
      aim.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener('resize', onResize);
    if (!still) window.addEventListener('pointermove', onMove);
    paint();
    onResize();
    return {
      fit: onResize,
      repaint() {
        paint();
        redraw();
      },
      leave() {
        leaving = performance.now();
      },
      stop() {
        stopped = true;
        cancelAnimationFrame(raf);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('pointermove', onMove);
      },
    };
  }

  /* --------------------------------- статус ---------------------------------- */

  const seconds = () => Math.max(0, Math.round((Date.now() - (state.since || Date.now())) / 1000));
  const lastKey = (model) => `${LAST_KEY}:${model}`; // у каждой модели своё время
  const lastStart = (model = state.model) => Number(localStorage.getItem(lastKey(model)) || localStorage.getItem(LAST_KEY)) || 0;

  function texts() {
    const model = state.model || state.name || '';
    switch (state.stage) {
      case 'check': return [tr('Ищу сервер модели'), model];
      case 'choose': return [tr('Какого кота разбудить?'), tr('Выберите модель: мышью или стрелками и Enter.')];
      case 'stop': return [tr('Останавливаю прежнюю модель'), model];
      case 'start': return [tr('Запускаю сервер модели'), model];
      case 'load': {
        const sec = seconds();
        const last = lastStart();
        if (sec > Math.max(180, last * 2)) return [tr('Загружаю модель'), tr('Дольше обычного: {sec} с. Окно можно открыть, загрузка не прервётся.', { sec })];
        return [tr('Загружаю модель'), `${model} · ${last ? tr('{sec} с, в прошлый раз {last} с', { sec, last }) : tr('{sec} с', { sec })}`];
      }
      case 'ready': return [tr('Готово'), state.sec ? tr('Сервер модели готов за {sec} с', { sec: state.sec }) : model];
      case 'error': return [tr('Модель не запустилась'), state.error];
      default: return [tr('Просыпаюсь'), ''];
    }
  }

  const put = (node, text) => {
    if (node.textContent !== text) node.textContent = text; // иначе диктор повторяет одно и то же
  };

  function render() {
    if (closed) return;
    const [title, note] = texts();
    put(part('title'), title);
    put(part('note'), note);
    box.dataset.stage = state.stage;
    const last = lastStart();
    const waiting = ['stop', 'start', 'load'].includes(state.stage);
    part('bar').hidden = !(waiting && last) && !(state.stage === 'ready' && state.sec);
    part('bar').firstElementChild.style.width = state.stage === 'ready' ? '100%' : `${Math.min(96, (seconds() / (last || 1)) * 100)}%`;
    const skip = part('skip');
    put(skip, tr('Открыть окно'));
    const canSkip = waiting || state.stage === 'choose' || state.stage === 'error' || (state.stage === 'check' && performance.now() - shownAt > 1000);
    if (canSkip && skip.hidden) {
      skip.hidden = false;
      if (part('choices').hidden) skip.focus({ focusVisible: false });
    }
  }

  /* ------------------------------- выбор модели ------------------------------ */

  const cards = () => [...part('choices').children];

  function setBad(on) {
    if (bad === !!on) return;
    bad = !!on;
    cat?.repaint();
  }

  function card(choice, i) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `splash-card${choice.bad ? ' bad' : ''}`;
    node.dataset.id = choice.id;
    const line = (cls, text) => {
      const s = document.createElement('span');
      s.className = cls;
      s.textContent = text;
      node.append(s);
    };
    line('card-kind', choice.bad ? tr('Плохой кот') : tr('Хороший кот'));
    line('card-name', choice.name);
    line('card-about', choice.bad ? tr('Без отказов. Включится «Осторожный режим».') : tr('Обычная модель, осторожнее с чужими файлами.'));
    const sec = Number(localStorage.getItem(lastKey(choice.model)));
    const marks = [choice.running ? tr('уже работает') : sec ? tr('загрузка {sec} с', { sec }) : '', choice.last ? tr('в прошлый раз') : ''];
    line('card-mark', marks.filter(Boolean).join(' · ') || tr('клавиша {n}', { n: i + 1 }));
    node.onclick = () => choose(choice);
    node.onpointerenter = () => setBad(choice.bad);
    node.onfocus = () => setBad(choice.bad);
    return node;
  }

  /** Карточки моделей: при выборе и после ошибки, чтобы взять другую. */
  function renderChoices() {
    const list = (state.stage === 'choose' || state.stage === 'error') && state.choices?.length ? state.choices : [];
    const had = part('choices').contains(document.activeElement);
    part('choices').replaceChildren(...list.map(card));
    part('choices').hidden = !list.length;
    if (list.length) cards()[Math.max(0, list.findIndex((c) => (state.first ? c.id === state.first : c.last)))].focus({ focusVisible: false });
    else if (had) part('skip').focus({ focusVisible: false });
  }

  function choose(choice) {
    for (const n of cards()) n.disabled = true; // второй щелчок не запустит вторую модель
    setBad(choice.bad);
    window.d3.chooseModel(choice.id).then((r) => {
      if (r.ok) window.StartScreen.modelChosen?.();
      else for (const n of cards()) n.disabled = false;
    });
  }

  /** Клавиши карточек; true — клавиша обработана. */
  function chooseKey(e) {
    const list = cards();
    if (!list.length || e.key === 'Escape') return false;
    const at = list.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      list[(at + step + list.length) % list.length].focus();
    } else if (list[Number(e.key) - 1]) {
      e.preventDefault();
      list[Number(e.key) - 1].click();
    }
    return true; // Enter и пробел нажимают кнопку сами, случайная клавиша ничего не закрывает
  }

  /** Строка в чате: о сервере рассказывает он, когда заставки уже нет. */
  function say(text) {
    const add = () => window.StartScreen.say?.(text);
    if (document.readyState === 'complete') add();
    else window.addEventListener('load', add, { once: true });
  }

  function report() {
    if (['stop', 'start', 'load'].includes(state.stage)) {
      if (!told) say(tr('Модель ещё загружается. Когда она будет готова, здесь появится строка.'));
      told = true;
    } else if (state.stage === 'error') say(state.error);
    else if (state.stage === 'ready' && told) say(tr('Сервер модели готов за {sec} с', { sec: state.sec }));
  }

  /* ---------------------------- показ и закрытие ----------------------------- */

  const others = () => [...document.body.children].filter((n) => n !== box && n.tagName !== 'SCRIPT');

  function open() {
    if (cat || closed) return;
    shownAt = performance.now();
    box.classList.add('shown');
    for (const n of others()) n.inert = true; // под заставкой ничего не нажать случайно
    cat = startCat(part('cat'));
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearInterval(tick);
    document.removeEventListener('keydown', onKey, true);
    for (const n of others()) n.inert = false;
    if (state.stage === 'choose') window.d3.chooseModel(null); // не выбрали — прежняя
    report();
    if (!cat) {
      box.remove();
      return window.dispatchEvent(new Event('splash-closed'));
    }
    box.classList.add('leaving');
    cat.leave();
    if (box.contains(document.activeElement)) document.activeElement.blur();
    document.getElementById('input')?.focus();
    window.dispatchEvent(new Event('splash-closed')); // стартовый экран виден: brief.js
    setTimeout(() => {
      cat.stop();
      box.remove();
    }, LEAVE_MS);
  }

  function onKey(e) {
    if (!cat || ['Control', 'Shift', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
    e.stopPropagation(); // сочетания окна под заставкой не действуют
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (chooseKey(e)) return;
    e.preventDefault();
    close();
  }

  function onState(next) {
    if (next.lang) lang = next.lang;
    if (next.stage === state.stage) return;
    const first = state.stage === 'wait';
    state = next;
    if (first && state.stage === 'ready') state = { ...state, sec: 0 }; // поднялся ещё до загрузки страницы
    if (state.stage === 'ready' && state.sec) localStorage.setItem(lastKey(state.model), String(state.sec));
    if (closed) return state.stage === 'choose' ? window.d3.chooseModel(null) : report();
    bad = !!state.bad; // при выборе — прежняя модель, дальше цвет меняют карточки
    if (state.stage === 'off' || mode === 'off') return close();
    const quick = state.stage === 'idle' || (state.stage === 'ready' && !state.sec);
    if (mode === 'server' && !cat) {
      if (quick) return close();
      if (state.stage === 'check') return;
    }
    open();
    renderChoices();
    cat.fit(); // с карточками в низком окне кот меньше
    cat.repaint();
    render();
    clearTimeout(timer);
    if (quick) timer = setTimeout(close, Math.max(0, SHOW_MS - (performance.now() - shownAt)));
    else if (state.stage === 'ready') timer = setTimeout(close, READY_MS);
  }

  const tick = setInterval(render, 500);
  document.addEventListener('keydown', onKey, true);
  part('skip').onclick = close;
  if (mode === 'always') open();
  window.d3.onStartup(onState);
  window.d3.startup().then((s) => {
    lang = s.lang || lang;
    // Событие могло прийти раньше ответа: ответ не новее его.
    if (state.stage === 'wait') onState(s);
    else render();
  });
})();
