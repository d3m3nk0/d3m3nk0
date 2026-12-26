'use strict';

/**
 * Настройки d3m3nk0.
 *
 * Хранятся в ~/.d3m3nk0/config.json (или в D3M3NK0_HOME).
 * Ключ API в репозиторий не попадает: файл лежит вне проекта.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const HOME = process.env.D3M3NK0_HOME || path.join(os.homedir(), '.d3m3nk0');
const CONFIG_FILE = path.join(HOME, 'config.json');
const SESSIONS_DIR = path.join(HOME, 'sessions');
const SECURITY_DIR = path.join(HOME, 'security'); // отчёты и снимки осмотра компьютера

const UNDO_DIR = path.join(HOME, 'undo'); // прежние версии файлов для отката правок (edit-history.js)

const DEFAULTS = {
  provider: 'anthropic', // 'anthropic' | 'openai' (любой OpenAI-совместимый endpoint)
  model: 'claude-sonnet-4-5',
  baseUrl: 'https://api.anthropic.com',
  apiKey: '',
  maxTokens: 8192,
  temperature: 0,
  workdir: process.cwd(),
  folders: [], // папки-проекты в левой колонке окна (folders.js)
  permissionMode: 'ask', // 'ask' | 'allow-edits' | 'yolo'
  contextBudget: 120000, // примерный лимит токенов запроса: история + промпт + схемы инструментов
  // Результаты инструментов прошлых ходов длиннее порога уходят в модель
  // обрезанными (начало + конец). Журнал сессии хранит их полностью. 0 — не резать.
  toolResultTruncateTokens: 400,
  summarizeThreshold: 70, // кот-суммаризатор: сжимать историю, когда запрос > 70% бюджета
  backgroundProfile: null, // профиль для фоновых задач; null — модель сессии
  mcpServers: {},
  // Какие ещё переменные окружения d3m3nk0 видят run_command и MCP-серверы,
  // кроме системных (child-env.js). Имена с KEY/TOKEN/SECRET/PASSWORD не проходят.
  envPassthrough: [],
  // Устойчивость (resilience.js): сколько ждать первого ответа и тишины в потоке,
  // пауза перед повтором; запасные модели (null — для NVIDIA быстрые по умолчанию).
  responseTimeoutMs: 60000,
  idleTimeoutMs: 90000,
  retryDelayMs: 2000,
  fallbackModels: null,
  // «Разрешать всегда» (permissions.js): [{ tool }, { tool: 'run_command', program }]
  alwaysAllow: [],
  // Профили провайдеров (profiles.js): [{ id, name, provider, baseUrl, model, apiKey }];
  // activeProfile — id или null (тогда обычные поля provider/baseUrl/model/apiKey выше).
  profiles: [],
  activeProfile: null,
  // Агенты с отдельной памятью (agents.js): [{ id, name, character, shared }]; activeAgent — id или null (главный).
  agents: [],
  activeAgent: null,
  // Характер главного агента (characters.js): id или null; голоса характеров — { id: голос }.
  character: null,
  characterVoices: {},
  // Язык ответов агента и его системного промпта: 'ru' | 'en' (agent.js).
  language: 'ru',
  // Память о пользователе и скиллы (memory.js, skills.js): инструменты и разделы промпта.
  memory: true,
  // Голос (voice.js): ключ и модель распознавания, автоотправка, озвучка; {} — умолчания.
  voice: {},
  // Уведомления системы: ответ готов, нужно решение, вышла новая версия (main/notify.js).
  notify: true,
  notifySound: true, // и звук к ним (renderer/sounds.js)
  soundReady: 'cat', // стиль каждого: cat | drop | wood | demon
  soundAsk: 'cat',
  soundUpdate: 'cat',
  soundRemind: 'cat',
  // Напоминания (tasks.js): уведомления в срок и инструмент todo. Включает человек.
  reminders: false,
  // Сводка на стартовом экране раз в день (brief.js): дела на сегодня и незаконченные чаты.
  brief: true,
  // Поиск в интернете (web-search.js): инструменты web_search и web_read. Включает человек.
  webSearch: false,
  searchServices: ['exa', 'keenable', 'firecrawl', 'tavily'], // какие сервисы можно спрашивать; порядок — в коде
  // Режим создателя (creator.js): агент правит копию d3m3nk0 по пути creatorRepo.
  creatorMode: false,
  creatorRepo: '',
  // Режим «Защитник» (defender.js): помощь с безопасностью, доступ всегда ask.
  defenderMode: false,
  // Значок сервера модели — отдельной программой (src/main/server-tray.js): живёт и без d3m3nk0.
  separateServer: false,
  // Питомец на рабочем столе (src/main/pets.js): { on, id, x, y }; {} — выключен, свой кот.
  pet: {},
};

function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

// Последняя ошибка чтения config.json (null — файл прочитан или его ещё нет).
let lastLoadError = null;
const warned = new Set();

/**
 * Прочитать config.json. Нет файла — не ошибка (первый запуск). Битый JSON
 * или файл не читается — ошибка, а не молчаливые настройки по умолчанию:
 * иначе следующий saveConfig() записал бы умолчания поверх и стёр ключи и профили.
 */
