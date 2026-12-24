'use strict';

/**
 * Питомцы (src/core/pets.js): разбор каталога и pet.json, вредные имена и адреса, большие
 * и поддельные файлы, работа без сети. Настоящий каталог не запрашивается.
 * Запуск: node test/pets.js (входит в npm test).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-pets-')));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');

const P = require('../src/core/pets');
const W = require('../src/main/pets');
const { ASSETS, entry, rgbaPng, webpHeader, startFakePetdex } = require('./helpers/fake-petdex');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.stack || e.message}`);
    failed++;
  }
}

let folders = 0;
const freshDir = () => path.join(TMP, `pets-${++folders}`);
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((f) => f.replaceAll('\\', '/')).sort() : []);

async function main() {
  const petdex = await startFakePetdex();
  globalThis.fetch = petdex.fetch;
  const GOOD = webpHeader(1536, 1872);
  const THUMB = webpHeader(80, 80);

  await check('папка питомцев — внутри D3M3NK0_HOME', () => {
    assert.strictEqual(P.PETS_DIR, path.join(TMP, 'home', 'pets'));
  });

  await check('имя питомца: только строчные буквы, цифры и дефис; пути, устройства Windows и своё имя кота — нет', () => {
    for (const ok of ['boba', 'mimi-6', '4ever', 'a'.repeat(64)]) assert.ok(P.isSlug(ok), ok);
    for (const bad of ['', '.', '..', '../x', '..\\x', 'a/b', 'a\\b', 'C:', 'a:b', 'A', 'a.', 'a ', 'a--b', '-a', 'a-', 'кот', 'con', 'nul', 'com1', 'lpt9', 'a\0', 'a\n', 'a'.repeat(65), P.OWN, null, 5, ['boba'], {}]) {
      assert.ok(!P.isSlug(bad), JSON.stringify(bad));
    }
  });

  await check('каталог: годные записи остаются, вредные пропускаются, текст чистится', () => {
    const pets = P.parseCatalog(JSON.stringify({ pets: [
      entry('good', { displayName: ' <b>Кот</b>\u202e\u0007\n  2 ', submittedBy: null, license: 'cc-by' }),
      entry('good', { displayName: 'повтор' }),
      entry('../../evil'), entry('nul'), null, 'x', {},
      entry('foreign', { spritesheetUrl: 'https://evil.example/pets/a.webp' }),
      entry('plain-http', { spritesheetUrl: 'http://assets.petdex.dev/pets/a.webp' }),
      entry('look-alike', { petJsonUrl: 'https://assets.petdex.dev.evil.example/pets/a.json' }),
      entry('login', { petJsonUrl: 'https://user@assets.petdex.dev/pets/a.json' }),
      entry('outside', { petJsonUrl: `${ASSETS}/pets/../manifests/x.json` }),
      entry('file', { spritesheetUrl: 'file:///C:/Windows/win.ini' }),
      entry('community', { spritesheetUrl: `${ASSETS}/community/x/spritesheet.webp`, petJsonUrl: `${ASSETS}/curated/x/pet.json` }),
      entry('no-name', { displayName: 7, license: 'WTFPL' }),
    ] }));
    assert.deepStrictEqual(pets.map((p) => [p.id, p.name, p.author, p.license]), [['good', '<b>Кот</b> 2', '', 'cc-by'], ['community', 'community', 'Автор', null], ['no-name', 'no-name', 'Автор', null]]);
    for (const bad of ['[]', '{}', 'null', '{"pets":5}']) assert.throws(() => P.parseCatalog(bad));
    assert.strictEqual([...P.cleanText('я'.repeat(500), 80)].length, 80);
  });

  await check('pet.json: берутся только название, автор и известная лицензия; чужая форма — ошибка', () => {
    assert.deepStrictEqual(P.parsePet('\ufeff{"displayName":"Кот","license":"cc0","spritesheetPath":"../../x","main":"run.js"}'), { name: 'Кот', author: '', license: 'cc0' });
    assert.strictEqual(P.parsePet('{"license":"toString"}').license, null);
    for (const bad of ['', '[1]', 'null', '"x"', '{']) assert.throws(() => P.parsePet(bad), undefined, bad);
  });

  await check('картинка: PNG и WebP нужного размера — да; подделки, обрезки, анимация и другой размер — нет', () => {
    assert.deepStrictEqual(P.checkSheet(GOOD), { type: 'webp', rows: 9 });
    assert.deepStrictEqual(P.checkSheet(webpHeader(1536, 2288)), { type: 'webp', rows: 11 });
    const png = rgbaPng(1536, 1872, () => [0, 0, 0, 0]);
    assert.deepStrictEqual(P.checkSheet(png), { type: 'png', rows: 9 });
    const bad = {
      'не картинка': Buffer.from('MZ это программа, а не картинка — совсем не картинка'),
      'только подпись PNG': Buffer.concat([png.subarray(0, 8), Buffer.alloc(100)]),
      'PNG обрезан': png.subarray(0, png.length - 20),
      'хвост после PNG': Buffer.concat([png, Buffer.from('MZ')]),
      'WebP обрезан': GOOD.subarray(0, GOOD.length - 4),
      'хвост после WebP': Buffer.concat([GOOD, Buffer.from('MZ')]),
      'анимированный WebP': webpHeader(1536, 1872, { animated: true }),
      'огромная': webpHeader(16383, 16383),
      'другая сетка': webpHeader(1536, 208),
      'SVG': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
      'пусто': Buffer.alloc(0),
    };
    for (const [name, buf] of Object.entries(bad)) assert.throws(() => P.checkSheet(buf), undefined, name);
  });

  petdex.setCatalog([...Array.from({ length: 60 }, (_, i) => entry(`pet-${i}`)), entry('good', { displayName: 'Рыжий Кот', submittedBy: 'Ада' }), entry('liar'), entry('fat'), entry('moved'), entry('odd')]);
  petdex.addPet('good', { sheet: GOOD, thumb: THUMB, json: { displayName: 'Рыжий', license: 'cc-by', script: 'x' } });

  await check('поиск: каталог спрашивается один раз, отдаётся частями; слова ищутся в названии и авторе', async () => {
    petdex.requests.length = 0;
    const store = P.createPetStore(freshDir());
    assert.deepStrictEqual(petdex.requests, [], 'каталог запрошен без спроса');
    const first = await store.search();
    assert.deepStrictEqual([first.items.length, first.total, first.more], [24, 65, true]);
    const last = await store.search('', 48);
    assert.deepStrictEqual([last.items.length, last.more], [17, false]);
    assert.deepStrictEqual((await store.search('  КОТ ада ')).items, [{ id: 'good', name: 'Рыжий Кот', author: 'Ада', license: null, installed: false }]);
    assert.strictEqual((await store.search('нет такого')).total, 0);
    assert.strictEqual((await store.search('', -5)).items[0].id, 'pet-0');
    assert.deepStrictEqual(petdex.requests, [P.CATALOG, `${ASSETS}/manifests/petdex-v1.json`]);
  });

  await check('установка: свой pet.json, картинка и миниатюра; удаление убирает только его папку', async () => {
    const dir = freshDir();
    const store = P.createPetStore(dir);
    await store.install('good');
    assert.deepStrictEqual(files(dir), ['good', 'good/pet.json', 'good/spritesheet.webp', 'good/thumb.webp']);
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'good', 'pet.json'), 'utf8'));
    assert.deepStrictEqual(json, { id: 'good', displayName: 'Рыжий', submittedBy: 'Ада', license: 'cc-by', source: 'https://petdex.dev/pets/good', spritesheetPath: 'spritesheet.webp' });
    const [pet] = store.installed();
    assert.deepStrictEqual([pet.id, pet.name, pet.author, pet.license], ['good', 'Рыжий', 'Ада', 'cc-by']);
    assert.match(pet.thumb, /^data:image\/webp;base64,/);
    assert.deepStrictEqual(store.sheet('good').data, GOOD);
    assert.strictEqual((await store.search('ада')).items[0].installed, true);
    fs.mkdirSync(path.join(dir, 'mine'));
    for (const bad of ['..', '../home', '', 'GOOD', P.OWN, null]) assert.strictEqual(store.remove(bad), false);
    store.remove('good');
    assert.deepStrictEqual(files(dir), ['mine']);
  });

  await check('поддельная картинка, битый pet.json, слишком большой файл, чужое перенаправление: на диске ничего', async () => {
    petdex.addPet('liar', { sheet: Buffer.from('MZ программа под видом картинки, достаточно длинная строка') });
    petdex.addPet('fat', { sheet: Buffer.alloc(P.LIMITS.sheet + 1) });
    petdex.addPet('odd', { sheet: GOOD, json: '[]' });
    petdex.files.set('/pets/moved-0a1b/petjson.json', { body: '{}' });
    petdex.files.set('/pets/moved-0a1b/sprite.png', { status: 302, headers: { location: 'https://evil.example/pets/x.png' } });
    const dir = freshDir();
    const store = P.createPetStore(dir);
    petdex.requests.length = 0;
    await assert.rejects(store.install('liar'), /повреждён или это не картинка/);
    await assert.rejects(store.install('fat'), /слишком большой/);
    await assert.rejects(store.install('moved'), /чужой адрес/);
    await assert.rejects(store.install('odd'));
    for (const id of ['unknown', '../good', 'nul']) await assert.rejects(store.install(id), /в каталоге нет/);
    assert.ok(!petdex.requests.some((u) => /evil/.test(u)), 'сходили на чужой адрес');
    assert.deepStrictEqual(files(dir), []);
  });

  await check('каталог больше предела и не JSON — понятная ошибка', async () => {
    const was = petdex.files.get('/manifests/petdex-v1.json');
    const fail = async () => P.explain(await P.createPetStore(freshDir()).search().then(() => null, (e) => e));
    petdex.files.set('/manifests/petdex-v1.json', { body: '<html>ошибка</html>' });
    assert.strictEqual(await fail(), 'Каталог питомцев ответил непонятно');
    petdex.files.set('/manifests/petdex-v1.json', { body: Buffer.alloc(P.LIMITS.catalog + 1, 32) });
    assert.strictEqual(await fail(), 'Файл питомца слишком большой');
    petdex.files.set('/manifests/petdex-v1.json', was);
  });

  await check('без сети: ошибка понятная, установленные работают, потом каталог открывается', async () => {
    const dir = freshDir();
    await P.createPetStore(dir).install('good');
    const store = P.createPetStore(dir); // программу открыли заново
    petdex.state.down = true;
    const e = await store.search().then(() => null, (x) => x);
    assert.match(P.explain(e), /недоступен\. Установленные питомцы работают/);
    assert.match(P.explain(Object.assign(new Error('x'), { name: 'TimeoutError' })), /недоступен/);
    assert.strictEqual(await store.thumb('good'), null);
    await store.install('good'); // уже стоит: сеть не нужна
    assert.strictEqual(store.installed().length, 1);
    assert.ok(store.sheet('good'));
    petdex.state.down = false;
    assert.strictEqual((await store.search()).total, 65);
    petdex.files.set('/manifests/petdex-v1.json', { ...petdex.files.get('/manifests/petdex-v1.json'), status: 503 });
    assert.match(P.explain(await P.createPetStore(dir).search().then(() => null, (x) => x)), /недоступен/);
  });

  await check('чужое в папке питомцев не мешает: файл, пустая папка, испорченная картинка, ссылка наружу', () => {
    const dir = freshDir();
    const store = P.createPetStore(dir);
    assert.deepStrictEqual(store.installed(), [], 'папки ещё нет');
    const put = (id, name, body) => {
      fs.mkdirSync(path.join(dir, id), { recursive: true });
      fs.writeFileSync(path.join(dir, id, name), body);
    };
    put('hand-made', 'spritesheet.webp', GOOD); // положили руками, без pet.json
    put('broken', 'spritesheet.webp', 'не картинка');
    put('Bad Name', 'spritesheet.webp', GOOD);
    fs.mkdirSync(path.join(dir, 'empty'));
    fs.writeFileSync(path.join(dir, 'note'), '');
    const outside = path.join(TMP, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'spritesheet.webp'), GOOD);
    fs.symlinkSync(outside, path.join(dir, 'link'), 'junction');
    assert.deepStrictEqual(store.installed().map((p) => p.id), ['broken', 'hand-made']);
    assert.strictEqual(store.sheet('broken'), null);
    assert.strictEqual(store.sheet('link'), null);
    assert.ok(store.sheet('hand-made'));
    store.remove('link');
    assert.deepStrictEqual(files(outside), ['spritesheet.webp'], 'удалено то, на что вела ссылка');
  });

  await check('место: не дальше края экрана, маленький и сдвинутый экран не ломают расчёт', () => {
    const area = { x: -1920, y: 40, width: 1920, height: 1000 };
    assert.deepStrictEqual(W.clampTo(area, { x: -5000, y: 9999 }), { x: -1920, y: 1040 - W.SIZE.height });
    assert.deepStrictEqual(W.clampTo(area, { x: -100.4, y: 50 }), { x: -W.SIZE.width, y: 50 });
    assert.deepStrictEqual(W.clampTo({ x: 5, y: 5, width: 50, height: 50 }, { x: 40, y: 40 }), { x: 5, y: 5 });
  });

  await check('прогулка: у края разворачивается, негде гулять — стоит', () => {
    const area = { x: 0, y: 0, width: 1000, height: 500 };
    assert.strictEqual(W.walkTarget(area, 500, () => 0), 420);
    assert.strictEqual(W.walkTarget(area, 0, () => 0), 80);
    assert.strictEqual(W.walkTarget(area, 1000 - W.SIZE.width, () => 0.99), 1000 - W.SIZE.width - 318);
    assert.strictEqual(W.walkTarget({ ...area, width: 140 }, 0, () => 0), null);
  });

  await check('Linux: X11 — можно, Wayland и сервер без экрана — понятный отказ на трёх языках', () => {
    const why = (env, ozone) => W.unsupported({ platform: 'linux', env, ozone });
    assert.strictEqual(why({ DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }), null);
    assert.strictEqual(why({ DISPLAY: ':0' }), null);
    assert.match(why({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' }), /Wayland/);
    assert.match(why({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' }), /Wayland/);
    assert.strictEqual(why({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' }, 'x11'), null);
    assert.match(why({}), /X11/);
    assert.strictEqual(W.unsupported({ platform: 'win32', env: {} }), null);
    const I18N = require('../src/i18n/i18n');
    for (const text of [why({}), why({ WAYLAND_DISPLAY: 'w' })]) for (const lang of ['en', 'fr']) assert.notStrictEqual(I18N.t(lang, text), text);
  });

  await petdex.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nПровалено: ${failed}` : '\nПитомцы: всё прошло');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
