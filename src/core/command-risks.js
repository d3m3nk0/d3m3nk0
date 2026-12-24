'use strict';

/**
 * Последствия действия простыми словами — для карточки подтверждения: что
 * сделает, чем грозит, можно ли вернуть. Текст пишет код, а не модель: она может
 * ошибиться или приукрасить. Чего код не знает, о том так и говорит.
 *
 * Здесь же команды, которые спрашивают всегда, даже в yolo (alwaysAsks()):
 * защита и права, система, установка и скачивание, отправка наружу, удаление
 * моделей. Удаление файлов, потеря правок в git и скрытые запуски — dangerous.js.
 *
 * Как и там, это узнавание типовых форм, а не разбор shell: команда, собранная
 * из переменных, и содержимое скрипта не видны.
 */

const fs = require('node:fs');
const path = require('node:path');
const { tr } = require('../i18n/i18n');
const {
  splitCommand, stripPrefixes, innerCommands, baseProgram, parseGit, fileDeletions, gitDiscards, gitLosesWork, hiddenLaunches, diskChange,
  DELETE_PROGRAMS, DELETE_PATTERNS, DOWNLOAD_EXEC, SECRET_HINT,
} = require('./dangerous');

const BACK = 'да, настройку можно вернуть обратно';
const PARTLY = 'частично: удалить потом можно, но код установки уже выполнится';
const SENT = 'нет: отправленное уже не забрать';
const UNDO = 'да: «Вернуть как было» у правки, в терминале — /undo; кроме файлов больше 20 МБ';
const DEPENDS = 'неизвестно';
const UNKNOWN_RISK = 'Последствия неизвестны. Если не понимаете, зачем это, откажитесь.';

