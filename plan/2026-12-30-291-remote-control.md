---
status: approved
issue: 291
spec: spec/2026-12-30-291-remote-control.md
tiers:
  1: "heavy — security: decides whether a session can be continued from another device"
  2: "light — one condition in the card, with a check in an existing test file"
  3: "light — live checks in throwaway Guide sessions, results recorded in this plan"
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
   With `waiting` false an existing status stays exactly as it was. With `waiting` true the status is "Replying…". In
   both cases `appendReply` gets the text and its message id. Run it and record the failure. Then `Conversation.qml:1030`, the `text` branch in
   `handleAgentLine`: set the status only `if (waiting)` → verify by `cd bridge && node --test settings-model.test.js`
   Deps: none
   Traps: `appendReply` stays outside the condition. The test must fail, not pass, when the branch is not found.
   Skills: none
3. Live checks with `bridge.js` and `NIXI_AGENT=claude`, on one machine, with the same Claude and adapter versions and
   the person's Claude setting on. No code changes; the results go under Evidence → verify by the results there
   - Every run starts in a throwaway Guide session: `HOME` points at a new folder that holds only links to the person's
     `.claude` and `.claude.json`. Claude is signed in and sees the Remote Control setting, but Nixi finds no trust
     level or YOLO there. Tried once with 0.12.0: it started at Guide and connected. `ready` must say `trust: guide`
     and `permissionMode: permission`. If it says anything else, close the run at once.
   - Every run ends with `{"type":"close"}`, also after a failure or a timeout. Wait until the bridge has exited before
     recording anything or opening an issue.
   - Comparison, nothing sent, watched from the launch until 15 seconds after `ready`. The bridge must run the whole
     time. An error, an early exit or no `ready` is inconclusive, never a pass.
     1. From `master`: the adapter's diagnostics report `bridge_state` with `connected`, and the announcement arrives
        as a `text` event. If not, the comparison is inconclusive and O1 stays open.
     2. From this branch: neither of the two arrives.
     Record both commits, the versions, and the seconds after `ready` at which `master` connected.
   - One more run from this branch: send `/remote-control` once as an ordinary prompt. Record one of three results:
     it connected, it was refused in words, or inconclusive. Nixi may add manual text to a prompt, so a normal answer or
     silence is inconclusive. This is information for the owner, not a condition for the merge. If it connects, close
     the run first and then open a follow-up issue.
   Deps: 1
   Traps: do not write session links or ids into the plan, an issue or the PR. `XDG_CONFIG_HOME` does not move Nixi's
   settings; the bridge looks in `HOME`. Remove the links before removing the folder.
   Skills: none

## Post-merge

1. Release and deploy only when the owner asks. The release notes say that Nixi conversations no longer connect
   to Remote Control at startup, unless settings managed by an administrator turn it on.
2. After a deploy, open a new card: it does not say "Replying…".

## Tests

- `cd bridge && npm ci --no-audit --no-fund && node --test ./*.test.js`: all pass.
- `python3 tools/test_nixi.py`: all pass.

## Rollback

Revert the commits. No stored data changes.

## Deviations

None yet.

## Evidence

- 1: b3a5647
- 1: `node --test brief.test.js settings-model.test.js` → 19 pass, 0 fail
- 1 red: `node --test brief.test.js` → without the setting, the Mechanic, Guide and Light mode tests fail
- 2: 21d3f6a
- 2 red: `node --test settings-model.test.js` → without the condition, 'Replying…' !== ''
- 3: `bridge.js at 638279c (master), adapter 0.120.1, Claude Code 2.1.358, Guide, nothing sent` → ready after 3.7 s, connected 0.8 s later, 1 text event, alive to the end
- 3: `bridge.js at ae620ac (this branch), same versions, at the same time, Guide, nothing sent` → ready after 3.7 s, no connection and no text event in 15 s, alive to the end
- 3: `/remote-control sent once on this branch, Guide` → it connected; run closed, follow-up issue #292
- O1: `the two comparison runs above` → master connects, this branch does not
- O2: `node --test settings-model.test.js` → status unchanged with no open question, text handed on in every case
- O3: `the red runs above` → each test fails without its fix
- O3: `node --test ./*.test.js` → all pass; `mode-guard` and `signin` ran on their own, because a time limit of the first run cut them off
- O3: `python3 tools/test_nixi.py` → all checks passed

## Review triage

- codex-plan r1: 4 findings
- codex-plan r1 F1 the live runs could start at the owner's saved trust level => fixed (step 3)
- codex-plan r1 F2 the comparison could pass when the changed bridge stops early => fixed (step 3)
- codex-plan r1 F3 the `/remote-control` check had no inconclusive result, and the release note promised too much => fixed (step 3, Post-merge)
- codex-plan r1 F4 the O2 test missed that the text is always handed on => fixed (step 2)
- codex-diff r1: 1 finding
- codex-diff r1 F1 the comparison did not name the branch commit and the Claude Code version => fixed (Evidence, step 3: repeated on the committed code)
