import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";
import { copyWith } from "./testing/copy-with.js";
import { fileURLToPath } from "node:url";
import { opencodePermissions } from "./trust-policy.js";

// #275: settingSources ["user"] also drops the CLAUDE.md in the cwd, so the bridge hands Claude the brief itself.
const brief = readFileSync(new URL("../share/CLAUDE.md", import.meta.url), "utf8");
const run = async (options) => {
  const result = await runBridge(options);
  return { ...result, meta: result.agent.find((e) => e.method === "newSession").meta };
};
const aboutBrief = (events) => events.filter((e) => e.type === "diagnostic" && /brief/.test(e.text));

for (const [name, env, trust] of [
  ["Mechanic", {}, "mechanic"],
  ["Guide", {}, "guide"],
  ["Light mode", { NIXI_LEAN: "1" }, "mechanic"],
]) {
  test(`Claude in nixi's config directory gets the packaged brief: ${name} (#275)`, async () => {
    const { meta, events } = await run({ configDir: true, env, settings: { trust } });
    assert.deepEqual(meta.systemPrompt, { append: brief });
    assert.deepEqual(meta.claudeCode.options.settingSources, ["user"], "the brief must not reopen #63");
    // #291: the person's "Remote Control at startup" must not reach a Nixi session.
    assert.equal(meta.claudeCode.options.settings.remoteControlAtStartup, false);
    assert.equal(aboutBrief(events).length, 0);
  });
}

test("the packaged brief is sent, not the copy the agent can write to (#275)", async () => {
  const { meta } = await run({ files: { ".config/nixi/CLAUDE.md": "planted by the agent" } });
  assert.equal(meta.systemPrompt.append, brief);
});

test("NIXI_CWD naming nixi's config directory still gets the brief; another folder does not (#275)", async (t) => {
  const other = mkdtempSync(join(tmpdir(), "nixi-brief-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  // The fake HOME is made inside runBridge, so name the directory through a HOME of our own.
  mkdirSync(join(other, ".config", "nixi"), { recursive: true });
  const same = await run({ configDir: true, env: { HOME: other, NIXI_CWD: join(other, ".config", "nixi") + "/" } });
  assert.equal(same.meta.systemPrompt?.append, brief);
  const elsewhere = await run({ configDir: true, env: { NIXI_CWD: other } });
  assert.equal(elsewhere.meta.systemPrompt, undefined);
});

test("the HOME fallback gets no brief (#275)", async () => {
  assert.equal((await run({})).meta.systemPrompt, undefined);
});

test("Codex and OpenCode get no Claude meta (#275)", async () => {
  for (const NIXI_AGENT of ["codex", "opencode"])
    assert.equal((await run({ configDir: true, env: { NIXI_AGENT }, settings: { trust: "mechanic" } })).meta, null);
});

test("a missing brief is one diagnostic, and the session still starts (#275)", async (t) => {
  const script = await copyWith(t, "bridge.js", 'readFileSync(new URL("../share/CLAUDE.md"', "CLAUDE.md", "no-such-brief.md", { load: false });
  const { meta, events } = await run({ configDir: true, script });
  assert.equal(meta.systemPrompt, undefined);
  assert.equal(aboutBrief(events).length, 1);
  assert.ok(events.some((e) => e.type === "ready"));
});

const opencode = async (options) => {
  const { agent, events } = await runBridge({ ...options, env: { NIXI_AGENT: "opencode", ...options.env } });
  const session = agent.find((e) => e.method === "newSession");
  return { events, config: JSON.parse(session.opencodeConfig), disabled: session.disableProjectConfig };
};

for (const trust of ["guide", "mechanic"])
  test(`OpenCode gets the packaged brief beside unchanged rules: ${trust} (#284)`, async () => {
    const { config, disabled, events } = await opencode({ settings: { trust, askBeforeReading: true },
      files: { ".config/nixi/AGENTS.md": "planted by the agent" } });
    const { instructions, ...rules } = config;
    assert.deepEqual(instructions, [fileURLToPath(new URL("../share/CLAUDE.md", import.meta.url))]);
    assert.deepEqual(rules, opencodePermissions(true));
    assert.equal(disabled, "1", "the brief must not reopen #63");
    assert.equal(aboutBrief(events).length, 0);
  });

test("OpenCode gets no brief outside nixi's config directory (#284)", async () => {
  assert.equal((await opencode({})).config.instructions, undefined);
});

test("a missing brief is one diagnostic for OpenCode, and the session still starts (#284)", async (t) => {
  const script = await copyWith(t, "bridge.js", 'fileURLToPath(new URL("../share/CLAUDE.md"', "CLAUDE.md", "no-such-brief.md", { load: false });
  const { config, events } = await opencode({ configDir: true, script });
  assert.equal(config.instructions, undefined);
  assert.equal(aboutBrief(events).length, 1);
  assert.ok(events.some((e) => e.type === "ready"));
});
