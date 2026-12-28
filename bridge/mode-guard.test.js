// #279 (O7, O8): no card hands out more than the level Nixi set, and a mode Nixi did not set is put back.
// The option lists follow claude-agent-acp 0.117.0 and codex-acp 2.9.0, shortened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";
import { copyWith } from "./testing/copy-with.js";
import { trustModes } from "./trust-policy.js";

const mechanic = { trust: "mechanic" };
const tool = (call) => ({ type: "prompt", text: "PLEASE_TOOL " + JSON.stringify(call) });
const exitPlan = { toolCallId: "p1", title: "Ready to code?", kind: "switch_mode", options: [
  { optionId: "exit-plan-auto", name: "Yes, and use auto mode", kind: "allow_always" },
  { optionId: "exit-plan-bypass", name: "Yes, and bypass permissions", kind: "allow_always" },
  { optionId: "exit-plan-default", name: "Yes, manually approve edits", kind: "allow_once" },
  { optionId: "reject", name: "No, keep planning", kind: "reject_once" }] };
const fileOptions = [
  { optionId: "allow", name: "Yes", kind: "allow_once" },
  { optionId: "allow-with-updates", name: "Yes, allow all edits in nb/ during this session", kind: "allow_always" },
  { optionId: "reject", name: "No", kind: "reject_once" }];
const notebook = { toolCallId: "n1", title: "NotebookEdit", kind: "other", rawInput: { notebook_path: "/tmp/nb/a.ipynb", new_source: "x" },
  _meta: { claudeCode: { toolName: "NotebookEdit" } }, options: fileOptions };
const sandbox = { toolCallId: "c1", name: "request_permissions", title: "Additional sandbox permissions", kind: "other",
  rawInput: { permissions: { fileSystem: { write: ["/etc"] } } }, options: [
    { optionId: "allow_permissions_turn", name: "Yes, grant these permissions for this turn", kind: "allow_once" },
    { optionId: "allow_permissions_session", name: "Yes, grant these permissions for this session", kind: "allow_always" },
    { optionId: "reject_permissions", name: "No, continue without permissions", kind: "reject_once" }] };

// What the card was offered for `call`, and what the agent heard when the card answers `pick`.
async function card(call, pick, options = {}) {
  let seen = null;
  const run = await runBridge({ settings: mechanic, messages: [tool(call)], ...options,
    onPermission: (event) => { seen = event.options; return { type: "permission", id: event.id, optionId: pick }; } });
  return { seen, outcome: run.agent.find((e) => e.method === "permissionOutcome")?.outcome, run };
}

test("the card that ends a plan offers no auto and no bypass, and their ids do not reach the agent (O7)", async () => {
  const { seen, outcome } = await card(exitPlan, "exit-plan-bypass");
  assert.deepEqual(seen.map((o) => o.id), ["exit-plan-default", "reject"]);
  assert.deepEqual(outcome, { outcome: "cancelled" });
});

test("a notebook edit offers no 'allow all edits', like Edit and Write (O7)", async () => {
  for (const call of [notebook, { ...notebook, _meta: undefined }, { ...notebook, title: "Edit a.ipynb", rawInput: {} }]) {
    const { seen } = await card(call, "reject");
    assert.deepEqual(seen.map((o) => o.kind), ["allow_once", "reject_once"], JSON.stringify(call));
  }
});

test("Codex's sandbox permissions are for the turn only (O7)", async () => {
  const { seen, outcome } = await card(sandbox, "allow_permissions_session", { env: { NIXI_AGENT: "codex" } });
  assert.deepEqual(seen.map((o) => o.id), ["allow_permissions_turn", "reject_permissions"]);
  assert.deepEqual(outcome, { outcome: "cancelled" });
});

test("other tools keep their standing yes (#53)", async () => {
  const { seen } = await card({ toolCallId: "m1", title: "Type text", kind: "other", rawInput: { permissions: "x" },
    _meta: { claudeCode: { toolName: "mcp__ai-mirror__input" } }, options: fileOptions }, "reject");
  assert.deepEqual(seen.map((o) => o.kind), ["allow_once", "allow_always", "reject_once"]);
});

test("Claude's session is created without bypass (O7)", async () => {
  const run = await runBridge({});
  assert.equal(run.agent.find((e) => e.method === "newSession").meta.claudeCode.options.allowDangerouslySkipPermissions, false);
});

test("the modes a level may be in", () => {
  assert.deepEqual(trustModes("claude", "guide"), { allowed: ["plan"], known: ["plan", "default"] });
  assert.deepEqual(trustModes("claude", "mechanic"), { allowed: ["default", "plan"], known: ["default", "plan"] });
  assert.deepEqual(trustModes("opencode", "mechanic").allowed, ["build", "plan"]);
  assert.deepEqual(trustModes("codex", "mechanic"), { allowed: ["read-only"], known: ["read-only"] });
  assert.deepEqual(trustModes("claude", "nonsense").allowed, ["plan"]);
});

