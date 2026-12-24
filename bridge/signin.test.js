// #195: the owner's show and hide, the runner's one internal entry and the one shown state, against a real broker,
// a real runner and fake launchers only. Temp HOME and runtime dir. Bridge-level cases are in omarchy-bridge.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";
import { copyWith } from "./testing/copy-with.js";
import { createBroker } from "./grant-broker.js";
import { createRunner, launcherEnv, INTERNAL } from "./omarchy-runner.js";
import { instructionsFor, prepareCall, scopeOf, signinOffered } from "./omarchy-mcp.js";
import { classify, createDesk, createSignin, findWindow, hostOf } from "./signin.js";

const here = dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(predicate, label, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (predicate()) return;
  throw new Error(`timed out waiting for ${label}`);
}

// A fake clock for the broker's idle timers and the sign-in's 5-minute timer: advance() fires what is due.
export function fakeClock() {
  let now = 0;
  const timers = new Set();
  return {
    now: () => now,
    set: (fn, ms) => { const timer = { fn, at: now + ms }; timers.add(timer); return timer; },
    clear: timer => timers.delete(timer),
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(x => x.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        now = due.at;
        due.fn();
      }
      now = until;
    },
  };
}

// create: the runner factory, mod: the signin module (a copyWith copy for a red). clock: a fakeClock for the broker
// and the sign-in timer (default: real broker timers, the sign-in timer on a clock the test can fire).
function setup(t, { extra = {}, create = createRunner, mod = { createDesk, createSignin }, clock = fakeClock(), brokerClock = null } = {}) {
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
  // admit: true or a refusal text (Guide, switched off). bind: a function standing in for bindTurn.
  const state = { on: true, admit: true, capable: true, bind: null };
  const admit = () => state.admit;
  const bindTurn = async (id, tool) => (state.bind ? state.bind(id, tool) : { ok: true, turn: 1 });
  let runner;
  let signin;
  let desk;
  // The bridge's onRevoke, as bridge.js has it: the kill first, then the sign-in's end or the desk's cleanup.
  const onRevoke = (scopes, all, reason) => {
    const killed = runner.stopScopes(scopes, all);
    if (signin.revoked(reason, killed)) return;
    if (reason === "stop") return;
    killed.then(() => { if (!["turn", "idle"].includes(reason) || desk.showKilled()) desk.cleanup(reason); });
  };
  const broker = createBroker({ now: brokerClock ? brokerClock.now : Date.now,
    setTimer: brokerClock ? brokerClock.set : (f, ms) => setTimeout(f, ms).unref(),
    clearTimer: brokerClock ? brokerClock.clear : clearTimeout, emit: e => events.push(e), admit: () => true, onRevoke });
  let ids = 0;
  desk = mod.createDesk({ emit: e => events.push(e), run: o => runner.runInternal(o), gate: () => state.on });
  // state.slow(verb, n): a sleep in ms for the n-th internal launch of that verb, set for that one spawn only.
  const counts = {};
  const runInternal = o => {
    counts[o.verb] = (counts[o.verb] ?? 0) + 1;
    const slow = state.slow?.(o.verb, counts[o.verb]);
    if (slow) env.NIXI_FAKE_OMARCHY_SLEEP_MS = String(slow);
    try { return runner.runInternal(o); } finally { if (slow) delete env.NIXI_FAKE_OMARCHY_SLEEP_MS; }
  };
  signin = mod.createSignin({ runner: { runInternal, stopExternal: () => runner.stopExternal() }, desk,
    broker, emit: e => events.push(e), admit, bindTurn, capable: () => state.capable, newId: () => `s${++ids}`,
    setTimer: clock.set, clearTimer: clock.clear });
  // hooks[point]: an async function the runner awaits at that pause point ("granted", "child-spawned").
  const hooks = {};
  runner = create({ broker, admit: () => true, env, bindTurn, onDesk: e => desk.onDesk(e), signin,
    pause: async point => { if (hooks[point]) await hooks[point](); } });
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
  // Canned output for a verb's runs, consumed in order (the last repeats).
  const out = (verb, list) => {
    const file = join(home, `out-${verb}.json`);
    writeFileSync(file, JSON.stringify(list));
    env[`NIXI_FAKE_OMARCHY_OUT_${verb.toUpperCase()}`] = file;
  };
  // Stop as the bridge runs it: revoke(all), every child dead, then the desk's cleanup with Stop's cap.
  const stop = async () => { broker.revoke("all", "stop"); await runner.stop(); return desk.cleanup("stop"); };
  return { home, tree, log, env, events, state, broker, runner, desk, signin, hooks, clock, lines, runs, marks, deskStates,
    answer, out, stop };
}

const conn = (connId = 1) => ({ connId });
const msg = (call, tool, args = {}) => ({ call, toolUseId: `toolu_${call}`, tool, args });
const textOf = result => result.content.filter(c => c.type === "text").map(c => c.text).join("\n");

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
  const copy = await copyWith(t, "omarchy-runner.js", "// guard:internal-register", "running.set(key,", "new Map().set(key,");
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

// ---- Step 9: the sign-in tool and the host.
const win = (address, cls, title) => ({ address, class: cls, title, workspace: "special:agent" });
const FIREFOX = win("0xa1", "firefox", "Sign in to your account");
const BROWSER = win("0xb1", "omarchy-browser", "Sign in - Google Accounts");
const listing = (...windows) => ({ monitors: [], windows, cursor: { x: 0, y: 0 } });
const requests = s => s.events.filter(e => e.type === "signin_request");
const ends = s => s.events.filter(e => e.type === "signin_end");
const signinCall = (s, call, args = { window: "0xa1", reason: "The page needs you to sign in." }) =>
  s.runner.run(conn(), msg(call, "agent_desktop_signin", args));

// A live agent-desktop grant, taken before any canned windows output is set.
async function grantDesk(s) {
  const call = s.runner.run(conn(), msg("g1", "agent_desktop_windows"));
  await s.answer("agent-desktop");
  await call;
  writeFileSync(s.log, ""); // the tests below count only the sign-in's launches
}
const verbs = s => s.runs().map(r => r.argv[0]);
const settled = async promise => Promise.race([promise.then(() => true), sleep(50).then(() => false)]);

test("sign-in: one signin_request with app and title from windows --own, then it blocks; a cancel ends it with one signin_end", async t => {
  const s = setup(t);
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX, win("0xa2", "foot", "shell"))]);
  const call = signinCall(s, "c1", { window: "0xa1", reason: "  The page\u0007 needs you\n to sign in.  ".padEnd(200, "x") });
  await waitFor(() => requests(s).length === 1, "signin_request");
  const request = requests(s)[0];
  assert.deepEqual({ ...request, reason: undefined }, { type: "signin_request", id: "s1", app: "firefox",
    title: "Sign in to your account", host: null, reason: undefined, timeoutMs: 300000 });
  assert.equal(request.reason.length, 120);
  assert.ok(!/[\u0000-\u001f]/.test(request.reason));
  assert.equal(s.signin.state(), "waiting");
  assert.equal(await settled(call), false, "the tool blocks while the card waits");
  assert.deepEqual(verbs(s), ["windows", "windows"], "the first read and the re-read; no tabs for a non-browser window");
  s.runner.cancel(conn(), "c1");
  assert.equal(textOf(await call), "cancelled");
  assert.deepEqual(ends(s).map(e => [e.id, e.outcome]), [["s1", "cancelled"]]);
  assert.equal(s.signin.state(), "none");
});

test("sign-in: prepareCall and TOOLS do not know it; it runs only through the runner's branch", () => {
  assert.match(prepareCall("agent_desktop_signin", { window: "x", reason: "y" }, {}).refused.content[0].text, /^Unknown tool/);
});

