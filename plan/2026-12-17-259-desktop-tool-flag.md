---
status: approved
issue: 259
coders: {}
tiers:
  1: "standard — one small pure function with its own test; display metadata only"
  2: "standard — one field on an existing event, with a bridge regression test"
reviewers:
  - "codex (plan) — agent-team plan reviewer: both steps are standard, not light"
  - "codex (diff) — agent-team diff reviewer: the manager (Claude) implements, so another provider reviews"
files:
  - plan/2026-12-17-259-desktop-tool-flag.md
  - bridge/desktop-tool.js           # new
  - bridge/desktop-tool.test.js      # new
  - bridge/desktop-bridge.test.js    # new
  - bridge/bridge.js
  - bridge/testing/fake-agent.js
dependencies: []
---

# Plan: Mark the tool events of ai-mirror's acting tools

## Why

The companion wants to show how long a request took until the agent first acted on the desktop
(olafkfreund/nixoarchy-snowflake#198, outcome O2; its spec is approved). The bridge's tool event carries only a
title, a status and an id (`bridge/bridge.js:533-538`), and a title cannot name a tool reliably. So the
companion cannot tell a desktop tool call from any other.

## Proposed outcome

- **O1.** A tool call to one of ai-mirror's acting tools (`input`, `a11y_act`, `window`, `launch`, and
  `clipboard` when it writes) carries `desktop: true` from the first event on which the bridge can recognise
  it, and on every later event of that call, including the one that says it finished. For `input`, `a11y_act`,
  `window` and `launch` that is the first event that carries the tool's name. For `clipboard` it is the first
  event whose input says `action: "write"`, which can be later than the first event.
- **O2.** Every other tool event has no `desktop` field: read-only ai-mirror tools, a clipboard read, tools of
  any other MCP server, built-in tools, and any call whose tool name the adapter did not give.
- **O3.** The flag marks a desktop tool **call**, not that it ran. A call that is refused never gives an event
  with both `desktop: true` and status `completed`. Permission decisions and cards are unchanged.

## Design

- **Where the name comes from.** claude-agent-acp 0.114.0 writes `_meta.claudeCode.toolName` on the first
  `tool_call` and again on the update that carries the complete input (its `dist/tool-calls/renderer.js:134-166`).
  The bridge already reads the same field on permission requests (`bridge/bridge.js:489-492`). ai-mirror is
  attached under the server name `ai-mirror` (`bridge/trust-policy.js:333`), so its tools are named
  `mcp__ai-mirror__<tool>`.
- **Streamed input.** The first `tool_call` can carry an empty `rawInput`; the action arrives in a later
  update. So a clipboard read and a clipboard write look the same on the first event. The bridge does not
  buffer events: the clipboard call is flagged from the update that first says `write`.
- **The rule,** in a new pure module `bridge/desktop-tool.js`: `isDesktopAction(toolName, rawInput)` is true
  for exactly `mcp__ai-mirror__input`, `…__a11y_act`, `…__window`, `…__launch`, and for `…__clipboard` only
  when `rawInput.action === "write"`. Anything else, and any non-string name, is false.
- **Remembering.** A later update may not repeat the name. The bridge keeps a set of tool call ids that were
  recognised, adds to it when the rule is true, and removes the id after the `completed` or `failed` event is
  built, next to `toolsInProgress` (`bridge/bridge.js:527-528`). A refused call (`:561-588`) gets no finished
  event, so its id would stay. The set is therefore also cleared at the start of every prompt, on the line
  where `toolsInProgress` is cleared (`:765`). The permission path is not touched.
- **The event.** `desktop: true` is added to the emitted `tool` event only when the id is in the set. The field
  is absent otherwise, never `false`, so older clients see no change.
- **Request, not execution.** The adapter sends the pending `tool_call` before it asks for permission
  (`dist/v1/acp-agent.js:6976-6980`), and the bridge can then refuse it (`bridge/bridge.js:585-590`). So a
  flagged `pending` event does not mean the desktop was touched. A client that wants "the agent acted" must
  require `desktop: true` **and** status `completed`. #198 does exactly that: its stage is set at the first tool
  event with `desktop: true` and status `completed`. A comment at the emit says so.
- **Not a control.** The flag is display metadata. Nothing reads it inside the bridge. It is never logged.
- **Other agents.** Only Claude can have ai-mirror attached (`MCP_CAPABLE_AGENTS`, `trust-policy.js:143`).
  Codex and OpenCode events never carry the flag. That is correct today.