const notices = (run) => run.events.filter((e) => e.type === "notice" && /mode, which \w+ does not allow/.test(e.text));
const modesSet = (run) => run.agent.filter((e) => e.method === "setSessionMode").map((e) => e.modeId);
const cancels = (run) => run.agent.filter((e) => e.method === "cancel").length;
const noticed = ({ until }) => until((e) => e.type === "notice" && /mode, which \w+ does not allow/.test(e.text), "the mode notice");

test("Mechanic: a mode Nixi did not set stops the turn, is put back, and one line says so (O8)", async () => {
  const run = await runBridge({ settings: mechanic, messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits" }, noticed] });
  assert.equal(cancels(run), 1, "the turn was not stopped");
  assert.deepEqual(modesSet(run), ["default", "default"], "the mode was not put back");
  assert.equal(run.events.find((e) => e.type === "done").stopReason, "cancelled");
  assert.equal(notices(run).length, 1);
  assert.match(notices(run)[0].text, /^The agent was in acceptEdits mode, which Mechanic does not allow\. Nixi stopped the turn and put the mode back\.$/);
});

test("Guide: Mechanic's mode is not Guide's, also when it is reported as a config option (O8)", async () => {
  const run = await runBridge({ messages: [{ type: "prompt", text: "PLEASE_MODE default config" }, noticed] });
  assert.equal(cancels(run), 1);
  assert.deepEqual(modesSet(run), ["plan", "plan"]);
  assert.match(notices(run)[0].text, /default mode, which Guide does not allow/);
});

test("a card that waits when the mode changes is withdrawn, not left to be approved (O8)", async () => {
  const run = await runBridge({ settings: mechanic, messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits card" }, noticed] });
  assert.ok(run.events.some((e) => e.type === "permission"), "the card was never shown");
  assert.deepEqual(run.agent.find((e) => e.method === "permissionOutcome").outcome, { outcome: "cancelled" });
});

test("a card still being prepared when the mode changes is not shown, and YOLO does not answer for it (O8)", async (t) => {
  for (const [settings, held] of [[mechanic, false], [mechanic, true], [{ ...mechanic, permissionMode: "yolo" }, true]]) {
    const dir = mkdtempSync(join(tmpdir(), "nixi-mode-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // held: the request waits at a test pause point until the mode is back.
    const run = await runBridge({ settings, env: held ? { NIXI_TEST_PAUSE_DIR: dir, NIXI_TEST_PAUSE_POINTS: "decision" } : {},
      messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits run" }, noticed,
        () => writeFileSync(join(dir, "decision.1.release"), ""), sleep(300)] });
    assert.ok(!run.events.some((e) => e.type === "permission"), "a card was shown for the stopped turn");
    assert.deepEqual(run.agent.find((e) => e.method === "permissionOutcome").outcome, { outcome: "cancelled" });
  }
});

test("the next turn after a stopped one asks as before (O8)", async () => {
  const run = await runBridge({ settings: mechanic, onPermission: (event) => ({ type: "permission", id: event.id, optionId: "allow" }),
    messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits" }, noticed, { type: "prompt", text: "PLEASE_PLAIN" }] });
  assert.equal(run.agent.find((e) => e.method === "permissionOutcome").outcome.optionId, "allow");
});

test("a mode the agent reported while Nixi set its first one is judged as soon as the guard is armed (M4a)", async () => {
  // Well before the 5 s after which it is judged again anyway.
  const run = await runBridge({ env: { FAKE_AGENT_MODE_REPORT: "start:acceptEdits" }, messages: [sleep(1000)] });
  assert.deepEqual(modesSet(run), ["plan", "plan"]);
  assert.equal(notices(run).length, 1);
});

test("a turn stopped for its mode is not explained as Guide's refusal (O8)", async () => {
  const run = await runBridge({ messages: [{ type: "prompt", text: "PLEASE_MODE default card" }, noticed] });
  assert.ok(run.events.some((e) => e.type === "status" && /^Guide · not run/.test(e.text)), "nothing was refused first");
  assert.ok(!run.events.some((e) => e.type === "notice" && /stopped instead of answering/.test(e.text)));
});

test("plan at Mechanic, and a subagent's session, are left alone (O8)", async () => {
  const run = await runBridge({ settings: mechanic, messages: [
    { type: "prompt", text: "PLEASE_MODE plan" }, { type: "prompt", text: "PLEASE_MODE plan config" },
    { type: "prompt", text: "PLEASE_MODE bypassPermissions child" }, { type: "prompt", text: "PLEASE_MODE bypassPermissions child config" }] });
  assert.equal(cancels(run), 0);
  assert.equal(notices(run).length, 0);
  assert.deepEqual(modesSet(run), ["default"]);
});

// Claude starts in auto, and a change of model reports acceptEdits before Nixi sets its mode.
const autoStart = { FAKE_AGENT_MODES: JSON.stringify({ currentModeId: "auto", availableModes:
  ["auto", "default", "acceptEdits", "plan"].map((id) => ({ id, name: id })) }) };
test("the guard is not armed before Nixi has set its first mode (O8)", async (t) => {
  const env = { ...autoStart, NIXI_MODEL: "default", FAKE_AGENT_MODEL_REPORT: "acceptEdits" };
  const run = await runBridge({ env, messages: [{ type: "prompt", text: "hello" }] });
  assert.deepEqual(modesSet(run), ["plan"]);
  assert.equal(notices(run).length, 0);
  // Red: armed from the start, the same start is taken for the agent's own change.
  const script = await copyWith(t, "bridge.js", "let modeGuard =", "false", "true", { load: false });
  const red = await runBridge({ env, script, messages: [{ type: "prompt", text: "hello" }, noticed] });
  assert.equal(notices(red).length, 1);
});

const sleep = (ms) => () => new Promise((resolve) => setTimeout(resolve, ms));
const acks = (run) => run.events.filter((e) => e.type === "ack" && e.of === "trust").map((e) => [e.ok, e.trust]);
const fatals = (run) => run.events.filter((e) => e.type === "fatal");
const diagnostics = (run) => run.events.filter((e) => e.type === "diagnostic").map((e) => e.text);
const ackCount = (n) => ({ until, events }) => until(() => acks({ events }).length >= n, `${n} acks`);
const noticeCount = (n) => ({ until, events }) => until(() => notices({ events }).length >= n, `${n} notices`);
const ended = ({ until }) => until((e) => e.type === "fatal", "fatal");
const sent = (text) => ({ write }) => write({ type: "prompt", text });
// The bridge with a shorter time for a late report, so a test does not wait five seconds. `saves`: long enough for a
// busy disk, where a switch to Mechanic has to be saved within that time.
const saves = "1500";
const quick = (t, ms = "400") => copyWith(t, "bridge.js", "const MODE_ECHO_MS", "5000", ms, { load: false });
// A turn runs while the owner switches, one switch right after the other.
const switchDuringTurn = (...levels) => [
  async ({ write, until }) => { write({ type: "prompt", text: "HOLD_TURN" }); await until((e) => e.type === "text", "the turn"); },
  ({ write }) => { for (const trust of levels) write({ type: "trust", trust }); },
  ackCount(levels.length),
];
function untouched(run) {
  assert.equal(cancels(run), 0, "the owner's turn was stopped");
  assert.equal(notices(run).length, 0);
  assert.equal(fatals(run).length, 0);
}

// ---- the owner's own switches

test("a late Mechanic report after /guide leaves the owner's turn running (M4b)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_MODE_REPORT: "stale" },
    messages: [sleep(5200), ...switchDuringTurn("guide"), sleep(5200)] });
  assert.deepEqual(acks(run), [[true, "guide"]]);
  untouched(run);
  assert.deepEqual(modesSet(run), ["default", "plan"]);
});

test("a late Mechanic report after a file switch to Guide leaves the owner's turn running (M4b)", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t, "400"), env: { FAKE_AGENT_MODE_REPORT: "stale" },
    messages: [sleep(500),
      async ({ write, until }) => { write({ type: "prompt", text: "HOLD_TURN" }); await until((e) => e.type === "text", "the turn"); },
      async ({ home, until }) => {
        writeFileSync(join(home, ".config", "omarchy", "nixi.json"), JSON.stringify({ trust: "guide" }));
        await until((e) => e.type === "settings" && e.source === "file" && e.trust === "guide", "settings guide");
      }, sleep(500)] });
  untouched(run);
  assert.deepEqual(modesSet(run), ["default", "plan"]);
});

