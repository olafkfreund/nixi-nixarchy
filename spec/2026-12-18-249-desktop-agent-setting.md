---
status: approved
issue: 249
intent: intent/2026-12-18-249-desktop-agent-setting.md
---

# Spec: choose the desktop agent: ai-mirror, Omarchy, both or neither

The intent was approved with my three recommendations taken as the answers (2026-12-18). Reading the code for this
spec changed two of them. **Both changes need your OK at this review:**

- **Q3 changed: no new Home Manager file.** The bridge already holds the pinned commands, so it reports the names
  of the installed backends itself. A separate `desktop-agents.json` could disagree with what the wrapper pinned.
  The Settings switch only matters in Nixi mode, where the bridge is always running. The companion's own Claude mode
  has no Nixi ai-mirror (`app/server.py:7830`, `NIXI_OWN_MCP`), so nothing there needs the list.
- **O1's Omarchy half moves to A3.** "Omarchy is installed" only means something once A3 pins an adapter the bridge
  can attach. A2 adds `omarchy` to the closed enum and the validation, so A3 only has to pin a command. A Nix option
  that does nothing until then would be dead code.

## Design

### The choice: one key in `nixi.json`, owned by the bridge

- New key `desktopAgents` in `~/.config/omarchy/nixi.json`, beside `trust` and `permissionMode`
  (`bridge/bridge.js:82-120`). The value is an array of names from the closed enum `DESKTOP_AGENTS = ["ai-mirror",
  "omarchy"]`, exported from `bridge/trust-policy.js`.
- `resolveDesktopAgents(value)` in `trust-policy.js`:
  - key **absent** → `["ai-mirror"]`, which is today's behaviour (Constraint: today's setups do not change);
  - an **array** → its known names, deduplicated, in enum order. Unknown names are dropped;
  - **anything else** (a string, an object, null) → `[]`, so a malformed value means off (O4).
- `nixi-shared.json` does not carry it. `sharedSettings()` stays limited to `trust` and `permissionMode`
  (`bridge.js:86-92`). That keeps this a per-user choice with no lab-wide override.

### The gate: `trustPolicy` takes the enabled list

- `trustPolicy(agent, trust, permissionMode, aiMirror = null, enabled = ["ai-mirror"])`
  (`bridge/trust-policy.js:328`). ai-mirror is attached only when all of these hold: the command is pinned, the
  agent is MCP-capable, trust is not Guide, **and** `enabled.includes("ai-mirror")`. The new argument can only
  remove servers, never add one.
- `currentPolicy()` (`bridge.js:268`) passes the resolved list. `loadSettings()` and the file watch (`bridge.js:122`,
  `:181-219`) keep the list live, as they do for `trust`.
- **When it takes effect: the next session** (Q2). The session's MCP servers are fixed at `newSession`
  (`bridge.js:722`). The existing "starts with a new session" diagnostic (`bridge.js:1107-1109`) is extended to say
  so when the list changes while a session is open. Detaching from a running session is A4's Stop.

### What the bridge reports, and the message it takes

- **Installed names.** `installedDesktopAgents()` returns `["ai-mirror"]` when `NIXI_AI_MIRROR_COMMAND` is pinned
  (`harness-policy.js:138`), otherwise `[]`. Only names leave the bridge, never a command or path (O1). A3 adds
  `omarchy` here when it pins its adapter.
- `ready` (`bridge.js:677`, `:733`) and `settings` (`:219`) gain `desktopAgents: { installed, enabled }`.
- **New message** `{ type: "desktopAgents", enabled: [...] }`, handled beside `trust` (`bridge.js:1082`):
  1. Resolve the value with `resolveDesktopAgents`.
  2. Keep only installed names.
  3. `mergeSettings({ desktopAgents })`.
  4. Ack with `ack("desktopAgents", true, { desktopAgents })`.
  5. Emit `settings`.

  Codex sessions that the Guide refusal blocks (`bridge.js:1043-1051`) ack the message without changing anything.

