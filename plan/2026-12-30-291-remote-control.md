---
status: draft
issue: 291
spec: spec/2026-12-30-291-remote-control.md
tiers:
  1: "heavy — security: decides whether a session can be continued from another device"
  2: "light — one condition in the card, with a check in an existing test file"
  3: "light — two read-only live checks, results recorded in this plan"
reviewers:
  - codex (plan)  # default plan reviewer
  - codex (diff)  # default diff reviewer, another provider than the implementer
files:
  - intent/2026-12-30-291-remote-control.md
  - spec/2026-12-30-291-remote-control.md
  - plan/2026-12-30-291-remote-control.md
  - bridge/bridge.js
  - bridge/brief.test.js            # already records what newSession gets
  - Conversation.qml
  - bridge/settings-model.test.js   # already checks the card's event branches
dependencies: []
---

# Plan: Nixi's Claude sessions stay out of Remote Control

Nixi's Claude conversations follow the person's "Remote Control at startup" setting, so they can be continued from
another device. Claude announces that with a text, and a new card then says "Replying…" for no reason.

Decisions from the approved spec:

- `remoteControlAtStartup: false` goes into the `settings` block that `newSession` in `bridge/bridge.js` already
  passes. It ranks above the person's own file, which is not changed. One place covers the card, its restart button
  and the companion. It is inside the Claude-only part, so Codex and OpenCode get nothing new.
- `Conversation.qml` sets "Replying…" only while `waiting` is true.
- Nixi gets no option to allow Remote Control.
- Trust levels, permission cards and YOLO rules do not change.
- Known limits: settings managed by an administrator still win, and a later Claude Code could rename the setting.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 a Nixi conversation does not connect to Remote Control, whatever the person's own setting is | the live comparison in step 3: `master` connects, this branch does not | pre-merge |
| O2 text that arrives while no question is open does not change the card's status | the test in step 2 runs the real `text` branch with `waiting` off and on | pre-merge |
| O3 both have a regression test | the tests of steps 1 and 2 each fail without their fix | pre-merge |

## Steps

1. `bridge/brief.test.js`: in the test that runs for Mechanic, Guide and Light mode, assert that
   `meta.claudeCode.options.settings.remoteControlAtStartup` is strictly `false`. Run it and record the failure. Then
   `bridge/bridge.js:1158`, the `settings` block in `newSession`: add `remoteControlAtStartup: false` with a one-line
   comment naming #291 → verify by `cd bridge && node --test brief.test.js`
   Deps: none
   Traps: put it inside the existing block. A second `settings` key in `options` is overwritten without a warning.
   Skills: none
2. `bridge/settings-model.test.js`: cut the real `text` branch out of `Conversation.qml` and run it with stand-ins.
   With `waiting` false an existing status stays exactly as it was. With `waiting` true the text reaches `appendReply`
   and the status is "Replying…". Run it and record the failure. Then `Conversation.qml:1030`, the `text` branch in
   `handleAgentLine`: set the status only `if (waiting)` → verify by `cd bridge && node --test settings-model.test.js`
   Deps: none
   Traps: `appendReply` stays outside the condition. The test must fail, not pass, when the branch is not found.
   Skills: none
3. Live checks with `bridge.js` and `NIXI_AGENT=claude`, on one machine, with the same Claude and adapter versions and
   the person's setting on. No file is changed, except the results in this plan → verify by the results under Evidence
   - Comparison, about 15 seconds each, nothing sent. From `master`: the adapter's diagnostics report `bridge_state`
     with `connected`, and the announcement arrives as a `text` event. If not, the comparison is inconclusive and O1
     stays open. From this branch: `ready` arrives and neither of the two does.
   - Inside a running conversation on this branch, at Guide: send `/remote-control` once and record whether it
     connects. This is information for the owner, not a condition for the merge. If it connects, open a follow-up
     issue and end the test session at once.
   Deps: 1
   Traps: do not write session links or ids into the plan, an issue or the PR.
   Skills: none

## Post-merge

1. Release and deploy only when the owner asks. The release notes say that Nixi conversations can no longer be
   continued through Remote Control.
2. After a deploy, open a new card: it does not say "Replying…".

## Tests

- `cd bridge && npm ci --no-audit --no-fund && node --test ./*.test.js`: all pass.
- `python3 tools/test_nixi.py`: all pass.

## Rollback

Revert the commits. No stored data changes.

## Deviations

None yet.

## Evidence

## Review triage
