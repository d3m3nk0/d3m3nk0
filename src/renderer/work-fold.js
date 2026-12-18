'use strict';

/**
 * Работа агента одной строкой: когда ход закончен, рассуждения, вызовы
 * инструментов и реплики между ними складываются под «Работал 1 мин 3 с ·
 * действий: 7». На виду остаются вопрос и итоговый ответ, клик раскрывает всё.
 *
 * Пока агент работает, шаги видны как обычно. Ход без итогового ответа (сбой,
 * защита от метаний) не складывается: там важен последний шаг. Сообщения
 * окна и ошибки тоже остаются на виду. el() и tr() — из app.js.
 */

/** «45 с», «1 мин 3 с». */
function workTime(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  return sec < 60 ? tr('{n} с', { n: sec }) : tr('{m} мин {s} с', { m: Math.floor(sec / 60), s: sec % 60 });
}

function workLabel({ ms, tools }) {
  const files = new Set(tools.filter((t) => t.classList.contains('ok') && t.dataset.file).map((t) => t.dataset.file));
  const errors = tools.filter((t) => t.classList.contains('err')).length;
  return [
    ms ? tr('Работал {time}', { time: workTime(ms) }) : tr('Ход работы'),
    tr('действий: {n}', { n: tools.length }),
    files.size && tr('изменено файлов: {n}', { n: files.size }),
    errors && tr('ошибок: {n}', { n: errors }),
  ].filter(Boolean).join(' · ');
}

/** Сложить последний ход ленты. ms — сколько он шёл (у истории неизвестно). */
function foldWork(transcript, ms = 0) {
  const nodes = [...transcript.children];
  const turn = nodes.slice(nodes.findLastIndex((n) => n.matches('.msg.user')) + 1);
  const lastTool = turn.findLastIndex((n) => n.matches('.tool'));
  const answer = turn.findLastIndex((n) => n.matches('.msg.assistant'));
  if (lastTool < 0 || answer < lastTool) return null;
  const work = turn.slice(0, answer).filter((n) => n.matches('.tool, .reasoning, .msg.assistant, .msg-tools.assistant'));
  const box = el('details', 'work');
  box.append(el('summary', null, workLabel({ ms, tools: work.filter((n) => n.matches('.tool')) })));
  const body = el('div', 'work-body');
  work[0].before(box);
  body.append(...work);
  box.append(body);
  return box;
}
