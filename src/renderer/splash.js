'use strict';

/**
 * Заставка запуска: объёмный кот из точек и ход запуска сервера модели.
 *
 * Этапы присылает главный процесс (setStartup в src/main/main.js). Ждать нечего —
 * заставка уходит сама через полторы секунды; сервер поднимается — держится до
 * «готово»; ошибка остаётся на экране, пока её не закроют. Закрыть раньше можно
 * всегда: клавиша или «Открыть окно», дальше о сервере расскажут строки в чате.
 *
 * Кот рисуется на обычном canvas: силуэт логотипа «надувается» в объём, по его
 * поверхности рассыпаны точки, каждый кадр они поворачиваются и освещаются.
 * При «уменьшении движения» в системе — один неподвижный кадр.
 */
(function () {
  const box = document.getElementById('splash');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mode = document.documentElement.dataset.splash || 'always';
  const SHOW_MS = still ? 600 : 1600; // короткая заставка, когда ждать нечего
  const READY_MS = still ? 300 : 800; // сколько видно «Готово» после долгого запуска
  const LEAVE_MS = still ? 0 : 600; // растворение; столько же в style.css (#splash.leaving)
  const LAST_KEY = 'd3m3nk0.modelStartSec'; // сколько секунд модель грузилась в прошлый раз

  let state = { stage: 'wait' };
  let lang = 'ru';
  let shownAt = performance.now();
  let closed = false;
  let told = false; // о запуске сервера уже сказано в чате
  let cat = null;
  let timer = 0;
  const tr = (ru, vars) => window.I18N.t(lang, ru, vars);
  const part = (name) => document.getElementById(`splash-${name}`);

  /* ------------------------------- кот из точек ------------------------------ */

  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  const GRID = 4; // клеток сетки на единицу рисунка 64×64
  const SIZE = 64 * GRID;

  /** Высота поверхности над плоскостью рисунка: у края 0, дальше округляется. */
  function inflate(d, thick, round) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.scale(GRID, GRID);
    ctx.fill(new Path2D(d), 'evenodd');
    const alpha = ctx.getImageData(0, 0, SIZE, SIZE).data;
    const dist = new Float32Array(SIZE * SIZE);
    for (let i = 0; i < dist.length; i++) dist[i] = alpha[i * 4 + 3] > 127 ? 1e6 : 0;
    // Расстояние до края: два прохода с соседями.
    const pass = (from, to, step) => {
      for (let i = from; i !== to; i += step) {
        const x = i % SIZE;
        if (!dist[i] || x === 0 || x === SIZE - 1) continue;
        const up = i - step * SIZE;
        const near = (j, w) => {
          if (j >= 0 && j < dist.length && dist[j] + w < dist[i]) dist[i] = dist[j] + w;
        };
        near(i - step, 1);
        near(up, 1);
        near(up - 1, 1.414);
        near(up + 1, 1.414);
      }
    };
    pass(0, dist.length, 1);
    pass(dist.length - 1, -1, -1);
    const height = new Float32Array(dist.length);
    for (let i = 0; i < dist.length; i++) {
      const k = 1 - Math.min(1, dist[i] / GRID / round);
      height[i] = dist[i] ? thick * Math.sqrt(1 - k * k) : 0;
    }
    return { dist, height };
  }

  /** Точки на поверхности: x, y, z, нормаль, рыхлость (насколько точку уносит пылью). */
  function surface(out, d, count, thick, round, lift) {
    const { dist, height } = inflate(d, thick, round);
    const at = (x, y) => height[Math.min(SIZE - 1, Math.max(0, y)) * SIZE + Math.min(SIZE - 1, Math.max(0, x))];
    const slope = (x, y) => [(at(x - 1, y) - at(x + 1, y)) * GRID / 2, (at(x, y - 1) - at(x, y + 1)) * GRID / 2];
    // Точек столько, сколько поверхности в клетке: на крутом боку её больше, чем видно анфас.
    const cells = [];
    const sums = [];
    let sum = 0;
    for (let i = 0; i < dist.length; i++) {
      if (!dist[i] && !dist[i + 1] && !dist[i + SIZE] && !dist[i + SIZE + 1]) continue; // ряд клеток снаружи: от него бок и начинается
      sum += Math.min(7, Math.hypot(...slope(i % SIZE, (i / SIZE) | 0), 1));
      cells.push(i);
      sums.push(sum);
    }
    for (let n = 0; n < count; n++) {
      const want = Math.random() * sum;
      let lo = 0;
      for (let hi = sums.length - 1; lo < hi;) {
        const mid = (lo + hi) >> 1;
        if (sums[mid] < want) lo = mid + 1;
        else hi = mid;
      }
      const [x, y] = [cells[lo] % SIZE, (cells[lo] / SIZE) | 0];
      const [jx, jy] = [Math.random(), Math.random()];
      const z = (at(x, y) * (1 - jx) + at(x + 1, y) * jx) * (1 - jy) + (at(x, y + 1) * (1 - jx) + at(x + 1, y + 1) * jx) * jy;
      const [nx, ny] = slope(x, y);
      const len = Math.hypot(nx, ny, 1);
      const side = Math.random() < 0.3 ? -1 : 1;
      out.push({
        x: (x + jx) / GRID,
        y: (y + jy) / GRID,
        z: side * z + lift,
        nx: nx / len, ny: ny / len, nz: side / len,
        loose: Math.random() < 0.05 ? 0.25 + Math.random() * 0.35 : 0,
      });
    }
  }

  // Хвост длиннее, чем в логотипе: по нему видно и объём, и улетающую пыль.
  const TAIL = [[25, 53], [8, 66], [-9, 55], [-3, 41], [0, 33], [-5, 25], [-12, 27]];
  function tailPoint(s) {
    const k = s < 0.6 ? 0 : 3;
    const t = s < 0.6 ? s / 0.6 : (s - 0.6) / 0.4;
    const [a, b, c, d] = TAIL.slice(k, k + 4);
    const u = 1 - t;
    return [0, 1].map((i) => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i]);
  }

  function tail(out, count) {
    for (let n = 0; n < count; n++) {
      const s = Math.random();
      const [x, y] = tailPoint(s);
      const [x2, y2] = tailPoint(Math.min(1, s + 0.01));
      const [x1, y1] = tailPoint(Math.max(0, s - 0.01));
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const turn = Math.random() * Math.PI * 2;
      const nx = (-(y2 - y1) / len) * Math.cos(turn);
      const ny = ((x2 - x1) / len) * Math.cos(turn);
      const nz = Math.sin(turn);
      const r = 2.7 - 1.3 * s;
      out.push({ x: x + nx * r, y: y + ny * r, z: nz * r, nx, ny, nz, s, loose: smooth(0.3, 1, s) });
    }
  }

  function buildCat() {
    const shapes = document.getElementById('cat-logo').content;
    const [head, body] = [...shapes.querySelectorAll('path[fill-rule="evenodd"]')].map((p) => p.getAttribute('d'));
    const points = [];
    surface(points, body, 4300, 7, 6.5, -1);
    surface(points, head, 4000, 8.5, 7, 4);
    tail(points, 2600);
    for (const lid of shapes.querySelectorAll('.cat-lid')) {
      const eye = [];
      surface(eye, lid.getAttribute('d'), 300, 0.8, 1, 10.5);
      const mid = eye.reduce((sum, p) => sum + p.x, 0) / eye.length;
      for (const p of eye) if (Math.abs(p.x - mid) > 0.42) points.push({ ...p, loose: 0, eye: true }); // просвет — зрачок
    }
    for (const p of points) {
      p.phase = Math.random();
      p.rate = 0.14 + Math.random() * 0.2;
      p.size = 0.75 + Math.random() * 0.6;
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
  const SHADES = 10;
  const FAR = 230; // камера: чем ближе, тем сильнее перспектива

  function startCat(canvas) {
    const ctx = canvas.getContext('2d');
    const { points, orbit } = buildCat();
    const t0 = performance.now();
    const aim = { x: 0, y: 0 };
    const lean = { x: 0, y: 0 };
    let leaving = 0;
    let raf = 0;
    let colors = [];
    let eyeColor = '';
    let lightTheme = false;
    let w = 0;
    let h = 0;

    function paint() {
      const css = getComputedStyle(document.documentElement);
      const rgb = (name) => {
        ctx.fillStyle = '#7aa2f7';
        ctx.fillStyle = css.getPropertyValue(name).trim();
        const n = parseInt(ctx.fillStyle.slice(1), 16);
        return [n >> 16, (n >> 8) & 255, n & 255];
      };
      lightTheme = document.documentElement.dataset.theme === 'light';
      const accent = rgb(state.stage === 'error' ? '--err' : '--accent');
      const ink = rgb('--strong');
      colors = Array.from({ length: SHADES }, (_, i) => {
        const k = i / (SHADES - 1);
        const mix = accent.map((c, j) => Math.round(c + (ink[j] - c) * k * 0.75));
        return `rgba(${mix.join(', ')}, ${(0.1 + 0.9 * k).toFixed(2)})`;
      });
      eyeColor = `rgb(${accent.join(', ')})`;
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
      const t = still ? 3 : (now - t0) / 1000;
      const born = still ? 9 : t / 1.15;
      const gone = leaving ? Math.min(1, (now - leaving) / LEAVE_MS) : 0;
      const unit = Math.min(w / 108, h / 78);
      const cx = w / 2 + 7 * unit;
      const cy = h / 2;
      lean.x += (aim.x - lean.x) * 0.06;
      lean.y += (aim.y - lean.y) * 0.06;
      const yaw = Math.sin(t * 0.75 - 0.6) * 0.62 + lean.x * 0.35;
      const pitch = Math.sin(t * 0.5) * 0.09 + lean.y * 0.2;
      const [sy, cyaw, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
      const bob = Math.sin(t * 1.3) * 0.7;
      const gust = 0.75 + 0.25 * Math.sin(t * 0.9);
      const beat = t % 4.6;
      const lid = still ? 0 : beat > 4.3 ? 1 - Math.abs(beat - 4.45) / 0.15 : 0;
      const dot = Math.max(1, unit * 0.27);

      ctx.clearRect(0, 0, w, h);
      const shades = colors.map(() => []);
      const eyes = [];

      const project = (x, y, z) => {
        const x1 = x * cyaw + z * sy;
        const z1 = z * cyaw - x * sy;
        const y2 = y * cp - z1 * sp;
        const z2 = y * sp + z1 * cp;
        const k = FAR / (FAR - z2);
        return [cx + x1 * k * unit, cy + (y2 + bob) * k * unit, z2];
      };

      for (const p of points) {
        let { x, y, z } = p;
        let dim = 1;
        if (p.s !== undefined) {
          // Волна по хвосту: основание на месте, кончик отстаёт.
          const a = Math.sin(t * 1.7 - p.s * 2.4) * 0.2 * p.s;
          const [dx, dy] = [x - TAIL[0][0], y - TAIL[0][1]];
          x = TAIL[0][0] + dx * Math.cos(a) - dy * Math.sin(a);
          y = TAIL[0][1] + dx * Math.sin(a) + dy * Math.cos(a);
          z += Math.sin(t * 1.1 - p.s * 2) * 5 * p.s;
        }
        if (p.eye) y = 15.6 + (y - 15.6) * (1 - lid * 0.95);
        x -= 32;
        y -= 33;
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
        const nx = p.nx * cyaw + p.nz * sy;
        const nz0 = p.nz * cyaw - p.nx * sy;
        const ny = p.ny * cp - nz0 * sp;
        const nz = p.ny * sp + nz0 * cp;
        if (nz < -0.05 && !p.loose && !gone && born > 1.3) continue; // обратная сторона закрыта самим котом
        const [px, py, pz] = project(x, y, z);
        const size = dot * p.size * (1 + pz / 120);
        if (p.eye) {
          if (dim > 0.3) eyes.push(px, py, size * 1.25);
          continue;
        }
        const lit = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
        const rim = Math.pow(1 - Math.min(1, Math.abs(nz)), 2) * 0.55;
        const tone = (lightTheme ? 0.95 - lit * 0.75 : 0.1 + lit * 0.85) + rim;
        const shade = Math.round(Math.min(1, tone) * dim * (SHADES - 1));
        if (shade <= 0 && dim < 0.5) continue;
        shades[Math.max(0, shade)].push(px, py, size);
      }

      if (state.stage !== 'error') {
        const spin = still ? 1 : smooth(0.8, 1.6, born) * (1 - gone);
        for (const o of orbit) {
          const a = t * (o.ring ? -1.25 : 1.6) + (o.ring ? 1 : -1) * o.lag * 2.6;
          const r = (o.ring ? 45 : 39) + o.spread * (1 + o.lag);
          const tilt = o.ring ? 0.42 : -0.3;
          const [ox, oz] = [Math.cos(a) * r, Math.sin(a) * r];
          const [px, py, pz] = project(ox * Math.cos(tilt), ox * Math.sin(tilt) + oz * 0.36, oz);
          // За котом кольцо не видно.
          if (pz < 0 && Math.abs(px - cx) < 11 * unit && Math.abs(py - cy) < 28 * unit) continue;
          const shade = Math.round((1 - o.lag) * spin * (pz < 0 ? 0.45 : 0.85) * (SHADES - 1));
          if (shade > 0) shades[shade].push(px, py, dot * o.size * (1 + pz / 120));
        }
      }

      const draw = (list) => {
        for (let i = 0; i < list.length; i += 3) ctx.fillRect(list[i], list[i + 1], list[i + 2], list[i + 2]);
      };
      shades.forEach((list, i) => {
        ctx.fillStyle = colors[i];
        draw(list);
      });
      ctx.fillStyle = eyeColor;
      draw(eyes);
      if (!still && !closedFully) raf = requestAnimationFrame(frame);
    }

    let closedFully = false;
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
      repaint() {
        paint();
        redraw();
      },
      leave() {
        leaving = performance.now();
      },
      stop() {
        closedFully = true;
        cancelAnimationFrame(raf);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('pointermove', onMove);
      },
    };
  }

  /* --------------------------------- статус ---------------------------------- */

  const seconds = () => Math.max(0, Math.round((Date.now() - (state.since || Date.now())) / 1000));
  const lastStart = () => Number(localStorage.getItem(LAST_KEY)) || 0;

  function texts() {
    const model = state.model || state.name || '';
    switch (state.stage) {
      case 'check': return [tr('Ищу сервер модели'), model];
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
    const waiting = state.stage === 'start' || state.stage === 'load';
    part('bar').hidden = !(waiting && last) && !(state.stage === 'ready' && state.sec);
    part('bar').firstElementChild.style.width = state.stage === 'ready' ? '100%' : `${Math.min(96, (seconds() / (last || 1)) * 100)}%`;
    const skip = part('skip');
    put(skip, tr('Открыть окно'));
    const canSkip = waiting || state.stage === 'error' || (state.stage === 'check' && performance.now() - shownAt > 1000);
    if (canSkip && skip.hidden) {
      skip.hidden = false;
      skip.focus({ focusVisible: false });
    }
  }

  /** Строка в чате: о сервере рассказывает он, когда заставки уже нет. */
  function say(text) {
    const add = () => window.StartScreen.say?.(text);
    if (document.readyState === 'complete') add();
    else window.addEventListener('load', add, { once: true });
  }

  function report() {
    if (state.stage === 'start' || state.stage === 'load') {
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
    report();
    if (!cat) return box.remove();
    box.classList.add('leaving');
    cat.leave();
    if (box.contains(document.activeElement)) document.activeElement.blur();
    document.getElementById('input')?.focus();
    setTimeout(() => {
      cat.stop();
      box.remove();
    }, LEAVE_MS);
  }

  function onKey(e) {
    if (!cat || ['Control', 'Shift', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
    e.stopPropagation(); // сочетания окна под заставкой не действуют
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    close();
  }

  function onState(next) {
    if (next.lang) lang = next.lang;
    if (next.stage === state.stage) return;
    const first = state.stage === 'wait';
    state = next;
    if (first && state.stage === 'ready') state = { ...state, sec: 0 }; // поднялся ещё до загрузки страницы
    if (state.stage === 'ready' && state.sec) localStorage.setItem(LAST_KEY, String(state.sec));
    if (closed) return report();
    if (state.stage === 'off' || mode === 'off') return close();
    const quick = state.stage === 'idle' || (state.stage === 'ready' && !state.sec);
    if (mode === 'server' && !cat) {
      if (quick) return close();
      if (state.stage === 'check') return;
    }
    open();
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
