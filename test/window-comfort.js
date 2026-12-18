'use strict';

/**
 * Удобство окна в настоящем Electron: фото профиля, режим доступа в шапке,
 * сворачивание работы агента, очередь сообщений, контекст, поиск, память.
 * Как в window-attachments.js: нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, pngBytes } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS; // папка для снимков, если нужно посмотреть глазами
const say = (text) => `document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click();`;
const IDLE = `!document.body.classList.contains('busy')`;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 20, slowDelayMs: 60 });
  const opts = {
    title: 'удобство окна',
    config: { baseUrl: fake.url('stream') },
    prepare: ({ tmp }) => fs.writeFileSync(path.join(tmp, 'me.png'), pngBytes(90, 60, [40, 120, 200])),
  };
  return withWindow(opts, async ({ evaluate, inMain, until, check, shot, tmp, home, work }) => {
    const snap = (name) => (SHOTS ? shot(path.join(SHOTS, `${name}.png`)) : null);

    await check('фото профиля: выбрать в настройках, видно внизу слева, убрать — снова буква', async () => {
      await inMain(`electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(path.join(tmp, 'me.png'))}] });`);
      await evaluate(`openSettings('profile')`);
      await evaluate(`document.getElementById('avatar-pick').click()`);
      await until(`document.querySelector('#pf-avatar img')?.naturalWidth === 256 && !!document.querySelector('#s-avatar img')`);
      assert.ok(fs.existsSync(path.join(home, 'avatar.png')));
      await snap('avatar');
      await evaluate(`document.getElementById('avatar-clear').click()`);
      await until(`!document.querySelector('#pf-avatar img') && document.getElementById('pf-avatar').textContent.length === 1`);
      assert.ok(!fs.existsSync(path.join(home, 'avatar.png')), 'файл фото остался');
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('режим доступа: в шапке, меняется без настроек, yolo красный, сохраняется', async () => {
      assert.strictEqual(await evaluate(`document.getElementById('mode-badge').textContent`), 'ask');
      const before = await evaluate(`getComputedStyle(document.getElementById('mode-badge')).color`);
      await evaluate(`document.getElementById('mode-badge').click()`);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#mode-menu .mode-item')].map((b) => b.dataset.mode)`), ['ask', 'allow-edits', 'yolo']);
      await snap('mode');
      await evaluate(`document.querySelector('#mode-menu [data-mode=yolo]').click()`);
      await until(`document.getElementById('mode-badge').textContent === 'yolo' && document.getElementById('mode-menu').hidden`);
      await until(`getComputedStyle(document.getElementById('mode-badge')).color !== ${JSON.stringify(before)}`, 2000); // цвет меняется плавно
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).permissionMode, 'yolo');
      assert.strictEqual((await evaluate(`window.d3.setMode('root')`)).ok, false);
      await evaluate(`window.d3.setMode('ask').then(refreshConfig)`);
    });

    // --- следующие проверки ---
  });
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('пропущено: D3M3NK0_NO_GUI=1 (нужен рабочий стол для окна Electron)');
} else {
  main().then(
    (ok) => process.exit(ok ? 0 : 1),
    (e) => {
      console.log(`FAIL удобство окна: ${e.message}`);
      process.exit(1);
    },
  );
}
