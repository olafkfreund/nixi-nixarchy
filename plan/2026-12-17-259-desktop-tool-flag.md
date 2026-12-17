---
status: draft
issue: 259
coders: {}
tiers:
  1: "standard — one small pure function with its own test; display metadata only"
  2: "standard — one field on an existing event, with a bridge regression test"
  3: "light — documentation of the event field"
reviewers:
  - "codex (plan) — agent-team plan reviewer: steps 1 and 2 are not light"
  - "codex (diff) — agent-team diff reviewer: the manager (Claude) implements, so another provider reviews"
files:
  - plan/2026-12-17-259-desktop-tool-flag.md
  - bridge/desktop-tool.js           # new
  - bridge/desktop-tool.test.js      # new
  - bridge/desktop-bridge.test.js    # new
  - bridge/bridge.js
  - bridge/testing/fake-agent.js
  - README.md
dependencies: []
---

# Plan: Mark the tool events of ai-mirror's acting tools

## Why

The companion wants to show how long a request took until the agent first acted on the desktop
(olafkfreund/nixoarchy-snowflake#198, outcome O2; its spec is approved). The bridge's tool event carries only a
title, a status and an id (`bridge/bridge.js:533-538`), and a title cannot name a tool reliably. So the
companion cannot tell a desktop action from any other tool call.

## Proposed outcome

- **O1.** A tool event for one of ai-mirror's acting tools (`input`, `a11y_act`, `window`, `launch`, and
  `clipboard` when it writes) carries `desktop: true`, on every event of that call, including the one that
  says it finished.
- **O2.** Every other tool event has no `desktop` field: read-only ai-mirror tools, a clipboard read, tools of
  any other MCP server, built-in tools, and any call whose tool name the adapter did not give.
- **O3.** Permission decisions, the cards and the logs are unchanged.

## Design

- **Where the name comes from.** claude-agent-acp puts the tool's name in `_meta.claudeCode.toolName` on tool
  call updates (the bridge already reads it on permission requests, `bridge/bridge.js:489-492`; adapter
  0.114.0 reads the same field on `tool_call` updates). ai-mirror is attached under the server name
  `ai-mirror` (`bridge/trust-policy.js:333`), so its tools are named `mcp__ai-mirror__<tool>`.
- **The rule,** in a new pure module `bridge/desktop-tool.js`: `isDesktopAction(toolName, rawInput)` is true
  for exactly `mcp__ai-mirror__input`, `…__a11y_act`, `…__window`, `…__launch`, and for `…__clipboard` only
  when `rawInput.action === "write"`. Anything else, and any non-string name, is false.
- **Remembering.** A later `tool_call_update` may not repeat the name. The bridge keeps a set of tool call ids
  that were desktop actions, adds to it when the rule is true, and removes the id when the call is `completed`
  or `failed`, next to `toolsInProgress` (`bridge/bridge.js:527-528`). A refused call (`:561-588`) may leave
  its id in the set; ids are unique per call, so a stale id marks nothing.
- **The event.** `desktop: true` is added to the emitted `tool` event only when the id is in the set. The field
  is absent otherwise, never `false`, so older clients see no change.
- **Not a control.** The flag is display metadata. Nothing reads it inside the bridge. It is never logged.
- **Other agents.** Only Claude can have ai-mirror attached (`MCP_CAPABLE_AGENTS`, `trust-policy.js:143`).
  Codex and OpenCode events never carry the flag. That is correct today.
- **If the adapter drops the field,** the flag goes quiet and the companion's stage is absent, which #198
  allows. No diagnostic is added for that; the existing one for MCP names covers the same loss
  (`bridge/bridge.js:492-494`).

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 tool events of ai-mirror's acting tools carry `desktop: true`, including the finished one | `cd bridge && npm ci --no-audit --no-fund && node --test ./desktop-tool.test.js ./desktop-bridge.test.js`: the fake agent's desktop call gives `desktop: true` on both its events | pre-merge |
| O2 every other tool event has no `desktop` field | the same command: a read-only ai-mirror tool, a clipboard read, another server's tool and a call with no name have no `desktop` key | pre-merge |
| O3 permission decisions, cards and logs are unchanged | `cd bridge && node --test ./*.test.js` passes with no existing test changed, and the bridge test finds no `desktop` in `agent.log` or the bridge's log | pre-merge |

## Steps

1. `bridge/desktop-tool.js` (new), `bridge/desktop-tool.test.js` (new): `isDesktopAction(toolName, rawInput)`
   as designed.
   → verify by `cd bridge && npm ci --no-audit --no-fund && node --test ./desktop-tool.test.js`: the four acting
   tools; clipboard write and read; each read-only tool name from ai-mirror; `mcp__other__input`;
   `mcp__ai-mirror__input_extra`; `undefined`, a number and an object as the name; `rawInput` missing.
   Deps: none
   Traps: exact names, not a prefix test on the tool part. The checkout has no `bridge/node_modules`: run
   `npm ci` first. ES modules.
   Skills: none

2. `bridge/bridge.js:525-539`, `bridge/testing/fake-agent.js` (near `:185-215`), `bridge/desktop-bridge.test.js`
   (new): the id set and the field. The fake agent gains `PLEASE_DESKTOP` (a `tool_call` with
   `_meta.claudeCode.toolName: "mcp__ai-mirror__input"`, then a `tool_call_update` with status `completed` and
   no `_meta`) and `PLEASE_DESKTOP_READ` (the same with `mcp__ai-mirror__windows`).
   → verify by `cd bridge && node --test ./desktop-bridge.test.js` and then `cd bridge && node --test
   ./*.test.js`: both events of the desktop call carry `desktop: true`; the read call's events have no `desktop`
   key; all existing tests pass unchanged.
   Deps: 1
   Traps: do not touch the permission path (`:478-510`) or any policy file; if the change seems to need it,
   stop: the task is then heavy and needs an intent. Remove the id on `completed` and `failed` **after** the
   event is built, or the last event loses the flag. Never log `toolName` or the flag.
   Skills: none

3. `README.md` (the bridge's event list): one line for `desktop` on the `tool` event: what sets it, that it is
   absent otherwise, and that it is not a security signal.
   → verify by reading the rendered section; `cd bridge && node --test ./desktop-bridge.test.js` still passes.
   Deps: 2
   Traps: if the README has no event list, add the line next to where `toolCallId` is described in the bridge's
   own comments and say so under Deviations.
   Skills: none

## Post-merge

1. Bump the nixi-nixarchy pin where the companion's bridge comes from and deploy to p620.
2. With a live Claude session at Mechanic and ai-mirror attached, ask for one desktop action and check the
   bridge's `tool` event carries `desktop: true`. This is the only check against the real adapter.
3. Tell olafkfreund/nixoarchy-snowflake#198 that the flag has shipped, so its post-merge check can run.

## Tests

- `cd bridge && npm ci --no-audit --no-fund && node --test ./*.test.js` → all pass.

## Rollback

Revert the merge commit. Clients treat a missing `desktop` field as "not a desktop action", so nothing else
needs to change.

## Deviations

## Evidence

## Review triage