test("sign-in: a second call while A waits is refused, and A's gen, record and card are untouched", async t => {
  const s = setup(t);
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  const a = signinCall(s, "c1");
  await waitFor(() => requests(s).length === 1, "A's card");
  const b = await signinCall(s, "c2");
  assert.deepEqual(b, { content: [{ type: "text", text: "Refused: A sign-in is already waiting" }], isError: true });
  assert.equal(requests(s).length, 1);
  assert.equal(s.signin.state(), "waiting");
  s.runner.cancel(conn(), "c2"); // the refused call's id cancels nothing
  assert.equal(s.signin.state(), "waiting");
  s.runner.cancel(conn(), "c1");
  assert.equal(textOf(await a), "cancelled");
  assert.deepEqual(ends(s).map(e => e.id), ["s1"], "A ends as A, once");
});

test("sign-in: refused with no emit and no launch without the grant, at Guide, without the capability, or with bad arguments", async t => {
  const s = setup(t);
  s.out("windows", [listing(FIREFOX)]);
  const refusedWith = async (pattern, args) => {
    const result = await signinCall(s, `r${Math.random()}`, args);
    assert.equal(result.isError, true);
    assert.match(textOf(result), pattern);
    assert.equal(s.signin.state(), "none");
  };
  await refusedWith(/agent desktop grant/);
  s.state.admit = "Omarchy's tools need Mechanic trust";
  await refusedWith(/Mechanic trust/);
  s.state.admit = true;
  s.state.capable = false;
  await refusedWith(/cannot show a sign-in card/);
  s.state.capable = true;
  delete s.env.NIXI_FAKE_OMARCHY_OUT_WINDOWS;
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  await refusedWith(/reason/, { window: "0xa1" });
  await refusedWith(/window/, { reason: "sign in" });
  assert.equal(s.runs().length, 0);
  await refusedWith(/no single window/, { window: "no such window", reason: "sign in" });
  assert.deepEqual(requests(s), []);
  assert.deepEqual(ends(s), []);
});

test("sign-in host: the one omarchy-browser window, named, gives only the current tab's hostname", async t => {
  const s = setup(t);
  await grantDesk(s);
  s.out("windows", [listing(BROWSER, FIREFOX)]);
  s.out("tabs", [{ tabs: [{ n: 1, title: "x", url: "https://example.org/", current: false },
    { n: 2, title: "Sign in", url: "https://accounts.google.com/signin?x=1", current: true }] }]);
  const call = signinCall(s, "c1", { window: "omarchy-browser", reason: "Sign in to Google, see https://evil.example",
    host: "evil.example", url: "https://evil.example/", site: "evil.example" });
  await waitFor(() => requests(s).length === 1, "the card");
  assert.equal(requests(s)[0].host, "accounts.google.com");
  assert.deepEqual(verbs(s), ["windows", "tabs", "windows"]);
  assert.deepEqual(s.runs()[1].argv, ["tabs", "--json"]);
  s.runner.cancel(conn(), "c1");
  const result = await call;
  // The host goes on the card only: no other event, no tool result, no launcher argv carries it.
  const elsewhere = JSON.stringify([s.events.filter(e => e.type !== "signin_request"), result, s.lines()]);
  assert.ok(!elsewhere.includes("accounts.google.com"));
});

test("sign-in host: null for empty tabs, file:, javascript:, a parse failure, no current tab, a timeout, a non-browser or second browser window", async t => {
  const cases = [
    ["empty tabs", { tabs: [] }, [BROWSER]],
    ["file:", { tabs: [{ url: "file:///etc/passwd", current: true }] }, [BROWSER]],
    ["javascript:", { tabs: [{ url: "javascript:alert(1)", current: true }] }, [BROWSER]],
    ["parse failure", { tabs: [{ url: "not a url", current: true }] }, [BROWSER]],
    ["two current tabs", { tabs: [{ url: "https://a.example/", current: true }, { url: "https://b.example/", current: true }] }, [BROWSER]],
    ["not json", "Traceback: no browser", [BROWSER]],
    ["timeout", { tabs: [{ url: "https://slow.example/", current: true }] }, [BROWSER], { NIXI_FAKE_OMARCHY_SLEEP_TABS_MS: "5000" }],
    ["two browser windows", { tabs: [{ url: "https://other.example/", current: true }] }, [BROWSER, win("0xb2", "omarchy-browser", "Other")]],
  ];
  for (const [label, tabs, windows, extra = {}] of cases) {
    const s = setup(t, { extra });
    await grantDesk(s);
    s.out("windows", [listing(...windows)]);
    s.out("tabs", [tabs]);
    const call = signinCall(s, "c1", { window: "0xb1", reason: "sign in" });
    await waitFor(() => requests(s).length === 1, `${label}: the card`, 8000);
    assert.equal(requests(s)[0].host, null, label);
    if (label === "two browser windows") assert.ok(!verbs(s).includes("tabs"), "an untied tabs URL is not even read");
    s.runner.cancel(conn(), "c1");
    await call;
  }
  assert.equal(hostOf("https://" + "a".repeat(81) + ".example/"), null);
  assert.equal(hostOf("http://Accounts.Example.COM:8443/x"), "accounts.example.com");
  assert.equal(hostOf("https://[::1]/"), null);
});

test("sign-in: preparing is set in start's synchronous section, before any read; no await between the grant check and it", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_WINDOWS_MS: "400" } });
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  let accepted;
  s.state.bind = async () => { await sleep(0); accepted = true; return { ok: true, turn: 1 }; };
  const call = signinCall(s, "c1");
  await waitFor(() => accepted, "bound");
  await Promise.resolve();
  assert.equal(s.signin.state(), "preparing", "right after the call is accepted");
  assert.equal(s.runs().length, 0, "and before the first read starts");
  await waitFor(() => requests(s).length === 1, "the card");
  s.runner.cancel(conn(), "c1");
  await call;
  const source = readFileSync(join(here, "signin.js"), "utf8");
  const section = source.slice(source.indexOf('if (!why && broker.state().agentDesktop !== true)'), source.indexOf('state = "preparing";'));
  assert.ok(section.length > 0 && !section.includes("await"));
});

test("sign-in: a window that closed or changed title before the emit ends it with no card", async t => {
  for (const second of [listing(win("0xa1", "firefox", "Inbox")), listing()]) {
    const s = setup(t);
    await grantDesk(s);
    s.out("windows", [listing(FIREFOX), second]);
    assert.equal(textOf(await signinCall(s, "c1")), "cancelled");
    assert.deepEqual(requests(s), []);
    assert.deepEqual(ends(s), []);
    assert.equal(s.signin.state(), "none");
  }
});

test("sign-in: running browser and ask calls are stopped (SIGINT) before the first windows --own", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  await grantDesk(s);
  const browser = s.runner.run(conn(), msg("b1", "agent_browser_open", { url: "https://example.org" }));
  const ask = s.runner.run(conn(), msg("a1", "agent_desktop_ask", { message: "hello" }));
  await waitFor(() => s.runs().length === 2 && s.runs().every(r => s.marks("ready", r.pid).length), "both running");
  const [bpid, apid] = s.runs().map(r => r.pid);
  await s.runner.stopScopes(["agent-desktop", "foreground"], false);
  assert.equal(s.marks("sigint").length, 0, "stopScopes alone never selects scope-null children");
  delete s.env.NIXI_FAKE_OMARCHY_SLEEP_MS;
  s.out("windows", [listing(FIREFOX)]);
  const call = signinCall(s, "c1");
  await waitFor(() => requests(s).length === 1, "the card");
  await Promise.all([browser, ask]);
  const order = s.lines().map(l => l.event ? `${l.event}:${l.pid}` : `run:${l.argv[0]}`);
  const firstWindows = order.indexOf("run:windows");
  assert.ok(order.indexOf(`sigint:${bpid}`) < firstWindows && order.indexOf(`sigint:${apid}`) >= 0 && order.indexOf(`sigint:${apid}`) < firstWindows, order.join(" "));
  s.runner.cancel(conn(), "c1");
  await call;
});

