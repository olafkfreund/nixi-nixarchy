---
status: approved
issue: 261
coders: {}
tiers:
  1: "light — one condition in one function plus a fixture timing change, with the existing test as the check"
reviewers:
  - "claude (diff) — agent-team diff reviewer: a fresh Claude, given only this plan, the diff and the contract"
files:
  - plan/2026-12-17-261-stderr-long-line.md
  - bridge/bridge.js
  - bridge/testing/fake-agent.js
dependencies: []
---

# Plan: Drop a long agent stderr line however it arrives

## Why

The bridge drops an agent stderr line longer than 64 KB, with one fixed notice, so a progress bar or a base64 run
never reaches the companion whole (#244). It checks the limit only on the unfinished tail of the stream
(`bridge/bridge.js:426`). When the line's newline arrives in the same chunk as its end, the loop over complete
lines (`bridge/bridge.js:422-425`) passes the whole line on, with no notice. A Linux pipe chunk is at most 64 KB,
which is not over the limit, so a 100 KB line is often sent in full. CI has failed on this since aee1cd7
(`bridge/images-bridge.test.js:114`).

## Proposed outcome

- **O1.** An agent stderr line over 64 KB never reaches the companion, and produces exactly one notice, whether
  its end arrives in the chunk that crossed the limit or in a later one.

## Design

- In the loop over complete lines, treat a line longer than `STDERR_LINE_MAX` like a dropped tail: emit the notice
  unless this line's notice was already sent (`stderrDropping`), and skip it.
- Make the red run deterministic: the fake's `flood` case writes exactly 64 KB, waits 50 ms so the reader holds a
  tail of exactly the limit, then writes the rest of the line, the newline and `AFTERFLOOD`. Today that sends the
  whole line; the existing test then fails every time instead of sometimes.
- Rejected: raising the limit or checking `>=` at line 426 only. Both still pass a line whose end shares a chunk
  with the rest of it.
- Risk: none outside stderr diagnostics; stdout and the protocol are untouched.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 a long stderr line is dropped with one notice however it arrives | `cd bridge && node --test ./images-bridge.test.js` | pre-merge |

## Steps

1. `bridge/testing/fake-agent.js:128-133` (the `flood` timing) and `bridge/bridge.js:422-425` (the length check
   in the loop) → verify by `cd bridge && npm ci --no-audit --no-fund && node --test ./images-bridge.test.js`,
   then the whole suite `node --test`.
   Red: with only the fake changed, `images-bridge.test.js` fails "an endless stderr line is dropped…".
   Deps: none
   Traps: keep `scrub` on every line that is passed on; the notice text stays exactly
   `[a long agent stderr line was omitted]`, which the test matches.
   Skills: none

## Post-merge

1. Rebase PR #260 so its CI runs on the fixed master.

## Tests

`cd bridge && npm ci --no-audit --no-fund && node --test` → all pass.

## Rollback

Revert the commit.

## Deviations

None yet.

## Evidence

- 1: `cd bridge && npm ci --no-audit --no-fund && node --test ./images-bridge.test.js` → pass 9, fail 0 (three runs); `node --test` → 345 pass, 0 fail
- 1 red: `cd bridge && node --test ./images-bridge.test.js` with only the fake's flood timing changed → pass 8, fail 1 (three runs out of three)
- O1: `cd bridge && node --test ./images-bridge.test.js` → pass 9, fail 0

## Review triage
- claude-diff r1: 3 findings
- claude-diff r1 F1 the plan's line anchors for the loop and the tail check point at the patched file, not origin/master => rejected: the anchors are approved plan content and still name the right code; the reviewer located both
- claude-diff r1 F2 the notice text appears twice in the stderr reader => rejected: the two copies sit four lines apart in one handler, and the test pins the exact text
- claude-diff r1 F3 the limit counts UTF-16 characters, not bytes => rejected: unchanged by this fix and consistent with the existing tail check; the limit is a size guard, not an exact byte budget
