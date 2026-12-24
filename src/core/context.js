'use strict';

/**
 * Что из истории реально уходит в модель.
 *
 * Замер (scripts/session-tokens.js) показал: ~93% токенов длинной сессии —
 * результаты инструментов. Поэтому перед отправкой старые результаты
 * обрезаются, а журнал сессии и this.messages агента остаются полными.
 *
 * Правило одно на агента и на скрипт замера — оно живёт только здесь.
 */

const { estimateTokens, imageTokens } = require('./providers');

const HEAD_TOKENS = 200; // сколько оставить с начала результата
const TAIL_TOKENS = 100; // и с конца: там бывают итоги, ошибки, последние строки

/**
 * Обрезать текст результата, если он длиннее limit токенов:
 * начало + пометка + конец. Короткий текст возвращается как есть.
 */
function truncateToolResult(text, limit) {
  const s = String(text ?? '');
  const tokens = estimateTokens(s);
  if (!limit || tokens <= Math.max(limit, HEAD_TOKENS + TAIL_TOKENS)) return s;
  // Ширина символа в токенах зависит от языка, поэтому берём её из той же
  // оценки, а не из жёсткого «4»: иначе для кириллицы «200 токенов» начала
  // весили бы вдвое больше, чем предполагает limit.
  const charsPerToken = s.length / tokens;
  const headEnd = Math.round(HEAD_TOKENS * charsPerToken);
  const tailStart = s.length - Math.round(TAIL_TOKENS * charsPerToken);
  const cut = estimateTokens(s.slice(headEnd, tailStart));
  // Пометка явно говорит, что пропущена середина, а конец настоящий: прежний
  // текст «обрезано: ещё N» модель читала как обрыв вывода в конце.
  return `${s.slice(0, headEnd)}\n[…пропущено ~${cut} токенов из середины вывода; ниже приведён его конец…]\n${s.slice(tailStart)}`;
}

/** Индекс последнего сообщения пользователя с текстом (а не с результатами инструментов). */
function lastUserTurnIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && (m.blocks || []).some((b) => b.type === 'text')) return i;
  }
  return -1;
}

/**
 * Копия истории для отправки в модель. Результаты инструментов прошлых ходов
 * (до последнего сообщения пользователя) обрезаются; всё, что получено в
 * текущем ходе, уходит целиком — иначе модель не смогла бы прочитать
 * только что запрошенный файл. Исходный массив не меняется.
 *
 * Картинки (view_image) из прошлых ходов не отправляются вовсе — даже при
 * limit 0: иначе каждая открытая картинка ехала бы в каждом запросе. Вместо
 * неё модель видит пометку и может открыть картинку снова.
 *
 * maxImageTokens — сколько места картинкам текущего хода: страницы скана,
 * открытые одна за другой, иначе заняли бы всё окно локальной модели. Остаются
 * самые новые (последняя — всегда), вместо остальных — пометка.
 */
function prepareForRequest(messages, limit, { maxImageTokens = Infinity } = {}) {
  messages = closeOrphanToolUses(messages).map(withTime);
  const boundary = lastUserTurnIndex(messages);
  const crowded = crowdedImages(messages, boundary, maxImageTokens);
  return messages.map((m, i) => {
    if (i >= boundary && m.role === 'user' && (m.blocks || []).some((b) => crowded.has(b))) {
      return {
        ...m,
        blocks: m.blocks.map((b) => (crowded.has(b)
          ? { ...b, image: { ...b.image, data: undefined }, content: `${b.content || ''}\n${crowdedImageNote(b.image.path)}` }
          : b)),
      };
    }
    if (i >= boundary || m.role !== 'user') return m;
    let changed = false;
    const blocks = (m.blocks || []).map((b) => {
      if (b.type !== 'tool_result') return b;
      let next = b;
      if (b.image?.data) {
        next = {
          ...b,
          image: { ...b.image, data: undefined },
          content: `${b.content || ''}\n${pastImageNote(b.image.path)}`,
        };
      }
      if (limit) {
        const content = truncateToolResult(next.content, limit);
        if (content !== next.content) next = { ...next, content };
      }
      if (next !== b) changed = true;
      return next;
    });
    return changed ? { ...m, blocks } : m;
  });
}

