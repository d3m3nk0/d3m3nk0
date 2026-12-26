'use strict';

/**
 * Характеры: окно агента (имя, характер, память) и раздел в «Настройки → Память и скиллы».
 * Тексты и голоса — src/core/characters.js, агенты — agents.js. $, el, tr, fillVoices, refreshConfig — из app.js.
 */

/* -------------------------------- окно агента ------------------------------- */

const agentDialog = $('agent-dialog');
let agentEdited = null; // id агента в окне; null — новый
let nameTouched = false; // имя ввёл человек: характер его не меняет

function syncAgentDialog() {
  const c = currentConfig.characters.find((x) => x.id === $('agent-field-character').value);
  $('agent-character-text').textContent = c?.text || '';
  $('agent-edit-text').hidden = !c;
  const isMain = agentEdited === 'main';
  $('agent-shared-row').hidden = isMain;
  $('agent-memory-note').textContent = isMain ? tr('Память главного агента остаётся его.')
    : $('agent-field-shared').checked ? tr('Помнит то же, что «{name}», и пишет в ту же память.', { name: mainName() })
    : tr('Своя память, сначала пустая: о вас ничего не знает. Добавить её можно в «Настройки → Память и скиллы».');
  if (!nameTouched) $('agent-field-name').value = c?.name || (agentEdited ? '' : tr('Новый агент'));
}

async function openAgentDialog(id) {
  currentConfig.characters = (await window.d3.characters()).items; // файл могли положить в папку только что
  const a = id && currentConfig.agents.find((x) => x.id === id);
  agentEdited = a ? id : null;
  nameTouched = !!a;
  $('agent-title').textContent = a ? tr('Характер и память') : tr('Новый агент');
  $('agent-save').textContent = a ? tr('Сохранить') : tr('Создать');
  $('agent-field-character').replaceChildren(new Option(tr('Без характера'), ''), ...currentConfig.characters.map((c) => new Option(c.name, c.id)));
  $('agent-field-character').value = a?.character || '';
  $('agent-field-name').value = a ? a.name || mainName() : '';
  $('agent-field-shared').checked = !!a?.shared;
  $('agent-error').hidden = true;
  syncAgentDialog();
  agentDialog.showModal();
  $('agent-field-name').select();
}

$('agent-field-name').addEventListener('input', () => (nameTouched = true));
$('agent-field-character').onchange = (e) => {
  // Личный помощник (признак в файле): предложить ту же память, галочка на виду. У готового агента её не подменяем.
  if (!agentEdited) $('agent-field-shared').checked = !!currentConfig.characters.find((c) => c.id === e.target.value)?.assistant;
  syncAgentDialog();
};
$('agent-field-shared').onchange = syncAgentDialog;
$('agent-cancel').onclick = () => agentDialog.close();
$('agent-edit-text').onclick = async () => {
  const id = $('agent-field-character').value;
  agentDialog.close();
  await openSettings('learn');
  $('character-pick').value = id;
  $('character-pick').onchange({ target: $('character-pick') });
  $('character-text').scrollIntoView({ block: 'center' });
};
agentDialog.querySelector('form').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('agent-field-name').value.trim();
  const next = { name, character: $('agent-field-character').value || null, shared: $('agent-field-shared').checked };
  const fail = (text) => {
    $('agent-error').textContent = text;
    $('agent-error').hidden = false;
  };
  if (!name) return fail(tr('Имя агента не может быть пустым'));
  stopTalk();
  const before = mainName();
  const res = agentEdited ? await window.d3.setupAgent(agentEdited, next) : await window.d3.addAgent(name, next);
  if (!res.ok) return fail(res.error);
  agentDialog.close();
  if (!agentEdited) return void (await agentSwitched(res));
  if (agentEdited === 'main' && name !== before) localStorage.setItem(AGENT.key, name); // имя главного — подпись в окне
  await refreshConfig();
  syncAgentCard();
};

