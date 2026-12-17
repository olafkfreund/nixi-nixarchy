---
status: approved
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

**Decisions carried from the spec (including its review revision):**
- `steer()` asks the adapter to refuse when no turn is running: `_meta: { steering: { idleBehavior:
  "promptRequired" } }`.
- Only `outcome: "injected"` is success. Every other result acks `{ ok: false, outcome, message }`:
  - `promptRequired`, `startedNewTurn`, `failed`, a missing outcome (`outcome: null`) and any unknown value;
  - a rejected request (`outcome: null`, with the error's message).
  - The `"failed"` throw goes, so one path builds every failure ack.
- **Each `steer` ack echoes the message's `id`** (a string, or `null` when the message had none). The companion
  matches acks to steers by it. Every steer ack carries it, including the existing refusals: no session, no
  running turn, unsupported, Codex at Guide.
- `ready` gains `steeringIdleSafe: true` on the normal path (`bridge.js:716-717`) and `false` on the
  Codex-at-Guide refusal path (`:660`). The companion steers only when it is true.
- Nothing else changes. The existing refusals keep their messages.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 words typed while he works join the running task | `steer-bridge.test.js`: a steer during a held turn reaches the agent with `idleBehavior: "promptRequired"` and acks `ok: true`, `outcome: "injected"` | pre-merge |
| O3 words that can't be passed on are reported, nothing runs twice | `steer-bridge.test.js`: an adapter answering `startedNewTurn` or `promptRequired` gives `ok: false`; `ready` says `steeringIdleSafe: true` | pre-merge |

O2, O4 and O5 are the companion's (olafkfreund/nixoarchy-snowflake#196).

## Steps

1. `bridge/bridge.js:801-812`, `:1029`, `:1046-1049`, `:660`, `:716-717`; `bridge/testing/fake-agent.js`; a new
   `bridge/steer-bridge.test.js`.
   - **`steer(text, id)`:** add the `_meta` above to the `_session/steering` request. Ack
     `{ ok: true, outcome: "injected", id }` only for `"injected"`. Any other outcome, a missing one, or a
     rejected request acks `{ ok: false, outcome: <value or null>, id, message }`. For a not-injected outcome
     the message is "The task had already finished". The dispatch (`:1046-1049`) and the Codex-at-Guide refusal
     (`:1029`) pass `id` into every steer ack.
   - **`ready`:** add `steeringIdleSafe` as above.
   - **Fake agent:**
     - `FAKE_AGENT_STEERING=<outcome>`: when set, `initialize` adds `_meta: { steering: { supported: true } }`.
     - A `_session/steering` handler logs `{ method: "steer", text, meta }` and answers `{ outcome }` with the
       value named. One exception: `injected` with no turn running answers `promptRequired` when the request
       asked for it and `startedNewTurn` otherwise, as the real adapter does (`acp-agent.js:2027-2062`).
     - Find how the SDK routes an underscore method on `AgentSideConnection` (`extMethod`) before writing it.
     - **A deterministic held turn:** a prompt containing `HOLD_TURN` logs `{ method: "prompt", … }`, installs its
       cancel handler, and then sends one `agent_message_chunk` ("holding"). The bridge prints that as a
       `text` event, which wakes `until`. It then waits for `cancel`, with no tool call. `WAIT_STOP` works only
       inside the tool-call path (`fake-agent.js:192-205`).
     - **A settled turn the bridge still runs:** a prompt containing `SETTLED_TURN` does the same, but marks the
       fake's own turn as settled before it waits, the way the adapter's turn settles first. A steer then
       meets the fake's idle branch: `promptRequired` when the request opted in, else `startedNewTurn` plus a
       logged `{ method: "newTurn" }`.
     - `FAKE_AGENT_STEERING=none` answers `{}`, and `=reject` rejects the request with an error.
   - **Test** (`steer-bridge.test.js`), with `runBridge` (`bridge/testing/run-bridge.js`). Each case sends the
     prompt with its callback's `write`, uses `until` to wait for the fake's `prompt` log line, then writes the
     steer, waits for its ack, and stops the turn:
     - (a) `ready` has `steeringSupported: true` and `steeringIdleSafe: true`;
     - (b) a steer `{ id: "s1" }` during the held turn: the agent log shows the text and
       `idleBehavior: "promptRequired"`, and the ack is `ok: true`, `outcome: "injected"`, `id: "s1"`;
     - (c) with `FAKE_AGENT_STEERING=startedNewTurn`, `promptRequired`, `failed` and `weird` in turn: the
       fake logged the steer, and the ack is `ok: false` with that exact `outcome` and the id;
     - (d) `none` gives `ok: false`, `outcome: null` and the id. `reject` gives `ok: false`, `outcome: null`,
       the error's message and the id;
     - (d2) the idle race, with `injected` and a `SETTLED_TURN` prompt: the ack is `ok: false`,
       `outcome: "promptRequired"`, with the id, and the fake logged no `newTurn`;
     - (d3) after `ready` with no prompt, a steer is refused by the bridge's no-turn guard, and the ack carries
       the id. A steer with no `id` acks `id: null`;
     - (e) without the variable: `steeringSupported: false`, and a steer acks `ok: false` with its id
       (unchanged message);
     - (f) Codex at Guide (`NIXI_AGENT=codex`, as `trust-policy.test.js:150-170` sets it up), in its own
       sequence that starts at `ready` and sends no prompt: `ready` has `steeringIdleSafe: false`, and the
       steer refusal ack carries the id.
   → verify by `cd bridge && node --test steer-bridge.test.js && node --test` (all bridge tests).
   Red runs:
   - with the `_meta` line removed, (b) fails, and (d2) logs a `newTurn`;
   - with the check changed to reject only the named outcomes, `weird` in (c) fails;
   - with the id echo removed, (b) fails.
   Deps: none
   Traps:
   - Tests never use the real HOME: `runBridge` sets its own.
   - Held turns end only on cancel. End each test with a stop or close so no fake agent outlives it.
   - Keep `CODEX_GUIDE_REFUSAL` and the trust-policy tests' steer refusal message (`trust-policy.test.js:159-168`).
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

- 1: `cd bridge && node --test steer-bridge.test.js` → 12 pass, 0 fail
- 1: `cd bridge && node --test` → 345 pass, 0 fail
- 1: `nix flake check` → exit 0
- 1 red: `cd bridge && node --test steer-bridge.test.js` with the `_meta` line removed → fail 2: (b) meta missing `idleBehavior: 'promptRequired'`, (d2) actual `[ { method: 'newTurn' } ]`
- 1 red: `cd bridge && node --test steer-bridge.test.js` with only the named outcomes rejected → fail 1: "(c) agent outcome weird fails with its outcome and id"
- 1 red: `cd bridge && node --test steer-bridge.test.js` with the success id echo removed → fail 1: expected `id: 's1'` on the injected ack
- O1: `cd bridge && node --test steer-bridge.test.js` → (b) injected with `idleBehavior: "promptRequired"`, ok, id echoed
- O3: `cd bridge && node --test steer-bridge.test.js` → (c), (d), (d2), (d3), (e), (f) pass: every non-injected result acks ok false with its id

## Review triage

- codex-plan r1: 3 findings
- codex-plan r1 F1 [blocker] The negative cases can pass for the wrong reason: WAIT_STOP holds only tool-call turns, so the bridge's no-turn guard answers => fixed (HOLD_TURN held turn, write/until sequence, the fake must log the steer and the ack must carry the configured outcome)
- codex-plan r1 F2 The failure-ack shape conflicts (outcome kept versus the failed throw); unknown outcomes untested => fixed (one ack shape for every failure, `weird` and missing outcomes in (c) and (d))
- codex-plan r1 F3 The refusal-path steeringIdleSafe flag lacks a check => fixed (case (f))
- codex-plan r2: 3 findings
- codex-plan r2 F1 [blocker] The held-turn tests can time out: until wakes only on bridge stdout, not the agent log; case (f) needs its own sequence => fixed (HOLD_TURN sends a chunk after installing its cancel handler; (f) starts at ready)
- codex-plan r2 F2 No test enters the idle-race branch => fixed (SETTLED_TURN, case (d2); the _meta red run must log a newTurn)
- codex-plan r2 F3 Some failure paths can drop the id undetected => fixed (ids asserted in (d); reject case; idle refusal and id-less steer in (d3))
- claude-diff r1: 3 findings
- claude-diff r1 F1 (d2) does not check that the bridge itself sent no second prompt => fixed (one more assertion in (d2); it fails when a promptRequired steer is retried as a prompt)
- claude-diff r1 F2 "failed" and unknown outcomes ack "The task had already finished", which is wrong for "failed" => rejected: the plan sets this one message on purpose, and the companion never shows the bridge's text (its page ticks its own refusal line)
- claude-diff r1 F3 a non-string id is echoed as null, untested => rejected: the plan says a string or null, and the companion only sends random string ids
