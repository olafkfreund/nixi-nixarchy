import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveHarness, resolveExecutable, resolveAdapter, resolveAiMirror, resolveOmarchyAgent, installedDesktopAgents } from "./harness-policy.js";
import { chmodSync } from "node:fs";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";

test("system default, explicit override, and missing/unsupported defaults", () => {
  const home = mkdtempSync(join(tmpdir(), "ask-policy-"));
  const bin = mkdtempSync(join(tmpdir(), "ask-policy-bin-"));
  try {
    // A PATH carrying claude's adapter, because "no default agent falls back to
    // Claude Code" is a claim about a machine that can START Claude Code. It
    // used to hold with no PATH at all -- resolveHarness returned the name and
    // resolveAdapter threw one frame later -- which asserted the hardcoded name
    // rather than the promise behind it (#12).
    writeFileSync(join(bin, "claude-agent-acp"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const env = { HOME: home, PATH: bin };
    assert.equal(resolveHarness(env), "claude", "no Omarchy default agent must fall back to Claude Code");
    assert.equal(resolveHarness({ ...env, NIXI_AGENT: "claude" }), "claude");
    mkdirSync(join(home, ".config/omarchy/defaults"), { recursive: true });
    const path = join(home, ".config/omarchy/defaults/agent");
    writeFileSync(path, "codex\n");
    assert.equal(resolveHarness(env), "codex");
    writeFileSync(path, "claude\n");
    assert.equal(resolveHarness(env), "claude");
    assert.equal(resolveHarness({ ...env, NIXI_AGENT: "codex" }), "codex");
    writeFileSync(path, "gemini\n");
    assert.throws(() => resolveHarness(env), /not supported/);
  } finally { rmSync(home, { recursive: true }); rmSync(bin, { recursive: true }); }
});

test("the fallback picks an agent that can actually be started (#12)", () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-fallback-home-"));
  const bin = mkdtempSync(join(tmpdir(), "nixi-fallback-bin-"));
  const adapter = (name) => writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  try {
    const env = { HOME: home, PATH: bin };

    // Nothing installed: the old code answered "claude" and left the failure to
    // resolveAdapter, which named only Claude. Now it says so up front, and
    // names every agent that would work.
    assert.throws(() => resolveHarness(env), /No ACP adapter is installed/);
    assert.throws(() => resolveHarness(env), /OpenCode/);

    // A machine that pins opencode and codex but not claude -- which is what
    // nixarchy#731 makes the default -- gets a working card instead of an error
    // about an adapter it deliberately does not ship.
    adapter("opencode");
    assert.equal(resolveHarness(env), "opencode");

    // Claude first wherever it IS startable, so every machine that has its
    // adapter behaves exactly as it did before.
    adapter("claude-agent-acp");
    assert.equal(resolveHarness(env), "claude");

    // An explicit choice is still honoured and still fails loudly: silently
    // starting a different agent than the one asked for would be worse than
    // saying the adapter is missing.
    assert.equal(resolveHarness({ ...env, NIXI_AGENT: "codex" }), "codex");
    assert.throws(() => resolveAdapter("codex", env), /codex-acp\) is not on the system PATH/);
  } finally { rmSync(home, { recursive: true }); rmSync(bin, { recursive: true }); }
});

test("a pinned adapter counts as startable even when it is not on PATH (#12)", () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-pinned-"));
  try {
    // nix/package.nix sets these for the agents a build pins, and bridge.js
    // reads them in preference to PATH. A probe that only looked at PATH would
    // call a pinned agent unavailable and fall past a harness that works.
    const env = { HOME: home, PATH: "" };
    assert.equal(resolveHarness({ ...env, NIXI_CODEX_ACP_COMMAND: '["/nix/store/x/bin/codex-acp"]' }), "codex");
    assert.equal(resolveHarness({ ...env, NIXI_OPENCODE_COMMAND: '["/nix/store/x/bin/opencode","acp"]' }), "opencode");
    assert.equal(resolveHarness({ ...env, NIXI_CLAUDE_ACP_COMMAND: '["/nix/store/x/bin/claude-agent-acp"]' }), "claude");
  } finally { rmSync(home, { recursive: true }); }
});

