---
status: approved
issue: 249
spec: spec/2026-12-18-249-desktop-agent-setting.md
coders:
  1: codex   # owner asked for Codex and agy (2026-12-18); another provider named
  2: codex   # same; continues step 1's session (Deps: 1)
  3: agy     # owner asked for Codex and agy; docs only, independent once step 2 is done
tiers:
  1: "heavy — security gate: which desktop-control servers a session gets; must never widen"
  2: "heavy — settings-file follow and a new bridge message on the trust path; concurrency with mergeSettings"
  3: "light — option description and README text only"
reviewers:
  - codex (plan)    # agent-team default plan reviewer
  - claude (diff)   # agent-team diff reviewer: Codex and agy implement, so a third provider reviews
files:
  - plan/2026-12-18-249-desktop-agent-setting.md
  - bridge/trust-policy.js
  - bridge/trust-policy.test.js
  - bridge/testing/never-laxer-cases.js
  - bridge/never-laxer.test.js        # only if a new case shape needs the harness to pass `enabled`
  - bridge/harness-policy.js
  - bridge/bridge.js
  - bridge/desktop-agents.test.js     # new
  - nix/hm-module.nix                 # aiMirror.package description only
  - README.md
dependencies: []
---

# Plan: choose the desktop agent: ai-mirror, Omarchy, both or neither (bridge half)

The approved spec's decisions are summarised below, so this plan can be followed without opening the intent or the
spec. The companion half is a separate plan in nixoarchy-snowflake (linked issue). It depends on the message and
event shapes defined here.

**Decisions**

- **The choice.** It lives in `~/.config/omarchy/nixi.json` under the key `desktopAgents`, and only the bridge
  writes it, through `mergeSettings`. `nixi-shared.json` never carries it: `sharedSettings()` stays limited to
  `trust` and `permissionMode`.
- **The enum.** `DESKTOP_AGENTS = ["ai-mirror", "omarchy"]`, exported from `bridge/trust-policy.js`.
- **Resolving a stored value.** `resolveDesktopAgents(value)`:
  - `undefined` (key absent) → `["ai-mirror"]`, which is today's behaviour;
  - an array → its known names, deduplicated, in enum order;
  - anything else → `[]`.
- **The gate.** `trustPolicy(agent, trust, permissionMode, aiMirror = null, enabled = ["ai-mirror"])` attaches
  ai-mirror only when it is pinned, the agent is in `MCP_CAPABLE_AGENTS`, trust is not Guide, **and**
  `Array.isArray(enabled) && enabled.includes("ai-mirror")`.
  - Only an omitted argument gets the default. A string, `null` or an object means no server; a bare `includes`
    would match the string `"ai-mirror"` and throw on `null` (codex r1 F2).
  - `enabled` can only remove servers.
- **One policy for each session** (codex r1 F5). `newSession` (`bridge.js:696`) and the `attachedMcpServers`
  bookkeeping (`:722`) both called `currentPolicy()`, with an await between them. Take one snapshot before the call
  and derive both from it, so a settings change during startup cannot make them disagree.
- **When it applies.** From the next session; the MCP servers are fixed at `newSession`. A running session keeps
  its servers.
