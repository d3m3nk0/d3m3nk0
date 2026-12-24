'use strict';

/** Палитра команд без окна: поиск, другая раскладка, недавнее и частое; готовые фразы — файл во временной папке. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-commands-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');
const S = require('../src/renderer/command-search');
const P = require('../src/core/phrases');
const { runTool } = require('../src/core/tools');
const I18N = require('../src/i18n/i18n');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.stack}`);
  }
}

let n = 0;
const box = () => ({ file: path.join(TMP, `box${++n}`, 'phrases.json') });
const ITEMS = [
  { id: 'settings', label: 'Настройки' },
  { id: 'look', label: 'Внешний вид', hint: 'Тема, палитра, прозрачность' },
  { id: 'dark', label: 'Тема: Тёмная' },
  { id: 'edits', label: 'Режим доступа: allow-edits' },
  { id: 'new', label: 'Новая сессия', words: 'новый чат' },
  { id: 'model', label: 'Модель: Qwen4', hint: 'qwen4-q4' },
  { id: 'fr', label: 'Paramètres d’accès' },
  { id: 'pets', label: 'Питомцы' },
];
const ids = (q, used, now) => S.search(ITEMS, q, used, now).map((x) => x.id);

async function main() {
  await check('поиск: неполные слова в любом порядке, ё и надстрочные знаки, дополнительные слова', () => {
    assert.strictEqual(ids('настр')[0], 'settings');
    assert.strictEqual(ids('сес нов')[0], 'new');
    assert.strictEqual(ids('новый чат')[0], 'new');
    assert.strictEqual(ids('темная')[0], 'dark');
    assert.strictEqual(ids('allow-ed')[0], 'edits');
    assert.strictEqual(ids("parametres d'acc")[0], 'fr');
    assert.deepStrictEqual(ids('настройки пингвин'), [], 'найтись должно каждое слово');
    assert.deepStrictEqual(ids('йцукен'), []);
  });

  await check('поиск: другая раскладка в обе стороны, вместе со знаками препинания', () => {
    assert.strictEqual(ids('yfcnhjqrb')[0], 'settings');
    assert.strictEqual(ids('YFCNH')[0], 'settings');
    assert.strictEqual(ids('йцут')[0], 'model');
    assert.strictEqual(ids('ntvyfz')[0], 'dark');
    assert.strictEqual(ids('gbnjvws')[0], 'pets');
    assert.strictEqual(S.swap(',tl'), 'бед');
    assert.strictEqual(S.swap('ё'), '`');
    assert.strictEqual(S.swap('хъжэбю'), "[];',.");
  });

  await check('поиск: название важнее пояснения, начало слова важнее середины, одна буква не находит всё подряд', () => {
    assert.deepStrictEqual(ids('тема').slice(0, 2), ['dark', 'look']);
    assert.ok(!ids('к').includes('settings'), 'буква внутри слова — не совпадение');
    assert.strictEqual(ids('питомцы')[0], 'pets');
  });

  await check('недавнее и частое: частое выше, со временем тает; поиску помогает, но не перебивает', () => {
    const day = 24 * 3600 * 1000;
    let used = {};
    for (let i = 0; i < 3; i++) used = S.touch(used, 'a', 0);
    used = S.touch(used, 'b', day);
    assert.ok(S.weight(used, 'a', day) > S.weight(used, 'b', day));
    assert.ok(Math.abs(S.weight(used, 'b', 8 * day) - 0.5) < 1e-9);
    assert.strictEqual(S.weight(used, 'constructor'), 0);
    for (let i = 0; i < 200; i++) used = S.touch(used, `x${i}`, 2 * day);
    assert.ok(Object.keys(used).length <= 81);
    assert.ok('a' in used && 'x199' in used);
    const often = { look: { v: 100, at: 0 } };
    assert.strictEqual(ids('тема', often, 0)[0], 'dark');
  });

  await check('фразы: примеры до первой правки не пишутся на диск; добавить, изменить, удалить', () => {
    const o = box();
    const start = P.listPhrases(o);
    assert.ok(start.items.length >= 3 && !start.note);
    assert.ok(!fs.existsSync(o.file));
    const { items } = P.changePhrase('add', null, { title: '  Моя \n фраза ', text: ' <b>раз</b>\r\nдва ' }, o);
    const mine = items.at(-1);
    assert.deepStrictEqual([mine.title, mine.text, items.length], ['Моя фраза', '<b>раз</b>\nдва', start.items.length + 1]);
    P.changePhrase('edit', mine.id, { title: '', text: 'три' }, o);
    assert.deepStrictEqual(P.listPhrases(o).items.at(-1), { id: mine.id, title: '', text: 'три' });
    for (const p of P.listPhrases(o).items) P.changePhrase('delete', p.id, null, o);
    assert.deepStrictEqual(P.listPhrases(o).items, [], 'удалённые примеры не возвращаются');
    assert.notStrictEqual(P.changePhrase('add', null, { text: 'x' }, o).items[0].id, mine.id, 'номер не используется дважды');
    assert.deepStrictEqual(fs.readdirSync(path.dirname(o.file)), ['phrases.json'], 'временный файл не остаётся');
  });

  await check('фразы: примеры — на языке программы', () => {
    for (const lang of ['en', 'fr']) {
      I18N.setLang(lang);
      assert.ok(!/[а-яё]/i.test(JSON.stringify(P.listPhrases(box()))), lang);
    }
    I18N.setLang('ru');
  });

  await check('фразы: пустая, длинная, с ключом, несуществующая — отказ, файл не тронут', () => {
    const o = box();
    P.changePhrase('add', null, { text: 'цела' }, o);
    const before = fs.readFileSync(o.file, 'utf8');
    const no = (re, ...args) => assert.throws(() => P.changePhrase(...args, o), re);
    no(/Нет текста/, 'add', null, { title: 'x', text: '  ' });
    no(/длиннее 4000/, 'add', null, { text: 'x'.repeat(4001) });
    no(/длиннее 60/, 'add', null, { title: 'x'.repeat(61), text: 'x' });
    no(/ключ или токен/, 'add', null, { text: `ключ sk-${'a'.repeat(30)}` });
    no(/уже нет/, 'delete', 999, null);
    no(/phrases: constructor/, 'constructor', 1, {});
    assert.strictEqual(fs.readFileSync(o.file, 'utf8'), before);
  });

  await check('фразы: повреждённый файл не затирается — копия рядом, уцелевшее показано', () => {
    const o = box();
    fs.mkdirSync(path.dirname(o.file));
    fs.writeFileSync(o.file, JSON.stringify({ items: [{ id: 1, title: 'a', text: 'цела' }, { id: 1, title: 'b', text: 'дубль' }, { id: 'x' }] }));
    const v = P.listPhrases(o);
    assert.deepStrictEqual([v.items.map((x) => x.text), /повреждён/.test(v.note)], [['цела'], true]);
    P.changePhrase('add', null, { text: 'новая' }, o);
    const copy = fs.readdirSync(path.dirname(o.file)).find((f) => f.startsWith('phrases.broken-'));
    assert.match(fs.readFileSync(path.join(path.dirname(o.file), copy), 'utf8'), /дубль/);
    assert.strictEqual(P.listPhrases(o).note, '');
  });

  await check('фразы: файл не читается — ошибка, а не пустой список, который потом запишут', () => {
    const o = box();
    fs.mkdirSync(o.file, { recursive: true });
    assert.throws(() => P.changePhrase('add', null, { text: 'x' }, o));
  });

  await check('агент до фраз не дотягивается: ни прочитать, ни подменить', async () => {
    const workdir = path.dirname(P.FILE);
    fs.mkdirSync(workdir, { recursive: true });
    P.changePhrase('add', null, { text: 'моя' });
    for (const [name, input] of [['read_file', { path: P.FILE }], ['write_file', { path: P.FILE, content: '{}' }]]) {
      const res = await runTool(name, input, { workdir }).catch((e) => ({ ok: false, output: e.message }));
      assert.match(JSON.stringify(res), /Доступ закрыт/, name);
    }
    assert.strictEqual(P.listPhrases().items.at(-1).text, 'моя');
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nпалитра: провалено ${failed}` : '\nпалитра: все проверки пройдены');
  process.exit(failed ? 1 : 0);
}

main();
