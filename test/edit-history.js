'use strict';

/**
 * Откат правок (src/core/edit-history.js) и его путь через агента: прежние версии,
 * возврат одной правки и всего ответа, отмена возврата, уборка копий.
 * Запуск: node test/edit-history.js (входит в npm test).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-undo-')));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');

const { EditHistory, targetOf, pruneHistory, MAX_FILE, KEEP_DAYS } = require('../src/core/edit-history');
const { UNDO_DIR, CONFIG_FILE, loadConfig } = require('../src/core/config');
const { Session } = require('../src/core/session');
const { Agent } = require('../src/core/agent');
const { runTool } = require('../src/core/tools');
const { startFakeLlm } = require('./helpers/fake-llm');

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

const work = path.join(TMP, 'work');
fs.mkdirSync(work, { recursive: true });
const at = (name) => path.join(work, name);
const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : null);
let chats = 0;
const history = () => new EditHistory(`test-${++chats}`);
/** Правка, как её делает агент. */
function edit(h, name, text, turn = 't1') {
  const point = h.before(targetOf(name, work));
  fs.writeFileSync(at(name), text);
  return h.after(point, turn);
}

async function main() {
  await check('возврат одной правки и отмена возврата; байты сохраняются как есть', () => {
    const h = history();
    const raw = Buffer.from([0xff, 0xfe, 0x00, 0x0d, 0x0a, 0xc0]);
    fs.writeFileSync(at('a.bin'), raw);
    const e = edit(h, 'a.bin', 'новое');
    const back = h.revert({ ids: [e.id] });
    assert.deepStrictEqual(fs.readFileSync(at('a.bin')), raw);
    h.revert({ ids: back.done.map((f) => f.id) });
    assert.strictEqual(read('a.bin'), 'новое');
  });

  await check('возврат ответа: несколько правок файла, созданный файл удаляется, другой ход не тронут', () => {
    const h = history();
    fs.writeFileSync(at('b.txt'), '0');
    edit(h, 'b.txt', '1', 'old');
    edit(h, 'b.txt', '2');
    edit(h, 'b.txt', '3');
    edit(h, 'made.txt', 'создан');
    assert.ok(h.plan({ turn: 't1' }).every((f) => !f.changed && !f.same));
    const res = h.revert({ turn: 't1' });
    assert.deepStrictEqual([read('b.txt'), read('made.txt'), res.failed], ['1', null, []]);
    assert.strictEqual(res.done.find((f) => f.removed)?.file, at('made.txt'));
    assert.strictEqual(h.revert({ turn: 't1' }).same, 2, 'второй раз возвращать нечего');
    h.revert({ ids: res.done.map((f) => f.id) });
    assert.deepStrictEqual([read('b.txt'), read('made.txt')], ['3', 'создан']);
  });

  await check('чужие изменения замечены: после правки и между правками', () => {
    const h = history();
    fs.writeFileSync(at('c.txt'), '0');
    const first = edit(h, 'c.txt', '1');
    fs.writeFileSync(at('c.txt'), 'человек');
    assert.strictEqual(h.plan({ turn: 't1' })[0].changed, true);
    edit(h, 'c.txt', '2');
    assert.strictEqual(h.plan({ turn: 't1' })[0].changed, true, 'правка человека между двумя правками агента');
    assert.strictEqual(h.plan({ ids: [first.id] })[0].changed, true);
  });

  await check('запись без изменений не считается правкой; испорченная копия не попадает в файл', () => {
    const h = history();
    fs.writeFileSync(at('d.txt'), 'x');
    assert.strictEqual(edit(h, 'd.txt', 'x'), null);
    const e = edit(h, 'd.txt', 'y');
    fs.writeFileSync(path.join(h.dir, e.before), 'мусор');
    const res = h.revert({ ids: [e.id] });
    assert.deepStrictEqual([res.done.length, res.failed.length, read('d.txt')], [0, 1, 'y']);
  });

  await check('большой файл: ошибка, а не копия; папка — без копии', () => {
    const h = history();
    fs.writeFileSync(at('big.bin'), '');
    fs.truncateSync(at('big.bin'), MAX_FILE + 1);
    assert.throws(() => h.before(at('big.bin')), /20/);
    fs.rmSync(at('big.bin'));
    assert.strictEqual(h.before(work), null);
  });

  await check('папку заменили ссылкой: возврат не пишет в чужое место', () => {
    const h = history();
    fs.mkdirSync(at('dir'));
    fs.mkdirSync(path.join(TMP, 'other'));
    fs.writeFileSync(at('dir/f.txt'), '0');
    const e = edit(h, 'dir/f.txt', '1');
    fs.rmSync(at('dir'), { recursive: true });
    fs.symlinkSync(path.join(TMP, 'other'), at('dir'), 'junction');
    assert.strictEqual(h.revert({ ids: [e.id] }).failed.length, 1);
    assert.deepStrictEqual(fs.readdirSync(path.join(TMP, 'other')), []);
  });

  await check('уборка: старые копии и лишнее сверх предела; чат удалён — копии тоже', async () => {
    const dir = path.join(TMP, 'prune');
    const make = (name, days) => {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      const f = path.join(dir, name, 'index.jsonl');
      fs.writeFileSync(f, 'x'.repeat(100));
      const t = Date.now() / 1000 - days * 86400;
      fs.utimesSync(f, t, t);
    };
    make('new', 0);
    make('mid', 2);
    make('old', KEEP_DAYS + 1);
    pruneHistory({ dir });
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['mid', 'new']);
    pruneHistory({ dir, maxTotal: 150 });
    assert.deepStrictEqual(fs.readdirSync(dir), ['new']);

    const s = new Session();
    fs.mkdirSync(path.join(UNDO_DIR, s.id), { recursive: true });
    await Session.remove(s.id);
    assert.ok(!fs.existsSync(path.join(UNDO_DIR, s.id)));
  });

  await check('инструменты агента не ходят в папку копий', async () => {
    fs.mkdirSync(UNDO_DIR, { recursive: true });
    await assert.rejects(runTool('list_dir', { path: UNDO_DIR }, { workdir: work, allowOutside: true }), /Доступ закрыт/);
  });

  const fake = await startFakeLlm({ chunkDelayMs: 1 });
  const make = (session, events = [], extra = {}) => new Agent({
    config: { ...loadConfig(), provider: 'openai', model: 'model-ok', baseUrl: fake.url('stream'), apiKey: 'test', workdir: work, permissionMode: 'yolo', memory: false, ...extra },
    session, emit: (e) => events.push(e), askPermission: async () => true,
    mcp: { toolSchemas: () => [], status: [] },
  });
  const call = (name, input) => `вызови ${JSON.stringify({ name, input })}`;

  await check('агент: правка записана в событие и журнал, модель узнаёт о возврате один раз', async () => {
    fs.writeFileSync(at('e.txt'), 'было');
    const events = [];
    const session = new Session(undefined, { workdir: work });
    const agent = make(session, events);
    await agent.send(call('write_file', { path: 'e.txt', content: 'стало' }));
    assert.strictEqual(read('e.txt'), 'стало', JSON.stringify(events.filter((e) => e.type === 'error')));
    const { edit: e } = events.find((x) => x.type === 'tool_end');
    assert.ok(e.id && e.turn);
    const saved = Session.load(session.id).messages.find((m) => m.edits);
    assert.deepStrictEqual(Object.values(saved.edits), [e]);

    assert.strictEqual(agent.edits.lastTurn(), e.turn);
    assert.ok(agent.ownFiles.has(at('e.txt')));
    agent.undoEdits({ turn: e.turn });
    assert.strictEqual(read('e.txt'), 'было');
    assert.ok(!agent.ownFiles.has(at('e.txt')), 'файл снова чужой: замена целиком спросит');
    assert.strictEqual(agent.edits.lastTurn(), null);

    // Окно закрыли до следующего сообщения: пометка не теряется.
    const reopened = make(new Session(session.id));
    reopened.loadHistory(Session.load(session.id).messages);
    await reopened.send('привет');
    assert.match(fake.requests.at(-1).text, /e\.txt[^]*привет/);
    await reopened.send('ещё');
    assert.doesNotMatch(fake.requests.at(-1).text, /e\.txt/);
  });

  await check('агент: файл с ключами не копируется, пока идёт ответ — возврат отказывает', async () => {
    fs.writeFileSync(CONFIG_FILE, '{"apiKey":"секрет"}');
    const session = new Session(undefined, { workdir: work });
    const agent = make(session);
    await agent.send(call('write_file', { path: CONFIG_FILE, content: 'x' }));
    assert.match(fs.readFileSync(CONFIG_FILE, 'utf8'), /секрет/);
    assert.ok(!fs.existsSync(path.join(UNDO_DIR, session.id)), 'ключи попали в копии');
    const turn = agent.send('долго');
    assert.throws(() => agent.undoEdits({ turn: 'x' }));
    agent.abort();
    await turn;
  });

  await fake.close?.();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nПровалено: ${failed}` : '\nОткат правок: всё прошло');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