### The companion (snowflake, linked issue)

- The companion reads `desktopAgents` from the bridge's `ready` and `settings` events into its state.
  `state_info()` exposes the field, as it does `camera` (`app/server.py:12008`).
- Settings → **Desktop agent**: one switch for each installed name; the section is hidden when the list is empty
  (O2). The `omarchy` switch does not render before A3 (Q1). The switch reuses the `camera` checkbox pattern
  (`index.html:1160`, `:6072`, `:6429`), but it sends the bridge message rather than writing `config.json`. Under
  the switch: "Applies to your next conversation."
- The choice survives a restart because the bridge keeps it in `nixi.json` (O2). The companion stores nothing of its
  own.
- The companion keeps using `shutil.which("ai-mirror")` for its control-state watcher (`app/server.py:830`). That
  watcher shows ai-mirror's own state and does not attach anything.

## Alternatives rejected

- **A Home Manager file of installed names** (the intent's Q3). It is a second source that can drift from the
  wrapper's pin, and the companion would still need the bridge to enforce the choice.
- **Storing the choice in the companion's `config.json`,** the `camera` pattern. The bridge is the gate and already
  follows `nixi.json` live. A companion-only value would also leave the Omarchy card's sessions ungated.
- **Detaching ai-mirror from a running session.** That would rebuild the session and drop the conversation
  (`bridge.js:1103-1106`). It belongs to A4.
- **A Nix-level `enable` for each backend.** Turning a backend off would still need a rebuild, which is exactly
  what this item removes.

## Risks

- **A race between two writers of `nixi.json`.** The companion never writes the key itself. Only the bridge does,
  through `mergeSettings`, which already serialises its writes. The card has no switch.
- **A dropped key turns ai-mirror back on.** A malformed value is off, but a missing key is on (today's default).
  Editing `nixi.json` by hand to delete the key re-enables ai-mirror. This is documented, and accepted because it
  matches what an install does today.
- **Version skew.** An old companion with a new bridge never sends the message, and the default is today's
  behaviour. A new companion with an old bridge gets no `desktopAgents` in `ready`, so the section stays hidden.
- **Hosts.** p620 and razer, after a deploy with the owner's OK. Nothing changes until the switch is used.

## Verification

- O1: `bridge/desktop-agents.test.js` (new) checks that `ready` carries names only. The test pins a fake
  `NIXI_AI_MIRROR_COMMAND` with a unique path and asserts the path appears nowhere in the emitted JSON. A Omarchy
  Nix option is out of scope, so O1's Omarchy half is checked under A3 (#250).
- O2: a snowflake `tests/test_desktop_agents.py`, run under `nixi_env`, with a fake bridge `ready`:
  - one switch for `["ai-mirror"]`, none for `[]`, and no `omarchy` switch;
  - toggling sends the message;
  - a restart replays the bridge's `enabled` value.

  Desk check on p620 after the deploy.
- O3: unit tests of `trustPolicy`. At Mechanic, Claude with `enabled` `[]` gets no MCP servers; with
  `["ai-mirror"]` it gets today's server. A bridge integration test checks that the `desktopAgents` message followed
  by a new session attaches nothing.
- O4: `testing/never-laxer-cases.js` gains cases with `enabled` set to `[]`, `["ai-mirror"]`, `["omarchy"]`,
  `"ai-mirror"` (a string) and `["bogus"]`, at Guide and at Mechanic, for each agent. `never-laxer.test.js` already
  asserts that `mcpServers` is a subset of the pin. Unit tests of `resolveDesktopAgents` cover absent, array,
  unknown, duplicate and malformed values.
- O5: `nix flake check` on a config without ai-mirror. The existing bridge suite passes unchanged, and
  `trust-policy.test.js` gets a case with no `enabled` argument that gives today's result.
