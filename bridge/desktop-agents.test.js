import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { runBridge } from "./testing/run-bridge.js";

const pin = "/nix/store/test-249-private-command/bin/mirror";
const env = { NIXI_AI_MIRROR_COMMAND: JSON.stringify([pin]) };
const settings = { trust: "mechanic" };
const mirror = ["ai-mirror"];
const diagnostic = "Desktop agent changes apply to your next conversation.";
const file = home => join(home, ".config/omarchy/nixi.json");
const servers = run => run.agent.find(e => e.method === "newSession").mcpServers;
const ready = run => run.events.find(e => e.type === "ready").desktopAgents;
const ack = e => e.type === "ack" && e.of === "desktopAgents";

test("ready reports installed names and ignores shared desktopAgents", async () => {
  const run = await runBridge({ env, settings, files: { ".config/omarchy/nixi-shared.json": '{"desktopAgents":[]}' } });
  assert.deepEqual(ready(run), { installed: mirror, enabled: mirror });
  assert.ok(!JSON.stringify(run.events).includes(pin));
});

test("ready without a pin has no desktop agents", async () => {
  assert.deepEqual(ready(await runBridge({ env: { NIXI_AI_MIRROR_COMMAND: "" } })), { installed: [], enabled: [] });
});

test("disabling the mirror persists and takes effect in the next session", async () => {
  const run = await runBridge({ env, settings, messages: [async ({ home, send, until }) => {
    send({ type: "desktopAgents", enabled: [] });
    assert.deepEqual((await until(ack, "desktop ack")).desktopAgents, { installed: mirror, enabled: [] });
    assert.deepEqual((await until(e => e.type === "settings", "settings")).desktopAgents, { installed: mirror, enabled: [] });
    await until(e => e.type === "diagnostic" && e.text === diagnostic, "next conversation notice");
    assert.deepEqual(JSON.parse(readFileSync(file(home))).desktopAgents, []);
  }] });
  assert.deepEqual(servers(run).map(s => s.command), [pin]);
  assert.ok(!JSON.stringify(run.events).includes(pin));
  assert.deepEqual(servers(await runBridge({ env, settings: run.settingsAfter })), []);
});

for (const message of [{}, { enabled: "ai-mirror" }]) {
  test("invalid message keeps the saved choice " + JSON.stringify(message), async () => {
    const saved = { ...settings, desktopAgents: [] };
    const run = await runBridge({ env, settings: saved, messages: [async ({ send, until }) => {
      send({ type: "desktopAgents", ...message });
      const reply = await until(ack, "invalid desktop ack");
      assert.equal(reply.ok, false);
      assert.ok(reply.message);
    }] });
    assert.deepEqual(run.settingsAfter, saved);
  });
}

test("following a malformed stored selection disables it for the next conversation", async () => {
  await runBridge({ env, settings, messages: [async ({ home, until }) => {
    writeFileSync(file(home), JSON.stringify({ ...settings, desktopAgents: "ai-mirror" }));
    assert.deepEqual((await until(e => e.type === "settings", "file settings")).desktopAgents.enabled, []);
    await until(e => e.type === "diagnostic" && e.text === diagnostic, "next conversation notice");
  }] });
});

test("selecting an uninstalled backend persists an empty list", async () => {
  const run = await runBridge({ env, settings, messages: [async ({ send, until }) => {
    send({ type: "desktopAgents", enabled: ["omarchy"] });
    assert.equal((await until(ack, "desktop ack")).ok, true);
  }] });
  assert.deepEqual(run.settingsAfter.desktopAgents, []);
});

test("a slow follow cannot restore the mirror after a stdin change", async () => {
  const run = await runBridge({ env: { ...env, FAKE_AGENT_SLOW_MODE: "1200" }, settings,
    messages: [async ({ home, send, until, events }) => {
      writeFileSync(file(home), JSON.stringify({ trust: "guide" }));
      await wait(400);
      send({ type: "desktopAgents", enabled: [] });
      assert.equal((await until(ack, "desktop ack")).ok, true);
      await until(e => e.type === "settings" && e.trust === "guide", "follow settled");
      for (const event of events.filter(e => e.type === "settings")) assert.deepEqual(event.desktopAgents.enabled, []);
    }] });
  assert.deepEqual(run.settingsAfter.desktopAgents, []);
});

test("Codex at Guide reports the saved choice and refuses a change", async () => {
  const saved = { trust: "guide", desktopAgents: [] };
  const run = await runBridge({ env: { ...env, NIXI_AGENT: "codex" }, settings: saved,
    messages: [async ({ send, until }) => {
      send({ type: "desktopAgents", enabled: mirror });
      assert.equal((await until(ack, "refused desktop ack")).ok, false);
    }] });
  assert.deepEqual(ready(run), { installed: mirror, enabled: [] });
  assert.deepEqual(run.settingsAfter, saved);
});

test("a desktopAgents message while the session is starting is refused and changes nothing", async () => {
  const run = await runBridge({ env: { ...env, FAKE_AGENT_SLOW_SESSION: "1500" }, settings,
    early: [{ after: 700, message: { type: "desktopAgents", enabled: [] } }] });
  const refusal = run.events.find(ack);
  assert.equal(refusal?.ok, false);
  assert.deepEqual(servers(run).map(s => s.command), [pin]);
  assert.deepEqual(ready(run), { installed: mirror, enabled: mirror });
  assert.equal(run.settingsAfter.desktopAgents, undefined);
});

