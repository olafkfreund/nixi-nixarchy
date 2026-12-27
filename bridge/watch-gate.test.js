// #266: bin/nixi-watch-attention reads ai-mirror's watch file only where the bridge itself would attach
// ai-mirror. This runs the helper's --gate against temp settings and checks it never says yes where the bridge's
// own resolvers say no. It may say no where the bridge says yes only in the two stated cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHarness } from "./harness-policy.js";
import { readLocalSettingsSync, resolveDesktopAgents, resolveTrust, trustPolicy } from "./trust-policy.js";

const helper = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "nixi-watch-attention");
const OVERSIZED = 70 * 1024;

// The local file through the bridge's own reader (#279): a broken one starts the bridge at Guide, whatever the
// shared file says, and Guide attaches nothing.
function bridgeSays(home, shared, mirror, adapters) {
  const { state, value: local } = readLocalSettingsSync(join(home, ".config", "omarchy", "nixi.json"));
  // Ask.qml: the local key when present (String(x || "")), else the shared one; the bridge sees it as NIXI_AGENT.
  const selection = String(("agent" in local ? local.agent : shared.agent) || "");
  let agent;
  try {
    agent = resolveHarness({ HOME: home, NIXI_AGENT: selection, PATH: "", ...adapters });
  } catch {
    return false;
  }
  const trust = state === "broken" ? "guide" : resolveTrust("trust" in local ? local.trust : shared.trust);   // {...shared, ...local}
  return trustPolicy(agent, trust, "ask", mirror, resolveDesktopAgents(local.desktopAgents)).mcpServers.length > 0;
}

function helperSays(home, mirror) {
  const r = spawnSync("python3", [helper, "--gate"], {
    // An explicit env: the temp HOME, no XDG_RUNTIME_DIR, no inherited agent or adapter variables.
    env: { HOME: home, PATH: process.env.PATH || "", NIXI_AI_MIRROR_COMMAND: JSON.stringify(mirror) },
    encoding: "utf8", timeout: 20000,
  });
  assert.ifError(r.error);   // a missing python3 fails the test
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^(true|false)\n$/);
  return r.stdout === "true\n";
}

function scene(root, n, { local, localRaw, localLink, shared, sharedRaw, defaultAgent, oversized }) {
  const home = join(root, `home-${n}`);
  const cfg = join(home, ".config", "omarchy");
  mkdirSync(join(cfg, "defaults"), { recursive: true });
  if (localLink) symlinkSync(join(root, `not-mounted-${n}`, "nixi.json"), join(cfg, "nixi.json"));
  else if (localRaw !== undefined) writeFileSync(join(cfg, "nixi.json"), localRaw);
  else if (local !== undefined) {
    const text = JSON.stringify(oversized ? { ...local, pad: "x".repeat(OVERSIZED) } : local);
    writeFileSync(join(cfg, "nixi.json"), text);
  }
  if (sharedRaw !== undefined) writeFileSync(join(cfg, "nixi-shared.json"), sharedRaw);
  if (shared !== undefined) {
    // Home Manager writes the shared file as a symlink into the store.
    const target = join(root, `shared-${n}.json`);
    writeFileSync(target, JSON.stringify(shared));
    symlinkSync(target, join(cfg, "nixi-shared.json"));
  }
  if (defaultAgent !== undefined) writeFileSync(join(cfg, "defaults", "agent"), defaultAgent + "\n");
  return home;
}

