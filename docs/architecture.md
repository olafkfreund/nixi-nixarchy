# Architecture and invariants

This document records the design constraints that are easy to lose when
changing the visible QML. They are part of the product contract, not incidental
implementation details.

## Components

`Ask.qml` is the Omarchy plugin entry point and conversation manager. It owns
no ACP process. It tracks one optional unpinned overlay plus any number of
independent pinned conversations.

`Conversation.qml` owns one conversation's UI, message model, permission queue,
overlay window, optional normal window, and bridge process. Pinning reparents
the live card and permission layer into a `FloatingWindow`; it must not copy
messages, restart the bridge, or create a replacement ACP session.

`bridge/bridge.js` adapts newline-delimited JSON between QML and ACP. It starts
one agent child -- `claude-agent-acp`, `codex-acp`, or `opencode acp` --
initializes one ACP session, and keeps that session until the conversation
closes.

```text
Omarchy Shell
  └─ Ask.qml manager
       ├─ Conversation.qml ─ bridge.js ─ ACP agent/session
       ├─ pinned Conversation.qml ─ bridge.js ─ ACP agent/session
       └─ pinned Conversation.qml ─ bridge.js ─ ACP agent/session
```

## Lifecycle invariants

1. One conversation owns exactly one bridge process and one ACP session.
2. Pinning changes window ownership only. The bridge PID, message model,
   permission queue, and ACP session remain the same.
3. Pinning clears the manager's `activeOverlay` reference but retains the
   conversation object.
4. `Ask.qml.opened` describes only the active unpinned overlay. Omarchy Shell
   consults this property before deciding whether its toggle should summon or
   hide the plugin. Do not redefine it to include pinned windows: doing so
   recreates the post-pin double-hotkey bug.
5. Summoning Ask while pinned conversations exist creates a new conversation.
6. Closing an overlay or normal window shuts down and destroys only its owning
   conversation. `closeAll()` exists as an explicit maintenance/test hook; the
   ordinary shell `close()` never closes pinned conversations.
7. Closing cancels unresolved permissions, asks ACP to close the session, sends
   SIGTERM to the agent, and uses SIGKILL only as a short shutdown fallback.
8. When a turn finishes in an unfocused pinned conversation, its toplevel asks
   the compositor for attention through `contentItem.Window.window.alert(0)`.
   Quickshell's FloatingWindow wrapper exposes neither `alert` nor `active`;
   both must be accessed on the native Qt window. No title/PID lookup, external
   attention command, or Yoohoo dependency is involved. Overlay and focused
   conversations never request attention. The compositor owns activation policy.

## Permission invariants

The durable mode is `permission` or `yolo`, stored in
`~/.config/omarchy/nixi.json`. Missing, malformed, or unknown values resolve to
`permission`. "Reading `nixi.json`" below says what a damaged file does.

- Ask mode queues every ACP permission request and requires an explicit button
  or `Y` / `N` response.
- YOLO selects only an option whose kind is exactly `allow_once`.
- If no allow option exists, YOLO cancels the request. It must never invent an
  option ID or bypass ACP.
- Switching to YOLO resolves already queued permissions through the same ACP
  option-selection rule.