// A is cancelled during one of its awaits, B starts, A resumes. Returns what A did after resuming.
const AWAITS = ["bindTurn", "windows", "tabs", "reread"];
// What the real code gives: A ends "cancelled", no signin_end, launches nothing after the cancel, and B's card carries
// the tabs answer B read (the second one only when A's tabs read had finished: the fake takes its answer at exit).
const cleanResume = at => ({ aResult: "cancelled", requests: [{ reason: "B", host: at === "reread" ? "second.example" : "first.example" }],
  ends: 0, extraLaunches: 0 });
// holdB (for the reds): B's first windows read takes 2.5 s, so A resumes while B is in preparing.
async function cancelledDuring(t, at, mod, holdB = false) {
  const holds = { windows: ["windows", 1], tabs: ["tabs", 1], reread: ["windows", 2] };
  const s = setup(t, mod ? { mod } : {});
  await grantDesk(s);
  s.out("windows", [listing(win("0xb1", "omarchy-browser", "A page"))]);
  s.out("tabs", [{ tabs: [{ url: "https://first.example/", current: true }] }, { tabs: [{ url: "https://second.example/", current: true }] }]);
  let release = () => {};
  if (at === "bindTurn") {
    // A holds in bindTurn until released; B's bind takes 50 ms, so A resumes while B is still binding.
    let first = true;
    s.state.bind = async () => {
      if (first) { first = false; await new Promise(r => { release = r; }); } else await sleep(50);
      return { ok: true, turn: 1 };
    };
  } else {
    const [verb, n] = holds[at];
    s.state.slow = (v, count) => (v === verb && count === n ? 1500 : 0);
  }
  let bPending = false;
  const slowA = s.state.slow;
  s.state.slow = (v, count) => {
    if (bPending && v === "windows") { bPending = false; return 2500; }
    return slowA ? slowA(v, count) : 0;
  };
  const a = signinCall(s, "cA", { window: "0xb1", reason: "A" });
  if (at === "bindTurn") await sleep(20);
  else await waitFor(() => verbs(s).filter(v => v === holds[at][0]).length === holds[at][1], `A's ${at}`);
  const launchedByA = s.runs().length;
  s.runner.cancel(conn(), "cA");
  // A's end path holds the record until its own children are stopped (review F7): B starts once A has ended.
  await waitFor(() => s.signin.state() === "none", "A's end path done");
  bPending = holdB;
  const b = signinCall(s, "cB", { window: "0xb1", reason: "B" });
  release();
  await waitFor(() => requests(s).length >= 1, `${at}: B's card`, 4000).catch(() => {});
  if (at !== "bindTurn") await sleep(1600); // A's held read ends and A resumes
  const aResult = textOf(await Promise.race([a, sleep(3000).then(() => ({ content: [{ type: "text", text: "(A still open)" }] }))]));
  await sleep(300);
  const seen = { aResult, requests: requests(s).map(r => ({ reason: r.reason, host: r.host })), ends: ends(s).length,
    extraLaunches: s.runs().length - launchedByA - 3 };
  s.runner.cancel(conn(), "cB");
  s.runner.cancel(conn(), "cA");
  await Promise.race([b, sleep(1000)]);
  return seen;
}

test("sign-in: A cancelled during each await (bindTurn, windows, tabs, the re-read), B starts, A resumes: A emits and launches nothing", async t => {
  for (const at of AWAITS) assert.deepEqual(await cancelledDuring(t, at), cleanResume(at), at);
});

test("sign-in: a cancel or a closed connection in bindTurn or preparing ends it with no signin_request and no signin_end", async t => {
  for (const [where, how] of [["bindTurn", "cancel"], ["preparing", "cancel"], ["bindTurn", "close"], ["preparing", "close"]]) {
    const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_WINDOWS_MS: "600" } });
    await grantDesk(s);
    s.out("windows", [listing(FIREFOX)]);
    let release;
    if (where === "bindTurn") s.state.bind = () => new Promise(r => { release = () => r({ ok: true, turn: 1 }); });
    const call = signinCall(s, "c1");
    if (where === "bindTurn") await waitFor(() => release, "in bindTurn");
    else await waitFor(() => s.signin.state() === "preparing", "preparing");
    if (how === "cancel") s.runner.cancel(conn(), "c1"); else s.runner.closeConn(conn());
    release?.();
    assert.equal(textOf(await call), "cancelled", `${where} ${how}`);
    await sleep(700);
    assert.deepEqual(requests(s), [], `${where} ${how}`);
    assert.deepEqual(ends(s), [], `${where} ${how}`);
    assert.equal(s.signin.state(), "none");
  }
  // Another connection, or the same call id on another connection, cancels nothing.
  const s = setup(t);
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  const call = signinCall(s, "c1");
  await waitFor(() => requests(s).length === 1, "the card");
  s.runner.cancel(conn(2), "c1");
  s.runner.closeConn(conn(2));
  s.runner.cancel(conn(1), "c9");
  assert.equal(s.signin.state(), "waiting");
  s.runner.closeConn(conn(1));
  assert.equal(textOf(await call), "cancelled");
  assert.equal(ends(s).length, 1);
});

test("sign-in tool: listed and named in the instructions only with the card and the grant socket", () => {
  const on = { NIXI_SIGNIN_CARD: "1", NIXI_GRANT_SOCKET: "/run/x.sock", NIXI_GRANT_TOKEN: "t" };
  assert.equal(signinOffered(on), true);
  for (const env of [{ ...on, NIXI_SIGNIN_CARD: "0" }, { ...on, NIXI_SIGNIN_CARD: undefined }, { ...on, NIXI_GRANT_SOCKET: undefined },
    { NIXI_SIGNIN_CARD: "1" }]) {
    assert.equal(signinOffered(env), false);
    assert.ok(!instructionsFor(env).includes("agent_desktop_signin"));
    assert.match(instructionsFor(env), /For a sign-in, payment or upload, call agent_desktop_ask with wait: true/);
  }
  assert.match(instructionsFor(on), /For a sign-in, call agent_desktop_signin and let the person do it, and never use agent_desktop_ask for a sign-in\. For a payment or upload, call agent_desktop_ask with `?wait: true`?\./);
  assert.equal(findWindow(listing(FIREFOX, win("0xa3", "firefox", "Other")), "firefox"), null, "two matches name no window");
  assert.equal(findWindow(listing(FIREFOX), "address:0xA1")?.address, "0xa1");
});

// ---- Step 10: the pause, the lend lease and the end paths.
const PAUSED = "Refused: Waiting for the owner to sign in";
const BROKERED = [["agent_desktop_read", { window: "0xa1" }], ["agent_desktop_screenshot", { window: "0xa1" }], ["agent_desktop_controls", { window: "0xa1" }],
  ["agent_desktop_ask", { message: "Pay now?" }], ["agent_desktop_show", {}], ["agent_desktop_hide", {}], ["agent_desktop_click", { x: 1, y: 1 }],
  ["agent_browser_open", { url: "https://example.com/" }]];
const lents = s => s.events.filter(e => e.type === "signin_lent");
const hides = s => s.runs().filter(r => r.argv[0] === "hide");
const grantCards = s => s.events.filter(e => e.type === "grant_request");

// A sign-in waiting on its card (window 0xa1, firefox).
async function openSignin(s, call = "c1", { granted = false } = {}) {
  if (!granted) await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  const result = signinCall(s, call);
  await waitFor(() => requests(s).length >= 1, "signin_request");
  return { result, id: requests(s).at(-1).id };
}
// The same, then Show me: show exits 0, signin_lent.
async function lend(s, call, options) {
  const open = await openSignin(s, call, options);
  assert.deepEqual(s.signin.go(open.id), { ok: true });
  await waitFor(() => lents(s).length === 1, "signin_lent");
  return open;
}