test("a Mechanic report that outlasts /guide's tolerance stops the owner's turn (M4b)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_MODE_REPORT: "stale-only" },
    messages: [sleep(5200), ...switchDuringTurn("guide"), sleep(500),
      ({ events }) => assert.ok(!events.some((e) => e.type === "done"), "the turn stopped during the tolerance"), noticed] });
  assert.equal(cancels(run), 1);
  assert.deepEqual(modesSet(run), ["default", "plan", "plan"]);
  assert.match(notices(run)[0].text, /default mode, which Guide does not allow/);
});

test("the owner's own switch stops nothing, also when the agent answers it late (O8)", async (t) => {
  const env = { FAKE_AGENT_MODE_REPORT: "echo", FAKE_AGENT_SLOW_MODE: "800" };
  const run = await runBridge({ env, script: await quick(t, saves), messages: [...switchDuringTurn("mechanic"), sleep(1700)] });
  assert.deepEqual(acks(run), [[true, "mechanic"]]);
  untouched(run);
  assert.deepEqual(modesSet(run), ["plan", "default"]);
  // Red: when a mode Nixi asked for is not tolerated, "default" is compared with Guide.
  const script = await copyWith(t, "bridge.js", "const modeWrong =", "> 0", "> 9", { load: false });
  const red = await runBridge({ env, script, messages: [...switchDuringTurn("mechanic"), noticed] });
  assert.equal(cancels(red), 1);
});

test("an owner's switch answered after 6 s stops nothing (O8)", async () => {
  const run = await runBridge({ env: { FAKE_AGENT_MODE_REPORT: "echo", FAKE_AGENT_SLOW_MODE: "6000" },
    messages: [...switchDuringTurn("mechanic"), sleep(200)] });
  assert.deepEqual(acks(run), [[true, "mechanic"]]);
  untouched(run);
});

