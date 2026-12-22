'use strict';

/**
 * Что сейчас делает локальный сервер модели — для боковой панели окна.
 *
 * PolyStrata отдаёт всё сама: GET /metrics (JSON). Берём оттуда только числа и имя
 * модели, текста запросов в ответе нет и не нужно. Другие серверы (Ollama, llama.cpp)
 * такого не умеют: про них известно лишь, что они отвечают.
 */

const { endpoint } = require('./providers');
const { localPort } = require('./server-switch');
const { probeProfile } = require('./profiles');

const TIMEOUT_MS = 1500;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const STATES = new Set(['idle', 'reading', 'generating', 'unloaded']);

/** Какой локальный сервер показывать: активного профиля, иначе первого со своим файлом запуска. */
function pickServer(current, profiles) {
  if (localPort(current)) return current;
  return (Array.isArray(profiles) ? profiles : []).find((p) => p?.startCommand && localPort(p)) || null;
}

/** Ответ /metrics → плоский набор чисел; null — это не PolyStrata. */
function parseMetrics(m) {
  const live = m?.live;
  if (!live || !STATES.has(live.state)) return null;
  const hw = m.hardware || {};
  const last = Array.isArray(m.requests) ? m.requests[0] : null;
  const total = num(live.prompt_total) ?? num(live.prompt_tokens);
  const busy = live.state === 'reading' || live.state === 'generating';
  const used = busy ? (total || 0) + (num(live.generated) || 0) : last ? (num(last.prompt_total) || 0) + (num(last.output_tokens) || 0) : null;
  const pair = (a, b) => (num(a) != null && num(b) ? { used: a, total: b } : null);
  return {
    state: live.state,
    model: String(m.engine?.model || ''),
    tokS: num(live.tok_s),
    lastTokS: num(last?.decode_tok_s),
    promptRead: num(live.prompt_read),
    promptTotal: total,
    generated: num(live.generated),
    elapsed: num(live.elapsed_s),
    queued: num(live.queued) || 0,
    context: used == null ? null : pair(used, m.engine?.max_context),
    vram: pair(hw.gpu_mem_used, hw.gpu_mem_total),
    ram: pair(hw.ram_used, hw.ram_total),
    gpu: num(hw.gpu_util),
    temp: num(hw.gpu_temp),
    cpu: num(hw.cpu),
    requests: num(m.totals?.requests),
    output: num(m.totals?.output_tokens),
    speed: (Array.isArray(m.history?.tok_s) ? m.history.tok_s : []).slice(-60).map((v) => num(v) || 0),
  };
}

/**
 * @returns { state, … } state: off — не отвечает, on — отвечает, но о себе не рассказывает,
 *   slow — не успел ответить, иначе — из parseMetrics.
 */
async function readStats(profile, { fetchFn = fetch, probe = probeProfile, timeoutMs = TIMEOUT_MS } = {}) {
  const url = endpoint(profile.baseUrl, '/v1/models').replace(/\/v1\/models$/, '/metrics');
  const headers = { accept: 'application/json' };
  if (profile.apiKey) headers.authorization = `Bearer ${profile.apiKey}`;
  try {
    const res = await fetchFn(url, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (res.ok) {
      try {
        const stats = parseMetrics(JSON.parse(text));
        if (stats) return { ...stats, monitor: new URL('/', url).href };
      } catch {
        // не JSON (метрики Prometheus) — сервер другой
      }
    }
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return { state: 'slow' };
  }
  const r = await probe(profile, { timeoutMs });
  if (r.reachable === false) return { state: 'off' };
  return r.loading ? { state: 'loading' } : { state: 'on' };
}

module.exports = { pickServer, parseMetrics, readStats };