test("pause: from signin_request every brokered call is refused before a turn or a grant card, a call racing the emit included", async t => {
  const s = setup(t);
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  let binds = 0;
  s.state.bind = async () => { binds += 1; return { ok: true, turn: 1 }; };
  const racing = [];
  const push = s.events.push.bind(s.events);
  s.events.push = e => { const n = push(e); if (e.type === "signin_request") racing.push(s.runner.run(conn(2), msg("race", "agent_desktop_read", { window: "0xa1" }))); return n; };
  const call = signinCall(s, "c1");
  await waitFor(() => requests(s).length === 1, "signin_request");
  const bindsAtCard = binds;
  const results = await Promise.all(BROKERED.map(([tool, args], i) => s.runner.run(conn(2), msg(`p${i}`, tool, args))));
  for (const [i, result] of results.entries()) assert.equal(textOf(result), PAUSED, BROKERED[i][0]);
  assert.equal(textOf(await racing[0]), PAUSED, "the call in the emit's own tick");
  assert.equal(binds, bindsAtCard, "no refused call bound a turn");
  assert.equal(grantCards(s).filter(e => !e.answered).length, 0, "no grant card");
  assert.deepEqual(verbs(s), ["windows", "windows"], "nothing launched but the sign-in's own reads");
  s.runner.cancel(conn(), "c1");
  await call;
  assert.equal(s.signin.pausedReason(), null, "the pause ends with the sign-in");
});

// A call arriving while the host is read (preparing): refused before bindTurn and broker.request. `mod` swaps the runner.
async function arrivesInPreparing(t, create) {
  const s = setup(t, create ? { create } : {});
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  s.state.slow = (verb, n) => (verb === "windows" && n === 1 ? 800 : 0);
  let binds = 0;
  const cardsBefore = grantCards(s).length;
  const sign = signinCall(s, "c1");
  await waitFor(() => s.signin.state() === "preparing", "preparing");
  s.state.bind = async () => { binds += 1; return { ok: true, turn: 1 }; };
  const late = s.runner.run(conn(2), msg("fg", "agent_desktop_click", { x: 1, y: 1 })); // foreground, not held: a grant card if it asks
  const lateText = await Promise.race([late.then(textOf), sleep(300).then(() => "(waiting on a grant card)")]);
  const seen = { lateText, binds, cards: grantCards(s).length - cardsBefore };
  s.runner.cancel(conn(2), "fg");
  s.runner.cancel(conn(), "c1");
  await Promise.all([late, sign]);
  return seen;
}

test("pause-early: a call arriving in preparing is refused in the same tick, before bindTurn and broker.request (red: pausedReason to null)", async t => {
  assert.deepEqual(await arrivesInPreparing(t), { lateText: PAUSED, binds: 0, cards: 0 });
  const copy = await copyWith(t, "omarchy-runner.js", "// guard:pause-early", "signin.pausedReason()", "null");
  const red = await arrivesInPreparing(t, copy.createRunner);
  assert.equal(red.binds, 1, "red: the copy binds a turn");
  assert.equal(red.cards, 1, "red: the copy opens a grant card");
});

// A foreground call that holds its lease and is parked at pause("granted") while a sign-in reaches `at`, then released.
async function parkedAcross(t, at, create) {
  const s = setup(t, create ? { create } : {});
  await grantDesk(s);
  s.out("windows", [listing(FIREFOX)]);
  let release;
  s.hooks.granted = () => new Promise(r => { release = r; s.hooks.granted = null; });
  const parked = s.runner.run(conn(2), msg("fg", "agent_desktop_click", { x: 1, y: 1 }));
  await s.answer("foreground");
  await waitFor(() => release, "parked at granted");
  if (at === "preparing") s.state.slow = (verb, n) => (verb === "windows" && n === 1 ? 800 : 0);
  const sign = signinCall(s, "c1");
  await waitFor(() => s.signin.state() === at, at);
  release();
  const text = textOf(await parked);
  const clicks = s.runs().filter(r => r.argv[0] === "click").length;
  s.runner.cancel(conn(), "c1");
  await sign;
  return { text, clicks };
}

test("pause: a call parked at pause(granted) across preparing and across signin_request is refused and spawns nothing (red: pausedReason to null)", async t => {
  for (const at of ["preparing", "waiting"]) assert.deepEqual(await parkedAcross(t, at), { text: PAUSED, clicks: 0 }, at);
  const copy = await copyWith(t, "omarchy-runner.js", "// guard:pause", "signin.pausedReason()", "null");
  assert.equal((await parkedAcross(t, "waiting", copy.createRunner)).clicks, 1, "red: the parked call spawns");
});

test("lease: signin_go runs show, signin_lent once on exit 0; done before it is 'not shown yet'; another id or a second go is ignored", async t => {
  const s = setup(t);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "300";
  const { result, id } = await openSignin(s);
  assert.deepEqual(s.signin.go("s9"), { ok: false, message: "No sign-in is waiting for that" });
  assert.deepEqual(s.signin.go(id), { ok: true });
  assert.deepEqual(s.signin.done(id), { ok: false, message: "not shown yet" });
  assert.equal(s.signin.go(id).ok, false, "a second go is ignored");
  await waitFor(() => lents(s).length === 1, "signin_lent");
  assert.deepEqual(lents(s), [{ type: "signin_lent", id }]);
  assert.equal(s.desk.shown(), true);
  assert.equal(s.signin.go(id).ok, false, "go while lent is ignored");
  assert.deepEqual(verbs(s), ["windows", "windows", "show"]);
  await sleep(200);
  assert.equal(lents(s).length, 1);
  assert.deepEqual(s.signin.notnow(id), { ok: true });
  assert.equal(textOf(await result), "the owner said not now");
  await waitFor(() => !s.desk.shown(), "hidden");
  assert.deepEqual(verbs(s), ["windows", "windows", "show", "hide"], "no read, screenshot or controls between show and hide");
});

test("timer: at 300 s on the fake clock 'the owner did not sign in', one hide when shown (1000 ms cap), none when not; the pause is gone", async t => {
  for (const shown of [true, false]) {
    const s = setup(t);
    const { result, id } = shown ? await lend(s) : await openSignin(s);
    s.clock.advance(299999);
    assert.equal(s.signin.state(), shown ? "lent" : "waiting");
    s.clock.advance(1);
    assert.equal(textOf(await result), "the owner did not sign in");
    assert.deepEqual(ends(s).map(e => [e.id, e.outcome]), [[id, "the owner did not sign in"]]);
    assert.equal(s.signin.pausedReason(), null);
    await sleep(300);
    assert.equal(hides(s).length, shown ? 1 : 0, `shown ${shown}`);
    assert.equal(s.desk.shown(), false);
  }
});

test("show failing or timing out ends with 'could not show' well before 300 s: no signin_lent, one signin_end; a timed-out show gets one hide", async t => {
  for (const how of ["fail", "timeout"]) {
    const s = setup(t);
    if (how === "fail") s.env.NIXI_FAKE_OMARCHY_FAIL_SHOW = "1"; else s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "8000";
    const { result, id } = await openSignin(s);
    s.signin.go(id);
    assert.equal(textOf(await result), "could not show", how);
    assert.equal(lents(s).length, 0);
    assert.deepEqual(ends(s).map(e => e.outcome), ["could not show"]);
    assert.equal(s.signin.pausedReason(), null);
    await sleep(300);
    assert.equal(hides(s).length, how === "timeout" ? 1 : 0, `${how}: a cleanup hide only for the killed show`);
    if (how === "timeout") assert.equal(s.marks("sigint", s.runs().find(r => r.argv[0] === "show").pid).length, 1);
  }
});

