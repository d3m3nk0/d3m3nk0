'use strict';

/**
 * Стартовый экран: логотип-кот и анимированный фон за пустым чатом.
 *
 * Фон — звёздное небо: медленно плывущие мерцающие точки, близкие соединены
 * едва заметными линиями, изредка пролетает падающая звезда. Цвет — негатив
 * темы: белый на тёмной, тёмный на светлой. Рисуется, только пока виден
 * стартовый экран и окно не свёрнуто; при «уменьшении движения» в Windows —
 * один неподвижный кадр. Зимой (data-winter, look.js) вместо звёзд идёт снег: snow.js.
 */
(function () {
  /** Копия кота из шаблона: cat-logo — классический, cat-live — живой (цвет — currentColor). */
  function catLogo(className, template = 'cat-logo') {
    const svg = document.getElementById(template).content.firstElementChild.cloneNode(true);
    if (className) svg.classList.add(className);
    // Отступы разметки внутри <svg> — лишний текст рядом с «d3m3nk0» в названии.
    for (const n of [...svg.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
    return svg;
  }

  const DOTS_PER_PX = 1 / 14000; // плотность: ~70 точек на окно 1000×1000
  const LINK = 120; // до какого расстояния точки соединяются линией, px

  function startBackground(canvas, capBox, field) {
    const ctx = canvas.getContext('2d');
    const root = document.documentElement;
    const snow = window.Snow.create(canvas, capBox, field);
    const winter = () => 'winter' in root.dataset;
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
        dots.push({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.18, vy: (Math.random() - 0.5) * 0.18, r: 0.8 + Math.random() * 1.4, tw: 700 + Math.random() * 1600, ph: Math.random() * 6.3 });
      }
      dots.length = want;
      snow.resize(w, h);
    }

    // Падающие звёзды: редкие, по диагонали сверху, со светящимся хвостом.
    let meteors = [];
    let nextMeteor = 0;
    let last = 0;

    function spawnMeteor(now) {
      const fromLeft = Math.random() < 0.5;
      const angle = (fromLeft ? 1 : -1) * (0.45 + Math.random() * 0.35); // от вертикали, рад
      const speed = 0.55 + Math.random() * 0.4; // px за мс
      meteors.push({
        x: Math.random() * w,
        y: -20 + Math.random() * h * 0.35,
        vx: Math.sin(angle) * speed,
        vy: Math.cos(angle) * speed,
        tail: 90 + Math.random() * 110,
        born: now,
        life: 900 + Math.random() * 700, // мс до полного угасания
      });
      nextMeteor = now + 2200 + Math.random() * 4800;
    }

    function frame(now = performance.now()) {
      const moving = !still.matches;
      const next = () => {
        if (running && moving && !document.hidden) raf = requestAnimationFrame(frame);
        else {
          raf = 0;
          last = 0;
        }
      };
      if (winter()) {
        // На мониторе 144 Гц снегу хватает и половины кадров.
        if (moving && last && now - last < 12) return next();
        const dt = last ? Math.min(now - last, 50) : 16;
        last = now;
        ctx.clearRect(0, 0, w, h);
        snow.draw(ctx, w, h, dt, now, moving);
        return next();
      }
      // Негатив темы: белое на тёмной, тёмное на светлой (--strong).
      const ink = getComputedStyle(document.documentElement).getPropertyValue('--strong').trim() || '#ffffff';
      ctx.fillStyle = ink;
      const hex = /^#([0-9a-f]{6})$/i.exec(ctx.fillStyle);
      const n = hex ? parseInt(hex[1], 16) : 0xffffff;
      const clear = `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, 0)`;
      const dt = last ? Math.min(now - last, 50) : 16;
      last = now;
      ctx.clearRect(0, 0, w, h);
      for (const d of dots) {
        if (moving) {
          d.x += d.vx * dt / 16;
          d.y += d.vy * dt / 16;
          if (d.x < -10) d.x = w + 10;
          if (d.x > w + 10) d.x = -10;
          if (d.y < -10) d.y = h + 10;
          if (d.y > h + 10) d.y = -10;
        }
      }
      ctx.strokeStyle = ink;
      ctx.lineWidth = 0.6;
      for (let i = 0; i < dots.length; i++) {
        for (let j = i + 1; j < dots.length; j++) {
          const dist = Math.hypot(dots[i].x - dots[j].x, dots[i].y - dots[j].y);
          if (dist > LINK) continue;
          ctx.globalAlpha = 0.12 * (1 - dist / LINK);
          ctx.beginPath();
          ctx.moveTo(dots[i].x, dots[i].y);
          ctx.lineTo(dots[j].x, dots[j].y);
          ctx.stroke();
        }
      }
      ctx.fillStyle = ink;
      for (const d of dots) {
        // Мерцание: у каждой звезды свой период и фаза.
        ctx.globalAlpha = moving ? 0.22 + 0.2 * (0.5 + 0.5 * Math.sin(now / d.tw + d.ph)) : 0.32;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (moving) {
        if (!nextMeteor) nextMeteor = now + 800 + Math.random() * 1500;
        if (now >= nextMeteor) spawnMeteor(now);
        ctx.lineCap = 'round';
        meteors = meteors.filter((m) => {
          const age = (now - m.born) / m.life;
          if (age >= 1) return false;
          m.x += m.vx * dt;
          m.y += m.vy * dt;
          const fade = age < 0.15 ? age / 0.15 : 1 - (age - 0.15) / 0.85;
          const len = Math.hypot(m.vx, m.vy);
          const tx = m.x - (m.vx / len) * m.tail;
          const ty = m.y - (m.vy / len) * m.tail;
          const grad = ctx.createLinearGradient(m.x, m.y, tx, ty);
          grad.addColorStop(0, ink);
          grad.addColorStop(1, clear); // тот же цвет с нулевой альфой: хвост не сереет
          ctx.globalAlpha = 0.75 * fade;
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(m.x, m.y);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.fillStyle = ink;
          ctx.globalAlpha = 0.9 * fade;
          ctx.beginPath();
          ctx.arc(m.x, m.y, 1.7, 0, Math.PI * 2);
          ctx.fill();
          return true;
        });
      }
      ctx.globalAlpha = 1;
      return next();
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
    // Сугроб виден, только пока идёт снег. Неподвижный кадр сам не обновится — перерисовать.
    const sync = () => {
      capBox.hidden = !running || !winter();
      kick();
    };
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-winter', 'data-theme'] });

    return {
      start() {
        if (running) return;
        running = true;
        resize();
        sync();
      },
      stop() {
        running = false;
        cancelAnimationFrame(raf);
        raf = 0;
        last = 0;
        capBox.hidden = true;
      },
      snow,
    };
  }

  /*
   * Контурные иконки в одном стиле с котом: линия currentColor, скруглённые углы.
   * Текущая папка закрашивается целиком — тот же «негатив», что у кота: белая
   * на тёмной теме, чёрная на светлой (класс .solid, см. style.css).
   */
  const FOLDER = 'M3.5 7.2c0-.9.7-1.7 1.7-1.7h3.9c.5 0 .9.2 1.2.5l1.4 1.5h7.1c.9 0 1.7.8 1.7 1.7v8.4c0 .9-.8 1.7-1.7 1.7H5.2c-1 0-1.7-.8-1.7-1.7z';
  const ICONS = {
    folder: [FOLDER, 'M3.5 10h17'],
    'folder-open': ['M3.5 16.8V7.2c0-.9.7-1.7 1.7-1.7h3.9c.5 0 .9.2 1.2.5l1.4 1.5h6.3c.9 0 1.7.8 1.7 1.7v1.3', 'M3.5 16.8l2.2-5.4c.3-.6.9-1 1.5-1h13.1c.6 0 1 .6.8 1.2l-2.1 5.6c-.3.7-.9 1.1-1.6 1.1H5.1c-.9 0-1.6-.7-1.6-1.5z'],
    'folder-plus': [FOLDER, 'M12 10.8v5.4M9.3 13.5h5.4'],
    chat: ['M5.2 5h13.6c1 0 1.7.8 1.7 1.7v8.1c0 1-.8 1.7-1.7 1.7H12l-4.3 3.1v-3.1H5.2c-1 0-1.7-.8-1.7-1.7V6.7c0-.9.8-1.7 1.7-1.7z'],
    'chat-plus': ['M5.2 5h13.6c1 0 1.7.8 1.7 1.7v8.1c0 1-.8 1.7-1.7 1.7H12l-4.3 3.1v-3.1H5.2c-1 0-1.7-.8-1.7-1.7V6.7c0-.9.8-1.7 1.7-1.7z', 'M12 8v5.5M9.2 10.8h5.6'],
    search: ['M10.8 4.5c3.5 0 6.3 2.8 6.3 6.3s-2.8 6.3-6.3 6.3-6.3-2.8-6.3-6.3 2.8-6.3 6.3-6.3z', 'M15.4 15.4l4.3 4.3'],
    panel: ['M5.2 5h13.6c1 0 1.7.8 1.7 1.7v10.6c0 1-.8 1.7-1.7 1.7H5.2c-1 0-1.7-.8-1.7-1.7V6.7c0-.9.8-1.7 1.7-1.7z', 'M9.3 5v14'],
    shield: ['M12 3.5l7 2.7v5.1c0 4.3-2.9 7.6-7 9.2-4.1-1.6-7-4.9-7-9.2V6.2z', 'M9 12l2 2 4-4'],
    edit: ['M12 3.5l7 2.7v5.1c0 4.3-2.9 7.6-7 9.2-4.1-1.6-7-4.9-7-9.2V6.2z', 'M9.5 14.5l.4-1.8 3.6-3.6 1.4 1.4-3.6 3.6z'],
    warn: ['M12 4l8.5 15H3.5z', 'M12 10v4.2M12 16.8v.1'],
    copy: ['M10.2 8.5h8.1c.9 0 1.7.8 1.7 1.7v8.1c0 .9-.8 1.7-1.7 1.7h-8.1c-.9 0-1.7-.8-1.7-1.7v-8.1c0-.9.8-1.7 1.7-1.7z', 'M5.6 15.5c-.9 0-1.6-.7-1.6-1.6V5.7C4 4.8 4.8 4 5.7 4h8.2c.9 0 1.6.7 1.6 1.6'],
    mic: ['M12 3.8c1.5 0 2.7 1.2 2.7 2.7v5c0 1.5-1.2 2.7-2.7 2.7s-2.7-1.2-2.7-2.7v-5c0-1.5 1.2-2.7 2.7-2.7z', 'M6.3 11.2c0 3.2 2.5 5.7 5.7 5.7s5.7-2.5 5.7-5.7M12 16.9v3.3'],
    talk: ['M3.8 10.2v3.6M7.9 7.2v9.6M12 4.5v15M16.1 7.2v9.6M20.2 10.2v3.6'],
    speaker: ['M4 9.8h3.2L12 5.6v12.8l-4.8-4.2H4z', 'M15.3 9.2c1.6 1.6 1.6 4 0 5.6M17.8 6.8c3 3 3 7.4 0 10.4'],
    square: ['M7 7h10v10H7z'],
    user: ['M12 4.5a3.7 3.7 0 1 1 0 7.4 3.7 3.7 0 0 1 0-7.4z', 'M4.8 19.5c.7-3.3 3.6-5.2 7.2-5.2s6.5 1.9 7.2 5.2'],
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    cross: ['M6.5 6.5l11 11M17.5 6.5l-11 11'],
    library: ['M4.5 5h3.4v14H4.5zM10.2 5h3.4v14h-3.4z', 'M16 6.2l3-.8 3 12.6-3 .8z'],
    book: ['M12 6.6C10.2 5.3 7.6 4.8 4 5v13c3.6-.2 6.2.3 8 1.6 1.8-1.3 4.4-1.8 8-1.6V5c-3.6-.2-6.2.3-8 1.6z', 'M12 6.6v13'],
    plug: ['M7 9.5h10v2.6c0 2.8-2.2 5-5 5s-5-2.2-5-5z', 'M9.3 9.5V5M14.7 9.5V5M12 17.1V21'],
    chip: ['M7 7h10v10H7z', 'M9.8 7V3.8M14.2 7V3.8M9.8 20.2V17M14.2 20.2V17M7 9.8H3.8M7 14.2H3.8M20.2 9.8H17M20.2 14.2H17'],
    palette: ['M12 4c-4.6 0-8.2 3.5-8.2 8s3.6 8 8.2 8c1.2 0 1.9-.8 1.9-1.7 0-1.2-1-1.5-1-2.6 0-.9.7-1.5 1.7-1.5h2.2c1.9 0 3.4-1.5 3.4-3.4C20.2 6.9 16.5 4 12 4z', 'M8 11.5v.1M10.8 8v.1M15 8.3v.1'],
    gauge: ['M4.5 18a8.5 8.5 0 1 1 15 0z', 'M12 14.5l3.5-4.5'],
    gear: ['M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z', 'M12 3.5v2.7M12 17.8v2.7M3.5 12h2.7M17.8 12h2.7M6 6l1.9 1.9M16.1 16.1L18 18M18 6l-1.9 1.9M7.9 16.1L6 18'],
    help: ['M12 3.8a8.2 8.2 0 1 1 0 16.4 8.2 8.2 0 0 1 0-16.4z', 'M9.6 9.8a2.4 2.4 0 1 1 3.6 2.1c-.8.4-1.2.9-1.2 1.7M12 16.4v.1'],
    download: ['M12 4v10.5M7.6 10.4l4.4 4.4 4.4-4.4', 'M4.5 19.5h15'],
    info: ['M12 3.8a8.2 8.2 0 1 1 0 16.4 8.2 8.2 0 0 1 0-16.4z', 'M12 11v5.2M12 7.9v.1'],
    link: ['M10 14a3.6 3.6 0 0 0 5.2.3l3-3a3.6 3.6 0 0 0-5.1-5.1l-1.2 1.2', 'M14 10a3.6 3.6 0 0 0-5.2-.3l-3 3a3.6 3.6 0 0 0 5.1 5.1l1.2-1.2'],
    paw: ['M12 11.5c2.6 0 5 2.4 5 4.9 0 1.7-1.2 2.6-2.6 2.6-1 0-1.6-.4-2.4-.4s-1.4.4-2.4.4C8.2 19 7 18.1 7 16.4c0-2.5 2.4-4.9 5-4.9z', 'M9.3 5.5v2.2M14.7 5.5v2.2M5.4 9.7v1.8M18.6 9.7v1.8'],
    server: ['M5.7 4.5h12.6c.7 0 1.2.5 1.2 1.2v4c0 .7-.5 1.2-1.2 1.2H5.7c-.7 0-1.2-.5-1.2-1.2v-4c0-.7.5-1.2 1.2-1.2z', 'M5.7 13.1h12.6c.7 0 1.2.5 1.2 1.2v4c0 .7-.5 1.2-1.2 1.2H5.7c-.7 0-1.2-.5-1.2-1.2v-4c0-.7.5-1.2 1.2-1.2z', 'M7.8 7.7v.1', 'M11 7.7v.1', 'M7.8 16.3v.1', 'M11 16.3v.1'],
    terminal: ['M5.2 5h13.6c1 0 1.7.8 1.7 1.7v10.6c0 1-.8 1.7-1.7 1.7H5.2c-1 0-1.7-.8-1.7-1.7V6.7c0-.9.8-1.7 1.7-1.7z', 'M7.5 9.3l2.8 2.7-2.8 2.7M12.5 15h4'],
    retry: ['M18.4 8.2A7.5 7.5 0 1 0 19.5 12', 'M19 4.2v4.3h-4.3'],
    sun: ['M12 7.8a4.2 4.2 0 1 1 0 8.4 4.2 4.2 0 0 1 0-8.4z', 'M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4'],
    tasks: ['M4 6.8l1.5 1.5 2.7-2.9M4 15.4l1.5 1.5 2.7-2.9', 'M11.5 7H20M11.5 15.6H20'],
    trash: ['M5 7h14M9.5 7V4.8h5V7M7 7l.8 12.2h8.4L17 7', 'M10.3 10.5v5.4M13.7 10.5v5.4'],
    pencil: ['M4.5 19.5l1-4.2L16.2 4.6l3.2 3.2L8.7 18.5z', 'M13.8 7l3.2 3.2'],
  };

  function icon(name, className) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('ico');
    if (className) svg.classList.add(className);
    (ICONS[name] || ICONS.folder).forEach((d, i) => {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      if (i === 0) p.classList.add('ico-body'); // её и закрашивает .solid
      svg.append(p);
    });
    return svg;
  }

  /**
   * Переход между разделами: части раздела въезжают и проявляются волной.
   * from — откуда: 1 справа (вглубь), -1 слева (назад). Сам раздел стоит на месте
   * и обрезает выезжающее (style.css): иначе на миг появлялась бы прокрутка вбок.
   */
  function slideIn(node, from) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    [...node.children].forEach((part, i) => {
      part.animate([{ opacity: 0, transform: `translateX(${from * 44}px)` }, { opacity: 1, transform: 'none' }], {
        duration: 320, delay: 30 * Math.min(i, 8), easing: 'cubic-bezier(.2, .8, .25, 1)', fill: 'backwards',
      });
    });
  }

  window.StartScreen = { catLogo, startBackground, icon, slideIn };
})();
