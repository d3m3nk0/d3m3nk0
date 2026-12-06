'use strict';

/**
 * Стартовый экран: логотип-кот и анимированный фон за пустым чатом.
 *
 * Фон — поле медленно плывущих точек цвета акцента; близкие точки соединены
 * едва заметными линиями. Рисуется, только пока виден стартовый экран и окно
 * не свёрнуто; при «уменьшении движения» в Windows — один неподвижный кадр.
 */
(function () {
  /** Копия логотипа из <template id="cat-logo"> (цвет — currentColor). */
  function catLogo(className) {
    const svg = document.getElementById('cat-logo').content.firstElementChild.cloneNode(true);
    if (className) svg.classList.add(className);
    // Отступы разметки внутри <svg> — лишний текст рядом с «d3m3nk0» в названии.
    for (const n of [...svg.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
    return svg;
  }

  const DOTS_PER_PX = 1 / 14000; // плотность: ~70 точек на окно 1000×1000
  const LINK = 120; // до какого расстояния точки соединяются линией, px

  function startBackground(canvas) {
    const ctx = canvas.getContext('2d');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let dots = [];
    let raf = 0;
    let running = false;
    let w = 0;
    let h = 0;

    function resize() {
      const dpr = window.devicePixelRatio || 1;
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const want = Math.round(w * h * DOTS_PER_PX);
      while (dots.length < want) {
        dots.push({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.18, vy: (Math.random() - 0.5) * 0.18, r: 0.8 + Math.random() * 1.4 });
      }
      dots.length = want;
    }

    function frame() {
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#7aa2f7';
      ctx.clearRect(0, 0, w, h);
      for (const d of dots) {
        if (!still.matches) {
          d.x += d.vx;
          d.y += d.vy;
          if (d.x < -10) d.x = w + 10;
          if (d.x > w + 10) d.x = -10;
          if (d.y < -10) d.y = h + 10;
          if (d.y > h + 10) d.y = -10;
        }
      }
      ctx.strokeStyle = accent;
      ctx.lineWidth = 0.6;
      for (let i = 0; i < dots.length; i++) {
        for (let j = i + 1; j < dots.length; j++) {
          const dx = dots[i].x - dots[j].x;
          const dy = dots[i].y - dots[j].y;
          const dist = Math.hypot(dx, dy);
          if (dist > LINK) continue;
          ctx.globalAlpha = 0.14 * (1 - dist / LINK);
          ctx.beginPath();
          ctx.moveTo(dots[i].x, dots[i].y);
          ctx.lineTo(dots[j].x, dots[j].y);
          ctx.stroke();
        }
      }
      ctx.fillStyle = accent;
      for (const d of dots) {
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (running && !still.matches && !document.hidden) raf = requestAnimationFrame(frame);
      else raf = 0;
    }

    const kick = () => {
      if (running && !raf) raf = requestAnimationFrame(frame);
    };
    window.addEventListener('resize', () => {
      if (!running) return;
      resize();
      kick();
    });
    document.addEventListener('visibilitychange', kick);
    still.addEventListener?.('change', kick);

    return {
      start() {
        if (running) return;
        running = true;
        resize();
        kick();
      },
      stop() {
        running = false;
        cancelAnimationFrame(raf);
        raf = 0;
      },
    };
  }

  window.StartScreen = { catLogo, startBackground };
})();
