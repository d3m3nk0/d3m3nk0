'use strict';

/**
 * Автозапуск локального сервера модели (Ollama, PolyStrata и т. п.).
 *
 * У профиля может быть startCommand — полный путь к .bat/.cmd/.exe, который
 * поднимает сервер. Если сервер профиля не отвечает, файл запускается в
 * отдельном свёрнутом окне (закрыть окно — остановить сервер), и мы ждём,
 * пока сервер не ответит на GET /v1/models.
 *
 * Запускаем только когда сервер недоступен (нет соединения). Если сервер
 * отвечает, но с ошибкой (нет модели, неверный ключ), второй копии не будет.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tr } = require('../i18n/i18n');
const { probeProfile } = require('./profiles');

const START_TIMEOUT_MS = 300000; // большая модель читается с диска минуту-две
const POLL_MS = 2000;
const QUICK_PROBE_MS = 3000;

/**
 * Запустить файл сервера в отдельном свёрнутом окне, не дожидаясь его.
 *
 * На Windows путь не вклеивается в строку команды cmd: там «%…%» раскрылось
 * бы как переменная. Путь и папка передаются через переменные окружения и
 * подставляются cmd уже как значения — повторно они не разбираются, а «&», «^»
 * и пробелы внутри кавычек остаются буквами (кавычки в путях Windows невозможны).
 * spawnFn и platform подменяются в тестах.
 * onError(e) — запуск не удался (нет прав, не исполняемый файл): ждать
 * ответа сервера тогда бессмысленно.
 */
function launchServer(file, { spawnFn = spawn, platform = process.platform, onError = () => {} } = {}) {
  const cwd = path.dirname(file);
  let child;
  if (platform === 'win32') {
    // start "заголовок" /min /d "папка" "файл" — своё окно консоли, свёрнутое.
    child = spawnFn('cmd.exe', ['/d /c start "d3m3nk0 server" /min /d "%D3M3NK0_START_DIR%" "%D3M3NK0_START_FILE%"'], {
      cwd,
      env: { ...process.env, D3M3NK0_START_DIR: cwd, D3M3NK0_START_FILE: file },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  } else {
    child = spawnFn(file, [], { cwd, detached: true, stdio: 'ignore' });
  }
  child.on('error', (e) => onError(e));
  child.unref();
}

const pending = new Map(); // адрес и файл → Promise: два вызова подряд не запускают две копии

/**
 * Убедиться, что сервер профиля отвечает; при необходимости запустить его.
 * Возвращает результат probeProfile (+ started: true, если запускали сами).
 *   onStatus(text) — сообщения для человека: «Запускаю…», «готов».
 *   onStage(stage) — ход для заставки окна: 'start' — файл запущен, 'load' — сервер
 *     ещё не отвечает: он открывает порт (или перестаёт отвечать 503), когда прочитал модель.
 *   probe, launch, sleep — подменяются в тестах.
 */
async function ensureServer(profile, opts = {}) {
  const {
    onStatus = () => {},
    onStage = () => {},
    timeoutMs = START_TIMEOUT_MS,
    pollMs = POLL_MS,
    probe = probeProfile,
    launch = launchServer,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    probeTimeoutMs = QUICK_PROBE_MS,
  } = opts;
  const first = await probe(profile, { timeoutMs: probeTimeoutMs });
  if (first.ok || first.reachable !== false || !profile?.startCommand) return first;

  const key = `${profile.baseUrl}\n${profile.startCommand}`; // у другой модели на том же адресе ожидание своё
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    const file = profile.startCommand;
    if (!fs.existsSync(file)) return { ok: false, error: tr('Файл запуска сервера не найден: {file}', { file }) };
    onStatus(tr('Запускаю сервер модели: {file}', { file: path.basename(file) }));
    onStage('start');
    const t0 = Date.now();
    let spawnError = null;
    try {
      launch(file, {
        onError: (e) => {
          spawnError = e;
        },
      });
    } catch (e) {
      return { ok: false, error: tr('Не удалось запустить сервер модели: {error}', { error: e.message }) };
    }
    let last = first;
    while (Date.now() - t0 < timeoutMs) {
      await sleep(pollMs);
      // Процесс не запустился — не ждём пять минут ответа, которого не будет.
      if (spawnError) return { ok: false, error: tr('Не удалось запустить сервер модели: {error}', { error: spawnError.message }) };
      last = await probe(profile, { timeoutMs: probeTimeoutMs });
      if (last.ok) {
        onStatus(tr('Сервер модели готов за {sec} с', { sec: Math.round((Date.now() - t0) / 1000) }));
        return { ...last, started: true };
      }
      if (last.reachable !== false && !last.loading) return last; // отвечает, но с ошибкой — ждать нечего
      onStage('load');
    }
    return { ok: false, error: tr('Сервер модели не ответил за {sec} с после запуска', { sec: Math.round(timeoutMs / 1000) }) };
  })();
  pending.set(key, job);
  try {
    return await job;
  } finally {
    pending.delete(key);
  }
}

module.exports = { ensureServer, launchServer, START_TIMEOUT_MS };
