---
status: draft
issue: 248
spec: spec/2026-12-16-248-remember-in-nixi-mode.md
coders:
  1: agy     # independent: learned.js normalisation, write queue, boolean return, and learned.test.js pass on their own; owner asked for Codex and agy in parallel
  2: codex   # independent once step 1 lands: bridge.js remember dispatch and remember.test.js pass on their own; protocol dispatch → Codex
tiers:
  1: "heavy — adds concurrency serialisation (promise queue) and preserves 0700/0600, symlink-safety, and atomic-write security invariants in bridge/learned.js"
  2: "standard — new remember message branch in bridge/bridge.js beside always (before codexRefused), with bridge integration tests"
reviewers:
  - codex (plan)    # agent-team plan reviewer: step 1 is heavy, step 2 is standard
  - claude (diff)   # agent-team diff reviewer: Codex and agy implement, so a fresh Claude reviews the diff
files:
  - plan/2026-12-16-248-remember-in-nixi-mode.md
  - bridge/learned.js
  - bridge/bridge.js
  - bridge/learned.test.js
  - bridge/remember.test.js
dependencies: []
---

# Plan: "Remember that…" works in Nixi mode

**Scope note (multi-repo split):** This plan covers only the `nixi-nixarchy` bridge side (`bridge/learned.js`,
`bridge/bridge.js`, and their Node tests). The companion side in `nixoarchy-snowflake` (`app/server.py` `bridge_remember`
+ `/api/memory` bridged handling, and `app/static/index.html` removing `!info.bridge` on `MEM_ADD`) is tracked in
`## Post-merge` as a follow-up PR in `nixoarchy-snowflake`. Splitting by repo keeps `files:` valid for single-repo CI
and respects the deploy ordering constraint: `nixi-nixarchy` must land first because an older `bridge.js` ignores
`remember` and times out after 10 s, whereas a bridge that understands `remember` is backwards-compatible.

The approved spec (bridge side), made self-contained:

- **`bridge/learned.js` (`learned.js:15-19, 72-88`):**
  - Normalise every fact inside `appendLearned`: collapse whitespace and newlines to single spaces, trim, cut to
    `MAX_FACT` (300 chars), drop empty facts.
  - Serialise writes through a module-level promise queue (like `settingsQueue` in `bridge/bridge.js:223-252`) so
    concurrent writes never race on read-modify-write.
  - Return `true` when written, and `false` when nothing was written (empty after normalising, or `LEARNED.md` is a
    symlink at `learned.js:77`). `finishLearned` (`bridge.js:747`) ignores the return value.
  - Keep all existing guarantees: `mkdir(..., 0o700)`, `lstat` symlink check, `MAX_FILE`/`KEEP_TAIL` bounding,
    `writeFile(..., { mode: 0o600, flag: "wx" })`, atomic `rename`.
- **`bridge/bridge.js` (`bridge.js:1001-1098`):**
  - Add `message.type === "remember"` in `input.on("line", ...)` beside `always` (`bridge.js:1010`) and before
    `if (codexRefused)`, so it works at Guide, at Mechanic, under `codexRefused`, and with no running turn or ACP session.
  - Call `appendLearned([String(message.text || "")], learnedDir)`.
  - Reply `ack("remember", true)` when written, or `ack("remember", false, { message })` when not written or on error
    (`bridge.js:901-903`).
  - Leave `finishLearned()` (`bridge.js:735-755`) and its `effectiveTrust() === "guide"` guard unchanged so the agent's
    own `LEARNED:` lines stay blocked at Guide.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 In Nixi mode, "Remember that…" adds the fact to `LEARNED.md` and Nixi confirms he will remember it | `bridge/remember.test.js` (Guide, Mechanic, `codexRefused` → ack + `LEARNED.md`); companion `/api/memory` PR + desk check on p620 | post-merge |
| O2 A fact saved this way is available to later Nixi chats, the way `LEARNED.md` facts are today | desk check on p620 after both repos deploy: new Nixi chat recalls the saved fact | post-merge |
| O3 Questions still go to the agent as questions ("remember what…", or anything ending in `?`) | follow-up `nixoarchy-snowflake` PR page test + desk check on p620 | post-merge |
| O4 A saved fact keeps `learned.js`'s guarantees: bounded size, 0700/0600 modes, symlink-safe, atomic writes | `bridge/learned.test.js` (`node --test ./learned.test.js`) including concurrency, flattening, 300-char cap, symlink `false`, and existing Guide `LEARNED:` guard | pre-merge |

## Steps