test("quick switches reach the agent one after the other, and end in the last one's mode (M3)", async (t) => {
  for (const [first, levels, modes] of [["guide", ["guide", "mechanic"], ["plan", "plan", "default"]],
    ["mechanic", ["guide", "mechanic", "guide"], ["default", "plan", "default", "plan"]]]) {
    // The first of them is answered last when they are sent side by side.
    const run = await runBridge({ settings: { trust: first }, script: await quick(t, saves),
      env: { FAKE_AGENT_SLOW_MODE: "250", FAKE_AGENT_SLOW_MODE_ID: "plan", FAKE_AGENT_MODE_REPORT: "stale" },
      messages: [...switchDuringTurn(...levels), sleep(1900)] });
    assert.deepEqual(modesSet(run), modes);
    assert.equal(acks(run).at(-1)[1], levels.at(-1));
    untouched(run);
  }
});

test("two switches do not overlap at the agent (M3)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_HANG: "mode", NIXI_MODE_TIMEOUT_MS: "2000" }, messages: [
    ({ write }) => { write({ type: "trust", trust: "guide" }); write({ type: "trust", trust: "mechanic" }); }, sleep(400)] });
  assert.deepEqual(modesSet(run), ["default", "plan"], "the second switch was sent before the first had settled");
});

test("a mode reported by an agent that refuses the switch is never made up: nothing happens later (O8)", async (t) => {
  const run = await runBridge({ script: await quick(t), env: { FAKE_AGENT_REFUSE_MODE: "default" },
    messages: [...switchDuringTurn("mechanic"), sleep(700)] });
  assert.deepEqual(acks(run), [[false, "guide"]]);
  untouched(run);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
});

test("an agent that never answers a switch keeps the conversation (#40)", async (t) => {
  for (const [settings, to] of [[{}, "mechanic"], [mechanic, "guide"]]) {
    const run = await runBridge({ settings, script: await quick(t), env: { FAKE_AGENT_HANG: "mode", NIXI_MODE_TIMEOUT_MS: "800" },
      messages: [...switchDuringTurn(to), sleep(1700)] });
    assert.deepEqual(acks(run), [[false, "guide"]]);
    untouched(run);
  }
});

test("the same, when the agent had reported the mode it was rightly in (#40)", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t, "300"),
    env: { FAKE_AGENT_HANG: "mode", NIXI_MODE_TIMEOUT_MS: "800" },
    messages: [{ type: "prompt", text: "PLEASE_MODE default" }, ...switchDuringTurn("guide"), sleep(900)] });
  assert.deepEqual(acks(run), [[false, "guide"]]);
  untouched(run);
});

test("the same, when the mode was reported during the switch that asked for it (#40)", async (t) => {
  const run = await runBridge({ script: await quick(t, "300"),
    env: { FAKE_AGENT_HANG: "mode2", FAKE_AGENT_MODE_REPORT: "once:default", NIXI_MODE_TIMEOUT_MS: "800" },
    messages: [{ type: "trust", trust: "mechanic" }, ackCount(1), sleep(500), ...switchDuringTurn("guide").slice(0, 2), ackCount(2), sleep(900)] });
  assert.deepEqual(acks(run), [[true, "mechanic"], [false, "guide"]]);
  untouched(run);
});

test("a refused /guide does not make Nixi forget the mode the agent is in (M4a)", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t, "300"), env: { FAKE_AGENT_REFUSE_MODE: "plan" },
    messages: [{ type: "prompt", text: "PLEASE_MODE default" }, { type: "trust", trust: "guide" }, ended] });
  assert.match(fatals(run)[0].message, /^The agent was in default mode, which Guide does not allow/);
});

// ---- a switch to Mechanic that fails (M7)

test("a failed /mechanic that a newer switch overtook leaves the mode to that one (M7)", async () => {
  const run = await runBridge({ env: { FAKE_AGENT_REFUSE_MODE: "default" }, messages: [...switchDuringTurn("mechanic", "guide"), sleep(200)] });
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
  untouched(run);
});

test("a follow to Mechanic that a newer change overtook does not leave the agent in Mechanic's mode (M7)", async () => {
  const save = (settings) => ({ home }) => writeFileSync(join(home, ".config", "omarchy", "nixi.json"), JSON.stringify(settings));
  const run = await runBridge({ settings: {}, env: { FAKE_AGENT_SLOW_MODE: "1500", FAKE_AGENT_SLOW_MODE_ID: "default" }, messages: [
    save(mechanic), async ({ home }) => {
      while (!/"modeId":"default"/.test(readFileSync(join(home, "agent.log"), "utf8"))) await sleep(20)();
    }, save({ trust: "guide" }), sleep(2200)] });
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
  untouched(run);
});

