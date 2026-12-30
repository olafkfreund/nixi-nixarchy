---
status: draft
issue: 291
tiers:
  1: "standard — one setting where the bridge starts Claude, with a regression check; no permission or trust rule changes"
  2: "light — one condition in the card, with a check in an existing test file"
reviewers:
  - codex (plan)  # default plan reviewer
  - codex (diff)  # default diff reviewer, another provider than the implementer
files:
  - plan/2026-12-30-291-remote-control.md
  - bridge/bridge.js
  - bridge/brief.test.js            # already records what newSession gets
  - Conversation.qml
  - bridge/settings-model.test.js   # already checks the card's event branches
dependencies: []
---

# Plan: Nixi's Claude sessions stay out of Remote Control

## Why

Nixi's Claude sessions read the user's own Claude settings on purpose (`settingSources: ["user"]`). With
`remoteControlAtStartup` on there, every Nixi conversation also connects to Remote Control, and the card does not
say so. Claude announces the connection with a text message. The card then shows "Replying…" before a question was
asked, and nothing clears it.

## Proposed outcome

- **O1.** A Nixi conversation does not connect to Remote Control, whatever the user's own setting is.
- **O2.** Text that arrives while no question is open does not change the card's status.
- **O3.** Both have a regression test.

## Design

- Add `remoteControlAtStartup: false` to the `settings` block that `newSession` already passes. These settings win
  over the user's file. Only Nixi's sessions change; the user's file is not touched.
- In the card, the `text` branch sets "Replying…" only while `waiting` is true. `submit()` sets `waiting`, and `done`
  and the error branches clear it.

Rejected:

- Dropping `"user"` from `settingSources`: it would also ignore everything else the person configured.
- Filtering the announcement by its wording in the bridge: it breaks when the wording changes, and the session would
  still be connected.
- An option to allow it: nobody asked. What a turn sent from another device does in a Nixi session is unknown, so
  off is the safe state.

Risks:

- Someone who continues Nixi conversations from another device can no longer do that.
- An announcement that arrives while the first question waits would still show in the reply. With O1 there is none.
- A later Claude Code could rename the setting. The test proves what Nixi sends, not what Claude does with it; the
  live check covers that for the version in use.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 a Nixi conversation does not connect to Remote Control | the live comparison under Tests: the unpatched bridge connects, the patched one does not | pre-merge |
| O2 text with no open question leaves the status alone | the card test runs the real `text` branch with `waiting` off and on | pre-merge |
| O3 both have a regression test | each test fails without its fix | pre-merge |

## Steps

1. `bridge/bridge.js`, the `settings` block in `newSession`: add `remoteControlAtStartup: false` with a one-line
   comment naming #291. `bridge/brief.test.js`: assert the setting for Mechanic, Guide and Light mode → verify by
   `cd bridge && node --test brief.test.js`
   Deps: none
   Traps: `settings` appears once in `options`; a second key would be overwritten silently.
   Skills: none
2. `Conversation.qml`, the `text` branch in `handleAgentLine`: set the status only `if (waiting)`.
   `bridge/settings-model.test.js`: cut the real `text` branch out of the file and run it with stand-ins. With `waiting`
   false an existing status stays exactly as it was; with `waiting` true the chunk reaches `appendReply` and the status
   is "Replying…" → verify by `cd bridge && node --test settings-model.test.js`
   Deps: none
   Traps: a steered reply arrives while `waiting` is already true and must keep showing "Replying…".
   Skills: none

## Tests

- `cd bridge && npm ci && node --test ./*.test.js` and `python3 tools/test_nixi.py`: all pass.
- Each new assertion fails once with its fix removed.
- Live comparison, same machine, same Claude and adapter versions, the user's setting on, about 15 seconds each, nothing
  sent. `bridge.js` with `NIXI_AGENT=claude`:
  1. From `master`: the adapter's diagnostics must report `bridge_state` with `connected`, and the announcement must
     arrive as a `text` event. If they do not, the comparison is inconclusive and proves nothing.
  2. From this branch: `ready` arrives, and neither of the two does.

## Rollback

Revert the commit. No stored data changes.

## Post-merge

1. Release and deploy only when the owner asks. Then open a new card: no "Replying…".

## Deviations

None yet.

## Evidence

## Review triage

- codex-plan r1: 3 findings
- codex-plan r1 F1 [blocker] the live check could pass with a broken fix, because it had no baseline => fixed (Tests)
- codex-plan r1 F2 [blocker] step 1 changes remote access, so its tier could be `heavy` => OPEN, the owner decides before approval
- codex-plan r1 F3 the check for O2 did not send text to a card => fixed (step 2)
