# Security policy

## Reporting a vulnerability

Please report privately, not in a public issue:
[open a security advisory](https://github.com/olafkfreund/nixi-nixarchy/security/advisories/new).

Include what an attacker gains and how to reproduce it. I will confirm receipt
and give you an assessment; if the flaw is inherited from upstream
[omarchy-ask](https://github.com/clickety-clacks/omarchy-ask) or from
[nixarchy](https://github.com/olafkfreund/nixarchy), I will say so and help
route it.

## What Nixi is exposed to

Nixi has no server and opens no port. The card runs inside the Omarchy shell
and starts one bridge process per conversation, talking to it over a pipe; the
bridge starts the chosen agent's ACP adapter the same way. The defences that
matter, and which are therefore in scope:

| surface | defence |
|---|---|
| Acting on your machine at Guide (the default) | the bridge cancels every ACP permission request before it reaches the card, and sets the agent's most restrictive mode as a second layer |
| What the card shows | replies are drawn by Nixi's own renderer, which escapes everything the agent wrote; all other text from outside is plain text. Nothing is loaded from the network. Pictures in a reply come only from files Nixi saved itself; the file search also shows your own local pictures and application icons. A link opens only on a click, and only http and https; its label is the agent's text and need not say where it goes |
| The agent changing its own mode | a mode the level does not allow stops the turn, is put back and is explained; if it cannot be put back, the conversation ends. A card that changes the mode offers no standing approval, and Claude's bypass mode is off. Limits: Nixi judges only what the agent reports, tolerates a mode it asked for itself for up to 5 seconds after the change, and does not see a change of permissions without a change of mode |
| A damaged or deleted `nixi.json` | a new conversation with a file that cannot be used starts at Guide and says why. A running conversation is never loosened because the file, or its trust setting, is gone. A switch to Guide, or YOLO off, that cannot be saved still holds for the conversation. Exception: a running Codex conversation cannot go to Guide; it stays at Mechanic and says so |
| Commands that always need a click | herdr and WhatsApp commands, `gog` and flux sends, phone actions, Omarchy agent commands, and commands that name Nixi's own settings files are found by name. A shell command is also read as Bash reads it (#283): when Nixi cannot read which programs it runs, for example because a name comes from a variable of the environment, from command output or from `eval`, it needs a click too, also in YOLO. Four things are still missed: what a script, or a command or code handed to another program, does, and text that only arrives while the command runs; names that mean something else on your machine (an alias, a function, your `PATH`); file names put together while the command runs, for the WhatsApp and settings rules; and commands the agent's own rules let through without asking Nixi. A missed command gets the ordinary card, and in YOLO none. [docs/architecture.md](docs/architecture.md) has the details |
| An agent whose own defaults skip permission requests | OpenCode is always started with Nixi's rules (`*` asks, read-only tools allowed, `plan_exit` denied), replacing any `OPENCODE_CONFIG_CONTENT` from the environment |
| Secret reads through symlinks | Claude matches the resolved path itself; OpenCode `read` asks the bridge, which resolves the path and refuses secret targets without a card. OpenCode's literal secret-path denies remain. A file can change between the path check and the read (TOCTOU). |
| Reaching auto-approve | YOLO is honoured only at Mechanic; secret paths and herdr writes still need a card, including cards already waiting when YOLO is switched on. Leaving Mechanic cancels anything still waiting. Shell secret detection matches known path substrings, so commands that construct a secret path indirectly may escape it. |
| Remembered approvals | for shell commands, reads and searches, "always" is offered only where Nixi keeps it (fetch and MCP tools keep their agent's own); an "always" on a shell command is kept by the bridge, not the adapter: one exact command per agent and folder in `~/.local/state/nixi/always.json` (`0600`, atomic, an unreadable store is never overwritten), answered `allow_once`; never edits, chained commands, herdr writes or secret paths (re-checked on every match); not at Guide, not in YOLO; agent writes to the store are denied for Claude and OpenCode. Residuals: an exact command can run a script whose contents change later; a one-off approved shell command could write the store; Codex can't be fenced from it (#97) |
| Unattended execution through agent writes | paths that run later without a person present, including agent permission settings, hooks, user services and Nixi launchers, are denied to Claude's and OpenCode's edit tools. Residuals: a shell command that writes them still asks at Mechanic and is auto-approved in YOLO; a non-default `$XDG_CONFIG_HOME` or `OPENCODE_CONFIG_DIR` is not covered; Codex cannot be fenced from these paths (#97) |
| Learned facts | written by the bridge, not the agent: `0600`, atomic, bounded, a symlinked `LEARNED.md` refused |
| The manual fetch (`nixi-update-manual`) | two pinned repos, pinned commits, every page verified against its git blob hash before use |
| Bundled code | no agent adapter or SDK in `bridge/node_modules`; adapters come from your system |
| Omarchy's agent tools (#249) | off by default, attached only at Mechanic, for Claude, when the Settings switch is on. The browser and `ask` need no grant. Every other desktop tool needs a grant that only a click on Nixi's card gives: `agent-desktop` for the conversation, `foreground` (`--foreground`, click, move, scroll, drag, borrow, show, hide) for one turn, both ending after 10 minutes unused, on Stop, on switch-off and at Guide. Until the companion supports the card, nothing is granted. Nixi itself runs and stops the Omarchy launchers, so a call ends when its grant does, and Stop ends every call. On a machine without a GPU the agent browser is expected to run on a hidden workspace of your own session: tests prove what Nixi passes, and a manual desk check on such a host, not yet done, will prove where the browser opens. A page can request a host file chooser, which the agent cannot operate. Browser and `ask` failures pass upstream's error text through, which can include fragments of the compositor's monitor or dispatch output, never window contents |
| Switching Omarchy off | the bridge refuses at once, in the running conversation, including cards already waiting; the server refuses once the setting is written (normally milliseconds). After a failed switch-off, the bridge that sent it keeps Omarchy off: only the Settings switch or a Nixi restart turns it back on there, not a hand edit of `nixi.json`. The server, and other conversations, still read the file, which says on until a later save succeeds |
| Nixi's own settings | `~/.config/omarchy/nixi.json` and `nixi-shared.json` are denied to Claude's and OpenCode's write tools, and a shell command naming them always needs a click. Codex cannot be fenced from them (#97). This also closes an older gap: an agent could change its own trust level or YOLO through either file |
| The shell side door | at Mechanic a shell can still act as you; Stop is guaranteed only for brokered tools. Claude's ask rule decides before the bridge sees a command, so a shell spelling no rule catches never reaches Nixi's checks. Omarchy agent commands that do reach it always need a click, and every computer verb but `ask` is refused from the shell, grant or not. A launcher name the check cannot read as a browser call or `ask` (a variable, a glob, a brace list, a line break) is refused too. A name assembled from pieces that can be read (`o=omarchy; $o agent computer`) is refused like the plain one; one that cannot be read is not recognised and gets a click card |
| Upstream's `--foreground` | has no consent of its own, so Nixi's grant is the only one. Stop is guaranteed only for brokered tools: Nixi's own Omarchy tools, not a shell or another agent's route to the desktop |
| Showing the desktop and signing in (#195) | the owner's own show and hide need no grant and give the agent nothing; the agent's own show and hide still need `foreground`. The sign-in tool is offered only with the companion's sign-in card (`NIXI_SIGNIN_CARD=1`) and the grant socket. The agent names only a window and a reason; Nixi reads app and title itself, and the site (host) only from the agent browser's own current tab, when the named window is that browser; the host is never logged. While a sign-in card is open the pause refuses brokered tools only, like Stop: a shell at Mechanic, or another agent's route to the desktop, is not paused. After "Done" Nixi reads that one window once, at most 2000 characters; upstream skips password fields and everything inside them, but other visible text, including what was typed into ordinary fields, can be in that read. The text only picks the outcome word, is not kept, logged or passed on, and anything the rules cannot decide is "could not tell". Nixi cannot see when you put the desktop away with the keyboard, so the card stays open until Done, Not now, 5 minutes, Stop, or the call or its grant ending (switch-off, Guide, the turn ending) |

### In scope

Anything that bypasses a row above: an agent change at Guide, an OpenCode tool
that runs without a request, reaching YOLO from Guide, writing outside
`~/.local/share/nixi` through the learned-fact path, or escaping the manual
fetch's hash verification.

### Not in scope

- What your agent does at **Mechanic** after you approve it, or in YOLO except
  secret paths and herdr writes. That is your own agent with its normal powers,
  by your choice.
- An attacker who already has your uid. They can read your state and run your
  agent directly.
- Prompt injection changing what the model *says*. Grounding reduces it; it is
  not a security boundary. It becomes in scope if it causes an **action** at
  Guide.
- The agent provider's own handling of your conversation.