test("a /mechanic that cannot be saved puts Guide's mode back at once, without a word and without stopping the turn (M7)", async (t) => {
  const damage = ({ home }) => writeFileSync(join(home, ".config", "omarchy", "nixi.json"), '{"trust": "guide",');
  const repair = ({ home }) => writeFileSync(join(home, ".config", "omarchy", "nixi.json"), "{}");
  const run = await runBridge({ settings: {}, script: await quick(t, saves), env: { FAKE_AGENT_MODE_REPORT: "echo" },
    messages: [damage, sleep(300), ...switchDuringTurn("mechanic"), sleep(1700), repair] });
  assert.deepEqual(acks(run), [[false, "guide"]]);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
  untouched(run);
});

test("a /mechanic that times out although the agent lands there is put back (M7)", async (t) => {
  const run = await runBridge({ script: await quick(t, saves),
    env: { FAKE_AGENT_MODE_REPORT: "echo", FAKE_AGENT_SLOW_MODE: "1800", FAKE_AGENT_SLOW_MODE_ID: "default", NIXI_MODE_TIMEOUT_MS: "1000" },
    messages: [...switchDuringTurn("mechanic"), sleep(1900)] });
  assert.deepEqual(acks(run), [[false, "guide"]]);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
  untouched(run);
});

test("a follow to Mechanic that fails puts Guide's mode back too, and a failure of that is a diagnostic only (M7)", async () => {
  for (const [env, diagnostic] of [[{ FAKE_AGENT_REFUSE_MODE: "default" }, /Could not move the session to Mechanic/],
    [{ FAKE_AGENT_HANG: "mode", NIXI_MODE_TIMEOUT_MS: "800" }, /Could not set the session mode again/]]) {
    const run = await runBridge({ settings: {}, env, messages: [
      ({ home }) => writeFileSync(join(home, ".config", "omarchy", "nixi.json"), JSON.stringify(mechanic)),
      ({ until }) => until((e) => e.type === "diagnostic" && diagnostic.test(e.text), "the diagnostic"), sleep(100)] });
    assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
    untouched(run);
  }
});

// ---- a slow agent or disk (#281)

// A switch to Mechanic whose save takes `ms`, or never ends, or fails after it. `also`: more changes to the copy.
const slowSave = (t, { ms = 1000, fails = false, also = [] } = {}) => copyWith(t, "bridge.js", "const MODE_ECHO_MS", "5000", "400",
  { load: false, also: [["await mergeSettings({ trust: next })", "await mergeSettings",
    `await new Promise((r) => { if (${ms}) setTimeout(r, ${ms}); }); if (${fails}) throw new Error("disk"); await mergeSettings`], ...also] });
const stoppedOnce = (run) => {
  assert.equal(cancels(run), 1);
  assert.equal(fatals(run).length, 0);
  assert.equal(notices(run).length, 1);
  assert.match(notices(run)[0].text, /default mode, which Guide does not allow\. Nixi stopped the turn/);
};

test("#281 O1: a /mechanic that is saved slowly stops nothing", async (t) => {
  const run = await runBridge({ settings: {}, script: await slowSave(t), env: { FAKE_AGENT_MODE_REPORT: "echo" },
    messages: [...switchDuringTurn("mechanic"), sleep(700)] });
  assert.deepEqual(acks(run), [[true, "mechanic"]]);
  untouched(run);
  assert.deepEqual(modesSet(run), ["plan", "default"]);
});

test("#281 O2: a /mechanic that is saved slowly and fails stops nothing, and Guide's mode is put back", async (t) => {
  // The old mode is reported 700 ms into the reset: the time after the failed save is over, the reset's own is not.
  const env = { FAKE_AGENT_SLOW_MODE: "1000", FAKE_AGENT_SLOW_MODE_ID: "plan", FAKE_AGENT_MODE_REPORT: "nth:2:700:default" };
  const run = await runBridge({ settings: {}, script: await slowSave(t, { fails: true }), env,
    messages: [...switchDuringTurn("mechanic"), sleep(1800)] });
  assert.deepEqual(acks(run), [[false, "guide"]]);
  untouched(run);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
});

// The first /guide is never answered; the second comes when the time for the first is over.
const guideTwice = [...switchDuringTurn("guide"), sleep(700), ({ write }) => write({ type: "trust", trust: "guide" }), ackCount(2)];
const unanswered = { FAKE_AGENT_HANG: "mode#2", NIXI_MODE_TIMEOUT_MS: "300" };

test("#281 O3: a second /guide after one that was not answered stops nothing for a late report of the old mode", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t), env: { ...unanswered, FAKE_AGENT_MODE_REPORT: "nth:2:50:default" },
    messages: [...guideTwice, sleep(700)] });
  assert.deepEqual(acks(run), [[false, "guide"], [true, "guide"]]);
  untouched(run);
  assert.deepEqual(modesSet(run), ["default", "plan", "plan"]);
});

test("#281 O4: an agent that stays in the old mode after a second /guide is caught", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t), env: { ...unanswered, FAKE_AGENT_MODE_REPORT: "nth-only:2:50:default" },
    messages: [...guideTwice, noticed] });
  stoppedOnce(run);
  assert.deepEqual(modesSet(run), ["default", "plan", "plan", "plan"]);
});

