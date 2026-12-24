// #195: the owner's show and hide, the runner's one internal entry and the one shown state, against a real broker,
// a real runner and fake launchers only. Temp HOME and runtime dir. Bridge-level cases are in omarchy-bridge.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";
import { createBroker } from "./grant-broker.js";
import { createRunner, launcherEnv, INTERNAL } from "./omarchy-runner.js";
import { prepareCall, scopeOf } from "./omarchy-mcp.js";
import { createDesk } from "./signin.js";

const here = dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(predicate, label, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (predicate()) return;
  throw new Error(`timed out waiting for ${label}`);
}

// A copy of a bridge module with one substitution, its relative imports pointed back at the real files. Reds are
// built this way, never by editing the worktree.
export async function copyWith(t, file, from, to) {
  const source = readFileSync(join(here, file), "utf8");
  assert.equal(source.split(from).length, 2, `${file}: "${from}" must occur exactly once`);
  const dir = mkdtempSync(join(tmpdir(), "nixi-copy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const copy = source.replace(from, to)
    .replace(/from "\.\/([^"]+)"/g, (_, name) => `from "${pathToFileURL(join(here, name)).href}"`);
  const path = join(dir, file.replace(/\.js$/, ".mjs"));
  writeFileSync(path, copy);
  return import(pathToFileURL(path).href);
}

function setup(t, { extra = {}, create = createRunner } = {}) {
  const home = mkdtempSync(join(tmpdir(), "nixi-desk-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const runtime = join(home, "run");
  mkdirSync(runtime, { mode: 0o700 });
  const tree = makeFakeOmarchy(join(home, "omarchy"));
  mkdirSync(join(home, ".config/omarchy"), { recursive: true });
  writeFileSync(join(home, ".config/omarchy/nixi.json"), JSON.stringify({ desktopAgents: ["omarchy"] }));
  const log = join(home, "launcher.log");
  const env = launcherEnv({ PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: runtime, NIXI_FAKE_OMARCHY_LOG: log,
    ...extra }, tree);
  const events = [];
  const state = { on: true };
  const broker = createBroker({ now: Date.now, setTimer: (f, ms) => setTimeout(f, ms).unref(), clearTimer: clearTimeout,
    emit: e => events.push(e), admit: () => true, onRevoke: () => {} });
  let runner;
  const desk = createDesk({ emit: e => events.push(e), run: o => runner.runInternal(o), gate: () => state.on });
  runner = create({ broker, admit: () => true, env, bindTurn: async () => ({ ok: true, turn: 1 }),
    onDesk: e => desk.onDesk(e) });
  t.after(() => runner.killAllSync());
  const lines = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  const runs = () => lines().filter(l => !l.event);
  const marks = (event, pid) => lines().filter(l => l.event === event && (pid === undefined || l.pid === pid));
  const deskStates = () => events.filter(e => e.type === "desk_state").map(e => e.shown);
  const answer = async (scope, allow = true) => {
    await waitFor(() => events.some(e => e.type === "grant_request" && e.scope === scope && !e.answered), `grant_request ${scope}`);
    const request = events.filter(e => e.type === "grant_request" && e.scope === scope && !e.answered).at(-1);
    request.answered = true;
    broker.answer(request.id, allow);
  };
  return { home, tree, log, env, events, state, broker, runner, desk, lines, runs, marks, deskStates, answer };
}

const conn = (connId = 1) => ({ connId });
const msg = (call, tool, args = {}) => ({ call, toolUseId: `toolu_${call}`, tool, args });

async function started(s, verb) {
  await waitFor(() => s.runs().some(r => r.argv[0] === verb), `${verb} started`);
  const pid = s.runs().filter(r => r.argv[0] === verb).at(-1).pid;
  await waitFor(() => s.marks("ready", pid).length > 0, `${verb} ready`);
  return pid;
}

// A model call that needs a grant: start it, answer the card, wait for its launcher (or its result).
async function granted(s, call, tool, scope, args = {}) {
  const promise = s.runner.run(conn(), msg(call, tool, args));
  await s.answer(scope);
  return promise;
}

test("runInternal: exact argv per verb from the closed table, and a bad window id is refused", async t => {
  const s = setup(t);
  for (const verb of ["show", "hide", "windows", "tabs"]) {
    const r = s.runner.runInternal({ verb, scope: "foreground", timeoutMs: 5000 });
    assert.equal(r.ok, true, verb);
    await r.done;
  }
  const read = s.runner.runInternal({ verb: "read", windowId: "0x55d1", scope: "foreground", timeoutMs: 5000 });
  await read.done;
  assert.deepEqual(s.runs().map(r => [r.exe.split("/").at(-1), r.argv]), [
    ["omarchy-agent-computer", ["show", "--json"]],
    ["omarchy-agent-computer", ["hide", "--json"]],
    ["omarchy-agent-computer", ["windows", "--own", "--json"]],
    ["omarchy-agent-browser", ["tabs", "--json"]],
    ["omarchy-agent-computer", ["read", "--own", "--window", "0x55d1", "--limit", "2000", "--json"]],
  ]);
  for (const windowId of ["-x", "--foreground", "0x1 --limit", "a\tb", "", undefined, 7])
    assert.equal(s.runner.runInternal({ verb: "read", windowId, timeoutMs: 1000 }).ok, false, String(windowId));
  assert.equal(s.runner.runInternal({ verb: "show", windowId: "0x1", timeoutMs: 1000 }).ok, false);
  for (const verb of ["click", "type", "borrow", "constructor", "__proto__"])
    assert.equal(s.runner.runInternal({ verb, timeoutMs: 1000 }).ok, false, verb);
  assert.equal(s.runs().length, 5, "no refused verb launched");
});

test("runInternal: never throws; a refusing gate or a missing launcher is { ok: false, why }", async t => {
  const s = setup(t);
  const gated = s.runner.runInternal({ verb: "show", scope: "foreground", timeoutMs: 1000, gate: () => false });
  assert.equal(gated.ok, false);
  assert.equal(typeof gated.why, "string");
  rmSync(join(s.tree, "bin/omarchy-agent-browser")); // resolveOmarchyAgent now throws
  const broken = s.runner.runInternal({ verb: "hide", timeoutMs: 1000 });
  assert.equal(broken.ok, false);
  assert.equal(s.runs().length, 0);
  // The desk's cleanup counts that as a failed hide and throws nothing.
  s.desk.onDesk({ tool: "agent_desktop_show", phase: "spawned", entry: {} });
  s.desk.onDesk({ tool: "agent_desktop_show", phase: "exit", entry: { child: { exitCode: 0 }, stopping: null } });
  assert.equal(s.desk.shown(), true);
  assert.equal(await s.desk.cleanup("stop"), false);
});

test("runInternal registers A4's record shape: foreground is reached by stopScopes and closeConn, a null scope only by all", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  const a = s.runner.runInternal({ verb: "show", scope: "foreground", timeoutMs: 10000 });
  const pa = await started(s, "show");
  await s.runner.stopScopes(["foreground"], false);
  assert.ok(a.entry.exited && s.marks("sigint", pa).length === 1);

  const b = s.runner.runInternal({ verb: "hide", scope: "foreground", timeoutMs: 10000 });
  const pb = await started(s, "hide");
  s.runner.closeConn(INTERNAL);
  await b.done;
  assert.equal(s.marks("sigint", pb).length, 1);

  const c = s.runner.runInternal({ verb: "hide", scope: null, timeoutMs: 10000 });
  await waitFor(() => s.runs().length === 3, "third launch");
  const pc = s.runs().at(-1).pid;
  await waitFor(() => s.marks("ready", pc).length > 0, "null-scope hide ready");
  await s.runner.stopScopes(["foreground", "agent-desktop"], false);
  await sleep(100);
  assert.equal(c.entry.exited, false, "a scoped stop does not reach a scope-null child");
  await s.runner.stopScopes([], true);
  assert.ok(c.entry.exited && s.marks("sigint", pc).length === 1);
});

test("guard lines: A4's guard:epoch and guard:register in run are unchanged; runInternal and the cleanup carry their own marks", () => {
  const runner = readFileSync(join(here, "omarchy-runner.js"), "utf8").split("\n");
  const line = mark => runner.filter(l => l.includes(mark));
  assert.deepEqual(line("// guard:epoch").map(l => l.trim()),
    ['if (scope && broker.epochOf(scope) !== seen) return refused("the grant ended before the call could start"); // guard:epoch']);
  assert.deepEqual(line("// guard:register").map(l => l.trim()), ["running.set(key, { entry, scope, conn }); // guard:register"]);
  assert.deepEqual(line("// guard:internal-register").map(l => l.trim()),
    ["running.set(key, { entry, scope, conn: INTERNAL }); // guard:internal-register"]);
  const signin = readFileSync(join(here, "signin.js"), "utf8").split("\n");
  assert.deepEqual(signin.filter(l => l.includes("// guard:cleanup-scope")).map(l => l.trim()), ["scope: null, // guard:cleanup-scope"]);
  assert.equal(signin.filter(l => l.includes("// guard:cleanup-release")).length, 1);
  // runInternal's section has no await between the gate and the register line.
  const body = runner.join("\n");
  const section = body.slice(body.indexOf("if (gate() !== true)"), body.indexOf("// guard:internal-register"));
  assert.ok(section.length > 0 && !section.includes("await"));
});

test("red by substitution: without guard:internal-register's running.set an internal show outlives runner.stop()", async t => {
  const copy = await copyWith(t, "omarchy-runner.js", "running.set(key, { entry, scope, conn: INTERNAL });",
    "new Map().set(key, { entry, scope, conn: INTERNAL });");
  const red = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "3000" }, create: copy.createRunner });
  const r = red.runner.runInternal({ verb: "show", scope: "foreground", timeoutMs: 10000 });
  const pid = await started(red, "show");
  await red.runner.stop();
  await sleep(100);
  assert.equal(r.entry.exited, false, "the copy cannot reach it");
  assert.equal(red.marks("sigint", pid).length, 0);
  r.entry.stop();
  await r.done;
  // The real runner ends it.
  const real = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "3000" } });
  const g = real.runner.runInternal({ verb: "show", scope: "foreground", timeoutMs: 10000 });
  const gpid = await started(real, "show");
  await real.runner.stop();
  assert.ok(g.entry.exited);
  assert.equal(real.marks("sigint", gpid).length, 1);
});