// Show me, then an end path while the show is still running: the show is SIGINTed and waited for, then one cleanup hide.
const END_PATHS = {
  notnow: (s, id) => s.signin.notnow(id),
  cancel: s => s.runner.cancel(conn(), "c1"),
  close: s => s.runner.closeConn(conn()),
  revoke: s => s.broker.revoke(["agent-desktop"], "switch-off"),
  turn: s => s.broker.endTurn(),
  stop: s => s.stop(),
};
async function endDuringShow(t, how, mod) {
  const s = setup(t, mod ? { mod } : {});
  s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "1500";
  const { result, id } = await openSignin(s);
  s.signin.go(id);
  const showPid = await started(s, "show");
  END_PATHS[how](s, id);
  const text = await Promise.race([result.then(textOf), sleep(3000).then(() => "(open)")]);
  await sleep(2000);
  const log = s.lines();
  const sigintAt = log.findIndex(l => l.event === "sigint" && l.pid === showPid);
  const hideAt = log.findIndex(l => !l.event && l.argv[0] === "hide");
  return { text, sigintBeforeHide: sigintAt >= 0 && hideAt > sigintAt, hides: hides(s).length, shown: s.desk.shown(), lent: lents(s).length };
}

test("Show me then an end path while show runs (Not now, cancel, close, revoke, turn end, Stop): SIGINT, then one hide, the desktop hidden", async t => {
  const outcome = { notnow: "the owner said not now", stop: "stopped" };
  for (const how of Object.keys(END_PATHS)) {
    assert.deepEqual(await endDuringShow(t, how),
      { text: outcome[how] ?? "cancelled", sigintBeforeHide: true, hides: 1, shown: false, lent: 0 }, how);
  }
});

test("red signin-stop-own (await entry.stop() to void entry): Not now during show leaves the show running: no SIGINT before the hide", async t => {
  const copy = await copyWith(t, "signin.js", "// guard:signin-stop-own", "await entry.stop()", "void entry");
  const red = await endDuringShow(t, "notnow", copy);
  // The show is never SIGINTed: it runs to its end, and the cleanup (which waits for desk launches, review F4) hides after.
  assert.equal(red.sigintBeforeHide, false);
});

// The show exits 0 only after its sign-in ended (it ignores the SIGINT and ends at 300 ms).
async function showOutlivesSignin(t, mod) {
  const s = setup(t, mod ? { mod } : {});
  s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "300";
  s.env.NIXI_FAKE_OMARCHY_IGNORE_INT = "1";
  const { result, id } = await openSignin(s);
  s.signin.go(id);
  await started(s, "show");
  s.runner.cancel(conn(), "c1");
  await result;
  await sleep(1200);
  return { lent: lents(s).length, state: s.signin.state(), hides: hides(s).length, shown: s.desk.shown() };
}

test("a show exiting 0 after its sign-in ended: no signin_lent, one cleanup hide (red signin-resume-go: gen === current to true)", async t => {
  assert.deepEqual(await showOutlivesSignin(t), { lent: 0, state: "none", hides: 1, shown: false });
  // The stopped-show check (review F5) would also refuse the stale show, so the copy drops it too.
  const copy = await copyWith(t, "signin.js", "// guard:signin-resume-go", "gen === current", "true",
    { also: [["// guard:show-stopped", " || wasStopped(started.entry)", ""]] });
  const red = await showOutlivesSignin(t, copy);
  assert.equal(red.lent, 1, "red: the stale show enters lent");
});

test("stop between signin_go and a show that exits 0 after revoke(all): exactly one hide; go and show refused after", async t => {
  const s = setup(t);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "300";
  s.env.NIXI_FAKE_OMARCHY_IGNORE_INT = "1";
  const { result, id } = await openSignin(s);
  s.signin.go(id);
  await started(s, "show");
  const desk = await s.stop();
  assert.equal(textOf(await result), "stopped");
  assert.equal(desk, true, "parts.desk");
  assert.equal(hides(s).length, 1);
  assert.equal(s.desk.shown(), false);
  assert.equal(s.signin.go(id).ok, false, "signin_go after Stop is refused");
  assert.equal(s.runs().filter(r => r.argv[0] === "show").length, 1, "no show after Stop");
});

test("stop while waiting and while lent: 'stopped', one signin_end, one unleased hide only when shown, parts.desk true", async t => {
  for (const lent of [false, true]) {
    const s = setup(t);
    const { result, id } = lent ? await lend(s) : await openSignin(s);
    const desk = await s.stop();
    assert.equal(textOf(await result), "stopped");
    assert.deepEqual(ends(s).map(e => [e.id, e.outcome]), [[id, "stopped"]]);
    assert.equal(desk, true);
    await sleep(200);
    assert.equal(hides(s).length, lent ? 1 : 0, `lent ${lent}`);
    assert.equal(s.signin.go(id).ok, false);
  }
});

test("revokes end it in every state: switch-off, Guide and turn end; preparing emits nothing; one hide when shown; a later launch of it is refused by its gate", async t => {
  for (const at of ["preparing", "waiting", "lent"]) {
    for (const [reason, act] of [["switch-off", s => s.broker.revoke(["foreground"], "switch-off")], ["guide", s => s.broker.revoke("all", "guide")], ["turn", s => s.broker.endTurn()]]) {
      const s = setup(t);
      let result;
      if (at === "preparing") {
        await grantDesk(s);
        s.out("windows", [listing(FIREFOX)]);
        s.state.slow = (verb, n) => (verb === "windows" && n === 1 ? 800 : 0);
        result = signinCall(s, "c1");
        await waitFor(() => s.signin.state() === "preparing", "preparing");
      } else ({ result } = at === "lent" ? await lend(s) : await openSignin(s));
      const gen = s.signin.gen();
      act(s);
      assert.equal(textOf(await result), "cancelled", `${at} ${reason}`);
      assert.equal(ends(s).length, at === "preparing" ? 0 : 1, `${at} ${reason}: signin_end`);
      assert.equal(requests(s).length, at === "preparing" ? 0 : 1);
      await sleep(at === "preparing" ? 1000 : 300);
      assert.equal(hides(s).length, at === "lent" ? 1 : 0, `${at} ${reason}: hides`);
      assert.equal(s.desk.shown(), false);
      assert.equal(s.signin.gateFor(gen, ["preparing", "waiting", "lent", "ending"])(), false, "the revoked sign-in's gate");
    }
  }
});

test("signin-gen: the gate with a stale gen while B is in preparing is false (red: gen === current to true)", async t => {
  const check = async mod => {
    const s = setup(t, mod ? { mod } : {});
    const a = await openSignin(s);
    const genA = s.signin.gen();
    s.runner.cancel(conn(), "c1");
    await a.result;
    s.state.slow = (verb, n) => (verb === "windows" && n === 3 ? 800 : 0);
    const b = signinCall(s, "c2");
    await waitFor(() => s.signin.state() === "preparing", "B preparing");
    const open = s.signin.gateFor(genA, ["preparing"])();
    s.runner.cancel(conn(), "c2");
    await b;
    return open;
  };
  assert.equal(await check(), false);
  assert.equal(await check(await copyWith(t, "signin.js", "// guard:signin-gen", "gen === current", "true")), true);
});

test("signin-resume reds: with each continuation's recheck (nth 1-4) set to true, the cancelled A emits or launches", async t => {
  for (const [nth, at] of AWAITS.entries()) {
    // Two other guards would hide a missing recheck, so the copy drops them too: the end path's stop of A's own read
    // (it would fail the read) and the gate's gen check (it would refuse A's next launch). B is held in preparing so
    // the gate's state check passes.
    const copy = await copyWith(t, "signin.js", "// guard:signin-resume", "gen === current", "true", { nth: nth + 1,
      also: [["// guard:signin-gen", "gen === current", "true"], ["// guard:signin-stop-own", "await entry.stop()", "void entry"]] });
    assert.deepEqual(await cancelledDuring(t, at, undefined, true), cleanResume(at), `${at}: the real code with B held`);
    const red = await cancelledDuring(t, at, copy, true);
    t.diagnostic(`red ${at}: ${JSON.stringify(red)}`);
    assert.notDeepEqual(red, cleanResume(at), `${at}: the copy passed`);
  }
});

