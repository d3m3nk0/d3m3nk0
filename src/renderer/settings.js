'use strict';

/**
 * Окно настроек: поля config.json, черновик, «Сохранить», поиск и меню.
 * Разделы со своей логикой — в app.js (профили, голос, плагины, вид) и learn.js.
 *
 * Подключается до app.js, поэтому $, el, tr, alwaysDraft и другие его имена
 * используются только внутри функций.
 */

const settingsDlg = document.getElementById('settings');

const SECONDS = { show: (v) => Math.round(v / 1000), read: (v) => (v === '' ? '' : Number(v) * 1000) };
const YES = { show: (v) => !!v, read: (v) => v };

// Поле окна ↔ настройка. show — значение для поля, read — обратно; проверяет их
// главный процесс (src/core/settings.js), поэтому здесь границ нет.
const SETTING_FIELDS = [
  { id: 's-name', key: 'displayName' },
  { id: 's-provider', key: 'provider' },
  { id: 's-model', key: 'model' },
  { id: 's-baseurl', key: 'baseUrl' },
  { id: 's-apikey', key: 'apiKey' },
  { id: 's-maxtokens', key: 'maxTokens' },
  { id: 's-budget', key: 'contextBudget' },
  { id: 's-threshold', key: 'summarizeThreshold' },
  { id: 's-temperature', key: 'temperature' },
  { id: 's-timeout', key: 'responseTimeoutMs', ...SECONDS },
  { id: 's-idle', key: 'idleTimeoutMs', ...SECONDS },
  { id: 's-truncate', key: 'toolResultTruncateTokens' },
  {
    id: 's-fallback',
    key: 'fallbackModels',
    show: (v) => (Array.isArray(v) ? v.join('\n') : ''),
    read: (v) => {
      const list = v.split('\n').map((x) => x.trim()).filter(Boolean);
      return list.length ? list : null;
    },
  },
  { id: 's-workdir', key: 'workdir' },
  { id: 's-permission', key: 'permissionMode' },
  { id: 's-language', key: 'language' },
  { id: 's-notify', key: 'notify', ...YES },
  { id: 's-reminders', key: 'reminders', ...YES },
  { id: 's-brief', key: 'brief', ...YES },
  { id: 's-web', key: 'webSearch', ...YES },
  { id: 's-web-services', key: 'searchServices', show: (v) => (v || []).join(','), read: (v) => v.split(',').filter(Boolean) },
  { id: 's-notify-sound', key: 'notifySound', ...YES },
  { id: 's-sound-ready', key: 'soundReady' },
  { id: 's-sound-ask', key: 'soundAsk' },
  { id: 's-sound-update', key: 'soundUpdate' },
  { id: 's-sound-remind', key: 'soundRemind' },
  { id: 's-creator', key: 'creatorMode', ...YES },
  { id: 's-creator-repo', key: 'creatorRepo' },
  { id: 's-defender', key: 'defenderMode', ...YES },
  { id: 's-mcp', key: 'mcpServers', show: (v) => JSON.stringify(v || {}, null, 2), read: (v) => JSON.parse(v || '{}') },
];

const settingBase = new Map(); // id → что было в поле, когда его заполнили: отличие — несохранённая правка
let alwaysBase = '[]';
let currentTab = null; // null — главная страница с группами
let closeAsked = false; // внизу спрашиваем, закрыть ли без сохранения

const rawValue = (id) => {
  const field = $(id);
  return field.type === 'checkbox' ? field.checked : field.value.trim();
};
const isDirty = (f) => settingBase.has(f.id) && rawValue(f.id) !== settingBase.get(f.id);
const alwaysDirty = () => JSON.stringify(alwaysDraft) !== alwaysBase;

/** Заполнить поля из настроек. Окно открыто — набранное, но не сохранённое остаётся. */
function fillSettings(cfg) {
  const values = { ...cfg, language: window.I18N.getLang(), creatorRepo: cfg.creatorRepo || cfg.creatorSuggest || '' };
  for (const f of SETTING_FIELDS) {
    const field = $(f.id);
    const prop = field.type === 'checkbox' ? 'checked' : 'value';
    const typed = settingsDlg.open && isDirty(f) ? field[prop] : null;
    field[prop] = f.show ? f.show(values[f.key]) : (values[f.key] ?? '');
    settingBase.set(f.id, rawValue(f.id));
    if (typed !== null) field[prop] = typed;
  }
  const saved = Array.isArray(cfg.alwaysAllow) ? cfg.alwaysAllow : [];
  const keepAlways = settingsDlg.open && alwaysDirty();
  alwaysBase = JSON.stringify(saved);
  if (!keepAlways) alwaysDraft = saved.slice();
  renderAlways();
  syncSegments();
  renderDirty();
}