test("the model's tools stay A4's: show and hide under foreground, no tool for the owner's desk_show", () => {
  assert.equal(scopeOf("agent_desktop_show", {}), "foreground");
  assert.equal(scopeOf("agent_desktop_hide", {}), "foreground");
  for (const name of ["desk_show", "desk_hide", "runInternal"])
    assert.match(prepareCall(name, {}, {}).refused.content[0].text, /^Unknown tool/);
});

test("owner show and hide: one show, shown and desk_state once; shown again acks with no launch; hide then show", async t => {
  const s = setup(t);
  assert.deepEqual(await s.desk.show(), { ok: true });
  assert.deepEqual(s.deskStates(), [true]);
  assert.deepEqual(await s.desk.show(), { ok: true });
  assert.equal(s.runs().length, 1, "shown already: nothing runs");
  assert.deepEqual(s.deskStates(), [true]);
  assert.deepEqual(await s.desk.hide(), { ok: true });
  assert.deepEqual(await s.desk.hide(), { ok: true });
  assert.deepEqual(await s.desk.show(), { ok: true });
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["show", "hide", "show"]);
  assert.deepEqual(s.deskStates(), [true, false, true]);
  assert.equal(s.events.filter(e => e.type === "grant_request" || e.type === "grants").length, 0, "no grant path");
});