1. Harden and serialise `appendLearned` (`bridge/learned.js`, `bridge/learned.test.js`):
   - Write failing tests first (show them red) in `bridge/learned.test.js`:
     - Returns `true` when written; returns `false` on empty/whitespace-only facts and on a symlinked `LEARNED.md`.
     - Flattens newlines and repeated whitespace to single spaces, trims, and cuts to 300 chars.
     - Enforces `0o700` directory mode and `0o600` file mode, `MAX_FILE` truncation to `KEEP_TAIL`, and leaves no `.tmp` file.
     - Concurrent `Promise.all([appendLearned(["a"], dir), appendLearned(["b"], dir)])` keeps both entries without losing either write.
   - `bridge/learned.js:72-88`: normalise facts (collapse whitespace/newlines, trim, slice to `MAX_FACT`, filter empty),
     chain each write onto a module-level promise queue (recovering on rejection so the queue never wedges), and return
     `true` on write or `false` on empty/symlink.
   - Verify by `nix shell --inputs-from . nixpkgs#nodejs -c bash -c 'cd bridge && node --test ./learned.test.js'`.
   Deps: none
   Traps:
   - Keep the promise queue recovering on error (`queue = next.catch(() => {})`) so one failed write never blocks future writes.
   - Preserve `mkdir(..., { recursive: true, mode: 0o700 })`, `lstat` symlink check, `flag: "wx"`, `mode: 0o600`, and `rename`.
   Skills: none

2. Bridge `remember` message dispatch (`bridge/bridge.js`, `bridge/remember.test.js`):
   - Write `bridge/remember.test.js` first (show it red), using `runBridge` from `./testing/run-bridge.js`:
     - Send `{"type":"remember","text":"I use Thunderbird"}` at Guide, at Mechanic, and under `codexRefused` → expect
       `{ type: "ack", of: "remember", ok: true }` and the bullet in `LEARNED.md`.
     - Send empty/whitespace text → expect `{ type: "ack", of: "remember", ok: false, message: ... }` and no write.
     - Confirm existing Guide `LEARNED:` test in `bridge/learned.test.js` still blocks agent `LEARNED:` lines at Guide.
   - `bridge/bridge.js:1010`: add `if (message.type === "remember")` beside `always` and before `if (codexRefused)`,
     calling `appendLearned([String(message.text || "")], learnedDir)` and answering `ack("remember", true)` or
     `ack("remember", false, { message })`.
   - Verify by `nix shell --inputs-from . nixpkgs#nodejs -c bash -c 'cd bridge && node --test ./remember.test.js ./learned.test.js'`.
   Deps: 1
   Traps:
   - Must sit before `if (codexRefused)` (`bridge.js:1011`) so it works without a running turn or ACP session.
   - Do not weaken `finishLearned()` (`bridge.js:745`): agent `LEARNED:` lines stay blocked at Guide.
   Skills: none

## Post-merge

1. Follow-up PR in `nixoarchy-snowflake` (its own issue/plan) implementing sections 3–4 of the spec:
   - `app/server.py`: add `bridge_remember(text)` beside `bridge_trust` (`11088-11111`, 10 s `threading.Timer(10, p.kill)`),
     and in `/api/memory` (`12478-12489`) when `BRIDGED`: handle `op == "add"` (400 on empty, non-blocking `ST.lock` →
     409 `"still working on the last one"`, else `bridge_remember`, never touching `memory.json`), and return 403
     `"off in nixi mode"` for `del`/`clear`/`list`; leave non-bridged `/api/memory` unchanged.
   - `app/static/index.html:4855-4864`: remove `!info.bridge` from `MEM_ADD` (keeping `!question`, `MEM_DEL` `!info.bridge`,
     and `MEM_SHOW` unchanged); update `info.memory_count` only when `Array.isArray(r.items)`; on `r.error`, say `r.error`
     with `poke('sad', 1300)`.
   - Python test (`nixi_env`) for bridged `/api/memory` + page test verifying `"Remember what I use?"` and
     `"Remember that I use Thunderbird?"` go to `/api/ask`, never `/api/memory` (**O3**).
2. In `nixos_config`: bump `nixi` (`nixi-nixarchy`) first (or together with `nixi-companion` once the snowflake PR merges), open PR, wait for CI, merge.
3. Deploy p620 from a clean worktree (copy the uncommitted `~/.config/nixos` `nixarchy-theme.nix` in). Announce on the agent bus before and after.
4. Desk checks on p620:
   - **O1:** in Nixi mode (Guide and Mechanic), say `"Remember that I use Thunderbird"`; confirm Nixi says he will remember it and `LEARNED.md` gains the bullet.
   - **O2:** in a new Nixi chat, ask `"What mail client do I use?"`; confirm he answers Thunderbird.
   - **O3:** ask `"Remember what I use?"`; confirm it goes to the agent as a question, not `/api/memory`.
5. Tick O1, O2, and O3 on #248's issue checklist and close #248. razer follows via p620; p510 needs the owner's OK.

## Tests

- `nix shell --inputs-from . nixpkgs#nodejs -c bash -c 'cd bridge && npm ci --no-audit --no-fund && node --test ./*.test.js'`
- `nix flake check --print-build-logs`

## Rollback

- Revert the merge commit in `nixi-nixarchy` (and the follow-up PR in `nixoarchy-snowflake`, if merged).
- Revert the `nixi` (and `nixi-companion`) bumps in `nixos_config`.

## Deviations

None yet.

## Evidence

## Review triage