/* ------------------------------- сегменты ------------------------------- */

/**
 * Выбор из 2–3 вариантов кнопками. Значение по-прежнему живёт в скрытом <select>:
 * его читает и меняет остальной код.
 */
function syncSegments() {
  for (const select of settingsDlg.querySelectorAll('select.as-seg')) {
    let seg = select.nextElementSibling;
    if (!seg) {
      select.hidden = true;
      seg = el('div', 'seg');
      seg.setAttribute('role', 'radiogroup');
      select.after(seg);
    }
    seg.setAttribute('aria-label', labelOf(select.id));
    const hadFocus = seg.contains(document.activeElement);
    seg.replaceChildren(...[...select.options].map((o) => {
      const b = el('button', `seg-btn${o.selected ? ' on' : ''}`, o.textContent);
      b.type = 'button';
      b.dataset.value = o.value;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(o.selected));
      b.onclick = () => {
        select.value = o.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      };
      return b;
    }));
    if (hadFocus) seg.querySelector('.on')?.focus();
  }
  const services = $('s-web-services').value.split(',');
  for (const box of $('web-services').querySelectorAll('input')) box.checked = services.includes(box.value);
  $('permission-note').textContent = tr(MODE_TEXT[$('s-permission').value] || MODE_TEXT.ask);
}

/** Подпись поля: текст его <label>. */
const labelOf = (id) => settingsDlg.querySelector(`label[for="${id}"]`)?.textContent || '';

// Стрелки внутри группы переключателей (сегменты, палитры, цвета) — как у обычных радиокнопок.
settingsDlg.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  const group = step && e.target.closest('[role="radiogroup"]');
  if (!group) return;
  e.preventDefault();
  const items = [...group.querySelectorAll('[role="radio"]')];
  items[(items.indexOf(e.target) + step + items.length) % items.length].click();
  group.querySelector('[aria-checked="true"]')?.focus(); // кнопки после выбора пересоздаются
});

/* ------------------------------ черновик -------------------------------- */

/** Что изменено и не сохранено: [{ tab, label }]. */
function unsaved() {
  const out = [];
  const add = (id, label = labelOf(id)) => out.push({ tab: $(id).closest('[data-pane]').dataset.pane, label });
  for (const f of SETTING_FIELDS) if (isDirty(f)) add(f.id, f.id === 's-mcp' ? tr('Плагины') : undefined);
  if (alwaysDirty()) add('always-list', tr('Разрешено всегда'));
  for (const id of typedVoice()) add(id);
  for (const id of typedLearn()) add(id);
  if (typedCharacter()) add('character-text', tr('Характер'));
  return out;
}

function renderDirty() {
  if (!settingsDlg.open) return; // при запуске окна learn.js ещё не загружен
  const list = unsaved();
  if (!list.length) closeAsked = false;
  const names = list.map((x) => x.label).join(', ');
  const state = $('settings-state');
  state.textContent = !list.length ? tr('Несохранённых изменений нет.')
    : closeAsked ? tr('Закрыть без сохранения? Пропадёт: {names}', { names }) : tr('Не сохранено: {names}', { names });
  state.title = names;
  state.classList.toggle('warn-note', !!list.length);
  $('settings-discard').hidden = !closeAsked;
  $('settings-cancel').textContent = closeAsked ? tr('Вернуться к правке') : list.length ? tr('Отмена') : tr('Закрыть');
  $('save-settings').hidden = !list.length;
  for (const b of settingsDlg.querySelectorAll('.sv2-nav [data-tab]')) b.classList.toggle('dirty', list.some((x) => x.tab === b.dataset.tab));
}

// Галочки сервисов поиска живут в скрытом поле: его заполняет, сравнивает и сохраняет общий код.
document.getElementById('web-services').addEventListener('change', (e) => {
  const on = [...e.currentTarget.querySelectorAll('input:checked')].map((box) => box.value);
  $('s-web-services').value = on.join(',');
  setFieldError('s-web-services', '');
});