test("owner show: a failing show acks false with shown unchanged and no desk_state", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_FAIL_SHOW: "1" } });
  assert.deepEqual(await s.desk.show(), { ok: false, message: "Could not show the agent desktop" });
  assert.equal(s.desk.shown(), false);
  assert.equal(s.desk.showKilled(), false, "a non-zero exit that was not stopped is not a shown desktop");
  assert.deepEqual(s.deskStates(), []);
  assert.equal(await s.desk.cleanup("owner"), true);
  assert.equal(s.runs().length, 1, "nothing to hide");
});

test("owner hide with showKilled runs one hide; with nothing shown, none", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "3000" } });
  const showing = s.desk.show();
  await started(s, "show");
  await s.runner.stopScopes(["foreground"], false); // a turn end or revoke kills it
  assert.deepEqual(await showing, { ok: false, message: "Could not show the agent desktop" });
  assert.equal(s.desk.showKilled(), true);
  assert.equal(s.desk.shown(), false);
  assert.deepEqual(await s.desk.hide(), { ok: true });
  assert.equal(s.desk.showKilled(), false);
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["show", "hide"]);
  assert.deepEqual(await s.desk.hide(), { ok: true });
  assert.equal(s.runs().length, 2);
});

test("busy: an owner show or hide meeting an internal show or hide in flight is refused at once; a model show is not", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "800" } });
  const showing = s.desk.show();
  await started(s, "show");
  for (const verb of ["show", "hide"]) {
    const t0 = Date.now();
    assert.deepEqual(await s.desk[verb](), { ok: false, message: "busy, try again" });
    assert.ok(Date.now() - t0 < 100);
  }
  assert.equal(s.runs().length, 1, "busy launched nothing");
  // The model's show in the same window is A4's tool: not counted, not refused.
  const model = granted(s, "m1", "agent_desktop_show", "foreground");
  await waitFor(() => s.runs().length === 2, "the model's show runs");
  assert.equal((await model).isError, undefined);
  assert.deepEqual(await showing, { ok: true });
});