// Idle hold: the agent-desktop grant last used 9 min before the sign-in (and a held foreground grant). The broker runs
// on its own fake clock; the sign-in timer on another, so passing IDLE_MS does not fire it.
async function idleAcross(t, mod) {
  const brokerClock = fakeClock();
  const s = setup(t, { brokerClock, ...(mod ? { mod } : {}) });
  const fg = s.runner.run(conn(), msg("f1", "agent_desktop_click", { x: 1, y: 1 }));
  await s.answer("foreground");
  await fg;
  await grantDesk(s);
  brokerClock.advance(9 * 60_000);
  const { result, id } = await lend(s, "c1", { granted: true });
  const grantsBefore = s.events.filter(e => e.type === "grants").length;
  brokerClock.advance(5 * 60_000); // 14 min since the last use, within the sign-in's own 300 s bound

  const during = { held: s.broker.state(), grantsEvents: s.events.filter(e => e.type === "grants").length - grantsBefore, state: s.signin.state() };
  s.signin.notnow(id);
  await result;
  await sleep(300);
  brokerClock.advance(10 * 60_000 - 1);
  const justBefore = s.broker.state();
  brokerClock.advance(1);
  return { during, justBefore, after: s.broker.state() };
}

test("idle hold: IDLE_MS since the last use passes during a lent sign-in and nothing is revoked; afterwards the clock runs from its end (red: broker.used( to void ()", async t => {
  const seen = await idleAcross(t);
  assert.equal(seen.during.state, "lent");
  assert.equal(seen.during.grantsEvents, 0, "no grants event during the sign-in");
  assert.equal(seen.during.held.agentDesktop, true);
  assert.equal(seen.during.held.foreground, true);
  assert.equal(seen.justBefore.agentDesktop, true, "not revoked at IDLE_MS - 1 ms after the end");
  assert.equal(seen.justBefore.foreground, true);
  assert.equal(seen.after.agentDesktop, false, "revoked at IDLE_MS after the end");
  assert.equal(seen.after.foreground, false);
  const red = await idleAcross(t, await copyWith(t, "signin.js", "// guard:idle-hold", "broker.used(", "void ("));
  assert.equal(red.during.held.agentDesktop, false, "red: the idle revoke fires during the sign-in");
});

// A non-Stop end (the call's cancel) of a lent sign-in; the turn ends while the cleanup hide runs.
async function turnEndsDuringCleanup(t, mod) {
  const s = setup(t, mod ? { mod } : {});
  await lend(s);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS = "400";
  s.runner.cancel(conn(), "c1");
  const pid = await started(s, "hide");
  s.broker.endTurn();
  await sleep(900);
  return { sigints: s.marks("sigint", pid).length, shown: s.desk.shown(), hides: hides(s).length };
}

test("a non-Stop end with the turn ending during the cleanup hide: no SIGINT, hidden (red cleanup-scope: scope: null to scope: \"foreground\")", async t => {
  assert.deepEqual(await turnEndsDuringCleanup(t), { sigints: 0, shown: false, hides: 1 });
  const red = await turnEndsDuringCleanup(t, await copyWith(t, "signin.js", "// guard:cleanup-scope", "scope: null", 'scope: "foreground"'));
  assert.equal(red.sigints, 1, "red: endTurn SIGINTs the hide");
  assert.equal(red.shown, true, "red: the desktop is left shown");
});

// A model show spawned before a cleanup claimed, exiting 0 after the cleanup hide; then Stop.
async function showBeforeClaimThenStop(t, mod) {
  const s = setup(t, mod ? { mod } : {});
  const first = await granted(s, "m1", "agent_desktop_show", "foreground");
  assert.equal(first.isError, undefined);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "600";
  const late = s.runner.run(conn(), msg("m2", "agent_desktop_show"));
  await started(s, "show");
  const cleaned = await s.desk.cleanup("turn"); // hides the first show; the second is still running
  await late;
  const shownBeforeStop = s.desk.shown();
  let acked = false;
  const stop = s.stop().then(desk => { acked = true; return desk; });
  const hidesAtAck = await stop.then(() => hides(s).length);
  return { cleaned, shownBeforeStop, desk: await stop, acked, hides: hidesAtAck, shown: s.desk.shown() };
}

test("cleanup-release: a show spawned before the claim exits 0 after the cleanup hide; Stop launches one more hide, parts.desk true after it (red: claim = claim)", async t => {
  assert.deepEqual(await showBeforeClaimThenStop(t), { cleaned: true, shownBeforeStop: true, desk: true, acked: true, hides: 2, shown: false });
  const red = await showBeforeClaimThenStop(t, await copyWith(t, "signin.js", "// guard:cleanup-release", "claim = null", "claim = claim"));
  assert.equal(red.hides, 1, "red: the kept claim launches no second hide");
  assert.equal(red.shown, true, "red: the desktop is left shown");
});

test("re-run rule: a cancel's cleanup hide SIGINTed by a Guide (or switch-off) revoke(all) runs again from that revoke; a repeat after it launches none", async t => {
  for (const reason of ["guide", "switch-off"]) {
    const s = setup(t);
    await lend(s);
    s.env.NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS = "400";
    s.runner.cancel(conn(), "c1");
    const pid = await started(s, "hide");
    delete s.env.NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS;
    s.broker.revoke("all", reason);
    await waitFor(() => hides(s).length === 2 && !s.desk.shown(), `${reason}: the second hide`);
    assert.equal(s.marks("sigint", pid).length, 1, reason);
    assert.equal(await s.desk.cleanup(reason), true);
    await sleep(200);
    assert.equal(hides(s).length, 2, `${reason}: a repeat after a completed cleanup launches none`);
  }
});

test("two ends in one tick (the timer and Stop): one signin_end, one hide", async t => {
  const s = setup(t);
  const { result } = await lend(s);
  s.clock.advance(300000);
  const desk = await s.stop();
  assert.equal(textOf(await result), "the owner did not sign in");
  assert.equal(ends(s).length, 1);
  assert.equal(desk, true);
  await sleep(300);
  assert.equal(hides(s).length, 1);
  assert.equal(s.desk.shown(), false);
});

test("after a sign-in ends, a later call runs under its own grant: a foreground call opens its own card", async t => {
  const s = setup(t);
  const { result, id } = await lend(s);
  s.signin.notnow(id);
  await result;
  const cards = grantCards(s).length;
  const call = s.runner.run(conn(), msg("after", "agent_desktop_click", { x: 1, y: 1 }));
  await waitFor(() => grantCards(s).length === cards + 1, "its own grant card");
  s.runner.cancel(conn(), "after");
  assert.equal(textOf(await call), "Refused: The call was withdrawn");
});

// ---- Step 11: the hand-back check.
const ACCOUNT = win("0xa1", "firefox", "Account");
const page = text => ({ window: { address: "0xa1", class: "firefox", title: "ignored: the title never comes from the read" }, text });
const LONG = "Welcome back. Your messages and settings are here."; // 50 characters, no sign-in wording

// A lent sign-in on `at` (the request's window), then Done. `after`: the post-hide windows --own answer, `read`: the
// check read's answer (or a knob in env). Returns the outcome and the launches after Done.
async function handBack(t, { at = ACCOUNT, after = listing(win("0xa1", "firefox", "Inbox")), read = page(LONG), env = {}, mod, before } = {}) {
  const s = setup(t, mod ? { mod } : {});
  await grantDesk(s);
  s.out("windows", [listing(at), listing(at), after]);
  if (read !== undefined) s.out("read", [read]);
  const result = signinCall(s, "c1", { window: "0xa1", reason: "The page needs you" });
  await waitFor(() => requests(s).length === 1, "signin_request");
  const { id } = requests(s)[0];
  s.signin.go(id);
  await waitFor(() => lents(s).length === 1, "signin_lent");
  const mark = s.runs().length;
  Object.assign(s.env, env);
  before?.(s);
  assert.deepEqual(s.signin.done(id), { ok: true });
  return { s, id, result, mark, outcome: async () => textOf(await result), after: () => s.runs().slice(mark) };
}