test("PATH and executable overrides, without bundled fallback", () => {
  const bin = mkdtempSync(join(tmpdir(), "ask-path-"));
  try {
    const env = { PATH: bin };
    assert.throws(() => resolveExecutable("codex", env), /system PATH/);
    mkdirSync(join(bin, "codex"));
    assert.throws(() => resolveExecutable("codex", env), /system PATH/);
    const executable = join(bin, "custom-harness");
    writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    assert.equal(resolveExecutable("codex", { ...env, CODEX_PATH: executable }), executable);
    assert.equal(resolveExecutable("codex", { ...env, CODEX_PATH: "custom-harness" }), executable);
    assert.equal(resolveExecutable("claude", { ...env, CLAUDE_CODE_EXECUTABLE: executable }), executable);
    assert.throws(() => resolveExecutable("codex", { ...env, CODEX_PATH: "/nonexistent/ask-test" }), /configured executable/);
  } finally { rmSync(bin, { recursive: true }); }
});

test("startup failures reach the popup as structured fatal events", () => {
  const home = mkdtempSync(join(tmpdir(), "ask-startup-"));
  // Adapters are resolved from PATH before the harness executable, so a case
  // that tests the harness must have an adapter present, or the adapter error
  // fires first and hides the thing under test.
  const adapters = join(home, "adapters");
  mkdirSync(adapters);
  writeFileSync(join(adapters, "codex-acp"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  try {
    for (const [overrides, expected] of [
      [{ NIXI_AGENT: "gemini" }, /not supported/],
      [{ NIXI_AGENT: "codex", CODEX_PATH: "/nonexistent/ask-test", PATH: adapters }, /configured executable/],
      [{ NIXI_AGENT: "codex", NIXI_CODEX_ACP_COMMAND: "invalid" }, /JSON array/],
      // No adapter anywhere: the card must say what to install, not surface a
      // bare spawn ENOENT from an adapter nobody told it was missing.
      // Both routes, the prerequisite, and the sequence that applies them.
      //
      // The ASSIGNMENT is matched literally, agent name included. A regex of
      // `services\.nixi\.agents.*` passed while the message recommended
      // `[ "codex" ]` to a Claude user, and passed again with "Home Manager"
      // deleted -- it asserted that some words appeared in some order, which is
      // not what this message has to get right (nixarchy#741).
      [{ NIXI_AGENT: "claude", PATH: home },
        /claude-agent-acp\) is not on the system PATH\. On nixarchy add services\.nixi\.agents = \[ "claude" \] to your Home Manager configuration; on plain NixOS add pkgs\.claude-agent-acp\..*unfree.*[Rr]ebuild.*omarchy-restart-shell/],
    ]) {
      const result = spawnSync(process.execPath, [new URL("bridge.js", import.meta.url).pathname], {
        // NIXI_CLAUDE_ACP_COMMAND cleared too: it was inherited from the
        // developer's own environment, and a pinned adapter there would have
        // satisfied the lookup and skipped the missing-adapter case entirely.
        env: {
          ...process.env, HOME: home,
          NIXI_ACP_COMMAND: "", NIXI_CODEX_ACP_COMMAND: "", NIXI_CLAUDE_ACP_COMMAND: "",
          ...overrides,
        },
        encoding: "utf8", timeout: 10000,
      });
      assert.equal(result.status, 1, result.stderr);
      const event = JSON.parse(result.stdout.trim());
      assert.equal(event.type, "fatal");
      assert.match(event.message, expected);
    }
  } finally { rmSync(home, { recursive: true }); }
});

test("ACP adapters come from the system PATH, never a bundled node_modules copy", () => {
  const bin = mkdtempSync(join(tmpdir(), "nixi-adapter-"));
  try {
    const env = { PATH: bin };
    for (const [agent, name] of [["claude", "claude-agent-acp"], ["codex", "codex-acp"]]) {
      assert.throws(() => resolveAdapter(agent, env), new RegExp(`${name}\\) is not on the system PATH`));
      assert.throws(() => resolveAdapter(agent, env), new RegExp(`pkgs\\.${name}`));
      // The unfree prerequisite is Claude's alone, and asserting only its
      // presence would pass just as well if it were printed for both.
      // claude-agent-acp references the unfree claude-code and throws where
      // allowUnfree is off; codex-acp evaluates. Telling a Codex user about
      // unfree would be a warning they cannot act on.
      let message = "";
      try { resolveAdapter(agent, env); } catch (error) { message = error.message; }
      if (agent === "claude") assert.match(message, /unfree/);
      else assert.doesNotMatch(message, /unfree/);
      const adapter = join(bin, name);
      writeFileSync(adapter, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      const resolved = resolveAdapter(agent, env);
      assert.deepEqual(resolved, [adapter]);
      assert.doesNotMatch(resolved[0], /node_modules/);
    }
    // A directory named like the adapter is not an adapter.
    const decoy = mkdtempSync(join(tmpdir(), "nixi-decoy-"));
    try {
      mkdirSync(join(decoy, "codex-acp"));
      assert.throws(() => resolveAdapter("codex", { PATH: decoy }), /not on the system PATH/);
    } finally { rmSync(decoy, { recursive: true }); }
  } finally { rmSync(bin, { recursive: true }); }
});

test("OpenCode is its own ACP server: `opencode acp`, found like any harness", () => {
  const bin = mkdtempSync(join(tmpdir(), "nixi-opencode-"));
  try {
    assert.equal(resolveHarness({ NIXI_AGENT: "opencode", HOME: bin }), "opencode");
    assert.throws(() => resolveAdapter("opencode", { PATH: bin }), /OpenCode could not be launched: it is not on the system PATH/);
    const opencode = join(bin, "opencode");
    writeFileSync(opencode, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    assert.deepEqual(resolveAdapter("opencode", { PATH: bin }), [opencode, "acp"]);
  } finally { rmSync(bin, { recursive: true }); }
});

test("the ai-mirror command is pinned, validated, and absent by default", () => {
  // No package pinned on this machine: Nixi offers no desktop control at all.
  assert.equal(resolveAiMirror({}), null);
  assert.equal(resolveAiMirror({ NIXI_AI_MIRROR_COMMAND: "   " }), null);

  assert.deepEqual(
    resolveAiMirror({ NIXI_AI_MIRROR_COMMAND: '["/nix/store/x/bin/ai-mirror","mcp"]' }),
    ["/nix/store/x/bin/ai-mirror", "mcp"]);

  // This value names a program Nixi spawns for the user, so a malformed one
  // fails here rather than reaching spawn as something unintended.
  for (const bad of ['"ai-mirror"', "[]", "[1]", '[""]', "not json", "{}", '["a",null]'])
    assert.throws(() => resolveAiMirror({ NIXI_AI_MIRROR_COMMAND: bad }), /NIXI_AI_MIRROR_COMMAND/, bad);
});

test("the Omarchy agent tree is pinned, validated, and absent by default (#249)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nixi-omarchy-pin-"));
  try {
    assert.equal(resolveOmarchyAgent({}), null);
    assert.equal(resolveOmarchyAgent({ NIXI_OMARCHY_AGENT_PATH: "" }), null);
    assert.equal(resolveOmarchyAgent({ NIXI_OMARCHY_AGENT_PATH: "   " }), null);

    const good = makeFakeOmarchy(join(dir, "good"));
    assert.deepEqual(resolveOmarchyAgent({ NIXI_OMARCHY_AGENT_PATH: good }), { path: good });

    // This names programs Nixi spawns for the user: a bad pin fails here, never at spawn.
    const missing = makeFakeOmarchy(join(dir, "missing"));
    rmSync(join(missing, "bin/omarchy-agent-browser"));
    const plain = makeFakeOmarchy(join(dir, "plain"));
    chmodSync(join(plain, "bin/omarchy-agent-computer"), 0o644);
    const folder = makeFakeOmarchy(join(dir, "folder"));
    rmSync(join(folder, "bin/omarchy-agent-browser"));
    mkdirSync(join(folder, "bin/omarchy-agent-browser"));
    for (const bad of ["share/omarchy", "./x", missing, plain, folder, join(dir, "absent")])
      assert.throws(() => resolveOmarchyAgent({ NIXI_OMARCHY_AGENT_PATH: bad }), /NIXI_OMARCHY_AGENT_PATH/, bad);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installed desktop agents name only the pins that resolve, in enum order (#249)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nixi-omarchy-installed-"));
  try {
    const omarchy = makeFakeOmarchy(dir);
    const mirror = '["/nix/store/x/bin/ai-mirror","mcp"]';
    assert.deepEqual(installedDesktopAgents({}), []);
    assert.deepEqual(installedDesktopAgents({ NIXI_AI_MIRROR_COMMAND: mirror }), ["ai-mirror"]);
    assert.deepEqual(installedDesktopAgents({ NIXI_OMARCHY_AGENT_PATH: omarchy }), ["omarchy"]);
    assert.deepEqual(installedDesktopAgents({ NIXI_OMARCHY_AGENT_PATH: omarchy, NIXI_AI_MIRROR_COMMAND: mirror }),
      ["ai-mirror", "omarchy"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
