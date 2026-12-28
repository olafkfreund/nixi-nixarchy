<h1 align="center">✨ Nixi</h1>
<p align="center"><em>Your nixarchy guide — a guided tour, a learning path, and an AI tutor that actually knows your machine.</em></p>
<p align="center"><a href="https://olafkfreund.github.io/nixi-nixarchy/"><img src="docs/media/nixi-demo.gif" alt="Nixi answering a question, then making and undoing a change in Mechanic" width="640"></a></p>

Nixi is an Omarchy overlay card: press a key, ask "how do I…" about
[nixarchy](https://github.com/olafkfreund/nixarchy), and it answers — the keys,
the menu, workspaces, themes, and the part that trips up every newcomer:
**packages are declarative here**.

The card is [omarchy-ask](https://github.com/clickety-clacks/omarchy-ask)'s
interface, rebranded, with Nixi's features inside it: answers grounded in the
local nixarchy manual, a hands-on tour, a learning path, and two trust levels.
The tour, the learning path and the FAQ need **no AI and no network**; connect
an agent and the same card becomes a tutor.

> Nixi began as a fork of [Archy](https://github.com/respira-crece-lidera) by
> Luke Warren Wills, retargeted from Omarchy/Arch to nixarchy/NixOS. The
> history is in [docs/FORK.md](docs/FORK.md).

---

## A first session

Sam has just installed nixarchy, and knows Arch but not NixOS. This is one real
session (Nixi 0.10.0, Claude Code, NixOS 26.11), captured as it happened. The
[site](https://olafkfreund.github.io/nixi-nixarchy/) has the full recording.

| | |
|---|---|
| <img src="docs/media/01-search.png" alt="Typing install shows menu entries, files and repositories" width="420"> | **1. Open it.** Sam clicks the ✨ in the bar and types `install`. Before any AI is involved, the card matches Omarchy menu entries, apps, files and repositories. Enter sends the text as a question. |
| <img src="docs/media/02-answer.png" alt="Nixi's answer to how do I install an app, leading with Install ▸ Packages" width="420"> | **2. Ask.** "How do I install an app?" The answer is nixarchy's, not `pacman -S`: the **Packages** panel (Install ▸ Packages), where picking an app only queues it until you apply, then the same in a terminal (`nixarchy pkg add`, `nixarchy apply`). Nixi checked the panel is on, and says its key isn't bound on this machine rather than naming one. |
| <img src="docs/media/03-your-machine.png" alt="Nixi reporting the NixOS generation and disk use" width="420"> | **3. Ask about the machine.** "What generation am I on, how full is my disk?" Nixi runs read-only checks and answers with this laptop's numbers, which matched `readlink /nix/var/nix/profiles/system` and `df`. |
| <img src="docs/media/04-guide-changes-nothing.png" alt="In Guide, Nixi explains instead of changing anything" width="420"> | **4. Guide changes nothing.** Asked to add btop, Nixi explains instead: btop is already installed. In Guide the bridge cancels every permission request it receives, so nothing changes; reading your config needs no prompt. |
| <img src="docs/media/05-mechanic-asks.png" alt="Mechanic asking permission before a change" width="420"> | **5. Mechanic asks first.** After `/mechanic`, "put btop on SUPER+ALT+T" is done step by step, and each step needs your yes: **Y** or **Allow**. The prompt shows the whole command or change being approved. Most lookups no longer ask: reading files doesn't, except for secrets such as `~/.ssh`. |
| <img src="docs/media/06-mechanic-done.png" alt="Nixi reporting the change and how it verified it" width="420"> | **6. Checked.** One line is added to `~/.config/hypr/bindings.lua`. Nixi reloads Hyprland and confirms the live binding. Nixi itself kept a backup of the file before the change was written, and checks Hyprland for errors at the end of the turn. |
| <img src="docs/media/07-undo.png" alt="Nixi restoring the file from its backup" width="420"> | **7. Undo.** "Now undo it." `/undo` restores the backup Nixi kept, and the binding is gone. `/guide` makes it read-only again. |

With no agent at all: `/tour` ([step 2](docs/media/08-tour.png)), `/learn`
([a lesson](docs/media/09-learn.png)), the [calculator](docs/media/10-calculator.png),
and [written FAQ answers](docs/media/11-faq.png): they show up in search as you
type, and choosing one puts its answer in the card, with no network.

---

## Install

To let an agent do it, tell it:

> Install and configure https://github.com/olafkfreund/nixi-nixarchy on this system. Follow its AGENTS.md.

### nixarchy

Nothing to do: nixarchy ships Nixi on (`services.nixi.enable = true`), and the
first switch turns the card and its bar button on for you. That happens once:
if you turn Nixi off in **Setup > Plugins**, it stays off, and SUPER+H tells
you where to turn it back on.

### Any NixOS / Home Manager setup — the flake

```nix
{
  inputs.nixi.url = "github:olafkfreund/nixi-nixarchy";
  inputs.nixi.inputs.nixpkgs.follows = "nixpkgs";
}
```

```nix
{
  imports = [ inputs.nixi.homeModules.default ];
  services.nixi.enable = true;
}
```

Rebuild. The card and the bar button are turned on for you on the first switch
(`services.nixi.autoEnable`).

| option | default | what it does |
|---|---|---|
| `services.nixi.enable` | `false` | The card, the grounding knowledge, the state directory |
| `services.nixi.agents` | `[ "claude" "codex" ]` | Agents whose ACP adapter is pinned from your `pkgs`: `claude`, `codex`, `opencode`. One that cannot be built here is skipped with a warning |
| `services.nixi.autoEnable` | `true` | Turn the card and button on in the Omarchy shell on the first switch (once) |
| `services.nixi.barWidget.enable` | `true` | The sparkles button (a second plugin) |
| `services.nixi.skill.enable` | `true` | Tutor skill into `~/.claude/skills/nixi` |
| `services.nixi.manual.autoUpdate` | `true` | Weekly refresh of the local manuals |
| `services.nixi.manual.onCalendar` | `"weekly"` | When that refresh runs |
| `services.nixi.watcher.enable` | `false` | Notices features you don't use, ≤1 tip/day |
| `services.nixi.omarchyHooks.enable` | `false` | First-boot welcome + refresh after `omarchy update` |
| `services.nixi.menuEntry.enable` | `false` | Adds "Help" to the Omarchy menu (SUPER+SPACE) |
| `services.nixi.menuEntry.extraEntries` | `{}` | Your own menu entries, merged alongside Nixi's |
| `services.nixi.companion.enable` | `false` | The snowflake desktop companion (below) |
| `services.nixi.companion.package` | `null` | Its package, from the `nixoarchy-snowflake` flake |

#### The snowflake companion (optional)

![The snowflake companion answering a question: Nixi pops up, hears "How do I install Firefox?" and answers](docs/media/companion.gif)

A small snowflake that lives on your desktop, listens ("hey Nixi") and talks back.
It asks the agent only through Nixi's bridge, so it follows the card's trust level.

```nix
{
  inputs.nixoarchy-snowflake.url = "github:olafkfreund/nixoarchy-snowflake";
}
```

```nix
{
  services.nixi.enable = true;           # both this and services.nixi.companion.enable must be on
  services.nixi.companion = {
    enable = true;
    package = inputs.nixoarchy-snowflake.packages.${pkgs.system}.default;
  };
}
```

**Autostart and keys.** The module also writes `~/.config/hypr/nixi-companion-binds.lua`: it starts the companion
when Hyprland starts and binds its keys. It never writes your own `bindings.lua` or `hyprland.lua`.

| Option | Default | What it does |
|---|---|---|
| `autostart` | `true` | Runs `nixi-companion show` at login |
| `integration` | `"auto"` | `"nixarchy"` (Omarchy's `o.bind`) or `"hyprland"` (`hl.bind`); `auto` picks nixarchy when its module is present |
| `keys.toggle` | `SUPER + ALT + H` | Show or hide |
| `keys.listen` | `SUPER + ALT + SHIFT + S` | Start listening |
| `keys.pushToTalk` | `CTRL + ALT + SPACE` | Talk while held, send on release |
| `keys.cancel` | ai-mirror's `killSwitch` when ai-mirror is on, else `SUPER + SHIFT + ESCAPE` | Stop (never the server). Once the companion supports it, the key runs Nixi's Stop: it turns ai-mirror off, ends Omarchy calls and grants, closes the agent browser and cancels the turn. Until then it stops the turn only. |
| `keys.sizeUp` / `keys.sizeDown` / `keys.sizeReset` | `SUPER + CTRL + ALT + code:21` / `:20` / `:19` | Companion size |
| `keys.textUp` / `keys.textDown` / `keys.textReset` | `SUPER + CTRL + ALT + SHIFT + code:21` / `:20` / `:19` | Text size |

All of them sit under `services.nixi.companion`. Move a key by giving it a new chord, or set it to `null` to turn it
off:

```nix
{
  services.nixi.companion.keys = {
    toggle = "SUPER + N";
    listen = null;
  };
}
```

**Loading the file.**
- nixarchy loads it on its own once your nixarchy includes the loader (an optional require in its `hyprland.lua`).
  Until then, keep this line in `~/.config/hypr/bindings.lua`:

  ```lua
  pcall(require, "hypr.nixi-companion-binds")
  ```

- Plain Hyprland: add this line to your own `~/.config/hypr/hyprland.lua`. It does nothing when every key and
  autostart are off and the file isn't written:

  ```lua
  if package.searchpath("nixi-companion-binds", package.path) then require("nixi-companion-binds") end
  ```

**Moving from a hand-written binds file.** If your configuration writes this file itself, for example with
`home.file.".config/hypr/nixi-companion-binds.lua"` or `xdg.configFile."hypr/nixi-companion-binds.lua"`, remove
it. A `home.file` entry fails the rebuild with a conflict. An `xdg.configFile` entry gives no error: its text is
joined onto the generated file, so every key is bound twice, or a `source` silently replaces it. Keep your `pcall(require, "hypr.nixi-companion-binds")` line
until your nixarchy has the loader; after that it is harmless. Put any key you changed under
`services.nixi.companion.keys`.

Set-up, settings and troubleshooting: [the companion's README](https://github.com/olafkfreund/nixoarchy-snowflake#readme).

Claude Code is Nixi's default agent: it is used whenever Omarchy has no default
agent and you have not picked one with SUPER+,. Its adapter, `claude-agent-acp`,
is Apache-2.0 but depends on the unfree `claude-code`, so pinning it needs
unfree allowed. Nixi decides that by trying to build the adapter rather than by
reading your config, and an agent it cannot build is skipped with a warning at
rebuild time — naming the agent and what to do — instead of failing the build.
A skipped agent still works if its adapter is on `PATH`, as does any agent left
out of the list.

`menuEntry.enable` makes Nix the owner of
`~/.config/omarchy/extensions/omarchy-menu.jsonc`; move any entries you wrote
by hand into `menuEntry.extraEntries` first.

Upgrading from 0.9.x: `services.nixi.port` and `services.nixi.voice` are gone,
and evaluation says so if you still set them.

### The Omarchy plugin manager

```
omarchy plugin add https://github.com/olafkfreund/nixi-nixarchy.git --enable
~/.config/omarchy/plugins/io.github.olafkfreund.nixi/install.sh
```

The plugin manager puts the card in place; `install.sh` fetches the bridge's npm
dependencies, installs the bar button, and places `nixi` in `~/.local/bin`. It
also removes a 0.9.x install (the old server, its unit, the browser page and
the voice models). It then tells you which agent adapters it found on `PATH` —
on NixOS add `pkgs.claude-agent-acp`, `pkgs.codex-acp` or `pkgs.opencode` to
your configuration, plus `pkgs.nodejs` and `pkgs.fd`.

`--all` adds every optional integration; `--with-watcher`, `--with-skill` and
`--with-hooks` enable them one at a time. Every placement is atomic and
journalled, so a failure restores exactly what was there before.

---

## Using it

| | |
|---|---|
| **Open it** | The ✨ in the bar, `nixi`, or SUPER+SPACE → Help. Bind a key if you like: `o.bind("SUPER + H", "Nixi", "nixi")` in `~/.config/hypr/bindings.lua` |
| **Ask** | Type and press Enter. The card opens empty — nothing appears until you ask |
| **Search first** | While you type, FAQ answers, the Tour, the Learning path, Omarchy menu entries and apps appear as rows. `@` searches files, `^` repositories, `%` windows |
| **Tour** | `/tour`, or `nixi --tour`. Eleven steps that watch Hyprland events, so a step completes when you actually did it. Close the card mid-tour; `/tour` resumes where you were |
| **Learning path** | `/learn` teaches the next of 16 topics you have not covered |
| **Agent** | Claude Code by default. SUPER+, picks Claude, Codex or OpenCode (and Claude's or Codex's model) |
| **Trust** | `/guide` and `/mechanic`. The corner shows which; see below |
| **Pin** | Ctrl+P turns the card into a normal window that stays open |
| **Dictation** | Use Omarchy's built-in dictation; Nixi has no voice input of its own |
| **Terminal instead** | `nixi --tui` |

### What it knows about NixOS

Before every question the bridge runs `nixi-context`, which searches a locally
fetched, hash-verified copy of **both** manuals and appends the best excerpt.
The nixarchy manual wins every collision and Omarchy's backfills the rest, the
way nixarchy's own manual describes it. So the answer is `nixarchy apply`, not
`pacman -S`.

When you correct it, the agent ends its answer with `LEARNED: <fact>`. The card
never shows that line; the bridge appends the fact to
`~/.local/share/nixi/LEARNED.md`, which the next search includes.

---

## Trust: what Nixi may change

Two levels, so that neither claims a boundary it cannot enforce.
([Guide refusing a secret file](docs/media/guide-secret-refused.png).)

- **Guide** *(default)* — explains and instructs. The bridge **cancels every
  permission request it receives**, and puts the agent in its most restrictive
  mode as a second layer. Nothing on your machine changes. Reading and
  searching are the exception, and deliberately so: Nixi may look at your
  configuration without asking, because a guide that cannot read your machine
  cannot explain it. Sensitive paths — keys, credentials, `.env` files — still
  ask with Claude and are refused with OpenCode, in both levels. With Claude,
  switching to Guide inside a conversation cancels every request at once, but
  commands Claude runs without asking (its read-only commands, and anything your
  own Claude settings allow) can still run until you start a new chat, because
  its rules are fixed when a conversation starts.
- **Mechanic** — every change the agent wants is shown in the card and needs
  your yes. Click **MECHANIC** in the corner to switch to **YOLO**
  (auto-approve). YOLO still shows a card for secret paths and herdr writes;
  it cannot be reached from Guide.

A stricter switch applies at once. If `/guide`, or switching YOLO off, cannot be
saved, it still holds for the conversation and Nixi says so. (Codex cannot run at
Guide, so a running Codex conversation stays at Mechanic and says that instead.)

**If `nixi.json` is damaged**, a new conversation starts at Guide and one line
says what is wrong with the file. Fix or delete it and start a new conversation.
Deleting the file, or its trust setting, never loosens a conversation that is
already running.

**The agent cannot leave the level by itself.** When it reports a mode that the
level does not allow, Nixi stops the turn, puts the mode back and tells you. If that fails,
the conversation ends. Nixi sees only what the agent reports.

| agent | Guide | Mechanic |
|---|---|---|
| Claude | `plan` mode, requests cancelled (reads excepted) | `default` mode, asks |
| Codex | not available: Guide can't keep secrets from it, see below | `read-only`, asks before each edit |
| OpenCode | `plan`, requests cancelled (`read` excepted, minus secrets, which are denied) | `build`, asks |

**Codex and secrets.** Codex's sandbox reads every file, including `~/.ssh` and
`.env`, and nixi can't fence it yet (measured, #97). So nixi refuses Codex at
Guide: use Claude for Guide. At Mechanic Codex works, but it can read secrets
**without asking**; don't use it where that matters.

In **both** trust levels, reading and searching files does not ask, so the
prompts you see in Mechanic are for something that changes. With Claude that
means its Read, Grep and Glob tools. This is why Guide can answer questions
about your own configuration: it reads, it just never writes. Secrets still
ask, in both levels and for all three tools: `~/.ssh`, `~/.gnupg`, cloud and
GitHub credentials, `/run/agenix` (and its `/run/agenix.d` target), `.env` and `*.age` files. Claude matches the resolved path itself. OpenCode's `read` tool is stricter: the bridge resolves the path, including symlinks, and refuses secrets without a card; its `grep`, `glob` and `list` tools ask. A file could be swapped between that check and the read. Shell commands, even `grep` and `ls`,
still ask. In a conversation that starts at Guide, Claude has no shell at all, so
it answers from the manual and its file tools. In one that starts at Mechanic, every
shell command asks, and one naming a secret path asks even after an "always allow"
(best effort, not every spelling). Nixi tells the agent to use its file tools for lookups, and it
mostly does, but an occasional `grep` still arrives as a shell command. Adding
one key binding typically takes two or three prompts: the live key list,
perhaps one search, and the edit. To be asked before every read, set
`"askBeforeReading": true` in `~/.config/omarchy/nixi.json`. It applies from
the next session; at Mechanic, OpenCode also shows a card for ordinary reads.

**"Always" is narrow, and Nixi keeps it.** Choosing *allow always* on a shell
command remembers that one exact command, for this agent, in this folder, until
you take it back; the next identical request is answered without a card and the
status line says `Remembered`. A different agent, a different folder or a
one-character change asks again. It never covers edits, deletes or moves,
chained commands (`;`, `&&`, `|`, redirects, `$(`), herdr sends, commands that
name a secret path or a card that changes the agent's mode, and it does nothing at Guide or by voice (click only). For
those, and for reads, searches and commands run in another folder, the card
doesn't offer it at all. Fetch and MCP tools keep their agent's own "always". The list is
`~/.local/state/nixi/always.json` (mode `0600`; Nixi's agents may not write it).
Type `/always` to list it, `/always forget <n>` or `/always clear` to remove
entries, or use the Remembered list in the agent panel (`SUPER+,`). Older
"always" answers left in `~/.config/nixi/.claude/settings.local.json` are no
longer used and can be deleted.

OpenCode's own defaults let tools run without asking, so Nixi always starts it
with its own rules — reads ask the bridge for a resolved-path check, and it may
not leave plan mode — replacing any `OPENCODE_CONFIG_CONTENT` in the
environment. The bridge silently allows ordinary `read` requests and refuses
secret paths; OpenCode's own rules also deny literal secret paths. Its `grep`,
`glob` and `list` tools ask. OpenCode ends a
turn when anything is refused, so at Guide Nixi says what it tried and suggests
Mechanic. For every agent, a turn that goes silent for 5 minutes (15 with a tool
running) ends the session with an error, so the card offers a restart rather than
staying stuck.

---

**Desktop agent.** The `desktopAgents` key in `~/.config/omarchy/nixi.json` is a list of enabled desktop agent names (`"ai-mirror"`, `"omarchy"`). A missing key means `ai-mirror` stays on when installed, and a malformed value means off. Only the bridge writes it, and changes apply from the next conversation. If a turn finishes after an action on the desktop with nothing checked afterwards, Nixi adds a line to the answer saying it could not confirm that it worked; this covers Claude only, and only that the agent looked, not what it saw.

`"omarchy"` is off by default. It is offered only on an Omarchy that ships the agent tools (nixarchy edge today; on main it is inert). It gives the agent its own browser and `ask`, which need no grant. Reading or acting on your windows needs one of two grants, and only your click on Nixi's card grants one: `agent-desktop` (the agent's own desktop tools) lasts the conversation, and `foreground` (acting on your windows: `--foreground`, the pointer, borrow, show, hide) lasts one turn. Both end after 10 minutes unused, on Stop, on switch-off and at Guide. Until the companion supports the card, nothing is granted, so only the browser and `ask` work. While no grant is held, no agent is controlling your screen through Nixi's tools. Switching it off stops it at once, in the running conversation too. If that switch-off could not be saved, the conversation it came from keeps Omarchy off: only the Settings switch or a Nixi restart turns it back on there, not a hand edit of `nixi.json`. The file still says on, though, so other conversations, and a call Claude Code allows without asking, are not stopped until a later save succeeds.

At Mechanic a shell can still act as you; Stop is guaranteed only for brokered tools. The rules that make some commands always ask, such as a herdr send, read the command as text. They know common ways to write a name differently, but not every one, and in YOLO a command they do not recognise runs without a card. [docs/architecture.md](docs/architecture.md) lists the limits.

**Showing the agent desktop and signing in (#195).** Your own "show the agent desktop" and "put it away" in the companion need no grant, open no card and give the agent nothing: its next call still needs its own card. The agent's own show and hide still need the `foreground` grant. When a page needs you to sign in, the agent can ask with `agent_desktop_signin`, naming only a window and a reason. Nixi reads the window's app and title itself. It shows a site only when the window is the agent's own browser, taken from that browser's current tab, and never logs it. The tool is offered only when the companion can show the sign-in card. While the card is open, Nixi refuses the agent's brokered desktop and browser tools; a shell at Mechanic is not paused. "Show me" lends you the desktop. "Done" puts it away and reads that one window once, at most 2000 characters (upstream skips password fields and everything inside them); the text only picks the answer the agent gets ("signed in", "still on the sign-in page" or "could not tell") and is not kept, logged or passed on. When the rules cannot decide, the answer is "could not tell". The card also ends at "Not now", after 5 minutes, on Stop, at switch-off or Guide, and when the turn ends. Nixi cannot tell when you put the desktop away yourself, so the card waits for one of those.

**Watching for something.** At Mechanic with ai-mirror on, "tell me when the build window closes" makes the agent start one ai-mirror watch, through the usual permission card. While it runs, the card shows "Watching for … · N min left" with a Cancel button; the kill switch stops it too. When the watch ends, Nixi sends one desktop notification that names only the kind of watch and its result, such as "Watch: a window title — condition met". It never shows the watch's label, window titles or any other text from the screen. A watch lasts at most 30 minutes, and closing its conversation ends it ("Watch ended: its conversation closed"). Nixi reads the watch's state once a second, so a watch that starts and ends between two reads gets no closing notice. Guide gets none of this: no watch, and nothing is read.

## Agent sessions by voice

A voice front end such as the Snowflake companion can ask how a running herdr
agent session is doing and can open it in a terminal. It only *reads* herdr
(`agent list`, `agent read`). To add to a session, Nixi's agent runs
`herdr agent prompt`, and that is a **herdr write**: Guide never runs it,
Mechanic always shows a card (even in YOLO) that voice cannot confirm, and each
decision is logged to `~/.local/share/nixi/sends.log`. See
[docs/architecture.md](docs/architecture.md). See
[the snowflake companion](#the-snowflake-companion-optional).

---

## Privacy

- **No server, no port.** The card is part of the Omarchy shell and talks to
  its bridge over a pipe.
- **No transcript is stored.** Closing a conversation clears it. Durable state
  is settings (`~/.config/omarchy/nixi.json`), tour progress
  (`~/.local/share/nixi/learning.json`) and learned facts.
- **The network:** your chosen agent talks to its own provider, and
  `nixi-update-manual` fetches the manuals from two pinned GitHub repositories,
  verifying every page against its git blob hash. Nothing else. No telemetry.
- **A reply loads nothing.** It draws only pictures that Nixi saved itself.
  Any other picture, and most HTML, is shown as typed. A link opens only when you
  click it, and only http and https.

---

## Layout

```
Ask.qml, Conversation.qml   the overlay card (omarchy-ask's, rebranded)
TextFormat.js               draws replies; everything the agent wrote is escaped
SettingsModel.js            what the card does when the level changes elsewhere
Tour.qml, TourModel.js      tour and learning path (logic tested under node)
MenuSearch.qml              search rows: FAQ, tour, menu, apps, files
bridge/                     ACP bridge: trust, grounding, learned facts
button/                     the bar button plugin
bin/nixi                    opens the card
bin/nixi-context            the local manual search
bin/nixi-update-manual      fetches + hash-verifies both manuals
bin/nixi-watch              optional coaching watcher
share/                      tour.json, learn.json, faq.json, KNOWLEDGE.md, CLAUDE.md
nix/                        package and Home Manager module
install.py                  plugin-manager installer (atomic, journalled)
```

---

## Uninstall

Nix: remove `services.nixi` and rebuild. `rm -rf ~/.local/share/nixi` if you
want the state gone too.

Plugin manager: `omarchy plugin remove io.github.olafkfreund.nixi` and
`io.github.olafkfreund.nixi-button`, `./install.sh --without-watcher
--without-skill --without-hooks`, then remove `~/.config/nixi`,
`~/.local/share/nixi` and the `nixi*` files in `~/.local/bin`.

---

## License

MIT. Original Archy © Luke Warren Wills; omarchy-ask © Clickety Clacks; nixarchy
fork © Olaf K. Freund.