test("#281 O4: an agent that stays in Mechanic's mode after a failed save is caught", async (t) => {
  const run = await runBridge({ settings: {}, script: await slowSave(t, { fails: true }), env: { FAKE_AGENT_MODE_REPORT: "nth-only:2:50:default" },
    messages: [...switchDuringTurn("mechanic"), noticed] });
  stoppedOnce(run);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan", "plan"]);
});

test("#281 O4: Mechanic's mode is not left alone for a save that never ends", async (t) => {
  const also = [["const MODE_SAVE_MS", "30000", "800"]];
  const run = await runBridge({ settings: {}, script: await slowSave(t, { ms: 0, also }), env: { FAKE_AGENT_MODE_REPORT: "nth-only:1:50:default" },
    messages: [async ({ write, until }) => { write({ type: "prompt", text: "HOLD_TURN" }); await until((e) => e.type === "text", "the turn"); },
      ({ write }) => write({ type: "trust", trust: "mechanic" }), sleep(700),
      ({ events }) => assert.equal(notices({ events }).length, 0, "stopped before the limit"), noticed] });
  stoppedOnce(run);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan"]);
});

test("#281 O4: /guide during a save ends the time for Mechanic's mode, not the save", async (t) => {
  const run = await runBridge({ settings: {}, script: await slowSave(t, { ms: 3000 }), env: { FAKE_AGENT_MODE_REPORT: "nth-only:2:50:default" },
    messages: [async ({ write, until }) => { write({ type: "prompt", text: "HOLD_TURN" }); await until((e) => e.type === "text", "the turn"); },
      ({ write }) => write({ type: "trust", trust: "mechanic" }), sleep(700), ({ write }) => write({ type: "trust", trust: "guide" }), noticed,
      ({ events }) => assert.equal(acks({ events }).length, 0, "the save had ended before the stop")] });
  stoppedOnce(run);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan", "plan"]);
});

test("#281: a save leaves only the mode Nixi asked for alone, not one the agent offers later", async (t) => {
  const run = await runBridge({ settings: {}, script: await slowSave(t, { ms: 3000 }),
    env: { NIXI_AGENT: "opencode", FAKE_AGENT_MODES: "config-plan", FAKE_AGENT_MODE_ANSWER: "plan" },
    messages: [({ write }) => write({ type: "trust", trust: "mechanic" }), sleep(700), sent("PLEASE_MODE build"), noticed,
      ({ events }) => assert.equal(acks({ events }).length, 0, "the save had ended before the stop")] });
  assert.equal(cancels(run), 1);
  assert.match(notices(run)[0].text, /build mode, which Guide does not allow/);
});

test("#281: a save does not use up the tries to put a mode back", async (t) => {
  // Two tries are used at once; the agent's next change comes when their time is over and the save still runs.
  const run = await runBridge({ settings: {}, script: await slowSave(t, { ms: 4000 }), env: { FAKE_AGENT_MODE_REPORT: "twice:auto" },
    messages: [({ write }) => write({ type: "trust", trust: "mechanic" }), noticeCount(1), sleep(900), sent("PLEASE_MODE auto"), noticeCount(2),
      ({ events }) => assert.equal(acks({ events }).length, 0, "the save had ended before the second change")] });
  assert.equal(fatals(run).length, 0);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan", "plan", "plan"]);
});

test("#281: a reset behind a newer /guide does not make that one's time longer", async (t) => {
  // The file's switch to Mechanic is still with the agent when /guide comes. /guide is not answered, and the reset for
  // the file's switch goes out after it. 1.2 s into the reset the time of /guide is over.
  const env = { FAKE_AGENT_SLOW_MODE: "1000", FAKE_AGENT_HANG: "mode#3", NIXI_MODE_TIMEOUT_MS: "1500", FAKE_AGENT_MODE_REPORT: "nth:3:1200:default" };
  const run = await runBridge({ settings: {}, script: await quick(t, "700"), env, messages: [
    async ({ write, until }) => { write({ type: "prompt", text: "HOLD_TURN" }); await until((e) => e.type === "text", "the turn"); },
    async ({ home }) => {
      writeFileSync(join(home, ".config", "omarchy", "nixi.json"), JSON.stringify(mechanic));
      while (!/"modeId":"default"/.test(readFileSync(join(home, "agent.log"), "utf8"))) await sleep(20)();
    }, ({ write }) => write({ type: "trust", trust: "guide" }), noticed] });
  stoppedOnce(run);
  assert.deepEqual(modesSet(run).slice(0, 4), ["plan", "default", "plan", "plan"]);
});

test("#281: an answer that names another mode does not confirm the one asked for", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t, "1500"),
    env: { NIXI_AGENT: "opencode", FAKE_AGENT_MODES: "config", FAKE_AGENT_MODE_ANSWER: "build" },
    messages: [...switchDuringTurn("guide"), sleep(1000), ({ write }) => write({ type: "trust", trust: "guide" }), ackCount(2), sleep(900),
      ({ events }) => assert.equal(events.filter((e) => e.type === "done").length, 0, "the turn stopped in the second switch's time")] });
  assert.deepEqual(acks(run), [[true, "guide"], [true, "guide"]]);
});

// ---- the agent's own changes, crossed with the owner's