/** Последствия по видам: [что сделает, чем грозит, можно ли вернуть]. always — спрашивать в любом режиме. */
const always = (...text) => ({ always: true, text });
const usual = (...text) => ({ always: false, text });
const KINDS = {
  firewallOff: always('Выключит брандмауэр Windows', 'Компьютер хуже защищён от подключений из сети.', 'да, включить обратно'),
  firewall: always('Изменит правила брандмауэра', 'Программа из сети может получить доступ к компьютеру или потерять его.', BACK),
  network: always('Изменит настройки сети', 'Может пропасть интернет или открыться доступ к папкам.', BACK),
  wifiKey: always('Покажет пароль Wi-Fi', 'Пароль попадёт в чат и к модели.', 'нет, но пароль можно сменить в роутере'),
  antivirus: always('Изменит настройки антивируса', 'Вредная программа может пройти незамеченной.', BACK),
  scripts: always('Изменит политику запуска скриптов', 'Чужие скрипты PowerShell смогут запускаться без проверки.', BACK),
  users: always('Изменит пользователей или пароли компьютера', 'Кто-то другой может получить доступ, или вы его потеряете.', 'частично: старый пароль не вернуть'),
  access: always('Изменит, кому доступны файлы', 'Файлы могут открыться посторонним или стать недоступны вам.', 'только если знать прежние права'),
  runas: always('Запустит программу от имени другого пользователя', 'С правами администратора она может изменить весь компьютер.', DEPENDS),
  autostart: always('Изменит автозапуск или задания по расписанию', 'Программа сможет запускаться сама, без вашего ведома.', 'да, если удалить или вернуть задание'),
  services: always('Изменит службы Windows или Linux', 'Часть программ или сама система может перестать работать.', BACK),
  registry: always('Изменит реестр Windows', 'Ошибка может сломать программу или систему.', 'только если есть копия прежних значений'),
  env: always('Изменит переменные среды насовсем', 'Программы могут перестать находить нужные файлы.', 'только если знать прежнее значение'),
  power: always('Выключит, перезагрузит компьютер или завершит сеанс', 'Несохранённая работа во всех программах пропадёт.', 'нет, несохранённое не вернуть'),
  kill: always('Принудительно завершит программу', 'Несохранённая работа в ней пропадёт.', 'программу можно запустить снова, несохранённое не вернуть'),
  install: always('Установит или обновит программы или пакеты', 'При установке выполняется чужой код, он может всё, что можете вы.', PARTLY),
  uninstall: always('Удалит программу с компьютера', 'Вместе с ней могут пропасть её настройки и данные.', 'программу можно поставить снова, данные — не всегда'),
  download: always('Скачает файлы из интернета', 'Файл может быть вредным или занять много места.', 'да, скачанное можно удалить'),
  model: always('Скачает модель', 'Это может быть десятки гигабайт, а источник стоит проверить.', 'да, модель можно удалить'),
  push: always('Отправит коммиты на сервер git', 'Код увидят все, у кого есть доступ к репозиторию.', 'частично: чужие копии не отозвать'),
  pushForce: always('Перезапишет или удалит историю на сервере git', 'Чужие и ваши прошлые коммиты там могут пропасть.', 'только если у кого-то осталась копия'),
  publish: always('Опубликует или изменит данные в интернете', 'Это увидят другие люди.', 'частично: чужие копии не отозвать'),
  send: always('Отправит данные в интернет', 'В них могут быть личные сведения или пароли.', SENT),
  modelDelete: always('Удалит скачанную модель', 'Понадобится — придётся скачивать заново.', 'да, скачать снова'),
  wslDelete: always('Удалит систему Linux (WSL) со всеми файлами в ней', 'Пропадут все файлы этой системы.', 'нет, если нет копии'),

  downloadRun: usual('Скачает программу и сразу запустит', 'Чужой код выполнится без проверки и сможет всё, что можете вы.', DEPENDS),
  disk: usual('Изменит диск, теневые копии или загрузку системы', 'Можно потерять все данные или остаться без загрузки компьютера.', 'нет, если нет копии'),
  remove: usual('Удалит файлы', 'Файлы удаляются мимо корзины.', 'нет, если нет копии или git'),
  discard: usual('Сотрёт правки, которых нет в коммите', 'Несохранённая в git работа пропадёт.', 'нет'),
  encoded: usual('Выполнит закодированную команду', 'Так прячут настоящее содержание команды. Читайте расшифровку.', DEPENDS),
  detached: usual('Запустит отдельную программу', 'Агент не увидит, что она делает, и не сможет её остановить.', DEPENDS),
  secrets: usual('Обратится к папке настроек агента', 'Там лежат ключи API.', 'нет: утёкший ключ придётся менять'),
  move: usual('Переместит или переименует файлы', 'Файл с таким же именем на новом месте может быть заменён.', 'переместить обратно можно, заменённый файл — нет'),
  copy: usual('Скопирует файлы', 'Файл с таким же именем на новом месте может быть заменён.', 'копию можно удалить, заменённый файл не вернуть'),
  redirect: usual('Похоже, запишет вывод в файл', 'Прежнее содержимое этого файла может пропасть.', 'нет, если нет копии или git'),
  mkdir: usual('Создаст папку', 'Ничем: существующие файлы не меняются.', 'да, папку можно удалить'),
  commit: usual('Сохранит правки в git на этом компьютере', 'Могут запуститься проверки, которые записаны в самом проекте.', 'да, коммит можно отменить'),
  remote: usual('Подключится к другому компьютеру', 'Команда выполнится там с вашими правами.', DEPENDS),
  read: usual('Только прочитает и покажет', 'Файлы не меняются, но прочитанное увидит модель.', 'возвращать нечего'),
};

const UNKNOWN = {
  script: ['Запустит программу или скрипт: {name}', 'Последствия неизвестны: скрипт может всё, что можете вы. Если не понимаете, зачем это, откажитесь.', DEPENDS],
  project: ['Запустит команду, записанную в проекте: {name}', 'Последствия неизвестны: скрипт может всё, что можете вы. Если не понимаете, зачем это, откажитесь.', DEPENDS],
  other: ['Выполнит команду: {name}', UNKNOWN_RISK, DEPENDS],
};

const set = (text) => new Set(text.split(' '));