- **If the adapter drops the field,** no event is flagged and the companion's stage stays absent, which #198
  allows. No diagnostic is added: the existing one (`bridge/bridge.js:489-495`) fires only when an MCP name is
  present and its server is not, so it does not cover this loss. The loss shows in #198's live check.
- **Documentation.** The repository has no list of bridge events. The field is described in a comment at the
  emit, beside the one for `toolCallId` (`bridge/bridge.js:537`).

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 a call to an acting ai-mirror tool carries `desktop: true` from the first event that can recognise it, through the finished one | `cd bridge && npm ci --no-audit --no-fund && node --test ./desktop-tool.test.js ./desktop-bridge.test.js`: the `input` call is flagged on both events; the streamed clipboard write is unflagged on its first event and flagged on the write update and on the nameless finished event | pre-merge |
| O2 every other tool event has no `desktop` field | the same command: the emitted events of a read-only ai-mirror tool, a clipboard read, another server's tool, a built-in tool and a call with no name have no `desktop` key | pre-merge |
| O3 a refused call never gives `desktop: true` with status `completed`, and permission decisions and cards are unchanged | the same command: at Guide the call is seen flagged while `pending`, then refused with the same status event and `cancelled` outcome as today and no event has both; then `cd bridge && node --test ./*.test.js` passes with no existing test changed | pre-merge |

## Steps

1. `bridge/desktop-tool.js` (new), `bridge/desktop-tool.test.js` (new): `isDesktopAction(toolName, rawInput)`
   as designed.
   → verify by `cd bridge && npm ci --no-audit --no-fund && node --test ./desktop-tool.test.js`: the four acting
   tools; clipboard with `write`, with `read`, with `{}` and with no input; each read-only tool name from
   ai-mirror; `mcp__other__input`; `mcp__ai-mirror__input_extra`; `Bash`; `undefined`, a number and an object as
   the name.
   Deps: none
   Traps: exact names, not a prefix test on the tool part. The checkout has no `bridge/node_modules`: run
   `npm ci` first. ES modules.
   Skills: none

2. `bridge/bridge.js:525-539`, `bridge/testing/fake-agent.js` (near `:156-215`), `bridge/desktop-bridge.test.js`
   (new): the id set, the field, and the comment that describes it. The fake agent gains these prompts, each a
   `tool_call` followed by a `tool_call_update` with status `completed` and **no** `_meta`:
   - `PLEASE_DESKTOP`: `toolName` `mcp__ai-mirror__input`;
   - `PLEASE_DESKTOP_READ`: `mcp__ai-mirror__windows`;
   - `PLEASE_DESKTOP_CLIPREAD`: `mcp__ai-mirror__clipboard` with `rawInput.action: "read"`;
   - `PLEASE_DESKTOP_CLIPWRITE`: `mcp__ai-mirror__clipboard` with `rawInput: {}` first, then an update with
     `_meta` and `action: "write"`, then the nameless finished update;
   - `PLEASE_DESKTOP_OTHER`: `mcp__other__input`; `PLEASE_DESKTOP_BUILTIN`: `Bash`; `PLEASE_DESKTOP_NONAME`: no
     `_meta` at all;
   - `PLEASE_DESKTOP_ASK`: the `input` tool call with id `d1`, then `requestPermission`, and a `completed`
     update only when allowed (as `PLEASE_HYPR` does, `:156-163`);
   - `PLEASE_DESKTOP_REUSE`: a built-in `Bash` call that uses the same id `d1`, with both its events.
   → verify by `cd bridge && node --test ./desktop-bridge.test.js` and then `cd bridge && node --test
   ./*.test.js`. The test asserts on the emitted events themselves (`events` from `runBridge`), with
   `"desktop" in event`, not on the classifier:
   - both events of `PLEASE_DESKTOP` have `desktop === true`;
   - `PLEASE_DESKTOP_CLIPWRITE`: first event has no key, the next two have it;
   - the read, clipboard-read, other-server, built-in and no-name calls: no event has the key;
   - `PLEASE_DESKTOP_ASK` at Guide: first, a `pending` tool event for id `d1` **has** `desktop === true` (so
     the test saw the flagged request); then the outcome is `cancelled`, the `Guide · not run` status event is
     emitted as today, and no event for `d1` has `desktop === true` with status `completed`;
   - two prompts in one session, `PLEASE_DESKTOP_ASK` (refused at Guide) and then `PLEASE_DESKTOP_REUSE`: no
     event of the second prompt has the `desktop` key, although it reuses id `d1`;
   - the fake agent's log (`agent` from `runBridge`) never holds the word `desktop` outside the prompt text;
   - all existing tests pass unchanged.
   Deps: 1
   Traps: clear the id set at the prompt start (`:765`), not in the refusal branches. Do not touch the
   permission path (`:478-510`, `:561-590`) or any policy file; if the change seems to
   need it, stop: the task is then heavy and needs an intent. Remove the id on `completed` and `failed`
   **after** the event is built, or the last event loses the flag. Never log `toolName` or the flag. `runBridge`
   deletes its temp home when it returns: read anything else inside the message callback.
   Skills: none