const fixtures = [
  ["empty selection, no default", { local: { trust: "mechanic" } }, "empty"],
  ["empty selection, adapter fallback picks Claude", { local: { trust: "mechanic" } }, "empty",
    { NIXI_CLAUDE_ACP_COMMAND: JSON.stringify(["claude-agent-acp"]) }],
  ["non-Claude Omarchy default", { local: { trust: "mechanic" }, defaultAgent: "codex" }],
  ["Claude Omarchy default", { local: { trust: "mechanic" }, defaultAgent: "claude" }],
  ["trust only in the shared file", { local: { agent: "claude" }, shared: { trust: "mechanic" } }],
  ["malformed trust", { local: { trust: ["mechanic"], agent: "claude" } }],
  ["local trust null over shared mechanic", { local: { trust: null, agent: "claude" }, shared: { trust: "mechanic" } }],
  ["local agent \"\" over shared claude", { local: { trust: "mechanic", agent: "" }, shared: { agent: "claude" },
    defaultAgent: "codex" }],
  ["local agent null over shared claude", { local: { trust: "mechanic", agent: null }, shared: { agent: "claude" },
    defaultAgent: "codex" }],
  ["desktopAgents [] only in the shared file", { local: { trust: "mechanic", agent: "claude" },
    shared: { desktopAgents: [] } }],
  ["oversized local mechanic over shared guide", { local: { trust: "mechanic", agent: "claude" },
    shared: { trust: "guide" }, oversized: true }, "oversized"],
  ["oversized local guide over shared mechanic", { local: { trust: "guide", agent: "claude" },
    shared: { trust: "mechanic", agent: "claude" }, oversized: true }, "oversized"],
];
// Raw files whose meaning depends on the parser (diff review r1 F1, F2). The objects above are all JSON.stringify'd.
for (const [name, raw, allowed] of [
  ["NaN in local", '{"trust": "mechanic", "agent": "claude", "pad": NaN}'],
  ["Infinity in local", '{"trust": "mechanic", "agent": "claude", "pad": Infinity}'],
  ["agent true", '{"trust": "mechanic", "agent": true}'],
  ["agent 5", '{"trust": "mechanic", "agent": 5}'],
  ["agent object", '{"trust": "mechanic", "agent": {"a": 1}}'],
  ["agent false", '{"trust": "mechanic", "agent": false}'],
  ["agent 0", '{"trust": "mechanic", "agent": 0}'],
  ["trailing comma", '{"trust": "mechanic", "agent": "claude",}'],
  // QML's text decoding and Node's may disagree on a BOM; the helper fails closed.
  ["BOM before local mechanic", '\ufeff{"trust": "mechanic", "agent": "claude"}', "ambiguous BOM"],
  ["BOM before local guide", '\ufeff{"trust": "guide", "agent": "claude"}', "ambiguous BOM"],
  // String(array) joins its elements (diff review r2 F7).
  ["agent [\"claude\"]", '{"trust": "mechanic", "agent": ["claude"]}'],
  ["agent [[\"claude\"]]", '{"trust": "mechanic", "agent": [["claude"]]}'],
  ["agent []", '{"trust": "mechanic", "agent": []}'],
  ["agent [null]", '{"trust": "mechanic", "agent": [null]}'],
  ["agent [\"codex\"]", '{"trust": "mechanic", "agent": ["codex"]}'],
  ["agent [\"claude\", \"x\"]", '{"trust": "mechanic", "agent": ["claude", "x"]}'],
  // trim() keeps U+0085, which Python's strip() drops (diff review r3 F1).
  ["agent [\"\\u0085claude\"]", '{"trust": "mechanic", "agent": ["\\u0085claude"]}'],
  ["agent \"\\u0085claude\"", '{"trust": "mechanic", "agent": "\\u0085claude"}'],
]) fixtures.push([name, { localRaw: raw, shared: { trust: "guide" }, defaultAgent: "claude" }, allowed]);
// A valid integer past Python's default digit limit must not discard a restrictive local file (r2 F2).
fixtures.push(["huge integer in local guide over shared mechanic", { localRaw: '{"trust": "guide", "agent": "claude", "pad": '
  + "9".repeat(5000) + "}", shared: { trust: "mechanic", agent: "claude" }, defaultAgent: "claude" }]);
