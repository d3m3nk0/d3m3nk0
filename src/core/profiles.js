'use strict';
const { tr } = require('../i18n/i18n');

/**
 * Профили провайдеров (Пункт 11): несколько готовых подключений — например,
 * локальная модель (Ollama на localhost) и бесплатный API с ключом — и выбор
 * активного в настройках окна.
 *
 * В config.json:
 *   profiles: [{ id, name, provider, baseUrl, model, apiKey }]
 *   activeProfile: id | null   (null — обычные поля «Модель и ключ»)
 *
 * Профиль НАКЛАДЫВАЕТСЯ поверх обычных настроек (effectiveConfig), а не
 * перетирает их: «Без профиля» возвращает прежнее подключение.
 *
 * Правила:
 *  - названия моделей и провайдеров в коде не зашиты: только то, что ввёл
 *    пользователь, и список моделей, который отдал сам сервер;
 *  - пустой ключ — заголовок Authorization не отправляется (providers.js);
 *  - с активным профилем автопереключения на запасные модели нет;
 *  - ключи в окно не уходят: maskProfiles() заменяет их на hasKey.
 */

const { endpoint } = require('./providers');
const { SETTINGS: CAUTIOUS, isUncensored } = require('./cautious');

const PROVIDERS = new Set(['openai', 'anthropic']);
const NAME_MAX = 60;
const PROBE_TIMEOUT_MS = 5000;

function newId() {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Проверить адрес: только http(s). Возвращает адрес без хвостового «/». */
function checkBaseUrl(raw) {
  const s = String(raw ?? '').trim();
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error(tr('Неверный адрес сервера: «{url}». Пример: http://localhost:11434/v1', { url: s || tr('пусто') }));
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(tr('Адрес сервера должен начинаться с http:// или https:// — сейчас «{url}»', { url: s }));
  }
  return s.replace(/\/+$/, '');
}

/**
 * Привести введённый профиль к виду для config.json. Ошибка — понятным текстом.
 * existing — уже сохранённый профиль с тем же id (для правки).
 */
function normalizeProfile(raw, existing = null) {
  const name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  if (!name) throw new Error(tr('Укажите имя профиля'));
  const provider = String(raw?.provider || 'openai');
  if (!PROVIDERS.has(provider)) throw new Error(tr('Неизвестный тип провайдера: {provider}', { provider }));
  const baseUrl = checkBaseUrl(raw?.baseUrl);
  const model = String(raw?.model ?? '').trim();
  if (!model) throw new Error(tr('Укажите модель (так, как её называет сервер)'));
  const apiKey = String(raw?.apiKey ?? '').trim();
  const { contextBudget, maxResponseTokens } = parseLimits(raw);
  const summarizeThreshold = parseThreshold(raw?.summarizeThreshold);
  const startCommand = checkStartCommand(raw?.startCommand);
  return {
    id: existing?.id || raw?.id || newId(), name, provider, baseUrl, model, apiKey, contextBudget, maxResponseTokens,
    ...(summarizeThreshold != null ? { summarizeThreshold } : {}),
    ...(startCommand ? { startCommand } : {}),
    ...(CAUTIOUS.has(raw?.cautious) ? { cautious: raw.cautious } : {}),
  };
}

/**
 * Файл, который запускает сервер модели (необязательно): полный путь к .bat, .cmd
 * или .exe. Кавычки вокруг пути убираются — их часто копируют вместе с путём.
 */
function checkStartCommand(raw) {
  const file = String(raw ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
  if (!file) return '';
  if (!/^([a-z]:[\\/]|\\\\|\/)/i.test(file)) throw new Error(tr('Запуск сервера: нужен полный путь к файлу, с буквой диска'));
  if (!/\.(bat|cmd|exe)$/i.test(file)) throw new Error(tr('Запуск сервера: подходит файл .bat, .cmd или .exe'));
  return file;
}

// Пределы профиля (необязательны: пусто — берутся из обычных настроек).
// contextBudget — всё окно модели на один запрос: промпт, инструменты, история И
// ответ; maxResponseTokens — сколько из него оставить под ответ.
const BUDGET_MIN = 2000;
const BUDGET_MAX = 2000000;
const RESPONSE_MIN = 256;

function intOrNull(v, label) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[\s_]/g, ''));
  if (!Number.isInteger(n)) throw new Error(tr('{label}: нужно целое число токенов', { label: tr(label) }));
  return n;
}

