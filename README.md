# d3m3nk0

[![CI](https://github.com/d3m3nk0/d3m3nk0/actions/workflows/ci.yml/badge.svg)](https://github.com/d3m3nk0/d3m3nk0/actions/workflows/ci.yml)

<p align="center">
  <a href="https://d3m3nk0.github.io/d3m3nk0/showcase.html"><img src="docs/screenshots/chat.png" alt="Окно d3m3nk0: поиск, правка файла с diff, запуск тестов" width="860"></a>
</p>
<p align="center">
  <b>Личный ИИ-агент на своём компьютере: повседневные дела и код, облачные или локальные модели, доступ — по правилам проекта.</b><br>
  <a href="https://d3m3nk0.github.io/d3m3nk0/showcase.html">Витрина проекта</a> · <a href="https://d3m3nk0.github.io/d3m3nk0/showcase.en.html">English</a> · <a href="https://d3m3nk0.github.io/d3m3nk0/showcase.fr.html">Français</a> (исходник — <a href="docs/showcase.html"><code>docs/showcase.html</code></a>, скриншоты — <a href="docs/screenshots/"><code>docs/screenshots/</code></a>)
</p>

**Требования:** Node.js 22+ и git; Windows 10/11 (окно), ядро и CLI — также Linux и macOS.
Видеокарта нужна только для локальных моделей (Ollama или свой сервер), для облачных — нет.

Личный помощник на каждый день, который умеет и писать код.
Модель + агентный цикл + инструменты + MCP + подтверждения действий.

Написан с нуля на Node.js и Electron. Архитектура разобрана в
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

**Interface in English, French and Russian:** switch with `RU / EN / FR` in the top-right corner
of the window. The agent then replies in the same language.
**Interface en anglais, français et russe :** sélecteur `RU / EN / FR` en haut à droite de la
fenêtre ; l’agent répond dans la même langue.

## Что умеет

- **Файлы, команды и код:** 9 встроенных инструментов, режим создателя (агент
  дорабатывает собственную копию), режим «Защитник» (помощь с безопасностью, осмотр компьютера, разбор программ без запуска).
- **Любая модель:** Anthropic, OpenAI-совместимые API, локальные серверы; профили
  и автозапуск локального сервера.
- **Картинки, PDF, вложения:** `Ctrl+V`, перетаскивание, `view_image`, `read_pdf`.
- **Голос:** диктовка (`Ctrl+M`) и чтение ответов вслух.
- **Память и скиллы** между чатами, несколько агентов с раздельной памятью; кот-суммаризатор сжимает длинный разговор.
- **Плагины** — серверы MCP.
- **Окно:** папки-проекты, библиотека, поиск по чатам, палитры, Markdown и формулы;
  боковая панель с сервером модели и терминалом;
  три языка. Есть и режим терминала.
- **Защита:** режимы доступа, вопрос перед опасным, правила проекта.

Подробно о каждой функции — [`docs/FEATURES.md`](docs/FEATURES.md).

## Установка и запуск

Нужны **Node.js 22+** и **git**. Основная платформа — Windows 10/11 (окно
Electron, примеры команд в PowerShell). Ядро и CLI работают и в Linux/macOS,
но список опасных команд рассчитан прежде всего на Windows.

```powershell
git clone https://github.com/d3m3nk0/d3m3nk0.git
cd d3m3nk0
npm install          # зависимости, в том числе Electron (~100 МБ)
npm start            # десктопное окно
npm run cli          # то же в терминале (или node cli.js)
```

`npm start` и `npm run cli` запускаются через `scripts/launch.js`: он включает
`NODE_USE_SYSTEM_CA=1`, чтобы Node доверял сертификатам Windows (нужно за
антивирусом или корпоративным прокси). Для CLI без окна Electron не нужен:
`npm install --omit=dev`.

Сборки установщика нет: программа запускается из папки репозитория.

**Linux** (Ubuntu 24.04, Mint 22): Node.js 22, старые процессоры, модель на другом
компьютере, ярлык — [`docs/LINUX.md`](docs/LINUX.md).

## Настройка

При первом запуске откройте **Настройки** в левой панели и заполните:

| Поле | Пример |
|---|---|
| Провайдер | Anthropic или OpenAI-совместимый |
| Модель | `claude-sonnet-4-5` или `deepseek-chat` |
| Base URL | см. таблицу ниже |
| API-ключ | ваш ключ |
| Рабочая папка | папка проекта, с которым работает агент |

Base URL по провайдерам:

| Провайдер | Base URL |
|---|---|
| Anthropic | `https://api.anthropic.com` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| DeepSeek | `https://api.deepseek.com` |
| LM Studio | `http://localhost:1234/v1` |
| Ollama | `http://localhost:11434/v1` |

Путь `/v1` в Base URL необязателен: если он уже указан, второй раз не
добавляется. Поэтому `https://openrouter.ai/api/v1` (как в документации
OpenRouter) и `https://openrouter.ai/api` дают один и тот же endpoint
`https://openrouter.ai/api/v1/chat/completions`.

Настройки лежат в `~/.d3m3nk0/config.json` (в Windows —
`%USERPROFILE%\.d3m3nk0\config.json`) — вне репозитория, поэтому ключ не
попадёт в git. Другую папку можно задать переменной `D3M3NK0_HOME`.

Если папка настроек лежит внутри папки программы (вторая копия, «песочница»),
у окна чёрная иконка с белым котом; у обычной копии — белая с чёрным.

## MCP-серверы

Поле «MCP-серверы (JSON)» принимает объект вида:

```json
{
  "rea": {
    "command": "C:\\Program Files\\nodejs\\node.exe",
    "args": ["%APPDATA%\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs", "mcp"],
    "env": { "GHIDRA_INSTALL_DIR": "%USERPROFILE%\\Ghidra\\ghidra_12.2_PUBLIC" }
  }
}
```

`%APPDATA%` и `%USERPROFILE%` здесь — только обозначения: d3m3nk0 переменные
окружения в настройках MCP **не раскрывает**, в своём конфиге впишите полные
пути. После сохранения агент подключится к серверу и добавит его инструменты
(`mcp__rea__open_binary` и остальные) к своим. Этот пример проверяется
автоматически: `test/mcp-smoke.js` вырезает JSON прямо из README, подставляет
`%ИМЯ%` из окружения и подключается по нему.

Для разбора программ в «Защитнике» плагин можно оставить выключенным (`"disabled": true`):
агент подключит его сам, после вопроса и только на один чат.

Команды и серверы MCP получают не всё окружение, а белый список —
[`docs/SAFETY.md`](docs/SAFETY.md), «Окружение команд и MCP-серверов».

## Безопасность

Агент читает и пишет файлы, запускает команды и вызывает MCP от вашего имени.
Между «модель попросила» и «выполнили» стоит подтверждение.

| Режим | Без спроса | Со спросом |
|---|---|---|
| `ask` (по умолчанию) | чтение | запись, команды, MCP |
| `allow-edits` | чтение, новые файлы, точечные правки | замена файла целиком, команды, память и скиллы, MCP |
| `yolo` | всё, кроме опасного и выхода за рабочую папку | опасные действия, пути вне рабочей папки |

- Удаление файлов командой, установка, отправка наружу и другие опасные действия спрашивают всегда, даже в `yolo`.
- Модель без отказов (Heretic, abliterated) работает в «Осторожном режиме»: вопросов больше, `yolo` закрыт.
- `agent.permissions.json` в корне проекта уточняет, что можно, а что нельзя.
- Песочницы нет: запущенная программа может всё, что можете вы. `yolo` — только
  для отдельных папок, где нечего терять.

Полностью, включая границы защиты, — [`docs/SAFETY.md`](docs/SAFETY.md);
известные риски — [`SECURITY_NOTES.md`](SECURITY_NOTES.md).

## Ограничения

Нет субагентов, хуков и своих слэш-команд; один диалог на окно; нет установщика.
Старые результаты MCP режутся как текст, без учёта формата.

## Документы

| Вопрос | Где |
|---|---|
| Как работает функция | [`docs/FEATURES.md`](docs/FEATURES.md) |
| Что агенту можно | [`docs/SAFETY.md`](docs/SAFETY.md) |
| Как устроен код | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Как разрабатывать и проверять | [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md), [`AGENTS.md`](AGENTS.md) |
| Что дальше | [`docs/BACKLOG.md`](docs/BACKLOG.md) |
| Что менялось | [`docs/CHANGELOG.md`](docs/CHANGELOG.md) |

## Происхождение

Идея и архитектура — общие для класса агентов с инструментами (Claude Code,
OpenCode, Cursor). Код Claude Code не использовался и не декомпилировался:
реализация написана по публично описанным принципам.

Лицензия MIT.
