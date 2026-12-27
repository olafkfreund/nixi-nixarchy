---
status: approved
issue: 266
spec: spec/2026-12-23-266-watch-attention.md
coders:
  1: claude   # heavy and long (new ~250-line security/concurrency helper): a fresh tiered Claude worker costs less than carrying it here
  2: claude   # same worker continues step 1's session (Deps: 1); heavy and long
  3: claude   # the planning team's agent continues: it holds this plan; the manager's context is carrying four teams (owner asked for a team per issue, 2026-12-23)
  4: claude   # the planning team's agent continues: it holds this plan; the manager's context is carrying four teams (owner asked for a team per issue, 2026-12-23)
  5: claude   # the planning team's agent continues: it holds this plan; the manager's context is carrying four teams (owner asked for a team per issue, 2026-12-23)
  6: claude   # the planning team's agent continues: it holds this plan; the manager's context is carrying four teams (owner asked for a team per issue, 2026-12-23)
tiers:
  1: "heavy — reads an untrusted same-user file across a trust boundary; descriptor-bound IO and the trust gate"
  2: "heavy — concurrency: flock-guarded once-per-id record, first-run seed, stale handling, closing notice"
  3: "heavy — trust policy: new EXEC_WRITE denies and a cross-check that the helper's gate never widens trustPolicy"
  4: "standard — QML process lifecycle, one card line and a countdown; the no-duplicate invariant lives in step 2's flock"
  5: "standard — packaging: Python loop, wrapProgram, Ask.qml pin, install.py, CI ruff list; checked by builds and test_nixi.py"
  6: "light — agent brief and README text, with a text check in test_nixi.py"
reviewers:
  - codex (plan)    # agent-team default plan reviewer
  - codex (diff)    # agent-team diff reviewer: Claude implements every step, so another provider reviews the diff
files:
  - plan/2026-12-23-266-watch-attention.md
  - bin/nixi-watch-attention          # new (steps 1-2)
  - tools/test_nixi.py                # helper tests (1, 2), card text checks (4), packaging (5), brief and README (6)
  - bridge/watch-gate.test.js         # new (3)
  - bridge/trust-policy.js            # EXEC_WRITE_PATHS denies only (3)
  - bridge/trust-policy.test.js       # deny assertions (3)
  - bridge/desktop-tool.test.js       # watch joins the not-acting list (3)
  - bridge/desktop-bridge.test.js     # the watch permission card case (3)
  - bridge/testing/fake-agent.js      # a WATCH kind that requests permission (3)
  - bridge/testing/never-laxer-cases.js   # new deny inventory entries (3)
  - bridge/never-laxer.test.js        # only if the harness needs the new entries passed through (3)
  - Ask.qml                           # (4)
  - Conversation.qml                  # (4)
  - nix/package.nix                   # (5)
  - install.py                        # (5)
  - .github/workflows/ci.yml          # ruff copy loop gains the helper (5)
  - share/CLAUDE.md                   # (6)
  - share/AGENTS.md                   # (6)
  - README.md                         # (6)
dependencies:
  - nix/package.nix   # adds libnotify (notify-send) from the already pinned nixpkgs
---

# Plan: tell the owner when an ai-mirror watch ends

This plan carries every decision from the approved spec (including its "Amended" line after the plan review), so it
can be followed without opening the intent or the spec.

**Decisions**

- **Shape.**
  - A Python helper, `bin/nixi-watch-attention`, reads `$XDG_RUNTIME_DIR/ai-mirror/watch.json`, keeps a
    once-per-`id` record and sends the notification.
  - `Ask.qml`, the card's manager (one per shell), runs it as a child, so pinned cards never notify twice.
  - Agents start watches through the ai-mirror MCP server that the bridge already attaches at Mechanic. The bridge's
    code does not change.
  - The trust policy only gains denies.
- **ai-mirror facts.** Taken from master. The installed build matches a6f41f8, which is after #145 and before #164.
  - `id` is 24 lowercase hex characters, and `phase` is `watching` or `ended`.
  - `kind` is one of `layer`, `window_class`, `window_title`, `workspace`, `monitor`, `layout`, `element`.
  - `result` is `confirmed`, `not_confirmed`, `unavailable`, `cancelled` or `observation_denied`. It is null while
    the watch runs, as `ended_at` is.
  - `started_at`, `expires_at` and `ended_at` are epoch seconds. Nixi ignores `deadline`, `label` and `absent`.
  - `last` is `{id, kind, result, ended_at}`.
  - The file is written atomically, mode 0600, in a 0700 directory, and never deleted.
  - A live watch keeps the slot for 5 s past its deadline (`GRACE`). A `watching` record left behind by a dead server
    becomes a made-up `last` entry, `not_confirmed`, when the next watch starts.
  - `ai-mirror watch cancel` ends any watch with `cancelled`. So does the kill switch (`control off` by a human).
  - An exiting server cancels only its own watch (`stop_for_exit`).
  - Do not trust the version string: the installed "5.0.0" has `watch`, but the v5.0.0 tag does not.