const READERS = set('dir ls type cat gc get-content gci get-childitem get-item gi echo write-output write-host findstr grep select-string sls more head tail wc tree pwd get-location whoami hostname ver where which get-command gcm tasklist ps get-process gps get-service get-date test-path measure-object select-object sort-object where-object format-table format-list out-string out-null cd chdir set-location sl pushd popd cls clear set chcp title exit systeminfo ipconfig ping df du stat diff fc comp');
const GIT_READERS = set('status log diff show blame describe rev-parse ls-files shortlog grep cat-file ls-tree rev-list');
const INTERPRETERS = set('python python3 py pythonw node deno bun perl ruby php lua wscript cscript mshta rundll32 regsvr32 powershell pwsh cmd bash sh zsh dash ksh java dotnet make cmake cargo go');
const MOVERS = set('move mv mi move-item ren rename rename-item rni');
const COPIERS = set('copy cp cpi copy-item xcopy robocopy');
const MKDIRS = set('mkdir md');

// Менеджеры пакетов: подкоманды, которые ставят или запускают чужой код.
const NPM_INSTALL = set('install i in ins inst insta instal isnt isnta isntal isntall add ci ic clean-install update up upgrade udpate exec x create init link ln it cit install-test install-ci-test dlx');
const INSTALL = {
  npm: NPM_INSTALL, pnpm: NPM_INSTALL, yarn: NPM_INSTALL, bun: set('install i add update upgrade x create link'),
  pip: set('install download'), pip3: set('install download'), pipx: set('install run upgrade upgrade-all inject reinstall'),
  conda: set('install create update upgrade'), mamba: set('install create update upgrade'), poetry: set('add install update'),
  uv: set('add sync'), gem: set('install update'), cargo: set('install add update'), go: set('install get'),
  composer: set('install require update'), winget: set('install add upgrade update import'), choco: set('install upgrade'),
  scoop: set('install update'), brew: set('install upgrade reinstall'), apt: set('install upgrade full-upgrade dist-upgrade'),
  'apt-get': set('install upgrade dist-upgrade'), dnf: set('install upgrade update'), yum: set('install upgrade update'),
  zypper: set('install in update up'), apk: set('add upgrade'), snap: set('install refresh'), flatpak: set('install update'),
};
const REMOVE = {
  winget: set('uninstall remove rm'), choco: set('uninstall'), scoop: set('uninstall'), brew: set('uninstall remove rm'),
  apt: set('remove purge autoremove'), 'apt-get': set('remove purge autoremove'), dnf: set('remove erase'), yum: set('remove erase'),
  zypper: set('remove rm'), apk: set('del'), snap: set('remove'), flatpak: set('uninstall remove'),
};
// Флаги менеджеров со значением отдельным словом: npm --prefix папка install.
const VALUE_FLAGS = set('--prefix --cwd --dir -c --registry --cache --userconfig --filter -w --workspace --python --proxy --index-url --project --directory --manifest-path --config');

const GH_CHANGES = set('create comment merge edit close delete review upload ready reopen sync rename fork archive unarchive set run rerun cancel enable disable lock unlock transfer add remove pin');
const PERSIST_CMDLET = /^(?:set|new|remove|clear|rename|copy|move)-item(?:property)?$|^(?:sp|si|ni|ri|rp|clp|mp|cpp|rnp)$/;

/** Первая подкоманда менеджера пакетов: слова без флагов и их значений. */
function subcommands(rest) {
  const out = [];
  for (let k = 0; k < rest.length; k++) {
    if (rest[k].startsWith('-')) {
      if (VALUE_FLAGS.has(rest[k])) k++;
    } else out.push(rest[k]);
  }
  return out;
}

/** Все адреса в команде — этот же компьютер (проверка своего сервера, а не отправка наружу). */
function onlyLocal(words) {
  if (words.some((w) => /[$%]/.test(w) || /^(?:-x|--proxy|--resolve|--connect-to|-K|--config|--next|--socks\S*|--preproxy)/.test(w))) return false;
  let local = 0;
  for (const w of words.slice(1)) {
    const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(w);
    const bare = /^(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]|$)/i.test(w);
    if (!full && !bare) {
      if (w.includes('://')) return false;
      continue;
    }
    let host;
    try {
      host = new URL(full ? w : `http://${w}`).hostname;
    } catch {
      return false;
    }
    if (!/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host)) return false;
    local++;
  }
  return local > 0;
}

