---
status: draft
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
  `enabled.includes("ai-mirror")`. `enabled` can only remove servers.
- **When it applies.** From the next session; the MCP servers are fixed at `newSession`. A running session keeps
  its servers.
- **Installed names.** `installedDesktopAgents(env)` in `harness-policy.js` returns `["ai-mirror"]` when
  `resolveAiMirror(env)` is non-null, else `[]`. Only names leave the bridge, never a command or path. `omarchy` is
  never installed in this item; A3 (#250) adds it.
- **Events.** `ready` and `settings` carry `desktopAgents: { installed, enabled }`. `enabled` is the resolved list,
  narrowed to installed names.
- **The message.** `{ type: "desktopAgents", enabled: [...] }`:
  1. Resolve the value, then keep only installed names.
  2. `mergeSettings({ desktopAgents })`.
  3. `ack("desktopAgents", true, { desktopAgents })`.
  4. Emit `settings`.
  5. If a session is open and the list changed, emit the diagnostic "Desktop agent changes apply to your next
     conversation."

  In the Codex Guide-refused path it acks without a change.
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
   - `bridge/trust-policy.test.js`: `resolveDesktopAgents` for absent, `[]`, `["ai-mirror"]`, `["omarchy"]`,
     `["bogus","ai-mirror","ai-mirror"]`, `"ai-mirror"`, `null` and `{}`; `trustPolicy` at Mechanic for Claude with
     `[]` (no servers), `["ai-mirror"]` and with no argument (both today's server); Guide with `["ai-mirror"]`
     gives none.
   - `bridge/testing/never-laxer-cases.js`: cases with each of those `enabled` values, at both trust levels, for
     each agent in its inventory.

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
     - Pass it in `currentPolicy()` (`:268-269`).
     - Add `desktopAgents: { installed, enabled }` to both `ready` emits (`:677`, `:733`) and the `settings` emit
       (`:219`).
     - Handle the `desktopAgents` message beside `trust` (`:1082`), plus the ack-only branch in the Codex refused
       path (`:1043-1051`).
   - New `bridge/desktop-agents.test.js`, using `testing/run-bridge.js` and `testing/fake-agent.js` as in
     `settings-follow.test.js`:
     - (a) With a fake pinned `NIXI_AI_MIRROR_COMMAND` (a unique path), `ready` has
       `installed: ["ai-mirror"]`, `enabled: ["ai-mirror"]`, and the path string appears in no emitted line.
     - (b) With no pin, `installed: []`.
     - (c) The `desktopAgents` message with `[]` acks, writes `desktopAgents: []` to the temp `nixi.json`, emits
       `settings`, and the next session at Mechanic attaches no MCP server.
     - (d) Editing `nixi.json` by hand to `"ai-mirror"` (a string) emits `settings` with `enabled: []`.
     - (e) `["omarchy"]` is narrowed to `[]` (not installed).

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

None yet.

## Evidence

## Review triage
