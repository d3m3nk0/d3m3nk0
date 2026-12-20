'use strict';

/**
 * Запуск d3m3nk0 с доверием системному хранилищу сертификатов.
 *
 * Антивирус или корпоративный прокси подменяет TLS своим корневым
 * сертификатом. Windows и Chrome ему доверяют, а Node — нет: он использует
 * собственный набор CA и падает с SELF_SIGNED_CERT_IN_CHAIN. Переменная
 * NODE_USE_SYSTEM_CA=1 переключает Node на хранилище ОС.
 *
 * Она читается только при старте процесса, поэтому выставить её изнутри
 * приложения нельзя — отсюда эта обёртка.
 *
 *   node scripts/launch.js app            десктопное окно
 *   node scripts/launch.js cli [запрос]   терминальный режим
 *
 * Заодно заканчивает обновление (src/core/updater.js): пока окно закрыто, ставит
 * новые библиотеки. Окно просит перезапуск кодом выхода RESTART_CODE.
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const { RESTART_CODE, finishUpdate } = require('../src/core/updater');

const mode = process.argv[2] || 'app';
const root = path.join(__dirname, '..');

const env = { ...process.env };
if (!env.NODE_USE_SYSTEM_CA) env.NODE_USE_SYSTEM_CA = '1';

const isCli = mode === 'cli';

/** Запустить и выйти с тем же кодом. */
function start(command, args) {
  const child = spawn(command, args, { stdio: 'inherit', env, cwd: process.cwd() });
  child.on('close', (code) => {
    // Новым процессом: после обновления и этот файл мог стать другим.
    if (!isCli && code === RESTART_CODE) return start(process.execPath, [__filename, 'app']);
    process.exit(code ?? 0);
  });
  child.on('error', (e) => {
    console.error(`Не удалось запустить ${isCli ? 'CLI' : 'Electron'}: ${e.message}`);
    process.exit(1);
  });
}

(async () => {
  if (isCli) return start(process.execPath, [path.join(root, 'cli.js'), ...process.argv.slice(3)]);
  await finishUpdate({ root });
  env.D3M3NK0_LAUNCHER = '1'; // окно знает, что его перезапустят
  start(require('electron'), [root]);
})();