/**
 * Время отправки — в начало сообщения пользователя. Так модель знает текущие дату и час и в
 * долгом чате, а уже отправленная часть запроса не меняется: кэш сервера модели остаётся в силе
 * (дата в системном промпте сбрасывала бы его целиком).
 */
function withTime(m) {
  const i = m?.role === 'user' && typeof m.time === 'string' ? (m.blocks || []).findIndex((b) => b.type === 'text' && !b.note) : -1;
  if (i < 0) return m;
  return { ...m, blocks: m.blocks.map((b, n) => (n === i ? { ...b, text: `[${m.time}]\n${b.text}` } : b)) };
}

const ORPHAN_RESULT = '[результата нет: вызов прерван — приложение закрылось или ход был остановлен до ответа инструмента]';

/**
 * У каждого tool_use должен быть tool_result в следующем сообщении, иначе
 * Anthropic и OpenAI-совместимые API отвечают 400 на КАЖДЫЙ следующий запрос,
 * и сессия становится мёртвой. Так бывает, если окно закрыли (или агента
 * пересобрали сменой настроек) посреди выполнения инструментов: в журнале
 * остался вызов без результата. Недостающие результаты добавляются в копию
 * истории как ошибка с пояснением; журнал и исходный массив не меняются.
 */
function closeOrphanToolUses(messages) {
  let out = null; // копия создаётся только при первой починке
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role !== 'assistant') continue;
    const ids = (m.blocks || []).filter((b) => b.type === 'tool_use').map((b) => b.id);
    if (!ids.length) continue;
    const next = messages[i + 1];
    const nextIsUser = next?.role === 'user';
    const have = new Set(nextIsUser ? (next.blocks || []).filter((b) => b.type === 'tool_result').map((b) => b.id) : []);
    const missing = ids.filter((id) => !have.has(id));
    if (!missing.length) continue;
    if (!out) out = messages.slice();
    const filler = missing.map((id) => ({ type: 'tool_result', id, content: ORPHAN_RESULT, is_error: true }));
    if (nextIsUser) {
      // Результаты — первыми в сообщении (так требует Anthropic), текст пользователя — после.
      const blocks = next.blocks || [];
      const results = blocks.filter((b) => b.type === 'tool_result');
      const rest = blocks.filter((b) => b.type !== 'tool_result');
      out[i + 1 + (out.length - messages.length)] = { ...next, blocks: [...results, ...filler, ...rest] };
    } else {
      out.splice(i + 1 + (out.length - messages.length), 0, { role: 'user', blocks: filler });
    }
  }
  return out || messages;
}

/** Картинки текущего хода, которым не хватило места: старые уступают новым. */
function crowdedImages(messages, boundary, maxTokens) {
  const out = new Set();
  let used = 0;
  for (let i = messages.length - 1; i >= Math.max(0, boundary); i--) {
    for (const b of [...(messages[i].blocks || [])].reverse()) {
      if (b.type !== 'tool_result' || !b.image?.data) continue;
      const tokens = imageTokens(b.image);
      if (used && used + tokens > maxTokens) out.add(b);
      else used += tokens;
    }
  }
  return out;
}

function crowdedImageNote(p) {
  return `[картинка ${p} убрана из запроса: вместе с более новыми она не помещается в контекст; нужна снова — вызови view_image]`;
}

function pastImageNote(p) {
  return `[картинка ${p} была показана в прошлом ходе; чтобы посмотреть снова — вызови view_image]`;
}

/** Токены схем инструментов (встроенные + MCP), которые уходят в каждый запрос. */
function toolSchemaTokens(schemas) {
  return estimateTokens(JSON.stringify(schemas || []));
}

module.exports = { truncateToolResult, prepareForRequest, closeOrphanToolUses, ORPHAN_RESULT, lastUserTurnIndex, toolSchemaTokens, pastImageNote, HEAD_TOKENS, TAIL_TOKENS };
