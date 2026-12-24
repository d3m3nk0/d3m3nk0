'use strict';

/**
 * Настройки → «Питомцы»: выключатель, установленные и каталог Petdex; ещё отсюда
 * главный процесс узнаёт, что чувствует кот, — для питомца на рабочем столе.
 *
 * Каталог спрашивается, только когда раздел открыли. Все его тексты — чужие: textContent.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const LICENSES = { cc0: 'CC0', 'cc-by': 'CC BY', 'cc-by-sa': 'CC BY-SA', 'cc-by-nc': 'CC BY-NC', 'all-rights-reserved': 'все права защищены' };

  let state = null; // ответ pets:get
  let query = '';
  let shown = 0; // сколько карточек каталога на экране
  let asked = 0; // номер запроса: ответ на прежний поиск не нужен
  let busy = null; // какой питомец скачивается
  let typing = null;

  const say = (id, text, bad = false) => {
    $(id).textContent = text;
    $(id).classList.toggle('err', bad);
  };

  function card(pet, { active = false, pick, remove }) {
    const box = el('div', `pet-card${active ? ' on' : ''}`);
    box.dataset.id = pet.id;
    const main = el('button', 'pet-pick');
    main.type = 'button';
    main.setAttribute('aria-pressed', String(active));
    const pic = el('span', 'pet-pic');
    const own = pet.id === state.own;
    if (own) pic.append(window.StartScreen.catLogo('', 'cat-live'));
    else if (pet.thumb) picture(pic, pet.thumb);
    main.append(pic, el('span', 'pet-name', pet.name));
    if (!own) {
      main.append(el('span', 'pet-sub', pet.author ? tr('Автор: {name}', { name: pet.author }) : tr('Автор не указан')));
      main.append(el('span', 'pet-sub', pet.license ? tr('Лицензия: {name}', { name: tr(LICENSES[pet.license]) }) : tr('Лицензия не указана')));
    } else main.append(el('span', 'pet-sub', tr('Свой кот, работает без интернета')));
    main.title = pet.name;
    main.onclick = pick;
    box.append(main);
    if (remove) {
      const b = el('button', 'ghost pet-remove', tr('Удалить'));
      b.type = 'button';
      b.setAttribute('aria-label', tr('Удалить питомца «{name}»', { name: pet.name }));
      b.onclick = remove;
      box.append(b);
    } else if (pet.installed) box.append(el('span', 'pet-sub pet-have', tr('Установлен')));
    return box;
  }

  function picture(place, src) {
    const img = el('img');
    img.alt = '';
    img.src = src;
    place.replaceChildren(img);
  }

  /* --------------------------- установленные --------------------------- */

  /** Выполнить команду и показать новое состояние; ошибка — под списком. */
  async function run(promise, where = 'pets-state') {
    const res = await promise;
    if (res.ok) {
      state = res;
      renderOwn();
      say(where, '');
    } else say(where, res.error, true);
    return res.ok;
  }

  function renderOwn() {
    $('pets-on').checked = state.on;
    $('pets-on').disabled = !!state.why;
    $('pets-why').textContent = state.why || '';
    const list = [{ id: state.own, name: tr('Кот d3m3nk0') }, ...state.pets];
    $('pets-own').replaceChildren(...list.map((pet) => card(pet, {
      active: pet.id === state.id,
      pick: () => run(window.d3.petUse(pet.id)),
      remove: pet.id === state.own ? null : () => run(window.d3.petRemove(pet.id)).then(markInstalled),
    })));
  }

  /* ------------------------------ каталог ------------------------------ */

  /** Пометки «Установлен» — без нового запроса и потери места в списке. */
  function markInstalled() {
    const have = new Set(state.pets.map((p) => p.id));
    for (const box of $('pets-catalog').children) {
      const on = have.has(box.dataset.id);
      const mark = box.querySelector('.pet-have');
      if (on && !mark) box.append(el('span', 'pet-sub pet-have', tr('Установлен')));
      else if (!on) mark?.remove();
      box.classList.toggle('on', box.dataset.id === state.id);
      box.querySelector('.pet-pick').setAttribute('aria-pressed', String(box.dataset.id === state.id));
    }
  }

  async function install(pet, box) {
    if (busy) return;
    busy = pet.id;
    box.classList.add('busy');
    say('pets-status', tr('Скачиваю: {name}…', { name: pet.name }));
    const ok = await run(window.d3.petInstall(pet.id), 'pets-status');
    busy = null;
    box.classList.remove('busy');
    if (!ok) return;
    markInstalled();
    say('pets-status', tr('Готово: {name}', { name: pet.name }));
  }

  /** Показать начало списка (fresh) или следующую часть. */
  async function load(fresh) {
    const no = ++asked;
    if (fresh) shown = 0;
    $('pets-more').hidden = true;
    say('pets-status', tr('Загружаю каталог…'));
    const res = await window.d3.petSearch(query, shown);
    if (no !== asked) return;
    if (fresh) $('pets-catalog').replaceChildren();
    $('pets-retry').hidden = res.ok;
    if (!res.ok) return say('pets-status', res.error, true);
    for (const pet of res.items) {
      const box = card(pet, { active: pet.id === state.id, pick: () => install(pet, box) });
      $('pets-catalog').append(box);
      window.d3.petThumb(pet.id).then((src) => typeof src === 'string' && picture(box.querySelector('.pet-pic'), src));
    }
    shown += res.items.length;
    $('pets-more').hidden = !res.more;
    say('pets-status', res.total ? tr('Показано {n} из {total}', { n: shown, total: res.total }) : tr('Ничего не найдено.'));
  }

  $('pets-search').addEventListener('input', (e) => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      query = e.target.value.trim();
      load(true);
    }, 250);
  });
  $('pets-more').onclick = () => load(false);
  $('pets-retry').onclick = () => load(shown === 0);
  $('pets-on').onchange = (e) => run(window.d3.petOn(e.target.checked));
  $('pets-site').onclick = () => window.d3.openExternal('https://petdex.dev');

  /** Раздел открыли (settings.js). */
  async function open() {
    await run(window.d3.pets());
    if (state && !busy) await load(true);
  }

  window.d3.onPetsChanged(() => state && run(window.d3.pets()));

  /* ------------------- что чувствует кот — питомцу ------------------- */

  // Настроение на <html> ставит live-cat.js, шапку — look.js, рожки — app.js.
  const tellMood = () => window.d3.petMood({ mood: root.dataset.mood, bad: root.dataset.cat === 'bad', winter: 'winter' in root.dataset });
  new MutationObserver(tellMood).observe(root, { attributes: true, attributeFilter: ['data-mood', 'data-cat', 'data-winter'] });
  tellMood();

  window.Pets = { open };
})();
