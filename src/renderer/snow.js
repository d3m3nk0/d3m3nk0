'use strict';

/**
 * Зимняя тема: снег на фоне чата и сугроб на верхнем крае поля ввода.
 *
 * Холстом фона, кадрами и остановкой в свёрнутом окне заведует start.js; здесь —
 * сами снежинки. Крупная снежинка ближе: летит быстрее и заметнее. Часть ближних
 * ложится на поле ввода; сугроб нарисован на своём холсте ПОД полем (style.css,
 * .snow-cap), поэтому текст, кнопки и клики он закрыть не может.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Snow = api;
})(this, function () {
  const FLAKES_PER_PX = 1 / 8500; // ~120 снежинок на окно 1000×1000
  const MAX_FLAKES = 220; // на огромном мониторе не больше
  const CAP_MAX = 10; // предел высоты сугроба, px: зазор над полем ввода — 12
  const COL = 4; // ширина столбика сугроба, px
  const RADIUS = 18; // скругление .composer
  const LIE = 24; // запас холста сугроба ниже края: снег лежит и на скруглениях

  // На светлой теме белый снег не виден: снежинки и сугроб голубоватые.
  const COLORS = {
    dark: { flake: '#ffffff', cap: '#e9f0fb', edge: '#ffffff' },
    light: { flake: '#6f9bd1', cap: '#cfe0f5', edge: '#8fb3df' },
  };

  /** Снежинка: z — близость, 0 далеко … 1 близко. От неё размер, скорость и яркость. */
  function makeFlake(w, h, rnd = Math.random) {
    const z = rnd() ** 1.7; // далёких больше
    return {
      x: rnd() * w,
      y: rnd() * h,
      z,
      r: 1 + z * 3.6,
      v: 16 + z * 52, // px в секунду
      alpha: 0.32 + z * 0.4,
      sway: 4 + rnd() * 10,
      ph: rnd() * 6.3,
      spin: (rnd() - 0.5) * 0.9, // рад в секунду
      lands: z > 0.2 && rnd() < 0.6, // остальные пролетают за полем ввода
    };
  }

  /** Ветер, px в секунду: две медленные волны, сила и сторона всё время меняются. */
  const windAt = (now) => 15 * Math.sin(now / 9100) + 8 * Math.sin(now / 3700 + 1);

  /** На сколько край поля ввода опущен скруглением в точке x. */
  function cornerDrop(x, width) {
    const d = Math.min(x, width - x);
    return d >= RADIUS ? 0 : RADIUS - Math.sqrt(Math.max(0, RADIUS ** 2 - (RADIUS - d) ** 2));
  }

  /** Сугроб: высоты по столбикам. Чем ближе к пределу, тем медленнее растёт. */
  function makeCap(width) {
    const n = Math.max(2, Math.floor(width / COL) + 1);
    const heights = new Float32Array(n);
    // Предел неровный и сходит к нулю у краёв — иначе вырастала бы ровная полоса.
    const limit = Float32Array.from({ length: n }, (_, i) => {
      const x = i * COL;
      const side = Math.min(1, Math.max(0, Math.min(x, width - x) - 3) / 34);
      return CAP_MAX * Math.sin((side * Math.PI) / 2) * (0.76 + 0.15 * Math.sin(x / 47) + 0.09 * Math.sin(x / 19 + 2));
    });
    return {
      width,
      heights,
      limit,
      at: (x) => heights[Math.min(n - 1, Math.max(0, Math.round(x / COL)))],
      /** Снежинка радиуса r легла в точке x: снег расходится на соседние столбики. */
      add(x, r) {
        const mid = x / COL;
        for (let i = Math.max(0, Math.ceil(mid - 5)); i <= Math.min(n - 1, mid + 5); i++) {
          if (limit[i] <= 0) continue;
          const part = 0.11 * r * (1 - Math.abs(i - mid) / 5.5);
          heights[i] = Math.min(limit[i], heights[i] + part * (1 - heights[i] / limit[i]));
        }
      },
      /** Сразу насыпать долю предела: неподвижный кадр и новая ширина поля. */
      fill(share) {
        for (let i = 0; i < n; i++) heights[i] = limit[i] * share;
      },
      share() {
        let have = 0;
        let can = 0;
        for (let i = 0; i < n; i++) {
          have += heights[i];
          can += limit[i];
        }
        return can ? have / can : 0;
      },
    };
  }

  /** Готовая картинка снежинки: рисовать её дешевле, чем заново проводить линии каждый кадр. */
  function sprite(color, star) {
    const size = 48;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    g.translate(size / 2, size / 2);
    g.fillStyle = color;
    g.strokeStyle = color;
    if (!star) {
      g.filter = 'blur(3px)';
      g.beginPath();
      g.arc(0, 0, 16, 0, Math.PI * 2);
      g.fill();
      return c;
    }
    g.lineWidth = 3.6;
    g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(0, -21);
      g.moveTo(-6, -18);
      g.lineTo(0, -12);
      g.lineTo(6, -18);
      g.stroke();
      g.rotate(Math.PI / 3);
    }
    return c;
  }

  /** Снег на холсте фона bg (координаты — CSS px) и сугроб в слое capBox над полем field. */
  function create(bg, capBox, field) {
    const capCanvas = capBox.querySelector('canvas');
    let flakes = [];
    let cap = null;
    let edge = null; // верхний край поля ввода в координатах bg
    let edgeAt = -Infinity;
    let drawnAt = -Infinity;
    let dirty = true;
    let theme = '';
    let dot = null;
    let star = null;

    function findEdge(now) {
      edgeAt = now;
      const f = field.getBoundingClientRect();
      const b = bg.getBoundingClientRect();
      edge = f.width ? { x: f.left - b.left, y: f.top - b.top, w: f.width } : null;
      if (edge && (!cap || Math.abs(cap.width - f.width) > 1)) {
        const share = cap ? cap.share() : 0;
        cap = makeCap(f.width);
        cap.fill(share);
        dirty = true;
      }
    }

    function drawCap(now) {
      drawnAt = now;
      dirty = false;
      const dpr = window.devicePixelRatio || 1;
      const w = cap.width;
      const h = CAP_MAX + 2 + LIE;
      const zero = CAP_MAX + 2; // край поля ввода на этом холсте
      capCanvas.style.width = `${w}px`;
      capCanvas.style.height = `${h}px`;
      capCanvas.width = Math.round(w * dpr);
      capCanvas.height = Math.round(h * dpr);
      const g = capCanvas.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const xAt = (i) => Math.min(w, i * COL);
      const top = (i) => zero + cornerDrop(xAt(i), w) - cap.heights[i];
      const n = cap.heights.length;
      const line = () => {
        for (let i = 1; i < n - 1; i++) {
          g.quadraticCurveTo(xAt(i), top(i), (xAt(i) + xAt(i + 1)) / 2, (top(i) + top(i + 1)) / 2);
        }
      };
      g.beginPath();
      g.moveTo(0, top(0));
      line();
      // Низ — чуть под краем поля: полупрозрачная плашка не должна просвечивать снегом.
      for (let i = n - 1; i >= 0; i--) g.lineTo(xAt(i), zero + cornerDrop(xAt(i), w) + 1);
      g.closePath();
      g.fillStyle = COLORS[theme].cap;
      g.fill();
      // Край виден только там, где снег уже лёг.
      g.lineWidth = 1;
      g.strokeStyle = COLORS[theme].edge;
      g.globalAlpha = Math.min(1, cap.share() * 3);
      g.beginPath();
      g.moveTo(0, top(0));
      line();
      g.stroke();
    }

    return {
      /** Подогнать число снежинок под холст w×h. */
      resize(w, h) {
        const want = Math.min(MAX_FLAKES, Math.round(w * h * FLAKES_PER_PX));
        while (flakes.length < want) flakes.push(makeFlake(w, h));
        flakes.length = want;
        for (const f of flakes) {
          if (f.x > w + 12) f.x = Math.random() * w;
          if (f.y > h + 12) f.y = Math.random() * h;
        }
        edgeAt = -Infinity;
      },
      /** Один кадр. moving=false — неподвижный: снег в воздухе, сугроб уже лежит. */
      draw(ctx, w, h, dt, now, moving) {
        const want = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
        if (want !== theme) {
          theme = want;
          dot = sprite(COLORS[theme].flake, false);
          star = sprite(COLORS[theme].flake, true);
          dirty = true;
        }
        // Поле ввода двигается редко: искать его каждый кадр незачем.
        if (!moving || now - edgeAt > 200) findEdge(now);
        if (!moving && cap && cap.share() < 0.7) {
          cap.fill(0.7);
          dirty = true;
        }
        const wind = windAt(now);
        const sec = dt / 1000;
        const base = ctx.getTransform();
        for (const f of flakes) {
          if (moving) {
            const was = f.y;
            f.y += f.v * sec;
            f.x += (wind * (0.4 + f.z) + f.sway * Math.sin(now / 1400 + f.ph)) * sec;
            if (f.x < -12) f.x = w + 12;
            else if (f.x > w + 12) f.x = -12;
            const inside = f.lands && edge && cap && f.x > edge.x && f.x < edge.x + edge.w;
            const ground = inside ? edge.y + cornerDrop(f.x - edge.x, edge.w) - cap.at(f.x - edge.x) : 0;
            const landed = inside && was <= ground && f.y > ground;
            if (landed) {
              cap.add(f.x - edge.x, f.r);
              dirty = true;
            }
            if (landed || f.y > h + 12) {
              f.y = -12;
              f.x = Math.random() * w;
            }
          }
          ctx.globalAlpha = f.alpha;
          if (f.z < 0.35) {
            const s = f.r * 3; // в картинке кружок занимает две трети
            ctx.drawImage(dot, f.x - s / 2, f.y - s / 2, s, s);
          } else {
            const s = f.r * 3.4;
            ctx.translate(f.x, f.y);
            ctx.rotate(f.ph + (moving ? (now / 1000) * f.spin : 0));
            ctx.drawImage(star, -s / 2, -s / 2, s, s);
            ctx.setTransform(base);
          }
        }
        ctx.globalAlpha = 1;
        // Сугроб растёт незаметно для глаза: трёх перерисовок в секунду хватает.
        if (cap && dirty && (!moving || now - drawnAt > 330)) drawCap(now);
      },
      /** Сколько снега лежит (0…1) — для проверок. */
      share: () => (cap ? cap.share() : 0),
      flakes: () => flakes,
    };
  }

  return { create, makeFlake, makeCap, windAt, cornerDrop, CAP_MAX, MAX_FLAKES };
});
