'use strict';

/**
 * Кот-суммаризатор: «спутник помнит сессию».
 *
 * Когда запрос к модели занимает больше порога (по умолчанию 70%) бюджета
 * контекста, старая часть активной истории сжимается в структурированное
 * резюме отдельным тихим запросом к модели. Резюме встаёт первым сообщением
 * активной истории, старые сообщения из неё убираются.
 *
 * Журнал сессии при этом НЕ меняется: в него дописывается только запись
 * { kind: 'summary', summary: {...} }. Сообщения остаются все, и при открытии
 * чата последнее резюме применяется заново (applyToHistory).
 *
 * Здесь только чистые функции и сам запрос. Когда звать и как применять —
 * решает агент (agent.js: maybeSummarize, applySummary).
 */

const I18N = require('../i18n/i18n');
const { estimateTokens, estimateMessagesTokens } = require('./providers');
const { closeOrphanToolUses } = require('./context');

const DEFAULT_THRESHOLD = 70; // % бюджета контекста
const THRESHOLD_MIN = 30;
const THRESHOLD_MAX = 95;
// Сколько бюджета оставить «живым» хвостом после сжатия: последние ходы
// модель видит дословно, а не в пересказе.
const KEEP_SHARE = 0.25;
// Меньше этой доли бюджета в старой части — сжимать не стоит.
const MIN_OLD_SHARE = 0.05;
// То же для /compact: человек попросил сам, но пересказ пары реплик длиннее их самих.
const MIN_OLD_MANUAL = 500; // токенов
// Вывод одного инструмента во входе суммаризатора: длиннее — режется по
// строкам, с закрытием блока кода (clipPreservingFormat).
const RESULT_MAX_CHARS = 12000;
const TIMEOUT_MS = 90000;
// /compact: человек ждёт и может нажать «Стоп», а локальная модель читает длинную историю минутами.
const MANUAL_TIMEOUT_MS = 300000;
const FENCE = String.fromCharCode(96).repeat(3); // ограда блока кода Markdown
const isFence = (line) => (line.trimStart().startsWith(FENCE) || line.trimStart().startsWith('~~~'));

/**
 * Разделы резюме. Модель пишет заголовки-маркеры (### TASK …) — они не
 * зависят от языка, поэтому разбор надёжен. Человеку и модели в истории
 * показываются переведённые заголовки; разбор понимает и их (правка в окне).
 */
const SECTIONS = [
  { key: 'task', marker: 'TASK', label: 'Задача' },
  { key: 'done', marker: 'DONE', label: 'Что сделано' },
  { key: 'files', marker: 'FILES', label: 'Какие файлы тронуты' },
  { key: 'decisions', marker: 'DECISIONS', label: 'Решения и почему' },
  { key: 'todo', marker: 'TODO', label: 'Что осталось' },
];

/** Порог в процентах из настроек: число 30–95, иначе 70. */
function thresholdOf(config) {
  const n = Number(config?.summarizeThreshold);
  if (!Number.isFinite(n) || n < THRESHOLD_MIN || n > THRESHOLD_MAX) return DEFAULT_THRESHOLD;
  return Math.round(n);
}

const isUserText = (m) => m?.role === 'user' && (m.blocks || []).some((b) => b.type === 'text') && !(m.blocks || []).some((b) => b.type === 'tool_result');

/**
 * Можно ли сжимать сейчас. Возвращает { ok: true } или { ok: false, reason }.
 *  - empty   — история пуста (или в ней одно резюме);
 *  - busy    — идёт поток ответа;
 *  - orphan  — есть вызов инструмента без результата (ход не завершён);
 *  - below   — запрос ещё не дорос до порога.
 */
function shouldSummarize({ messages, busy, usedTokens, budget, threshold = DEFAULT_THRESHOLD }) {
  const real = (messages || []).filter((m) => !m.summary);
  if (!real.length) return { ok: false, reason: 'empty' };
  if (busy) return { ok: false, reason: 'busy' };
  if (closeOrphanToolUses(messages) !== messages) return { ok: false, reason: 'orphan' };
  if (!budget || usedTokens < (budget * threshold) / 100) return { ok: false, reason: 'below' };
  return { ok: true };
}

