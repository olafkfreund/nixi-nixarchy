import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { runBridge } from "./testing/run-bridge.js";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";

const pin = "/nix/store/test-249-private-command/bin/mirror";
const env = { NIXI_AI_MIRROR_COMMAND: JSON.stringify([pin]) };
const settings = { trust: "mechanic" };
const mirror = ["ai-mirror"];
const diagnostic = "Desktop agent changes apply to your next conversation; switching Omarchy off stops it at once.";
// #249: a fake Omarchy tree; its path must never leave the bridge in an event.
const omarchyTree = makeFakeOmarchy(mkdtempSync(join(tmpdir(), "nixi-249-private-tree-")));
const both = { ...env, NIXI_OMARCHY_AGENT_PATH: omarchyTree };
const OMARCHY_RULES = ["Bash(*omarchy agent*)", "Bash(*omarchy-agent-*)", "Bash(*omarchy_computer*)", "mcp__omarchy"];
const permissions = run => run.agent.find(e => e.method === "newSession").meta.claudeCode.options.settings.permissions;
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

test("selecting omarchy when it is not installed persists an empty list", async () => {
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

test("ready reports omarchy installed from a pinned tree, and never emits the tree's path (#249)", async () => {
  const run = await runBridge({ env: both, settings });
  assert.deepEqual(ready(run), { installed: ["ai-mirror", "omarchy"], enabled: mirror });
  assert.ok(!JSON.stringify(run.events).includes(omarchyTree));
  assert.ok(!JSON.stringify(run.events).includes("private-tree"));
});

test("selecting omarchy when it is installed keeps it (#249)", async () => {
  const run = await runBridge({ env: both, settings, messages: [async ({ send, until }) => {
    send({ type: "desktopAgents", enabled: ["omarchy"] });
    assert.deepEqual((await until(ack, "desktop ack")).desktopAgents, { installed: ["ai-mirror", "omarchy"], enabled: ["omarchy"] });
  }] });
  assert.deepEqual(run.settingsAfter.desktopAgents, ["omarchy"]);
});

test("omarchy turned on attaches its server and asks for its rules from the next session (#249)", async () => {
  const first = await runBridge({ env: both, settings, messages: [async ({ send, until }) => {
    send({ type: "desktopAgents", enabled: ["omarchy"] });
    assert.equal((await until(ack, "desktop ack")).ok, true);
  }] });
  // The running session keeps what it started with: the mirror, and the Omarchy rules denied.
  assert.deepEqual(servers(first).map(s => s.name), ["ai-mirror"]);
  // An ai-mirror-only session carries no grant variables (#251).
  assert.ok(!JSON.stringify(servers(first)).includes("NIXI_GRANT_"), "no NIXI_GRANT_SOCKET or NIXI_GRANT_TOKEN");
  for (const rule of OMARCHY_RULES) assert.ok(permissions(first).deny.includes(rule), `first denies ${rule}`);
  assert.ok(!JSON.stringify(first.events).includes(omarchyTree));

  const second = await runBridge({ env: both, settings: first.settingsAfter });
  // #251: the grant socket, under this run's private runtime dir, and the session token.
  const grantEnv = Object.fromEntries(servers(second)[0].env.map(e => [e.name, e.value]));
  assert.ok(grantEnv.NIXI_GRANT_SOCKET.startsWith(join(second.runtime, "nixi-grants") + "/"), "NIXI_GRANT_SOCKET under the run's runtime dir");
  assert.match(grantEnv.NIXI_GRANT_TOKEN, /^[0-9a-f-]{36}$/);
  assert.deepEqual(servers(second), [{
    name: "omarchy", command: process.execPath,
    args: [join(dirname(fileURLToPath(import.meta.url)), "omarchy-mcp.js")],
    env: [{ name: "NIXI_OMARCHY_AGENT_PATH", value: omarchyTree },
      { name: "NIXI_GRANT_SOCKET", value: grantEnv.NIXI_GRANT_SOCKET },
      { name: "NIXI_GRANT_TOKEN", value: grantEnv.NIXI_GRANT_TOKEN }],
  }]);
  for (const rule of OMARCHY_RULES) {
    assert.ok(permissions(second).ask.includes(rule), `second asks ${rule}`);
    assert.ok(!permissions(second).deny.includes(rule), `second does not deny ${rule}`);
  }
  assert.ok(!JSON.stringify(second.events).includes(omarchyTree));
});
