'use strict';
const { tr } = require('../i18n/i18n');

/**
 * Онлайн-озвучка: Azure Speech (официальный сервис Microsoft) с ключом пользователя.
 * Текст ответа уходит в сеть, поэтому вызывается, только когда такой голос выбран
 * в настройках. Ключ и регион — config.voice, в окно ключ не возвращается.
 */

const VOICES = [
  { id: 'ru-RU-SvetlanaNeural', name: 'Svetlana (ru)' },
  { id: 'ru-RU-DmitryNeural', name: 'Dmitry (ru)' },
  { id: 'ru-RU-DariyaNeural', name: 'Dariya (ru)' },
  { id: 'en-US-JennyNeural', name: 'Jenny (en)' },
  { id: 'fr-FR-DeniseNeural', name: 'Denise (fr)' },
];
const REGION = /^[a-z0-9]{2,40}$/; // часть имени сервера: ключ не должен уйти на другой адрес
const SAMPLE_RATE = 24000;
const MAX_TEXT = 1000;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** Текст в SSML; управляющие символы в XML недопустимы. */
const escapeXml = (s) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, ' ').replace(/[&<>"']/g, (c) => ESC[c]);

function httpError(status) {
  if (status === 401 || status === 403) return tr('Azure: сервер не принял ключ. Проверьте ключ и регион');
  if (status === 429) return tr('Azure: исчерпан лимит запросов');
  return tr('Azure: сервер ответил {status}', { status });
}

/** Прочитать кусок текста. Возвращает { samples: Float32Array, sampleRate }. */
async function say({ key, region, id, text, rate = 1, timeoutMs = 7000, fetchImpl = fetch }) {
  if (!VOICES.some((v) => v.id === id)) throw new Error(tr('Неизвестный голос'));
  if (!key || !REGION.test(region || '')) throw new Error(tr('Azure: задайте ключ и регион в Настройках → Голос'));
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) throw new Error(tr('Нечего читать'));
  const lang = id.slice(0, 5);
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}"><voice name="${id}"><prosody rate="${Number(rate) || 1}">${escapeXml(text)}</prosody></voice></speak>`;
  let res;
  let pcm;
  try {
    res = await fetchImpl(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'raw-24khz-16bit-mono-pcm',
        'User-Agent': 'tts-client', // заголовок обязателен
      },
      body: ssml,
      redirect: 'error', // ключ — только на указанный адрес
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) pcm = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error(tr(e.name === 'TimeoutError' ? 'Azure: сервер не ответил вовремя' : 'Azure: нет связи с сервером'));
  }
  if (!res.ok) throw new Error(httpError(res.status));
  if (pcm.length < 2) throw new Error(tr('Azure: сервер не прислал звук'));
  const samples = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return { samples, sampleRate: SAMPLE_RATE };
}

module.exports = { VOICES, REGION, say };
