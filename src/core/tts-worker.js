'use strict';

/**
 * Процесс синтеза речи (запускает tts.js). Держит в памяти один голос:
 * загрузка занимает около секунды, фраза — доли секунды.
 */

const path = require('node:path');
const { OfflineTts } = require('sherpa-onnx-node');

let loaded = null; // { dir, tts }

function ttsFor(dir, model) {
  if (loaded?.dir === dir) return loaded.tts;
  loaded = null;
  const vits = { model: path.join(dir, model), tokens: path.join(dir, 'tokens.txt'), dataDir: path.join(dir, 'espeak-ng-data') };
  // Два потока: рядом на том же процессоре может работать сервер модели.
  const tts = new OfflineTts({ model: { vits, numThreads: 2, provider: 'cpu', debug: false }, maxNumSentences: 1 });
  loaded = { dir, tts };
  return tts;
}

process.on('message', ({ seq, dir, model, text, rate }) => {
  try {
    // enableExternalBuffer: false — в Electron внешние буферы запрещены.
    const { samples, sampleRate } = ttsFor(dir, model).generate({ text, sid: 0, speed: rate, enableExternalBuffer: false });
    process.send({ seq, samples, sampleRate });
  } catch (e) {
    process.send({ seq, error: String(e?.message || e) });
  }
});
process.on('disconnect', () => process.exit(0));
