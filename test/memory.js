'use strict';

/** Память и скиллы: запись, пределы, отказ от ключей, промпт, права. Всё — во временной папке. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-memory-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');
const M = require('../src/core/memory');
const S = require('../src/core/skills');
const A = require('../src/core/agents');
const { Session } = require('../src/core/session');
const { Agent, buildSystemPrompt } = require('../src/core/agent');
const { checkAction } = require('../src/core/rules');
const { runTool } = require('../src/core/tools');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const cfg = { provider: 'openai', model: 'm', baseUrl: 'http://127.0.0.1:9', workdir: TMP, permissionMode: 'ask' };

async function main() {
  await check('память: добавить, заменить, удалить; неоднозначный old — отказ', async () => {
    await runTool('memory', { action: 'add', target: 'user', text: 'Говорит по-русски' }, {});
    await runTool('memory', { action: 'add', target: 'user', text: 'Любит короткие ответы' }, {});
    assert.strictEqual(M.readMemory().user, 'Говорит по-русски\n§\nЛюбит короткие ответы');
    assert.match(M.editMemory({ action: 'add', target: 'user', text: 'Говорит по-русски' }), /уже есть/);
    M.editMemory({ action: 'replace', target: 'user', old: 'короткие', text: 'Любит точные ответы' });
    assert.throws(() => M.editMemory({ action: 'remove', target: 'user', old: 'о' }), /ровно в одной/);
    assert.throws(() => M.editMemory({ action: 'remove', target: 'user', old: '' }), /ровно в одной/);
    M.editMemory({ action: 'remove', target: 'user', old: 'Говорит' });
    assert.strictEqual(M.readMemory().user, 'Любит точные ответы');
    assert.throws(() => M.editMemory({ action: 'add', target: '__proto__', text: 'x' }), /target/);
  });

  await check('память: сверх предела и ключи не записываются, прежнее цело', () => {
    const before = M.readMemory();
    assert.throws(() => M.writeMemory('user', 'я'.repeat(M.LIMITS.user + 1)), /пределе/);
    assert.throws(() => M.writeMemory('notes', 'ключ gsk_' + 'a'.repeat(40)), /ключ или токен/);
    assert.throws(() => M.saveMemory({ user: 'новое', notes: 'x'.repeat(M.LIMITS.notes + 1) }), /пределе/);
    assert.deepStrictEqual(M.readMemory(), before);
  });

  await check('память Hermes: находится, добавляется без повторов, чужие файлы не меняются', () => {
    const dir = path.join(TMP, 'hermes', 'memories');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'USER.md'), 'Любит точные ответы\r\n§\r\nЖивёт в Бельгии');
    const found = M.hermesMemory({ env: { HERMES_HOME: path.join(TMP, 'hermes') }, home: TMP });
    M.mergeMemory(found);
    M.mergeMemory(found);
    assert.strictEqual(M.readMemory().user, 'Любит точные ответы\n§\nЖивёт в Бельгии');
    assert.strictEqual(M.hermesMemory({ env: {}, home: path.join(TMP, 'нет') }), null);
  });

  await check('скиллы: сохранить, прочитать, обновить с прошлой версией; имя не выводит из папки', async () => {
    await runTool('skill_save', { name: 'make-pdf', description: 'Собрать PDF: когда\nпросят отчёт', content: '1. шаг' }, {});
    assert.deepStrictEqual(S.listSkills(), [{ name: 'make-pdf', description: 'Собрать PDF: когда просят отчёт' }]);
    assert.strictEqual(await runTool('skill_read', { name: 'make-pdf' }, {}), '1. шаг');
    S.saveSkill({ name: 'make-pdf', description: 'Собрать PDF', content: '1. другой' });
    assert.match(fs.readFileSync(path.join(S.DIR, 'make-pdf', 'SKILL.prev.md'), 'utf8'), /1\. шаг/);
    for (const name of ['../x', 'A', 'a/b', 'nul', '', '-a', undefined]) {
      assert.throws(() => S.saveSkill({ name, description: 'd', content: 'c' }), /Имя скилла/, String(name));
      assert.throws(() => S.readSkill(name), /Имя скилла/);
    }
    assert.throws(() => S.readSkill('no-such'), /make-pdf/);
    assert.strictEqual(S.parseSkill('---\nname: a\ndescription: Просто так\n---\nтекст').description, 'Просто так');
  });

  await check('промпт: память и имена скиллов есть, текста скилла нет; выключено — нет ни разделов, ни инструментов', () => {
    const on = buildSystemPrompt(cfg);
    assert.match(on, /Живёт в Бельгии/);
    assert.match(on, /- make-pdf: Собрать PDF/);
    assert.ok(!on.includes('1. другой'));
    assert.ok(on.indexOf('Живёт в Бельгии') < on.indexOf('Чьи указания выполнять:'), 'раздел о доверии должен идти после памяти');
    const off = { ...cfg, memory: false };
    assert.ok(!/Бельгии|make-pdf|skill_read/.test(buildSystemPrompt(off)));
    const names = (c) => new Agent({ config: c }).toolDefs.map((d) => d.name).filter((n) => /memory|skill/.test(n));
    assert.deepStrictEqual(names(cfg), ['memory', 'skill_read', 'skill_save']);
    assert.deepStrictEqual(names(off), []);
    const a = new Agent({ config: cfg });
    assert.strictEqual(a.contextParts().reduce((n, p) => n + p.tokens, 0), a.requestTokens());
  });

  await check('агенты: у добавленного своя пустая память и нет списка скиллов; главный прежний', async () => {
    const saved = { ...cfg, ...A.addAgent(cfg, '  Код\n ') };
    assert.deepStrictEqual(A.listAgents(saved).map((a) => a.name), [null, 'Код']);
    const own = A.agentConfig(saved);
    const prompt = buildSystemPrompt(own);
    assert.ok(!/Бельгии|make-pdf/.test(prompt), 'в промпте нового агента чужая память или список скиллов');
    assert.match(prompt, /всего 1\..*skill_read без name/);
    assert.match(await runTool('skill_read', {}, own), /^- make-pdf: Собрать PDF$/);
    assert.strictEqual(await runTool('skill_read', { name: 'make-pdf' }, own), '1. другой');
    await runTool('memory', { action: 'add', target: 'notes', text: 'Пишет на Rust' }, own);
    assert.strictEqual(M.readMemory(own.memoryDir).notes, 'Пишет на Rust');
    assert.ok(!M.readMemory().notes.includes('Rust'), 'запись попала к главному');
    assert.match(buildSystemPrompt(own), /Rust/);
    const a = new Agent({ config: own });
    assert.strictEqual(a.contextParts().reduce((n, p) => n + p.tokens, 0), a.requestTokens());
    assert.strictEqual(buildSystemPrompt(A.agentConfig({ ...saved, ...A.useAgent(saved, 'main') })), buildSystemPrompt(cfg));
  });

  await check('агенты: переименовать, удалить; чужой id и пустое имя — отказ; id не выводит из папки', () => {
    let c = { ...A.addAgent({}, 'Код') };
    const id = c.activeAgent;
    c = { ...c, ...A.renameAgent(c, id, 'Программист') };
    assert.strictEqual(A.findAgent(c, id).name, 'Программист');
    assert.throws(() => A.renameAgent(c, id, '  '), /пустым/);
    for (const fn of ['useAgent', 'removeAgent']) assert.throws(() => A[fn](c, 'a-net'), /не найден/);
    assert.throws(() => A.removeAgent(c, 'main'), /не найден/);
    assert.deepStrictEqual(A.removeAgent(c, id), { agents: [], activeAgent: null });
    const evil = { agents: [{ id: 'a-/../../x', name: 'x' }], activeAgent: 'a-/../../x' };
    assert.strictEqual(A.agentConfig(evil).memoryDir, undefined);
  });

  await check('агенты: чат помнит своего агента, у главного записи нет', () => {
    const talk = (opts) => {
      const s = new Session(undefined, { workdir: TMP, ...opts });
      s.append({ kind: 'message', message: { role: 'user', blocks: [{ type: 'text', text: 'привет' }] } });
      return Session.load(s.id).meta;
    };
    assert.strictEqual(talk({ agent: 'a-1' }).agent, 'a-1');
    assert.deepStrictEqual([talk({}).agent, talk({}).workdir], [null, TMP]);
    assert.ok(Session.list().some((s) => s.agent === 'a-1'));
  });

  await check('права: запись в память и скиллы спрашивает и в allow-edits, чтение скилла — нет', () => {
    const v = (tool, mode, alwaysAllow = []) => checkAction({ tool, input: {} }, { mode, workdir: TMP, alwaysAllow }).verdict;
    for (const tool of ['memory', 'skill_save']) {
      assert.deepStrictEqual([v(tool, 'ask'), v(tool, 'allow-edits'), v(tool, 'yolo')], ['ask', 'ask', 'allow'], tool);
      assert.strictEqual(v(tool, 'allow-edits', [{ tool }]), 'allow', '«Разрешать всегда» не действует');
    }
    assert.strictEqual(v('skill_read', 'ask'), 'allow');
  });
}

main().finally(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nПамять и скиллы: провалено ${failed}` : '\nПамять и скиллы: всё в порядке');
  process.exitCode = failed ? 1 : 0;
});
