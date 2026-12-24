'use strict';

/**
 * Звуки уведомлений. Свои, синтезируются на месте (Web Audio), файлов нет.
 * События: ready — ответ готов, ask — агент ждёт решения, update — вышла новая версия, remind — напоминание.
 * Стиль у каждого события выбирается отдельно:
 *   cat   — кот: «мр-мяу», «мя-у?», мурлыканье с искрами;
 *   drop  — капля: мягкий «бульк», самый тихий;
 *   wood  — дерево: короткие ноты маримбы;
 *   demon — демон: тёмные колокольчики с эхом.
 * Рисунок общий: готов — вниз, к покою; вопрос — вверх, без ответа; версия — лесенка вверх;
 * напоминание — один и тот же зов дважды.
 *
 * «Голос» кота — пилообразная волна через два резонанса (рот открывается и закрывается).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sounds = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KINDS = ['ready', 'ask', 'update', 'remind'];
  const STYLES = ['cat', 'drop', 'wood', 'demon'];

  /** Кривая параметра: [[секунда, значение], …]. */
  function curve(param, t0, points) {
    param.setValueAtTime(points[0][1], t0 + points[0][0]);
    for (const [t, v] of points.slice(1)) param.exponentialRampToValueAtTime(v, t0 + t);
  }

  /** Мяу: pitch — высота, mouth — первый резонанс, loud — громкость; trill — дрожь «мр-р», Гц. */
  function meow(ctx, out, t0, { pitch, mouth, loud, trill = 0 }) {
    const end = t0 + loud.at(-1)[0] + 0.05;
    const voice = ctx.createOscillator();
    voice.type = 'sawtooth';
    curve(voice.frequency, t0, pitch);
    const gain = ctx.createGain();
    curve(gain.gain, t0, loud);
    for (const [k, level, q] of [[1, 1, 5], [2.4, 0.45, 8]]) {
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = q;
      curve(f.frequency, t0, mouth.map(([t, v]) => [t, v * k]));
      const g = ctx.createGain();
      g.gain.value = level;
      voice.connect(f).connect(g).connect(gain);
    }
    let tail = gain;
    if (trill) {
      tail = ctx.createGain();
      tail.gain.value = 0.55;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = trill;
      const depth = ctx.createGain();
      depth.gain.value = 0.45;
      lfo.connect(depth).connect(tail.gain);
      lfo.start(t0);
      lfo.stop(end);
      gain.connect(tail);
    }
    tail.connect(out);
    voice.start(t0);
    voice.stop(end);
  }

  /** Искра: мягкая нота с быстрым затуханием. */
  function spark(ctx, out, t0, freq, level = 0.22) {
    for (const [k, part] of [[1, 1], [3, 0.18]]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = freq * k;
      const g = ctx.createGain();
      curve(g.gain, t0, [[0, 0.001], [0.012, level * part], [0.4, 0.001]]);
      o.connect(g).connect(out);
      o.start(t0);
      o.stop(t0 + 0.45);
    }
  }

  /** Капля: чистый тон, который быстро подскакивает вверх. */
  function drop(ctx, out, t0, freq) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    curve(o.frequency, t0, [[0, freq], [0.09, freq * 1.7]]);
    curve(g.gain, t0, [[0, 0.001], [0.015, 0.2], [0.2, 0.001]]);
    o.connect(g).connect(out);
    o.start(t0);
    o.stop(t0 + 0.25);
  }

  /** Маримба: тон и короткий призвук двумя октавами выше — стук палочки. */
  function wood(ctx, out, t0, freq) {
    for (const [k, level, len] of [[1, 0.34, 0.4], [4, 0.09, 0.09]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq * k;
      curve(g.gain, t0, [[0, 0.001], [0.006, level], [len, 0.001]]);
      o.connect(g).connect(out);
      o.start(t0);
      o.stop(t0 + len + 0.05);
    }
  }

  /** Тёмный колокол: частотная модуляция с нестройным призвуком, тише повторяется эхом. */
  function bell(ctx, out, t0, freq) {
    for (const [late, level] of [[0, 0.26], [0.19, 0.08]]) {
      const t = t0 + late;
      const o = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const depth = ctx.createGain();
      const g = ctx.createGain();
      o.frequency.value = freq;
      mod.frequency.value = freq * 1.41;
      curve(depth.gain, t, [[0, freq * 2.2], [0.35, freq * 0.05]]);
      curve(g.gain, t, [[0, 0.001], [0.01, level], [0.5, 0.001]]);
      mod.connect(depth).connect(o.frequency);
      o.connect(g).connect(out);
      for (const x of [o, mod]) {
        x.start(t);
        x.stop(t + 0.55);
      }
    }
  }

  /** Мелодия: ноты одним инструментом через равные промежутки. */
  const tune = (note, step, freqs) => (ctx, out, t) => freqs.forEach((f, i) => note(ctx, out, t + i * step, f));

  const CAT = {
    ready(ctx, out, t) {
      meow(ctx, out, t, { pitch: [[0, 330], [0.16, 560]], mouth: [[0, 600], [0.16, 900]], loud: [[0, 0.001], [0.03, 0.5], [0.16, 0.001]], trill: 28 });
      meow(ctx, out, t + 0.2, { pitch: [[0, 560], [0.09, 760], [0.42, 430]], mouth: [[0, 650], [0.12, 1500], [0.42, 700]], loud: [[0, 0.001], [0.05, 0.75], [0.22, 0.5], [0.42, 0.001]] });
    },
    ask(ctx, out, t) {
      meow(ctx, out, t, { pitch: [[0, 470], [0.14, 520]], mouth: [[0, 700], [0.07, 1300], [0.14, 900]], loud: [[0, 0.001], [0.03, 0.6], [0.14, 0.001]] });
      meow(ctx, out, t + 0.24, { pitch: [[0, 520], [0.14, 600], [0.38, 1050]], mouth: [[0, 700], [0.14, 1500], [0.38, 1900]], loud: [[0, 0.001], [0.05, 0.75], [0.28, 0.55], [0.38, 0.001]] });
    },
    update(ctx, out, t) {
      meow(ctx, out, t, { pitch: [[0, 95], [0.55, 120]], mouth: [[0, 380], [0.55, 520]], loud: [[0, 0.001], [0.1, 0.9], [0.4, 0.7], [0.55, 0.001]], trill: 24 });
      [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, i) => spark(ctx, out, t + 0.32 + i * 0.085, f));
    },
  };

  CAT.remind = (ctx, out, t) => {
    for (const late of [0, 0.5]) {
      spark(ctx, out, t + late, 1046.5, 0.16);
      meow(ctx, out, t + late, { pitch: [[0, 520], [0.1, 780], [0.32, 560]], mouth: [[0, 700], [0.1, 1600], [0.32, 800]], loud: [[0, 0.001], [0.04, 0.75], [0.2, 0.5], [0.32, 0.001]] });
    }
  };

  const RECIPES = {
    cat: CAT,
    drop: {
      ready: tune(drop, 0.13, [520, 390]),
      ask: tune(drop, 0.16, [390, 620]),
      update: tune(drop, 0.11, [350, 440, 560]),
      remind: tune(drop, 0.2, [560, 420, 560, 420]),
    },
    wood: {
      ready: tune(wood, 0.13, [659.25, 523.25]),
      ask: tune(wood, 0.15, [523.25, 783.99]),
      update: tune(wood, 0.1, [523.25, 659.25, 783.99, 1046.5]),
      remind: tune(wood, 0.19, [783.99, 659.25, 783.99, 659.25]),
    },
    demon: {
      ready: tune(bell, 0.15, [329.63, 220]),
      ask: tune(bell, 0.17, [293.66, 415.3]), // тритон: повисает вопросом
      update: tune(bell, 0.11, [220, 261.63, 311.13, 440]),
      remind: tune(bell, 0.22, [440, 311.13, 440, 311.13]),
    },
  };

  /** Собрать звук в контексте: обычном или OfflineAudioContext (тест). */
  function build(ctx, kind, style, t0 = ctx.currentTime + 0.03) {
    const limiter = ctx.createDynamicsCompressor(); // наложение нот не хрипит
    const master = ctx.createGain();
    master.gain.value = 1.1;
    master.connect(limiter).connect(ctx.destination);
    RECIPES[style][kind](ctx, master, t0);
  }

  let current = null;
  async function play(kind, style = 'cat') {
    if (!KINDS.includes(kind) || !STYLES.includes(style)) return;
    current?.close().catch(() => {}); // новый звук обрывает прежний
    const ctx = (current = new AudioContext());
    build(ctx, kind, style);
    await new Promise((r) => setTimeout(r, 1500));
    if (current === ctx) current = null;
    if (ctx.state !== 'closed') await ctx.close();
  }

  return { KINDS, STYLES, build, play };
});
