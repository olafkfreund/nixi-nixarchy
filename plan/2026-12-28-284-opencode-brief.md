---
status: draft
issue: 284
# coders: none. One small step, done by the manager.
tiers:
  1: "standard — new logic where the bridge starts OpenCode, with regression checks; the permission rules do not change"
reviewers:
  - codex (plan)  # default plan reviewer
  - codex (diff)  # default diff reviewer, another provider than the implementer
files:
  - plan/2026-12-28-284-opencode-brief.md
  - bridge/bridge.js
  - bridge/brief.test.js
  - nix/hm-module.nix  # comment
dependencies: []
---

# Plan: give OpenCode sessions Nixi's brief

## Why

Nixi's brief holds the tutor method, the Guide and Mechanic rules, "Watching" (#266) and "Pointing" (#265). OpenCode
sessions never see it. Asked through the installed bridge (nixi 0.11.0, OpenCode 1.18.31) on 2026-12-28 whether the
"Watching" section is loaded: Claude 2 of 2, Codex 2 of 2, OpenCode 0 of 5.

The bridge sets `OPENCODE_DISABLE_PROJECT_CONFIG=1` (`bridge/bridge.js:515`, #63), so that OpenCode reads no settings
from a directory the agent can write to. That also drops the `AGENTS.md` in that directory. The comment at
`bridge/bridge.js:60` says that OpenCode reads it there.

## Proposed outcome

- **O1.** An OpenCode session in Nixi's config directory gets the packaged brief.
- **O2.** OpenCode still reads no settings from that directory, and the permission rules are unchanged.
- **O3.** Without the packaged file, or in another directory, the session starts without a brief. A missing file gives
  one diagnostic.

## Design

The bridge already passes OpenCode its permission rules in `OPENCODE_CONFIG_CONTENT`. It adds the key `instructions`
there, with the path of the packaged `share/CLAUDE.md`. OpenCode loads such files itself.

- **Which file:** the plugin ships `share/CLAUDE.md` and Claude gets the same one. It has the text of `share/AGENTS.md`
  plus the part on tables and charts, so nothing has to be packaged.
- **Safe path:** the file is in the Nix store, not in the directory the agent can write to. This is the choice made for
  Claude in #275.
- **When:** only when the working directory is Nixi's config directory, as for Claude.
- **The user's own instructions** in `~/.config/opencode` stay. Tried with two files: OpenCode loaded both.

Rejected:

- Dropping `OPENCODE_DISABLE_PROJECT_CONFIG`: it reopens #63.
- Putting the text in the first message: it would show up in the conversation, and count as the user's words.

Tried on 2026-12-28 through the real bridge: OpenCode quoted the section in 3 of 3 runs, and the permission tests passed.

## Done when

| Outcome | Proven by | When |
| --- | --- | --- |
| O1 OpenCode gets the packaged brief | `brief.test.js`; the real bridge quotes the "Watching" section | pre-merge |
| O2 No settings from the directory, same rules | `trust-policy.test.js`, unchanged; a new check in `brief.test.js` | pre-merge |
| O3 No brief elsewhere, one diagnostic when it is missing | `brief.test.js` | pre-merge |

## Steps

1. `bridge/bridge.js:500`: spread `opencodeBrief()` after `opencodePermissions(askBeforeReading)`. The new function stands
   beside `claudeBrief()` (`:1078`) and returns `{ instructions: [path] }` or `{}`. Correct the comment at `:60-62`, and
   the one at `nix/hm-module.nix:441`: only Codex reads `AGENTS.md` there.
   `bridge/brief.test.js`: for OpenCode at Guide and Mechanic, the config equals the permission rules plus the packaged
   path, and `disableProjectConfig` is still `"1"`; in another directory there is no `instructions`; a missing file gives
   one diagnostic and a session. The test at `:50` keeps its claim that neither agent gets Claude's metadata.
   → verify by `cd bridge && node --test ./*.test.js`; the new tests fail without the change
   Deps: none
   Traps: `opencodePermissions()` itself stays as it is, because tests compare it exactly.
   Skills: none

## Post-merge

1. It reaches p620 and razer with the next Nixi release; that deploy is asked for separately.
2. Tick "Check whether Codex and OpenCode sessions load `AGENTS.md`" on PR #276 with these measurements.

## Tests

- `cd bridge && npm ci && node --test ./*.test.js` passes.
- `python3 -B tools/test_nixi.py` prints "all checks passed".
- `nix build .#nixi` succeeds.

## Rollback

Revert the merge.

## Deviations

None yet.

## Evidence

## Review triage
