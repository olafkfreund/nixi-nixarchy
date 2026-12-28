---
status: approved
issue: 281
spec: spec/2026-12-28-281-slow-mode-reports.md
tiers:
  1: "heavy — security: what the mode guard tolerates"
  2: "light — one passage of documentation"
reviewers:
  - codex         # plan review (agent-team default)
  - codex (diff)  # diff review by another provider than the implementer
files:
  - intent/2026-12-28-281-slow-mode-reports.md
  - spec/2026-12-28-281-slow-mode-reports.md
  - plan/2026-12-28-281-slow-mode-reports.md
  - bridge/bridge.js
  - bridge/mode-guard.test.js
  - bridge/testing/fake-agent.js
  - docs/architecture.md
dependencies: []
---

# Plan: a slow agent or disk does not make Nixi stop the owner's own turn

The mode guard (#279) stops the turn when the agent reports a mode the level does not allow. After a switch by the
owner it tolerates the mode it asked for (M4a) and the one it sent before (M4b) for five seconds after the answer.
Three slow cases outlast that. Approved decisions:

- D1. `tolerate(ids)` raises the tolerance and returns the function that ends it: five seconds (`MODE_ECHO_MS`) after its
  first call the tolerance is lowered and the last report is judged again. `setTrustMode` uses it.
- D2. `modeOpen`: the last mode the agent confirmed and every mode sent since. An owner's switch tolerates all of them. A
  mode is confirmed only by an answer in time that does not name another mode; that empties the list down to it. What
  the agent reports or answers on its own never enters it.
- D3. `resetMode()` counts as part of the owner's switch, unless another set is under way or waiting: then a newer switch
  has its own tolerance, and the reset must not extend it.
- D4. While a switch to Mechanic is being saved, Mechanic's mode is tolerated, until the save settles, the owner
  switches again, or 30 seconds (`MODE_SAVE_MS`) have passed; then D1's five seconds run.

Permission requests follow the level in force all the while.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 a slow save (up to 30 seconds) that succeeds stops nothing | test `#281 O1` | pre-merge |
| O2 a slow save that fails stops nothing, and Guide's mode is back | test `#281 O2` | pre-merge |
| O3 a second /guide after an unanswered one stops nothing | test `#281 O3` | pre-merge |
| O4 a mode that stays wrong is still caught, in all four cases | tests `#281 O4` | pre-merge |

## Steps

1. `bridge/bridge.js`, the state at `modeSent`, `applyTrustMode`, `setTrustMode`, `resetMode`, and the `trust` message
   handler around its `mergeSettings`: D1 to D4. `bridge/testing/fake-agent.js`: `FAKE_AGENT_MODE_REPORT=second:<mode>`
   reports that mode, then the one asked for, after the second change only; `second-only:<mode>` leaves out the latter.
   Tests first in `bridge/mode-guard.test.js`, red on the old code for O1 to O3.
   → verify by `node --test bridge/mode-guard.test.js`, then all bridge tests
   Deps: none
   Traps: `modeSent` stays, `modeReported` and the handler compare with it. A test shortens the times with `copyWith`, and
   the copy must still find the line `const MODE_ECHO_MS` with `5000` on it. An overtaken switch saves nothing, so it
   must not start D4's tolerance. Two bridge test files at once slow each other down; do not judge a single slow run.
   Skills: none
2. `docs/architecture.md`, the passage "The guard judges only modes the agent reports": say what is tolerated and how
   long, with the 30-second limit. → verify by reading it against the code
   Deps: 1
   Traps: none
   Skills: none

## Tests

- `node --test bridge/*.test.js`: all pass. The new O1 to O3 tests fail with the old `bridge.js`.
- O2 keeps the reset unanswered until D4's time is over, and only then reports the old mode, so D3 is what is tested.
- With `/guide` during a save, the stop must come while the save is still waiting, well before `MODE_SAVE_MS`.
- An answer that names another mode does not shorten `modeOpen`, and a reset behind a newer `/guide` tolerates only its
  own mode.
- The O4 tests: after a failed save, after a repeated /guide, with a save that never ends, and with /guide during a save,
  an agent that stays in Mechanic's mode has its turn stopped once and the mode put back.
- `python3 tools/test_nixi.py` and `nix build .#nixi`.

## Rollback

Revert the commit. No settings or stored data change.

## Post-merge

None here. The release and the update of the hosts are asked for separately.

## Deviations

None yet.

## Evidence

- 1: `node --test bridge/*.test.js` → 808 tests, 808 pass (797 before)
- 1: `python3 tools/test_nixi.py` and `nix build .#nixi` → both exit 0
- 1 red: `node --test --test-name-pattern=#281 bridge/mode-guard.test.js`, old `bridge.js` → O1, O2 and O3 fail
- 1 red: the same with one part of the fix broken at a time, seven versions → the matching test fails each time
- 2: `docs/architecture.md`, "The guard judges only modes the agent reports", read against the code
- O1: test `#281 O1` → pass
- O2: test `#281 O2` → pass
- O3: test `#281 O3` → pass
- O4: the four tests `#281 O4` → pass

## Review triage

- codex r1: 3 findings
- codex r1 F1 [blocker] a reset queued behind a newer /guide that times out starts a new tolerance => fixed (D3 in plan and spec)
- codex r1 F2 [blocker] "confirmed" is not defined for an answer that names another mode or comes late => fixed (D2 in plan and spec)
- codex r1 F3 the O2 and O4 tests can pass for the wrong reason, and O1 has no limit => fixed (Tests, and O1 in all three)
- codex-diff r1: 2 findings
- codex-diff r1 F1 [blocker] a save tolerates a mode the agent offers only in its answer => fixed (41c4cf7)
- codex-diff r1 F2 a save keeps the count of tries to put a mode back from starting again => fixed (41c4cf7)