for (const type of ['input', 'change']) {
  settingsDlg.addEventListener(type, (e) => {
    if (e.target.id === 'settings-search') return;
    setFieldError(e.target.id, '');
    // Режимы вместе не работают: включили один — второй снимается.
    const rival = { 's-creator': 's-defender', 's-defender': 's-creator' }[e.target.id];
    if (rival && e.target.checked) $(rival).checked = false;
    if (type === 'change') syncSegments();
    closeAsked = false;
    renderDirty();
  });
}

/** Закрыть настройки. Есть несохранённое — сначала спросить внизу окна. */
function closeSettings() {
  closeAsked = !closeAsked && unsaved().length > 0;
  if (!closeAsked && !unsaved().length) return settingsDlg.close();
  renderDirty();
  $(closeAsked ? 'save-settings' : 'settings-cancel').focus();
}

document.getElementById('settings-close').onclick = () => closeSettings();
document.getElementById('settings-cancel').onclick = () => closeSettings();
document.getElementById('settings-discard').onclick = () => settingsDlg.close();
settingsDlg.addEventListener('close', () => (closeAsked = false));
settingsDlg.addEventListener('cancel', (e) => {
  if (e.target !== settingsDlg) return;
  e.preventDefault();
  closeSettings();
});

settingsDlg.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return; // поле разобралось само
  if (e.altKey && e.key === 'ArrowLeft' && (currentTab || $('settings-search').value)) {
    e.preventDefault();
    settingsHome();
  } else if (e.key === 'Escape') {
    e.preventDefault(); // иначе второй Esc подряд закрыл бы окно в обход вопроса
    if ($('settings-search').value) clearSearch();
    else closeSettings();
  } else if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
    // Enter — «Сохранить», но не из поиска и не из форм «Добавить».
    const add = e.target.closest('.plugin-add')?.querySelector('.dialog-actions button');
    if (add) add.click();
    else if (e.target.type === 'checkbox') e.target.click();
    else if (e.target.type !== 'search' && unsaved().length) return;
    e.preventDefault();
  }
});

/** Ошибка прямо под названием поля; пустой текст — убрать. */
function setFieldError(id, text) {
  const field = id && $(id);
  if (!field || !field.closest('.look-row')) return;
  const row = field.closest('.look-row');
  row.querySelector('.field-error.saved')?.remove();
  field.removeAttribute('aria-invalid');
  if (!text) return;
  const err = el('div', 'field-error saved', text);
  err.setAttribute('role', 'alert');
  row.firstElementChild.append(err);
  field.setAttribute('aria-invalid', 'true');
}

async function saveSettings() {
  const changed = SETTING_FIELDS.filter(isDirty);
  const patch = {};
  for (const f of changed) {
    try {
      patch[f.key] = f.read ? f.read(rawValue(f.id)) : rawValue(f.id);
    } catch (err) { // JSON плагинов
      selectTab('plugins');
      $('s-mcp').closest('details').open = true;
      $('mcp-json-error').textContent = tr('JSON с ошибкой: {error}', { error: err.message });
      $('mcp-json-error').hidden = false;
      return;
    }
  }
  if (alwaysDirty()) patch.alwaysAllow = alwaysDraft;
  // Папка могла быть только подсказана окном — вместе с режимом сохраняем и её.
  if (patch.creatorMode) patch.creatorRepo = rawValue('s-creator-repo');

  const voice = await saveTypedVoice();
  if (voice?.ok === false) return selectTab('voice');
  const learn = await saveTypedLearn();
  if (learn?.ok === false) return selectTab('learn');
  if ((await saveTypedCharacter())?.ok === false) return selectTab('learn');
  if (Object.keys(patch).length) {
    const res = await window.d3.setConfig(patch);
    if (res?.ok === false) {
      const field = SETTING_FIELDS.find((f) => f.key === res.field);
      if (!field) {
        $('settings-state').textContent = res.error;
        return;
      }
      selectTab($(field.id).closest('[data-pane]').dataset.pane);
      const more = $(field.id).closest('details');
      if (more) more.open = true;
      setFieldError(field.id, res.error);
      $(field.id).focus();
      return;
    }
  }
  settingsDlg.close();
  await refreshConfig();
  await refreshProfile();
  if (Object.keys(patch).length || voice || learn) addInfo(tr('Настройки сохранены'));
}