function parseLimits(raw) {
  const contextBudget = intOrNull(raw?.contextBudget, 'Бюджет контекста');
  const maxResponseTokens = intOrNull(raw?.maxResponseTokens, 'Длина ответа');
  if (contextBudget != null && (contextBudget < BUDGET_MIN || contextBudget > BUDGET_MAX)) {
    throw new Error(tr('Бюджет контекста: от {min} до {max} токенов', { min: BUDGET_MIN, max: BUDGET_MAX }));
  }
  if (maxResponseTokens != null && maxResponseTokens < RESPONSE_MIN) {
    throw new Error(tr('Длина ответа: не меньше {min} токенов', { min: RESPONSE_MIN }));
  }
  if (contextBudget != null && maxResponseTokens != null && maxResponseTokens > contextBudget / 2) {
    throw new Error(tr('Длина ответа больше половины бюджета контекста — на сам запрос почти не останется места'));
  }
  return { contextBudget, maxResponseTokens };
}

/**
 * Порог кота-суммаризатора в профиле: % бюджета контекста, 30–95.
 * Пусто — как в обычных настройках (по умолчанию 70).
 */
function parseThreshold(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace('%', '').trim());
  if (!Number.isInteger(n) || n < 30 || n > 95) throw new Error(tr('Порог сжатия истории: целое число от 30 до 95 (% бюджета)'));
  return n;
}

/**
 * Подключение для фоновых задач (кот-суммаризатор): отдельный профиль, если
 * он выбран в настройках, иначе null — тогда фон идёт моделью сессии.
 */
function backgroundConfigOf(config) {
  const p = config.backgroundProfile ? findProfile(config, config.backgroundProfile) : null;
  if (!p) return null;
  return {
    provider: p.provider, baseUrl: p.baseUrl, model: p.model, apiKey: p.apiKey || '',
    maxTokens: Number.isInteger(p.maxResponseTokens) ? p.maxResponseTokens : config.maxTokens,
    ...(p.free === true ? { free: true } : {}),
    profileName: p.name,
  };
}

function findProfile(config, id) {
  return (Array.isArray(config.profiles) ? config.profiles : []).find((p) => p && p.id === id) || null;
}

/**
 * Настройки, по которым реально идут запросы: активный профиль поверх обычных.
 * С профилем запасных моделей нет — только ручной выбор.
 */
function effectiveConfig(config) {
  const p = config.activeProfile ? findProfile(config, config.activeProfile) : null;
  const backgroundConfig = backgroundConfigOf(config);
  if (!p) return { ...config, cautious: 'auto', activeProfileName: null, backgroundConfig };
  return {
    ...config,
    provider: p.provider,
    baseUrl: p.baseUrl,
    model: p.model,
    apiKey: p.apiKey || '',
    fallbackModels: [],
    // Свои пределы профиля (например, у локальной модели окно маленькое);
    // не заданы — как в обычных настройках.
    contextBudget: Number.isInteger(p.contextBudget) ? p.contextBudget : config.contextBudget,
    maxTokens: Number.isInteger(p.maxResponseTokens) ? p.maxResponseTokens : config.maxTokens,
    summarizeThreshold: Number.isInteger(p.summarizeThreshold) ? p.summarizeThreshold : config.summarizeThreshold,
    // «Осторожный режим» (cautious.js): on, off или auto — по имени модели.
    cautious: CAUTIOUS.has(p.cautious) ? p.cautious : 'auto',
    activeProfileName: p.name,
    backgroundConfig,
  };
}

/** Профиль с другим значением «Осторожного режима»: 'on', 'off' или 'auto' (сам, по имени). */
function withCautious(profiles, id, value) {
  if (value !== 'auto' && !CAUTIOUS.has(value)) throw new Error(tr('Неизвестное значение настройки {field}', { field: 'cautious' }));
  return profiles.map((p) => {
    if (p.id !== id) return p;
    const { cautious, ...rest } = p;
    return value === 'auto' ? rest : { ...rest, cautious: value };
  });
}

