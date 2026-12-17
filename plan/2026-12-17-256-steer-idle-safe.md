---
status: draft
issue: 256
spec: "olafkfreund/nixoarchy-snowflake: spec/2026-12-17-196-steer-running-task.md (approved, 8b22434)"
tiers:
  1: "heavy — concurrency: a steer racing a turn's end must never start a turn nobody reads"
coders:
  1: codex   # independent (no Deps, its own check) and small tricky logic → Codex (Team policy default routing)
reviewers:
  - "codex (plan) — agent-team plan reviewer: step 1 is heavy"
  - "claude (diff) — agent-team diff reviewer: Codex implements step 1"
files:
  - plan/2026-12-17-256-steer-idle-safe.md
  - bridge/bridge.js
  - bridge/testing/fake-agent.js
  - bridge/steer-bridge.test.js   # new
dependencies: []
---

# Plan: Steering never starts a turn on its own

The bridge half of olafkfreund/nixoarchy-snowflake#196 (roadmap C2). Its intent and spec are approved in that repo
(`intent/` and `spec/2026-12-17-196-steer-running-task.md`). The spec's "idle race" section allows this one bridge
change, which amends the intent's "no change to the bridge".

**Decisions carried from the spec:**
- `steer()` asks the adapter to refuse when no turn is running: `_meta: { steering: { idleBehavior:
  "promptRequired" } }`.
- Only `outcome: "injected"` is success. Any other outcome (`promptRequired`, `startedNewTurn`, missing) acks
  `ok: false` with a message, and the outcome is kept in the ack.
- `ready` gains `steeringIdleSafe: true` on the normal path (`bridge.js:716-717`) and `false` on the
  Codex-at-Guide refusal path (`:660`). The companion steers only when this is true.
- Nothing else changes: the existing refusals (no session, no running turn, unsupported, Codex at Guide) stay
  as they are.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 words typed while he works join the running task | `steer-bridge.test.js`: a steer during a held turn reaches the agent with `idleBehavior: "promptRequired"` and acks `ok: true`, `outcome: "injected"` | pre-merge |
| O3 words that can't be passed on are reported, nothing runs twice | `steer-bridge.test.js`: an adapter answering `startedNewTurn` or `promptRequired` gives `ok: false`; `ready` says `steeringIdleSafe: true` | pre-merge |

O2, O4 and O5 are the companion's (olafkfreund/nixoarchy-snowflake#196).

## Steps

1. `bridge/bridge.js:801-812`, `:660`, `:716-717`; `bridge/testing/fake-agent.js`; a new
   `bridge/steer-bridge.test.js`.
   - **`steer()`:** add the `_meta` above to the `_session/steering` request. Ack `ok: true, outcome` only for
     `"injected"`, else `ack("steer", false, { outcome, message: "The task had already finished" })`.
     Keep the existing throw for `"failed"` and the existing refusals.
   - **`ready`:** add `steeringIdleSafe` as above.
   - **Fake agent:** `FAKE_AGENT_STEERING=injected|startedNewTurn|promptRequired`.
     - When set, `initialize` adds `_meta: { steering: { supported: true } }`.
     - A `_session/steering` handler logs `{ method: "steer", text, meta }` and answers the outcome named,
       except `"injected"` with no turn running, which answers `"promptRequired"` when the request asked for it
       and `"startedNewTurn"` otherwise, as the real adapter does.
     - Find how the SDK routes an underscore method on `AgentSideConnection` (`extMethod`) before writing it.
   - **Test**, with `runBridge` from `bridge/testing/run-bridge.js` and a prompt containing `WAIT_STOP` to hold
     the turn open:
     - (a) `ready` has `steeringSupported: true` and `steeringIdleSafe: true`;
     - (b) a steer during the held turn: the agent log shows the text and `idleBehavior: "promptRequired"`, and
       the ack is `ok: true`, `outcome: "injected"`;
     - (c) with `FAKE_AGENT_STEERING=startedNewTurn`: the ack is `ok: false`;
     - (d) with `promptRequired`: the ack is `ok: false`;
     - (e) without the variable: `steeringSupported: false`, and a steer acks `ok: false` (unchanged).
   → verify by `cd bridge && node --test steer-bridge.test.js && node --test` (all bridge tests).
   Red runs:
   - with the `_meta` line removed, (b) fails;
   - with the outcome check removed, (c) fails.
   Deps: none
   Traps:
   - Tests never use the real HOME: `runBridge` sets its own.
   - `WAIT_STOP` turns end only on cancel; end each test with a stop or close so no fake agent outlives it.
   - Keep `CODEX_GUIDE_REFUSAL` and the trust-policy tests' steer refusal (`trust-policy.test.js:159-168`)
     unchanged.
   Skills: none

## Post-merge

1. olafkfreund/nixoarchy-snowflake#196 bumps its own pin and steers only when `steeringIdleSafe` is true.
2. nixos_config bumps `nixi` with the companion change. The deploy is the companion's.

## Tests

- `cd bridge && node --test` → all pass.
- `nix flake check` → passes.

## Rollback

Revert the PR. The companion then sees no `steeringIdleSafe` and never steers.

## Deviations

None yet.

## Evidence

## Review triage