test("Guide, Mechanic, Guide, then the agent goes to default: caught when the time is up, not kept (O8)", async (t) => {
  const run = await runBridge({ script: await quick(t, saves), messages: [{ type: "trust", trust: "mechanic" },
    { type: "trust", trust: "guide" }, { type: "prompt", text: "PLEASE_MODE default" }, noticed] });
  assert.equal(cancels(run), 1);
  assert.deepEqual(modesSet(run), ["plan", "default", "plan", "plan"]);
  assert.match(notices(run)[0].text, /default mode, which Guide does not allow/);
});

test("Mechanic's mode reported during the switch to Guide does not stay (O8)", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t), env: { FAKE_AGENT_MODE_REPORT: "once:default" },
    messages: [{ type: "trust", trust: "guide" }, noticed] });
  assert.deepEqual(modesSet(run), ["default", "plan", "plan"]);
  assert.match(notices(run)[0].text, /^The agent was in default mode, which Guide does not allow\. Nixi put the mode back\.$/);
});

test("a late report that is never followed is the agent's mode as far as Nixi can tell (O8)", async (t) => {
  const run = await runBridge({ script: await quick(t, saves), settings: mechanic, env: { FAKE_AGENT_MODE_REPORT: "stale-only" },
    messages: [...switchDuringTurn("guide", "mechanic", "guide"), noticed] });
  assert.equal(cancels(run), 1);
  assert.equal(modesSet(run).at(-1), "plan");
});

test("the agent's own change during the owner's switch is caught, and Mechanic ends in its own mode (O8)", async () => {
  const run = await runBridge({ env: { FAKE_AGENT_MODE_REPORT: "once:acceptEdits", FAKE_AGENT_SLOW_MODE: "200" },
    messages: [...switchDuringTurn("mechanic"), noticed, sleep(500)] });
  assert.equal(cancels(run), 1);
  assert.equal(notices(run).length, 1);
  assert.deepEqual(acks(run), [[true, "mechanic"]]);
  assert.equal(modesSet(run).at(-1), "default");
});

test("a restore uses the level in force when it is sent: /guide during it is not undone (M3)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_SLOW_MODE: "300", FAKE_AGENT_MODE_REPORT: "once:acceptEdits" }, messages: [
    sent("PLEASE_MODE acceptEdits"), ({ until }) => until((e) => e.type === "done", "the stopped turn"),
    { type: "trust", trust: "guide" }, noticed, sleep(400)] });
  // The start, the restore, the owner's switch, the restore's second set.
  assert.deepEqual(modesSet(run), ["default", "default", "plan", "plan"]);
  assert.equal(notices(run).length, 1);
  assert.equal(fatals(run).length, 0);
});

test("the guard's own restore opens no door: Mechanic's mode at Guide soon after it is caught (O8)", async (t) => {
  const run = await runBridge({ script: await quick(t, saves), settings: mechanic, messages: [
    sent("PLEASE_MODE acceptEdits"), noticed, { type: "trust", trust: "guide" }, sent("PLEASE_MODE default"), noticeCount(2)] });
  assert.match(notices(run)[1].text, /default mode, which Guide does not allow/);
  assert.equal(modesSet(run).at(-1), "plan");
});

// ---- the restore (M5)

test("one change reported twice is put back, said once and not fatal (O8)", async () => {
  for (const env of [{}, { FAKE_AGENT_MODE_REPORT: "echo" }]) {
    const run = await runBridge({ settings: mechanic, env, messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits both" }, noticed, sleep(300)] });
    assert.equal(fatals(run).length, 0, JSON.stringify(fatals(run)));
    assert.equal(notices(run).length, 1);
    assert.ok(modesSet(run).length <= 3 && modesSet(run).every((mode) => mode === "default"), modesSet(run).join());
  }
});

test("a wrong report during the restore sets the mode once more, not fatal (M5)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_MODE_REPORT: "once:acceptEdits" },
    messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits" }, noticed, sleep(200)] });
  assert.equal(fatals(run).length, 0);
  assert.deepEqual(modesSet(run), ["default", "default", "default"]);
  assert.equal(notices(run).length, 1);
});

test("a wrong report during both sets is judged again when the time is up, and that restore can succeed (M5)", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t), env: { FAKE_AGENT_MODE_REPORT: "twice:acceptEdits" },
    messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits" }, noticeCount(2), sleep(600)] });
  assert.equal(fatals(run).length, 0);
  assert.equal(notices(run).length, 2);
  assert.deepEqual(modesSet(run), ["default", "default", "default", "default"]);
});

test("an agent that goes back to the wrong mode after each answer is put back twice at most (M5)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_MODE_REPORT: "after:acceptEdits" },
    messages: [sent("PLEASE_MODE acceptEdits"), ended] });
  assert.deepEqual(modesSet(run), ["default", "default", "default"]);
  assert.equal(notices(run).length, 2);
  assert.match(fatals(run)[0].message, /it changed again/);
});

test("a change long after a restore that needed both sets is a new one, not the end (M5)", async (t) => {
  const run = await runBridge({ settings: mechanic, script: await quick(t), messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits both" },
    noticed, sleep(900), sent("PLEASE_MODE acceptEdits both"), noticeCount(2), sleep(200)] });
  assert.equal(fatals(run).length, 0);
});

