'use strict';

/**
 * Запреты режима создателя (src/core/creator-guard.js): на каждый закрытый
 * обход — проверка, на обычную работу — тоже, чтобы запреты не мешали.
 * Запуск: node test/creator-guard.js (входит в npm test).
 *
 * Всё во временной папке, ключи поддельные, D3M3NK0_HOME временный. Команды
 * здесь только проверяются, а не выполняются.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-creator-')));
const HOME = path.join(TMP, 'agent-home');
process.env.D3M3NK0_HOME = HOME;
// Алиасы и настройки git автора не должны влиять на проверку.
process.env.GIT_CONFIG_GLOBAL = path.join(TMP, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';

const REPO = path.join(TMP, 'copy');
const write = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
write(path.join(HOME, 'config.json'), '{"apiKey":"FAKE-HOME"}');
write(path.join(REPO, '.d3m3nk0', 'config.json'), '{"apiKey":"FAKE-COPY"}');
write(path.join(REPO, '.d3m3nk0', 'sessions', 'a.jsonl'), '{}');
write(path.join(REPO, 'package.json'), '{"name":"d3m3nk0"}');
write(path.join(REPO, '.gitignore'), '.d3m3nk0\n');
write(path.join(REPO, 'src', 'core', 'a.js'));
write(path.join(REPO, 'docs', 'README.md'));
write(process.env.GIT_CONFIG_GLOBAL, '');

const { creatorBlock } = require('../src/core/creator');
const { checkCreatorRepo, APP_ROOT } = require('../src/core/creator');
const { checkAction } = require('../src/core/rules');
const { outsidePath } = require('../src/core/tools');
const { isDangerous } = require('../src/core/dangerous');
const attachments = require('../src/core/attachments');
const { collectLibrary } = require('../src/core/library');

const WIN = process.platform === 'win32';
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { stdio: 'ignore', windowsHide: true });
const link = (target, at) => fs.symlinkSync(target, at, WIN ? 'junction' : 'dir');

let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    failed = true;
  }
}

const cmd = (command, cwd) => creatorBlock('run_command', { command, cwd }, REPO);
/** Собирает все промахи сразу, а не только первый. */
function all(list, fn, re) {
  const bad = list.filter((x) => {
    const r = fn(x);
    return re ? !(r && re.test(r)) : r !== null;
  });
  assert.deepStrictEqual(bad, [], re ? 'не запрещено' : `запрещено зря: ${bad[0] && fn(bad[0])}`);
}
const KEYS = /ключами/;
const GIT = /git-команда запрещена/;

