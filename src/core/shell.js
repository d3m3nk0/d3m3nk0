'use strict';

/**
 * Терминал боковой панели: одна живая оболочка (PowerShell в Windows, bash в
 * остальных), которой команды пишет человек. Агент сюда доступа не имеет: у него
 * свой run_command с проверками.
 *
 * Без псевдотерминала: команды идут в stdin, вывод — построчно. Папка и переменные
 * между командами сохраняются, а полноэкранные программы (vim, htop) здесь не
 * работают — для них отдельное окно (openWindow).
 *
 * Команда передаётся в base64 одной строкой: так многострочный текст, кавычки и
 * кириллица доходят как есть. После неё оболочка печатает метку с кодом и папкой.
 */

const { spawn, execFile, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { StringDecoder } = require('node:string_decoder');

const MARK = '\x1e';
const WIN = process.platform === 'win32';

/** Окружение человека как есть, кроме того, что относится к самому Electron. */
function shellEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ELECTRON_|D3M3NK0_|npm_)/i.test(k)) delete env[k];
  return env;
}

// Цвета и управление курсором: рисовать их негде.
// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, '');

function wrap(command, nonce, win) {
  const code = Buffer.from(command, 'utf8').toString('base64');
  if (win) {
    return `$global:LASTEXITCODE = 0; try { . ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${code}')))) 2>&1 | Out-Default } catch { $_ | Out-Default; $global:LASTEXITCODE = 1 }; ` +
      `[Console]::Out.Write([char]30 + '${nonce}:' + $global:LASTEXITCODE + ':' + $PWD.ProviderPath + [char]30)\n\n`;
  }
  return `eval "$(printf %s '${code}' | base64 -d)"; printf '\\036%s:%s:%s\\036' '${nonce}' "$?" "$PWD"\n`;
}

/**
 * @param onOutput (text)            кусок вывода
 * @param onState  ({ busy, cwd, code, closed }) команда началась, закончилась, оболочка закрылась
 */
function createShell({ onOutput, onState, win = WIN, bash = 'bash' }) {
  let child = null;
  let cwd = null;
  let busy = false;
  let nonce = '';
  let tail = ''; // начало метки, пришедшее не целиком

  const state = (extra = {}) => ({ busy, cwd, ...extra });

  function take(text) {
    tail += text;
    for (;;) {
      const at = tail.indexOf(MARK);
      if (at < 0) break;
      const end = tail.indexOf(MARK, at + 1);
      const own = (MARK + nonce).startsWith(tail.slice(at, at + 1 + nonce.length)) || tail.startsWith(MARK + nonce, at);
      if (own && end < 0 && tail.length - at < 40000) break; // метка ещё не дошла
      if (!own || end < 0) {
        onOutput(stripAnsi(tail.slice(0, at + 1).replace(MARK, '')));
        tail = tail.slice(at + 1);
        continue;
      }
      const [, code, dir] = tail.slice(at + 1, end).match(/^[^:]*:([^:]*):([\s\S]*)$/) || [];
      if (at) onOutput(stripAnsi(tail.slice(0, at)));
      tail = tail.slice(end + 1);
      busy = false;
      if (dir) cwd = dir;
      onState(state({ code: Number(code) || 0 }));
    }
    const hold = tail.indexOf(MARK);
    // Недописанный код цвета в конце куска подождёт продолжения.
    // eslint-disable-next-line no-control-regex
    const cut = hold >= 0 ? hold : tail.length - (/\x1b[^@-Z\\-_a-z]{0,30}$/.exec(tail)?.[0].length || 0);
    if (cut > 0) onOutput(stripAnsi(tail.slice(0, cut)));
    tail = tail.slice(cut);
  }

  function start(dir) {
    cwd = dir;
    nonce = crypto.randomBytes(8).toString('hex');
    tail = '';
    const me = win
      ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', '-'], { cwd, env: shellEnv(), windowsHide: true })
      : spawn(bash, ['--noprofile', '--norc'], { cwd, env: shellEnv(), detached: !WIN });
    child = me;
    for (const stream of [me.stdout, me.stderr]) {
      const dec = new StringDecoder('utf8');
      stream.on('data', (d) => me === child && take(dec.write(d)));
    }
    me.stdin.on('error', () => {}); // оболочка закрылась раньше, чем дошла команда
    const closed = (error) => {
      if (me !== child) return;
      child = null;
      busy = false;
      if (tail) onOutput(stripAnsi(tail.replaceAll(MARK, '')));
      tail = '';
      onState(state({ closed: true, error }));
    };
    me.on('error', (e) => closed(e.message));
    me.on('close', () => closed());
    // Вывод программ — в UTF-8, иначе кириллица придёт в кодировке консоли; полоса прогресса в текст не нужна.
    if (win) me.stdin.write('[Console]::OutputEncoding = $OutputEncoding = New-Object Text.UTF8Encoding $false; $ProgressPreference = "SilentlyContinue"\n\n');
  }

  /** sync — дождаться: программа закрывается, и отложенное завершение не успеет. */
  function stop({ sync = false } = {}) {
    const me = child;
    child = null;
    busy = false;
    tail = '';
    if (!me) return;
    const kill = ['taskkill', ['/pid', String(me.pid), '/T', '/F']];
    if (WIN && sync) spawnSync(...kill, { windowsHide: true, timeout: 5000 });
    else if (WIN) execFile(...kill, { windowsHide: true }, () => {});
    else {
      try {
        process.kill(-me.pid, 'SIGKILL'); // вместе с запущенным в ней
      } catch {
        me.kill('SIGKILL');
      }
    }
  }

  return {
    /** Выполнить команду; пока идёт прежняя — отдать строку ей (ответ на вопрос программы). */
    run(text, dir) {
      if (child && busy) {
        child.stdin.write(`${text}\n`);
        return;
      }
      if (!child) start(cwd && fs.existsSync(cwd) ? cwd : dir);
      busy = true;
      onState(state());
      child?.stdin.write(wrap(text, nonce, win));
    },
    /** Прервать: Ctrl+C через stdin не передать, поэтому оболочка начинается заново в той же папке. */
    interrupt() {
      if (!child || !busy) return false;
      stop();
      onState(state({ stopped: true }));
      return true;
    },
    stop,
    get cwd() {
      return cwd;
    },
    get busy() {
      return busy;
    },
  };
}

/** Настоящее окно PowerShell в папке dir (Windows). Путь — через окружение, см. autostart.js. */
function openWindow(dir, { spawnFn = spawn } = {}) {
  const child = spawnFn('cmd.exe', ['/d /c start "PowerShell" /d "%SHELL_DIR%" powershell.exe -NoLogo'], {
    cwd: dir, env: { ...shellEnv(), SHELL_DIR: dir }, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
  });
  child.on('error', () => {});
  child.unref();
}

module.exports = { createShell, openWindow, stripAnsi };