test("a mode that cannot be put back ends the conversation, with the reason (M5)", async (t) => {
  for (const [env, reason] of [
    [{ FAKE_AGENT_MODE_REPORT: "late:acceptEdits" }, /it changed again/],
    [{ FAKE_AGENT_MODE_REPORT: "acceptEdits" }, /it stayed there/],
    [{ FAKE_AGENT_REFUSE_MODE: "default" }, /Fake mode refused/],
    [{ FAKE_AGENT_HANG: "mode", NIXI_MODE_TIMEOUT_MS: "800" }, /did not answer within/],
    [{ NIXI_AGENT: "opencode", FAKE_AGENT_MODES: "config", FAKE_AGENT_MODE_ANSWER: "general" }, /it stayed there/]]) {
    const run = await runBridge({ settings: mechanic, env, script: await quick(t), messages: [sent("PLEASE_MODE acceptEdits"), ended] });
    assert.match(fatals(run)[0].message, /^The agent was in \w+ mode, which Mechanic does not allow, and Nixi could not keep it in the right mode: /);
    assert.match(fatals(run)[0].message, reason);
  }
});

test("a wrong report in a newer turn during the restore stops that turn too (M5)", async () => {
  const run = await runBridge({ settings: mechanic, env: { FAKE_AGENT_SLOW_MODE: "500" }, messages: [
    { type: "prompt", text: "PLEASE_MODE acceptEdits" }, { type: "prompt", text: "PLEASE_MODE acceptEdits" }, noticed, sleep(700)] });
  assert.equal(cancels(run), 2);
  assert.deepEqual(run.events.filter((e) => e.type === "done").map((e) => e.stopReason), ["cancelled", "cancelled"]);
  assert.equal(notices(run).length, 1);
  assert.equal(fatals(run).length, 0);
});

test("OpenCode's modes as a config option: a mode of its own is put back (O8)", async () => {
  const run = await runBridge({ settings: mechanic, env: { NIXI_AGENT: "opencode", FAKE_AGENT_MODES: "config" },
    messages: [{ type: "prompt", text: "PLEASE_MODE general config" }, noticed, sleep(200)] });
  assert.equal(fatals(run).length, 0);
  assert.equal(cancels(run), 1);
  assert.equal(run.agent.filter((e) => e.method === "setSessionConfigOption" && e.value === "build").length, 2);
});

// ---- a mode the agent does not offer (M6)

test("modes offered in a group are offered (M6)", async () => {
  const run = await runBridge({ settings: mechanic, env: { NIXI_AGENT: "opencode", FAKE_AGENT_MODES: "config-groups" } });
  assert.deepEqual(run.agent.filter((e) => e.method === "setSessionConfigOption").map((e) => e.value), ["build"]);
});

const catalog = (current, ...ids) => ({ FAKE_AGENT_MODES: JSON.stringify({ currentModeId: current,
  availableModes: [current, ...ids].map((id) => ({ id, name: id })) }) });

test("Mechanic, 'default' renamed: Nixi starts, in plan, never left in auto (M6)", async () => {
  const run = await runBridge({ settings: mechanic, env: catalog("auto", "manual", "plan") });
  assert.deepEqual(modesSet(run), ["plan"]);
  assert.ok(diagnostics(run).includes("Session mode default is not offered by this agent; using plan"));
});

test("Guide, 'plan' renamed: Nixi starts, in default, and that mode is Guide's then (M6)", async (t) => {
  const run = await runBridge({ env: catalog("auto", "default", "planning"), script: await quick(t, "100"),
    messages: [sleep(200), { type: "prompt", text: "PLEASE_MODE default" }, { type: "prompt", text: "PLEASE_WRITE" }] });
  assert.deepEqual(modesSet(run), ["default"]);
  assert.ok(diagnostics(run).includes("Session mode plan is not offered by this agent; using default"));
  assert.deepEqual(run.agent.find((e) => e.method === "permissionOutcome").outcome, { outcome: "cancelled" });
  untouched(run);
});

test("no mode Nixi knows: refused, with the reason, also when no current mode is named (M6)", async () => {
  const unnamed = { FAKE_AGENT_MODES: JSON.stringify({ availableModes: ["auto", "acceptEdits"].map((id) => ({ id, name: id })) }) };
  for (const settings of [{}, mechanic])
    for (const env of [catalog("auto", "acceptEdits"), unnamed])
      await assert.rejects(runBridge({ settings, env }), /offers no .* mode, so Nixi cannot hold (Guide|Mechanic)/);
});

test("an agent without a mode list keeps today's behaviour, whatever it reports (M6)", async () => {
  const run = await runBridge({ env: { FAKE_AGENT_MODES: JSON.stringify({ currentModeId: "x", availableModes: [] }) },
    messages: [{ type: "prompt", text: "PLEASE_MODE acceptEdits" }] });
  assert.ok(diagnostics(run).includes("Session mode plan is not offered by this agent; relying on permission handling"));
  untouched(run);
});
