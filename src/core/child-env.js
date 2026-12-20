'use strict';

/**
 * Окружение для дочерних процессов: run_command и MCP-серверов (issue #6).
 *
 * Раньше им отдавалось всё окружение d3m3nk0 (`env: process.env`), а с ним —
 * ANTHROPIC_API_KEY, OPENAI_API_KEY, GITHUB_TOKEN и прочее, что лежит в
 * окружении пользователя. Модель могла прочитать их одной командой (`set`,
 * `env`), а MCP-сервер получал их без спроса.
 *
 * Теперь передаётся только белый список:
 *   1. системные переменные, без которых не работают оболочка, npx, git
 *      (PATH, SystemRoot, ComSpec, PATHEXT, TEMP, USERPROFILE, APPDATA, HOME…),
 *      программы на видеокарте (DriverData, CUDA_PATH) и Java (JAVA_HOME);
 *   2. имена из `envPassthrough` в config.json — явно разрешённые
 *      пользователем. Имя, похожее на ключ (KEY, TOKEN, SECRET, PASSWORD…),
 *      так не пропускается никогда;
 *   3. для MCP-сервера — его собственный `env` из конфига, как есть: это
 *      значения, которые пользователь вписал именно для этого сервера.
 *
 * В Windows имена переменных не зависят от регистра (`Path` и `PATH` — одно и
 * то же), поэтому сравнение идёт без учёта регистра, а исходное написание
 * имени сохраняется.
 */

// Системные переменные. Сравнение — в верхнем регистре.
const BASE_ALLOW = [
  // общие
  'PATH', 'TEMP', 'TMP', 'TMPDIR', 'TZ', 'LANG', 'LANGUAGE', 'TERM', 'COLORTERM', 'NO_COLOR',
  // POSIX
  'HOME', 'USER', 'LOGNAME', 'SHELL',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  // Windows: оболочка, система, профиль пользователя
  'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'OS',
  'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'PUBLIC',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
  'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION',
  'NUMBER_OF_PROCESSORS', 'COMPUTERNAME', 'PSMODULEPATH',
  // Windows: сеанс и защита поиска программ в текущей папке
  'LOGONSERVER', 'SESSIONNAME', 'USERDOMAIN_ROAMINGPROFILE', 'NODEFAULTCURRENTDIRECTORYINEXEPATH',
  // видеокарта: папка данных драйверов и CUDA Toolkit (нужны программам на GPU)
  'DRIVERDATA', 'CUDA_PATH',
  // папка Java: без неё плагин разбора (REA с Ghidra) не находит Java, даже если она есть в PATH
  'JAVA_HOME',
];
const BASE_SET = new Set(BASE_ALLOW);
// Локаль: LC_ALL, LC_CTYPE и т. п.; версии CUDA: CUDA_PATH_V13_0 и т. п.
const BASE_PREFIXES = ['LC_', 'CUDA_PATH_V'];

// Имя похоже на секрет — через envPassthrough не пропускаем.
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|AUTH|COOKIE|PRIVATE/i;

function isSecretName(name) {
  return SECRET_NAME.test(String(name));
}

function isBaseAllowed(name) {
  const up = String(name).toUpperCase();
  return BASE_SET.has(up) || BASE_PREFIXES.some((p) => up.startsWith(p));
}

/**
 * Разобрать envPassthrough из конфига: список имён без секретов.
 * Возвращает { allowed: Set(верхний регистр), rejected: [имена-секреты] }.
 */
function parsePassthrough(list) {
  const allowed = new Set();
  const rejected = [];
  if (!Array.isArray(list)) return { allowed, rejected };
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (!name) continue;
    if (isSecretName(name)) rejected.push(name);
    else allowed.add(name.toUpperCase());
  }
  return { allowed, rejected };
}

/**
 * Собрать окружение дочернего процесса.
 *
 * @param {object} [opts]
 * @param {string[]} [opts.passthrough] — envPassthrough из конфига
 * @param {object} [opts.extra] — явные переменные (env MCP-сервера), как есть
 * @param {object} [opts.base] — исходное окружение, по умолчанию process.env
 * @param {string} [opts.platform] — для тестов, по умолчанию process.platform
 */
function childEnv(opts = {}) {
  const base = opts.base || process.env;
  const platform = opts.platform || process.platform;
  const { allowed } = parsePassthrough(opts.passthrough);
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (typeof value !== 'string') continue;
    // Функции bash (`() { … }`) — путь для shellshock, не передаём.
    if (value.startsWith('()')) continue;
    const up = name.toUpperCase();
    if (isBaseAllowed(name) || allowed.has(up)) env[name] = value;
  }
  const extra = opts.extra && typeof opts.extra === 'object' ? opts.extra : {};
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined || value === null) continue;
    if (platform === 'win32') {
      // `PATH` из конфига должен заменить `Path` из системы, а не лечь рядом:
      // какой из двух увидит процесс в Windows — не определено.
      for (const k of Object.keys(env)) {
        if (k.toUpperCase() === name.toUpperCase()) delete env[k];
      }
    }
    env[name] = String(value);
  }
  return env;
}

module.exports = { childEnv, parsePassthrough, isSecretName, isBaseAllowed, BASE_ALLOW };
