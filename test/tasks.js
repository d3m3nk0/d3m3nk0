'use strict';

/** Дела и напоминания: даты и повторы с подставными часами, файл, инструмент, права, уведомления. Всё — во временной папке. */

process.env.TZ = 'Europe/Brussels'; // перевод часов: 28.03.2027 и 31.10.2027
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-tasks-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');
const T = require('../src/core/tasks');
const { checkAction } = require('../src/core/rules');
const { runTool, toolSchemas } = require('../src/core/tools');
const { toolSchemaTokens, prepareForRequest } = require('../src/core/context');
const { Agent } = require('../src/core/agent');
const { createReminders } = require('../src/main/reminders');
const { createNotifier } = require('../src/main/notify');
const { startFakeLlm } = require('./helpers/fake-llm');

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
/** Новый файл дел и часы: { file, now }. */
const box = (local) => ({ file: path.join(TMP, `box${++n}`, 'tasks.json'), now: at(local) });
const at = (local) => new Date(local).getTime(); // без Z — местное время
const local = (iso) => {
  const d = new Date(iso);
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const THU = '2026-12-24T22:50:00'; // четверг

async function main() {
  await check('срок: через минуты, завтра, день недели, +N, число, дата без года, только время', () => {
    const o = box(THU);
    const due = (input) => local(T.addTask({ text: 'x', ...input }, o).due);
    assert.strictEqual(due({ in_minutes: 20 }), '2026-12-24 23:10');
    assert.strictEqual(due({ in_minutes: '90' }), '2026-12-25 00:20');
    assert.strictEqual(due({ date: 'tomorrow', time: '9' }), '2026-12-25 09:00');
    assert.strictEqual(due({ date: 'Завтра', time: '09:00' }), '2026-12-25 09:00');
    assert.strictEqual(due({ date: 'mon', time: '8:00' }), '2026-12-28 08:00');
    assert.strictEqual(due({ date: 'thu', time: '23:00' }), '2026-12-24 23:00');
    assert.strictEqual(due({ date: 'thu', time: '08:00' }), '2026-12-31 08:00');
    assert.strictEqual(due({ date: '+3', time: '21h30' }), '2026-12-27 21:30');
    assert.strictEqual(due({ date: '2027-01-15', time: '9.30' }), '2027-01-15 09:30');
    assert.strictEqual(due({ date: '2027-01-15T10:15' }), '2027-01-15 10:15');
    assert.strictEqual(due({ date: '05.01', time: '10:00' }), '2027-01-05 10:00');
    assert.strictEqual(due({ time: '23:30' }), '2026-12-24 23:30');
    assert.strictEqual(due({ time: '9:00' }), '2026-12-25 09:00');
    assert.strictEqual(T.addTask({ text: 'купить кабель', in_minutes: 0, date: '', time: null, repeat: 'none' }, o).due, null);
  });

  await check('срок: прошедшее, невозможное и неясное — понятная ошибка, дело не создаётся', () => {
    const o = box(THU);
    const bad = (input, re) => assert.throws(() => T.addTask({ text: 'x', ...input }, o), re);
    bad({ date: 'today', time: '9:00' }, /уже прошло: сегодня, четверг, 24 декабря, 09:00\. Сейчас сегодня, четверг, 24 декабря, 22:50/);
    bad({ date: '2025-01-01', time: '9:00' }, /уже прошло/);
    bad({ date: '2027-02-30', time: '9:00' }, /Такой даты нет/);
    bad({ date: '31.02', time: '9:00' }, /Такой даты нет/);
    bad({ date: 'tomorrow', time: '25:00' }, /Непонятное время/);
    bad({ date: 'tomorrow', time: '9:75' }, /Непонятное время/);
    bad({ date: 'когда-нибудь', time: '9:00' }, /Непонятная дата/);
    bad({ date: 'tomorrow' }, /Не указано время/);
    bad({ repeat: 'day' }, /Не указано время/);
    bad({ repeat: 'week', time: '8:00' }, /Не указан день/);
    bad({ in_minutes: -5 }, /больше нуля/);
    bad({ in_minutes: 5, time: '9:00' }, /либо in_minutes/);
    bad({ date: '2099-01-01', time: '9:00' }, /далёкий/);
    bad({ time: '23:00', repeat: 'hour' }, /Повтор/);
    bad({ text: '  ' }, /Нет текста/);
    bad({ text: 'я'.repeat(501) }, /длиннее 500/);
    bad({ text: `ключ sk-${'a'.repeat(20)}` }, /ключ или токен/);
    assert.ok(!fs.existsSync(o.file));
  });

  await check('повторы: будни с субботы, неделя, 31-е число в коротких месяцах, сегодня уже прошло', () => {
    const o = box('2026-12-26T10:00:00'); // суббота
    const next = (x) => local(T.doneTask(x.id, true, { ...o, now: Date.parse(x.due) }).due);
    const work = T.addTask({ text: 'x', time: '08:00', repeat: 'weekdays' }, o);
    assert.strictEqual(local(work.due), '2026-12-28 08:00');
    const fri = T.addTask({ text: 'x', date: 'fri', time: '08:00', repeat: 'weekdays' }, o);
    assert.strictEqual(next(fri), '2027-01-04 08:00');
    assert.strictEqual(next(T.addTask({ text: 'лекция', date: 'mon', time: '8:00', repeat: 'week' }, o)), '2027-01-04 08:00');
    assert.strictEqual(local(T.addTask({ text: 'x', date: 'today', time: '09:00', repeat: 'day' }, o).due), '2026-12-27 09:00');

    let x = T.addTask({ text: 'аренда', date: '2027-01-31', time: '10:00', repeat: 'month' }, o);
    const seen = [];
    for (let i = 0; i < 4; i++) {
      x = T.doneTask(x.id, true, { ...o, now: Date.parse(x.due) + 1000 });
      seen.push(local(x.due));
    }
    assert.deepStrictEqual(seen, ['2027-02-28 10:00', '2027-03-31 10:00', '2027-04-30 10:00', '2027-05-31 10:00']);
  });

  await check('перевод часов: повтор остаётся в своё местное время, «через 60 минут» — ровно час', () => {
    const o = box('2027-03-27T12:00:00');
    let x = T.addTask({ text: 'x', date: 'today', time: '18:00', repeat: 'day' }, o);
    x = T.doneTask(x.id, true, { ...o, now: Date.parse(x.due) });
    assert.strictEqual(local(x.due), '2027-03-28 18:00');
    assert.strictEqual(Date.parse(x.due) - at('2027-03-27T18:00:00'), 23 * 3600000);
    // 02:30 в ночь перевода не бывает: раз — 03:30, на следующий день снова 02:30.
    let gap = T.addTask({ text: 'x', date: '2027-03-28', time: '02:30', repeat: 'day' }, o);
    assert.strictEqual(local(gap.due), '2027-03-28 03:30');
    gap = T.doneTask(gap.id, true, { ...o, now: Date.parse(gap.due) });
    assert.strictEqual(local(gap.due), '2027-03-29 02:30');
    // Осенью 02:50 бывает дважды: час считается по-настоящему.
    const autumn = { ...o, now: Date.parse('2027-10-31T00:50:00Z') };
    assert.strictEqual(Date.parse(T.addTask({ text: 'x', in_minutes: 60 }, autumn).due) - autumn.now, 3600000);
  });

  await check('сводка: tasksForToday — просроченные и сегодняшние по порядку, без записи в файл', () => {
    const o = box('2026-12-25T07:00:00');
    assert.deepStrictEqual(T.tasksForToday(o), { overdue: [], today: [] });
    T.addTask({ text: 'вечер', date: 'today', time: '20:00' }, o);
    T.addTask({ text: 'утро', date: 'today', time: '08:00' }, o);
    T.addTask({ text: 'завтра', date: 'tomorrow', time: '00:00' }, o);
    T.addTask({ text: 'без срока' }, o);
    const done = T.addTask({ text: 'сделано', date: 'today', time: '21:00' }, o);
    T.doneTask(done.id, true, o);
    const before = fs.readFileSync(o.file, 'utf8');
    const got = T.tasksForToday({ ...o, now: at('2026-12-25T09:00:00') });
    assert.deepStrictEqual([got.overdue.map((x) => x.text), got.today.map((x) => x.text)], [['утро'], ['вечер']]);
    assert.strictEqual(fs.readFileSync(o.file, 'utf8'), before);
  });

  await check('правка: текст, срок, повтор, убрать срок; сделать и вернуть; отложить', () => {
    const o = box(THU);
    const x = T.addTask({ text: 'отчёт', date: 'tomorrow', time: '9:00' }, o);
    assert.strictEqual(local(T.editTask(x.id, { time: '10:00' }, o).due), '2026-12-25 10:00');
    assert.strictEqual(local(T.editTask(x.id, { date: '+2' }, o).due), '2026-12-26 10:00');
    assert.strictEqual(T.editTask(x.id, { text: 'отчёт 2' }, o).text, 'отчёт 2');
    assert.strictEqual(T.editTask(x.id, { repeat: 'week' }, o).repeat, 'week');
    assert.strictEqual(local(T.editTask(x.id, { in_minutes: 30 }, o).due), '2026-12-24 23:20');
    assert.strictEqual(local(T.doneTask(x.id, true, { ...o, now: at('2026-12-26T10:01:00') }).due), '2027-01-02 10:00', '«отложи» сдвинуло сам повтор');
    assert.strictEqual(T.editTask(x.id, { repeat: 'none' }, o).repeat, null);
    assert.throws(() => T.editTask(x.id, {}, o), /Нечего менять/);
    assert.throws(() => T.editTask(77, { text: 'x' }, o), /№77 нет/);
    assert.strictEqual(T.editTask(x.id, { date: 'none' }, o).due, null);
    assert.strictEqual(T.doneTask(x.id, true, o).group, 'done');
    assert.strictEqual(T.editTask(x.id, { text: 'отчёт 3', repeat: 'none' }, o).group, 'done', 'правка текста открыла сделанное');
    assert.strictEqual(T.doneTask(x.id, false, o).group, 'none');
    assert.strictEqual(local(T.snoozeTask(x.id, '10m', o).due), '2026-12-24 23:00');
    assert.strictEqual(local(T.snoozeTask(x.id, '1h', o).due), '2026-12-24 23:50');
    assert.strictEqual(local(T.snoozeTask(x.id, 'morning', o).due), '2026-12-25 09:00');
    assert.strictEqual(local(T.snoozeUntil('morning', at('2026-12-25T01:00:00'))), '2026-12-25 09:00');
  });

  await check('срок подошёл: один раз; отложенное напомнит снова; пропущенные разы повтора — одним', () => {
    const o = box('2026-12-25T07:00:00');
    const one = T.addTask({ text: 'чай', in_minutes: 20 }, o);
    T.addTask({ text: 'зарядка', time: '07:10', repeat: 'day' }, o);
    const claim = (t) => T.claimDue({ ...o, now: at(t) }).map((x) => `${x.text} ${local(x.due)}`);
    assert.deepStrictEqual(claim('2026-12-25T07:05:00'), []);
    assert.deepStrictEqual(claim('2026-12-25T07:30:00'), ['зарядка 2026-12-25 07:10', 'чай 2026-12-25 07:20']);
    assert.deepStrictEqual(claim('2026-12-25T07:30:00'), []);
    assert.deepStrictEqual(claim('2026-12-25T06:00:00'), [], 'часы перевели назад — напомнило снова');
    T.snoozeTask(one.id, '10m', { ...o, now: at('2026-12-25T07:30:00') });
    assert.deepStrictEqual(claim('2026-12-25T07:41:00'), ['чай 2026-12-25 07:40']);
    assert.deepStrictEqual(claim('2026-12-29T12:00:00'), ['зарядка 2026-12-29 07:10']); // четыре дня не включали
    T.doneTask(one.id, true, o);
    T.doneTask(one.id, false, { ...o, now: at('2026-12-29T12:00:00') });
    assert.deepStrictEqual(claim('2026-12-29T12:01:00'), []);
  });

  await check('битый файл: сохранён рядом байт в байт, целые дела на месте; ошибка диска файл не трогает', () => {
    const o = box(THU);
    const dir = path.dirname(o.file);
    const copies = () => fs.readdirSync(dir).filter((f) => f.startsWith('tasks.broken-'));
    fs.mkdirSync(dir);
    fs.writeFileSync(o.file, '{"items": [{"id": 1, "te');
    assert.deepStrictEqual(T.listTasks(o).none, []);
    assert.strictEqual(copies().length, 1);
    assert.strictEqual(fs.readFileSync(path.join(dir, copies()[0]), 'utf8'), '{"items": [{"id": 1, "te');
    assert.match(T.brokenNote(), /tasks\.broken-/);
    T.addTask({ text: 'целое' }, o);
    const raw = JSON.parse(fs.readFileSync(o.file, 'utf8'));
    raw.items.push({ id: 5, text: 'испорчено', at: 'вчера' });
    fs.writeFileSync(o.file, JSON.stringify(raw));
    assert.strictEqual(T.addTask({ text: 'новое' }, o).id, 2);
    assert.deepStrictEqual(T.listTasks(o).none.map((x) => x.text), ['целое', 'новое']);
    assert.strictEqual(copies().length, 2);
    // Вместо файла — папка: не «дел нет», а ошибка.
    const p = box(THU);
    fs.mkdirSync(p.file, { recursive: true });
    assert.throws(() => T.addTask({ text: 'x' }, p));
    assert.ok(fs.statSync(p.file).isDirectory());
  });

  await check('две копии программы: 8 процессов пишут и забирают сразу — ничего не потеряно и не задвоено', async () => {
    const o = box(THU);
    T.addTask({ text: 'общее', in_minutes: 1 }, o);
    fs.writeFileSync(path.join(path.dirname(o.file), 'tasks.lock'), ''); // замок упавшей копии
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(path.join(path.dirname(o.file), 'tasks.lock'), old, old);
    const code = `const T = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'core', 'tasks.js'))});
      const o = { file: ${JSON.stringify(o.file)}, now: ${o.now + 120000} };
      for (let i = 0; i < 5; i++) T.addTask({ text: 'дело' }, o);
      console.log(T.claimDue(o).length);`;
    const outs = await Promise.all(Array.from({ length: 8 }, () => new Promise((done) => {
      const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', () => done(Number(out)));
    })));
    assert.strictEqual(outs.reduce((a, b) => a + b, 0), 1, `уведомлений: ${outs}`);
    const all = Object.values(T.listTasks(o)).flat();
    assert.strictEqual(new Set(all.map((x) => x.id)).size, 41);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(o.file)), ['tasks.json']);
  });

  await check('инструмент: короткий, отвечает точным днём и временем, список с номерами и текущим временем', async () => {
    assert.ok(toolSchemaTokens(toolSchemas().filter((x) => x.name === 'todo')) < 260);
    const call = (input) => runTool('todo', input, {});
    assert.match(await call({ action: 'add', text: 'чай', in_minutes: 20 }), /^Напоминание создано: №1 чай — (сегодня|завтра), \S+, \d+ \S+, \d\d:\d\d$/);
    assert.match(await call({ action: 'add', text: 'купить кабель' }), /^Дело без срока записано: №2 купить кабель$/);
    assert.match(await call({ action: 'add', text: 'лекция', date: 'mon', time: '08:00', repeat: 'week' }), /понедельник, .*08:00 \(каждую неделю\)$/);
    const list = await call({ action: 'list' });
    assert.match(list, /^Сейчас сегодня, /);
    assert.match(list, /Без срока:\n- №2 купить кабель/);
    assert.match(await call({ action: 'done', id: '2' }), /^Сделано: №2/);
    assert.match(await call({ action: 'done', ids: [3] }), /^Сделано, следующий раз: №3 лекция — понедельник/);
    assert.match(await call({ action: 'list', text: 'КАБЕЛЬ' }), /Сделано:\n- №2/);
    assert.match(await call({ action: 'edit', id: 1, text: 'зелёный чай' }), /^Изменено: №1 зелёный чай — /);
    await assert.rejects(call({ action: 'edit', text: 'x' }), /Нужен id/);
    await assert.rejects(call({ action: 'delete', ids: [1, 99] }), /№99 нет/);
    assert.match(await call({ action: 'delete', id: 1 }), /^Удалено:\n- №1/);
    await assert.rejects(call({ action: 'x' }), /action/);
  });

  await check('права: создать и отметить — без вопроса, изменить и удалить одно — по режиму, несколько — всегда вопрос', () => {
    const verdict = (mode, input, extra = {}) => checkAction({ tool: 'todo', input }, { mode, workdir: TMP, ...extra }).verdict;
    for (const mode of ['ask', 'allow-edits', 'yolo']) {
      for (const action of ['add', 'list', 'done']) assert.strictEqual(verdict(mode, { action }), 'allow', `${mode} ${action}`);
      assert.strictEqual(verdict(mode, { action: 'delete', id: 1 }), mode === 'ask' ? 'ask' : 'allow');
      assert.strictEqual(verdict(mode, { action: 'edit', id: 1 }), mode === 'ask' ? 'ask' : 'allow');
      for (const ids of [[2, 3], '2,3']) assert.strictEqual(verdict(mode, { action: 'delete', ids }, { alwaysAllow: [{ tool: 'todo' }] }), 'ask', mode);
      assert.strictEqual(verdict(mode, { action: 'delete', id: 2 }, { tasksDeleted: 1, alwaysAllow: [{ tool: 'todo' }] }), 'ask', mode);
    }
    const d = checkAction({ tool: 'todo', input: { action: 'delete', ids: [2, 3] } }, { mode: 'yolo', workdir: TMP });
    assert.match(d.reason, /№2 купить кабель\n.*№3 лекция/);
    assert.strictEqual(d.offerAlways, false);
  });

  await check('файл дел закрыт для файловых инструментов, и копии тоже', async () => {
    const home = process.env.D3M3NK0_HOME;
    fs.writeFileSync(path.join(home, 'tasks.broken-1.json'), '{}');
    for (const name of ['tasks.json', 'tasks.broken-1.json']) {
      for (const [tool, input] of [['read_file', {}], ['write_file', { content: 'x' }], ['edit_file', { old_string: 'a', new_string: 'b' }]]) {
        await assert.rejects(runTool(tool, { path: path.join(home, name), ...input }, { workdir: home, allowOutside: true }), /Доступ закрыт/, `${tool} ${name}`);
      }
    }
    assert.ok(!(await runTool('list_dir', { path: home }, { workdir: home })).includes('tasks.'));
  });

  await check('агент: время в каждом сообщении, прошлые не меняются; второе удаление за ход спрашивает и в yolo', async () => {
    const msgs = [{ role: 'user', time: 'четверг, 09:00', blocks: [{ type: 'text', text: 'пометка', note: true }, { type: 'text', text: 'привет' }] }, { role: 'user', blocks: [{ type: 'text', text: 'старое' }] }];
    assert.deepStrictEqual(prepareForRequest(msgs, 0).map((m) => m.blocks.at(-1).text), ['[четверг, 09:00]\nпривет', 'старое']);
    assert.strictEqual(msgs[0].blocks[1].text, 'привет');

    const [a, b] = ['раз', 'два'].map((text) => T.addTask({ text }).id);
    const fake = await startFakeLlm();
    const asked = [];
    const agent = new Agent({
      config: { provider: 'openai', model: 'm', baseUrl: fake.url('stream'), workdir: TMP, permissionMode: 'yolo', reminders: true },
      session: null, mcp: null, emit: () => {}, askPermission: async (q) => { asked.push(q); return false; },
    });
    try {
      await agent.send(`вызови {"name":"todo","input":{"action":"delete","id":${a}}}`);
      assert.strictEqual(asked.length, 0);
      const sent = JSON.stringify(fake.requests[0].body ?? fake.requests[0]);
      assert.match(sent, /\[\S+, \d{1,2} \S+ 20\d\d г\., \d\d:\d\d\]/);
      assert.ok(!sent.includes('два'), 'текст дел попал в запрос сам');
      agent.tasksDeleted = 1;
      assert.strictEqual(agent.checkAction({ tool: 'todo', input: { action: 'delete', id: b } }).verdict, 'ask');
    } finally {
      await fake.close?.();
    }
    assert.ok(T.listTasks().none.some((x) => x.id === b));
  });

  await check('выключено (так по умолчанию): инструмента у модели нет, вызов — понятный отказ', async () => {
    const { DEFAULTS } = require('../src/core/config');
    assert.strictEqual(DEFAULTS.reminders, false);
    const has = (config) => new Agent({ config: { provider: 'openai', model: 'm', baseUrl: 'http://127.0.0.1:9', workdir: TMP, ...config }, session: null, mcp: null }).toolDefs.some((x) => x.name === 'todo');
    assert.deepStrictEqual([has({}), has({ reminders: false }), has({ reminders: true })], [false, false, true]);
    await assert.rejects(runTool('todo', { action: 'add', text: 'x' }, { reminders: false }), /Напоминания выключены/);
  });

  /* ------------------------------- уведомления ------------------------------ */

  /** Программа с подставными часами: { r, shown, opened, clock }. */
  const program = (o, { win = true } = {}) => {
    const shown = [];
    const opened = [];
    const sounds = [];
    class Notification {
      static isSupported() { return true; }
      constructor(opts) { Object.assign(this, opts); }
      on(name, fn) { this[name] = fn; }
      show() { shown.push(this); }
      close() { this.closed = true; }
    }
    const w = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true, restore() {}, show() {}, focus() {} };
    const notifier = createNotifier({ Notification, getWindow: () => (win ? w : null), tr: require('../src/i18n/i18n').tr, onOpen: () => {}, onTasks: (ids) => opened.push(ids), onSound: (k) => sounds.push(k) });
    const clock = { now: o.now };
    const changes = [];
    const r = createReminders({ canShow: notifier.canShow, show: notifier.reminder, onChange: () => changes.push(1), now: () => clock.now, file: o.file });
    return { r, shown, opened, sounds, clock, notifier, changes };
  };

  await check('уведомление: в срок и в фокусе, со звуком; ответ и возврат в окно его не убирают; клик открывает дело', () => {
    const o = box(THU);
    const x = T.addTask({ text: 'чай', in_minutes: 1 }, o);
    const p = program(o);
    p.r.check();
    assert.strictEqual(p.shown.length, 0);
    p.clock.now += 60000;
    p.r.check();
    p.r.check();
    assert.deepStrictEqual(p.shown.map((s) => [s.title, s.body, s.silent]), [['d3m3nk0: напоминание', 'чай', true]]);
    assert.deepStrictEqual(p.sounds, ['remind']);
    assert.strictEqual(p.changes.length, 1);
    p.notifier.updateFound('9');
    p.notifier.clear();
    assert.ok(!p.shown[0].closed);
    p.shown[0].click();
    assert.deepStrictEqual(p.opened, [[x.id]]);
  });

  await check('уведомление: пропущенное за время простоя — одним; две копии — одно; без окна дела ждут', () => {
    const o = box(THU);
    for (let i = 1; i <= 5; i++) T.addTask({ text: `дело ${i}`, in_minutes: i }, o);
    o.now = at('2026-12-26T10:00:00');
    program(o, { win: false }).r.check();
    const [p, q] = [program(o), program(o)];
    p.r.check();
    q.r.check();
    assert.strictEqual(p.shown.length, 1);
    assert.strictEqual(q.shown.length, 0);
    assert.strictEqual(p.shown[0].title, 'd3m3nk0: пропущенные напоминания, 5');
    assert.match(p.shown[0].body, /^дело 1 — четверг, 24 декабря, 22:51\n.*\n.*\nи ещё 2$/);
  });

  await check('уведомление: таймер срабатывает сам и видит дело, добавленное другим процессом', async () => {
    const o = box(THU);
    const p = program(o);
    o.now = p.clock.now = Date.now();
    p.r.start();
    try {
      const clock = setInterval(() => (p.clock.now = Date.now()), 10);
      T.addTask({ text: 'скоро', in_minutes: 0.01 }, { file: o.file });
      p.r.wake();
      for (let i = 0; i < 60 && !p.shown.length; i++) await new Promise((r) => setTimeout(r, 50));
      clearInterval(clock);
      assert.strictEqual(p.shown.length, 1);
    } finally {
      p.r.stop();
    }
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? '\nДела: есть ошибки' : '\nДела: всё в порядке');
  process.exitCode = failed ? 1 : 0;
}

main();
