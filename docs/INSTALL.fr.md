# d3m3nk0 : installation et réglages

[English](INSTALL.md) · [Русский](INSTALL.ru.md) · **Français**

Une courte présentation est dans le [README](README.fr.md), avec des images dans la [vitrine](https://d3m3nk0.github.io/d3m3nk0/showcase.fr.html).
Une carte graphique n'est utile que pour les modèles locaux (Ollama ou un serveur à soi), pas pour ceux du cloud.

## Installer et lancer

Il faut **Node.js 22+** et **git**. La plateforme principale est Windows 10/11 (fenêtre Electron ; les
commandes ci-dessous sont pour PowerShell). Le noyau et la CLI fonctionnent aussi sous Linux et macOS, mais
la liste des commandes dangereuses est pensée surtout pour Windows.

```powershell
git clone https://github.com/d3m3nk0/d3m3nk0.git
cd d3m3nk0
npm install          # dépendances, dont Electron (~100 Mo)
npm start            # fenêtre
npm run cli          # la même chose dans un terminal (ou node cli.js)
```

`npm start` et `npm run cli` passent par `scripts/launch.js`, qui active `NODE_USE_SYSTEM_CA=1` pour que
Node fasse confiance aux certificats de Windows (nécessaire derrière un antivirus ou un proxy d'entreprise).
Pour la CLI sans fenêtre, Electron est inutile : `npm install --omit=dev`.

Il n'y a pas d'installateur : le programme se lance depuis le dossier du dépôt.

**Linux** (Ubuntu 24.04, Mint 22) : Node.js 22, anciens processeurs, modèle sur un autre ordinateur,
raccourci — [`LINUX.md`](LINUX.md) (en russe).

**Langue :** `RU / EN / FR` en haut à droite de la fenêtre ; l'agent répond dans la même langue.

## Réglages

Au premier lancement, ouvrez **Paramètres** dans le panneau de gauche et remplissez :

| Champ | Exemple |
|---|---|
| Fournisseur | Anthropic ou compatible OpenAI |
| Modèle | `claude-sonnet-4-5` ou `deepseek-chat` |
| Base URL | voir le tableau ci-dessous |
| Clé API | votre clé |
| Dossier de travail | le dossier du projet où travaille l'agent |

Base URL selon le fournisseur :

| Fournisseur | Base URL |
|---|---|
| Anthropic | `https://api.anthropic.com` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| DeepSeek | `https://api.deepseek.com` |
| LM Studio | `http://localhost:1234/v1` |
| Ollama | `http://localhost:11434/v1` |

Le chemin `/v1` est facultatif : s'il est déjà là, il n'est pas ajouté une seconde fois. Ainsi
`https://openrouter.ai/api/v1` (comme dans la documentation d'OpenRouter) et `https://openrouter.ai/api`
donnent la même adresse, `https://openrouter.ai/api/v1/chat/completions`.

Les réglages sont dans `~/.d3m3nk0/config.json` (sous Windows, `%USERPROFILE%\.d3m3nk0\config.json`), hors du
dépôt : la clé ne peut pas se retrouver dans git. La variable `D3M3NK0_HOME` permet de choisir un autre dossier.

Si le dossier des réglages se trouve dans le dossier du programme (une seconde copie, un « bac à sable »),
la fenêtre a une icône noire avec un chat blanc ; la copie habituelle, une icône blanche avec un chat noir.

## Serveurs MCP

Le champ « Serveurs MCP (JSON) » accepte un objet de ce type :

```json
{
  "rea": {
    "command": "C:\\Program Files\\nodejs\\node.exe",
    "args": ["%APPDATA%\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs", "mcp"],
    "env": { "GHIDRA_INSTALL_DIR": "%USERPROFILE%\\Ghidra\\ghidra_12.2_PUBLIC" }
  }
}
```

`%APPDATA%` et `%USERPROFILE%` ne sont ici que des repères : d3m3nk0 **ne remplace pas** les variables
d'environnement dans les réglages MCP, écrivez donc des chemins complets. Après l'enregistrement, l'agent se
connecte au serveur et ajoute ses outils (`mcp__rea__open_binary` et les autres) aux siens. L'exemple est
vérifié automatiquement : `test/mcp-smoke.js` prend le même JSON dans `INSTALL.md`, remplace `%NOM%` d'après
l'environnement et se connecte avec.

Pour analyser des programmes en mode Défenseur, on peut laisser le plugin désactivé (`"disabled": true`) :
l'agent le connecte lui-même, après avoir demandé, et pour une seule discussion.

Les commandes et les serveurs MCP ne reçoivent pas tout l'environnement, seulement une liste blanche —
[`SAFETY.md`](SAFETY.md) (en russe).

## Sécurité

L'agent lit et écrit des fichiers, lance des commandes et appelle MCP en votre nom. Une confirmation se
place entre « le modèle a demandé » et « c'est fait ».

| Mode | Sans demander | En demandant |
|---|---|---|
| `ask` (par défaut) | lecture | écriture, commandes, MCP |
| `allow-edits` | lecture, nouveaux fichiers, modifications ciblées | remplacement d'un fichier entier, commandes, mémoire et skills, MCP |
| `yolo` | tout, sauf les actions dangereuses et les chemins hors du dossier de travail | actions dangereuses, chemins hors du dossier de travail |

- Supprimer des fichiers par une commande, installer, envoyer des données et les autres actions dangereuses demandent toujours confirmation, même en `yolo`.
- Un modèle sans refus (Heretic, abliterated) travaille en « Mode prudent » : plus de questions, et `yolo` est bloqué.
- `agent.permissions.json` à la racine du projet précise ce qui est permis ou non.
- Il n'y a pas de bac à sable : un programme lancé peut tout ce que vous pouvez. Réservez `yolo` à des
  dossiers séparés où il n'y a rien à perdre.

En détail, avec les limites de la protection : [`SAFETY.md`](SAFETY.md) ; risques connus :
[`SECURITY_NOTES.md`](../SECURITY_NOTES.md) (les deux en russe).

## Limites

Pas de sous-agents, de hooks ni de commandes slash personnalisées ; une conversation par fenêtre ; pas
d'installateur. Les anciens résultats MCP sont coupés comme du texte, sans tenir compte de leur format.

## Documents

Ils sont tous en russe.

| Question | Où |
|---|---|
| Comment marche une fonction | [`FEATURES.md`](FEATURES.md) |
| Ce que l'agent peut faire | [`SAFETY.md`](SAFETY.md) |
| Comment le code est construit | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| Comment développer et tester | [`DEVELOPMENT.md`](DEVELOPMENT.md), [`AGENTS.md`](../AGENTS.md) |
| La suite | [`BACKLOG.md`](BACKLOG.md) |
| Ce qui a changé | [`CHANGELOG.md`](CHANGELOG.md) |

## Origine

L'idée et l'architecture sont communes aux agents dotés d'outils (Claude Code, OpenCode, Cursor). Le code
de Claude Code n'a été ni utilisé ni décompilé : l'implémentation suit des principes décrits publiquement.

Licence MIT.
