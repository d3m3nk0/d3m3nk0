'use strict';

/** «Настройки → Память и скиллы». Сохраняется своими кнопками, сразу. $, el, tr, showInfo — из app.js. */

const LEARN_FIELDS = { user: $('learn-user'), notes: $('learn-notes') };
let learnLoaded = { user: '', notes: '' }; // что лежит в файлах: отличие — несохранённая правка
let learnLimits = { user: 0, notes: 0 };

function setLearnState(text, kind = '') {
  $('learn-state').textContent = text;
  $('learn-state').className = `pane-note ${kind}`;
}

function countLearn() {
  for (const [key, field] of Object.entries(LEARN_FIELDS)) {
    const n = field.value.trim().length;
    const out = $(`learn-${key}-n`);
    out.textContent = `${n} / ${learnLimits[key]}`;
    out.classList.toggle('over', n > learnLimits[key]);
  }
}

function renderSkills(list) {
  const box = $('skill-list');
  box.replaceChildren();
  if (!list.length) box.append(el('div', 'pane-note', tr('Пока нет: агент сохранит первый после сложной задачи.')));
  for (const s of list) {
    const row = el('div', 'plugin');
    const text = el('div', 'plugin-text');
    const sub = el('div', 'plugin-sub', s.description);
    sub.title = s.description;
    text.append(el('div', 'plugin-name', s.name), sub);
    const view = el('button', 'ghost', tr('Посмотреть'));
    view.type = 'button';
    view.onclick = async () => {
      const res = await window.d3.readSkill(s.name);
      if (!res.ok) return setLearnState(res.error, 'err');
      showInfo(s.name, [], s.description);
      $('info-body').append(el('pre', 'skill-text', res.text));
    };
    const del = el('button', 'ghost icon-btn', '✕');
    del.type = 'button';
    del.title = tr('Убрать в Корзину');
    del.setAttribute('aria-label', tr('Убрать скилл {name} в Корзину', { name: s.name }));
    del.onclick = () => changeLearn(window.d3.deleteSkill(s.name), tr('Скилл перемещён в Корзину'), { keepText: true });
    row.append(text, view, del);
    box.append(row);
  }
}

/** keepText — не трогать поля: в них может быть несохранённая правка. */
function renderLearn(view, { keepText = false } = {}) {
  $('learn-agent').textContent = view.shared ? tr('«{name}» работает с памятью главного агента: правка видна обоим.', { name: agentName() }) : tr('Память агента «{name}». Скиллы общие для всех агентов.', { name: agentName() });
  const others = currentConfig.agents.filter((a) => !a.shared && a.id !== view.agent && !(view.shared && a.id === 'main'));
  $('learn-from').replaceChildren(new Option(tr('Добавить память…'), ''), ...others.map((a) => new Option(tr('от агента «{name}»', { name: a.name || mainName() }), a.id)), new Option(tr('из файла…'), 'file'));
  learnLimits = view.limits;
  $('learn-on').checked = view.enabled;
  learnLoaded = { user: view.user, notes: view.notes };
  if (!keepText) for (const key of Object.keys(LEARN_FIELDS)) LEARN_FIELDS[key].value = view[key];
  countLearn();
  renderSkills(view.skills);
  renderDirty();
}

async function refreshLearn() {
  setLearnState('');
  renderLearn(await window.d3.learn());
}

async function changeLearn(promise, done, opts) {
  const res = await promise;
  if (res.ok) renderLearn(res, opts);
  setLearnState(res.ok ? done : res.error, res.ok ? 'ok' : 'err');
  return res;
}

for (const field of Object.values(LEARN_FIELDS)) field.addEventListener('input', countLearn);
const saveLearnFields = () => window.d3.saveLearn({ user: LEARN_FIELDS.user.value, notes: LEARN_FIELDS.notes.value });
/** Поля памяти с несохранённой правкой. */
const typedLearn = () => Object.keys(LEARN_FIELDS).filter((key) => LEARN_FIELDS[key].value.trim() !== learnLoaded[key].trim()).map((key) => LEARN_FIELDS[key].id);

/** Общая кнопка «Сохранить» внизу: правка памяти не должна пропасть. Нет правки — null. */
async function saveTypedLearn() {
  if (!typedLearn().length) return null;
  return changeLearn(saveLearnFields(), tr('Память сохранена'));
}
$('learn-save').onclick = () => changeLearn(saveLearnFields(), tr('Память сохранена'));
$('learn-hermes').onclick = async () => {
  // Сначала — несохранённая правка в полях: перенос перечитает файлы.
  if ((await saveTypedLearn())?.ok === false) return;
  await changeLearn(window.d3.learnFromHermes(), tr('Память Hermes добавлена. Проверьте и поправьте, если нужно'));
};
// Копия чужой памяти дописывается к этой без повторов; источник не меняется.
$('learn-from').onchange = async (e) => {
  const from = e.target.value;
  e.target.value = '';
  if (!from || (await saveTypedLearn())?.ok === false) return;
  const res = await window.d3.importLearn(from);
  if (!res.canceled) await changeLearn(res, tr('Память добавлена'));
};
$('learn-on').onchange = async (e) => {
  const on = e.target.checked;
  const res = await changeLearn(window.d3.enableLearn(on), on ? tr('Память включена') : tr('Память выключена'), { keepText: true });
  if (!res.ok) e.target.checked = !on;
};
$('learn-folder').onclick = () => window.d3.openPlace('memory');
$('skill-folder').onclick = () => window.d3.openPlace('skills');
