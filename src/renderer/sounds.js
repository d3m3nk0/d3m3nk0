'use strict';

/**
 * Звуки уведомлений. Свои, синтезируются на месте (Web Audio), файлов нет:
 *   ready  — «мр-мяу»: короткая трель кота и довольное мяуканье вниз — ответ готов;
 *   ask    — «мя-у?»: две ноты вверх, с вопросом — агент ждёт решения;
 *   update — мурлыканье и искры пентатоники вверх — вышла новая версия.
 *
 * «Голос» кота — пилообразная волна через два резонанса (рот открывается и закрывается).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sounds = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KINDS = ['ready', 'ask', 'update'];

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

  const RECIPES = {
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

  /** Собрать звук в контексте: обычном или OfflineAudioContext (тест). */
  function build(ctx, kind, t0 = ctx.currentTime + 0.03) {
    const limiter = ctx.createDynamicsCompressor(); // наложение нот не хрипит
    const master = ctx.createGain();
    master.gain.value = 1.1;
    master.connect(limiter).connect(ctx.destination);
    RECIPES[kind](ctx, master, t0);
  }

  let current = null;
  async function play(kind) {
    if (!KINDS.includes(kind)) return;
    current?.close().catch(() => {}); // новый звук обрывает прежний
    const ctx = (current = new AudioContext());
    build(ctx, kind);
    await new Promise((r) => setTimeout(r, 1500));
    if (current === ctx) current = null;
    if (ctx.state !== 'closed') await ctx.close();
  }

  return { KINDS, build, play };
});