test("model show and hide under a live foreground grant move shown and desk_state", async t => {
  const s = setup(t);
  await granted(s, "m1", "agent_desktop_show", "foreground");
  assert.equal(s.desk.shown(), true);
  await s.runner.run(conn(), msg("m2", "agent_desktop_hide"));
  assert.equal(s.desk.shown(), false);
  assert.deepEqual(s.deskStates(), [true, false]);
});

test("model show with no foreground grant: A4's card, nothing runs before the click, a denial leaves shown alone", async t => {
  const s = setup(t);
  const call = s.runner.run(conn(), msg("m1", "agent_desktop_show"));
  await waitFor(() => s.events.some(e => e.type === "grant_request" && e.scope === "foreground"), "the card");
  assert.equal(s.runs().length, 0);
  await s.answer("foreground", false);
  assert.equal((await call).isError, true);
  assert.equal(s.runs().length, 0);
  assert.equal(s.desk.shown(), false);
  assert.deepEqual(s.deskStates(), []);
});

test("a model show in flight killed by Stop counts as showKilled: one cleanup hide although shown never became true", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "3000" } });
  const model = granted(s, "m1", "agent_desktop_show", "foreground");
  const pid = await started(s, "show");
  await s.runner.stop();
  await model;
  assert.equal(s.marks("sigint", pid).length, 1);
  assert.equal(s.desk.shown(), false);
  assert.equal(await s.desk.cleanup("stop"), true);
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["show", "hide"]);
  assert.equal(await s.desk.cleanup("stop"), true, "a repeat finds the state clear");
  assert.equal(s.runs().length, 2);
});

