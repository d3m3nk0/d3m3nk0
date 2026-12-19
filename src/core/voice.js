'use strict';
const { tr } = require('../i18n/i18n');

/**
 * Голосовой ввод: запись с микрофона → текст через Whisper на серверах Groq
 * (или другом OpenAI-совместимом адресе /audio/transcriptions).
 *
 * Настройки — config.voice. Ключ в окно не уходит (publicVoice), запись на диск
 * не пишется: байты приходят из окна и сразу отправляются на распознавание.
 * Озвучка ответов: src/renderer/voice.js, локальные голоса — tts.js, онлайн — azure-tts.js.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { REGION } = require('./azure-tts');

const DEFAULTS = {
  apiKey: '',
  baseUrl: 'https://api.groq.com/openai/v1',
  model: 'whisper-large-v3-turbo',
  autoSend: false, // распознанное сразу отправляется агенту
  speak: false, // готовый ответ озвучивается сам
  // Голос Windows, 'neural:<id>' (tts.js) или 'azure:<id>' (azure-tts.js); '' — голос Windows по языку окна
  voiceName: '',
  azureKey: '',
  azureRegion: '', // например westeurope
  rate: 1,
  pauseMs: 1800, // разговор без рук: столько тишины после речи — фраза закончена
};
const MAX_BYTES = 24 * 1048576; // у Groq предел 25 МБ на файл
const MIME_EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/wav': 'wav' };

const voiceConfig = (config) => ({ ...DEFAULTS, ...(config?.voice || {}) });

/** Настройки для окна: без ключа, только признак, что он есть. */
function publicVoice(config) {
  const { apiKey, azureKey, ...rest } = voiceConfig(config);
  return { ...rest, hasKey: !!apiKey, hasAzureKey: !!azureKey };
}

/** Новые настройки голоса из правки окна. Неизвестные поля отбрасываются, ключ '' — удалить. */
function mergeVoice(config, patch = {}) {
  const next = voiceConfig(config);
  if (typeof patch.apiKey === 'string') {
    const key = patch.apiKey.trim();
    // Ключ идёт в HTTP-заголовок: пробел или перенос строки внутри — ошибка вставки.
    if (/[^\x21-\x7e]/.test(key)) throw new Error(tr('Ключ распознавания: лишние символы внутри'));
    next.apiKey = key;
  }
  if (typeof patch.azureKey === 'string') {
    const key = patch.azureKey.trim();
    if (/[^\x21-\x7e]/.test(key)) throw new Error(tr('Ключ Azure: лишние символы внутри'));
    // На странице ресурса рядом с ключами — номер подписки (GUID); ключ бывает только без дефисов.
    if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) throw new Error(tr('Это номер подписки Azure, а не ключ. Ключ — в строке «CLÉ 1» (KEY 1), без дефисов'));
    next.azureKey = key;
  }
  if (typeof patch.azureRegion === 'string') {
    const region = patch.azureRegion.replace(/\s+/g, '').toLowerCase(); // «West Europe» → westeurope
    if (region && !REGION.test(region)) throw new Error(tr('Регион Azure: только буквы и цифры, например westeurope'));
    next.azureRegion = region;
  }
  for (const k of ['autoSend', 'speak']) if (typeof patch[k] === 'boolean') next[k] = patch[k];
  if (typeof patch.voiceName === 'string') next.voiceName = patch.voiceName.slice(0, 200);
  if ('rate' in patch) next.rate = Math.min(2, Math.max(0.5, Number(patch.rate) || 1));
  if ('pauseMs' in patch) next.pauseMs = Math.min(6000, Math.max(800, Math.round(Number(patch.pauseMs)) || DEFAULTS.pauseMs));
  return next;
}

/**
 * Ключ Groq из настроек Hermes Agent (<папка Hermes>/.env, GROQ_API_KEY).
 * Вызывается только по кнопке пользователя. Нет файла или ключа — null.
 */
function hermesGroqKey({ env = process.env, home = os.homedir() } = {}) {
  const dirs = [env.HERMES_HOME, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'hermes'), path.join(home, '.hermes')].filter(Boolean);
  for (const dir of dirs) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    } catch {
      continue;
    }
    const m = text.match(/^\s*(?:export\s+)?GROQ_API_KEY\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#]*))/m);
    const key = m && (m[1] ?? m[2] ?? m[3]).trim();
    if (key) return key;
  }
  return null;
}

/** Понятная причина отказа сервера. Тело ответа не показываем: в нём бывают чужие данные. */
function httpError(status) {
  if (status === 401 || status === 403) return tr('Распознавание: сервер не принял ключ. Проверьте его в Настройках → Голос');
  if (status === 413) return tr('Запись слишком длинная');
  if (status === 429) return tr('Распознавание: исчерпан лимит запросов, попробуйте позже');
  return tr('Распознавание не удалось: сервер ответил {status}', { status });
}

/**
 * Распознать запись. Возвращает текст; пустая строка — речи не слышно.
 * speechOnly — без отрезков, которые сама модель считает не речью: на шуме Whisper
 * выдумывает фразы, а в разговоре без рук их никто не проверит перед отправкой.
 */
async function transcribe({ config, data, mime, speechOnly = false, language = 'ru', timeoutMs = 60000, fetchImpl = fetch }) {
  const voice = voiceConfig(config);
  if (!voice.apiKey) throw new Error(tr('Для голосового ввода нужен ключ Groq: Настройки → Голос'));
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(0);
  if (!bytes.length) throw new Error(tr('Запись пустая'));
  if (bytes.length > MAX_BYTES) throw new Error(tr('Запись слишком длинная'));
  const type = String(mime || '').split(';')[0];
  const ext = MIME_EXT[type];
  if (!ext) throw new Error(tr('Неизвестный формат записи'));

  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), `speech.${ext}`);
  form.append('model', voice.model);
  form.append('language', language);
  form.append('response_format', speechOnly ? 'verbose_json' : 'json');
  form.append('temperature', '0');
  let res;
  let body;
  try {
    res = await fetchImpl(`${voice.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${voice.apiKey}` },
      body: form,
      redirect: 'error', // ключ и запись — только на указанный адрес
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) body = await res.json();
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error(tr('Распознавание: сервер не ответил вовремя'));
    throw new Error(tr('Распознавание: нет связи с сервером'));
  }
  if (!res.ok) throw new Error(httpError(res.status));
  if (speechOnly && Array.isArray(body?.segments)) {
    return body.segments.filter((s) => !(s.no_speech_prob > 0.6)).map((s) => String(s.text || '').trim()).filter(Boolean).join(' ');
  }
  return String(body?.text || '').trim();
}

module.exports = { DEFAULTS, voiceConfig, publicVoice, mergeVoice, hermesGroqKey, transcribe };