- A switch to a stricter trust level (Guide) takes effect when the bridge
  receives it: pending permissions are cancelled at once and YOLO is refused.
  If the agent refuses the mode or the switch cannot be saved, Guide still holds
  for the conversation until a later switch by the owner is saved, and the
  failed `ack` carries Guide (#279). If the agent had reported a mode that Guide
  does not allow, the mode guard then ends the conversation. Switching YOLO off works the same way. An
  older switch that is answered late never loosens what a newer one set. Undo and `LEARNED.md` writes are
  refused from that moment too, and the card drops its pending cards when it
  sends the switch. A switch to a more permissive level (Mechanic) takes effect
  only once the agent confirms it.
- The UI does not commit YOLO or clear its permission queue for it until the
  bridge has persisted YOLO and acknowledged it. A failed write retains
  Ask mode and the visible request.
- Tool input, query parameters, credentials, and permission payloads are not
  written to the settings file.
- A herdr write (#95) is any command containing `herdr [--session S] agent
  prompt|send-keys` or `herdr … pane send-text|send-keys`, matched anywhere in
  the command so wrappers and subshells do not hide it. Guide cancels it.
  Mechanic always shows the card, even in YOLO and even for a card queued before
  a switch to YOLO, with `allow_always` removed; the `permission` event carries
  `confirm: "click"` so a front end can refuse a spoken yes (voice can't confirm sends; keyboard Enter or `y` on the card still answer).
- Each answer to a herdr write appends one JSON line (`ts`, `pane`, `text`,
  `cwd`, `decision`, `optionKind`) to `~/.local/share/nixi/sends.log`, created
  0600 and append-only. It records the command, never terminal output.
- A chained shell command (`;`, `&&`, `||`, `|`, `&`, redirects, backticks,
  `$(`, newlines) is never offered `allow_always` (#94, S26): a standing yes to
  it would also approve whatever is chained after it. The `permission` event
  carries `summary`, the tool's own plain description when it has one, and
  the detail shows that description once.
- `allow_always` is also never offered where it would take the agent out of the
  level Nixi set (#279): on a card that changes the agent's mode, such as the end
  of a plan, on a notebook edit, and on Codex's request for permissions for the
  session.
- Remembered approvals (#114): the bridge, not the adapter, keeps an "always".
  Picking `allow_always` on a rememberable request (`kind: "execute"`, not
  chained, not a herdr write, no secret substring) records `agent` + `cwd` + the
  exact command (trimmed; an argv array is joined with `shellQuote`) and answers
  the adapter `allow_once`. Fetch and MCP `allow_always` is forwarded unchanged.
  Answer order in `requestPermission`: Guide cancels, then YOLO, then a
  remembered match (ask mode only: `allow_once`, no card, `status: "Remembered ·
  <title>"`, `lastUsed` touched; chaining and secrets re-checked), then the card.
  The store is `$XDG_STATE_HOME/nixi/always.json` (default
  `~/.local/state/nixi/always.json`), `{ version: 1, entries: [{ agent, cwd,
  command, added, lastUsed }] }`, written `0600` by one serialized chain that
  re-reads, merges and renames a temp file. A missing file is empty; an
  unreadable, non-object or non-version-1 file is left untouched, a `diagnostic`
  is emitted and nothing is remembered. Two bridges (card and companion) take a
  `mkdir` lock around each change, and a change that changes nothing writes
  nothing. A tool call naming another directory (`cwd`, `workdir`) is never
  remembered, and nothing is answered without an `allow_once` option. A switch
  to Guide during the lookup wins. Claude (`~/.local/state/nixi/always.json`,
  `//**/nixi/always.json`) and OpenCode (`edit`) deny agent writes; Codex can't
  be fenced (#97). Residuals: a remembered command can run a script whose
  contents change later; a one-off approved shell command could write the store;
  Claude's Bash keeps a `cd` from an earlier command, which the key can't see.
- stdin `{"type":"always","action":"list"|"forget"|"clear","n":<int>}` works at
  any trust level and with no session (it only reads or narrows). It emits a
  readable `notice` and `{"type":"always_list","entries":[{n,command,added,
  lastUsed}]}` for this agent and folder; unknown actions only emit a notice. The
  card's `/always` and the agent panel's Remembered list use it, and `nixi.json`
  is not involved. The companion sees only the `Remembered` `status` event.
- The one exception to "the companion never writes": a front end such as the
  voice companion may *read* herdr locally (`agent list`, `agent read`). It never
  writes to a session; every send goes through the bridge and its card.
- Detection is deliberately a fail-safe, not a parser: any Bash command that
  mentions `herdr` or `HERDR_SOCKET`, in any of the readings below, counts, and Claude's own `Bash(*herdr*)` / `Bash(*HERDR_SOCKET*)` ask rules
  beat a user's standing allow rules, so a herdr write always reaches the bridge.
  Cancelled and denied sends are audited too, as `decision: "cancelled"` / `"deny"`.
- The command rules in `bridge/send-policy.js` (herdr, WhatsApp, `gog`, flux,
  phone, Omarchy's agent tools and Nixi's settings files) read a command through
  one shared list, `spellings()`: the text with quotes and backslashes removed,
  and with `${…}` either dropped or replaced by its default word (#279). That
  list is closed: a new disguise is not answered with another reading.
- `bridge/command-programs.js` parses the command as Bash (the `unbash` package,
  nothing is run) and looks at every program in it, wherever it stands: loops,
  `$(…)`, the text of `sh -c`, the program behind `sudo` or `xargs` (#283). A name
  that comes from plain text in the same command is filled in, and the rules above
  read the result too. Of `"$dir"/name` the last part counts; without the quotes it
  could split into other words. **A program whose name cannot be read needs a click**, also
  in YOLO, without "always", and is logged as `kind: "unread"`. So do `eval`,
  text given to a shell, `source` of anything but a file, text that Bash
  evaluates later, a wrapper's unknown option, a syntax error, a command over
  16 KB or nested over 8 deep, and any syntax the module does not know. In doubt
  the answer is a click.
  What is still missed is this list, and nothing else. `missed` in
  `bridge/testing/command-cases.js` has a test for the entries a command can show:
  1. what a script does, or a command or code handed to another program
     (`python3 -c`, `ssh`, a launcher the module does not know), and text that
     only arrives while the command runs and that Bash then evaluates;
  2. names that mean something else on this machine: an alias, a function of your
     shell, a program earlier in `PATH`;
  3. file names put together while the command runs, for the WhatsApp rule and
     Nixi's settings rule (`cat "$(…)"`);
  4. commands the agent's own rules let through without asking Nixi.

  A missed command gets the ordinary card at Mechanic, and in YOLO it runs without
  one. Guide cancels every request, whatever the command says. Claude's own ask
  rules match before the bridge sees a command, and have limits of their own.
- Known limits: in YOLO, a non-herdr command injected through a session
  summary still runs on its own. A send to a session whose own agent runs with
  bypass permissions then acts under that agent's mode. `herdr agent list`
  exposes no herdr session name, so the companion always uses the default
  session (`--session` is not supported).

## Message and scrolling invariants

A reply is untrusted text. `TextFormat.richText` reads its Markdown and writes
Qt rich text itself: every tag is a constant, and everything the agent wrote is
escaped (#279). Do not give a reply, or any other text from outside, to Qt's
Markdown or HTML reader as it is, because both load what the text points at
without a click.

- **Drawn:** headings, lists, tables, quotes, rules, code, bold, italic, strike,
  links, `<br>` and `<kbd>`.
- **Shown as typed:** all other HTML, footnotes, reference links, indented code,
  task boxes and less common entity names. Underlined headings are not drawn as
  headings; a line of dashes under one is a rule.
- **Pictures:** only the line that `bridge/media.js` writes for a file it saved
  in the media directory. The two must change together. Any other picture is
  shown as typed. An SVG from the agent is never saved, because Qt reads any
  local path an SVG names; the only SVG is the chart the bridge draws itself,
  saved under its own `chart-<hash>.svg` name. Every start of the bridge
  deletes only old-form `<hash>.svg` files, so charts of other open
  conversations survive.
- **Links:** only http and https open, and only on a click. The label is the
  agent's text and need not say where the link goes.
- **Limits:** 8 levels of nested blocks (a quote counts as two), 8 of nested emphasis, 2000 table cells and 2048 characters in a link
  target. What is larger is shown as text.

All other text from outside is shown as plain text.
`bridge/qml-plain-text.test.js` holds the list of what may show text that is not
fixed and fails on anything else. `tools/reply-fetch-check.sh`, a flake check,
draws hostile replies in real Qt and fails when one makes a request.

ACP text is streamed as chunks. `bridge.js` forwards each chunk's `messageId`.
`Conversation.qml` appends chunks with the same ID to the current assistant
message and starts a separate visual paragraph when the ID changes. Do not use
tool activity or timing gaps to infer message boundaries.

Before appending a chunk, the conversation records whether the viewport is at
the tail. It schedules `scrollToEnd()` only when that was true. This preserves
automatic streaming for readers at the bottom without pulling someone away
from text they deliberately scrolled up to read.

Submitting applies the same tail test. A reader at the tail has the new prompt
anchored to the top of the viewport; a reader who scrolled up keeps their
position and is never moved. Anchoring works by adding `tailSpace` past the
transcript so the newest prompt can reach the top, then shrinking that room as
the reply grows. The maximum scroll offset therefore stays at `anchorY`, which
holds the prompt still while the reply fills the space beneath it, and ordinary
tail-following resumes once the reply outgrows the viewport. Anchoring is
skipped when the transcript still fits inside the card, because nothing
scrolls. Do not reset the anchor when a reply finishes: collapsing the room
would jump the transcript.

The input's `>` is visual chrome and is never included in the submitted text.

## Durable state and privacy

Nixi intentionally stores no transcript. QML holds rendered messages in
memory; closing the owning conversation clears them. The app-owned durable
state includes permission, display, motion, search, optional file open/edit
commands, and the selected harness, model, and reasoning effort in `nixi.json`.
Existing conversations retain their ACP session when these defaults change;
new conversations receive a frozen copy. That file has two writers, and each owns its keys (#103):

| Writer | Owns | Preserves |
|---|---|---|
| `bridge.js` | `trust`, `permissionMode` | every other key |
| `Ask.qml` | `fontScale`, `searchDebounceMs`, `keyboardLineImpulse`, `keyboardDeceleration`, `fileOpenCommand`, `fileEditCommand`, `useHyprlandShortcutSubmap`, `repoSearchDepth`, `agent`, `model`, `reasoningEffort` | every other key (for example `askBeforeReading`) |

Before it writes, the card re-reads the file and writes that fresh copy plus
its own keys only; the re-read is never applied to the card's properties. The
bridge reads, merges and writes a temp file (0600) that it renames over
`nixi.json`, one write at a time per bridge, so the card never sees a
half-written file. While a card change waits out its 200 ms save delay, a
reload (a bridge write, or the echo of the card's own write) is not applied to
the card, so it cannot put the old value back. Neither writer replaces a file
it cannot parse: the card skips its write, and the bridge fails the switch with
an error, so a half-done hand edit never loses the other writer's keys. Two windows remain, both unfixed: a bridge write inside the
card's single event-loop turn between its re-read and its write, and two
bridges writing within milliseconds. Each writer merges a fresh read, so only
that writer's own key can be lost.

**Reading `nixi.json`** (#279). `readLocalSettings` in `bridge/trust-policy.js`
(and its synchronous twin) gives one of three answers. `bin/nixi-watch-attention`
follows the same rules.

- **Missing:** the shared file, `nixi-shared.json`, or the defaults apply.
- **Usable:** a JSON object. Its keys win over the shared file.
- **Broken:** something is there that cannot be used: it cannot be read, is not a
  JSON object, is not a regular file, is over 64 KiB, or is a link to a missing
  file. It never counts as missing.

A conversation that starts with a broken file runs at Guide and asks before each
change, whatever the shared file says. One notice gives the reason and the repair
and never quotes the file. `askBeforeReading` is then on only when the text
mentions that setting or could not be read. A file that breaks while a
conversation runs changes nothing in its level, but Omarchy's agent tools count
as off. A broken shared file counts as empty.

When the local file stops setting `trust` or `permissionMode`, a conversation
that got its level locally does not take a looser one from the shared file. It
keeps its level and says so once. A level that came from the shared file keeps
following it, and a stricter result always applies. New conversations read the
files afresh. When the level changes outside the card, the bridge's `settings`
event updates the badge and the waiting cards (`SettingsModel.js`).

The font scale is owned by the `Ask.qml` manager, not by a conversation, so
every overlay and pinned window shares one value and one writer persists it. Agent CLIs remain responsible for any data they
store independently.

Bridge stdout is reserved for machine-readable UI events. Agent stderr is
converted to diagnostic events but is not rendered or persisted by the UI.
Avoid logging raw ACP request bodies because they may contain sensitive tool
arguments.

The bridge's stdin commands and stdout events have a second consumer: the
optional snowflake companion (`services.nixi.companion`, the
`olafkfreund/nixoarchy-snowflake` fork), whose `app/server.py` runs the same
`bridge/nixi-node bridge/bridge.js` per conversation and reads `text`, `tool`,
`permission`, `status`, `notice`, `done`, `error` and `fatal`. Renaming one of
those, or changing a field it reads, needs the fork updated in step. It only
reads `nixi.json` and changes trust through the bridge's `trust` command, so
the file keeps its two writers.

## Nixi: grounding, trust, tour and learned facts

These are Nixi's additions to the upstream card. Each has a test that fails
if the invariant breaks.

**Grounding** (`bridge/grounding.js`). Before every prompt the bridge runs
`nixi-context` with the question (3 s timeout) and appends its excerpt of the
local manuals. A missing or failing `nixi-context` sends the question
unchanged and emits a diagnostic; it never blocks the turn. The agent runs in
`~/.config/nixi` when it exists. Codex takes the tutor brief from its
`AGENTS.md`. The bridge gives Claude and OpenCode the packaged
`share/CLAUDE.md`, because `settingSources: ["user"]` (#275) and
`OPENCODE_DISABLE_PROJECT_CONFIG` (#284) skip the files in that folder.

**Pictures from the companion** (`bridge/images.js`, #244).
- **Sending.** A `prompt` message may carry `images: [{ mimeType, data }]`, with `data` in base64. The bridge sends
  them to the agent as ACP image blocks after the text.
- **`ready.images`** says whether the agent's `promptCapabilities.image` is true. Codex at Guide has no session, so its
  `ready` says `false`.
- **Refusals.** A prompt with images is refused when:
  - the agent can't take them;
  - there are more than 4;
  - an image is not JPEG, PNG or WebP;
  - an image is not valid base64;
  - an image is over 1 MB decoded.

  A refusal is an `error` event alone, like any failed prompt, and nothing reaches the agent. Its messages are fixed
  and never repeat what was sent.
- **Not kept.** Pictures are not grounded, written or logged. An image block the agent sends back that matches one it
  was given is not saved to the media folder.
- **Scrubbed.** Stderr diagnostics and prompt errors are cleaned before they are sent, replacing these with
  "[image data omitted]":
  - the data of the last 4 image turns;
  - any fragment of that data 16 or more characters long;
  - any base64 run of 200 or more characters.

  Stderr is scrubbed by whole lines. A line over 64 KB is dropped with a notice, and the last line is flushed before
  `fatal`.

**Trust** (`bridge/trust-policy.js`). `guide` or `mechanic`, stored beside the
permission mode in `nixi.json`; anything else is Guide.

- Guide: every ACP permission request the bridge receives is cancelled and never
  reaches the card. The agent is also put in its most restrictive mode, through
  ACP session modes or, for OpenCode, the `mode` config option.
- **The agent's mode is Nixi's to set (#279).** Mode changes run one after the
  other. After the first one, the bridge compares every mode the agent reports
  with the level in force. A mode the level does not allow stops the turn,
  withdraws the waiting cards, is put back and is explained in one notice. If it
  cannot be put back, the conversation ends with a reason. Guide's mode is
  allowed at every level. An agent that does not offer the level's own mode gets
  the other one Nixi knows, and one that offers neither is refused. Claude's
  bypass mode is switched off for the session.

  The guard judges only modes the agent reports. It tolerates the requested mode
  while the call runs and for 5 seconds after it succeeds, fails or times out.
  When the owner switches levels, the same tolerance covers the last mode the
  agent confirmed and every mode Nixi has sent since, also when Nixi puts Guide's
  mode back after a switch to Mechanic that failed. While a switch to Mechanic is
  being saved, Mechanic's mode is tolerated until the save ends, the owner
  switches again or 30 seconds have passed, and for 5 seconds after that. Permission requests still
  follow the level in force. When the tolerance ends, the guard checks the last
  reported mode against that level. A change of
  permissions without a change of mode is not seen. An agent that has no modes
  relies on the permission requests alone.

  Read, Grep and Glob are the documented exception, in both trust levels. They
  are granted in the permissions object handed to Claude Code at `newSession`
  (`claudePermissions`, `bridge/trust-policy.js`), and Claude Code applies that
  allowlist itself — so those three tools **never reach ACP as a permission
  request at all**, and there is nothing for Guide to cancel. This is why Guide
  reads without asking: not a gap in the cancel, but three tools that never
  generate a request. Everything that writes, executes or reaches the network
  still does, and in Guide every one of those is cancelled.

  `SECRET_PATHS` is the limit on that allowance. Its rules are generated for all
  three read tools, because Claude matches rules per tool name — a list of
  `Read(...)` patterns alone left Grep and Glob able to reach the same paths
  unprompted (#41).

  **Shell commands and secrets (#96).** At Guide, Claude (plan mode)
  auto-approves read-only shell commands (`head`, `cat /etc/hostname`), so they
  never reach ACP either, and `head ~/x.age` ran with no request. Measured: an
  `ask` rule, bare `Bash` or a wildcard `Bash(*...*)`, beats that auto-approval,
  so the command becomes a request and Guide cancels it. Rules are fixed per
  session (passed at `newSession`), so they follow the level the session
  **starts** at:

  | start level | extra `ask` rules | effect |
  |---|---|---|
  | Guide | bare `Bash` | no shell at all; the tutor answers from the manual, `KNOWLEDGE.md` and file tools |
  | Mechanic | `Bash(*X*)` per `SECRET_PATHS` entry (`secretBashRules`) | every shell command asks (default mode); a secret-path command asks even when the user has allow rules or answered "always allow" for that command |

  The Mechanic set is best effort: `X` is the path without `~/`, so the `~/`,
  `$HOME/`, absolute, `~user/` and `../../` spellings all match, but not a path
  a shell builds at run time. Residual: after a Mechanic to Guide switch inside
  one session, non-secret read-only commands, and anything already granted
  "always allow" in that session, can run until the next conversation, because
  the rules cannot change mid-session; secret-path commands are still cancelled.
- **OpenCode (#102).** Measured on opencode 2.0.32 through the bridge: any
  refusal (ACP reject or cancel, or a config `deny`) ends the whole turn, so at
  Guide a read outside the project, which opencode asks about
  (`external_directory`), left an empty reply. Nixi's rules now set
  `external_directory: "allow"` and `read: { "*": "allow" }` plus a `deny` for
  every `SECRET_PATHS` entry (`opencodeSecretDenies`). The patterns are anchor-free because opencode
  matches a path relative to its project root (the cwd, or `$HOME`) as well as an
  absolute one: `~/X/**` becomes `*X/*` and `*X` (the directory itself, which its
  read tool lists), exact files `*X`, plus `*.env`, `*.env.*`, `*.age` and the
  `/run/…` paths with their directories. `/run/agenix.d`, `/run/secrets.d` and
  `/run/secrets-for-users.d` (#128) are in `SECRET_PATHS` too: on NixOS they are
  the symlink targets of `/run/agenix`, `/run/secrets` and sops-nix's
  `/run/secrets-for-users`, and Claude's Read and opencode match the literal
  path. opencode enforces a config deny itself. `glob`
  applies no path denies (it listed `~/.ssh` file names), and `grep` and `list`
  could not be shown to, so `grep`, `glob` and `list` ask for every path: cancelled
  at Guide, a card at Mechanic. The shell still asks. `askBeforeReading` makes
  `read` ask too, with the denies kept.
- **Cancelled turn after a refusal (#102, every agent).** If a turn ends `cancelled`
  after Guide refused a permission, text or not, and the user did not press stop,
  the bridge emits one notice naming the refused tool and suggesting Mechanic.
- **Stalled-turn guard (#102, every agent).** No update of any kind for 5 min (15 min
  while a tool is in progress; the 5 min is unmeasured) ends the session: the bridge
  cancels, emits `error` then `fatal`, and exits. The card shows its restart button
  and the companion starts a fresh bridge on the next prompt. Any update resets it
  and a pending card pauses it; a refused tool no longer counts as running.
  `NIXI_TURN_STALL_MS` is for tests only: it can shorten the limits, never lengthen
  them, and the bridge says so in a diagnostic when it is set.
- **Codex (#97).** Measured with the same canary (a throwaway `~/.ssh` file):
  Codex reads it at Guide, because its `read-only` sandbox permits every file read
  and nixi has no per-path read rule for it. So **Codex can't be used at Guide**:
  a session that would start there gets no agent: the bridge shows a notice ("Guide
  can't keep secrets from Codex — use Claude for Guide, or switch to Mechanic"),
  sends `ready`, and kills the codex-acp child. Prompts get that reason as an
  error, and only `trust` and `close` work (other commands are answered with the
  reason). Switching to Mechanic is saved and followed by a `fatal` asking for a
  new conversation. A Mechanic to Guide switch inside a live Codex session is
  refused (`ack` false). `NIXI_ACP_COMMAND` (a user-set variable) can still run
  another adapter under a different agent name; the check keys on the resolved
  agent name (pre-existing, not a #97 regression). At **Mechanic,
  Codex can read secrets without asking** (its reads never reach a permission
  request); treat that as a warning, not a protection.
  Not available yet (path A): codex 0.163 permission profiles
  (`default_permissions` + `[permissions.x] filesystem = { ":root" = "read",
  "<path>" = "none" }`) make the kernel deny named files and folders, but
  codex-acp 2.1.1 fails `newSession` with `Internal error` when `CODEX_CONFIG`
  carries one. Globs such as `~/**/*.age` fail closed and scan home before every
  command, so only named folders could be fenced, not `.env`/`.age` elsewhere.
  Bubblewrap can't mount `none` on a symlink and `/run/agenix` is one
  (→ `/run/agenix.d/N`), so entries must be `realpath`-resolved. Revisit when
  codex-acp passes profiles through.
- Mechanic: requests are queued in the card as upstream does. YOLO applies only
  here; a saved YOLO is ignored at Guide, and switching to Guide cancels queued
  requests.
- `/guide`, `/mechanic` and `/undo` are handled in `Conversation.qml.submit()` and
  never reach the agent. `/undo` is answered by the bridge and works only at
  Mechanic: it changes the machine, and Guide promises nothing does.
- `bridge/changes.js` (#90) backs up files before the agent edits them. For a
  permission request of kind `edit`, `delete` or `move` answered with an allow
  option at Mechanic, the bridge copies each `toolCall.locations[].path` and only
  then answers, so the agent cannot skip the backup. A switch to Guide during the
  copy cancels the edit, and after YOLO off it is not allowed without a card. Such requests never offer
  "allow always". Copies and a `manifest.json` (with sha256 before and after) go
  in `${XDG_STATE_HOME:-~/.local/state}/nixi/changes/<turn>/`, mode 0700/0600,
  newest 20 turns kept. At the end of a turn that touched `~/.config/hypr/`, the
  bridge runs `hyprctl reload` and `hyprctl configerrors`; errors not present
  before the edit restore those files. `/undo` restores the newest change set,
  all or nothing, and refuses if a file changed since. Symlinks, Nix store paths
  and files over 1 MiB are not copied, and shell edits are not covered. The
  edit's recorded state is fixed at the end of the turn: a user edit to the same
  file during that turn is undone with it, and any later change makes undo refuse.
- OpenCode is always spawned with `OPENCODE_CONFIG_CONTENT` set to Nixi's
  permission rules, replacing any inherited value. Without them its defaults
  run tools with no request for Guide to cancel.

**Tour and learning path** (`Tour.qml`, `TourModel.js`, `share/tour.json`,
`share/learn.json`). The tour lives in the `Ask.qml` manager, not in a
conversation, because a conversation is destroyed when its card closes and the
tour asks the user to go and do things on the desktop. Steps advance on
Hyprland socket events, a default-agent check, or the card being summoned. The
card opens empty: a step is shown when `/tour` starts or resumes it, or when it
advances while a card is open -- never merely because the card opened.
`TourModel.js` is Qt-free and exported for `node --test`.

**Default agent and enabling** (`bridge/harness-policy.js`,
`nix/enable-card.py`). With no Omarchy default agent and no selection, the
bridge uses Claude Code. The Home Manager module adds the card to `shell.json`
`plugins[]` once, behind `~/.local/state/nixi/enabled-once`, because the shell
accepts a toggle for a plugin that is not enabled and does nothing. A user
`shell.json` replaces Omarchy's defaults rather than merging, so the step only
extends an existing file or creates one whole from the defaults; `bin/nixi`
checks `listPlugins` and says when the card is off.

**Learned facts** (`bridge/learned.js`). A reply line starting `LEARNED:` is
withheld from the card, even when split across chunks, and appended to
`~/.local/share/nixi/LEARNED.md` at the end of the turn. The bridge writes
it, not the agent, and only at Mechanic: at Guide it is skipped (#51).

## Compatibility boundary

The plugin targets Omarchy Quattro 4.0.0 and newer. It relies on the Quattro
shell-plugin manifest and lifecycle contract, `PanelWindow`, `FloatingWindow`,
and components from `qs.Commons` and `qs.Ui`. Omarchy 3 is unsupported.

The verified baseline is Omarchy `4.0.0-1`. Changes to public Omarchy shell
components, Quickshell window semantics, or ACP permission option kinds require
the regression checklist in `docs/testing.md`.
