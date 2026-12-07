import { test } from "node:test";
import assert from "node:assert/strict";
import { leanOptions, LEAN_TOOLS } from "./lean.js";

const lean = (deny, trust = "mechanic", agent = "claude") =>
  leanOptions({ NIXI_LEAN: "1", ...(deny === undefined ? {} : { NIXI_LEAN_DENY: deny }) }, agent, trust);
const base = { tools: LEAN_TOOLS,
  extraArgs: { "exclude-dynamic-system-prompt-sections": null, "disable-slash-commands": null } };

test("off unless NIXI_LEAN is exactly 1 (snowflake#175)", () => {
  for (const env of [{}, { NIXI_LEAN: "0" }, { NIXI_LEAN: "true" }, { NIXI_LEAN_DENY: "[]" }])
    assert.deepEqual(leanOptions(env, "claude", "mechanic"), {}, JSON.stringify(env));
});

test("Claude only: Codex and OpenCode get nothing", () => {
  for (const agent of ["codex", "opencode"]) assert.deepEqual(lean('["mcp__x"]', "mechanic", agent), {});
});

test("the eight lean tools, no Skill", () => {
  assert.deepEqual(LEAN_TOOLS, ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "WebFetch", "WebSearch"]);
});

test("a valid deny-list denies those servers and loads the rest", () => {
  assert.deepEqual(lean('["mcp__claude_ai_Gmail","mcp__semble"]'),
    { ...base, disallowedTools: ["mcp__claude_ai_Gmail", "mcp__semble"] });
});

test("an empty list means every listed server was picked: deny none, not strict", () => {
  assert.deepEqual(lean("[]"), { ...base, disallowedTools: [] });
});

test("anything else fails closed to strict (no user servers, no connectors)", () => {
  for (const deny of [undefined, "", "nope", "{}", '"mcp__x"', "[1]", '["x"]', '["mcp__"]', '["mcp__a b"]',
    '["mcp__ok","bad"]', JSON.stringify(["mcp__" + "a".repeat(129)])])
    assert.deepEqual(lean(deny), { ...base, strictMcpConfig: true }, String(deny));
});

test("Guide is strict even with a valid deny-list handed in", () => {
  assert.deepEqual(lean('["mcp__semble"]', "guide"), { ...base, strictMcpConfig: true });
  assert.deepEqual(lean("[]", "guide"), { ...base, strictMcpConfig: true });
});