/** Профили для окна: без ключей, только признаки «ключ задан» и «модель без отказов». */
function maskProfiles(profiles) {
  return (Array.isArray(profiles) ? profiles : []).map(({ apiKey, ...rest }) => ({ ...rest, hasKey: !!apiKey, ...(isUncensored(rest.model, rest.name) ? { uncensored: true } : {}) }));
}

/**
 * Проверить профиль перед включением: GET <baseUrl>/v1/models.
 *   ok: false — сервер не отвечает, адрес неверный, ключ отклонён, модели нет;
 *   mismatch: true — сервер работает, но с другой моделью (server-switch.js может её сменить);
 *   ok: true, warning — сервер отвечает, но список моделей не отдаёт.
 * Не дольше PROBE_TIMEOUT_MS: выбор профиля не должен вешать окно.
 */
async function probeProfile(profile, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  let url;
  try {
    url = endpoint(checkBaseUrl(profile.baseUrl), '/v1/models');
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const headers = {};
  if (profile.apiKey) {
    if (profile.provider === 'anthropic') {
      headers['x-api-key'] = profile.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else headers.authorization = `Bearer ${profile.apiKey}`;
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  // Таймер живёт до конца чтения тела: сервер, который отдал заголовки и
  // замолчал, иначе вешал бы проверку (и выбор профиля в окне) навсегда.
  try {
    return await probeWith(url, headers, ctl.signal, profile);
  } catch (e) {
    if (ctl.signal.aborted) return { ok: false, timeout: true, error: tr('Сервер {url} не ответил за {sec} с', { url: profile.baseUrl, sec: Math.round(timeoutMs / 1000) }) };
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function probeWith(url, headers, signal, profile) {
  let res;
  try {
    res = await fetch(url, { headers, signal });
  } catch (e) {
    if (signal.aborted) throw e;
    const detail = e.cause?.code || e.cause?.message || e.message;
    const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(profile.baseUrl);
    return {
      ok: false,
      reachable: false, // нет соединения: сервер не запущен (autostart.js может его поднять)
      error: tr('Сервер не отвечает: {url} ({detail})', { url: profile.baseUrl, detail }) + (local ? ` — ${tr('программа модели на этом компьютере запущена?')}` : ''),
    };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, error: tr('Сервер отклонил ключ ({status}) — проверьте ключ в профиле', { status: res.status }) };
  if (res.status === 404 || res.status === 405) {
    res.body?.cancel().catch(() => {}); // тело не нужно: не держим соединение
    return { ok: true, warning: tr('Сервер не отдаёт список моделей — название модели не проверено') };
  }
  if (!res.ok) {
    const error = tr('Сервер ответил {status} на проверку: {text}', { status: res.status, text: (await res.text()).slice(0, 200) });
    return { ok: false, error, ...(res.status === 503 && { loading: true }) }; // 503: сервер занят, llama.cpp отвечает так, пока читает модель
  }
  let ids = [];
  try {
    const data = await res.json();
    ids = (Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [])
      .map((m) => m?.id || m?.name)
      .filter((x) => typeof x === 'string');
  } catch (e) {
    if (signal.aborted) throw e; // тело не дочитано за время проверки — это таймаут, а не «не разобран»
    return { ok: true, warning: tr('Сервер ответил, но список моделей не разобран — название модели не проверено') };
  }
  // Ollama отдаёт «qwen3-8b:latest», а модель так же зовётся просто «qwen3-8b».
  const bare = (id) => String(id).replace(/:latest$/i, '');
  if (ids.length && !ids.some((id) => bare(id) === bare(profile.model))) {
    const shown = ids.slice(0, 10).join(', ') + (ids.length > 10 ? ` ${tr('и ещё {n}', { n: ids.length - 10 })}` : '');
    return { ok: false, mismatch: true, error: tr('Модель «{model}» не найдена на сервере. Есть: {shown}', { model: profile.model, shown }) };
  }
  return { ok: true, models: ids.length };
}

module.exports = { withCautious, parseLimits, parseThreshold, backgroundConfigOf, checkStartCommand, normalizeProfile, effectiveConfig, maskProfiles, probeProfile, findProfile, checkBaseUrl, PROBE_TIMEOUT_MS };