/** curl, wget и их аналоги PowerShell: отправка, скачивание или просто чтение страницы. */
function webKinds(prog, words, rest) {
  const kinds = [];
  const has = (re) => words.some((w) => re.test(w));
  const after = (re) => words[words.findIndex((w) => re.test(w)) + 1] || '';
  const ps = /^(?:iwr|irm|invoke-)/.test(prog);
  const method = has(/^-(?:X|-request|-method|me(?:t(?:h(?:o(?:d)?)?)?)?)$/i) ? after(/^-(?:X|-request|-method|me(?:t(?:h(?:o(?:d)?)?)?)?)$/i) : (words.map((w) => w.match(/^(?:-X|--request=|--method=|-method:)(\w+)$/i)).find(Boolean) || [])[1];
  const writes = method && !/^(?:get|head|options)$/i.test(method);
  const body = has(/^--(?:data\S*|form\S*|json|upload-file\S*|url-query|post-data\S*|post-file\S*|body-data\S*|body-file\S*)$/i)
    || (prog === 'curl' && has(/^-[a-zA-Z]*[dFT]/))
    || has(/^-(?:body|bod|infile|inf|form)(?::|$)/i);
  if ((writes || body) && !onlyLocal(words)) kinds.push('send');
  let saves = false;
  if (prog === 'wget') saves = !has(/^-[a-zA-Z]*O-?$/) || !has(/^(?:-|-[a-zA-Z]*O-)$/);
  if (prog === 'wget' && has(/^--(?:spider|help|version)$/)) saves = false;
  if (prog === 'curl' || ps) {
    const to = has(/^-[a-zA-Z]*o$/) ? after(/^-[a-zA-Z]*o$/) : '';
    const named = has(/^(?:--output(?:-dir)?|--remote-name\S*)(?:=|$)/) || (!ps && has(/^-(?!X)[a-zA-Z]*O/)) || has(/^-outf/i) || (!ps && has(/^-[a-zA-Z]*o./));
    saves = named || (!!to && !/^(?:nul|\/dev\/null)$/i.test(to));
  }
  if (saves) kinds.push('download');
  if (!kinds.length && rest.length) kinds.push(null);
  return kinds;
}

