---
status: approved
issue: 266
intent: intent/2026-12-23-266-watch-attention.md
---

# Spec: tell the owner when an ai-mirror watch ends

## Design

One small Python helper, `bin/nixi-watch-attention`, reads `watch.json`, keeps the once-per-`id` record and sends
the notification. The card's manager (`Ask.qml`) starts and stops it. The agent starts watches through the ai-mirror
server the bridge already attaches. Nothing in the trust policy gets laxer, and the bridge's code does not change.

The owner's decisions (the intent's "Decided" and "Amended" lines) are carried over:

- The card reads the file and keeps the record on disk.
- Every agent's watch counts.
- Every result except `cancelled` notifies.
- A notice follows when a conversation's close cancels the running watch.
- The card offers Cancel, and the kill switch still works.

### What ai-mirror gives us (checked on 2026-12-23)

- **Where `watch` exists.** It is in ai-mirror master since 704616b (#145, PR #166), and its element fix (#164) is
  in d9fa2d4. The **v5.0.0 tag predates both**. Yet the build installed here,
  `/nix/store/iyyfrl35wimxrlvfs716x2vca4amfwa2-ai-mirror-5.0.0`, has `lib/ai_mirror/watch.py` identical to
  a6f41f8 (after #145, before #164), and `cli.py`, `control.py` and `mcp.py` identical to master. So the version
  string does not tell whether `watch` exists, and Nixi checks for the capability itself (step 1, Gate).
- **What Nixi pins.** nixi-nixarchy pins no ai-mirror itself. `services.nixi.aiMirror.package` comes from the
  owner's config (`nix/hm-module.nix:101-123`), and `nix/package.nix:84-85` turns it into
  `NIXI_AI_MIRROR_COMMAND = ["<store>/bin/ai-mirror", "mcp"]` on the `bridge/nixi-node` wrapper (`:196`).
- **The record format,** from ai-mirror's `src/ai_mirror/watch.py` and `control.py` on master:
  - `id` is `secrets.token_hex(12)`, so 24 lowercase hex characters.
  - `phase` is `watching` or `ended`.
  - `kind` is one of `layer`, `window_class`, `window_title`, `workspace`, `monitor`, `layout`, `element`.
  - `result` is `confirmed`, `not_confirmed`, `unavailable`, `cancelled` or `observation_denied`. It is null
    while the watch runs, as `ended_at` is.
  - `started_at`, `expires_at` and `ended_at` are epoch seconds. `deadline` is monotonic, and Nixi ignores it.
  - `absent` is a boolean, and `label` is the caller's value, up to 60 characters.
  - `last` is `{id, kind, result, ended_at}`, with no `phase`, `started_at` or `expires_at`.
- **How the file is written.** ai-mirror writes it with tmp + `os.replace`, mode 0600, in
  `$XDG_RUNTIME_DIR/ai-mirror` (0700). It never deletes it.
- **Timing.** A running watch keeps the slot for `GRACE = 5` s past its deadline, to write its own result
  (`watch.py:22,47-54`). A `watching` record still there after that is moved into `last` by the next `start`, as
  a made-up `not_confirmed` with `ended_at = expires_at` (`watch.py:170-176`).
- **Cancelling.**
  - `control off` cancels only when `by == 'human'`, i.e. the kill switch (`control.py:638-644`).
  - `ai-mirror watch cancel` ends any running watch with `cancelled`, from any process (`cli.py:167-168`).
  - A server that exits cancels only the watch that it started itself (`stop_for_exit`, `mcp.py:1011-1024`).

### 1. The helper: `bin/nixi-watch-attention` (new, Python, about 200 lines)

It is a long-running child of `Ask.qml`, beside `nixi-watch` and `nixi-update-manual`. It uses
`bin/nixi_safeio.py` for its state file and lock.

It reads the settings files the way the bridge does, with these safeguards:

- **Links are followed.** Home Manager makes `nixi-shared.json` a store symlink (`nix/hm-module.nix:455`).
- **The open is checked.** It opens with `O_RDONLY|O_NONBLOCK`, then `fstat`s the descriptor, which must be a
  regular file. It reads at most 64 KiB + 1 bytes.
- **Missing or bad JSON counts as `{}`,** as in the bridge (`bridge/bridge.js:86-126`).

  > Note, 2026-12-25 (#279): Changed for the local `nixi.json`. A file that is not a JSON object, or a link to a
  > missing file, now turns the gate off, because the bridge starts at Guide there. A missing local file, and bad
  > JSON in the shared file, still count as `{}`.

- **Anything else turns the gate off:** a FIFO, a device, any other non-regular target, an overflow, or a read
  error. Dropping such a file could widen the gate, for example by hiding a local `trust: "guide"`.

It prints JSON lines on stdout, takes commands on stdin, and exits
when stdin ends (the `bridge/companion-attachment.js:35-47` lifecycle). Its pure functions are importable for
tests.

- **Gate.** The helper reads only when all of these hold:
  - the stored trust is not Guide;
  - the agent is in the bridge's MCP-capable list (Claude today);
  - `ai-mirror` is among the enabled desktop agents, read from the local `nixi.json` only, as the bridge does
    (`bridge/bridge.js:127`). A missing key means on, and a malformed one means off, as `resolveDesktopAgents`
    decides (`bridge/trust-policy.js:144-149`);
  - `NIXI_AI_MIRROR_COMMAND` is a valid non-empty JSON array of strings;
  - the pinned binary has `watch`.
  - Where the values come from:
    - **Trust,** as the bridge resolves it. The bridge merges `{...shared, ...local}` (`bridge/bridge.js:128-130`),
      so a local key that is present wins, even when it is `null`:
      `resolveTrust("trust" in local ? local.trust : shared.trust)`. Only the exact value `"mechanic"` counts
      (`bridge/trust-policy.js:29`).
    - **The agent:**
      - the manager's selection: the local `agent` key if it is present (even `""` or `null`), else the shared
        `agent`, as `Ask.qml:188` does;
      - when that is empty, Omarchy's `~/.config/omarchy/defaults/agent`, as `resolveHarness` reads it
        (`bridge/harness-policy.js:10-17`);
      - when both are empty, **off**. The bridge would then fall back to the first adapter that can start, which may
        be Claude, so this can under-notify. That is a known limit, and it is the safe direction.
      - One helper per shell follows the agent that new conversations get. A pinned conversation on another agent
        does not change it.
  - **Capability.** It runs `[aiMirror[0], "watch", "--help"]` once per gate check, with a 5 s timeout.
    argparse answers `--help` before any action, so this touches no file. Exit 0 means `watch` exists. An older
    build exits 2 ("invalid choice"), and the gate stays off.
  - **Off.** When the gate is off, the helper prints `{"type":"off"}`, never opens `watch.json`, and exits 0.
  - **When the gate is checked.** `Ask.qml` starts the helper again on every settings `onLoaded` **and**
    `onLoadFailed` (`Ask.qml:257-287`). The gate is therefore re-checked on every change and every failure, and
    an off helper causes no restart loop.
  - **One truth.** These conditions mirror `trustPolicy()` (`bridge/trust-policy.js:334-342`). A bridge test
    runs the helper's `--gate` mode over settings *files* (local, shared and Omarchy default), and computes the
    expected answer with the bridge's own `resolveHarness`, `resolveTrust`, `resolveDesktopAgents` and
    `trustPolicy`. A `resolveHarness` throw (an unknown agent) counts as gate off. The only allowed differences are
    the empty-agent case and a settings file that turns the gate off (unsafe or oversized). The helper is off in both. Drift fails CI.
- **Reading the file.** It is descriptor-bound, end to end:
  - **Anchor.** Open `$XDG_RUNTIME_DIR` with `O_DIRECTORY`, and require it to be owned by our uid with mode 0700.
  - **Walk.** Open `ai-mirror` relative to it (`dir_fd`, `O_NOFOLLOW|O_DIRECTORY`), owned by our uid and not
    group- or world-writable. Then open `watch.json` relative to that (`O_RDONLY|O_NOFOLLOW|O_NONBLOCK`).
  - **Check.** `fstat` the result: a regular file, our uid.
  - **Read.** Read at most 16 KiB + 1 byte from that descriptor, and refuse an overflow. A symlink at any level, a
    FIFO, a device, growth past the cap or a missing file counts as no record.
  - **Polling.** It polls once a second, matching ai-mirror's own rate, and re-evaluates expiry on every poll even
    when the file is unchanged.
- **Validation** (`parse_record`), phase-dependent:
  - **Running record.** `id` must match `^[0-9a-f]{24}$`. A `watching` record needs `result` and `ended_at` to be
    null, and finite `started_at` and `expires_at`. An `ended` record needs `result` from the list and a finite
    `ended_at`. `kind` must be from the list.
  - **`last`** is validated alone, as `{id, kind, result, ended_at}`.
  - Any failure drops that record. `label` and `absent` are never read.
- **Once per `id`.** The record lives in `~/.local/state/nixi/watch-seen.json` (0600, directory 0700, written with
  `nixi_safeio._write`). It holds up to 64 `seen` ids, up to 64 `stale` ids and a `seeded` flag.
  - **Lock.** `fcntl.flock(LOCK_EX)` on `watch-seen.json.lock`, held around read, check, notify and write. The
    kernel releases it if the holder dies, so a killed helper leaves no stale lock.
  - **Order.** The id is written to `seen` only after the notify command exits 0. A failed send is retried on the
    next poll, up to 3 attempts, and then recorded as seen with a `diagnostic`. A crash between the send and the
    write can duplicate one notification; a failed send is never silently lost.
  - **First run,** under the same lock, when no state file exists:
    - every ended id present in the current file (top level and `last`) is recorded in `seen` without notifying,
      then `seeded` is set;
    - if `watch.json` is absent, nothing is seeded, `seeded` is set, and the first result after that notifies.
  - **An unreadable or invalid state file** is treated as a first run (a silent seed), never as "notify
    everything".
  - **Stale** means `phase: watching` and `now > expires_at + 5 + 5`: ai-mirror's grace plus a margin for a slow
    probe.
    - A stale id goes into `stale`, not `seen`, and gets no notification.
    - If the same id later appears **ended at the top level**, it notifies normally: a genuine late result.
    - If it appears **only in `last`**, it stays silent: that is ai-mirror's made-up `not_confirmed` for a dead
      server.
    - An id first met in `last` that is not in `stale` notifies. ai-mirror gives no way to tell those apart, so the
      `stale` set is the only signal.
- **Notifying** (`notification_for(kind, result)`): fixed strings only, from a closed table.
  - `confirmed` → "Watch: <kind phrase> — condition met".
  - `not_confirmed` → "Watch: <kind phrase> — not met before the time limit".
  - `observation_denied` → "Watch stopped: screen reading is paused".
  - `unavailable` → "Watch stopped: the desktop could not be read".
  - `cancelled` sends nothing. The wording holds for `absent: true` watches without reading `absent`.
  - The command is `[*notify_command, "-a", "nixi-mirror-watch", "--", summary, body]`, passed as an argv list
    with no shell. `notify_command` comes from `NIXI_NOTIFY_COMMAND` (a JSON array, pinned below), falling back to
    `["notify-send"]` for PATH installs.
  - The new app name lets the companion's takeover and quiet rules (#215, the snowflake#225 half) match it, as
    they match `nixi-job` (`share/command-done.sh:44-46`).
- **Status for the card.** The helper prints `{"type":"watch","running":bool,"kind":k,"expiresAt":t}` whenever
  that changes. `running` means `phase === "watching"` and `now < expires_at`.
- **Commands on stdin:**
  - `{"type":"cancel"}` runs `[aiMirror[0], "watch", "cancel"]`, using the pinned binary and never PATH, and
    prints its exit status.
  - `{"type":"exited"}` means a conversation's bridge has ended (decision 3). It arrives at time T, and the helper
    reads the file at once rather than waiting for the next poll.
    - **The candidate.** The helper keeps the most recent id it saw `watching`, and the time it last saw it. The
      candidate is that id if it was seen `watching` at or after T − 3 s, whatever later polls show. ai-mirror's
      `stop_for_exit` may already have written `cancelled`, and a poll may already have seen it ended, before
      `exited` arrives (`Conversation.qml:247` stops the bridge before `closed()` reaches `Ask.qml:468`).
    - **Limit.** A watch that starts and ends between two polls was never seen `watching`, so it has no candidate
      and gets no notice.
    - **The notice.** If the candidate ends `cancelled` with an `ended_at` (ai-mirror's wall clock) in
      [T − 2 s, T + 5 s], the helper sends one fixed notice, "Watch ended: its conversation closed", and marks the
      id seen.
    - ai-mirror's exiting server cancels only its own watch, so the timing establishes the cause, and no
      ownership is tracked.
    - The notice acts only on `cancelled`, which is otherwise silent, so it can never hide a real result.
    - A kill-switch press within those 5 s also produces the notice. That is accepted.

### 2. The card

- **`Ask.qml`** owns one `Process` running `["nixi-watch-attention"]`, beside its settings `FileView`s
  (`Ask.qml:251-288`).
  - `nix/package.nix` replaces that literal in the built `Ask.qml` with the store path, using `--replace-fail`
    (as `:212-216` does for `node` in `Conversation.qml` and `MenuSearch.qml`). PATH installs find it in
    `~/.local/bin` (`install.py:223`).
  - There is one helper per shell, whatever the number of conversations, so pinned cards never notify twice.
  - It is (re)started on each settings load or load failure (above). While the gate is on and the helper exits
    unexpectedly, it restarts with a backoff (the `shortcutSubmapRetry` pattern, `Ask.qml:112-132`). An exit after
    `off` is not restarted until the next settings event.
  - It exposes `watchRunning`, `watchKind` and `watchExpiresAt` to the conversations.
  - It sends `exited` whenever it removes a conversation (`removeConversation`, `Ask.qml:427-435`), and whenever
    a conversation reports that its bridge exited. This is the one path for a close, a new chat or the stall
    guard, and it does not depend on `Conversation.qml:1190` returning early on a closed card.
- **`Conversation.qml`** shows one plain line while `watchRunning` is true: "Watching for <kind> · <m> min left",
  with a **Cancel** button that sends `cancel` through the manager. It uses the existing small design vocabulary
  (#223). Its bridge `Process` `onExited` (`:1188`) signals the manager before the `opened` check.

### 3. Trust policy: denies only

`bridge/trust-policy.js` `EXEC_WRITE_PATHS` (`:215-233`) gains `~/.local/state/nixi/watch-seen.json`,
`//**/nixi/watch-seen.json` and their `.*` siblings (the lock), as for `always.json`. An agent could otherwise
pre-mark ids and silence the owner's notifications, or plant a lock. These are added denies only, which the
never-laxer test allows. `watch` stays out of the acting set (`bridge/desktop-tool.js:8-9`), so it still gets the
ordinary MCP permission card at Mechanic (O1), and YOLO is unchanged.

### 4. Nix, install and docs

- **Nix.** In `nix/package.nix`, the Python program loop (`:125-128`) adds `nixi-watch-attention`, and
  `wrapProgram` gives it `NIXI_AI_MIRROR_COMMAND` (when `aiMirror` is set) and
  `NIXI_NOTIFY_COMMAND = ["${libnotify}/bin/notify-send"]`, as `nixi-context` is wrapped (`:132`). The
  `Ask.qml` substitution is described above.
- **Install.** `install.py` places it with the other bin programs (`:223`).
- **Agent brief.** `share/CLAUDE.md` and `share/AGENTS.md` get five lines:
  - for "tell me when …", call `mcp__ai-mirror__watch` with `action: start`, one predicate, and a timeout of at
    most 1800;
  - tell the owner what is watched, the timeout in effect, and how to stop it (the card's Cancel, or the kill
    switch);
  - on `busy`, say so; never retry, chain or loop `wait`;
  - closing the conversation ends the watch.
- **README.** `README.md` gets a "Watching for something" paragraph under "Desktop agent" (`:303`). It covers what
  notifies, what never appears (labels, titles), Cancel and the kill switch, the 30-minute limit, that closing
  the conversation ends the watch, and the limit for watches that end between reads.

## Alternatives rejected

- **A node helper (`bridge/watch-attention.js`),** as first drafted. Node has no `flock` and no `openat`, so the
  once-per-`id` lock would need a pid lock file with stale recovery, and the read could not be descriptor-bound
  past the last path component. Also, `Ask.qml` has no `bridgeScript()` (it lives in `Conversation.qml:16-23`),
  and the package pins `node` only in `Conversation.qml` and `MenuSearch.qml` (`nix/package.nix:212-216`). Python
  already has `nixi_safeio` and runs `nixi-watch` the same way.
- **Read the file in the bridge** (intent option a). It dies with its conversation, before ai-mirror writes the
  final `cancelled`, and two pinned cards would need deduplication anyway. The owner chose the card.
- **A QML `FileView` on `watch.json`,** as ai-mirror's overlay does. It follows symlinks and reads the whole file
  in the shell process, so a planted FIFO or a `/dev/zero` link would hang or swell the Omarchy shell. It also has
  no file lock.
- **A user service beside `nixi-watch`** (option c). It adds a unit, enablement and a lifecycle, when the card
  already lives as long as the session.
- **The companion reads the file** (option d, snowflake#225). That would split the attention path across repos.
  #225 keeps the takeover and quiet rules.
- **Track which conversation started a watch** (a bridge mark on the `watch` tool event, or `start`'s returned
  id) for the closing warning. The tool event is sent before the permission answer, so a denied or `busy` start
  would look like ownership (`bridge/bridge.js:565-568`). The slot can also change hands before the close.
  Causation from the cancel's timing needs no tracking.
- **Notify only for watches Nixi started.** The owner decided on every agent's watch, and the file cannot tell
  them apart anyway.
- **Word the notification from `absent` and `label`.** `label` is free text that can carry window text.
  "Condition met / not met" is accurate either way.
- **Gate on the ai-mirror version.** The installed "5.0.0" has `watch`, and the v5.0.0 tag does not. `watch
  --help`'s exit status is the truth.
- **MCP `notifications/message`.** ai-mirror's spec rejected it: clients drop it, and the agent's turn may be
  over.
- **Make `watch` an acting tool, or auto-allow it.** The acting set is display-only by rule (#259), and
  auto-allowing would make Mechanic laxer.

## Risks

- **Guide gets no notifications,** not even for a watch that a Claude Code terminal started. That follows O6
  literally. Announcing those at Guide would be a new owner decision.
- **Missed watches.** A watch that starts and ends between two polls, or while the helper is down, can be missed.
  This is the limit stated in O2, and it comes from the file's interface.
- **Duplicates.** A crash between a successful send and the write duplicates one notification. A failed send is
  retried and never silently dropped.
- **The closing notice can misattribute** a kill-switch press made within 5 s of a conversation closing. Both
  stop the watch, so the notice is still true in effect.
- **Element watches on the installed build** still have the libatspi thread bug that #164 fixed. That is
  ai-mirror's to fix: such a watch may end `unavailable`, which Nixi reports truthfully.
- **Spoofing.** Any process of the owner can write `watch.json` and fake a "condition met". The text is limited to
  the fixed table, so a false kind/result is the worst case. Nixi does not guard ai-mirror's runtime directory.
- **Gate drift** between the helper and `trustPolicy`. The cross-check test catches it, as long as never-laxer
  inputs cover the new conditions.
- **Cost.** One `fstatat`-sized read a second while the gate is on, and one `watch --help` per settings event.
- **Hosts:** p620 and razer. The QML change needs a shell restart to load, and a desk check needs the owner's OK.

## Verification

Helper tests live in `tools/test_nixi.py`. Each one runs with its own temporary `HOME` and `XDG_RUNTIME_DIR`
(both set, as install tests do at `:283-290`), a fake `NIXI_AI_MIRROR_COMMAND` script that records its argv and
answers `watch --help`, and a fake `NIXI_NOTIFY_COMMAND` that appends its argv to a file.

- O1:
  - `share/CLAUDE.md` and `share/AGENTS.md` carry the watch lines, including the stop instruction (text check in
    `tools/test_nixi.py`).
  - `bridge/desktop-tool.test.js` still shows `watch` outside the acting set.
  - A fake-agent bridge test (`bridge/desktop-bridge.test.js`) shows that a `mcp__ai-mirror__watch` permission
    request reaches the card at Mechanic and is not auto-allowed.
  - Post-merge on p620: ask "tell me when a window titled Scratch appears" and approve the card. The reply names
    the predicate, the timeout in effect and how to stop. Then open the window.
- O2:
  - Each of `confirmed`, `not_confirmed`, `observation_denied` and `unavailable` gives exactly one call.
  - A record first seen in `last` gives one call.
  - Restarting the helper gives no second call.
  - Two helpers started together on a seeded state give one call in total for a new result.
  - **Kill before success.** The fake notify writes its pid at a barrier before it succeeds. The test kills and
    reaps both the helper and that fake, then starts a new helper: exactly one completed call.
  - **The accepted duplicate window,** tested in-process: the send succeeds, the state write is patched to raise,
    then a new helper runs. Exactly 2 calls, as documented.
  - **Lock recovery.** A test subprocess flocks the lock, prints `locked`, and is killed. The next helper still
    takes the lock.
  - A failed notify is retried, and succeeds once. Three failures give a diagnostic and no fourth try.
  - A first run with an existing ended record gives no call. A first run with no file, followed by a result, gives
    one call.
  - `cancelled` gives no call.
- O3:
  - A record whose `label` (and every other unread field) holds a marker string never puts the marker into the
    notify argv or stdout.
  - `notification_for` matches the closed table for every kind × result.
- O4:
  - A `watching` record within `expires_at + 10` that then turns `ended`/`not_confirmed` at the top level gives
    one call.
  - A record past `expires_at + 10` gives no call and `running:false`. Its later appearance only in `last` gives
    no call.
  - Each of these gives no call and no crash: a symlinked `watch.json`, a symlinked `ai-mirror` directory, a FIFO,
    a 1 MiB file, a file grown past the cap during the read, invalid JSON, an `id` that is not 24 hex, an unknown
    `kind` or `result`, a `watching` record with a non-null `result`, an `ended` record with no `ended_at`,
    non-numeric times, an unreadable state file (which gives a silent seed), and a missing file.
- O5:
  - `{"type":"cancel"}` spawns exactly `[<fake ai-mirror>, "watch", "cancel"]`.
  - These give one closing notice each:
    - the candidate turning `cancelled` within 5 s after `exited`;
    - the candidate already `cancelled` (with `ended_at` up to 2 s before T) when `exited` arrives;
    - poll sees A `watching`, A is written `cancelled`, a poll sees A ended, and then `exited` arrives.
  - These give no closing notice: `ended_at` outside [T − 2, T + 5]; another id being cancelled; `exited` while
    nothing runs.
  - Post-merge on p620: Cancel in the card and the kill switch each end a watch without a notification. Closing
    the conversation during a watch gives one closing notice.
- O6:
  - The helper prints `off`, exits 0 and never opens `watch.json` with: trust `guide`; agent `codex` or
    `opencode`; `desktopAgents: []` or a malformed value; no `NIXI_AI_MIRROR_COMMAND`; a fake old ai-mirror whose
    `watch --help` exits 2. In each case `watch.json` holds a valid ended record and the state file is
    seeded, so any read would produce a notify call. Zero calls, and no state file written, show it was never read.
  - The bridge cross-check test (`bridge/watch-gate.test.js`) shows the helper's `--gate` agrees with
    `trustPolicy(...).mcpServers.length > 0` for every never-laxer case input.
  - `bridge/never-laxer.test.js` passes with the new denies in `bridge/testing/never-laxer-cases.js`.
  - `cd bridge && node --test ./*.test.js`, `python3 tools/test_nixi.py` and `nix flake check` pass.

**Amended** 2026-12-23, after the plan review (Codex r1: F1, F2, F3). Settings are read as the bridge reads them, and nixi_safeio covers only the state file and lock. The agent and trust are resolved as the bridge resolves them; an empty agent with no Omarchy default means off, a known limit that can under-notify. The closing notice uses a [T-2 s, T+5 s] window on the candidate from the last poll. O2 names the one crash window that can repeat a notification.

**Amended** 2026-12-23, after plan review round 2 (Codex: R2-F1, R2-F2, R2-F4). Trust follows key presence (`{...shared, ...local}`), and `desktopAgents` is read from the local file only. A settings file that cannot be read safely, or that overflows the cap, turns the gate off. The closing candidate is the most recent id seen watching at or after T-3 s, and a watch that starts and ends between polls gets no notice.