- **Settings.** The helper reads them the way the bridge does.
  - It follows links, because Home Manager makes `nixi-shared.json` a store symlink (`nix/hm-module.nix:455`).
  - It opens each file `O_RDONLY|O_NONBLOCK`, `fstat`s the descriptor (it must be a regular file), and reads at most
    64 KiB + 1 bytes.
  - A missing file, or invalid JSON, counts as `{}`, as in the bridge.

    > Note, 2026-12-25 (#279): Changed for the local `nixi.json`. A file that is not a JSON object, or a link to a
    > missing file, now turns the gate off, because the bridge starts at Guide there. A missing local file, and
    > bad JSON in the shared file, still count as `{}`.

  - A FIFO, a device, any other non-regular target, an overflow or a read error turns the gate **off**. Dropping such
    a file could widen the gate.
  - `nixi_safeio` is used only for the state file and its lock.
- **Gate.** The helper reads anything only when all of these hold:
  - **trust** is `resolveTrust("trust" in local ? local.trust : shared.trust)`, which accepts only `"mechanic"`
    (`bridge/trust-policy.js:29`). The bridge merges `{...shared, ...local}` (`bridge/bridge.js:128-130`), so a
    present local key wins even when it is `null`;
  - **the agent** is MCP-capable (`claude` only, `bridge/trust-policy.js:143`). It resolves in this order:
    - the local `agent` key if it is present, even `""` or `null` (`Ask.qml:188` tests presence);
    - else the shared `agent`;
    - and if the selection is empty, `~/.config/omarchy/defaults/agent` (`bridge/harness-policy.js:10-17`);
    - else **off**. That is a stated limit: the bridge would fall back to the first adapter that can start, so this
      can under-notify;
  - **`desktopAgents`**, read from the local `nixi.json` only (`bridge/bridge.js:127`), enables `ai-mirror`. A
    missing key means on; a malformed key, or one that does not list it, means off (`bridge/trust-policy.js:146-149`);
  - **`NIXI_AI_MIRROR_COMMAND`** is a non-empty JSON array of non-empty strings (`bridge/harness-policy.js:138-146`);
  - **`[aiMirror[0], "watch", "--help"]`** exits 0 within 5 s. argparse answers `--help` before any action, so no
    file is touched. An old build exits 2.

  When the gate is off, the helper prints `{"type":"off"}`, opens nothing in the runtime directory, and exits 0. It
  never writes a settings file. A bridge test computes the expected gate from settings files with the bridge's own
  `resolveHarness`, `resolveTrust`, `resolveDesktopAgents` and `trustPolicy`. A `resolveHarness` throw counts as
  off. The empty-agent case is the one allowed difference.
- **Reading watch.json.**
  - Open `$XDG_RUNTIME_DIR` with `O_DIRECTORY`; it must be owned by our uid with mode 0700.
  - Open `ai-mirror` with `dir_fd` and `O_NOFOLLOW|O_DIRECTORY`; it must be ours and not group- or world-writable.
  - Open `watch.json` with `dir_fd` and `O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, then `fstat` it: a regular file, our uid.
  - Read at most 16 KiB + 1 bytes from that descriptor, and refuse an overflow, including a file that grows during
    the read.
  - Anything else counts as no record. Poll once a second, and re-evaluate expiry on every poll, even when the file
    is unchanged.
- **Validation** (`parse_record`) depends on the phase:
  - `watching`: `result` and `ended_at` are null; `started_at` and `expires_at` are finite.
  - `ended`: `result` is a listed value; `ended_at` is finite.
  - In both, `kind` is a listed value and `id` matches `^[0-9a-f]{24}$`.
  - `last` is validated alone.
  - A failure drops the record. `label` and `absent` are never read.
- **Once per id.** The record is `~/.local/state/nixi/watch-seen.json`, mode 0600 in a 0700 directory, opened and
  written through `nixi_safeio` (`_dirfd`, `_write`). It holds `seen` (up to 64 ids), `stale` (up to 64 ids) and
  `seeded`.
  - **Lock.** `fcntl.flock(LOCK_EX)` on `watch-seen.json.lock`, opened through the same `_dirfd`, held around read,
    check, notify and write. The kernel releases it if the holder dies.
  - **Order.** Write an id to `seen` only after the notify command exits 0. Retry a failure on the next poll, at most
    3 attempts, then mark the id seen and print a `diagnostic`. The approved O2 exception: a helper killed between a
    successful send and the write can repeat that one notification.
  - **First run.** A missing state file, or an unreadable or invalid one, counts as a first run. Under the lock:
    - record every ended id now present, top level and `last`, without notifying, then set `seeded`;
    - if there is no `watch.json`, seed nothing, set `seeded`, and let the next result notify.
  - **Stale** means `watching` and `now > expires_at + 10`, which is ai-mirror's 5 s grace plus a 5 s margin.
    - A stale id goes into `stale` and does not notify.
    - Ended at the top level later: it notifies.
    - Only in `last` later: it stays silent.
    - A `last` id that is not in `stale` notifies.
- **Notification.** Fixed strings from a closed table. The app name is `nixi-mirror-watch`. `cancelled` sends
  nothing.

  | Result | Summary |
  |---|---|
  | `confirmed` | "Watch: <kind phrase> — condition met" |
  | `not_confirmed` | "Watch: <kind phrase> — not met before the time limit" |
  | `observation_denied` | "Watch stopped: screen reading is paused" |
  | `unavailable` | "Watch stopped: the desktop could not be read" |

  The argv is `[*notify_command, "-a", "nixi-mirror-watch", "--", summary, body]`, run with no shell.
  `notify_command` is `NIXI_NOTIFY_COMMAND` (a JSON array), falling back to `["notify-send"]`.
- **Protocol.**
  - **stdout:**
    - `{"type":"off"}`;
    - `{"type":"watch","running":b,"kind":k,"expiresAt":t}`, sent on change, where `running` means `watching` and
      `now < expires_at`;
    - `{"type":"diagnostic","text":…}`, with fixed strings only.
  - **stdin `{"type":"cancel"}`** runs `[aiMirror[0], "watch", "cancel"]` and prints
    `{"type":"cancelled","code":n}`.
  - **stdin `{"type":"exited"}`** arrives at time T, and the helper reads the file at once.
    - The helper keeps the most recent id it saw `watching`, and the time it last saw it. The candidate is that id
      if it was seen `watching` at or after T − 3 s, whatever later polls show.
    - If the candidate ends `cancelled` with `ended_at` in [T − 2 s, T + 5 s], the helper sends one notice, "Watch
      ended: its conversation closed", and marks the id seen.
    - This covers every order of the cancel, a poll and `exited`. `Conversation.qml:247` stops the bridge before
      `closed()` reaches `Ask.qml:468`, so ai-mirror may write `cancelled`, and a poll may see it ended, before
      `exited` arrives.
    - Limit: a watch that starts and ends between two polls has no candidate, and gets no notice.
    - No ownership is tracked. A kill-switch press inside the window also gives the notice, which is accepted.
  - The helper exits when stdin ends.
- **Card.**
  - `Ask.qml` runs `["nixi-watch-attention"]` and restarts it on every settings `onLoaded` and `onLoadFailed`.
    While on, an unexpected exit restarts it with a backoff (the `shortcutSubmapRetry` pattern). After `off`, it
    waits for the next settings event, and clears the watch properties.
  - `Ask.qml` exposes `watchRunning`, `watchKind` and `watchExpiresAt`. It sends `exited` from
    `removeConversation` and from a conversation's bridge-exit signal.
  - `Conversation.qml` shows "Watching for <kind> · <m> min left" while `watchRunning`. A 30 s `Timer` keeps the
    minutes current, and a **Cancel** button calls the manager. The agent `onExited` signals the manager before
    `if (!root.opened) return`.
- **Trust.** `EXEC_WRITE_PATHS` gains `~/.local/state/nixi/watch-seen.json`, `//**/nixi/watch-seen.json` and their
  `.*` siblings. `watch` stays out of the acting set (`bridge/desktop-tool.js:8-9`). It still gets the ordinary MCP
  card at Mechanic. YOLO is unchanged.
- **Packaging.**
  - `nix/package.nix` installs the helper with the Python loop (`:125-128`).
  - It wraps the helper with `NIXI_AI_MIRROR_COMMAND`, when `aiMirror` is set, and
    `NIXI_NOTIFY_COMMAND = ["${libnotify}/bin/notify-send"]`, as `nixi-context` is wrapped (`:132`).
  - It adds `.nixi-watch-attention-wrapped` to the installCheck `py_compile` list (`:233-235`).
  - It pins `"nixi-watch-attention"` in the built `Ask.qml` with `--replace-fail` (as `:212-216` does for `node`).
  - `install.py` adds the helper to `install_core`'s bin list (`:222`). CI's ruff loop adds it
    (`.github/workflows/ci.yml:158`).
- **Brief and docs.**
  - `share/CLAUDE.md` and `share/AGENTS.md` say: for "tell me when …", call `mcp__ai-mirror__watch` with
    `action: start`, exactly one predicate and a timeout of at most 1800. Tell the owner what is watched, the
    timeout in effect, and how to stop it (the card's Cancel or the kill switch). On `busy`, say so; never retry,
    chain or loop `wait`. Closing the conversation ends the watch.
  - `README.md` gets a "Watching for something" paragraph under "Desktop agent" (`:303`). It covers what notifies,
    what never appears, Cancel and the kill switch, the 30-minute limit, that closing the conversation ends the
    watch, the between-reads limit, and that Guide gets none.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 At Mechanic with ai-mirror enabled the owner says "tell me when X" and the agent starts one watch through the existing permission card; the reply gives what, how long and how to stop | step 6 text check and step 3 WATCH card test pre-merge; desk check on p620 (Post-merge 2) | post-merge |
| O2 One notification (up to 3 send attempts) for every ended record with a notifying result first observed after tracking starts, at most one per id except the named crash or failed-write window, across top level or last and across restarts | `python3 tools/test_nixi.py` (step 2 cases) | pre-merge |
| O3 The notification shows only kind and result from the closed lists, never label, titles or other free text | `python3 tools/test_nixi.py` (step 1 marker and table cases) | pre-merge |
| O4 A stale watching record past expires_at gets no notification; a missing, unreadable or malformed file gets none and no crash | `python3 tools/test_nixi.py` (steps 1-2 fixture cases) | pre-merge |
| O5 The owner can cancel a running watch from Nixi with ai-mirror's own cancel, and the kill switch also works | step 2 argv test pre-merge; desk check on p620 (Post-merge 2) | post-merge |
| O6 Guide, an unverified agent, ai-mirror off, or no or old ai-mirror behave as today: nothing reads the file and never-laxer passes | `python3 tools/test_nixi.py` (step 1 gate cases with the open recorder) and `cd bridge && node --test ./*.test.js` (step 3) | pre-merge |

## Steps

Each heavy step starts by writing its tests. Its red command is that test run **after** the test exists and
**before** the implementation, and it fails on the named assertion.

1. `bin/nixi-watch-attention` (new) and `tools/test_nixi.py` (a new `test_watch_attention_read()` before the
   `__main__` block at `:1177`): the reading half of the helper.
   - **Tests first.** Write `test_watch_attention_read()` before the helper exists. It loads the
     helper from `bin/` with `test_nixi.load()` (`:37`). It covers:
     - **Gate off, with an open recorder.** Each case has a valid ended `watch.json` and a seeded state, and the
       test wraps `os.open` in the loaded module with a recorder. Expected: `off`, exit 0, no open under the
       runtime directory, and state unchanged. The cases:
       - trust `guide`, missing, malformed, or set only in a shared file that local overrides to `guide`;
       - local `trust: null` over shared `"mechanic"` (key presence wins);
       - agent `codex` or `opencode`, via `nixi.json`, via `nixi-shared.json`, or via `defaults/agent`;
       - local `agent` `""` or `null`, shared `"claude"`, and Omarchy default `codex`;
       - empty agent and no Omarchy default;
       - `desktopAgents` set to `[]`, `"ai-mirror"` or `null` locally;
       - a local settings file that is a FIFO with no writer, a device, or a valid file larger than 64 KiB that sets
         `trust: "guide"` while shared says `"mechanic"`. The gate must be off, and must not block.
       - `NIXI_AI_MIRROR_COMMAND` missing or malformed;
       - a fake ai-mirror whose `watch --help` exits 2.
     - **Positive controls.** Trust `mechanic` only in the shared file (a symlink to a regular file, as Home Manager
       writes it), with no local `trust` key: the gate is on, and the recorder sees the `watch.json` open.
       `desktopAgents: []` only in the shared file is ignored, and the gate is still on.
     - **No record and no exception** for each of: a symlinked `watch.json`; a symlinked `ai-mirror` directory; a
       FIFO; a 1 MiB file; a file grown past the cap during the read (a recorder `os.read` that appends to the file
       after the first chunk); invalid JSON; a bad id; an unknown kind or result; `watching` with a non-null
       result; `ended` without `ended_at`; non-numeric times; a missing file.
     - **Markers.** A marker string in `label`, `absent`, `deadline` and an extra unknown key never reaches the
       notify argv or stdout.
     - **Table.** `notification_for` matches the closed table for every kind × result, and `cancelled` gives
       `None`.
   - **Red:** `python3 -I -c 'import sys; sys.path.insert(0,"tools"); import test_nixi as t;
     t.test_watch_attention_read()'` fails with `FileNotFoundError` for `bin/nixi-watch-attention`.
   - **Then implement:**
     - the settings readers;
     - `gate(env) -> bool`, and a `--gate` CLI mode that prints `true`/`false` and reads only settings;
     - `read_watch()`, descriptor-bound;
     - `parse_record`;
     - `notification_for`;
     - the notify argv builder.
   - **Verify:** the red command passes, then `python3 tools/test_nixi.py` prints "all checks passed".

   Deps: none.
   Traps:
   - **Isolation.** Set both `HOME` and `XDG_RUNTIME_DIR` to fresh temp dirs **before** loading the helper. Never
     load it at import time: `nixi_safeio` anchors at `$HOME`, and a test once overwrote live config by importing
     under the real HOME.
   - **Nothing live.** Never touch the live `/run/user/*/ai-mirror`, never run a real ai-mirror, and never drive the
     desktop.
   - **Fakes.** The fake ai-mirror and fake notify are `#!/bin/sh` scripts in the temp dir; `sh` exists in the
     flake check derivation (`flake.nix:58-63`). Pass them through `NIXI_AI_MIRROR_COMMAND` and
     `NIXI_NOTIFY_COMMAND`.
   - **Runtime walk.** `nixi_safeio._dirfd` refuses paths outside `$HOME`, so the runtime walk is the helper's own
     `os.open(..., dir_fd=)` code.
   - **Settings reads** follow links but use `os.open(O_RDONLY|O_NONBLOCK)` plus `fstat`, never a plain `open()`:
     that can block on a FIFO. They never use `_dirfd`, because the shared file is a store symlink. Any
     non-regular target or overflow turns the gate off.
   - **ruff.** The file has no `.py` suffix, and CI's ruff loop names files explicitly (step 5 adds this one). Keep
     it clean under `ruff check --select=F,B,E9,E71,E72`.

   Skills: none.

2. `bin/nixi-watch-attention` and `tools/test_nixi.py` (a new `test_watch_attention_record()` after step 1's
   test): the record, the loop and the commands.
   - **Tests first.** Time is injected through a `now` callable. The concurrency cases use real processes
     (`subprocess`). The cases:
     - each notifying result gives exactly one call, and an id seen only in `last` gives one call;
     - a helper restart gives no second call;
     - two helpers started together on a **seeded** state, then one new result: one call in total;
     - a fresh HOME with an existing ended record and two helpers started together: zero calls (first-run seed);
     - a fresh HOME with no `watch.json`, then a result: one call;
     - **kill before success:** this runs inside a dedicated `python3 -c` harness subprocess that first calls
       `prctl(PR_SET_CHILD_SUBREAPER, 1)` through `ctypes` (Linux only). That way the orphaned fake reparents to the
       harness, and the harness can `waitpid()` it.
       - The harness starts the helper. The fake notify writes its pid to a file, then blocks on a FIFO before it
         records a completed call.
       - The harness waits for the pid, SIGKILLs and reaps the helper, then SIGKILLs and reaps the fake, by pid,
         as its new parent.
       - It starts a new helper and lets that helper's fake complete. It prints the completed-call count, and the
         test expects exactly one;
     - **accepted duplicate window,** in-process: the loaded module's notify succeeds, and its state write is patched
       to raise after the send. A new helper then runs. Exactly 2 completed calls: the documented O2 exception;
     - **lock recovery:** a test-side `python3 -c` subprocess flocks `watch-seen.json.lock`, prints `locked` with
       `flush=True`, then blocks on stdin. It is SIGKILLed and reaped once the test reads that line. The next helper takes the lock and notifies once;
     - a failed notify followed by a success gives one recorded call; three failures give a `diagnostic` and no
       fourth try;
     - an unreadable state file gives a silent seed;
     - `cancelled` gives no call;
     - **stale:**
       - `running` becomes false at `expires_at`, and stays false through the 10 s before the record counts as
         stale, with no call in that window;
       - past `+10`: no call. Its later appearance only in `last`: no call;
       - ended `not_confirmed` at the top level within `+10`: one call;
     - `cancel` spawns exactly `[<fake>, "watch", "cancel"]`;
     - **`exited`:**
       - the candidate turns `cancelled` after T, within 5 s: one closing notice;
       - the candidate is already `cancelled` at T, with `ended_at` = T − 1: one closing notice;
       - a poll sees A `watching`, A is written `cancelled`, the next poll sees A ended, then `exited` arrives within
         3 s of the poll that saw A `watching`: one closing notice;
       - a watch that starts and ends between two polls, then `exited`: no notice (the stated limit);
       - `ended_at` outside [T − 2, T + 5], another id, or nothing running: no notice;
       - a bridge exit with no prior close (the stall path) behaves the same;
     - EOF on stdin exits within 2 s.
   - **Red:** `python3 -I -c 'import sys; sys.path.insert(0,"tools"); import test_nixi as t;
     t.test_watch_attention_record()'` fails on its first assertion, "one call per notifying result". After step 1
     the helper has no record or loop.
   - **Then implement:**
     - the record (`seen`, `stale`, `seeded`) through `nixi_safeio`, with `flock` on the lock;
     - the first-run seed, the stale rule, and notify-then-write with 3 attempts;
     - the 1 s loop with the expiry re-check, and the status lines;
     - `cancel` and `exited`, and exit on EOF.
   - **Verify:** the red command passes, then `python3 tools/test_nixi.py` prints "all checks passed".

   Deps: 1.
   Traps:
   - Step 1's isolation applies.
   - `flock` belongs to one open file description. Take it on the separate lock file, never on the file that
     `_write` replaces.
   - Write the id only after the notify exits 0.
   - The pid file and FIFO barrier are how the kill window is hit deterministically. Do not use `sleep` races.
     Always reap the fake too, or a surviving child can complete a second send. Only a subreaper can reap a killed
     helper's child, so the kill case runs in its own harness subprocess, never in the test process itself.

   Skills: none.

3. The bridge: trust denies, the gate cross-check, and the watch card test. Files: `bridge/trust-policy.js:215-233`,
   `bridge/trust-policy.test.js`, `bridge/testing/never-laxer-cases.js`, `bridge/desktop-tool.test.js:22-25`,
   `bridge/testing/fake-agent.js:192-216`, `bridge/desktop-bridge.test.js`, and `bridge/watch-gate.test.js` (new).
   - **Tests first:**
     - assert the four `watch-seen.json` denies in `trust-policy.test.js`, and add them to the never-laxer
       inventory;
     - add `"watch"` to the not-acting list in `desktop-tool.test.js`;
     - in `desktop-bridge.test.js`, write the card case, which sends the prompt `PLEASE_DESKTOP_WATCH`. It asserts at
       Mechanic that a `mcp__ai-mirror__watch` request reaches the card, waits for its answer (it is not
       auto-allowed), and carries no `desktop` mark. Do **not** add the fixture yet;
     - **`watch-gate.test.js`:** for each fixture, write temp-HOME files (`nixi.json`, `nixi-shared.json` as a
       symlink to a regular file, `defaults/agent`) and set a fake ai-mirror. Fixtures:
       - empty selection; a non-Claude Omarchy default; trust only in the shared file; malformed trust;
       - local `trust: null` over shared `"mechanic"`;
       - local `agent: ""` or `null` over shared `"claude"`;
       - `desktopAgents` only in the shared file;
       - an oversized local file;
       - an adapter-fallback case where `resolveHarness` picks Claude while the helper stays off;
       - every trust, agent and `desktopAgents` combination that never-laxer uses, including `"unknown-agent"`.

       Run `python3 ../bin/nixi-watch-attention --gate`. Compute the expected value as follows:
       - the agent: `resolveHarness({HOME, NIXI_AGENT: selection})`, where a throw means expected `false`;
       - the trust: `resolveTrust("trust" in local ? local.trust : shared.trust)`;
       - the mirror: `resolveDesktopAgents(local.desktopAgents)`;
       - the result: `trustPolicy(...).mcpServers.length > 0`.

       Allowed differences: empty selection with no Omarchy default, and an oversized local file. The helper is
       `false` in both. A missing `python3` **fails** the test.
   - **Red:** `cd bridge && node --test trust-policy.test.js never-laxer.test.js` fails on the missing
     `watch-seen.json` deny. `node --test desktop-bridge.test.js` fails because the fake agent has no `WATCH` kind
     yet, so no watch permission request arrives.
   - **Then implement:**
     - add the four denies next to `always.json`;
     - add the `WATCH` kind to `fake-agent.js`: `mcp__ai-mirror__watch`, `rawInput: {action: "start",
       window_title: "x"}`, requesting permission like `ASK`.
   - **Verify:** `cd bridge && node --test ./*.test.js` passes.

   Deps: 1.
   Traps:
   - Denies only. Never remove or loosen an entry.
   - The never-laxer harness runs with `XDG_RUNTIME_DIR` set and unset (`bridge/never-laxer.test.js:230`). The
     cross-check spawns python with an explicit env: temp HOME, and no real `XDG_RUNTIME_DIR`.
   - `resolveHarness` falls back to the first startable adapter when nothing is set. The test pins `PATH` and the
     adapter env so that fallback is deterministic.

   Skills: none.

4. The card: `Ask.qml` (the settings `FileView`s at `:251-288`, `removeConversation` at `:427`, the `closed`
   wiring at `:468`), `Conversation.qml` (the agent `Process` at `:1184-1190`), and `tools/test_nixi.py`.
   - In `Ask.qml`:
     - add a `Process` running `["nixi-watch-attention"]` with `stdinEnabled` and a `SplitParser` on stdout;
     - add the properties `watchRunning`, `watchKind` and `watchExpiresAt`, which are cleared on `off` and on exit;
     - add `cancelWatch()` and `conversationExited()`, which writes `exited`;
     - (re)start the process from settings `onLoaded` and `onLoadFailed`; back off on an unexpected exit while it
       is on;
     - send `exited` in `removeConversation`.
   - In `Conversation.qml`:
     - add the watching line, with a 30 s `Timer` for the minutes, and a Cancel button, using the existing design
       vocabulary (#223);
     - in the agent `onExited`, call the manager before `if (!root.opened) return`.
   - Add a text assertion to `test_nixi.py`. `Ask.qml` must have:
     - exactly one `"nixi-watch-attention"` literal;
     - `stdinEnabled`;
     - `"exited"` written in both `removeConversation` and `conversationExited`;
     - a restart from `onLoadFailed`.

     `Conversation.qml` must call the manager before the `opened` check in `onExited`, and have a Cancel handler
     that calls `cancelWatch`.
   - **Verify:** `python3 tools/test_nixi.py` passes, and `nix build .#checks.x86_64-linux.qml-syntax` passes (the
     `qmllint` check at `flake.nix:41`). The live render is checked post-merge.

   Deps: none (the protocol is fixed above).
   Traps:
   - `qmllint` checks syntax only, and no CI test runs the watch lifecycle. Keep the logic in the helper and the
     QML thin.
   - Do not preview with GPU Chrome or restart the live shell. A dev probe uses the isolated Quickshell described in
     `docs/testing.md:128-144`, and only with the owner's OK.
   - Leave the `gjs` and `node` `--replace-fail` targets in `Conversation.qml` untouched.

   Skills: none.

5. Packaging: `nix/package.nix` (arguments, `:125-132`, `:212-216`, `:233-235`), `install.py:222`,
   `.github/workflows/ci.yml:158`, and `tools/test_nixi.py`.
   - Add `libnotify` to the arguments.
   - Add `nixi-watch-attention` to the Python loop.
   - Run `wrapProgram $out/bin/nixi-watch-attention` with `--set NIXI_NOTIFY_COMMAND` (a JSON array) and, when
     `aiMirror != null`, `--set NIXI_AI_MIRROR_COMMAND`. Factor the `aiMirror` flag into one `mirrorFlag`, used both
     there and in `adapterFlags`.
   - Add `$out/bin/.nixi-watch-attention-wrapped` to the installCheck `py_compile` list.
   - Add `substituteInPlace $plugin/Ask.qml --replace-fail '"nixi-watch-attention"'
     "\"$out/bin/nixi-watch-attention\""`.
   - Add the helper to `install_core`'s bin tuple and to the ruff copy loop.
   - Add a packaging assertion to `test_nixi.py`: the helper is in package.nix's Python loop, its installCheck list,
     install.py's tuple and ci.yml's ruff loop.
   - **Verify:**
     - `nix build .#nixi`;
     - then `grep -F "\"$(readlink -f result)/bin/nixi-watch-attention\"" result/share/omarchy/plugins/*/Ask.qml`
       matches;
     - then make one probe HOME: `h=$(mktemp -d)`, with `$h/.config/omarchy/nixi.json` =
       `{"trust":"mechanic","agent":"claude"}`;
     - `env -i HOME=$h XDG_RUNTIME_DIR=$(mktemp -d) result/bin/nixi-watch-attention --gate` prints `false`. Only the
       missing mirror makes it false;
     - then `nix build --impure --expr -o result-mirror` builds the package with `aiMirror` set to a fake derivation
       whose `bin/ai-mirror` answers `watch --help` with exit 0. The identical call against `result-mirror`, with the
       same `$h`, prints `true`;
     - then `nix flake check`.

   Deps: 1, 4 (`--replace-fail` needs the literal that step 4 adds to `Ask.qml`).
   Traps:
   - `wrapProgram` renames the script to `.nixi-watch-attention-wrapped` in `$out/bin`. `sys.path[0]` is still
     `$out/bin`, so `nixi_safeio` imports, as it does for `nixi-context`.
   - Run the shebang substitution before `wrapProgram`.
   - The Home Manager check (`flake.nix:181-211`) has no ai-mirror package, so it builds only the no-mirror wrapper
     branch. The fake-mirror build above covers the other branch.
   - Do not deploy. Building here is fine. Switching or deploying needs the owner.

   Skills: nix-language.

6. The brief and README: `share/CLAUDE.md` and `share/AGENTS.md` (a new paragraph after the last section of each),
   `README.md:303`, and `tools/test_nixi.py`.
   - Add the brief text from Decisions to both files, identically.
   - Add the README paragraph.
   - Add a `test_nixi.py` text check. Both briefs must contain `mcp__ai-mirror__watch`, `action: start`, "one
     predicate", "1800", the stop instruction (Cancel and kill switch) and the no-retry rule. The README must contain
     "Watching for something", "30 minutes", "Cancel" and "Guide".
   - **Verify:** `python3 tools/test_nixi.py` passes.

   Deps: none.
   Traps:
   - `share/CLAUDE.md` and `share/AGENTS.md` are kept identical where they overlap. Edit both the same way.

   Skills: none.

## Post-merge

1. Bump nixi-nixarchy in nixos_config, and deploy to p620 only with the owner's OK, from a clean worktree, keeping
   the uncommitted theme file. Restart the shell (`omarchy-restart-shell`), also with the owner's OK.
2. Desk check on p620, with the owner present:
   - At Mechanic, ask "tell me when a window titled Scratch appears" and approve the card. The reply names the
     predicate, the timeout in effect and how to stop it. The card shows the watching line.
   - Open a window titled Scratch. One "condition met" notification appears, and the line disappears.
   - Start another watch and press Cancel. The line disappears, `ai-mirror watch status` shows `cancelled`, and no
     notification appears.
   - Start one and press the kill switch. Same result.
   - Start one and close the conversation. One closing notice appears.
   - Switch to Guide. No line and no notifications.
3. Post the O1 and O5 lines on #266, ticked with what was seen. Snowflake#225 then takes the companion half.

## Tests

- `python3 tools/test_nixi.py` prints "all checks passed", including `test_watch_attention_read` and
  `test_watch_attention_record`.
- `cd bridge && npm ci && node --test ./*.test.js` passes, including `watch-gate.test.js`, the WATCH card case and
  never-laxer.
- `nix build .#nixi`, the fake-mirror build in step 5, and `nix flake check` succeed.

## Rollback

- Revert the PR. The helper only reads ai-mirror's file and writes `~/.local/state/nixi/watch-seen.json`, which can
  be deleted. Nothing in ai-mirror or in the bridge's policy changes, except the added denies.
- Without a revert: set `desktopAgents` to `[]` in `~/.config/omarchy/nixi.json`. The gate turns off, and nothing
  reads the file.

## Deviations
- Step 1: `start()` (the gate plus the first read) and `status()` (the stdout status line) land here, because step 1's marker test checks stdout; with the gate on, `main([])` reads once and exits until step 2 adds the loop. The test adds cases beyond the list (runtime dir not 0700, a world-writable ai-mirror dir, a too-long id, an unknown agent, an Omarchy default of claude). A malformed `NIXI_NOTIFY_COMMAND` falls back to `notify-send`, as an unset one does.
- Step 2: `start()` from step 1 is removed (with the loop only tests would use it); step 1's positive controls now run `gate()` and a real `Tracker.poll()`, with `NIXI_NOTIFY_COMMAND` set to a fake that exits 0. `run()`, `Tracker`, `load_state` and `save_state` are the interface; tests inject `now` and `notify`. Diagnostics are fixed strings (could not be sent / saved / locked; folder not usable), the last three once per process; an unusable state folder sends nothing. The closing notice retries within its window under the same 3-attempt limit. Notify and cancel calls time out after 10 s.
- Step 3: `trust-policy.js` also denies OpenCode edits of `*nixi/watch-seen.json` and `*nixi/watch-seen.json.*`, the same pair `always.json` has, because `opencodePathDenies` drops the `//**` spellings and never-laxer's OpenCode edit floor requires the record denied under a non-default XDG_STATE_HOME; it only adds denies. watch-gate's mirror is always watch-capable (the old-mirror case is step 1's). The `watch` not-acting entry and watch-gate.test.js already passed on 2b129d0, since the gate logic is step 1's; the step's red covers trust/never-laxer and desktop-bridge as the plan names them. `bridge/node_modules` was installed with `npm ci` for the tests and is not committed.
- Step 4: `removeConversation` calls `conversationExited()` instead of writing `"exited"` again, so a closing card usually sends `exited` twice; step 2 shows a second one adds nothing. The card uses its existing Text and `Button` styles (the plan's "#223 design vocabulary" is the snowflake repo's). The card reaches the manager through a `watchManager` property set in `createConversation`, not a signal. Any settings reload restarts the helper, including the card's own saves; a restart in the 5 s after a close can drop that one closing notice. Accepted: the record prevents repeats, and the notice is best effort under O5's stated limits.
- Step 5: `adapterFlags` uses `lib.optional (aiMirror != null) mirrorFlag` (no empty element), so the test expects `${mirrorFlag}` only in the helper's wrapProgram line.
- Codex diff review r1 fixes (steps 1-4 code):
  - Settings are parsed as the bridge parses them: bad UTF-8 becomes U+FFFD, and NaN or Infinity is invalid JSON (counts as `{}`). A UTF-8 BOM on a settings file turns the gate off, because QML's text decoding and Node's may disagree. A parser `RecursionError` on a settings file turns the gate off too.
  - A non-string, truthy `agent` turns the gate off, because Ask.qml would pass its text (`"true"`), which `resolveHarness` rejects. Falsy values still mean "no choice".
  - The settings half of the gate (`settings_gate`) is re-checked before every poll, and the helper prints `off` and exits when it closes. Ask.qml also watches `~/.config/omarchy/defaults/agent` with a FileView that restarts the helper. Both catch a change of the Omarchy default agent, which no Nixi settings event announces.
  - Observed records stay held until settled, so a failed send is retried even after `last` moves on.
  - A send that succeeded but whose record write failed is recorded on the next poll and never resent by that process.
  - The attempt count is kept in the record (`tries`, counted before each send), so 3 attempts hold across helpers and restarts.
  - The first run also records a watch already past its grace as stale.
  - `RecursionError` from parsing watch.json or the record means no record. A time too large for a float is invalid.
  - The notifier gets `PR_SET_PDEATHSIG(SIGKILL)`, so it cannot outlive a killed helper. Step 2's kill test now kills only the helper; its harness requires the orphaned notifier to die and the count to stay 1.
  - Step 2's disk-full test now covers a transient write failure, and expects 1 send, not 2.
  - `trust-policy.js` also denies `~/.local/state/nixi/.watch-seen.json.*` and `//**/nixi/.watch-seen.json.*`, plus the OpenCode key `*nixi/.watch-seen.json.*`. These cover nixi_safeio's temp name, `.watch-seen.json.<hex>.tmp`, and only add denies.
  - Residual, not covered by O2's wording: if the record write keeps failing until the helper restarts, the replacement repeats that one notification (see the r1 F5 triage).
- Codex diff review r2 fixes (steps 1-4 code):
  - The helper re-checks the settings gate before it acts on a command from stdin, not only before a poll.
  - Settings numbers parse as doubles, as in JavaScript, so an integer past Python's digit limit no longer drops the file.
  - The agent selection is turned into JavaScript's `String(...)` text (`_js_text`): `["claude"]` is `claude`, and `[]` or `[null]` is empty, which means the default.
  - An attempt is made only after its count is written to the record. When that write fails, the record stays held and nothing is sent. A count already at 3 gives up with the diagnostic and does not send.
  - A sent id whose record write failed is retried even when it is already known, which covers the closing notice's cancelled record.
  - A refused `prctl` stops the notifier before exec.
  - A result whose send failed is retried only by the helper that saw it. If that helper restarts before the retry and the file has moved on, the replacement cannot rebuild the notification. On its first poll it emits "a watch notification could not be sent" for each such `tries` id (neither seen nor in the file) and records it as seen, so a failed send is never silently dropped (r2 F5).
- Codex diff review r3 fixes (steps 1-4 code):
  - The agent, the Omarchy default and the mirror command are trimmed with JavaScript's `trim()` set (`JS_SPACE`), not Python's `strip()`, which also drops U+0085 and U+001C-U+001F.
  - `_js_text` stops at 32 levels of nesting and turns the gate off, instead of running out of stack.
  - The gate is re-checked before each command in a read, not once per read.
  - The startup cleanup emits one diagnostic per lost id. When its write fails, the helper stays unseeded and retries the write on the next poll without repeating the diagnostic.
  - A reservation whose write failed is undone in memory, so a later write in the same poll cannot record an attempt that was never made.
  - Accepted, not changed: the startup cleanup assumes one helper per shell, as Ask.qml runs it. A second helper started while the first still holds a failed send can settle that id early, and then that notification gets the diagnostic instead of its remaining attempts (r3 F3).

## Evidence
- 1: `python3 -B tools/test_nixi.py` → all checks passed (the watch helper's gate and reading case ok)
- 1 red: `python3 -I -B -c 'import sys; sys.path.insert(0,"tools"); import test_nixi as t; t.test_watch_attention_read()'` with the step's test and no helper → FileNotFoundError: bin/nixi-watch-attention
- 2: `python3 -B tools/test_nixi.py` → all checks passed (the record, seed, restart, two-helper, kill, lock-recovery, stale and closing-notice case ok)
- 2 red: `python3 -I -B -c '...; t.test_watch_attention_record()'` on 8c5bfb7 with step 2's test file → AssertionError: one call per notifying result: [] after confirmed
- 3: `cd bridge && node --test ./*.test.js` → tests 396, pass 396, fail 0
- 3 red: `node --test trust-policy.test.js never-laxer.test.js desktop-bridge.test.js` on 2b129d0 with step 3's test files → AssertionError: missing inventory line: claude guide askBeforeReading=false deny / Write(~/.local/state/nixi/watch-seen.json)
- 4: `python3 -B tools/test_nixi.py` → all checks passed; `nix build path:$PWD#checks.x86_64-linux.qml-syntax` → exit 0
- 4 red: `python3 -I -B -c '...; t.test_watch_attention_card()'` on d758970 with step 4's test → AssertionError: exactly one helper literal (package.nix pins it)
- 5: `nix build path:$PWD#nixi` on p620 → the built Ask.qml runs `<out>/bin/nixi-watch-attention`; `env -i HOME=<mechanic+claude> XDG_RUNTIME_DIR=<0700> result/bin/nixi-watch-attention --gate` → false, and the same against the aiMirror override → true; `python3 -B tools/test_nixi.py` → all checks passed
- 5 red: `python3 -I -B -c '...; t.test_watch_attention_packaged()'` on 7cfae07 with step 5's test → AssertionError: the helper is not in package.nix's Python loop
- 6: `python3 -B tools/test_nixi.py` → all checks passed (the briefs and README text case ok)
- O2: `python3 -B tools/test_nixi.py` → all checks passed: once per id across restarts, two helpers, the kill harness and lock recovery; up to 3 attempts (2b129d0)
- O3: `python3 -B tools/test_nixi.py` → all checks passed: markers in label, absent, deadline and extra keys never reach the notify argv or stdout; the closed kind x result table (8c5bfb7)
- O4: `python3 -B tools/test_nixi.py` → all checks passed: stale records silent; missing, symlinked, FIFO, oversized, growing and invalid watch.json give no record and no exception (8c5bfb7, 2b129d0)
- O6: `cd bridge && node --test ./*.test.js` → 396 pass, 0 fail, never-laxer and watch-gate included; the helper's gate stays off with no runtime-dir open in 25 cases (d758970, 8c5bfb7)

## Review triage

- codex-spec r1: 7 findings
- codex-spec r1 F1 [blocker] the gate cannot tell an ai-mirror build without watch; one shell-wide agent; no re-check on settings load failure => fixed (553c3a9)
- codex-spec r1 F2 [blocker] marking an expired watching id as seen loses a genuine timeout written within ai-mirror's 5 s grace => fixed (553c3a9)
- codex-spec r1 F3 [blocker] a start request and a matching kind do not prove ownership; the closing notice could suppress another agent's result; onExited returns early on a closed card => fixed (553c3a9)
- codex-spec r1 F4 O2 promised more than the file interface supports; write-before-send; first-run seed and lock recovery undefined => fixed (553c3a9)
- codex-spec r1 F5 statSync follows symlinks, O_NOFOLLOW covers only the last component, no read cap, no phase-dependent validation => fixed (553c3a9)
- codex-spec r1 F6 Ask.qml has no bridgeScript and the package pins node only in Conversation.qml and MenuSearch.qml => fixed (553c3a9)
- codex-spec r1 F7 the brief omitted how to stop; "seen" misdescribes an absent watch => fixed (553c3a9)
- codex r1: 9 findings
- codex r1 F1 [blocker] the gate's empty-agent and trust resolution differ from the bridge's (Omarchy default, adapter fallback, shared trust); the cross-check passes resolved values => fixed (c96308e)
- codex r1 F2 [blocker] notify-then-write cannot give "never more than one" after a kill, and a fresh-HOME concurrency case must give zero calls => fixed (c96308e)
- codex r1 F3 [blocker] ai-mirror can write cancelled before exited arrives, so the closing notice misses an ordinary close => fixed (c96308e)
- codex r1 F4 the O6 check cannot detect a forbidden read; the cross-check skip lets CI pass without it => fixed (c96308e)
- codex r1 F5 the fake agent has no watch permission fixture, and desktop-tool.test.js omits watch => fixed (c96308e)
- codex r1 F6 spec fixtures missing: markers in every unread field, growth during the read, running false at expiry => fixed (c96308e)
- codex r1 F7 packaging checks miss the wrapped py_compile, the mirror wrapper branch and an exact pin; steps 4 and 5 in the wrong order => fixed (c96308e)
- codex r1 F8 both heavy red commands fail with AttributeError, not the missing behaviour => fixed (c96308e)
- codex r1 F9 the QML trap was wrong (qmllint runs); the countdown, the O5 desk check and the step 6 check were too weak => fixed (c96308e)
- codex r2: 7 findings
- codex r2 F1 [blocker] trust used local ?? shared; the bridge merges {...shared, ...local}, so a present local null wins and gives Guide; desktopAgents is local-only => fixed (c96308e)
- codex r2 F2 [blocker] dropping an oversized settings file as {} can widen the gate, and a plain open() can block on a FIFO => fixed (c96308e)
- codex r2 F3 [blocker] the kill test leaves the blocked fake notify alive, so the replacement can send twice; the duplicate window and lock recovery need their own synchronised tests => fixed (c96308e)
- codex r2 F4 [blocker] an intervening poll that sees the watch ended before exited arrives leaves no candidate => fixed (c96308e)
- codex r2 F5 a local empty or null agent hides the shared one; a resolveHarness throw for an unknown agent needs a defined expected value => fixed (c96308e)
- codex r2 F6 O2 still promised a notification for every observed ended record, despite seeding, cancelled and send failures => fixed (c96308e)
- codex r2 F7 step 3 added the WATCH fixture before its red run; step 5's no-mirror probe was false for the wrong reason => fixed (c96308e)
- codex r3: 1 finding
- codex r3 F1 [blocker] the test cannot waitpid() the killed helper's orphaned fake notify; needs a child subreaper harness, and the lock holder must flush "locked" => fixed (c96308e)
- codex-diff r1: 11 findings
- codex-diff r1 F1 [blocker] the gate parses settings with other JSON rules than the bridge (BOM, NaN) => fixed (9cb26c2)
- codex-diff r1 F2 [blocker] a truthy non-string agent falls back to the default instead of closing the gate => fixed (9cb26c2)
- codex-diff r1 F3 a changed Omarchy default agent never rechecks the gate => fixed (9cb26c2)
- codex-diff r1 F4 an observed result is lost if last changes before its retry => fixed (9cb26c2)
- codex-diff r1 F5 a successful send is marked known even when its write fails => fixed (9cb26c2)
- codex-diff r1 F6 the notifier survives a killed helper => fixed (9cb26c2)
- codex-diff r1 F7 the attempt budget resets on restart => fixed (9cb26c2)
- codex-diff r1 F8 the first run does not seed stale watches => fixed (9cb26c2)
- codex-diff r1 F9 deep JSON raises RecursionError on older Pythons => fixed (9cb26c2)
- codex-diff r1 F10 a huge integer time raises OverflowError => fixed (9cb26c2)
- codex-diff r1 F11 the hidden temp file of the record is not denied => fixed (9cb26c2)
- codex-diff r2: 8 findings
- codex-diff r2 F1 cancel reaches the mirror before the gate is rechecked => fixed (55abf96)
- codex-diff r2 F2 [blocker] a huge integer drops the local file and widens the gate => fixed (55abf96)
- codex-diff r2 F3 failed sends repeat when the attempt count cannot be written => fixed (55abf96)
- codex-diff r2 F4 a stored count of 3 sends a fourth time => fixed (55abf96)
- codex-diff r2 F5 a half-tried result is lost when the helper restarts before its retry => fixed (55abf96)
- codex-diff r2 F6 the closing notice never retries a failed record write => fixed (55abf96)
- codex-diff r2 F7 list-valued agents are rejected though Ask.qml reads them => fixed (55abf96)
- codex-diff r2 F8 a failed PR_SET_PDEATHSIG is ignored => fixed (55abf96)
- codex-diff r3: 7 findings
- codex-diff r3 F1 [blocker] Python strip() removes characters JavaScript trim() keeps, so the gate was wider than the bridge's => fixed (5cc9864)
- codex-diff r3 F2 the gate was checked once per read, not before each command => fixed (5cc9864)
- codex-diff r3 F3 startup cleanup can settle an id a second live helper still holds => rejected: needs two helpers at once; Ask.qml runs one per shell, recorded in Deviations
- codex-diff r3 F4 a failed reservation write left its increment for the next id's write => fixed (5cc9864)
- codex-diff r3 F5 a failed startup cleanup write was never retried => fixed (5cc9864)
- codex-diff r3 F6 deeply nested agent lists raised RecursionError out of the gate => fixed (5cc9864)
- codex-diff r3 F7 one diagnostic for several lost ids => fixed (5cc9864)