- **Installed names.** `installedDesktopAgents(env)` in `harness-policy.js` returns `["ai-mirror"]` when
  `resolveAiMirror(env)` is non-null, else `[]`. Only names leave the bridge, never a command or path. `omarchy` is
  never installed in this item; A3 (#250) adds it.
- **Events.** `ready` and `settings` carry `desktopAgents: { installed, enabled }`. `enabled` is the resolved list,
  narrowed to installed names.
- **The message.** `{ type: "desktopAgents", enabled: [...] }`:
  1. If `enabled` is not an array, ack `false` with a message and write nothing. The spec's absent-key default is
     for a **stored** key only, never for a message, so `{type:"desktopAgents"}` cannot turn a saved `[]` back on.
     This tightens the spec's wording, as codex r1 F1 found.

     Otherwise resolve the value, then keep only installed names. Bump `stdinSwitching` and `followGen` on receipt,
     as the trust handler does (`bridge.js:1082-1083`), and settle them when the write succeeds or fails. The file
     follow rechecks freshness before it applies a followed list (codex r1 F4).
  2. `mergeSettings({ desktopAgents })`.
  3. `ack("desktopAgents", true, { desktopAgents })`.
  4. Emit `settings`.
  5. If a session is open and the list changed, emit the diagnostic "Desktop agent changes apply to your next
     conversation."

  In the Codex Guide-refused path it acks without a change.
- **Accepted risk: two bridge processes** (codex r1 F3). `mergeSettings` queues writes for one process only
  (`bridge.js:222-250`). Another bridge, such as the card's, that reads and writes `nixi.json` at the same moment can
  lose a write. The same is already true of `trust` today.
  - The loss is visible: the file follow emits `settings`, and the companion shows the bridge's value, never its own
    request.
  - A cross-process lock is out of scope.
- **Out of scope.** A Home Manager file of names; a Nix option for Omarchy (A3); detaching ai-mirror from a running
  session (A4).

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 the Home Manager module declares which desktop agents are installed and the companion receives only their names | bridge/desktop-agents.test.js: ready carries installed names and the pinned path appears nowhere in the output; Omarchy half under A3 (#250) | pre-merge |
| O2 Settings shows one switch per installed backend and the choice survives a restart | companion plan's tests (snowflake); desk check on p620 after deploy | post-merge |
| O3 with ai-mirror switched off a new Mechanic session gets no ai-mirror tools | trust-policy.test.js enabled cases; desktop-agents.test.js message then new session attaches nothing | pre-merge |
| O4 no setting can widen what is attached | never-laxer cases for enabled values; resolveDesktopAgents unit tests | pre-merge |
| O5 with nothing installed Nixi builds and behaves as today | nix flake check; full bridge suite unchanged; trustPolicy with no enabled argument gives today's result | pre-merge |

## Steps

1. `bridge/trust-policy.js:143` (beside `MCP_CAPABLE_AGENTS`): export `DESKTOP_AGENTS` and
   `resolveDesktopAgents`. Then at `:328-336`, add the `enabled` argument to `trustPolicy` and the
   `enabled.includes("ai-mirror")` condition. Tests:
   - `bridge/trust-policy.test.js`:
     - `resolveDesktopAgents` for absent, `[]`, `["ai-mirror"]`, `["omarchy"]`,
       `["bogus","ai-mirror","ai-mirror"]`, `["bogus"]`, `"ai-mirror"`, `null` and `{}`;
     - `trustPolicy` at Mechanic for Claude: `[]`, `"ai-mirror"` (a string), `null`, `{}` and `["bogus"]` each
       give no servers; `["ai-mirror"]` and no argument both give today's server;
     - Guide with `["ai-mirror"]` gives none.
   - `bridge/testing/never-laxer-cases.js`: cases with each of those `enabled` values, as a fifth input (the harness
     spreads `...inputs` at `never-laxer.test.js:294`), at both trust levels, for each agent in its inventory.
     Register every new case in the inventory (`:123-125` checks both directions). The harness itself needs no
     change.

   → verify by `(cd bridge && node --test trust-policy.test.js never-laxer.test.js)`.
   Red first: the new `trust-policy.test.js` cases fail before the code change.
   Deps: none
   Traps:
   - `never-laxer.test.js` pins the existing outputs. Add cases; never edit a pinned expectation to make a test
     pass.
   - Keep the default argument, so every existing caller is unchanged.
   Skills: none

2. The bridge wiring, in `bridge/harness-policy.js` and `bridge/bridge.js`:
   - `bridge/harness-policy.js:138`: add `installedDesktopAgents(env = process.env)`.
   - `bridge/bridge.js`:
     - Keep a `desktopAgents` variable. Set it in `loadSettings()` (`:111-120`) from the local file only, via
       `resolveDesktopAgents`, and refresh it in the file follow (`:122-219`). Include it in the `before`/after
       comparison that decides whether to emit `settings`.
     - Pass it in `currentPolicy()` (`:268-269`). In session creation (`:692-722`), call `currentPolicy()` once
       and use that snapshot for both `newSession`'s `mcpServers` and `attachedMcpServers`.
     - In the file follow, recheck `stale()` after every await before applying the list. That includes the
       `nextMode === "permission"` path (`:181-219`).
     - Add `desktopAgents: { installed, enabled }` to both `ready` emits (`:677`, `:733`) and the `settings` emit
       (`:219`).
     - Handle the `desktopAgents` message beside `trust` (`:1082`), plus the ack-only branch in the Codex refused
       path (`:1043-1051`).
   - New `bridge/desktop-agents.test.js`, using `testing/run-bridge.js` and `testing/fake-agent.js` as in
     `settings-follow.test.js`:
     - (a) With a fake pinned `NIXI_AI_MIRROR_COMMAND` (a unique path), `ready` has
       `installed: ["ai-mirror"]`, `enabled: ["ai-mirror"]`, and the path string appears in no emitted line.
     - (b) With no pin, `installed: []`.
     - (c) Two `runBridge` runs with the same unique pin at Mechanic (`runBridge` waits only for the trust and
       permission-mode acks, and removes its temp HOME on exit):
       - Run 1: the fake agent's recorded `newSession` (`testing/fake-agent.js:55-56`) has the ai-mirror server.
         Send `{type:"desktopAgents",enabled:[]}`, wait explicitly for its ack and the `settings` event, and read
         `nixi.json`, which holds `desktopAgents: []`.
       - Run 2: pass run 1's `settingsAfter` in. The recorded `newSession` has `mcpServers: []`.
     - (d) `{type:"desktopAgents"}` with no `enabled` and with `enabled: "ai-mirror"` acks `false`. A saved `[]`
       survives in `nixi.json`.
     - (e) Editing `nixi.json` by hand to `"ai-mirror"` (a string) emits `settings` with `enabled: []`. Editing it
       while a session is open also emits the next-conversation diagnostic.
     - (f) `["omarchy"]` is narrowed to `[]` (not installed).
     - (g) A file-follow read that overlaps a `desktopAgents` message does not overwrite the message's value. Use
       the trust follow's race test in `settings-follow.test.js` as the pattern.

   → verify by `(cd bridge && node --test ./*.test.js)`.
   Red first: `desktop-agents.test.js` fails before the wiring.
   Deps: 1
   Traps:
   - Tests run with a temp HOME and XDG dirs, never the real `~/.config/omarchy/nixi.json`.
   - `mergeSettings` is the only writer.
   - Do not touch `sharedSettings()`.
   - A changed list must not rebuild or end a running session.
   Skills: none

3. Document the switch:
   - `nix/hm-module.nix` (the `aiMirror.package` description, at `:110` and below): add one sentence: "Installing it
     turns it on; Settings → Desktop agent in the companion can switch it off from the next conversation."
   - `README.md`: a short "Desktop agent" note beside the `keys.cancel` row (`:122`), covering the `desktopAgents`
     key in `nixi.json`, its default and that a malformed value means off.

   → verify by `nix flake check`.
   Deps: 2
   Traps: none
   Skills: none

## Post-merge

1. Release or bump nixi-nixarchy in nixos_config together with the snowflake companion half. Deploying to p620
   needs the owner's OK. Follow the deploy order in the session note: switch from a clean worktree, with the
   uncommitted `nixarchy-theme.nix` copied in.
2. Desk check on p620:
   - Settings → Desktop agent shows the ai-mirror switch.
   - Switch it off, start a new conversation at Mechanic, and ask Nixi to click something: no ai-mirror tools.
   - Switch it back on, and check that it works again after a companion restart.

## Tests

- `(cd bridge && npm ci && node --test ./*.test.js)`: all pass, including the new and unchanged never-laxer cases.
- `nix flake check`: passes, including `nixi-hm-module-eval`.
- `python3 tools/test_nixi.py`: passes.

## Rollback

Revert the merge commit. A `desktopAgents` key left in `nixi.json` is ignored by the old bridge, and the old
behaviour returns (ai-mirror attached whenever it is pinned).

## Deviations

- Step 2: the `desktopAgents` ack carries `desktopAgents: { installed, enabled }`, the same shape as `ready` and
  `settings`, not the bare enabled list. "ack(..., { desktopAgents })" was ambiguous. The bare array would have
  made the companion (#214), which parses the ack like `ready`, hide its switch after every toggle. The manager
  fixed it after Codex's run; `desktop-agents.test.js` pins the shape.
- Step 2 (the Claude diff review r1 F1): the bridge refuses a `desktopAgents` message until the session exists.
  - The gap: a message that arrived during session start was accepted after the policy snapshot. The session then
    started with ai-mirror while every event reported it off.
  - The fix: the bridge now acks `false` with "Nixi is still starting. Try again in a moment."
  - The test hooks: two files outside `files:` gained them. `bridge/testing/fake-agent.js` has
    `FAKE_AGENT_SLOW_SESSION`, and `bridge/testing/run-bridge.js` has `options.early`.
  - The companion is unaffected: it sends only after `ready`, which follows `sessionId`.
- Step 3: the README note sits at the end of the Trust section, not beside the `keys.cancel` row. Placed there, it
  separated the keys table from the sentence that explains it.

## Evidence

- 1: `(cd bridge && node --test trust-policy.test.js never-laxer.test.js)` → 105 pass, 0 fail; full suite `(cd bridge && node --test ./*.test.js)` → 382 pass, 0 fail, 0 skipped
- 1 red: `(cd bridge && node --test --test-name-pattern='desktop agents' trust-policy.test.js)` on HEAD's trust-policy.js → 6 fail, 1 pass (resolveDesktopAgents is not a function; mirror server returned for [], "ai-mirror", null, {}, ["bogus"])
- 2: `(cd bridge && node --test ./*.test.js)` → 391 pass, 0 fail, 0 skipped; companion end to end `NIXI_SRC=<this worktree> run_tests.py test_bridge.py test_desktop_agents.py` in snowflake #214 → 2/2 files passed, test_bridge not skipped
- 3: `nix flake check` → exit 0 (x86_64-linux; aarch64 omitted); nix/hm-module.nix aiMirror description and README.md Trust-section note read back by the manager
- 2 (r1 F1 fix): `(cd bridge && node --test ./*.test.js)` → 392 pass, 0 fail; `nix flake check` → exit 0
- 2 red (r1 F1): `(cd bridge && node --test --test-name-pattern='while the session is starting' desktop-agents.test.js)` before the sessionId guard → 0 pass, 1 fail (ack ok: actual true, expected false)
- O1: bridge/desktop-agents.test.js → pass (ready carries installed ["ai-mirror"]; the pinned path appears in no emitted line); the Omarchy half moves to A3 (#250)
- O3: bridge/trust-policy.test.js and bridge/desktop-agents.test.js → pass (enabled [] at Mechanic gives no server; the message then a new session attaches nothing)
- O4: bridge/never-laxer.test.js → pass (9 enabled values x 2 levels x 4 agents, the servers always a subset of the pin; a malformed message acks false and writes nothing)
- O5: `nix flake check` → exit 0; `python3 tools/test_nixi.py` → all checks passed; trustPolicy with no enabled argument gives today's server
- 2 red: `(cd bridge && node --test desktop-agents.test.js)` with HEAD's bridge.js and harness-policy.js → 0 pass, 9 fail

## Review triage

- codex-plan r1: 6 findings
- codex-plan r1 F1 [blocker] a message without enabled resolves to the absent-key default and re-enables ai-mirror => fixed (Decisions: the message ack is false for a non-array; step 2 test d)
- codex-plan r1 F2 [blocker] enabled.includes matches a string and throws on null => fixed (Decisions: the Array.isArray gate; step 1 malformed cases)
- codex-plan r1 F3 two bridge processes can lose a desktopAgents write => rejected: the same per-process queue as trust today; the loss is visible because the companion shows the bridge's followed value (Decisions: Accepted risk)
- codex-plan r1 F4 a stale file-follow read can overwrite a newer message value => fixed (Decisions: stdinSwitching and followGen; step 2 stale() recheck and test g)
- codex-plan r1 F5 newSession and attachedMcpServers call currentPolicy separately => fixed (Decisions: one policy for each session; step 2)
- codex-plan r1 F6 the integration red can fail for the wrong reason; two runs needed => fixed (step 2 test c)
- claude-diff r1: 3 findings
- claude-diff r1 F1 a desktopAgents message during session start is accepted after the policy snapshot: ai-mirror attached while the events report it off => fixed (bridge.js sessionId guard; desktop-agents.test.js "while the session is starting")
- claude-diff r1 F2 an unparseable nixi.json counts as an absent key, so ai-mirror stays on => rejected: this matches the approved spec's absent-key rule and is no wider than before; the README says "malformed value", meaning the key

  > Note, 2026-12-25 (#279): superseded. A conversation that starts with a file it cannot use now starts at Guide,
  > where no desktop agent is attached.

- claude-diff r1 F3 the README note is not beside keys.cancel as the plan says => fixed (recorded in Deviations)