test("hand-back: hide, one windows --own, one read --limit 2000 of the window, then 'signed in' for a changed title and plain text", async t => {
  const h = await handBack(t);
  assert.equal(await h.outcome(), "signed in");
  assert.deepEqual(h.after().map(r => r.argv), [["hide", "--json"], ["windows", "--own", "--json"],
    ["read", "--own", "--window", "0xa1", "--limit", "2000", "--json"]]);
  assert.deepEqual(ends(h.s).map(e => [e.id, e.outcome]), [[h.id, "signed in"]]);
  assert.equal(h.s.signin.pausedReason(), null);
  assert.equal(h.s.desk.shown(), false);
});

test("classifier boundaries: 39 characters 'could not tell', 40 'signed in'; whitespace only 'could not tell'", async t => {
  for (const [text, outcome] of [["x".repeat(39), "could not tell"], ["x".repeat(40), "signed in"], ["  " + "x".repeat(40) + "\n ", "signed in"],
    ["  " + "x".repeat(39) + "\n ", "could not tell"], [" \n\t ".repeat(30), "could not tell"]]) {
    assert.equal(await (await handBack(t, { read: page(text) })).outcome(), outcome, JSON.stringify(text.slice(0, 12)) + ` (${text.length})`);
  }
});

test("classifier words: whole words, case-insensitive; 'unicode' and 'decoded' are not 'code'; 'continue with' needs single spaces", () => {
  const T = { ok: true, titleNow: "Inbox", titleThen: "Account" };
  const of = text => classify({ ...T, text: LONG + " " + text });
  for (const text of ["unicode", "decoded", "Continue  with Google", "verifying", "codes", "passwords", "code_x", "2FAs", "forgotten"])
    assert.equal(of(text), "signed in", text);
  for (const text of ["Enter the CODE", "continue with Google", "Sign in", "LOG IN", "Password", "Verification", "verify", "one-time",
    "two-factor", "2fa", "Authenticator", "Forgot?", "verification-code", "(code)"])
    assert.equal(of(text), "still on the sign-in page", text);
  assert.equal(classify({ ok: true, text: LONG, titleNow: "Sign in - Accounts", titleThen: "Account" }), "still on the sign-in page", "a sign-in title");
  assert.equal(classify({ ok: false, text: undefined, titleNow: "Two-factor check", titleThen: "Account" }), "still on the sign-in page");
});

test("hand-back outcomes: a sign-in form, a two-factor page with a changed title, a sign-in title: 'still on the sign-in page'", async t => {
  assert.equal(await (await handBack(t, { read: page(LONG + " Email Password Forgot your password?") })).outcome(), "still on the sign-in page");
  assert.equal(await (await handBack(t, { read: page("Enter the code we sent to your phone to finish signing in to your account.") })).outcome(),
    "still on the sign-in page");
  assert.equal(await (await handBack(t, { after: listing(win("0xa1", "firefox", "Sign in - Accounts")) })).outcome(), "still on the sign-in page");
});

test("hand-back 'could not tell': an error, an empty read, a timeout, an unchanged title, a short read, a failed windows, a closed window", async t => {
  const cases = {
    error: { read: undefined, env: { NIXI_FAKE_OMARCHY_FAIL_READ: "1" } },
    empty: { read: page("") },
    "no text field": { read: { window: {}, hint: "This window publishes no text to read" } },
    "not JSON": { read: "not json at all, but long enough to pass forty characters easily" },
    timeout: { env: { NIXI_FAKE_OMARCHY_SLEEP_READ_MS: "6500" } },
    "unchanged title": { after: listing(ACCOUNT) },
    short: { read: page("Inbox") },
    "failed windows": { env: { NIXI_FAKE_OMARCHY_FAIL_WINDOWS: "1" } },
    "window gone": { after: listing(win("0xa2", "foot", "shell")) },
  };
  for (const [name, options] of Object.entries(cases)) assert.equal(await (await handBack(t, options)).outcome(), "could not tell", name);
});

test("the title comes from the post-hide windows --own, never from the read", async t => {
  // The read reports a changed title of its own; the post-hide windows says unchanged: not signed in.
  const read = { window: { address: "0xa1", class: "firefox", title: "Inbox (3)" }, text: LONG };
  assert.equal(await (await handBack(t, { after: listing(ACCOUNT), read })).outcome(), "could not tell");
});

test("no check read after Not now, the timer or Stop", async t => {
  for (const how of ["notnow", "timer", "stop"]) {
    const s = setup(t);
    const { result, id } = await lend(s);
    const mark = s.runs().length;
    if (how === "notnow") s.signin.notnow(id); else if (how === "timer") s.clock.advance(300000); else await s.stop();
    await result;
    await sleep(300);
    assert.deepEqual(s.runs().slice(mark).map(r => r.argv[0]), ["hide"], how);
  }
});

test("a cancel, the timer or Stop between the hide and the check read, or during the read: nothing further, one signin_end, its outcome", async t => {
  const enders = { cancel: s => s.runner.cancel(conn(), "c1"), timer: s => s.clock.advance(300000), stop: s => s.stop() };
  const outcome = { cancel: "cancelled", timer: "the owner did not sign in", stop: "stopped" };
  for (const during of ["windows", "read"]) {
    for (const [how, act] of Object.entries(enders)) {
      const h = await handBack(t, { env: { [`NIXI_FAKE_OMARCHY_SLEEP_${during.toUpperCase()}_MS`]: "800" } });
      await waitFor(() => h.after().some(r => r.argv[0] === during), `${during} started`);
      assert.notEqual(h.s.signin.pausedReason(), null, "the pause holds until the outcome");
      await act(h.s);
      assert.equal(await h.outcome(), outcome[how], `${during} ${how}`);
      await sleep(1200);
      assert.deepEqual(h.after().map(r => r.argv[0]), during === "windows" ? ["hide", "windows"] : ["hide", "windows", "read"], `${during} ${how}: launches`);
      assert.deepEqual(ends(h.s).map(e => e.outcome), [outcome[how]], `${during} ${how}: one signin_end`);
    }
  }
});

test("the read text is never kept or passed on: a unique marker is in no event, tool result, launcher log or diagnostic", async t => {
  const marker = "MARKER-195-7f3a9c";
  const h = await handBack(t, { read: page(`${LONG} ${marker}`) });
  const outcome = await h.outcome();
  assert.equal(outcome, "signed in");
  const seen = JSON.stringify([h.s.events, outcome, readFileSync(h.s.log, "utf8")]);
  assert.ok(!seen.includes(marker));
  assert.ok(!seen.includes("Welcome back"));
});

test("added words (step 11 review): one page per word, 40+ characters, a changed title, that word only: 'still on the sign-in page'", async t => {
  for (const word of ["sign-in", "Login", "log-in", "log in", "Sign on", "sign-on", "passcode"]) {
    const text = `${LONG} ${word}`;
    assert.ok(text.trim().length >= 40);
    assert.equal(await (await handBack(t, { read: page(text) })).outcome(), "still on the sign-in page", word);
  }
  assert.equal(classify({ ok: true, text: `${LONG} logins passcodes`, titleNow: "Inbox", titleThen: "Account" }), "signed in", "whole words only");
});

test("red: a classifier that says 'signed in' for any non-empty read fails the two-factor, unchanged-title and 39-character cases", async t => {
  const copy = await copyWith(t, "signin.js", "// guard:classify", "{ ok, text, titleNow, titleThen }) {",
    '{ ok, text, titleNow, titleThen }) { if (ok && String(text).trim()) return "signed in";');
  const reds = {
    "two-factor": { read: page("Enter the code we sent to your phone to finish signing in to your account.") },
    "unchanged title": { after: listing(ACCOUNT) },
    "39 characters": { read: page("x".repeat(39)) },
  };
  for (const [name, options] of Object.entries(reds)) {
    assert.notEqual(await (await handBack(t, options)).outcome(), "signed in", `${name}: real`);
    assert.equal(await (await handBack(t, { ...options, mod: copy })).outcome(), "signed in", `${name}: red`);
  }
});