/** Виды последствий одной части команды. Пусто — не узнали. */
function segmentKinds(words) {
  const prog = baseProgram(words[0]);
  const rest = words.slice(1).map((w) => w.toLowerCase());
  const has = (re) => rest.some((w) => re.test(w));
  const [a = '', b = ''] = rest;
  const cmdlet = (re) => re.test(prog);

  // Защита и права
  if (prog === 'netsh') {
    if (has(/^key=clear$/)) return ['wifiKey'];
    if (has(/^(?:show|dump|\?|\/\?|help)$/) && !has(/^(?:set|add|delete|reset|exec|import|-f)$/)) return ['read'];
    if (has(/^(?:adv)?firewall$/)) return has(/^(?:off|disable|mode=disable)$/) ? ['firewallOff'] : ['firewall'];
    return ['network'];
  }
  if (prog === 'set-netfirewallprofile') return has(/^(?:\$?false|0)$|:\$?false$/) ? ['firewallOff'] : ['firewall'];
  if (cmdlet(/^(?:new|set|remove|disable|enable|rename|copy)-netfirewall/)) return ['firewall'];
  if (prog === 'ufw' && a !== 'status') return a === 'disable' ? ['firewallOff'] : ['firewall'];
  if (cmdlet(/^(?:iptables|ip6tables|nft)$/) && !has(/^(?:-l|-s|--list|list)$/)) return ['firewall'];
  if (cmdlet(/^(?:set|add|remove)-mppreference$/) || (prog === 'mpcmdrun' && has(/^-(?:removedefinitions|restore)$/))) return ['antivirus'];
  if (prog === 'set-executionpolicy') return ['scripts'];
  if (prog === 'net' || prog === 'net1') {
    const change = rest.length > 2 || has(/^\/(?:add|delete|del|active|domain)/);
    if (/^(?:users?|localgroup|group|accounts)$/.test(a)) return change || (a === 'accounts' && b) ? ['users'] : ['read'];
    if (/^(?:start|stop|pause|continue)$/.test(a)) return b ? ['services'] : ['read'];
    if (/^(?:use|share|session)$/.test(a)) return b ? ['network'] : ['read'];
  }
  if (cmdlet(/^(?:new|set|remove|enable|disable|rename)-local(?:user|group)$|^(?:add|remove)-localgroupmember$|^(?:useradd|usermod|userdel|adduser|deluser|passwd|chpasswd|groupadd|groupdel|visudo)$/)) return ['users'];
  if (prog === 'icacls' || prog === 'cacls') return has(/^\/(?:grant|deny|remove|reset|setowner|inheritance|setintegritylevel|restore|substitute|g|p|r|d|e|s:)/) ? ['access'] : ['read'];
  if (cmdlet(/^(?:takeown|set-acl|chmod|chown|chgrp|setfacl)$/)) return ['access'];
  if (prog === 'runas') return ['runas'];

  // Система
  if (prog === 'schtasks') return !a || (has(/^\/query$/) && !has(/^\/(?:create|change|delete|run|end)$/)) ? ['read'] : ['autostart'];
  if (cmdlet(/^(?:register|set|unregister|enable|disable|start|stop)-scheduledtask$|^register-scheduledjob$/)) return ['autostart'];
  if (prog === 'crontab') return has(/^-l$/) ? ['read'] : ['autostart'];
  if (prog === 'at' && rest.length) return ['autostart'];
  if (prog === 'sc') {
    const sub = a.startsWith('\\\\') ? b : a;
    if (/^(?:query|queryex|qc|qdescription|qfailure|sdshow|getdisplayname|getkeyname|enumdepend)$/.test(sub)) return ['read'];
    if (/^(?:create|delete|config|start|stop|pause|continue|control|failure|failureflag|description|sidtype|privs|sdset|triggerinfo|boot|lock)$/.test(sub)) return ['services'];
    return []; // в PowerShell sc — Set-Content
  }
  if (cmdlet(/^(?:set|start|stop|restart|new|remove|suspend|resume)-service$|^(?:spsv|sasv)$/)) return ['services'];
  if (prog === 'systemctl' || prog === 'service' || prog === 'launchctl') {
    return has(/^(?:status|show|cat|list|print|list-.*|is-.*|--status-all)$/) ? ['read'] : ['services'];
  }
  if (prog === 'reg') return /^(?:query|compare)$/.test(a) ? ['read'] : /^export$/.test(a) ? ['redirect'] : ['registry'];
  if (prog === 'regedit' && rest.length) return ['registry'];
  if (PERSIST_CMDLET.test(prog) && has(/(?:^|:)(?:hk(?:lm|cu|cr|u|cc):|(?:microsoft\.powershell\.core\\)?registry::)/)) return ['registry'];
  if (prog === 'setx') return ['env'];
  if (prog === 'shutdown') return has(/^[/-]a$/) ? [] : ['power'];
  if (cmdlet(/^(?:restart-computer|stop-computer|logoff|reboot|poweroff|halt)$/)) return ['power'];
  if (cmdlet(/^(?:taskkill|tskill|stop-process|spps|kill|pkill|killall)$/)) return ['kill'];
  if (prog === 'wmic' && has(/^process$/) && has(/^(?:delete|terminate)$/)) return ['kill'];
  if (diskChange(words)) return ['disk'];

  // Модели
  if (prog === 'ollama') {
    if (/^(?:pull|run|create)$/.test(a)) return ['model'];
    if (a === 'rm') return ['modelDelete'];
    if (a === 'push') return ['publish'];
    if (/^(?:list|ls|ps|show|--version|-v)$/.test(a)) return ['read'];
  }
  if (prog === 'lms' && a === 'get') return ['model'];
  if (prog === 'hf' || prog === 'huggingface-cli') {
    if (a === 'download') return ['model'];
    if (/^upload/.test(a)) return ['publish'];
    if (a === 'delete-cache' || (a === 'cache' && /^(?:delete|rm|prune)$/.test(b))) return ['modelDelete'];
  }
  if (prog === 'wsl' && has(/^--unregister$/)) return ['wslDelete'];
  if (prog === 'wsl' && has(/^--install$/)) return ['install'];

  // Установка
  const subs = subcommands(rest);
  if (cmdlet(/^(?:python3?|py)$/)) {
    const i = rest.indexOf('-m');
    if (i >= 0 && /^(?:pip|uv|pipx)$/.test(rest[i + 1] || '')) return segmentKinds(words.slice(i + 2));
  }
  if (prog === 'uv' && /^(?:pip|tool)$/.test(subs[0] || '') && /^(?:install|sync|run|upgrade)$/.test(subs[1] || '')) return ['install'];
  if (prog === 'dotnet' && (subs[0] === 'add' || (/^(?:tool|workload)$/.test(subs[0] || '') && /^(?:install|update)$/.test(subs[1] || '')))) return ['install'];
  if (prog === 'yarn' && !subs.length && !has(/^(?:-v|--version|-h|--help)$/)) return ['install'];
  if (Object.hasOwn(INSTALL, prog) && INSTALL[prog].has(subs[0])) return ['install'];
  if (Object.hasOwn(REMOVE, prog) && REMOVE[prog].has(subs[0])) return ['uninstall'];
  if (prog === 'pacman' && has(/^-s(?![si])/)) return ['install'];
  if (prog === 'pacman' && has(/^-r/)) return ['uninstall'];
  if ((prog === 'npx' && !has(/^--no(?:-install)?$/)) || prog === 'uvx' || prog === 'bunx') return ['install'];
  if (prog === 'msiexec') return has(/^[/-](?:x|uninstall)/) ? ['uninstall'] : ['install'];
  if (cmdlet(/^(?:install|update)-(?:module|package|script|psresource)$|^add-appx(?:provisioned)?package$/) || (prog === 'code' && has(/^--install-extension/))) return ['install'];
  if (cmdlet(/^uninstall-package$|^remove-appx(?:provisioned)?package$/)) return ['uninstall'];

  // Отправка и скачивание
  if (prog === 'git') {
    const { sub, args, alias } = parseGit(words);
    if (alias) return [];
    if (sub === 'push') {
      if (args.some((x) => x === '-n' || x === '--dry-run')) return [];
      return args.some((x) => /^(?:-[a-z]*[fd][a-z]*|--force\S*|--delete|--mirror|--prune|[+:].+)$/.test(x)) ? ['pushForce'] : ['push'];
    }
    if (sub === 'clone' || (sub === 'submodule' && /^(?:add|update)$/.test(args[0] || ''))) return ['download'];
    if (sub === 'send-email') return ['send'];
    if (sub === 'add' || sub === 'commit') return ['commit'];
    const outputs = args.some((x) => /^(?:--output|--ext-diff|--textconv|-O|--open-files)/.test(x));
    if (GIT_READERS.has(sub) && !outputs && !words.slice(1).some((w) => /^(?:-c|--config-env|--exec-path)/.test(w))) return ['read'];
    if (words.length === 2 && words[1] === '--version') return ['read'];
    return [];
  }
  if (prog === 'gh') {
    if (a === 'api') return has(/^(?:-x|--method|-f|--field|--raw-field|--input)/) ? ['publish'] : [];
    if (/^(?:repo|release|run|gist)$/.test(a) && /^(?:clone|download)$/.test(b)) return ['download'];
    if (GH_CHANGES.has(b)) return ['publish'];
    return [];
  }
  if ((cmdlet(/^(?:npm|pnpm|yarn|cargo|poetry|uv)$/) && subs[0] === 'publish') || (prog === 'twine' && a === 'upload') || (prog === 'docker' && a === 'push')) return ['publish'];
  if (prog === 'docker' && a === 'pull') return ['download'];
  if (cmdlet(/^(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/)) return webKinds(prog, words, rest).filter(Boolean);
  if (cmdlet(/^(?:start-bitstransfer|aria2c|yt-dlp|youtube-dl)$/) || (prog === 'bitsadmin' && has(/^\/(?:transfer|addfile)$/)) || (prog === 'certutil' && has(/^[/-]urlcache$/))) return ['download'];
  if (cmdlet(/^(?:scp|rsync)$/) && has(/^[^\\/:]{2,}:/)) return ['send'];
  if (cmdlet(/^(?:sftp|ftp|send-mailmessage)$/) && rest.length) return ['send'];
  if (prog === 'ssh' && rest.length) return ['remote'];

  // Обычные действия с файлами
  if (MOVERS.has(prog)) return ['move'];
  if (COPIERS.has(prog)) return ['copy'];
  if (MKDIRS.has(prog)) return ['mkdir'];
  return [];
}

/** Команда из папки проекта с именем системной (dir.bat, findstr.cmd): такой «безобидной» верить нельзя. */
function shadowed(prog, cwd) {
  if (!cwd) return false;
  return ['.bat', '.cmd', '.exe', '.com', '.ps1'].some((ext) => fs.existsSync(path.join(cwd, prog + ext)));
}

/** «Только прочитает» — лишь для имени без пути и без подмены в папке команды. */
function readsOnly(words, cwd) {
  const prog = baseProgram(words[0]);
  if (/[\\/]/.test(words[0]) || shadowed(prog, cwd)) return false;
  const args = words.slice(1);
  if (prog === 'hostname' && args.length) return false; // hostname имя — сменит имя компьютера
  if (prog === 'ipconfig' && args.some((x) => !/^\/(?:all|displaydns)$/i.test(x))) return false;
  if (prog === 'tree' && args.some((x) => /^-[a-z]*o/i.test(x))) return false;
  if (READERS.has(prog)) return true;
  return words.length === 2 && /^(?:--version|-v)$/i.test(words[1]) && /^(?:node|npm|npx|python3?|py|pip|cargo|go|dotnet|java|ollama)$/.test(prog);
}

/** Команда без экранирования (n^etsh и n`etsh — это netsh) и без «2>&1», «> nul»: они файлов не пишут. */
const plain = (text) => String(text || '')
  .replace(/\^(?=\S)/g, '')
  .replace(/(?<=\w)`(?=\w)/g, '')
  .replace(/(?:(?<!\S)[0-9*])?>>?\s*(?:&\d|nul(?![\w.])|\$null\b|\/dev\/null\b)/gi, ' ');

/** Разбор команды: [{ kind, words }] — узнанное, [{ unknown, words }] — остальное. */
function inspect(command, cwd, depth = 0) {
  const found = [];
  for (const raw of splitCommand(command)) {
    const words = stripPrefixes(raw);
    if (!words.length || words.every((w) => /^[$@]?$/.test(w))) continue;
    const prog = baseProgram(words[0]);
    const inner = depth < 4 ? innerCommands(words).filter((x) => x.trim()) : [];
    for (const sub of inner) found.push(...inspect(sub, cwd, depth + 1));
    const kinds = segmentKinds(words);
    for (const kind of kinds) {
      // «Прочитает» — обещание, его проверяем строже, чем предупреждение.
      if (kind === 'read' && (/[\\/]/.test(words[0]) || shadowed(prog, cwd))) found.push({ unknown: 'script', words });
      else found.push({ kind, words });
    }
    if (kinds.length || inner.length || DELETE_PROGRAMS.has(prog) || gitLosesWork(words, cwd)) continue;
    if (['start', 'saps', 'start-process'].includes(prog)) continue; // скажет hiddenLaunches
    if (readsOnly(words, cwd)) found.push({ kind: 'read', words });
    else if (/^(?:npm|pnpm|yarn|bun)$/.test(prog)) found.push({ unknown: 'project', words });
    else if (INTERPRETERS.has(prog) || shadowed(prog, cwd) || /[\\/]|\.(?:bat|cmd|ps1|exe|com|sh|py|js|vbs)$/i.test(words[0])) found.push({ unknown: 'script', words });
    else found.push({ unknown: 'other', words });
  }
  if (depth === 0) {
    const whole = (kind) => found.push({ kind, words: [String(command).trim()] });
    if (/\bstart menu\\programs\\startup\b|\bshell:(?:common )?startup\b|\[environment\]::getfolderpath\(\s*['"]?startup/i.test(command)) whole('autostart');
    if (/\[(?:system\.)?environment\]::setenvironmentvariable\s*\([^)]*,[^)]*,[^)]*(?:user|machine)/i.test(command)) whole('env');
    if (/\.downloadfile(?:async)?\s*\(|\burlretrieve\s*\(/i.test(command)) whole('download');
    if (/\.upload(?:file|string|data)(?:async)?\s*\(/i.test(command)) whole('send');
  }
  return found;
}

/** Части команды, о которых спрашиваем всегда (кроме того, что ловит dangerous.js). */
function alwaysAsks(command) {
  const parts = inspect(plain(command)).filter((f) => f.kind && KINDS[f.kind].always);
  return [...new Set(parts.map((f) => f.words.filter(Boolean).join(' ')))];
}

const SHOWN = 6; // пояснений в карточке
const NAME_LIMIT = 80;

const entry = ([what, risk, undo], vars) => ({ what: tr(what, vars), risk: tr(risk), undo: tr(undo) });

function explainCommand(command, cwd) {
  const text = plain(command);
  const found = inspect(text, cwd);
  const kinds = new Set(found.filter((f) => f.kind).map((f) => f.kind));
  const hidden = hiddenLaunches(command);
  if (DOWNLOAD_EXEC.some((re) => re.test(text))) kinds.add('downloadRun');
  if (fileDeletions(text).length || (!kinds.has('disk') && !kinds.has('registry') && DELETE_PATTERNS.some((re) => re.test(text)))) kinds.add('remove');
  if (gitDiscards(text, cwd).length) kinds.add('discard');
  if (hidden.encoded.length) kinds.add('encoded');
  if (hidden.starts.length) kinds.add('detached');
  if (SECRET_HINT.test(text)) kinds.add('secrets');
  if (/(?<![-=])>/.test(text)) kinds.add('redirect');

  const unknown = new Map();
  for (const f of found) {
    if (!f.unknown) continue;
    const full = f.words.filter(Boolean).join(' ').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '\ufffd');
    const name = full.length > NAME_LIMIT ? `${full.slice(0, NAME_LIMIT)}…` : full;
    unknown.set(name, entry(UNKNOWN[f.unknown], { name }));
  }
  if (!kinds.size && !unknown.size) unknown.set('', entry(UNKNOWN.other, { name: String(command || '').slice(0, NAME_LIMIT) }));
  // Сначала страшное: порядок — как в KINDS, «прочитает» — только если больше сказать нечего.
  const known = Object.keys(KINDS).filter((k) => kinds.has(k) && k !== 'read').map((k) => entry(KINDS[k].text));
  const list = [...known, ...unknown.values()];
  return list.length ? list : [entry(KINDS.read.text)];
}

/**
 * Пояснение к вызову для карточки: { items: [{ what, risk, undo }], more }.
 * exists — файл уже есть и не пуст. null — у инструмента своё описание в причине.
 */
function explainAction(tool, input = {}, { cwd = '', exists = false } = {}) {
  let items = null;
  if (tool === 'run_command') items = explainCommand(input?.command, cwd);
  else if (tool === 'write_file') {
    items = [entry(exists
      ? ['Заменит файл целиком', 'Прежнее содержимое пропадёт.', UNDO]
      : ['Создаст новый файл', 'Существующие файлы не меняются.', 'да, файл можно удалить'])];
  } else if (tool === 'edit_file') items = [entry(['Изменит часть файла', 'Прежний текст в этом месте пропадёт.', UNDO])];
  else if (tool === 'memory' || tool === 'skill_save') items = [entry(['Изменит то, что агент помнит', 'Запись будет действовать во всех будущих чатах.', 'да, в «Настройки → Память и скиллы»'])];
  else if (tool === 'todo') items = [entry(input?.action === 'delete'
    ? ['Удалит дела из списка', 'Напоминания о них не придут.', 'нет']
    : ['Изменит дело в списке', 'Прежний текст или срок пропадёт.', 'да, в разделе «Дела»'])];
  else if (tool === 'web_search') items = [entry(['Отправит запрос в интернет', 'Сервис поиска увидит и сохранит запрос и ваш IP-адрес.', 'нет'])];
  else if (tool === 'web_read') items = [entry(['Откроет страницу в интернете', 'Сайт увидит адрес страницы и ваш IP-адрес. Файлы не скачиваются, скрипты не выполняются.', 'нет'])];
  else if (tool.startsWith('mcp__')) items = [entry(['Вызовет инструмент плагина: {name}', UNKNOWN_RISK, DEPENDS], { name: tool.slice(5).replace('__', ' → ') })];
  if (!items) return null;
  return { items: items.slice(0, SHOWN), more: Math.max(0, items.length - SHOWN) };
}

module.exports = { alwaysAsks, explainAction };