/**
 * Точка сжатия: индекс k, сообщения [start, k) уходят в резюме, с k остаются.
 * k — всегда начало хода пользователя (его текст, не результаты инструментов),
 * поэтому пара «вызов — результат» никогда не рвётся. Берётся самая ранняя
 * такая точка, после которой хвост влезает в keepTokens; если даже последний
 * ход больше — последний ход пользователя (текущий разговор сохраняется
 * дословно). -1 — сжимать нечего.
 */
function pickCut(messages, { keepTokens }) {
  const start = messages[0]?.summary ? 1 : 0;
  const bounds = [];
  for (let i = start + 1; i < messages.length; i++) if (isUserText(messages[i])) bounds.push(i);
  if (!bounds.length) return -1;
  for (const k of bounds) {
    if (estimateMessagesTokens(messages.slice(k)) <= keepTokens) return k;
  }
  return bounds[bounds.length - 1];
}

/**
 * Обрезать длинный вывод, не ломая формат: только по границе строки; если
 * внутри открыт блок кода — он закрывается; JSON сначала раскладывается по
 * строкам и оборачивается в блок, чтобы обрезка не дала «полуобъект» без
 * пометки. Сами строки кода не пересказываются и не режутся посередине.
 */
function clipPreservingFormat(text, maxChars = RESULT_MAX_CHARS) {
  let s = String(text ?? '');
  if (s.length <= maxChars) return s;
  const trimmed = s.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      s = FENCE + 'json\n' + JSON.stringify(JSON.parse(trimmed), null, 1) + '\n' + FENCE;
    } catch {
      // не JSON — режем как текст
    }
  }
  const lines = s.split('\n');
  const kept = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length + 1 > maxChars && kept.length) break;
    kept.push(line);
    size += line.length + 1;
  }
  const omitted = lines.length - kept.length;
  if (!omitted) return s;
  const fences = kept.filter(isFence).length;
  if (fences % 2) kept.push(FENCE);
  kept.push(`[… ${omitted} lines omitted …]`);
  return kept.join('\n');
}

/** Старая часть истории — текстом для суммаризатора. Код и выводы — дословно. */
function transcript(messages) {
  const names = new Map();
  const out = [];
  for (const m of messages) {
    for (const b of m.blocks || []) {
      if (m.summary && b.type === 'text') out.push(`PREVIOUS SUMMARY:\n${b.text}`);
      else if (b.type === 'text') out.push(`${m.role === 'user' ? 'USER' : 'ASSISTANT'}:\n${b.text}`);
      else if (b.type === 'tool_use') {
        names.set(b.id, b.name);
        out.push(`TOOL CALL ${b.name} ${JSON.stringify(b.input || {})}`);
      } else if (b.type === 'tool_result') {
        const head = `TOOL RESULT ${names.get(b.id) || ''}${b.is_error ? ' (error)' : ''}:`;
        out.push(`${head}\n${clipPreservingFormat(b.content)}`);
      }
    }
  }
  return out.join('\n\n');
}

/** Запрос к модели: системный промпт и одно сообщение пользователя. Без инструментов. */
function buildRequest({ messages, plan, lang }) {
  const t = (ru, vars) => I18N.t(lang, ru, vars);
  const system = [
    t('Ты сжимаешь раннюю часть рабочей сессии агента в резюме. Резюме заменит эти сообщения, поэтому в нём должно остаться всё, что нужно для продолжения работы.'),
    t('Ответь ровно пятью разделами с такими заголовками, в этом порядке, без текста до и после:'),
    SECTIONS.map((s) => `### ${s.marker}`).join('\n'),
    t('TASK — задача пользователя. DONE — что уже сделано. FILES — какие файлы прочитаны, созданы или изменены (пути). DECISIONS — какие решения приняты и почему. TODO — что осталось.'),
    t('Фрагменты кода, команды, пути и сообщения об ошибках переноси дословно в блоках кода Markdown, не пересказывай. Если в разделе нечего писать — поставь «—».'),
    t('Пиши на языке пользователя. Не выдумывай того, чего нет в сообщениях.'),
  ].join('\n');
  let text = transcript(messages);
  if (plan) text = `CURRENT PLAN:\n${plan}\n\n${text}`;
  return { system, messages: [{ role: 'user', blocks: [{ type: 'text', text }] }] };
}

const norm = (s) => s.toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();

