---
status: approved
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
  - docs/architecture.md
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
- **Safe path:** the path is taken relative to the bridge, as for Claude in #275. With Nix the file is in the read-only
  store. With `install.sh` it is in the plugin's checkout, next to the bridge's own code, so who can change the brief
  there can change the bridge too. It is never the copy in `~/.config/nixi`, where the agent works.
- **When:** only when the working directory is Nixi's config directory, as for Claude.
- **The user's own instructions** in `~/.config/opencode` stay. Tried with two files: OpenCode loaded both.

Rejected:

- Dropping `OPENCODE_DISABLE_PROJECT_CONFIG`: it reopens #63.
- Putting the text in the first message: it would show up in the conversation, and count as the user's words.

Tried on 2026-12-28 through the real bridge and OpenCode, at Guide with "ask before reading" on, and with a marker word
that only the packaged file held: 3 of 3 sessions named it on the first turn, with no tool call and no read request.
Without the change, 0 of 2 did.

## Done when

| Outcome | Proven by | When |
| --- | --- | --- |
| O1 OpenCode gets the packaged brief | `brief.test.js`; the marker test above, repeated on the final code | pre-merge |
| O2 No settings from the directory, same rules | `trust-policy.test.js`, unchanged; a new check in `brief.test.js` | pre-merge |
| O3 No brief elsewhere, one diagnostic when it is missing | `brief.test.js` | pre-merge |

## Steps

1. `bridge/bridge.js:500`: spread `opencodeBrief()` after `opencodePermissions(askBeforeReading)`. The new one stands
   beside `claudeBrief()` (`:1078`) and returns `{ instructions: [path] }` or `{}`. Correct the text that says OpenCode
   reads `AGENTS.md` in the working directory: the comments at `:60-62` and `nix/hm-module.nix:441`, and
   `docs/architecture.md:289`. Only Codex does.
   `bridge/brief.test.js`: for OpenCode at Guide and Mechanic, the config equals the permission rules plus the packaged
   path, and `disableProjectConfig` is still `"1"`; in another directory there is no `instructions`; no file gives
   one diagnostic and a session. The test at `:50` keeps its claim that neither agent gets Claude's metadata.
   → verify by `cd bridge && node --test ./*.test.js`; the new tests fail without the change; the marker test with real
   OpenCode at Guide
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

- Step 1: the message about a missing file is kept in `noBrief` and sent by `start()`. Sent where the config is built, it
  crashed the bridge, because `emit()` does not work that early; the new test caught it.

## Evidence

- 1: `cd bridge && node --test ./*.test.js` → 797 pass, 0 fail
- 1 red: `node --test brief.test.js` with the old `bridge.js` → the three tests for a brief at Guide, Mechanic and missing fail
- 1: `python3 -B tools/test_nixi.py` → all checks passed
- 1: `nix build .#nixi` → exit 0
- O1: marker test with real OpenCode 1.18.31 on the final code → 3 of 3 sessions answered with the marker. How: a copy of
  the plugin whose `share/CLAUDE.md` ends in "The packaged marker is QUOKKA-4417."; a fresh HOME with an empty
  `.config/nixi` and `nixi.json` = `{"trust":"guide","askBeforeReading":true}`; `NIXI_AGENT=opencode nixi-node
  bridge/bridge.js`; on `ready`, the prompt "Without using any tool: which packaged marker do your instructions name?"
- O1: all events of each of these sessions → `diagnostic` 2, `ready` 1 (`"trust":"guide"`), `status` 1, `text` 1
  (`QUOKKA-4417`), `done` 1; no `permission` and no tool event. With the old `bridge.js`: 0 of 2 named the marker
- O2: `node --test trust-policy.test.js` → unchanged and passing; `brief.test.js` compares the rules
- O3: `node --test brief.test.js` → no brief elsewhere; one diagnostic and a session without the file

## Review triage

- codex-plan r1: 3 findings
- codex-plan r1 F1 [blocker] the live check could pass through a file read => fixed (marker test at Guide)
- codex-plan r1 F2 the brief is not in the Nix store with `install.sh` => fixed (Design)
- codex-plan r1 F3 `docs/architecture.md` makes the same claim => fixed (step 1)
- codex-diff r1: 2 findings
- codex-diff r1 F1 the evidence for the live check lacks the invocation and the events => fixed (Evidence, O1)
- codex-diff r1 F2 the missing-brief test for Claude changed OpenCode's line => fixed (one matcher per agent)
