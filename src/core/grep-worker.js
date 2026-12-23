'use strict';

/**
 * Поток поиска для grep_search: сверяет строки файла с регулярным выражением.
 *
 * Шаблон пишет модель, и неудачный («(a+)+$») может считаться часами. В главном
 * процессе это замораживало бы окно, а отдельный поток можно оборвать — этим
 * занимается LineMatcher в tools.js. Файлов поток не читает: текст присылают ему.
 */

const { parentPort, workerData } = require('node:worker_threads');

const re = new RegExp(workerData.pattern);

parentPort.on('message', ({ text, max }) => {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length && hits.length < max; i++) {
    if (re.test(lines[i])) hits.push({ line: i + 1, text: lines[i].trim().slice(0, 300) });
  }
  parentPort.postMessage(hits);
});
