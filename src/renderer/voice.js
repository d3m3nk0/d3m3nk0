'use strict';

/**
 * Голос в окне: запись с микрофона и озвучка ответов.
 * Распознавание — в главном процессе (src/core/voice.js). Озвучка — голоса Windows
 * или готовый звук из главного процесса: локальные нейронные (src/core/tts.js) и
 * онлайн Azure (src/core/azure-tts.js) — только с ними текст уходит в сеть.
 *
 * speakable(), chunks(), pickVoice() — чистые функции, их проверяет test/unit.js.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Voice = api;
})(typeof self !== 'undefined' ? self : this, function () {
  /** Markdown ответа → текст для чтения вслух. codeNote — что сказать вместо блока кода. */
  function speakable(markdown, codeNote = '') {
    return String(markdown || '')
      .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|$(?![\s\S]))/gm, `\n${codeNote}\n`)
      .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, '') // черта таблицы и <hr>
      .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row) => row.split('|').map((c) => c.trim()).filter(Boolean).join(', '))
      .replace(/^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+/gm, '')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/(^|[^\p{L}\p{N}])[*_]([^\s*_](?:[^*_\n]*[^\s*_])?)[*_](?![\p{L}\p{N}])/gu, '$1$2')
      .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n\s*/g, '\n')
      .trim();
  }

  /** Куски по предложениям: длинную реплику Chromium обрывает на середине. */
  function chunks(text, max = 220) {
    const out = [];
    for (const line of String(text).split('\n')) {
      let cur = '';
      for (let part of line.match(/[^.!?…;]+[.!?…;]*\s*/g) || (line.trim() ? [line] : [])) {
        while (part.length > max) {
          const cut = part.lastIndexOf(' ', max);
          const at = cut > 0 ? cut : max;
          if (cur) out.push(cur.trim());
          cur = '';
          out.push(part.slice(0, at).trim());
          part = part.slice(at);
        }
        if (cur.length + part.length > max) {
          out.push(cur.trim());
          cur = '';
        }
        cur += part;
      }
      if (cur.trim()) out.push(cur.trim());
    }
    return out.filter(Boolean);
  }

  /** Голос: выбранный в настройках, иначе первый локальный для языка; нет такого — null. */
  function pickVoice(voices, lang, name) {
    const local = voices.filter((v) => v.localService);
    return local.find((v) => v.name === name) || local.find((v) => v.lang.toLowerCase().startsWith(lang)) || null;
  }

  const NEURAL = 'neural:';
  /** id нейронного голоса из настройки voiceName; голос Windows — null. */
  const neuralId = (name) => (String(name || '').startsWith(NEURAL) ? name.slice(NEURAL.length) : null);

  /** Длина куска: Vosk готовит фразу дольше, с короткими кусками он начинает говорить раньше. */
  const partSize = (name) => (String(neuralId(name)).startsWith('vosk-') ? 120 : 220);

  const isOnline = (name) => String(name || '').startsWith('azure:');

  /** Склеить короткие куски: у бесплатного Azure предел — 20 запросов в минуту. */
  function joined(parts, max = 400) {
    const out = [];
    for (const part of parts) {
      const last = out.at(-1);
      if (last !== undefined && last.length + part.length < max) out[out.length - 1] = `${last}\n${part}`;
      else out.push(part);
    }
    return out;
  }

  /* ------------------------------- озвучка ------------------------------- */

  let speaking = null; // { onEnd, ctx } текущего чтения; ctx — когда звук из главного процесса

  function stopSpeaking() {
    const cur = speaking;
    speaking = null;
    if (!cur) return;
    speechSynthesis.cancel();
    cur.ctx?.close().catch(() => {});
    cur.onEnd();
  }

  /**
   * Прочитать вслух. false — нечего читать или нет голоса; onEnd — закончил или остановлен.
   * synth(name, text) → { samples, sampleRate } — звук нейронного или онлайн-голоса.
   * Не вышло — onError(e), остаток дочитывает backup (нейронный голос), затем голос Windows.
   */
  function speak(text, { lang, voiceName, backup = '', rate = 1, synth, onEnd = () => {}, onError = () => {} }) {
    stopSpeaking();
    const parts = chunks(text);
    if (!parts.length) return false;
    const job = { onEnd, keep: [], ctx: null }; // keep: иначе сборщик мусора съедает реплики вместе с их событиями
    if (!neuralId(voiceName) && !isOnline(voiceName)) return speakWindows(parts, job, { lang, voiceName, rate });
    speaking = job;
    const run = (todo, [name, ...next]) => {
      if (!name) {
        if (!speakWindows(todo, job, { lang, rate })) finish(job);
        return;
      }
      playNeural(isOnline(name) ? joined(todo) : chunks(todo.join('\n'), partSize(name)), job, (part) => synth(name, part)).then(
        () => finish(job),
        (e) => {
          if (speaking !== job) return;
          const { error = e, rest = todo } = e;
          onError(error);
          run(chunks(rest.join('\n')), next);
        }
      );
    };
    run(parts, [voiceName, backup].filter(Boolean));
    return true;
  }

  function finish(job) {
    if (speaking !== job) return;
    speaking = null;
    job.ctx?.close().catch(() => {});
    job.onEnd();
  }

  /** Куски звучат встык: следующий готовится, пока читается предыдущий. Сбой → { error, rest }. */
  async function playNeural(parts, job, synth) {
    job.ctx?.close().catch(() => {}); // от голоса, который не справился
    const ctx = new AudioContext();
    job.ctx = ctx;
    const ended = [];
    let at = 0;
    for (let i = 0; i < parts.length; i++) {
      if (i >= 2) await ended[i - 2]; // не больше двух кусков впрок
      if (speaking !== job) return;
      let clip;
      try {
        clip = await synth(parts[i]);
        if (speaking !== job) return;
        const buffer = ctx.createBuffer(1, clip.samples.length, clip.sampleRate);
        buffer.copyToChannel(clip.samples, 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        ended.push(new Promise((r) => (source.onended = r)));
        at = Math.max(at, ctx.currentTime);
        source.start(at);
        at += buffer.duration + 0.12;
      } catch (error) {
        await ended.at(-1);
        throw { error, rest: parts.slice(i) };
      }
    }
    await ended.at(-1);
  }

  function speakWindows(parts, job, { lang, voiceName, rate }) {
    const voice = pickVoice(speechSynthesis.getVoices(), lang, voiceName);
    if (!voice) return false;
    speaking = job;
    const end = () => finish(job);
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = rate;
      u.onerror = end;
      if (i === parts.length - 1) u.onend = end;
      job.keep.push(u);
      speechSynthesis.speak(u);
    });
    return true;
  }

  /* -------------------------------- запись ------------------------------- */

  const MAX_MS = 5 * 60000;
  const QUIET = 0.004; // громче этого (RMS) — звук был; тишину Whisper «слышит» как случайные фразы

  /** Самый громкий отрезок (RMS) среди кусков по size отсчётов. */
  function loudest(samples, size) {
    let max = 0;
    for (let from = 0; from < samples.length; from += size) {
      const to = Math.min(samples.length, from + size);
      let sum = 0;
      for (let i = from; i < to; i++) sum += samples[i] * samples[i];
      max = Math.max(max, Math.sqrt(sum / (to - from)));
    }
    return max;
  }

  /**
   * Тишина ли в записи. Считаем по готовой записи, а не по таймеру индикатора:
   * в свёрнутом окне таймеры идут раз в секунду, и короткая фраза терялась.
   */
  async function isSilent(ctx, bytes) {
    try {
      const audio = await ctx.decodeAudioData(bytes.slice(0)); // slice: decode забирает буфер себе
      return loudest(audio.getChannelData(0), Math.round(audio.sampleRate / 20)) < QUIET;
    } catch {
      return false; // не разобрали — пусть решает сервер
    }
  }

  /**
   * Начать запись. Возвращает { stop(), cancel(), done }: done → { data, mime }
   * или null (отменено или ничего не слышно: тогда { silent: true }).
   */
  async function record({ onLevel = () => {} } = {}) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    let ctx;
    let recorder;
    const release = () => {
      for (const t of stream.getTracks()) t.stop();
      ctx?.close().catch(() => {});
    };
    try {
      ctx = new AudioContext();
      const meter = ctx.createAnalyser();
      meter.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(meter);
      const buf = new Float32Array(meter.fftSize);
      const tick = setInterval(() => {
        meter.getFloatTimeDomainData(buf);
        onLevel(Math.min(1, loudest(buf, buf.length) * 6));
      }, 80);

      const parts = [];
      let cancelled = false;
      recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
      recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
      const stop = () => recorder.state !== 'inactive' && recorder.stop();
      const limit = setTimeout(stop, MAX_MS);
      const done = new Promise((resolve, reject) => {
        recorder.onstop = async () => {
          clearInterval(tick);
          clearTimeout(limit);
          for (const t of stream.getTracks()) t.stop(); // индикатор микрофона гаснет сразу
          try {
            if (cancelled) return resolve(null);
            const bytes = await new Blob(parts).arrayBuffer();
            resolve((await isSilent(ctx, bytes)) ? { silent: true } : { data: new Uint8Array(bytes), mime: 'audio/webm' });
          } catch (e) {
            reject(e);
          } finally {
            release();
          }
        };
      });
      recorder.start();
      return { stop, done, cancel: () => { cancelled = true; stop(); } };
    } catch (e) {
      release();
      throw e;
    }
  }

  return { speakable, chunks, pickVoice, neuralId, partSize, isOnline, joined, loudest, speak, stopSpeaking, record };
});
