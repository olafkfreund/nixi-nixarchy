---
status: approved
issue: 281
author: olafkfreund
---

# Intent: a slow agent or disk does not make Nixi stop the owner's own turn

## Problem

Nixi watches the mode the agent reports and stops the turn when the mode is looser than the level allows (#279). After
the owner's own switch between Guide and Mechanic it tolerates the modes that belong to that switch for five seconds.
When the agent or the disk is slower than that, the turn is stopped and the notice blames the agent, although the
owner's switch was the cause.

Three cases, each reproduced on `2ed65af` with a test that shortens the five seconds:

1. `/mechanic`, and saving the setting takes longer than five seconds but succeeds. The agent has reported Mechanic's
   mode, Guide is still in force until the save ends, so the turn is stopped. The issue does not name this case. It is
   the likeliest, because it needs only a slow disk.
2. `/mechanic`, and the slow save fails. Nixi puts Guide's mode back, but a late report of Mechanic's mode stops the turn.
3. `/guide` is not answered in time. A second `/guide` more than five seconds later tolerates only Guide's own mode, so
   a late report of the old mode stops the turn.

## Proposed outcome

- **O1.** A `/mechanic` whose save is slow (up to 30 seconds) and succeeds does not stop the running turn, and no notice blames the agent.
- **O2.** The same for a `/mechanic` whose save is slow and fails: Guide's mode is put back and the turn runs on.
- **O3.** A second `/guide` after one the agent did not answer does not stop the turn for a late report of the old mode.
- **O4.** A mode that stays wrong is still caught: after a failed save, after a repeated `/guide`, when a save never
  ends, and when the owner goes back to Guide while a save is still running.

## Affected users and systems

`bridge/bridge.js` for every agent that reports a mode. No settings, no card, no text the owner sees.

## Constraints

- Permission requests keep following the level in force all the while. Only the reaction to a reported mode waits longer.
- The extra time has an upper limit, and only the owner's own switches get it, never the agent's own change of mode.

## Open questions

None.
