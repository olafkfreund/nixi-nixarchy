import { test } from "node:test";
import assert from "node:assert/strict";
import { runBridge } from "./testing/run-bridge.js";
import { LEAN_TOOLS } from "./lean.js";

// What the real bridge sent to the agent at newSession (snowflake#175).
const session = async (env, trust = "mechanic") =>
  (await runBridge({ env, settings: { trust } })).agent.find((e) => e.method === "newSession");
const options = (s) => s.meta?.claudeCode?.options;

test("Light mode off: Claude's options are exactly today's", async () => {
  const o = options(await session({}));
  for (const key of ["tools", "disallowedTools", "strictMcpConfig", "extraArgs"])
    assert.equal(o[key], undefined, `${key} was sent without NIXI_LEAN`);
  assert.deepEqual(o.settingSources, ["user"]);
});

test("Light mode with a deny-list: lean tools, those servers denied, trust untouched", async () => {
  const o = options(await session({ NIXI_LEAN: "1", NIXI_LEAN_DENY: '["mcp__claude_ai_Gmail"]' }));
  assert.deepEqual(o.tools, LEAN_TOOLS);
  assert.deepEqual(o.disallowedTools, ["mcp__claude_ai_Gmail"]);
  assert.equal(o.strictMcpConfig, undefined);
  assert.deepEqual(o.settingSources, ["user"]);
  assert.ok(o.settings.permissions.deny.length > 0, "trust's deny rules are gone");
});

test("Light mode with no list: strict", async () => {
  const o = options(await session({ NIXI_LEAN: "1" }));
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.disallowedTools, undefined);
});

test("Guide is strict even when a deny-list is inherited", async () => {
  const o = options(await session({ NIXI_LEAN: "1", NIXI_LEAN_DENY: '["mcp__semble"]' }, "guide"));
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.disallowedTools, undefined);
});

test("nixi's own ai-mirror is still attached at Mechanic in strict Light mode", async () => {
  const s = await session({ NIXI_LEAN: "1", NIXI_AI_MIRROR_COMMAND: '["/nix/store/x/bin/ai-mirror","mcp"]' });
  assert.equal(options(s).strictMcpConfig, true);
  assert.ok(s.mcpServers.some((m) => m.name === "ai-mirror"), JSON.stringify(s.mcpServers));
});

test("Codex gets no Claude meta with Light mode on", async () => {
  assert.equal((await session({ NIXI_AGENT: "codex", NIXI_LEAN: "1", NIXI_LEAN_DENY: "[]" })).meta, null);
});
