'use strict';

/**
 * Процесс синтеза речи (запускает tts.js). Держит в памяти одну модель: Piper
 * загружается около секунды, Vosk — несколько секунд. Движок подключается,
 * только когда понадобился его голос.
 */

const fs = require('node:fs');
const path = require('node:path');

let loaded = null; // { dir, say(text, rate, speaker) → { samples, sampleRate } }

function loadPiper(dir, model) {
  const { OfflineTts } = require('sherpa-onnx-node');
  const vits = { model: path.join(dir, model), tokens: path.join(dir, 'tokens.txt'), dataDir: path.join(dir, 'espeak-ng-data') };
  // Два потока: рядом на том же процессоре может работать сервер модели.
  const tts = new OfflineTts({ model: { vits, numThreads: 2, provider: 'cpu', debug: false }, maxNumSentences: 1 });
  // enableExternalBuffer: false — в Electron внешние буферы запрещены.
  return (text, rate) => tts.generate({ text, sid: 0, speed: rate, enableExternalBuffer: false });
}

/** Vosk TTS: BERT даёт интонацию по смыслу фразы, вторая сеть — звук. */
async function loadVosk(dir, model) {
  const ort = require('onnxruntime-node');
  const { normalize, encode, Dictionary } = require('./vosk-text');
  // 'basic': та же скорость речи, а загрузка на пару секунд короче. Без арены память после длинной фразы возвращается системе.
  const options = { executionProviders: ['cpu'], intraOpNumThreads: 4, graphOptimizationLevel: 'basic', enableCpuMemArena: false };
  const bert = await ort.InferenceSession.create(path.join(dir, 'bert', 'model.onnx'), options);
  // onnxruntime до 1.31.1 включительно зависает, загружая эту сеть в обычном режиме
  // (планировщик памяти), с 'parallel' — грузится. interOpNumThreads: 1 снова вешает.
  const voice = await ort.InferenceSession.create(path.join(dir, model), { ...options, executionMode: 'parallel', interOpNumThreads: 2 });
  const { phoneme_id_map: symbols, inference, audio } = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const vocab = new Map(fs.readFileSync(path.join(dir, 'bert', 'vocab.txt'), 'utf8').split(/\r?\n/).map((w, i) => [w, i]));
  const parts = { symbols, vocab, dictionary: new Dictionary(fs.readFileSync(path.join(dir, 'dictionary'))) };
  const ints = (values, dims) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), dims);

  return async (text, rate, speaker) => {
    const ready = normalize(text);
    const sampleRate = audio.sample_rate;
    if (!/[а-яё]/i.test(ready)) return { samples: new Float32Array(sampleRate / 10), sampleRate }; // одни знаки — тишина
    const { tokens, rows } = encode(ready, parts);
    const shape = [1, tokens.length];
    const { logits } = await bert.run({ input_ids: ints(tokens, shape), attention_mask: ints(tokens.map(() => 1), shape), token_type_ids: ints(tokens.map(() => 0), shape) });
    const width = logits.dims.at(-1);
    const meaning = new Float32Array(width * rows.length);
    rows.forEach(({ token }, at) => {
      for (let i = 0; i < width; i++) meaning[i * rows.length + at] = logits.data[token * width + i];
    });
    const streams = rows[0].ids.flatMap((_, stream) => rows.map(({ ids }) => ids[stream]));
    const { wav } = await voice.run({
      input: ints(streams, [1, rows[0].ids.length, rows.length]),
      input_lengths: ints([rows.length], [1]),
      scales: new ort.Tensor('float32', Float32Array.of(inference.noise_level, 1 / (inference.speech_rate * rate), inference.duration_noise_level), [3]),
      sid: ints([speaker], [1]),
      bert: new ort.Tensor('float32', meaning, [1, width, rows.length]),
    });
    return { samples: Float32Array.from(wav.data, (x) => Math.max(-1, Math.min(1, x))), sampleRate };
  };
}

async function answer({ seq, engine, dir, model, speaker, text, rate }) {
  try {
    if (loaded?.dir !== dir) {
      loaded = null;
      loaded = { dir, say: await (engine === 'vosk' ? loadVosk : loadPiper)(dir, model) };
    }
    const { samples, sampleRate } = await loaded.say(text, rate, speaker);
    process.send({ seq, samples, sampleRate });
  } catch (e) {
    process.send({ seq, error: String(e?.message || e) });
  }
}

let queue = Promise.resolve(); // по одному: две модели в памяти не нужны
process.on('message', (job) => (queue = queue.then(() => answer(job))));
process.on('disconnect', () => process.exit(0));
