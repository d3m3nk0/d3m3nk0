# d3m3nk0: install and set up

**English** · [Русский](INSTALL.ru.md) · [Français](INSTALL.fr.md)

A short introduction is in the [README](../README.md), with pictures in the [showcase](https://d3m3nk0.github.io/d3m3nk0/showcase.en.html).
A graphics card is only needed for local models (Ollama or your own server), not for cloud ones.

## Install and run

You need **Node.js 22+** and **git**. The main platform is Windows 10/11 (the Electron window; the
commands below are for PowerShell). The core and the CLI also work on Linux and macOS, but the list of
dangerous commands is designed mainly for Windows.

```powershell
git clone https://github.com/d3m3nk0/d3m3nk0.git
cd d3m3nk0
npm install          # dependencies, including Electron (~100 MB)
npm start            # desktop window
npm run cli          # the same in a terminal (or node cli.js)
```

`npm start` and `npm run cli` go through `scripts/launch.js`, which sets `NODE_USE_SYSTEM_CA=1` so that
Node trusts the Windows certificates (needed behind an antivirus or a corporate proxy). For the CLI
without a window, Electron is not needed: `npm install --omit=dev`.

There is no installer: the program runs from the repository folder.

**Linux** (Ubuntu 24.04, Mint 22): Node.js 22, old processors, a model on another computer, a
shortcut — [`LINUX.md`](LINUX.md) (in Russian).

**Language:** `RU / EN / FR` in the top-right corner of the window. The agent then replies in the same language.

## Set up

On first start, open **Settings** in the left panel and fill in:

| Field | Example |
|---|---|
| Provider | Anthropic or OpenAI-compatible |
| Model | `claude-sonnet-4-5` or `deepseek-chat` |
| Base URL | see the table below |
| API key | your key |
| Working folder | the project folder the agent works in |

Base URL by provider:

| Provider | Base URL |
|---|---|
| Anthropic | `https://api.anthropic.com` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| DeepSeek | `https://api.deepseek.com` |
| LM Studio | `http://localhost:1234/v1` |
| Ollama | `http://localhost:11434/v1` |

The `/v1` path is optional: if it is already there, it is not added again. So
`https://openrouter.ai/api/v1` (as in the OpenRouter docs) and `https://openrouter.ai/api` give the same
endpoint, `https://openrouter.ai/api/v1/chat/completions`.

Settings live in `~/.d3m3nk0/config.json` (on Windows, `%USERPROFILE%\.d3m3nk0\config.json`), outside the
repository, so the key cannot end up in git. The `D3M3NK0_HOME` variable sets another folder.

If the settings folder is inside the program folder (a second copy, a “sandbox”), the window has a black
icon with a white cat; the usual copy has a white icon with a black one.

## MCP servers

The “MCP servers (JSON)” field takes an object like this:

```json
{
  "rea": {
    "command": "C:\\Program Files\\nodejs\\node.exe",
    "args": ["%APPDATA%\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs", "mcp"],
    "env": { "GHIDRA_INSTALL_DIR": "%USERPROFILE%\\Ghidra\\ghidra_12.2_PUBLIC" }
  }
}
```

`%APPDATA%` and `%USERPROFILE%` are only placeholders here: d3m3nk0 **does not expand** environment
variables in MCP settings, so write full paths in your own config. After you save, the agent connects to
the server and adds its tools (`mcp__rea__open_binary` and the rest) to its own. This example is checked
automatically: `test/mcp-smoke.js` takes the JSON straight from this file, fills in `%NAME%` from the
environment and connects with it.

To analyse programs in Defender mode you can leave the plugin switched off (`"disabled": true`): the
agent connects it itself, after asking, and only for one chat.

Commands and MCP servers do not get the whole environment, only an allowlist —
[`SAFETY.md`](SAFETY.md) (in Russian).

## Safety

The agent reads and writes files, runs commands and calls MCP on your behalf. A confirmation stands
between “the model asked” and “it was done”.

| Mode | Without asking | Asks first |
|---|---|---|
| `ask` (default) | reading | writing, commands, MCP |
| `allow-edits` | reading, new files, targeted edits | replacing a whole file, commands, memory and skills, MCP |
| `yolo` | everything except dangerous actions and paths outside the working folder | dangerous actions, paths outside the working folder |

- Deleting files with a command, installing, sending data out and other dangerous actions always ask, even in `yolo`.
- A model without refusals (Heretic, abliterated) works in “Careful mode”: more questions, and `yolo` is locked.
- `agent.permissions.json` in the project root sets what is allowed and what is not.
- There is no sandbox: a program that was started can do everything you can. Use `yolo` only in separate
  folders where there is nothing to lose.

In full, including the limits of the protection: [`SAFETY.md`](SAFETY.md); known risks:
[`SECURITY_NOTES.md`](../SECURITY_NOTES.md) (both in Russian).

## Limitations

No subagents, hooks or custom slash commands; one conversation per window; no installer.
Old MCP results are cut as plain text, whatever their format.

## Documents

All of them are in Russian.

| Question | Where |
|---|---|
| How a feature works | [`FEATURES.md`](FEATURES.md) |
| What the agent may do | [`SAFETY.md`](SAFETY.md) |
| How the code is built | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| How to develop and test | [`DEVELOPMENT.md`](DEVELOPMENT.md), [`AGENTS.md`](../AGENTS.md) |
| What comes next | [`BACKLOG.md`](BACKLOG.md) |
| What changed | [`CHANGELOG.md`](CHANGELOG.md) |

## Origins

The idea and the architecture are common to agents with tools (Claude Code, OpenCode, Cursor). Claude
Code's code was neither used nor decompiled: the implementation follows publicly described principles.

MIT license.