test("a stopped borrow sets showKilled and gets one cleanup hide; a borrow that ends on its own changes nothing", async t => {
  const s = setup(t);
  await granted(s, "b1", "agent_desktop_borrow", "foreground", { reason: "sign in" });
  assert.equal(s.desk.showKilled(), false);
  assert.equal(await s.desk.cleanup("stop"), true);
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["borrow"]);
  assert.deepEqual(s.deskStates(), []);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_BORROW_MS = "3000";
  const call = s.runner.run(conn(), msg("b2", "agent_desktop_borrow", { reason: "sign in" }));
  await waitFor(() => s.runs().length === 2, "the second borrow");
  await started(s, "borrow");
  await s.runner.stop();
  await call;
  assert.equal(s.desk.showKilled(), true);
  assert.equal(s.desk.shown(), false, "borrow is never tracked as shown");
  assert.equal(await s.desk.cleanup("stop"), true);
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["borrow", "borrow", "hide"]);
  assert.deepEqual(s.deskStates(), []);
});

test("cleanup: nothing shown runs none; a failing hide is false; a racing call shares the running hide", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "200" } });
  assert.equal(await s.desk.cleanup("stop"), true);
  assert.equal(s.runs().length, 0);
  await s.desk.show();
  const one = s.desk.cleanup("turn");
  const two = s.desk.cleanup("stop");
  assert.equal(one, two, "one claim while its hide runs");
  assert.deepEqual(await Promise.all([one, two]), [true, true]);
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["show", "hide"]);
  assert.deepEqual(s.deskStates(), [true, false]);
  await s.desk.show();
  s.env.NIXI_FAKE_OMARCHY_FAIL_HIDE = "1";
  assert.equal(await s.desk.cleanup("stop"), false);
  assert.equal(s.desk.shown(), true, "a failed hide leaves the state");
});

test("cleanup for Stop: a slow hide gets SIGINT at 500 ms, is false; one that ignores SIGINT is SIGKILLed by 1 s", async t => {
  const quick = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "900" } });
  await quick.desk.show();
  const q0 = Date.now();
  const quitting = quick.desk.cleanup("stop");
  const qpid = await started(quick, "hide");
  assert.equal(await quitting, false);
  assert.ok(Date.now() - q0 >= 480 && Date.now() - q0 < 900, `SIGINT at 500 ms (${Date.now() - q0})`);
  assert.equal(quick.marks("sigint", qpid).length, 1);
  assert.equal(quick.marks("landed", qpid).length, 0);
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "1500" } });
  await s.desk.show();
  s.env.NIXI_FAKE_OMARCHY_IGNORE_INT = "1";
  const t0 = Date.now();
  const hiding = s.desk.cleanup("stop");
  const pid = await started(s, "hide");
  await waitFor(() => s.marks("sigint", pid).length > 0, "the SIGINT");
  assert.ok(Date.now() - t0 >= 480, `SIGINT no earlier than 500 ms (${Date.now() - t0})`);
  assert.equal(await hiding, false);
  assert.ok(Date.now() - t0 < 1150, `killed by 1 s (${Date.now() - t0})`);
  assert.equal(s.marks("landed", pid).length, 0);
  assert.equal(s.desk.shown(), true);
});

test("late-show rule: a model show spawned while a cleanup hide runs stays shown and the next cleanup hides it", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "400" } });
  await s.desk.show();
  const hiding = s.desk.cleanup("guide");
  await started(s, "hide");
  await granted(s, "m1", "agent_desktop_show", "foreground");
  assert.equal(await hiding, true);
  assert.equal(s.desk.shown(), true, "the older hide did not clear the newer show");
  assert.equal(await s.desk.cleanup("stop"), true);
  assert.equal(s.desk.shown(), false);
  assert.deepEqual(s.runs().map(r => r.argv[0]), ["show", "hide", "show", "hide"]);
});