/** Какой раздел начинает строка-заголовок: маркер или переведённое имя на любом языке. */
function sectionOfHeading(line) {
  const m = line.match(/^\s*#{1,6}\s*(.+?)\s*:?\s*$/) || line.match(/^\s*\*\*(.+?)\*\*\s*:?\s*$/);
  if (!m) return null;
  const h = norm(m[1]);
  for (const s of SECTIONS) {
    if (h === norm(s.marker)) return s.key;
    for (const lang of I18N.LANGS) if (h === norm(I18N.t(lang, s.label))) return s.key;
  }
  return null;
}

/**
 * Разобрать резюме на разделы. Все пять обязательны — иначе null (ответ
 * модели не по формату считается сбоем). Строки внутри разделов, включая
 * блоки кода, остаются как есть; заголовок внутри блока кода — не заголовок.
 */
function parseSummary(text) {
  const out = {};
  let cur = null;
  let fence = false;
  for (const line of String(text ?? '').split('\n')) {
    if (isFence(line)) fence = !fence;
    const key = fence ? null : sectionOfHeading(line);
    if (key && !(key in out)) {
      cur = key;
      out[key] = [];
      continue;
    }
    if (cur) out[cur].push(line);
  }
  for (const s of SECTIONS) {
    if (!(s.key in out)) return null;
    out[s.key] = out[s.key].join('\n').trim() || '—';
  }
  return out;
}

/** Текст резюме для истории и панели: переведённые заголовки разделов. */
function renderSummary(sections, lang) {
  return SECTIONS.map((s) => `### ${I18N.t(lang, s.label)}\n${sections[s.key] || '—'}`).join('\n\n');
}

/** Сообщение с резюме: первое в активной истории, с явной меткой. */
function summaryMessage(summary, lang) {
  const label = I18N.t(lang, '[Резюме ранней части сессии: {n} сообщений сжато, полные сообщения сохранены в журнале]', { n: summary.covered });
  return { role: 'user', summary: true, blocks: [{ type: 'text', text: `${label}\n\n${renderSummary(summary.sections, lang)}` }] };
}

/**
 * Активная история по журналу: последнее резюме вместо первых covered
 * сообщений. Без резюме или с неверным covered — журнал как есть.
 */
function applyToHistory(messages, summary, lang) {
  if (!summary?.sections || !Number.isInteger(summary.covered) || summary.covered <= 0 || summary.covered > messages.length) return messages.slice();
  return [summaryMessage(summary, lang), ...messages.slice(summary.covered)];
}

/**
 * Бесплатный ли маршрут фонового запроса: локальная модель, модель с
 * суффиксом «:free» (OpenRouter) или профиль, помеченный free.
 */
function isFreeRoute(config) {
  if (config?.free === true) return true;
  if (/:free$/i.test(String(config?.model || ''))) return true;
  try {
    return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(config?.baseUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * Тихий запрос: ни onText, ни инструментов — в чат ничего не идёт. Таймаут
 * свой; ошибка (429, таймаут, ответ не по формату) пробрасывается вызывающему,
 * который решает «пропустить и повторить позже».
 */
async function summarize({ runTurn, config, messages, plan, lang, timeoutMs = TIMEOUT_MS, signal }) {
  const req = buildRequest({ messages, plan, lang });
  const timeout = AbortSignal.timeout(timeoutMs);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await runTurn({ config: { ...config, maxTokens: Math.min(config.maxTokens || 4096, 4096) }, system: req.system, messages: req.messages, tools: [], signal: sig });
  const text = (res.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const sections = parseSummary(text);
  if (!sections) {
    const e = new Error('summary format');
    e.code = 'FORMAT';
    throw e;
  }
  return { sections, usage: res.usage || null, model: config.model };
}

module.exports = {
  DEFAULT_THRESHOLD, KEEP_SHARE, MIN_OLD_SHARE, MIN_OLD_MANUAL, TIMEOUT_MS, MANUAL_TIMEOUT_MS, SECTIONS, RESULT_MAX_CHARS,
  thresholdOf, shouldSummarize, pickCut, clipPreservingFormat, transcript, buildRequest,
  parseSummary, renderSummary, summaryMessage, applyToHistory, isFreeRoute, summarize, estimateTokens,
};
