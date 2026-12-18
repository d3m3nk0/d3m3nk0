'use strict';
const { tr } = require('../i18n/i18n');

/**
 * Локальная нейронная озвучка: голоса Piper через sherpa-onnx, только процессор —
 * видеокарта остаётся модели. Текст ответа не покидает компьютер.
 *
 * Голоса в репозитории не лежат: пользователь скачивает их кнопкой в
 * «Настройки → Голос» в <D3M3NK0_HOME>/voices. Архив сверяется с sha256 отсюда.
 * Синтез идёт в отдельном процессе (tts-worker.js): окно не замирает, сбой
 * движка не роняет d3m3nk0, а память освобождается, когда голос долго молчит.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fork, execFile } = require('node:child_process');
const { HOME } = require('./config');
const { childEnv } = require('./child-env');

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/';
const VOICES = {
  irina: { name: 'Irina', bytes: 67153308, sha256: '1fc0f54e5e084fe287c07909f2f6e0ba6d857864cf800e3ab80286a4e8233008' },
  dmitri: { name: 'Dmitri', bytes: 67188551, sha256: 'c86d0803737de13d441923ff3b3f309482fab8d7af3ec85949942809eb9a3660' },
  // Данные этого голоса — CC BY-NC-SA 4.0: только некоммерческое использование.
  ruslan: { name: 'Ruslan', bytes: 67210684, sha256: '0690b1cad01f86e8db9ba988af24898bdc1af774e23cb2e46b9c730269b6fd83' },
};
const VOICES_DIR = path.join(HOME, 'voices');
const MAX_TEXT = 1000; // окно присылает куски до 220 символов
const IDLE_MS = 5 * 60000;
const REPLY_MS = 30000;

const modelName = (id) => `ru_RU-${id}-medium.onnx`;

function voiceOf(id, voices = VOICES) {
  if (typeof id !== 'string' || !Object.hasOwn(voices, id)) throw new Error(tr('Неизвестный голос'));
  return voices[id];
}

const isInstalled = (id, dir = VOICES_DIR) => fs.existsSync(path.join(dir, id, modelName(id)));

/** Список для окна: id, имя, размер загрузки, скачан ли. */
function listVoices(dir = VOICES_DIR) {
  return Object.entries(VOICES).map(([id, v]) => ({ id, name: v.name, mb: Math.round(v.bytes / 1048576), installed: isInstalled(id, dir) }));
}

/** tar из Windows понимает bzip2; первый попавшийся в PATH (Git) может не понять. */
const tarProgram = () => (process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

function unpack(archive, dest) {
  return new Promise((resolve, reject) => {
    execFile(tarProgram(), ['-xjf', archive, '-C', dest, '--strip-components=1'], { windowsHide: true, env: childEnv(), timeout: 120000 }, (e) =>
      e ? reject(new Error(tr('Голос не распаковался'))) : resolve()
    );
  });
}

/**
 * Скачать голос. Файл с чужой суммой не распаковывается, а папка голоса
 * появляется только целиком: обрыв на середине не оставит «скачанный» голос.
 */
async function installVoice(id, { onProgress = () => {}, dir = VOICES_DIR, voices = VOICES, fetchImpl = fetch, timeoutMs = 15 * 60000 } = {}) {
  const voice = voiceOf(id, voices);
  if (isInstalled(id, dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(dir, '.tmp-'));
  try {
    const archive = path.join(tmp, 'voice.tar.bz2');
    const hash = crypto.createHash('sha256');
    const out = await fs.promises.open(archive, 'wx');
    let done = 0;
    try {
      const res = await fetchImpl(`${RELEASE}vits-piper-ru_RU-${id}-medium.tar.bz2`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      for await (const part of res.body) {
        done += part.length;
        if (done > voice.bytes) break; // длиннее ожидаемого — сумма всё равно не сойдётся
        hash.update(part);
        await out.writeFile(part);
        onProgress(done / voice.bytes);
      }
    } catch {
      throw new Error(tr('Голос не скачался: проверьте интернет и повторите'));
    } finally {
      await out.close();
    }
    if (done !== voice.bytes || hash.digest('hex') !== voice.sha256) throw new Error(tr('Скачанный голос не совпал с ожидаемым файлом, он удалён'));
    const ready = path.join(tmp, 'voice');
    fs.mkdirSync(ready);
    await unpack(archive, ready);
    if (!fs.existsSync(path.join(ready, modelName(id)))) throw new Error(tr('Голос не распаковался'));
    fs.rmSync(path.join(dir, id), { recursive: true, force: true }); // остаток без модели
    fs.renameSync(ready, path.join(dir, id));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Синтез в отдельном процессе: say() → { samples, sampleRate }, stop() — закрыть процесс. */
class Speaker {
  constructor({ dir = VOICES_DIR, worker = path.join(__dirname, 'tts-worker.js'), idleMs = IDLE_MS, replyMs = REPLY_MS } = {}) {
    Object.assign(this, { dir, worker, idleMs, replyMs, child: null, waiting: new Map(), seq: 0, idle: null });
  }

  start() {
    if (this.child) return this.child;
    const child = fork(this.worker, [], {
      env: childEnv({ extra: { ELECTRON_RUN_AS_NODE: '1' } }),
      execArgv: [],
      serialization: 'advanced', // звук — Float32Array, без JSON
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    const gone = () => this.child === child && this.stop();
    child.on('message', ({ seq, error, samples, sampleRate }) => {
      const job = this.waiting.get(seq);
      if (!job) return;
      this.settle(seq);
      if (error) job.reject(new Error(tr('Нейронный голос не сработал')));
      else job.resolve({ samples, sampleRate });
    });
    child.on('error', gone);
    child.on('exit', gone);
    this.child = child;
    return child;
  }

  settle(seq) {
    clearTimeout(this.waiting.get(seq)?.timer);
    this.waiting.delete(seq);
    clearTimeout(this.idle);
    if (!this.waiting.size) this.idle = setTimeout(() => this.stop(), this.idleMs).unref();
  }

  async say(id, text, rate = 1) {
    voiceOf(id);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) throw new Error(tr('Нечего читать'));
    if (!isInstalled(id, this.dir)) throw new Error(tr('Голос не скачан: Настройки → Голос'));
    const child = this.start();
    clearTimeout(this.idle);
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stop(), this.replyMs); // завис — закрываем, следующий запрос поднимет новый
      this.waiting.set(seq, { resolve, reject, timer });
      child.send({ seq, dir: path.join(this.dir, id), model: modelName(id), text, rate }, (e) => e && this.child === child && this.stop());
    });
  }

  stop() {
    const { child } = this;
    this.child = null;
    clearTimeout(this.idle);
    for (const job of this.waiting.values()) {
      clearTimeout(job.timer);
      job.reject(new Error(tr('Нейронный голос не сработал')));
    }
    this.waiting.clear();
    child?.kill();
  }
}

module.exports = { VOICES, VOICES_DIR, listVoices, isInstalled, installVoice, Speaker };