// #279: a local file that is there and cannot be used is not a missing one. The shared file would attach ai-mirror
// in every one of these; the bridge starts at Guide instead, and the helper must agree.
const BROKEN_LOCAL = [["cut short", { localRaw: '{"trust": "guide",' }], ["null", { localRaw: "null" }], ["an array", { localRaw: "[]" }],
  ["a string", { localRaw: '"mechanic"' }], ["empty", { localRaw: "" }], ["a link to a missing file", { localLink: true }]];
for (const [name, local] of BROKEN_LOCAL)
  fixtures.push([`broken local (${name}) over shared mechanic`, { ...local, shared: { trust: "mechanic", agent: "claude" } }]);
// The strict rule is the local file's alone: a broken shared file is still {} to the bridge (sharedSettings).
fixtures.push(["broken shared under local mechanic", { local: { trust: "mechanic", agent: "claude" }, sharedRaw: "{bad" }]);
// Every agent, level and desktopAgents value never-laxer pins (testing/never-laxer-cases.js).
for (const agent of ["claude", "codex", "opencode", "unknown-agent"])
  for (const trust of ["guide", "mechanic"])
    for (const enabled of [undefined, [], ["ai-mirror"], ["omarchy"], ["bogus", "ai-mirror", "ai-mirror"], ["bogus"],
      "ai-mirror", null, {}]) {
      const local = { trust, agent, ...(enabled === undefined ? {} : { desktopAgents: enabled }) };
      fixtures.push([`${agent} ${trust} desktopAgents ${JSON.stringify(enabled)}`, { local }]);
    }

test("the watch helper's gate is never wider than the bridge's own ai-mirror attachment (#266)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "watch-gate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mirror = [join(root, "mirror"), "mcp"];
  writeFileSync(mirror[0], '#!/bin/sh\n[ "$1 $2" = "watch --help" ] && exit 0\nexit 2\n');
  chmodSync(mirror[0], 0o755);
  const answers = new Set();
  let compared = 0;
  fixtures.forEach(([name, files, allowed, adapters = {}], n) => {
    const home = scene(root, n, files);
    const expected = bridgeSays(home, files.shared || {}, mirror, adapters);
    const actual = helperSays(home, mirror);
    if (name.startsWith("broken local")) assert.equal(expected, false, `${name}: the bridge attaches nothing`);
    if (name.startsWith("broken shared")) assert.equal(expected, true, `${name}: the bridge still attaches`);
    if (allowed) {
      // The stated differences: the helper is off in both, whatever the bridge would do.
      assert.equal(actual, false, `${name}: the helper must stay off (${allowed})`);
    } else {
      assert.equal(actual, expected, name);
      answers.add(actual);
      compared += 1;
    }
  });
  // The cross-check has teeth only if both answers occur.
  assert.ok(compared > 70, `${compared} fixtures compared`);
  assert.deepEqual([...answers].sort(), [false, true]);
});

test("the adapter-fallback case really differs, and the helper stays off (#266)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "watch-gate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mirror = [join(root, "mirror"), "mcp"];
  writeFileSync(mirror[0], '#!/bin/sh\n[ "$1 $2" = "watch --help" ] && exit 0\nexit 2\n');
  chmodSync(mirror[0], 0o755);
  const on = scene(root, 0, { local: { trust: "mechanic", agent: "claude" } });
  assert.equal(bridgeSays(on, {}, mirror, {}), true);
  assert.equal(helperSays(on, mirror), true, "Mechanic + Claude: both on");
  const fallback = scene(root, 1, { local: { trust: "mechanic" } });
  const adapters = { NIXI_CLAUDE_ACP_COMMAND: JSON.stringify(["claude-agent-acp"]) };
  assert.equal(bridgeSays(fallback, {}, mirror, adapters), true,
    "the bridge falls back to Claude");
  assert.equal(helperSays(fallback, mirror), false, "the helper stays off: the stated under-notify limit");
});