/* ------------------------------ раздел настроек ------------------------------ */

let charactersInfo = { items: [], max: {} };
let characterShown = null; // какой характер в полях
const shownCharacter = () => charactersInfo.items.find((c) => c.id === characterShown);

function setCharacterState(text, kind = '') {
  $('character-state').textContent = text;
  $('character-state').className = `pane-note ${kind}`;
}

function countCharacter() {
  const n = $('character-text').value.trim().length;
  $('character-text-n').textContent = `${n} / ${charactersInfo.max.text}`;
  $('character-text-n').classList.toggle('over', n > charactersInfo.max.text);
}

/** В полях есть несохранённая правка. */
function typedCharacter() {
  const c = shownCharacter();
  return !!c && ($('character-text').value.trim() !== c.text || $('character-name').value.trim() !== c.name);
}

/** keepText — не трогать имя и текст: в них может быть несохранённая правка. */
function renderCharacters(view, { keepText = false } = {}) {
  charactersInfo = view;
  currentConfig.characters = view.items;
  if (!shownCharacter()) characterShown = view.current || view.items[0].id;
  const c = shownCharacter();
  $('character-pick').replaceChildren(...view.items.map((x) => new Option(x.name, x.id)));
  $('character-pick').value = c.id;
  if (!keepText) {
    $('character-name').value = c.name;
    $('character-text').value = c.text;
  }
  fillVoices($('character-voice'), tr('Общий голос'));
  $('character-voice').prepend(new Option(tr('По умолчанию'), 'default'));
  $('character-voice').value = c.voice ?? 'default';
  if ($('character-voice').selectedIndex < 0) $('character-voice').value = 'default';
  $('character-reset').hidden = !c.changed;
  countCharacter();
  renderDirty();
}

async function refreshCharacters() {
  setCharacterState('');
  characterShown = null;
  renderCharacters(await window.d3.characters());
}

async function changeCharacter(promise, done, opts) {
  const res = await promise;
  if (res.ok) {
    currentConfig.voice = res.voice;
    renderCharacters(res, opts);
    syncAgentCard(); // имя характера может быть именем главного
  }
  setCharacterState(res.ok ? done : res.error, res.ok ? 'ok' : 'err');
  return res;
}

const saveCharacterFields = () => changeCharacter(window.d3.saveCharacter(characterShown, { name: $('character-name').value, text: $('character-text').value }), tr('Характер сохранён'));
/** Общая кнопка «Сохранить»: нет правки — null. */
const saveTypedCharacter = async () => (typedCharacter() ? saveCharacterFields() : null);

$('character-text').addEventListener('input', countCharacter);
$('character-pick').onchange = (e) => {
  if (typedCharacter()) { // правка не должна пропасть молча
    e.target.value = characterShown;
    return setCharacterState(tr('Сначала сохраните правку или верните прежний текст'), 'err');
  }
  characterShown = e.target.value;
  setCharacterState('');
  renderCharacters(charactersInfo);
};
$('character-save').onclick = saveCharacterFields;
$('character-reset').onclick = () => changeCharacter(window.d3.resetCharacter(characterShown), tr('Вернулся исходный текст, ваш — в Корзине'));
$('character-load').onclick = async () => {
  const res = await window.d3.loadCharacter();
  if (!res.ok) return setCharacterState(res.error, 'err');
  if (res.canceled) return;
  if (res.name) $('character-name').value = res.name;
  $('character-text').value = res.text;
  countCharacter();
  renderDirty();
  setCharacterState(tr('Файл загружен в поля. Прочитайте текст и нажмите «Сохранить характер».'));
};
$('character-voice').onchange = (e) => changeCharacter(window.d3.characterVoice(characterShown, e.target.value === 'default' ? null : e.target.value), tr('Голос характера сменён'), { keepText: true });
$('character-folder').onclick = () => window.d3.openPlace('characters');