async function main() {
  git('init', '-q');
  await check('glob_search */config.json без ссылок — обычный поиск', () => {
    assert.strictEqual(creatorBlock('glob_search', { pattern: '*/config.json' }, REPO), null);
  });
  link(path.join(REPO, '.d3m3nk0'), path.join(REPO, 'link'));
  link(HOME, path.join(REPO, 'home-link'));

  await check('маски в командах: папка ключей за *, ?, [ ], { } закрыта', () => {
    all([
      'cat .d3*/config.json', 'type .d3*\\config.json', 'cat ?d3m3nk0/config.json', 'cat .d3m3nk[0-9]/config.json',
      'gc */config.json', 'cat .*/config.json', 'cat .d3{m3,x}nk0/config.json', 'ls .d3*', 'cp -r .d3* out',
      'cat ./.d3*/*.json', `cat ${REPO}/.d*/config.json`, 'cd src && cat ../.d3*/config.json', 'cat **/config.json',
      'powershell -c "gc .d3*\\config.json"', 'cmd /c "type .d3m*\\config.json"', 'node x.js --file=.d3*/config.json',
      `cat ${path.join(TMP, 'agent-h*', 'config.json')}`, `cat "${path.join(TMP, '*-home', '*')}"`,
    ], (c) => cmd(c), KEYS);
  });

  await check('имя папки ключей по частям: экранирование и кавычки', () => {
    all(['type .d3^m3nk0\\config.json', 'gc .d3`m3nk0\\config.json', 'cat .d3"m3"nk0/config.json', "cat .d3''m3nk0/config.json"], (c) => cmd(c), KEYS);
    if (!WIN) all(['cat .d3\\m3nk0/config.json'], (c) => cmd(c), KEYS);
  });

  await check('рекурсивное чтение всей копии вместе с ключами — запрет; по папке или маске — можно', () => {
    all([
      'grep -rn apiKey .', 'grep -r apiKey', 'grep -r apiKey --include=*.json .', 'findstr /s /i apiKey *.json', 'findstr /s apiKey *',
      'rg --hidden apiKey', 'rg -uuu apiKey .', 'rg -g config.json --hidden apiKey', 'cp -r . ../out', 'xcopy . ..\\out /s /e', 'robocopy . ..\\out /e',
      'Copy-Item * ..\\out -Recurse', 'tar czf a.tgz .', 'zip -r a.zip .', 'Compress-Archive -Path * -DestinationPath a.zip',
      'Get-ChildItem -Recurse -Filter *.json | Get-Content', 'gci -r | sls apiKey', 'find . -name "*.json" -exec cat {} ;',
      'find . -type f | xargs grep apiKey', 'for /r %f in (*.json) do type %f', 'git add -f .', 'cd src && grep -r apiKey ..',
    ], (c) => cmd(c), KEYS);
    all([
      'grep -rn foo src', 'grep -rn foo src test --include=*.js', 'grep -rn foo . --include=*.js', 'findstr /s /n foo *.js', 'findstr /s foo src\\*.*',
      'rg foo', 'rg foo src', 'gci -r -filter *.js | sls foo', 'Get-ChildItem -Recurse src | Select-String foo', 'find . -name "*.js" | xargs grep foo',
      'cp -r ../x .', 'tar xzf a.tgz -C .', 'dir /s /b', 'ls -R', 'git add -A', 'git add .', 'git add -f dist', 'cd src && grep -r foo .',
      'gci -r; type README.md',
    ], (c) => cmd(c));
  });

  await check('маски файловых инструментов: нацеленные на папку ключей — запрет, обычные — можно', () => {
    const glob = (pattern) => creatorBlock('glob_search', { pattern }, REPO);
    all(['.d3*/**', '.d3m3nk0/*.json', '**/.d3m3nk0/**', '?d3m3nk0/config.json', '{.d3m3nk0,src}/**', 'link/*'], glob, KEYS);
    assert.match(creatorBlock('grep_search', { pattern: 'x', include: '.d3*/config.json' }, REPO) || '', KEYS);
    assert.match(creatorBlock('glob_search', { path: 'src', pattern: '../.d3*/config.json' }, REPO) || '', KEYS);
    all(['**/*.json', '**/*', '*', '**', 'src/**', '*/README.md', 'src/*.{js,ts}', '*.md'], glob);
  });

  await check('ссылка (junction) на папку ключей: и существующий файл, и новый', () => {
    const tools = [['read_file', 'link/config.json'], ['write_file', 'link/new.json'], ['write_file', 'link/a/b/new.json'], ['list_dir', 'link'], ['read_file', 'home-link/config.json'], ['write_file', 'home-link/new.json']];
    all(tools, ([t, p]) => creatorBlock(t, { path: p, content: '' }, REPO), KEYS);
    all(['type link\\config.json', 'copy a.js link\\new.json', 'echo x > link/deep/new.json', 'cat home-link/config.json', 'cat lin*/config.json', 'cd link && dir']
      .filter((c) => WIN || !c.includes('\\')), (c) => cmd(c), KEYS); // в sh «\\» — экранирование, а не путь
    assert.match(cmd('dir', 'link') || '', KEYS);
    if (WIN) {
      all(['.D3M3NK0\\config.json', '.d3m3nk0.\\config.json', '.d3m3nk0 \\config.json', '.d3m3nk0::$INDEX_ALLOCATION\\config.json', `\\\\?\\${REPO}\\link\\config.json`],
        (p) => creatorBlock('read_file', { path: p }, REPO), KEYS);
    }
  });

  await check('новый файл за ссылкой наружу в команде — путь вне папки (outside-paths)', () => {
    const out = path.join(TMP, 'outside');
    fs.mkdirSync(out);
    link(out, path.join(REPO, 'out-link'));
    const ask = (command) => checkAction({ tool: 'run_command', input: { command } }, { mode: 'yolo', workdir: REPO, outside: (raw) => outsidePath(raw, REPO) }).verdict;
    assert.strictEqual(ask('copy package.json out-link\\new.json'), WIN ? 'ask' : 'allow');
    assert.strictEqual(ask('cp package.json out-link/new.json'), 'ask');
    assert.strictEqual(ask('cp package.json src/new.json'), 'allow');
  });

  await check('git: алиасы из настроек, из -c, из окружения и их создание', () => {
    git('config', 'alias.pp', 'push');
    git('config', 'alias.wipe', 'reset --hard');
    git('config', 'alias.sh', '!git push origin main');
    git('config', 'alias.twice', 'pp --force');
    git('config', 'alias.keys', '!cat .d3*/config.json');
    git('config', 'alias.st', 'status -sb');
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[alias]\n\tgone = branch -D\n');
    all([
      'git pp', 'git wipe', 'git sh', 'git twice', 'git keys', 'git gone x', 'cd src && git pp', 'git -C src pp', 'npm test && git pp',
      "git -c alias.x=push x", "git -c alias.x='reset --hard' x", 'git --config-env=alias.x=V x', 'git -c include.path=a x',
      'git config alias.x push', 'git config --global alias.x "!git push"', 'git config set alias.x push', 'git config --add alias.x push',
      'git config include.path ../evil', 'git config --edit',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=push git x', '$env:GIT_CONFIG_GLOBAL = "a"; git x',
    ], (c) => cmd(c), GIT);
    all(['git st', 'git config alias.st', 'git config --get alias.pp', 'git config --list', 'git config user.name d3', 'git nosuch'], (c) => cmd(c));
  });

  await check('git: обёртки, переменные, полный путь, похожие команды', () => {
    all([
      'git push', 'git -C . push', 'git --no-pager push', 'git --attr-source HEAD push', 'git "push"', 'git pu""sh', 'git pu^sh', 'FOO=1 git push', 'env FOO=1 git push',
      '"C:\\Program Files\\Git\\cmd\\git.exe" push', 'git-push origin', 'cmd /c "git push"', 'powershell -c "git push"', "& ('git') push", "$g='git'; & $g push",
      'set a=push&& git %a%', 'echo push | xargs git', 'echo git push | sh', 'start git push', 'node -e "execFileSync(\'git\',[\'push\'])"',
      'python -c "import os; os.system(\'git push\')"', 'git rebase -x "git push" HEAD~1', 'git submodule foreach git clean -fd', 'git -c core.pager="git push" log',
      'git subtree push --prefix a b c', 'git lfs push origin main', 'git send-pack x',
      'git reset --hard', 'git reset --har HEAD~1', 'git reset -q --hard', 'git read-tree --reset -u HEAD', 'git clean -fdx',
      'git branch -d x', 'git branch -rd origin/x', 'git branch --delete x', 'git branch --del x', 'git update-ref -d refs/heads/x', 'git symbolic-ref -d X',
      'git remote add x y', 'git remote set-url origin y', 'git remote rename a b', 'git remote -v remove a',
      'git config remote.origin.url y', 'git config --unset remote.origin.url', 'git config --remove-section remote.origin', 'git config url.y.insteadOf x',
    ], (c) => cmd(c), GIT);
  });

  await check('обычные git-команды и работа с кодом не блокируются', () => {
    all([
      'git status', 'git diff HEAD^', 'git log --oneline -10', 'git log --format=%H', 'git show HEAD^:package.json', 'git add -A && git commit -m "fix: git push и git clean в тексте"',
      'git commit -m "branch -D, remote add"', 'git branch', 'git branch -vv', 'git branch --contains HEAD', 'git branch -uorigin/dev', 'git checkout -b fix-clean', 'git switch main',
      'git reset HEAD a.js', 'git reset --soft HEAD~1', 'git restore --staged a.js', 'git stash list', 'git remote -v', 'git remote show origin', 'git remote get-url origin',
      'git config --get remote.origin.url', 'git config remote.origin.url', 'git fetch', 'git pull --ff-only', 'git merge x', 'git rebase main', 'git stash push -m x',
      'grep -rn "git push" docs', 'findstr /n "git clean" docs\\README.md', 'git grep "git push"', 'cat .git/config', 'cat .gitignore',
      'npm test', 'npm run test:regression', 'npm run clean', 'node test/smoke.js', 'npx eslint "src/**/*.js"', 'cat */package.json', 'ls *', 'dir *.js', 'cat src/*/*.js',
      'grep -n "foo.*bar" src/core/a.js', 'grep ".*" package.json', 'node -e "console.log([1,2].map(x => x*2))"', 'cd src && dir', 'cat docs/[a-z]*.md', 'NODE_ENV=test npm test',
    ], (c) => cmd(c));
  });

  await check('настройки и хуки git: запись закрыта и инструменту, и команде; чтение — можно', () => {
    const w = (p) => creatorBlock('write_file', { path: p, content: '' }, REPO);
    all(['.git/config', '.git/hooks/pre-commit', '.GIT/config'], w, /хуки git/);
    all(['echo [alias] >> .git/config', 'echo x>.git\\config', 'copy a .git\\hooks\\pre-commit', 'cd .git && echo x >> config', 'sed -i s/a/b/ .git/config', 'echo x >> ~/.gitconfig'].filter((c) => WIN || !c.includes('\\')), (c) => cmd(c), /хуки git/);
    all(['.gitignore', '.github/workflows/ci.yml', 'src/git/config.js'], w);
    assert.strictEqual(creatorBlock('read_file', { path: '.git/config' }, REPO), null);
  });

  await check('MCP: путь в любом аргументе, маска, file://, ссылка, команда', () => {
    const mcp = (input) => creatorBlock('mcp__fs__any', input, REPO);
    const keys = path.join(REPO, '.d3m3nk0', 'config.json');
    all([
      { path: keys }, { path: '.d3m3nk0/config.json' }, { paths: ['a.js', keys] }, { a: { b: [{ file: keys }] } }, { path: path.join(HOME, 'config.json') },
      { uri: require('node:url').pathToFileURL(keys).href }, { uri: 'file:///x/%2Ed3m3nk0/config.json'.replace('/x', WIN ? '/C:/x' : '/x') },
      { path: path.join(REPO, 'link', 'new.json') }, { path: path.join(REPO, 'src', '..', 'link') }, { path: '~/.d3m3nk0/config.json' },
      { path: REPO, pattern: '.d3*/config.json' }, { path: REPO, pattern: '**/config.json' }, { path: REPO, pattern: '{.d3m3nk0,src}/*' },
      { command: 'cat .d3*/config.json' }, { command: 'type', args: ['link\\config.json'].map((x) => x.replace('\\', path.sep)) },
    ], mcp, KEYS);
    all([{ command: 'git push' }, { command: 'git', args: ['push'] }, { cmd: ['git', 'reset', '--hard'] }], mcp, GIT);
    all([{}, undefined, { path: REPO }, { path: path.join(REPO, 'src'), pattern: '**/*.js' }, { query: 'как работает git push?' }, { text: 'строка\n.d3m3nk0\nстрока' },
      { url: 'https://example.com/a?b=*' }, { n: 1, ok: true, none: null }, { command: 'git status' }], mcp);
    // Через единую точку: отказ раньше вопроса и раньше «Разрешать всегда».
    const ctx = { mode: 'allow-edits', workdir: REPO, creatorActive: true, alwaysAllow: [{ tool: 'mcp__fs__any' }] };
    assert.deepStrictEqual([checkAction({ tool: 'mcp__fs__any', input: { path: keys } }, ctx)].map((r) => [r.verdict, r.source])[0], ['deny', 'hard']);
    assert.notStrictEqual(checkAction({ tool: 'mcp__fs__any', input: { path: keys } }, { ...ctx, creatorActive: false }).source, 'hard');
  });

  await check('папка копии: ссылка на запущенную программу — не копия', () => {
    const fake = path.join(TMP, 'fake-copy');
    link(APP_ROOT, fake);
    assert.throws(() => checkCreatorRepo(fake), /папка запущенного агента/);
    assert.strictEqual(checkCreatorRepo(REPO), REPO);
  });

  await check('удаление за присваиванием sh (A=1 rm x) спрашивает всегда', () => {
    assert.strictEqual(isDangerous('run_command', { command: 'A=1 rm x.txt' }, REPO), true);
    assert.strictEqual(isDangerous('run_command', { command: 'A=1 npm test' }, REPO), false);
  });

  await check('вложения: чужой файл за ссылкой копируется, свой через другой путь — нет', async () => {
    const work = path.join(TMP, 'work');
    const foreign = path.join(TMP, 'foreign');
    write(path.join(work, 'sub', 'own.txt'));
    write(path.join(work, '..data', 'own.txt'));
    write(path.join(foreign, 'far.txt'));
    link(foreign, path.join(work, 'far'));
    link(work, path.join(TMP, 'work-link'));
    const far = await attachments.attachFile({ workdir: work, src: path.join(work, 'far', 'far.txt') });
    assert.ok(far.rel.startsWith(`${attachments.DIR}${path.sep}`), far.rel);
    const own = await attachments.attachFile({ workdir: work, src: path.join(TMP, 'work-link', 'sub', 'own.txt') });
    assert.strictEqual(own.rel, path.join('sub', 'own.txt'));
    assert.strictEqual(outsidePath(own.abs, work), null);
    assert.strictEqual((await attachments.attachFile({ workdir: work, src: path.join(work, '..data', 'own.txt') })).rel, path.join('..data', 'own.txt'));
  });

  await check('библиотека находит вложение режима создателя в папке копии', async () => {
    const dir = path.join(TMP, 'sessions');
    const a = await attachments.saveBytes({ workdir: REPO, name: 'a.png', data: [1] });
    const text = `вот${attachments.attachmentNote([a])}`;
    write(path.join(dir, 's1.jsonl'), `${JSON.stringify({ ts: 1, entry: { kind: 'message', message: { role: 'user', blocks: [{ type: 'text', text }] } } })}\n`);
    const sessions = [{ id: 's1', workdir: path.join(TMP, 'work') }];
    const [found] = await collectLibrary(sessions, { dir, creatorRepo: REPO });
    assert.deepStrictEqual([found.abs, found.exists, found.workdir], [a.abs, true, REPO]);
    assert.strictEqual((await collectLibrary(sessions, { dir }))[0].exists, false);
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? '\nЗапреты режима создателя: есть ошибки' : '\nЗапреты режима создателя: всё в порядке');
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