## Post-merge

1. Tell olafkfreund/nixoarchy-snowflake#198 that the flag has merged. The pin bump, the deploy and the check
   against the real adapter on a live session belong to #198's post-merge steps, not to this plan. This plan
   deploys nothing.

## Tests

- `cd bridge && npm ci --no-audit --no-fund && node --test ./*.test.js` → all pass.

## Rollback

Revert the merge commit. Clients treat a missing `desktop` field as "not a desktop action", so nothing else
needs to change.

## Deviations

- Step 1 and step 2 are `standard`, so the plan asks for no red run. The manager asked for test-first, so both
  were run red before the change and the results are under Evidence. No change to the design or the files.
- The whole suite was run as `node --test` (the manager's command) and not as `node --test ./*.test.js`. Both
  pick up the same test files; 360 tests ran.

## Evidence

- 1 red: `cd bridge && npm ci --no-audit --no-fund && node --test ./desktop-tool.test.js`, before
  `desktop-tool.js` existed → `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '…/bridge/desktop-tool.js'`.
- 1: `cd bridge && node --test ./desktop-tool.test.js` → `tests 5`, `pass 5`, `fail 0`.
- 2 red: `cd bridge && node --test ./desktop-bridge.test.js`, with the fake-agent cases added and `bridge.js`
  unchanged → `tests 10`, `pass 7`, `fail 3`. The three failures are the input call (`'absent', 'absent'`
  where `true, true` is expected), the streamed clipboard write, and the Guide case that requires a `pending`
  event with `desktop === true`. The seven negative cases already pass, as they must.
- 2: `cd bridge && node --test ./desktop-tool.test.js ./desktop-bridge.test.js` → `tests 15`, `pass 15`,
  `fail 0`. Then `cd bridge && node --test` → `tests 360`, `pass 360`, `fail 0`, `cancelled 0`, `skipped 0`,
  with no existing test file changed. Node v24.22.3.

## Review triage

- codex-plan r1: 5 findings
- codex-plan r1 F1 [blocker] O1 cannot hold for a streamed clipboard write: the first event can have an empty
  input => fixed (O1 now starts at the first event that can recognise the call; a streamed clipboard-write case
  with a nameless finished event is in step 2)
- codex-plan r1 F2 [blocker] the flag marks a request before it is known to run; a refused call could count as
  the first desktop action => fixed (new O3 and "Request, not execution": clients need `desktop: true` and
  `completed`, which is what #198's approved spec uses; a refused case is in step 2)
- codex-plan r1 F3 O2 and O3 promised event-level and log assertions that step 2 did not have => fixed (step 2
  asserts on emitted events for each negative case; the log check names the fake agent's log from `runBridge`;
  the unnamed "bridge log" claim is removed)
- codex-plan r1 F4 post-merge held a pin bump and a deploy while the plan declares no heavy step => fixed
  (rollout moved to #198's post-merge; this plan deploys nothing)
- codex-plan r1 F5 the existing diagnostic covers a different failure => fixed (rationale corrected: no
  diagnostic covers a dropped tool name)
- codex-plan r1 note: the README event-list anchor was refuted => fixed (step 3 removed; the field is
  documented in a comment at the emit, in step 2)
- codex-plan r2: 2 findings
- codex-plan r2 F1 kept call ids outlive their turn when a refused call never gets a finished event => fixed
  (the set is cleared at the prompt start beside `toolsInProgress`, `bridge/bridge.js:765`; a two-prompt case
  with a reused id is in step 2)
- codex-plan r2 F2 the O3 check could pass without ever seeing the flagged request => fixed (step 2 first
  requires a `pending` event with `desktop === true` for the refused call's id)
- codex-diff r1: 1 finding
- codex-diff r1 F1 the ten bridge integration cases could not be verified: runBridge hit EROFS in the reviewer's read-only sandbox (bridge/testing/run-bridge.js:29) => rejected: environment, not the diff; the lead ran `cd bridge && node --test` → 360/360, and the in-place red run (HEAD~1 bridge.js) → desktop-bridge.test.js 7 pass, 3 fail
