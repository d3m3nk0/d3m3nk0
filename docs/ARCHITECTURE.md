# Архитектура d3m3nk0

Документ для разработчика: из каких модулей состоит агент, как запрос идёт
от окна до модели и обратно, где хранятся сессии и настройки. Схемы — в
Mermaid, GitHub рисует их прямо на странице.

Сверено с кодом: `main` на `987f507` плюс озвучка локальная (Piper, Vosk) и Azure, вопрос перед перезаписью файла, закодированные команды и отдельные процессы, потеря правок в git, пути вне папки в командах, защита окна, поток `grep_search`, удобство окна, память и скиллы, иконки двух копий, прозрачность окна, окно без рамок, панель до иконок, карточка агента, разделы и библиотека, защита от повтора в рассуждении, уведомление «ответ готов», команда `/compact`, запреты режима создателя, зрение: сканы PDF, разговор без рук, аура создателя, окно настроек, заставка запуска, режим «Защитник», осмотр компьютера, сравнение осмотров, проверка файла, проверка сети, разбор программ, обновление с GitHub, звуки уведомлений, осторожный режим и пояснения в карточках, выбор и смена локальной модели, трей, боковая панель, агенты с раздельной памятью, скиллы из нескольких файлов, прозрачность окна на Linux, запуск команд в UTF-8, вопрос об осмотре перед облаком, откат правок, питомцы, дела и напоминания, поиск в интернете, палитра команд и готовые фразы, сводка дня (25.12.2026, версия 0.6.1.11).
Сессия, которая меняет модули, обновляет документ и эту строку в том же PR
(правило — `AGENTS.md`; `npm run test:regression` падает, если модуль из
`src/core/` здесь не упомянут). Если код и документ расходятся, прав код.

Смежные документы:

- [`README.md`](../README.md) — визитка на английском, [`README.ru.md`](README.ru.md), [`README.fr.md`](README.fr.md) — то же по-русски и по-французски;
- [`INSTALL.ru.md`](INSTALL.ru.md) (`INSTALL.md`, `INSTALL.fr.md`) — установка и настройка, их открывает «Помощь» в окне;
- [`FEATURES.md`](FEATURES.md), [`SAFETY.md`](SAFETY.md) — функции и защита подробно;
- [`docs/DEVELOPMENT.md`](DEVELOPMENT.md) — порядок работы;
- [`docs/BACKLOG.md`](BACKLOG.md) — что делать дальше;
- [`SECURITY_NOTES.md`](../SECURITY_NOTES.md) — риски и что осталось;
- [`AGENTS.md`](../AGENTS.md) — правила для ИИ, который пишет код d3m3nk0;
- [`.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md) — как предложить правку;
- [`docs/CHANGELOG.md`](CHANGELOG.md) — что менялось.

---

## 1. Главная идея: модель — не агент

Языковая модель умеет только одно: получить историю и вернуть следующее
сообщение. Агентом её делает **цикл** вокруг неё:

```
пользователь → [ модель → запрос инструмента → выполнение → результат ] → ответ
                        ↑________________ повтор ________________|
```

Всё остальное в d3m3nk0 — обслуживание этого цикла: адаптеры API,
инструменты, политика доступа, обрезка контекста, журнал и интерфейс.

## 2. Модули

Код делится на три слоя. **Ядро** (`src/core/`) не знает про Electron и
работает одинаково в окне и в терминале. **Оболочки** (окно Electron и
`cli.js`) собирают ядро, показывают события и спрашивают разрешения.
**Внешний мир** — API модели, MCP-серверы, файлы и процессы.

```mermaid
flowchart TB
  subgraph UI["Оболочки"]
    R["src/renderer/app.js<br/>окно: чат, настройки, сессии"]
    P["src/main/preload.js<br/>мост window.d3"]
    M["src/main/main.js<br/>главный процесс Electron, IPC"]
    C["cli.js<br/>режим терминала"]
    L["scripts/launch.js<br/>запуск с системными CA"]
  end

  subgraph CORE["Ядро src/core"]
    A["agent.js<br/>агентный цикл, промпт, гейт"]
    PR["providers.js<br/>Anthropic и OpenAI-совместимые API"]
    RS["resilience.js<br/>тайм-ауты, повтор, запасные модели"]
    T["tools.js<br/>встроенные инструменты, границы папки"]
    MC["mcp.js<br/>клиент MCP по stdio"]
    CX["context.js<br/>обрезка результатов"]
    PE["permissions.js<br/>Разрешать всегда"]
    D["dangerous.js<br/>опасные вызовы"]
    OP["outside-paths.js<br/>пути наружу в командах"]
    RU["rules.js<br/>правила проекта, checkAction"]
    S["session.js + session-name.js<br/>журнал JSONL и имя"]
    CF["config.js<br/>config.json"]
    PF["profiles.js<br/>профили провайдеров"]
    AS["autostart.js<br/>запуск сервера модели"]
    AT["attachments.js<br/>вложения в чат"]
    CR["creator.js, creator-guard.js<br/>режим создателя"]
    DF["defender.js<br/>режим «Защитник»"]
    CA["cautious.js<br/>осторожный режим"]
    CK["command-risks.js<br/>последствия команд"]
    SC["security-scan.js<br/>осмотр компьютера"]
    CP["scan-compare.js<br/>что изменилось"]
    FK["file-check.js<br/>проверка файла"]
    NK["network-check.js<br/>проверка сети"]
    SU["summarizer.js<br/>кот-суммаризатор"]
    CE["child-env.js<br/>окружение дочерних процессов"]
    FO["folders.js<br/>папки-проекты"]
    VO["voice.js<br/>распознавание речи"]
    TT["tts.js + tts-worker.js + vosk-text.js<br/>нейронная озвучка"]
    AZ["azure-tts.js<br/>онлайн-озвучка"]
  end

  I18N["src/i18n<br/>tr / t, словарь ru-en-fr"]

  subgraph EXT["Внешний мир"]
    API[("API модели")]
    MCPS[("MCP-серверы")]
    FS[("Рабочая папка<br/>файлы и команды")]
  end

  L --> M & C
  R <--> P <--> M
  M --> A & S & CF & PF & AS & AT & MC & CR
  C --> A & S & CF & PF & AS & MC & CR
  A --> RS --> PR --> API
  A --> T --> FS
  SC & RU & FK --> CP
  T & RU --> FK --> SC
  T --> SC --> WIN[("Windows<br/>только чтение")]
  A --> MC --> MCPS
  A --> CX & PE & D & CR & SU
  RU --> OP --> D
  T & MC --> CE
  M --> FO & VO & TT & AZ
  AZ --> AZS[("Azure Speech")]
  A & RU --> WS["web-search.js, web-page.js"] --> NET[("Exa, Keenable, Firecrawl, Tavily<br/>и сайты")]
  VO --> STT[("Groq Whisper")]
  PF --> PR
  AS --> PF
  CORE -.-> I18N
  UI -.-> I18N
```

| Модуль | Отвечает за | Главное API |
|---|---|---|
| `src/core/agent.js` | цикл «модель → инструменты → модель», системный промпт (с разделом «Чьи указания выполнять»: текст из файлов и инструментов — данные), правила проекта из рабочей папки, гейт подтверждений, сжатие истории, защита от метаний | `Agent`, `buildSystemPrompt()`, `needsApproval()`, `LoopGuard` |
| `src/core/providers.js` | перевод канонической истории в запрос Anthropic или OpenAI-совместимого API, разбор SSE-стрима, единый `usage`, оценка токенов | `runTurn()`, `endpoint()`, `estimateTokens()` |
| `src/core/repeat-guard.js` | повтор в потоке рассуждения: модель дословно ходит по кругу — запрос обрывается (`D3_REASONING_LOOP`) | `watchReasoning()`, `ReasoningGuard` |
| `src/core/resilience.js` | ожидание первого байта и тишины в стриме, повтор при 429/5xx и сбое сети, переход на запасную модель | `runWithRetry()` |
| `src/core/console-encoding.js` | запуск команды в консоли UTF-8 (Windows) и вывод → текст: UTF-8 или OEM-кодировка | `utf8Command()`, `decodeOutput()` |
| `src/core/tools.js` | встроенные инструменты: `read_file`, `write_file`, `edit_file`, `list_dir`, `glob_search`, `grep_search`, `run_command`, `read_pdf`, `view_image`; проверка, что путь внутри рабочей папки | `toolSchemas()`, `runTool()`, `resolvePath()` |
| `src/core/vision.js` | зрение без окна: страница PDF или её фрагмент картинкой (`pdfjs-dist` + `@napi-rs/canvas`), уменьшение картинок в CLI, размер по заголовку файла | `renderPdfPage()`, `shrinkImage()`, `imageSize()` |
| `src/core/grep-worker.js` | поток, в котором `grep_search` сверяет строки с шаблоном; `tools.js` обрывает его по времени или по «Стопу» | — |
| `src/core/mcp.js` | запуск MCP-серверов по stdio, список инструментов с префиксом `mcp__<server>__`, белый и чёрный списки, тайм-аут запуска | `McpManager`, `describePlugins()` |
| `src/core/context.js` | что из истории реально уходит в модель: старые результаты инструментов обрезаются, старые картинки не отправляются, картинкам текущего хода — не больше четверти окна | `prepareForRequest()` |
| `src/core/permissions.js` | правила «Разрешать всегда» (инструмент целиком или программа для `run_command`) | `isAlwaysAllowed()`, `suggestRule()` |
| `src/core/rules.js` | правила проекта `agent.permissions.json` и единая точка проверки каждого действия (жёсткие запреты → deny → вопросы → allow → режим) | `checkAction()`, `loadRules()`, `readDenied()` |
| `src/core/dangerous.js` | вызовы, которые спрашивают подтверждение в любом режиме, даже в `yolo`: любое удаление файлов командой (`del`, `rm`, `Remove-Item`, `git clean`…), потеря правок в git (`reset --hard`, `checkout -- файл`, `restore`), `-EncodedCommand`, `Start-Process` / `start`, скачать-и-запустить, запись в системные папки | `isDangerous()` |
| `src/core/outside-paths.js` | пути вне рабочей папки в тексте команды: такая команда спрашивает в любом режиме, карточка перечисляет пути | `outsidePaths()` |
| `src/core/edit-history.js` | откат правок: прежние версии файлов до `write_file` и `edit_file` в `undo/<id сессии>/`, возврат одной правки или всего хода, отмена возврата, уборка старых копий | `EditHistory`, `pruneHistory()` |
| `src/core/session.js` | журнал сессии, имя, закрепление, удаление | `Session` |
| `src/core/memory.js` | память между чатами: `memory/USER.md` и `MEMORY.md` в папке настроек, пределы длины, отказ от ключей, перенос из Hermes; инструмент `memory` | `readMemory()`, `editMemory()`, `mergeMemory()` |
| `src/core/tasks.js` | дела и напоминания: `tasks.json` в папке настроек, один на всех агентов; даты и повторы, замок и запись через временный файл, копия повреждённого файла; инструмент `todo` (есть у модели, только когда включено `reminders`). `tasksForToday()` — дела на сегодня и просроченные, для сводки | `addTask()`, `listTasks()`, `tasksForToday()`, `claimDue()` |
| `src/core/phrases.js` | готовые фразы: `phrases.json` в папке настроек, один на всех агентов; примеры до первой правки, запись через временный файл, копия повреждённого. Модели файл не показывается, инструментам закрыт | `listPhrases()`, `changePhrase()` |
| `src/core/web-search.js` | поиск в интернете: инструменты `web_search` и `web_read` (есть у модели, только когда включён `webSearch`), очередь бесплатных сервисов и пауза после лимита (одна на все чаты), `WebAccess` — что известно чату: адреса из результатов и от человека, прочитанное здесь, итоги осмотра | `WebAccess`, `search()`, `servicesOf()` |
| `src/core/web-page.js` | страница из интернета: проверка адреса и каждого IP, соединение с проверенным IP, перенаправления, пределы, HTML → основной текст; тесты подменяют сеть через `deps` | `checkUrl()`, `request()`, `readPage()` |
| `src/core/agents.js` | агенты: у каждого свой характер и своя память (`agents/<id>/memory` в папке настроек) или общая с главным, у добавленных список скиллов не в промпте | `agentConfig()`, `addAgent()`, `useAgent()` |
| `src/core/characters.js` | характеры: манера речи агента, три встроенных и свои файлы `characters/<id>.md` в папке настроек (id проверяется: он идёт в путь), голос; характер принадлежит агенту (`agents.js`), права и режимы не меняет | `characterConfig()`, `saveCharacter()`, `voiceOf()` |
| `src/core/skills.js` | скиллы агента `skills/<имя>/SKILL.md` в папке настроек: в промпте имена и описания, текст и файлы рядом (только внутри папки скилла) — через `skill_read`; скиллы «Защитника» лежат в программе, `src/skills/defender/` | `listSkills()`, `readSkill()`, `readSkillFile()`, `saveSkill()` |
| `src/core/library.js` | «Библиотека»: вложения, файлы агента и ссылки из журналов всех чатов, без модели и индекса | `collectLibrary()` |
| `src/core/brief.js` | незаконченные чаты для сводки дня: по итогу последнего хода в хвосте журнала, без модели; старые журналы — по виду последнего сообщения и пометке в нём | `unfinishedChats()` |
| `src/core/session-search.js` | поиск подстроки по журналам всех чатов, без модели и индекса | `searchSessions()` |
| `src/core/session-name.js` | авто-имя сессии из первых слов, без модели | `sessionName()` |
| `src/core/config.js` | чтение и запись `config.json`, значения по умолчанию, пути | `loadConfig()`, `saveConfig()`, `HOME` |
| `src/core/settings.js` | проверка настроек из окна: границы чисел, допустимые варианты | `cleanSettings()` |
| `src/core/profiles.js` | профили провайдеров поверх обычных настроек, проверка сервера `GET /v1/models`, маскировка ключей для окна | `effectiveConfig()`, `probeProfile()`, `maskProfiles()` |
| `src/core/autostart.js` | запуск локального сервера модели по `startCommand` профиля, если сервер не отвечает | `ensureServer()` |
| `src/core/server-switch.js` | смена локальной модели: найти и остановить сервер другого профиля на том же адресе, поднять нужный; из чего выбирать на заставке | `switchServer()`, `choicesFor()` |
| `src/core/server-stats.js` | что делает локальный сервер модели, для боковой панели: числа из `GET /metrics` PolyStrata без текста запросов; другой сервер — только «отвечает» | `readStats()`, `parseMetrics()`, `pickServer()` |
| `src/core/shell.js` | терминал боковой панели: живая PowerShell или bash через stdin (без псевдотерминала), метка конца команды с кодом и папкой; агенту недоступен | `createShell()`, `openWindow()` |
| `src/core/attachments.js` | вставленные и перетащенные файлы копируются в подпапку `Вложения` рабочей папки | `saveBytes()`, `attachFile()` |
| `src/core/creator.js` | режим создателя (см. раздел 8) | `creatorConfig()`, `transfer()` |
| `src/core/creator-guard.js` | запреты режима создателя: папки с ключами (маски, ссылки, рекурсивное чтение, аргументы MCP) и git-команды (алиасы, обёртки); пути и команды разбирают `rules.js`, `outside-paths.js`, `dangerous.js` | `creatorBlock()` |
| `src/core/updater.js` | обновление с GitHub: проверка (`git fetch`, сравнение версий, что нового из CHANGELOG), установка `git merge --ff-only`; библиотеки ставит `scripts/launch.js`, пока окно закрыто, сбой возвращает прежнюю версию; состояние — `.git/d3m3nk0-update.json` | `checkUpdate()`, `applyUpdate()`, `finishUpdate()` |
| `src/core/defender.js` | режим «Защитник»: доступ `ask` поверх профиля, не вместе с режимом создателя (см. раздел 8); кому, кроме этого компьютера, уйдёт история | `defenderConfig()`, `cloudReceivers()` |
| `src/core/cautious.js` | «Осторожный режим» для моделей без отказов: узнаёт модель по имени, поле `cautious` профиля, `yolo` → `allow-edits` (см. раздел 8) | `cautiousState()`, `effectiveMode()`, `isUncensored()` |
| `src/core/command-risks.js` | последствия действия простыми словами для карточки (что сделает, чем грозит, можно ли вернуть) и команды, которые спрашивают всегда: защита и права, система, установка и скачивание, отправка, удаление моделей; разбор команды — функции `dangerous.js` | `explainAction()`, `alwaysAsks()` |
| `src/core/security-scan.js` | осмотр компьютера, инструмент `security_scan`: постоянные команды PowerShell по разделам параллельно, подписи файлов, пометки, итог для модели и отчёт в `security/` папки настроек | `runScan()`, `analyze()`, `summaryText()`, `reportText()` |
| `src/core/scan-compare.js` | что изменилось с прошлого осмотра: снимки в `security/`, сравнение (чистая функция), список «это моё» — инструмент `security_known` | `compare()`, `baseOf()`, `knownQuestion()`, `editKnown()` |
| `src/core/file-check.js` | «Можно ли это открыть?», инструмент `file_check`: тип по первым байтам, метка «из интернета», подпись, хеш, антивирус только с подтверждённым ключом «не лечить» (`ENGINES`) | `checkFile()`, `parseZone()`, `pathProblem()` |
| `src/core/network-check.js` | Wi-Fi и домашняя сеть, инструмент `network_check`: защита сетей через `wlanapi` (без паролей), соседи из таблицы Windows, порты только у роутера из последней проверки | `checkNetwork()`, `homeNets()`, `routerQuestion()`, `probePort()` |
| `src/core/reverse.js` | разбор программы без запуска, инструмент `reverse_open`: плагин из настроек на один чат, короткий набор `SHORT_SET`, путь подставляет код, ответы урезаются | `Reverse`, `pickPlugin()`, `shrink()` |
| `src/core/summarizer.js` | кот-суммаризатор: при заполнении бюджета выше порога (70 %) старая часть активной истории сжимается в резюме отдельным запросом, по команде `/compact` (`Agent.compact()`) — сразу; журнал не меняется, только запись `summary` | `shouldSummarize()`, `summarize()`, `applyToHistory()` |
| `src/core/child-env.js` | окружение для `run_command` и MCP: только белый список системных переменных + `envPassthrough` из конфига, без имён-секретов | `childEnv()`, `isSecretName()` |
| `src/core/voice.js` | голосовой ввод: запись из окна → текст через Whisper (Groq), настройки `config.voice` без ключа для окна, ключ из Hermes по кнопке. Озвучка — `src/renderer/voice.js`, `tts.js`, `azure-tts.js` | `transcribe()`, `mergeVoice()`, `publicVoice()` |
| `src/core/tts.js` | нейронные голоса Piper и Vosk на процессоре: загрузка в `~/.d3m3nk0/voices` со сверкой sha256, синтез в отдельном процессе, который закрывается после 5 минут простоя | `installVoice()`, `listVoices()`, `Speaker` |
| `src/core/azure-tts.js` | онлайн-голоса Azure Speech по ключу пользователя: текст → SSML → PCM; вызывается, только когда такой голос выбран | `say()`, `VOICES` |
| `src/core/tts-worker.js` | сам процесс синтеза (Piper — sherpa-onnx, Vosk — onnxruntime), в памяти одна модель | — |
| `src/core/vosk-text.js` | текст для Vosk: числа и латиница русскими словами, фонемы по словарю модели, знаки препинания | `normalize()`, `encode()`, `Dictionary` |
| `src/core/pets.js` | питомцы: каталог Petdex (один файл на всех, поиск у себя), скачивание только с `petdex.dev` и `assets.petdex.dev` по https, проверка имени, размера и заголовков картинки до записи, папка `~/.d3m3nk0/pets` | `createPetStore()`, `parseCatalog()`, `checkSheet()`, `isSlug()` |
| `src/core/folders.js` | папки-проекты в левой колонке окна (`config.folders`), сравнение путей без учёта регистра | `addFolder()`, `removeFolder()`, `sameDir()` |
| `src/i18n/` | строки интерфейса и промпта на ru/en/fr; ключ словаря — русская строка | `tr()`, `t()`, `setLang()` |
| `src/main/main.js` | окно Electron, сборка агента, IPC-обработчики, подтверждения, обрезка картинок через `nativeImage` | — |
| `src/main/glass.js` | прозрачность окна: материал acrylic Windows 11 22H2+; на Linux — прозрачное окно без размытия, включается при создании окна; иначе окно сплошное | `applyGlass()`, `glassSupported()`, `clearWindowOptions()`, `clearWindowGlass()` |
| `src/main/titlebar.js` | окно без полосы заголовка (Windows): системные кнопки поверх шапки, их цвет; на Linux и macOS — обычная рамка | `titleBarOptions()`, `paintTitleBar()` |
| `src/main/notify.js` | уведомления системы: ответ готов и нужно решение — когда на окно не смотрят, новая версия и напоминания — всегда; конец хода с пустой очередью сообщает страница (`turn:done`), звук играет страница (`src/renderer/sounds.js`) | `createNotifier()` |
| `src/main/reminders.js` | напоминания в срок: сверяется с часами не реже раза в 15 с, всё подошедшее — одним уведомлением; что уже показано, помечает в файле `claimDue()`, поэтому вторая копия не повторит | `createReminders()` |
| `src/main/window-guard.js` | запрет окну уходить со своей страницы и открывать новые окна | `guardWindow()`, `isOwnPage()` |
| `src/main/tray.js` | значок в трее для сервера модели без окна; повторный запуск показывает спрятанную копию (именованный канал) | `createTray()`, `wakeHidden()`, `answerWakes()` |
| `src/main/server-tray.js` | отдельная программа Electron без окна: значок сервера модели, когда включено `separateServer`, и ярлык (`--pick`); с окном говорит через каналы `tray.js`, настройки только читает | — |
| `src/main/side-panel.js` | боковая панель, сторона главного процесса: опрос сервера, терминал, страница монитора — отдельный `WebContentsView` без `window.d3`, запертый на адресе сервера | `createSidePanel()` |
| `src/main/pets.js` | питомец на рабочем столе: прозрачное окно поверх остальных без фокуса, прогулки, перетаскивание, место на экране, меню, команды `pets:*` для настроек. Состояние присылает основное окно (`pets:mood`). Клики сквозь прозрачное: Windows — `setIgnoreMouseEvents` по словам страницы, Linux (X11) — форма окна `setShape` | `createPets()`, `unsupported()` |
| `src/main/pet-preload.js` | мост окна питомца (`window.pet`): рисунок, настроение, мышь — и больше ничего | — |
| `src/main/app-icon.js` | иконка окна: белая у основной копии, чёрная у песочницы, с рожками — у модели без отказов; значок сервера в трее | `iconFile()`, `serverIcon()`, `isSandboxCopy()` |
| `src/main/preload.js` | мост основного окна к главному процессу (`window.d3`) | — |
| `src/renderer/` | интерфейс: `app.js` (чат, сессии, разделы настроек со своей логикой), `characters.js` (характеры: окно агента и раздел настроек), `attach-view.js` (вложения в сообщении: миниатюры и карточки), `work-fold.js` (работа агента одной строкой после ответа), `search.js` (поиск по чату и по всем чатам), `commands.js` (палитра команд Ctrl+K и окно готовых фраз: пункты собираются из кнопок и настроек окна, своей логики у действий нет), `command-search.js` (поиск палитры, другая раскладка, недавнее и частое), `settings.js` (окно настроек: поля, черновик, сохранение, поиск), `learn.js` (настройки памяти и скиллов), `pages.js` (разделы слева, страницы «Библиотека» и «Память и скиллы»), `tasks.js` (страница «Дела»), `brief.js` (сводка дня на стартовом экране; когда показать — `syncBrief()`), `brief-day.js` (её часы: смена даты и приветствие, без DOM), `dock.js` (боковая панель справа: сервер, терминал, место для монитора; опрос и анимация идут, только пока видны), `markdown.js` (Markdown и KaTeX), `look.js` (тема, палитры, шрифты), `voice.js` (запись с микрофона, озвучка, паузы в речи для разговора без рук; сам цикл разговора — в `app.js`), `start.js` (стартовый экран: кот и звёздный фон, переход между разделами), `cat-state.js` (состояния кота: покой, работа, вопрос, радость, ошибка, сон; без DOM, интерфейс — в начале файла), `live-cat.js` (живой или классический кот в окне: рисунок и взгляд; движение — в `style.css` по `data-mood`), `pets.js` (настройки → «Питомцы»: установленные и каталог), `pet.html`, `pet.js`, `pet.css` (окно питомца: свой кот из шаблона `cat-live` или лист кадров Petdex), `snow.js` (зимняя тема: снег и сугроб на поле ввода; кадрами заведует `start.js`), `splash.js` (заставка запуска: кот из точек и этапы сервера модели; этапы шлёт `setStartup()` из `main.js` событием `startup`) | — |
| `cli.js` | тот же агент в терминале, подтверждения через readline | — |
| `scripts/` | `launch.js` (запуск с `NODE_USE_SYSTEM_CA=1`, перезапуск окна и конец обновления), `session-tokens.js` (замер токенов сессии), `clean-test-sessions.js` (уборка тестовых сессий) | — |

## 3. Канонический формат истории

Внутри приложения переписка хранится в одном виде, независимо от API:

```js
{ role: 'assistant', blocks: [
    { type: 'text', text: 'Сейчас посмотрю файл.' },
    { type: 'tool_use', id: 'toolu_01', name: 'read_file', input: { path: 'a.js' } }
] }

{ role: 'user', blocks: [
    { type: 'tool_result', id: 'toolu_01', content: '1: const a = 1;', is_error: false }
] }
```

У сообщения пользователя есть `time` — когда отправлено, словами. В начало текста его ставит
`prepareForRequest()`: так модель знает дату и час и в долгом чате, а начало запроса не меняется
и кэш сервера модели цел. В промпт дату не вставлять.

Результат инструмента — это сообщение роли `user`: модель не вызывает функцию
сама, она просит, а хост выполняет и возвращает результат.

`providers.js` переводит этот формат в нужный API и обратно:

- **Anthropic** — `tools: [{name, description, input_schema}]`, блоки
  `tool_use` / `tool_result` внутри `content`;
- **OpenAI-совместимый** (OpenRouter, NVIDIA, Ollama, PolyStrata и т. п.) —
  `tools: [{type: 'function', ...}]`, `assistant.tool_calls[]` и роль `tool`.

Новый провайдер — это ещё один адаптер в `providers.js`; цикл в `agent.js`
при этом не меняется.

## 4. Путь запроса: от окна до модели и обратно

Пользователь нажал «Отправить» в окне. Что происходит дальше:

```mermaid
sequenceDiagram
  autonumber
  actor U as Пользователь
  participant R as renderer/app.js
  participant M as main/main.js
  participant A as core/agent.js
  participant S as core/session.js
  participant RS as core/resilience.js
  participant P as core/providers.js
  participant LLM as API модели
  participant T as tools.js или mcp.js

  U->>R: текст и вложения
  R->>M: window.d3.send(text), IPC agent:send
  M->>A: agent.send(text)
  A->>S: append(сообщение user)
  loop до MAX_STEPS = 40 шагов
    A->>A: compactIfNeeded(), prepareForRequest()
    A->>RS: runWithRetry(runTurn, system, messages, tools)
    RS->>P: runTurn(opts)
    P->>LLM: POST /v1/messages или /v1/chat/completions, stream
    LLM-->>P: SSE: текст, рассуждение, tool_use
    P-->>A: onText, onReasoning, onToolStart
    A-->>M: emit assistant_text и др.
    M-->>R: IPC agent:event
    P-->>RS: blocks, usage, stopReason
    RS-->>A: результат и модель, которая ответила
    A->>S: append(сообщение assistant)
    alt в ответе нет tool_use
      A-->>R: turn_end, idle
    else есть tool_use
      A->>A: creatorBlock, isDangerous, needsApproval
      opt нужно подтверждение
        A->>M: askPermission(req)
        M->>R: IPC permission:request
        R->>U: карточка Разрешить / Отклонить / Разрешать всегда
        U->>R: решение
        R->>M: IPC permission:reply
        M-->>A: true, false или always
      end
      A->>T: runTool() или mcp.call()
      T-->>A: результат
      A->>S: append(tool_result, без base64 картинок)
      A->>A: LoopGuard.check()
    end
  end
```

Подробности по шагам:

1. **Окно.** `app.js` вызывает `window.d3.send(text)`. Вложения к этому
   моменту уже скопированы в рабочую папку через `attach:bytes` /
   `attach:file` (`attachments.js`), а в текст добавлена пометка с их путями.
2. **Главный процесс.** Обработчик `agent:send` в `main.js` дожидается готового агента
   (`agentReady()`: идущая сборка, сервер модели) и запускает `agent.send()` без
   ожидания: ответ идёт событиями, а не возвращаемым значением. «Стоп» или другой чат,
   пока ждали, — сообщение не уходит. После перезагрузки страницы чат, идущий ход и
   вопросы агента возвращает `agent:now`.
3. **Сборка агента.** `doBuildAgent()` сначала заканчивает прежний ход (`endTurn()`, до 5 с), потом переподключает MCP-серверы и создаёт
   `Agent` с настройками `live()` = `defenderConfig(creatorConfig(agentConfig(effectiveConfig(config))))`:
   обычные настройки, поверх них активный профиль и агент (его память), поверх — режим создателя
   или «Защитник».
   Сборки идут строго по очереди, чтобы не запускать MCP-серверы дважды.
4. **Подготовка запроса.** `compactIfNeeded()` выбрасывает начало истории, если
   запрос вместе с резервом под ответ (`maxTokens`) не помещается в
   `contextBudget`; пары `tool_use` / `tool_result` при этом не разрываются.
   `prepareForRequest()` делает копию истории для модели: результаты
   инструментов прошлых ходов обрезаются до `toolResultTruncateTokens`,
   старые картинки заменяются пометкой. В памяти и в журнале история полная.
5. **Системный промпт.** `buildSystemPrompt()` собирает правила агента,
   сведения об окружении, правила проекта из рабочей папки (`D3M3NK0.md`,
   `AGENTS.md`, `CLAUDE.md`, до 8000 символов) и строку о языке ответа.
6. **Запрос к модели.** `runWithRetry()` ограничивает ожидание первого байта
   (`responseTimeoutMs`) и тишину в стриме (`idleTimeoutMs`), один раз
   повторяет при 429/5xx/сбое сети и переходит на `fallbackModels`. Если текст
   уже показан пользователю, повтора нет, чтобы ответ не задвоился.
   С активным профилем запасных моделей нет.
7. **Стрим.** `providers.js` читает SSE и сразу отдаёт куски текста через
   `onText`; агент превращает их в события `assistant_text`, главный процесс
   пересылает их в окно по каналу `agent:event`.
8. **Инструменты.** Для каждого `tool_use` по порядку: блокировка режима
   создателя → проверка опасности → `needsApproval()` по режиму доступа →
   при необходимости вопрос пользователю → выполнение. Ошибка инструмента не
   роняет цикл: она уходит модели как `tool_result` с `is_error: true`.
9. **Конец хода.** Ответ без `tool_use` завершает цикл (`turn_end`, `idle`).
   Иначе результаты добавляются в историю и цикл повторяется. `LoopGuard`
   останавливает ход после 3 неудачных вызовов подряд или одного и того же
   вызова 3 раза.
10. **Отмена.** «Стоп» (`agent:abort`) прерывает `AbortController`; уже
    показанный текст сохраняется в истории с пометкой «прервано».

В терминале путь тот же, только вместо `main.js` и окна — `cli.js`: события
печатаются в stdout, подтверждения спрашиваются через readline.

### События агента

Окно и CLI ничего не решают — они показывают события `emit()` и возвращают
решения пользователя:

| Событие | Когда |
|---|---|
| `user_message` | сообщение пользователя принято |
| `turn_start`, `stream_open` | начат шаг; сервер прислал заголовки |
| `assistant_text`, `assistant_reasoning` | очередной кусок текста или рассуждения |
| `tool_call_start` | модель начала вызов инструмента (аргументы ещё идут) |
| `assistant_message` | ответ шага целиком (`partial: true` — оборван) |
| `tool_start`, `tool_end` | инструмент запущен / завершён (`ok`, `output`) |
| `info`, `error` | служебное сообщение / ошибка |
| `guard_stop` | остановка защитой от метаний или от зацикливания в рассуждении |
| `turn_end`, `idle` | ход закончен; агент свободен |
| `mcp_status` | состояние MCP-серверов после сборки |

### Политика доступа

```mermaid
flowchart TD
  start["tool_use от модели"] --> cr{"режим создателя<br/>и creatorBlock?"}
  cr -- да --> deny["отказ без вопроса<br/>is_error"]
  cr -- нет --> dg{"isDangerous?"}
  dg -- да --> ask["спросить пользователя"]
  dg -- нет --> df{"режим «Защитник»?"}
  df -- "да, команда,<br/>запись или MCP" --> ask
  df -- "да, чтение<br/>или осмотр" --> run
  df -- "осмотр, модель<br/>облачная" --> ask
  df -- нет --> yolo{"режим yolo?"}
  yolo -- да --> run["выполнить"]
  yolo -- нет --> always{"правило<br/>Разрешать всегда?"}
  always -- да --> run
  always -- нет --> mode{"режим"}
  mode -- "allow-edits" --> ae{"run_command, mcp__*<br/>или write_file поверх<br/>чужого файла?"}
  ae -- да --> ask
  ae -- нет --> run
  mode -- ask --> ro{"только чтение?"}
  ro -- да --> run
  ro -- нет --> ask
  ask -- разрешено --> run
  ask -- отклонено --> deny2["tool_result:<br/>пользователь отклонил"]
```

Второй барьер — границы рабочей папки в `tools.js` (`resolvePath()`): путь вне
`workdir` отклоняется, кроме режима `yolo` (`allowOutside`). Окно изолировано:
`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, файлы и
процессы доступны только главному процессу через `preload.js`. Уйти со своей
страницы и открыть новое окно оно не может (`window-guard.js`), внешние ссылки
открываются в браузере.

## 5. Где хранятся сессии и настройки

Все данные пользователя лежат вне репозитория, в папке `HOME` из
`src/core/config.js`: по умолчанию `~/.d3m3nk0`, а если задана переменная
`D3M3NK0_HOME` — в ней (так делают тесты, чтобы не трогать настоящие
настройки).

```mermaid
flowchart LR
  subgraph HOME["~/.d3m3nk0 или D3M3NK0_HOME"]
    CFG["config.json<br/>настройки, профили, ключи API,<br/>MCP-серверы, правила доступа"]
    subgraph SES["sessions/"]
      J["ГГГГММДД-ЧЧММСС-xxxx.jsonl<br/>журнал одной сессии"]
      PIN["pinned.json<br/>закреплённые сессии"]
    end
    TA["tasks.json<br/>дела и напоминания"]
    PH["phrases.json<br/>готовые фразы"]
    UN["undo/&lt;id сессии&gt;/<br/>прежние версии файлов"]
    PET["pets/&lt;имя&gt;/<br/>pet.json, лист кадров, миниатюра"]
  end

  subgraph WD["Рабочая папка workdir"]
    RULES["D3M3NK0.md, AGENTS.md, CLAUDE.md<br/>правила проекта"]
    ATT["Вложения/<br/>вставленные и перетащенные файлы"]
  end

  LS[("localStorage окна<br/>внешний вид, ширина боковой панели,<br/>свёрнута ли она, имя агента,<br/>что выбирали в палитре команд,<br/>день последней сводки")]

  config_js["config.js"] -- "loadConfig / saveConfig" --> CFG
  session_js["session.js"] -- "append, load, list, rename" --> J
  session_js -- "setPinned" --> PIN
  undo_js["edit-history.js"] -- "before, after, revert" --> UN
  tasks_js["tasks.js"] -- "addTask, claimDue" --> TA
  phrases_js["phrases.js"] -- "changePhrase" --> PH
  pets_js["pets.js"] -- "install, remove, sheet" --> PET
  agent_js["agent.js"] -- "читает при сборке промпта" --> RULES
  attach_js["attachments.js"] -- "копирует" --> ATT
  look_js["renderer/look.js, app.js"] --> LS
```

### Настройки: `config.json`

- `loadConfig()` склеивает `DEFAULTS` из `config.js` с сохранённым файлом;
  битый файл даёт значения по умолчанию.
- `saveConfig(patch)` перечитывает файл, накладывает `patch` и пишет целиком.
- Основные поля: `provider`, `model`, `baseUrl`, `apiKey`, `maxTokens`,
  `workdir`, `temperature`, `permissionMode` (`ask` | `allow-edits` | `yolo`), `notify`,
  `contextBudget`, `toolResultTruncateTokens`, `mcpServers`, тайм-ауты и
  `fallbackModels`, `alwaysAllow`, `profiles` и `activeProfile`, `agents` и `activeAgent`, `language`,
  `uiTheme`, `uiGlass` (прозрачное окно, только Linux), `pet` (питомец: включён, какой, место), `creatorMode`, `creatorRepo` и `defenderMode`.
- **Действующие** настройки считаются на лету и не сохраняются:
  `defenderConfig(creatorConfig(agentConfig(effectiveConfig(loadConfig()))))`. Профиль накладывается поверх
  обычных полей и не перетирает их.
- Ключи API живут только здесь. В окно они не уходят: `config:get` отдаёт вместо ключа
  маску и признак `hasKey`, ключи профилей убирает `maskProfiles()`.

### Сессии: журнал JSONL

- Один файл на сессию: `sessions/<id>.jsonl`, `id` — дата, время и случайный
  хвост. `id` проверяется регуляркой, чтобы не выйти из папки сессий.
- Журнал только дописывается (`fs.appendFileSync`), одна строка — одна запись
  `{"ts": …, "entry": {…}}`:
  - `{ kind: 'message', message }` — сообщение в каноническом формате;
    у ответа модели в нём же лежит `usage`;
  - `{ kind: 'meta', meta: { name } }` — авто-имя, один раз по первому
    сообщению пользователя;
  - `{ kind: 'meta', meta: { name, source: 'manual' } }` — ручное имя,
    действует последнее и всегда важнее авто-имени;
  - `{ kind: 'turn', outcome }` — итог хода: `done`, `stopped`, `error`, `guard`, `length`, `ask`. Нет его после
    последнего сообщения — ход оборвался. Читает сводка дня (`brief.js`), в историю для модели не входит.
- Запись идёт сразу после каждого шага цикла, а не в конце ответа: при
  падении журнал содержит всё, что к нему привело.
- Картинки в журнал не пишутся (`withoutImageData()`), только путь к файлу.
- Битая строка пропускается при чтении и не ломает загрузку сессии.
- Загрузка (`session:load`) читает журнал, создаёт `Session` с тем же `id` и
  пересобирает агента с этой историей.

## 6. MCP

`McpManager` запускает каждый сервер из `config.mcpServers` как дочерний
процесс и общается с ним по stdio через `@modelcontextprotocol/sdk`.
Инструменты сервера получают имена `mcp__<server>__<tool>` и попадают в тот же
список, что и встроенные. Набор можно сузить полями `tools` (белый список) и
`exclude` (чёрный). Сервер, который не ответил за `startupTimeoutMs`
(по умолчанию 45 с), пропускается с ошибкой в чате, а не вешает окно.

## 7. Язык

Ключ словаря `src/i18n/dict.js` — русская строка, переменные пишутся как
`{var}`. `tr()` переводит на текущий язык интерфейса, `t(lang, …)` — на
заданный (так собирается системный промпт). Описания инструментов для модели
остаются по-русски. Новая строка интерфейса — только через `tr()` и с записью
в словарь: `npm run test:regression` ловит русский литерал без перевода.

## 8. Режимы «Создатель» и «Защитник» (кратко)

Режим, в котором агент дорабатывает копию собственного кода, а не запущенную
программу. `creatorConfig()` подменяет рабочую папку на папку копии и
понижает `yolo` до `allow-edits`; `creatorBlock()` без вопроса отказывает в
доступе к папкам с ключами и в опасных git-командах. Перенос правок в основную
версию — после тестов копии и подтверждения, только fast-forward. Подробности —
в комментариях в начале `src/core/creator.js` и `src/core/creator-guard.js`. Этот режим ведётся отдельно;
при работе над другими частями его не меняют.

«Защитник» — помощь с безопасностью своих устройств, сети и файлов.
`defenderConfig()` ставит доступ `ask` и `defenderActive`, рабочая папка не
меняется. `checkAction()` в этом режиме спрашивает о каждой команде, записи и MCP:
«Разрешать всегда» и `allow` из файла правил не действуют. Инструкцию добавляет
`buildSystemPrompt()`. Схемы `security_scan`, `security_known`, `file_check`, `network_check` и `reverse_open` модель получает только в этом режиме, скиллы
режима открываются через `skill_read`. Вместе режимы не работают: `cleanSettings()` при включении
одного выключает второй, а если в `config.json` оба — работает «Создатель».

«Осторожный режим» зависит от модели, а не от задачи, поэтому `live()` его не накладывает: `Agent.checkAction()`
каждый раз спрашивает `cautiousState()` по текущей модели, и смена модели посреди чата меняет режим сразу.
Файлы, о которых больше не спрашиваем (созданы агентом или правка разрешена), — в `agent.clearedFiles`, до
конца чата. С «Защитником» действуют правила «Защитника»: они строже.

`reverse_open` после вопроса переподключает плагин через тот же `McpManager`, но с `adapt`: модель видит
только `SHORT_SET`. Состояние живёт в `agent.reverse`; `checkAction()` спрашивает у него `decide()`: чтение
открытого файла — без вопроса, остальные инструменты плагина — отказ. Пересборка агента (новый чат,
настройки) начинает с чистого листа, набор из настроек возвращается.

## 9. Тесты

Модель в тестах не вызывается: `test/helpers/fake-llm.js` поднимает
локальный сервер, который отвечает заранее заданными ходами, а
`test/helpers/fake-mcp.js` — поддельный MCP-сервер. Тесты работают во
временных папках с `D3M3NK0_HOME` в `os.tmpdir()`.

| Команда | Файл | Что проверяет |
|---|---|---|
| `npm test` | `test/characters.js`, `test/smoke.js`, `security.js`, `unit.js`, `rules.js`, `env-allowlist.js`, `summarizer.js`, `error-handling.js`, `review-fixes.js`, `review-rest.js`, `creator-guard.js`, `defender.js`, `cautious.js`, `security-scan.js`, `scan-compare.js`, `file-check.js`, `network-check.js`, `server-switch.js`, `side-panel.js`, `edit-history.js`, `pets.js`, `tasks.js`, `web-search.js`, `commands.js`, `brief.js` | инструменты, границы папки, адаптеры провайдеров, опасные команды и правила доступа, окружение дочерних процессов, кот-суммаризатор, исправления из ревью, запреты режима создателя, режим «Защитник», осторожный режим и последствия команд, осмотр компьютера, сравнение с прошлым, проверка файла и сети, смена локальной модели (на подставных данных), каталог и файлы питомцев (поддельный каталог `test/helpers/fake-petdex.js`), дела и напоминания с подставными часами |
| `npm run test:regression` | `test/regression.js` | цикл агента, стрим, отмена, контекст, сессии, профили, i18n; заодно — что каждый модуль `src/core/` описан в этом документе |
| `npm run test:mcp` | `test/mcp-smoke.js` | клиент MCP |
| `npm run test:window` | `test/window-attachments.js`, `window-characters.js`, `window-comfort.js`, `window-settings.js`, `window-splash.js`, `window-choice.js`, `window-server.js`, `window-dock.js`, `window-winter.js`, `window-cat.js`, `window-composer.js`, `window-pets.js`, `window-tasks.js`, `window-web.js`, `window-commands.js`, `window-brief.js` | настоящее окно Electron (нужен Electron и дисплей) |

## 10. Что сознательно упрощено

- нет субагентов и параллельных задач;
- нет хуков и пользовательских команд;
- один диалог на окно.

## 11. С чего начать чтение кода

1. `src/core/providers.js` — как история превращается в запрос.
2. `src/core/agent.js` — сам цикл и гейт.
3. `src/core/tools.js` — что агент умеет и где его границы.
4. `src/core/mcp.js` — как подключаются внешние инструменты.
5. `src/main/main.js` и `src/renderer/app.js` — как это показывается.