document.getElementById('save-settings').onclick = (e) => {
  e.preventDefault();
  return saveSettings();
};

/* --------------------------- разделы и поиск ---------------------------- */

const settingsNav = [...settingsDlg.querySelectorAll('.sv2-nav [data-tab]')];
const settingsPanes = [...settingsDlg.querySelectorAll('[data-pane]')];

/** Открыть раздел; null — главная страница. */
function selectTab(tab) {
  currentTab = tab;
  $('settings-search').value = '';
  searchSettings('');
  settingsDlg.querySelector('.sv2-pane').scrollTop = 0;
  if (tab === 'pets') window.Pets.open(); // только здесь программа спрашивает каталог питомцев
}

/** Назад к группам: фокус — на карточке раздела, из которого вышли. */
function settingsHome() {
  const from = settingsNav.find((b) => b.dataset.tab === currentTab) || settingsNav[0];
  selectTab(null);
  window.StartScreen.slideIn($('settings-home'), -1);
  from.focus();
  from.scrollIntoView({ block: 'nearest' });
}

function clearSearch() {
  selectTab(currentTab);
  $('settings-search').focus();
}

const navTitle = (tab) => settingsNav.find((b) => b.dataset.tab === tab)?.querySelector('.nav-title').textContent || '';

/** Показать строки всех разделов, где есть query; пусто — раздел или главная. */
function searchSettings(query) {
  const q = query.trim().toLowerCase();
  const has = (text) => text.toLowerCase().includes(q);
  let found = 0;
  $('settings-home').hidden = !!q || !!currentTab;
  $('settings-back').hidden = !q && !currentTab;
  $('settings-crumb').textContent = q ? ` › ${tr('Поиск')}` : currentTab ? ` › ${navTitle(currentTab)}` : '';
  for (const pane of settingsPanes) {
    const name = navTitle(pane.dataset.pane);
    pane.querySelector('.sv2-title h3').dataset.title = name; // заголовок раздела в результатах поиска
    const whole = !q || has(name); // совпало название раздела — он виден целиком
    const hits = [];
    for (const row of pane.querySelectorAll('.look-row')) {
      // Формы «Добавить» — не настройки: в поиске они видны только со всем разделом.
      const hit = whole || (has(row.textContent) && !row.closest('.plugin-add'));
      row.classList.toggle('miss', !hit);
      if (hit) hits.push(row);
    }
    pane.hidden = q ? !whole && !hits.length : pane.dataset.pane !== currentTab;
    pane.classList.toggle('partial', !whole);
    if (q && !pane.hidden) found++;
    for (const d of pane.querySelectorAll('details')) {
      if (q && !whole && hits.some((r) => d.contains(r)) && !d.open) {
        d.open = true;
        d.dataset.bySearch = '1';
      } else if (!q && d.dataset.bySearch) {
        d.open = false;
        delete d.dataset.bySearch;
      }
    }
  }
  settingsDlg.querySelector('.sv2-pane').classList.toggle('searching', !!q);
  $('settings-nothing').hidden = !q || found > 0;
}

document.getElementById('settings-back').onclick = () => settingsHome();
document.getElementById('settings-crumb-home').onclick = () => settingsHome();
document.getElementById('settings-search').addEventListener('input', (e) => searchSettings(e.target.value));
/** Карточки «Справки»: не раздел, а действие. Ошибка — внизу окна: чат под ним не виден. */
for (const b of settingsDlg.querySelectorAll('.sv2-nav [data-act]')) {
  b.prepend(window.StartScreen.icon(b.dataset.icon));
  b.onclick = async () => {
    const act = b.dataset.act;
    if (act === 'usage') return showUsage();
    if (act === 'update') return checkUpdate();
    if (act === 'about') return showAbout();
    const res = await window.d3.openPlace(act);
    if (!res.ok) $('settings-state').textContent = tr('Не удалось открыть: {error}', { error: res.error || act });
  };
}

for (const b of settingsNav) {
  b.prepend(window.StartScreen.icon(b.dataset.icon));
  b.onclick = () => {
    selectTab(b.dataset.tab);
    const pane = settingsPanes.find((p) => p.dataset.pane === currentTab && !p.hidden);
    window.StartScreen.slideIn(pane, 1);
  };
}
