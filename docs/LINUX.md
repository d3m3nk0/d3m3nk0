# d3m3nk0 на Linux (Ubuntu 24.04, Linux Mint 22)

Проверено на Linux Mint 22 Cinnamon (база Ubuntu 24.04): окно Electron и CLI
работают. Три отличия от Windows:

1. **Node.js 22.** В репозиториях Ubuntu 24.04 — Node.js 18, его не хватит.
   Node 22 ставится из NodeSource:

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt install -y nodejs git
   node -v    # v22 или новее
   ```

   `onnxruntime-node` (голоса Vosk) при установке в Linux скачивает ещё и файлы для
   видеокарты NVIDIA; d3m3nk0 их не использует, отказаться: `ONNXRUNTIME_NODE_INSTALL=skip npm ci`.
   Для распаковки голосов Vosk нужна программа `unzip`.

2. **Старые процессоры** (например, Xeon E5 на китайских платах X79/X99).
   `npm install` проходит, а `npm start` падает с
   `Electron failed to install correctly`, и
   `node node_modules/electron/install.js` пишет `Illegal instruction (core dumped)`.
   Падает не Electron, а его распаковщик архива `@electron-internal/extract-zip`:
   это готовая собранная программа, которой нужны инструкции новее, чем есть у процессора.
   Обход — скачать и распаковать Electron вручную:

   ```bash
   sudo apt install -y unzip
   cd node_modules/electron
   V=$(node -p "require('./package.json').version")
   curl -L -o /tmp/electron.zip https://github.com/electron/electron/releases/download/v$V/electron-v$V-linux-x64.zip
   mkdir -p dist && unzip -o /tmp/electron.zip -d dist
   printf electron > path.txt
   cd ../..
   npm start
   ```

   После `npm ci` и после `npm install` с другой версией Electron шаги повторить. Кнопка
   «Проверить обновление» делает это сама, если установлен `unzip`.
   Нужный архив может уже лежать в `~/.cache/electron`; сумма sha256 для сверки —
   в `node_modules/electron/checksums.json`. Без окна
   (`npm run cli`) Electron не нужен вовсе.

3. **Модель на другом компьютере в домашней сети.** Если сервер модели
   (PolyStrata, LM Studio, Ollama) работает на соседнем компьютере, профиль
   указывает на него по имени или адресу в сети, например
   `http://имя-компьютера.local:8080/v1`. Имя `.local` удобнее IP: адрес от
   роутера может меняться. Сервер должен слушать сеть, а не только
   `127.0.0.1`, и требовать ключ; в Windows порт открывают только для частной
   сети. Поле «Запуск сервера» в таком профиле оставьте пустым: сервер
   запускается на своём компьютере.

   Другой способ — туннель SSH: порт в сеть не открывается, сервер остаётся на
   `127.0.0.1`. На компьютере с моделью, пока окно открыто:

   ```bash
   ssh -N -R 127.0.0.1:8080:127.0.0.1:8080 пользователь@адрес-linux
   ```

   В профиле на Linux тогда `http://127.0.0.1:8080/v1`.

## Прозрачность окна

«Внешний вид» → «Прозрачность окна»: «Лёгкая» или «Сильная», затем перезапустить d3m3nk0. Фон за
окном виден без размытия: в Linux у Electron его нет. Проверено на Cinnamon (X11).

## Питомец на рабочем столе

Работает в сеансе X11 (проверено на Linux Mint 22.3, Cinnamon). В Wayland программам нельзя двигать свои
окна, поэтому переключатель в «Настройки → Питомцы» там выключен и объясняет почему.

## Ярлык

```bash
npm run shortcut
```

Создаёт ярлык в меню приложений и на рабочем столе. Если перенесли папку
программы или обновили Node.js через nvm, выполните команду ещё раз.