function readSaved() {
  let text;
  try {
    text = fs.readFileSync(CONFIG_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { saved: {}, error: null };
    return { saved: {}, error: e };
  }
  try {
    // Блокнот и PowerShell 5 сохраняют UTF-8 с BOM: JSON.parse его не понимает.
    const saved = JSON.parse(text.replace(/^\ufeff/, ''));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('config.json: ожидался объект JSON');
    return { saved, error: null };
  } catch (e) {
    return { saved: {}, error: e };
  }
}

function loadConfig() {
  ensureHome();
  const { saved, error } = readSaved();
  lastLoadError = error;
  if (error) {
    const msg = `d3m3nk0: не удалось прочитать ${CONFIG_FILE} (${error.message}) — взяты настройки по умолчанию`;
    if (!warned.has(msg)) {
      warned.add(msg);
      console.warn(msg);
    }
  }
  return { ...DEFAULTS, ...saved, mcpServers: { ...DEFAULTS.mcpServers, ...(saved.mcpServers || {}) } };
}

/** Почему config.json не прочитан при последнем loadConfig(): текст или null. */
function configLoadError() {
  return lastLoadError ? String(lastLoadError.message || lastLoadError) : null;
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Записать config.json целиком или никак: сначала файл рядом, потом замена. Прямая
 * запись обнуляет файл: сбой посреди неё стёр бы ключи, а окно, терминал и значок
 * сервера читали бы половину. Черновик лежит в sessions: туда инструментам агента
 * нельзя, а в нём те же ключи.
 */
function writeWhole(text) {
  let target = CONFIG_FILE;
  let mode;
  try {
    target = fs.realpathSync(CONFIG_FILE); // ссылку на файл не заменяем самим файлом
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    // файла ещё нет
  }
  const draft = path.join(SESSIONS_DIR, `config-${process.pid}.tmp`);
  try {
    fs.writeFileSync(draft, text, { encoding: 'utf8', mode });
    if (mode !== undefined) fs.chmodSync(draft, mode);
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(draft, target);
        return;
      } catch (e) {
        // Windows: файл на миг открыт другой программой. Не проходит совсем (другой диск) — пишем прямо.
        if (i < 10 && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) pause(20);
        else break;
      }
    }
    fs.writeFileSync(target, text, 'utf8');
  } finally {
    fs.rmSync(draft, { force: true });
  }
}

function saveConfig(patch) {
  const next = { ...loadConfig(), ...patch };
  ensureHome();
  // Битый файл не затираем молча: сначала копия рядом, её можно поправить руками.
  if (lastLoadError && fs.existsSync(CONFIG_FILE)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${CONFIG_FILE}.broken-${stamp}`;
    fs.copyFileSync(CONFIG_FILE, backup);
    console.warn(`d3m3nk0: прежний config.json сохранён как ${path.basename(backup)}`);
    lastLoadError = null;
  }
  writeWhole(JSON.stringify(next, null, 2));
  return next;
}

module.exports = { HOME, CONFIG_FILE, SESSIONS_DIR, SECURITY_DIR, UNDO_DIR, DEFAULTS, loadConfig, saveConfig, ensureHome, configLoadError };
