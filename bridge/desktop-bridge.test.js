import { test } from "node:test";
import assert from "node:assert/strict";
import { runBridge } from "./testing/run-bridge.js";

const prompt = (kind) => ({ type: "prompt", text: `PLEASE_DESKTOP${kind ? `_${kind}` : ""} now` });
const tools = (events, id) => events.filter((e) => e.type === "tool" && e.toolCallId === id);
const flags = (events, id) => tools(events, id).map((e) => ("desktop" in e ? e.desktop : "absent"));

test("both events of an ai-mirror input call carry desktop: true (#259)", async () => {
  const { events } = await runBridge({ messages: [prompt()] });
  assert.deepEqual(tools(events, "d2").map((e) => e.status), ["pending", "completed"]);
  assert.deepEqual(flags(events, "d2"), [true, true]);   // the finished event has no name of its own
});

test("a streamed clipboard write is marked from the update that says write (#259)", async () => {
  const { events } = await runBridge({ messages: [prompt("CLIPWRITE")] });
  assert.deepEqual(tools(events, "d5").map((e) => e.status), ["pending", "in_progress", "completed"]);
  assert.deepEqual(flags(events, "d5"), ["absent", true, true]);
});

for (const [kind, id, what] of [
  ["READ", "d3", "a read-only ai-mirror tool"],
  ["CLIPREAD", "d4", "a clipboard read"],
  ["OTHER", "d6", "another server's tool"],
  ["BUILTIN", "d7", "a built-in tool"],
  ["NONAME", "d8", "a call with no tool name"],
]) {
  test(`${what} has no desktop field on any event (#259)`, async () => {
    const { events } = await runBridge({ messages: [prompt(kind)] });
    assert.equal(tools(events, id).length, 2);
    assert.deepEqual(flags(events, id), ["absent", "absent"]);
    assert.ok(!events.some((e) => "desktop" in e));
  });
}

test("Guide: a refused desktop call is seen marked while pending, never as completed (#259)", async () => {
  const { agent, events } = await runBridge({ messages: [prompt("ASK")] });
  // The request itself was seen and marked: without this the rest could pass on an unmarked call.
  assert.ok(tools(events, "d1").some((e) => e.status === "pending" && e.desktop === true));
  assert.equal(agent.find((e) => e.method === "permissionOutcome").outcome.outcome, "cancelled");
  assert.ok(events.some((e) => e.type === "status" && e.text === "Guide · not run: Type text"));
  assert.ok(!events.some((e) => e.type === "permission"));
  assert.ok(!tools(events, "d1").some((e) => e.desktop === true && e.status === "completed"));
});

test("a refused call does not mark a later call that reuses its id (#259)", async () => {
  const { events } = await runBridge({ messages: [prompt("ASK"), prompt("REUSE")] });
  const second = events.slice(events.findIndex((e) => e.type === "done") + 1);
  assert.deepEqual(tools(second, "d1").map((e) => e.status), ["pending", "completed"]);
  assert.deepEqual(flags(second, "d1"), ["absent", "absent"]);
});

test("Mechanic: a watch start reaches the card, waits for the answer, and is not a desktop action (#266)", async () => {
  const seen = [];
  const { agent, events } = await runBridge({
    settings: { trust: "mechanic" },
    messages: [prompt("WATCH")],
    onPermission: (event) => { seen.push(event); return { type: "permission", id: event.id, optionId: "reject" }; },
  });
  assert.equal(seen.length, 1, "exactly one permission card");
  assert.equal(tools(events, "d9")[0]?.status, "pending", "the watch call was seen");
  // The outcome is the card's answer, so the request waited for it: nothing allowed it on its own.
  const outcome = agent.find((e) => e.method === "permissionOutcome").outcome;
  assert.deepEqual([outcome.outcome, outcome.optionId], ["selected", "reject"]);
  assert.ok(!events.some((e) => "desktop" in e), "a watch only observes: no desktop mark");
});

test("the agent is never told about the flag (#259)", async () => {
  const { agent } = await runBridge({ messages: [prompt(), prompt("ASK")] });
  const log = JSON.stringify(agent).replaceAll("PLEASE_DESKTOP", "");
  assert.ok(!/desktop/i.test(log), log);
});
