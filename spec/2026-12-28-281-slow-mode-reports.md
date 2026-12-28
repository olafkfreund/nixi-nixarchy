---
status: draft
issue: 281
intent: intent/2026-12-28-281-slow-mode-reports.md
---

# Spec: a slow agent or disk does not make Nixi stop the owner's own turn

## Design

All in `bridge/bridge.js`, in the mode guard of #279. Decisions M4a and M4b there stay; these add to them.

- D1. `tolerate(ids)` raises the tolerance for some modes and returns the function that ends it: five seconds
  (`MODE_ECHO_MS`) after its first call the tolerance is lowered and the last report is judged again. `setTrustMode` uses
  it in place of its two loops.
- D2. Nixi remembers every mode it has sent since the last one the agent confirmed, and that one (`modeOpen`). An owner's
  switch tolerates all of them, not only the mode sent last. A confirmed answer empties the list down to that mode.
- D3. `resetMode()` counts as part of the owner's switch, because it only runs after one. So D2 applies to it.
- D4. While a switch to Mechanic is being saved, Mechanic's mode is tolerated. That ends when the save succeeds or fails,
  when the owner switches again, or after 30 seconds (`MODE_SAVE_MS`), whichever is first; then D1's five seconds run.

What the agent reports on its own never enters `modeOpen`.

## Alternatives rejected

- Only the issue's suggestion, the last confirmed mode instead of the last sent one: it misses case 1, and it drops a mode
  that was sent, timed out and is reported later.
- A longer `MODE_ECHO_MS`: every switch would then leave a wrong mode alone for longer, also the quick ones.
- Setting Mechanic before the save ends: a failed save would have loosened the level for a while (#40).

## Risks

- A mode the owner has just asked for, or has just left, is left alone for longer, at Guide too. In that time the agent
  can do in its looser mode what it does not ask for. Limit: 5 seconds after each switch as today, up to 35 seconds while
  a save hangs, and never for longer than 5 seconds after a new switch is answered or times out.
- Permission requests that reach Nixi are not affected.

## Verification

- O1, O2, O3: one test each in `bridge/mode-guard.test.js`, red on the old code.
- O4: one test for each of the four ways, each ending in a stopped turn and a restored mode.
- All other bridge tests stay green, `mode-guard.test.js` above all.
