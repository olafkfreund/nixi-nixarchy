import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";

const text = "add one more detail";
const steer = { type: "steer", text, id: "s1" };
const isSteerAck = (e) => e.type === "ack" && e.of === "steer";
const ready = (events) => events.find((e) => e.type === "ready");
const finished = "The task had already finished";

function runSteer(outcome, prompt = "HOLD_TURN") {
  return runBridge({
    env: outcome === undefined ? {} : { FAKE_AGENT_STEERING: outcome },
    messages: [async ({ home, write, until }) => {
      write({ type: "prompt", text: prompt });
      await until((e) => e.type === "text" && e.text === "holding"
        && readFileSync(join(home, "agent.log"), "utf8").includes('"method":"prompt"'), "the held prompt");
      write(steer);
      await until(isSteerAck, "steer acknowledgement");
      write({ type: "cancel" });
      await until((e) => e.type === "done", "cancelled turn");
    }],
  });
}

function assertAck(events, { ok = false, outcome = null, id = steer.id, ...extra }) {
  assert.deepEqual(events.filter(isSteerAck), [{ type: "ack", of: "steer", ok, outcome, id, ...extra }]);
}

test("(a) ready advertises supported, idle-safe steering", async () => {
  const { events } = await runBridge({ env: { FAKE_AGENT_STEERING: "injected" } });
  assert.equal(ready(events).steeringSupported, true);
  assert.equal(ready(events).steeringIdleSafe, true);
});

test("(b) a steer during a held turn is injected and echoes its id", async () => {
  const { agent, events } = await runSteer("injected");
  assert.deepEqual(agent.filter((e) => e.method === "steer"), [
    { method: "steer", text, meta: { steering: { idleBehavior: "promptRequired" } } },
  ]);
  assertAck(events, { ok: true, outcome: "injected" });
});

for (const outcome of ["startedNewTurn", "promptRequired", "failed", "weird"]) {
  test(`(c) agent outcome ${outcome} fails with its outcome and id`, async () => {
    const { agent, events } = await runSteer(outcome);
    assert.equal(agent.find((e) => e.method === "steer")?.text, text);
    assertAck(events, { outcome, message: finished });
  });
}

for (const [outcome, message] of [["none", finished], ["reject", "Fake steering rejected"]]) {
  test(`(d) ${outcome} fails with a null outcome and the id`, async () => {
    const { agent, events } = await runSteer(outcome);
    assert.equal(agent.find((e) => e.method === "steer")?.text, text);
    assertAck(events, { message });
  });
}

test("(d2) a steer after the adapter settled cannot start a new turn", async () => {
  const { agent, events } = await runSteer("injected", "SETTLED_TURN");
  assert.equal(agent.find((e) => e.method === "steer")?.text, text);
  assert.deepEqual(agent.filter((e) => e.method === "newTurn"), []);
  assert.equal(agent.filter((e) => e.method === "prompt").length, 1, "a refused steer is never retried as a prompt");
  assertAck(events, { outcome: "promptRequired", message: finished });
});

test("(d3) idle refusals echo the id or null", async () => {
  const { agent, events } = await runBridge({
    env: { FAKE_AGENT_STEERING: "injected" },
    messages: [async ({ write, until, events }) => {
      write(steer);
      await until(isSteerAck, "idle steer acknowledgement");
      write({ type: "steer", text });
      await until(() => events.filter(isSteerAck).length === 2, "id-less steer acknowledgement");
    }],
  });
  assert.deepEqual(agent.filter((e) => e.method === "steer"), []);
  const refusal = { type: "ack", of: "steer", ok: false, outcome: null, message: "There is no active turn to steer" };
  assert.deepEqual(events.filter(isSteerAck), [{ ...refusal, id: steer.id }, { ...refusal, id: null }]);
});

test("(e) an unsupported agent refuses a steer with its id", async () => {
  const { agent, events } = await runSteer();
  assert.equal(ready(events).steeringSupported, false);
  assert.deepEqual(agent.filter((e) => e.method === "steer"), []);
  assertAck(events, { message: "This ACP agent does not support steering" });
});

test("(f) Codex at Guide advertises unsafe steering and refuses with the id", async () => {
  const { events } = await runBridge({
    env: { NIXI_AGENT: "codex" },
    messages: [async ({ write, until }) => {
      write(steer);
      await until(isSteerAck, "Codex at Guide steer refusal");
    }],
  });
  assert.equal(ready(events).steeringIdleSafe, false);
  assertAck(events, { message: "Guide can't keep secrets from Codex — use Claude for Guide, or switch to Mechanic" });
});