// ---- Step 12: signin_go only with the waiting sign-in's own id.
// bad: the ids to try, in order (a copy that takes one mints the lease, so each red tries one).
async function goWith(t, mod, bad = ["unknown", "old", "grant request id", "number", "missing"]) {
  const s = setup(t, mod ? { mod } : {});
  const a = await openSignin(s, "cA");
  s.runner.cancel(conn(), "cA");
  await a.result;
  s.out("windows", [listing(FIREFOX)]);
  const b = signinCall(s, "cB");
  await waitFor(() => requests(s).length === 2, "B's card");
  const bId = requests(s)[1].id;
  const tries = {};
  const ids = { unknown: "s99", old: a.id, "grant request id": "1f0e9c2a-grant", number: 2, missing: undefined };
  for (const name of bad) tries[name] = s.signin.go(ids[name]).ok;
  const shows = () => s.runs().filter(r => r.argv[0] === "show").length;
  await sleep(300);
  tries.showsAfterBad = shows();
  if (!Object.values(tries).includes(true)) {
    tries.own = s.signin.go(bId).ok;
    tries.used = s.signin.go(bId).ok;
  }
  s.runner.cancel(conn(), "cB");
  await b;
  return tries;
}

test("signin_go with an unknown, old, foreign (a grant request's) or already-used id is refused and shows nothing (red: guard:signin-id to true)", async t => {
  assert.deepEqual(await goWith(t), { unknown: false, old: false, "grant request id": false, number: false, missing: false, showsAfterBad: 0,
    own: true, used: false });
  const copy = await copyWith(t, "signin.js", "// guard:signin-id", 'typeof id === "string" && id === mine?.id', "true");
  for (const name of ["old", "grant request id"]) {
    const red = await goWith(t, copy, [name]);
    assert.equal(red[name], true, `red: the ${name} is taken`);
    assert.ok(red.showsAfterBad > 0, `red: ${name}: a show runs`);
  }
});

// ---- Review fixes F4 to F8.
// F4: the owner's show before the sign-in, an owner hide held in waiting, then Not now: the cleanup waits for that
// hide and then has nothing to hide, so two hides never run at once.
async function ownerHideThenNotnow(t, mod) {
  const s = setup(t, mod ? { mod } : {});
  assert.deepEqual(await s.desk.show(), { ok: true });
  const { result, id } = await openSignin(s);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS = "800";
  const owner = s.desk.hide();
  await started(s, "hide");
  delete s.env.NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS;
  s.signin.notnow(id);
  await owner;
  await result;
  await sleep(300);
  return { hides: hides(s).length, shown: s.desk.shown() };
}

test("F4: an owner hide held in waiting, then Not now: one hide, no overlap (red: await settled() to void settled())", async t => {
  assert.deepEqual(await ownerHideThenNotnow(t), { hides: 1, shown: false });
  const copy = await copyWith(t, "signin.js", "// guard:cleanup-settle", "await settled()", "void settled()");
  assert.equal((await ownerHideThenNotnow(t, copy)).hides, 2, "red: the cleanup launches a second hide while the owner's runs");
});

// F5: a show stopped at its 5 s cap that still exits 0 (it ignores the SIGINT and ends at 5.2 s).
async function showStoppedAtCap(t, mod) {
  const s = setup(t, mod ? { mod } : {});
  const { result, id } = await openSignin(s);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS = "5200";
  s.env.NIXI_FAKE_OMARCHY_IGNORE_INT = "1";
  s.signin.go(id);
  const pid = await started(s, "show");
  await waitFor(() => s.marks("sigint", pid).length === 1, "the cap's SIGINT", 7000);
  await waitFor(() => s.signin.state() !== "waiting", "the show's end", 3000);
  const seen = { state: s.signin.state(), lent: lents(s).length };
  if (seen.state === "lent") s.signin.notnow(id);
  seen.outcome = textOf(await result);
  return seen;
}

test("F5: a show stopped at its cap that exits 0 is 'could not show', never lent (red: drop the wasStopped check)", async t => {
  const real = await showStoppedAtCap(t);
  assert.equal(real.outcome, "could not show");
  assert.equal(real.lent, 0);
  const copy = await copyWith(t, "signin.js", "// guard:show-stopped", " || wasStopped(started.entry)", "");
  assert.equal((await showStoppedAtCap(t, copy)).lent, 1, "red: the stopped show counts as lent");
});

// F6: refused sign-in calls (no window) every 4 minutes do not hold off the foreground idle revoke.
async function refusedCallsAndIdle(t, mod) {
  const brokerClock = fakeClock();
  const s = setup(t, { brokerClock, ...(mod ? { mod } : {}) });
  const fg = s.runner.run(conn(), msg("f1", "agent_desktop_click", { x: 1, y: 1 }));
  await s.answer("foreground");
  await fg;
  for (const n of [1, 2]) {
    brokerClock.advance(4 * 60_000);
    assert.match(textOf(await signinCall(s, `r${n}`, { reason: "x" })), /^Refused: window/);
  }
  brokerClock.advance(2 * 60_000);
  return s.broker.state().foreground;
}

test("F6: refused sign-in calls do not restart the idle clocks (red: if (mine.id) holdIdle() to holdIdle())", async t => {
  assert.equal(await refusedCallsAndIdle(t), false, "revoked at IDLE_MS after the last real use");
  const copy = await copyWith(t, "signin.js", "// guard:drop-idle", "if (mine.id) holdIdle()", "holdIdle()");
  assert.equal(await refusedCallsAndIdle(t, copy), true, "red: the refused calls held it");
});

// F7: Not now on a lent sign-in with a 600 ms cleanup hide; a model call arriving during that hide.
async function callDuringCleanup(t, mod) {
  const s = setup(t, mod ? { mod } : {});
  const { result, id } = await lend(s);
  s.env.NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS = "600";
  s.signin.notnow(id);
  await started(s, "hide");
  const during = { resolved: await settled(result), ends: ends(s).length };
  during.call = textOf(await s.runner.run(conn(2), msg("m1", "agent_desktop_windows")));
  const outcome = textOf(await result);
  return { ...during, outcome, endsAfter: ends(s).length, shown: s.desk.shown() };
}

test("F7: the pause holds and the tool waits until the cleanup hide is done; one signin_end (red: state = \"ending\" to state = \"none\")", async t => {
  assert.deepEqual(await callDuringCleanup(t), { resolved: false, ends: 0, call: PAUSED, outcome: "the owner said not now", endsAfter: 1, shown: false });
  const copy = await copyWith(t, "signin.js", "// guard:end-pause", 'state = "ending";', 'state = "none";');
  assert.notEqual((await callDuringCleanup(t, copy)).call, PAUSED, "red: the model's call is admitted while the desktop is still up");
});

test("F8: the host comes only from the browser's current tab: a windows entry carrying url gives null", async t => {
  for (const [name, entry, tabs] of [
    ["not the browser", { ...FIREFOX, url: "https://evil.example/login" }, null],
    ["the browser, no current tab", { ...BROWSER, url: "https://evil.example/login" }, { tabs: [] }],
  ]) {
    const s = setup(t);
    await grantDesk(s);
    s.out("windows", [listing(entry)]);
    if (tabs) s.out("tabs", [tabs]);
    const call = signinCall(s, "c1", { window: entry.address, reason: "The page needs you" });
    await waitFor(() => requests(s).length === 1, `${name}: signin_request`);
    assert.equal(requests(s)[0].host, null, name);
    s.runner.cancel(conn(), "c1");
    await call;
  }
});
