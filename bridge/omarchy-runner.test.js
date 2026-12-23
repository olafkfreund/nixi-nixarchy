// #251: the bridge's launcher runner, against a real broker and fake launchers only. Temp HOME and runtime dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChildProcess, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";
import { createBroker, admitDecision, SCOPES } from "./grant-broker.js";
import { createRunner, launcherEnv, LAUNCHER_ENV_NAMES } from "./omarchy-runner.js";
import { childTimeoutMs } from "./omarchy-mcp.js";

const here = dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(predicate, label, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (predicate()) return;
  throw new Error(`timed out waiting for ${label}`);
}

function setup(t, { extra = {}, timeoutOf, create = createRunner } = {}) {
  const home = mkdtempSync(join(tmpdir(), "nixi-runner-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const runtime = join(home, "run");
  mkdirSync(runtime, { mode: 0o700 });
  const tree = makeFakeOmarchy(join(home, "omarchy"));
  mkdirSync(join(home, ".config/omarchy"), { recursive: true });
  writeFileSync(join(home, ".config/omarchy/nixi.json"), JSON.stringify({ desktopAgents: ["omarchy"] }));
  const log = join(home, "launcher.log");
  const env = launcherEnv({ PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: "wayland-9",
    HYPRLAND_INSTANCE_SIGNATURE: "sig-9", NIXI_FAKE_OMARCHY_LOG: log, ANTHROPIC_API_KEY: "secret", ...extra }, tree);
  const events = [];
  const state = { admit: true, turn: 1, bind: null };
  const admit = (scope, turn) => (typeof state.admit === "function" ? state.admit(scope, turn) : state.admit);
  // Unref'd: the broker's 10 min idle timer must not keep the test process alive.
  const broker = createBroker({ now: Date.now, setTimer: (f, ms) => setTimeout(f, ms).unref(), clearTimer: clearTimeout,
    emit: e => events.push(e), admit, onRevoke: () => {} });
  const hooks = {};
  const runner = create({ broker, admit, env, timeoutOf,
    bindTurn: async (id, tool) => (state.bind ? state.bind(id, tool) : { ok: true, turn: state.turn }),
    pause: async point => { if (hooks[point]) await hooks[point](); } });
  t.after(() => runner.killAllSync());
  const lines = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  const runs = () => lines().filter(l => !l.event);
  const marks = (event, pid) => lines().filter(l => l.event === event && (pid === undefined || l.pid === pid));
  // Answers the newest grant request for scope with allow.
  const answer = async (scope, allow = true) => {
    await waitFor(() => events.some(e => e.type === "grant_request" && e.scope === scope && !e.answered), `grant_request ${scope}`);
    const request = events.filter(e => e.type === "grant_request" && e.scope === scope && !e.answered).at(-1);
    request.answered = true;
    broker.answer(request.id, allow);
  };
  return { home, runtime, tree, log, env, events, state, broker, hooks, runner, runs, marks, lines, answer };
}

const conn = (connId = 1) => ({ connId });
const msg = (call, tool, args = {}, toolUseId = `toolu_${call}`) => ({ call, toolUseId, tool, args });
const isError = result => result.isError === true;
const textOf = result => result.content.filter(c => c.type === "text").map(c => c.text).join("\n");

async function grantBoth(s) {
  const sleepMs = s.env.NIXI_FAKE_OMARCHY_SLEEP_MS;
  delete s.env.NIXI_FAKE_OMARCHY_SLEEP_MS;   // the granting calls finish at once
  const a = s.runner.run(conn(), msg("g1", "agent_desktop_windows"));
  await s.answer("agent-desktop");
  await a;
  const f = s.runner.run(conn(), msg("g2", "agent_desktop_windows", { foreground: true }));
  await s.answer("foreground");
  await f;
  if (sleepMs !== undefined) s.env.NIXI_FAKE_OMARCHY_SLEEP_MS = sleepMs;
}

// Starts a slow call and waits for its launcher to be ready. Returns { promise, pid }.
async function slow(s, c, call, tool, args = {}) {
  const before = s.runs().length;
  const promise = s.runner.run(c, msg(call, tool, args));
  await waitFor(() => s.runs().length > before, `${tool} started`);
  const pid = s.runs().at(-1).pid;
  await waitFor(() => s.marks("ready", pid).length > 0, `${tool} ready`);
  return { promise, pid };
}

const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };

// Counts signals the runner sends through ChildProcess.kill, per pid.
function spySignals(t) {
  const sent = [];
  const original = ChildProcess.prototype.kill;
  ChildProcess.prototype.kill = function (signal) { sent.push([this.pid, signal ?? "SIGTERM"]); return original.call(this, signal); };
  t.after(() => { ChildProcess.prototype.kill = original; });
  return (pid, signal) => sent.filter(([p, s]) => p === pid && s === signal).length;
}

test("launcherEnv returns exactly the allowlisted names, the fake launcher variables and the two path names", () => {
  const source = { PATH: "/bin", HOME: "/h", USER: "u", LANG: "C", LC_ALL: "C", LC_TIME: "C", TZ: "UTC",
    XDG_RUNTIME_DIR: "/r", WAYLAND_DISPLAY: "w", DISPLAY: ":0", HYPRLAND_INSTANCE_SIGNATURE: "s",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/b", XDG_CURRENT_DESKTOP: "Hyprland",
    ANTHROPIC_API_KEY: "k", GH_TOKEN: "t", NIXI_SECRET_X: "x", NIXI_GRANT_TOKEN: "g", NIXI_OMARCHY_AGENT_PATH: "/evil",
    NIXI_FAKE_OMARCHY_LOG: "/l", NIXI_FAKE_OMARCHY_SLEEP_MS: "1", LCX: "no" };
  const env = launcherEnv(source, "/pin");
  assert.deepEqual(Object.keys(env).sort(), ["DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "HOME", "HYPRLAND_INSTANCE_SIGNATURE",
    "LANG", "LC_ALL", "LC_TIME", "NIXI_FAKE_OMARCHY_LOG", "NIXI_FAKE_OMARCHY_SLEEP_MS", "NIXI_OMARCHY_AGENT_PATH",
    "OMARCHY_PATH", "PATH", "TZ", "USER", "WAYLAND_DISPLAY", "XDG_CURRENT_DESKTOP", "XDG_RUNTIME_DIR"]);
  assert.equal(env.NIXI_OMARCHY_AGENT_PATH, "/pin");
  assert.equal(env.OMARCHY_PATH, "/pin");
  for (const name of LAUNCHER_ENV_NAMES) assert.ok(!/KEY|TOKEN|SECRET/.test(name), name);
});

test("run: a launcher sees the display and session variables, and nothing secret", async t => {
  const s = setup(t);
  const result = await s.runner.run(conn(), msg(1, "agent_browser_read"));
  assert.ok(!isError(result), textOf(result));
  const [run] = s.runs();
  assert.equal(run.WAYLAND_DISPLAY, "wayland-9");
  assert.equal(run.HYPRLAND_INSTANCE_SIGNATURE, "sig-9");
  assert.ok(run.envNames.includes("NIXI_FAKE_OMARCHY_LOG"));
  assert.ok(!run.envNames.includes("ANTHROPIC_API_KEY"));
  assert.equal(run.OMARCHY_PATH, s.tree);
});

test("run: exact argv for each desktop tool, with --own, the explicit --window and --foreground", async t => {
  const s = setup(t);
  await grantBoth(s);
  const cases = [
    ["agent_desktop_windows", {}, ["windows", "--own"]],
    ["agent_desktop_windows", { foreground: true }, ["windows", "--foreground"]],
    ["agent_desktop_controls", { window: "Firefox", find: "Save", role: "button", limit: 20 },
      ["controls", "--window=Firefox", "--find=Save", "--role=button", "--limit=20", "--own"]],
    ["agent_desktop_read", { window: "w", limit: 100 }, ["read", "--window=w", "--limit=100", "--own"]],
    ["agent_desktop_read", { foreground: true }, ["read", "--foreground"]],
    ["agent_desktop_press", { control: "OK", window: "w", enter: true }, ["press", "OK", "--window=w", "--enter"]],
    ["agent_desktop_press", { control: "OK", foreground: true }, ["press", "OK", "--foreground"]],
    ["agent_desktop_type", { text: "hi", window: "w" }, ["type", "-", "--window=w"]],
    ["agent_desktop_key", { keys: ["ctrl+l", "Return"], window: "w" }, ["key", "ctrl+l", "Return", "--window=w"]],
    ["agent_desktop_launch", { app_id: "firefox.desktop" }, ["launch", "--app-id=firefox.desktop"]],
    ["agent_desktop_launch", { app_id: "firefox.desktop", foreground: true }, ["launch", "--app-id=firefox.desktop", "--foreground"]],
    ["agent_desktop_borrow", { reason: "fix the dialog", timeout: 120 }, ["borrow", "fix the dialog", "--timeout=120"]],
    ["agent_desktop_show", {}, ["show"]],
    ["agent_desktop_hide", {}, ["hide"]],
    ["agent_desktop_click", { x: 10, y: 20.5, button: "right", double: true }, ["click", "10", "20.5", "--button=right", "--double"]],
    ["agent_desktop_move", { x: -5, y: 7 }, ["move", "-5", "7"]],
    ["agent_desktop_scroll", { notches: -3 }, ["scroll", "-3"]],
    ["agent_desktop_scroll", { notches: 2, x: 1, y: 2, horizontal: true }, ["scroll", "2", "1", "2", "--horizontal"]],
    ["agent_desktop_drag", { x1: 1, y1: 2, x2: 3, y2: 4, steps: 5 }, ["drag", "1", "2", "3", "4", "--steps=5"]],
  ];
  let call = 10;
  for (const [tool, args, argv] of cases) {
    const before = s.runs().length;
    const result = await s.runner.run(conn(), msg(call++, tool, args));
    assert.ok(!isError(result), `${tool}: ${textOf(result)}`);
    const run = s.runs()[before];
    assert.ok(run.exe.endsWith("/bin/omarchy-agent-computer"), tool);
    assert.deepEqual(run.argv, [...argv, "--json"], `${tool} ${JSON.stringify(args)}`);
  }
  assert.equal(s.runs().find(r => r.argv[0] === "type").stdin, "hi");
  // The desktop screenshot: a window capture with an --out the runner owns, returned as an image and removed.
  const shot = await s.runner.run(conn(), msg(call++, "agent_desktop_screenshot", { window: "w" }));
  assert.ok(!isError(shot), textOf(shot));
  const run = s.runs().at(-1);
  assert.equal(run.argv[0], "screenshot");
  const out = run.argv.find(a => a.startsWith("--out=")).slice(6);
  assert.ok(out.startsWith(join(s.runtime, "nixi-omarchy") + "/"), out);
  assert.deepEqual(run.argv.filter(a => !a.startsWith("--out=")), ["screenshot", "--window=w", "--json"]);
  assert.equal(shot.content.find(c => c.type === "image").mimeType, "image/png");
  assert.equal(existsSync(out), false);
  // Refused before the launcher: no window on the agent's desktop, half a scroll point, a crop, a raw out, a command.
  const count = s.runs().length;
  for (const [tool, args] of [
    ["agent_desktop_press", { control: "OK" }], ["agent_desktop_type", { text: "x" }], ["agent_desktop_key", { keys: ["a"] }],
    ["agent_desktop_screenshot", {}], ["agent_desktop_scroll", { notches: 1, x: 1 }], ["agent_desktop_screenshot", { window: "w", crop: "1,1,1,1" }],
    ["agent_desktop_screenshot", { window: "w", out: "/tmp/x" }], ["agent_desktop_launch", { command: ["sh"] }],
    ["agent_desktop_launch", { app_id: "-x" }], ["agent_desktop_press", { control: "-x", window: "w" }],
    ["agent_desktop_borrow", { reason: "x", timeout: 301 }], ["agent_desktop_controls", { window: "" }],
  ]) assert.ok(isError(await s.runner.run(conn(), msg(call++, tool, args))), `${tool} ${JSON.stringify(args)}`);
  assert.equal(s.runs().length, count, "no refused call ran the launcher");
});

test("run: refused without a grant, and across scopes, with an empty launcher log", async t => {
  const s = setup(t);
  const denied = s.runner.run(conn(), msg(1, "agent_desktop_windows"));
  await s.answer("agent-desktop", false);
  assert.ok(isError(await denied));
  assert.deepEqual(s.runs(), []);
  // A live agent-desktop grant does not cover foreground.
  const a = s.runner.run(conn(), msg(2, "agent_desktop_windows"));
  await s.answer("agent-desktop");
  await a;
  const count = s.runs().length;
  const f = s.runner.run(conn(), msg(3, "agent_desktop_move", { x: 1, y: 1 }));
  await s.answer("foreground", false);
  assert.ok(isError(await f));
  assert.equal(s.runs().length, count);
});

test("run: a foreground call whose turn is not the running turn is refused", async t => {
  const s = setup(t);
  const live = { card: true, session: true, trust: "mechanic", omarchyOn: true, omarchyOnDisk: true, turnRunning: true, turn: 2, stoppedThrough: 0 };
  s.state.admit = (scope, turn) => admitDecision(live, scope, turn);
  s.state.turn = 1;
  const result = await s.runner.run(conn(), msg(1, "agent_desktop_move", { x: 1, y: 1 }));
  assert.ok(isError(result));
  assert.match(textOf(result), /turn/);
  assert.deepEqual(s.runs(), []);
});

test("run: the switch is read again at the granted pause", async t => {
  const s = setup(t);
  s.hooks.granted = async () => { s.state.admit = "Omarchy is switched off"; };
  const result = await s.runner.run(conn(), msg(1, "agent_browser_read"));
  assert.ok(isError(result));
  assert.match(textOf(result), /switched off/);
  assert.deepEqual(s.runs(), []);
});

test("run: a refused turn binding starts nothing", async t => {
  const s = setup(t);
  s.state.bind = () => ({ ok: false, why: "Nixi could not tie this call to a turn" });
  const result = await s.runner.run(conn(), msg(1, "agent_browser_read"));
  assert.match(textOf(result), /tie this call/);
  assert.deepEqual(s.runs(), []);
});

test("stop: during a browser call after ready, released and then quit, in that order", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  const { promise, pid } = await slow(s, conn(), 1, "agent_browser_open", { url: "example.com" });
  assert.deepEqual(await s.runner.stop(), { calls: true, forced: 0 });
  assert.equal(await s.runner.quit(), true);
  const order = s.lines().filter(l => l.event === "released" || l.event === "quit").map(l => l.event);
  assert.deepEqual(order, ["released", "quit"]);
  assert.equal(s.marks("landed", pid).length, 0);
  assert.ok(isError(await promise));
});

test("stop: a child that ignores SIGINT gives calls false and forced 1; one that handles it, calls true and forced 0", async t => {
  const hard = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_IGNORE_INT: "1" } });
  const a = await slow(hard, conn(), 1, "agent_browser_read");
  assert.deepEqual(await hard.runner.stop(), { calls: false, forced: 1 });
  assert.ok(gone(a.pid));
  const soft = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  await slow(soft, conn(), 1, "agent_browser_read");
  assert.deepEqual(await soft.runner.stop(), { calls: true, forced: 0 });
});

test("closeConn stops only that connection's children; forced counts only inside the grace", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  const a = await slow(s, conn(1), 1, "agent_browser_read");
  const b = await slow(s, conn(2), 1, "agent_browser_read");
  s.runner.closeConn(conn(1));
  await waitFor(() => gone(a.pid), "conn 1's child gone");
  assert.equal(gone(b.pid), false);
  assert.equal(s.marks("released", b.pid).length, 0);
  await s.runner.stop();
  // An ignoring child: a stop() inside its 500 ms grace reports the SIGKILL; one after it is gone does not.
  const hard = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_IGNORE_INT: "1" } });
  await slow(hard, conn(1), 1, "agent_browser_read");
  hard.runner.closeConn(conn(1));
  await sleep(100);
  assert.deepEqual(await hard.runner.stop(), { calls: false, forced: 1 });
  const late = await slow(hard, conn(1), 2, "agent_browser_read");
  hard.runner.closeConn(conn(1));
  await waitFor(() => gone(late.pid), "late child gone", 3000);
  await sleep(50);
  assert.deepEqual(await hard.runner.stop(), { calls: true, forced: 0 });
});

test("stop: one SIGINT per child when several stops reach it", async t => {
  const extra = { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_SLOW_INT_MS: "200" };
  const sequences = {
    "closeConn then stop": async (s, c) => { s.runner.closeConn(c); return s.runner.stop(); },
    "stopScopes(all) then stop": async s => { s.runner.stopScopes(SCOPES, true); return s.runner.stop(); },
    "stop then stopScopes foreground": async s => { const p = s.runner.stop(); s.runner.stopScopes(["foreground"], false); return p; },
    "cancel then stop": async (s, c) => { s.runner.cancel(c, "f1"); return s.runner.stop(); },
  };
  for (const [label, sequence] of Object.entries(sequences)) {
    const s = setup(t, { extra });
    await grantBoth(s);
    const c = conn(1);
    const { pid } = await slow(s, c, "f1", "agent_desktop_move", { x: 1, y: 1 });
    await sequence(s, c);
    assert.equal(s.marks("sigint", pid).length, 1, label);
    assert.equal(s.marks("released", pid).length, 1, label);
  }
  // An ignoring child reached by two stops gets one SIGINT and one SIGKILL.
  const count = spySignals(t);
  const hard = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_IGNORE_INT: "1" } });
  const c = conn(1);
  const { pid } = await slow(hard, c, 1, "agent_browser_read");
  hard.runner.closeConn(c);
  const result = await hard.runner.stop();
  assert.equal(result.forced, 1);
  assert.equal(count(pid, "SIGINT"), 1);
  assert.equal(count(pid, "SIGKILL"), 1);
  assert.equal(hard.marks("sigint", pid).length, 1);
});

test("cancel: a waiting call is withdrawn; a running call is stopped", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  const waiting = s.runner.run(conn(), msg(1, "agent_desktop_windows"));
  await waitFor(() => s.broker.state().pending === "agent-desktop", "pending");
  s.runner.cancel(conn(), 1);
  assert.ok(isError(await waiting));
  assert.equal(s.broker.state().pending, null);
  assert.deepEqual(s.runs(), []);
  const { promise, pid } = await slow(s, conn(), 2, "agent_browser_read");
  s.runner.cancel(conn(), 2);
  assert.ok(isError(await promise));
  assert.equal(s.marks("released", pid).length, 1);
});

test("cancel: two connections sharing JSON-RPC id 1 are kept apart", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  const a = await slow(s, conn(1), 1, "agent_browser_read");
  const b = await slow(s, conn(2), 1, "agent_browser_read");
  s.runner.cancel(conn(1), 1);
  await a.promise;
  assert.equal(s.marks("released", a.pid).length, 1);
  assert.equal(s.marks("released", b.pid).length, 0);
  assert.equal(gone(b.pid), false);
  // The same id again on connection 1 is a new call, not a clash.
  assert.ok(!isError(await createAndFinish(s)));
  await s.runner.stop();
});
async function createAndFinish(s) {
  s.env.NIXI_FAKE_OMARCHY_SLEEP_MS = "";
  return s.runner.run(conn(1), msg(1, "agent_browser_back"));
}

test("quit failing or hanging gives ok false within its cap", async t => {
  for (const mode of ["fail", "hang"]) {
    const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_QUIT: mode } });
    const started = Date.now();
    assert.equal(await s.runner.quit(), false, mode);
    assert.ok(Date.now() - started < 1600, `${mode} took ${Date.now() - started} ms`);
  }
});

test("stopScopes: foreground stops a foreground child and leaves a browser child; all stops both", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } });
  await grantBoth(s);
  const fg = await slow(s, conn(), 1, "agent_desktop_move", { x: 1, y: 1 });
  const browser = await slow(s, conn(), 2, "agent_browser_read");
  await s.runner.stopScopes(["foreground"], false);
  assert.equal(s.marks("released", fg.pid).length, 1);
  assert.equal(gone(browser.pid), false);
  await s.runner.stopScopes(SCOPES, true);
  assert.equal(s.marks("released", browser.pid).length, 1);
});

test("stop: a timeout sends SIGINT first; a borrow's timeout is its own plus 10 s; an earlier SIGKILL is not reported", async t => {
  const count = spySignals(t);
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" }, timeoutOf: () => 200 });
  const soft = await slow(s, conn(), 1, "agent_browser_read");
  await soft.promise;
  assert.equal(count(soft.pid, "SIGINT"), 1);
  assert.equal(count(soft.pid, "SIGKILL"), 0);
  assert.equal(s.marks("released", soft.pid).length, 1);
  assert.equal(childTimeoutMs("agent_desktop_borrow", { reason: "x", timeout: 120 }), 130000);
  assert.equal(childTimeoutMs("agent_desktop_borrow", { reason: "x" }), 310000);
  const hard = setup(t, { extra: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_IGNORE_INT: "1" }, timeoutOf: () => 200 });
  const h = await slow(hard, conn(), 1, "agent_browser_read");
  await h.promise;
  assert.equal(count(h.pid, "SIGKILL"), 1);
  assert.deepEqual(await hard.runner.stop(), { calls: true, forced: 0 });
});

test("killAllSync: an exiting process leaves its launcher released, kills an ignoring one, and is instant with none held", async t => {
  const home = mkdtempSync(join(tmpdir(), "nixi-runner-exit-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const script = join(home, "exit.mjs");
  writeFileSync(script, `
    import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
    import { join } from "node:path";
    const { makeFakeOmarchy } = await import(${JSON.stringify(pathToFileURL(join(here, "testing/fake-omarchy.js")).href)});
    const { createBroker } = await import(${JSON.stringify(pathToFileURL(join(here, "grant-broker.js")).href)});
    const { createRunner, launcherEnv } = await import(${JSON.stringify(pathToFileURL(join(here, "omarchy-runner.js")).href)});
    const [home, ignore] = process.argv.slice(2);
    const tree = makeFakeOmarchy(join(home, "omarchy-" + ignore));
    mkdirSync(join(home, ".config/omarchy"), { recursive: true });
    writeFileSync(join(home, ".config/omarchy/nixi.json"), JSON.stringify({ desktopAgents: ["omarchy"] }));
    const log = join(home, "log-" + ignore);
    const env = launcherEnv({ PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, NIXI_FAKE_OMARCHY_LOG: log,
      NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_IGNORE_INT: ignore }, tree);
    const broker = createBroker({ now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout, emit() {}, admit: () => true, onRevoke() {} });
    const runner = createRunner({ broker, admit: () => true, env, bindTurn: async () => ({ ok: true, turn: 1 }) });
    process.on("exit", () => runner.killAllSync());
    runner.run({ connId: 1 }, { call: 1, toolUseId: "t", tool: "agent_browser_read", args: {} });
    const ready = () => existsSync(log) && readFileSync(log, "utf8").includes('"event":"ready"');
    const timer = setInterval(() => { if (ready()) { clearInterval(timer); process.exit(0); } }, 20);
  `);
  for (const ignore of ["0", "1"]) {
    const r = spawnSync(process.execPath, [script, home, ignore], { encoding: "utf8", timeout: 10000 });
    assert.equal(r.status, 0, r.stderr);
    const lines = readFileSync(join(home, `log-${ignore}`), "utf8").trim().split("\n").map(l => JSON.parse(l));
    const pid = lines.find(l => !l.event).pid;
    await waitFor(() => gone(pid), `launcher ${ignore} gone`, 3000);
    assert.equal(lines.filter(l => l.event === "landed").length, 0);
    if (ignore === "0") {
      await waitFor(() => readFileSync(join(home, "log-0"), "utf8").includes('"event":"released"'), "released");
      const after = readFileSync(join(home, "log-0"), "utf8").trim().split("\n").map(l => JSON.parse(l));
      assert.equal(after.filter(l => l.event === "sigint").length, 1);
    }
  }
  const s = setup(t);
  const started = Date.now();
  s.runner.killAllSync();
  assert.ok(Date.now() - started < 100);
});

// ---- #251 step 7: race tests (O6). A barrier holds a call at a pause point; the stimulus lands there; then the
// barrier is released. The pause points sit outside the runner's synchronous section.

// A copy of omarchy-runner.js in a temp dir with the line carrying `mark` deleted. A missing mark throws.
async function runnerWithout(t, mark) {
  const source = readFileSync(join(here, "omarchy-runner.js"), "utf8");
  const lines = source.split("\n");
  const kept = lines.filter(line => !line.includes(mark));
  if (kept.length !== lines.length - 1) throw new Error(`expected exactly one ${mark} line, found ${lines.length - kept.length}`);
  const dir = mkdtempSync(join(tmpdir(), "nixi-runner-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const copy = kept.join("\n")
    .replace('"./omarchy-mcp.js"', JSON.stringify(pathToFileURL(join(here, "omarchy-mcp.js")).href))
    .replace('"./harness-policy.js"', JSON.stringify(pathToFileURL(join(here, "harness-policy.js")).href));
  if (copy.includes('from "./')) throw new Error("the guard-disabled copy still has a relative import");
  const file = join(dir, "omarchy-runner-without-guard.mjs");
  writeFileSync(file, copy);
  return (await import(pathToFileURL(file).href)).createRunner;
}

// Holds the next pass through `point` until released.
function hold(s, point) {
  let reached, release;
  const at = new Promise(r => { reached = r; });
  const gate = new Promise(r => { release = r; });
  s.hooks[point] = async () => { delete s.hooks[point]; reached(); await gate; };
  return { at, release };
}

const SLOW = { NIXI_FAKE_OMARCHY_SLEEP_MS: "2000" };

// Epoch barrier: an agent-desktop call held at `granted`, then a non-Stop revoke (idle), then release.
// Returns whether the held call's launcher started, and whether a call granted after the revoke ran.
async function epochBarrier(t, create) {
  const s = setup(t, { extra: SLOW, create });
  const barrier = hold(s, "granted");
  const held = s.runner.run(conn(), msg("h", "agent_desktop_windows"));
  await s.answer("agent-desktop");
  await barrier.at;
  s.broker.revoke(["agent-desktop"], "idle");
  barrier.release();
  const heldResult = await held;
  const startedHeld = s.marks("start").length > 0;
  const later = s.runner.run(conn(), msg("l", "agent_desktop_windows"));
  await s.answer("agent-desktop");
  await waitFor(() => s.marks("start").length > (startedHeld ? 1 : 0), "the later call started");
  await s.runner.stop();
  await later;
  return { startedHeld, heldResult };
}

// Register barrier: a call held at `child-spawned`, stop(), then release. Returns whether the child landed.
async function registerBarrier(t, create) {
  const s = setup(t, { extra: SLOW, create });
  const barrier = hold(s, "child-spawned");
  const call = s.runner.run(conn(), msg("r", "agent_browser_read"));
  await barrier.at;
  await waitFor(() => s.marks("ready").length > 0, "ready");
  const stopped = await s.runner.stop();
  barrier.release();
  await call;
  const pid = s.runs()[0].pid;
  await waitFor(() => gone(pid), "child gone", 4000);
  return { landed: s.marks("landed", pid).length > 0, released: s.marks("released", pid).length > 0, stopped };
}

test("race: Stop during a foreground drag releases it, and it never lands", async t => {
  const s = setup(t, { extra: SLOW });
  await grantBoth(s);
  const { promise, pid } = await slow(s, conn(), "d", "agent_desktop_drag", { x1: 1, y1: 2, x2: 3, y2: 4 });
  await s.runner.stop();
  assert.equal(s.marks("released", pid).length, 1);
  assert.ok((await promise).isError);
  assert.equal(s.marks("landed", pid).length, 0);
});

test("race: Stop while a scoped call waits for a grant refuses it, and a later allow starts nothing", async t => {
  const s = setup(t, { extra: SLOW });
  const waiting = s.runner.run(conn(), msg("w", "agent_desktop_windows"));
  await waitFor(() => s.events.some(e => e.type === "grant_request"), "grant_request");
  const request = s.events.find(e => e.type === "grant_request");
  s.broker.revoke("all", "stop");
  await s.runner.stop();
  assert.ok((await waiting).isError);
  assert.equal(s.broker.answer(request.id, true), false);
  await sleep(100);
  assert.deepEqual(s.runs(), []);
  assert.equal(s.broker.state().agentDesktop, false);
});

test("race: epoch barrier: a call granted before a non-Stop revoke never starts; one granted after runs", async t => {
  const intact = await epochBarrier(t, createRunner);
  assert.equal(intact.startedHeld, false, "the held call started");
  assert.ok(intact.heldResult.isError);
});

test("race: epoch barrier, safety red: with guard:epoch deleted, the same stimulus starts the held call", async t => {
  const disabled = await epochBarrier(t, await runnerWithout(t, "// guard:epoch"));
  assert.equal(disabled.startedHeld, true, "the guard-disabled runner should have started the held call");
});

test("race: register barrier: stop() at child-spawned reaches the child, and it never lands", async t => {
  const intact = await registerBarrier(t, createRunner);
  assert.equal(intact.landed, false);
  assert.equal(intact.released, true);
});

test("race: register barrier, safety red: with guard:register deleted, stop() misses the child and it lands", async t => {
  const disabled = await registerBarrier(t, await runnerWithout(t, "// guard:register"));
  assert.equal(disabled.landed, true, "the guard-disabled runner's child should have landed");
});

test("race: a missing guard mark throws", async t => {
  await assert.rejects(runnerWithout(t, "// guard:nonexistent"), /expected exactly one/);
});


// Review F1: a call withdrawn during the 1 s bind hold must not reach the broker, or a card opens for a dead call.
for (const how of ["cancel", "closeConn"]) {
  test(`review F1: ${how} during the bind hold opens no grant card and starts nothing`, async t => {
    const s = setup(t);
    let bound;
    s.state.bind = () => new Promise(resolve => { bound = resolve; });
    const c = conn();
    const result = s.runner.run(c, msg(1, "agent_desktop_windows"));
    await waitFor(() => bound, "the bind hold");
    how === "cancel" ? s.runner.cancel(c, 1) : s.runner.closeConn(c);
    bound({ ok: true, turn: 1 });
    assert.equal(isError(await result), true);
    assert.equal(s.events.filter(e => e.type === "grant_request").length, 0);
    assert.equal(s.broker.state().pending, null);
    assert.deepEqual(s.runs(), []);
  });
}

// Review F4: output over the cap stops the child the one way, SIGINT then SIGKILL after the grace, never SIGTERM.
test("review F4: an output overflow stops the child with one SIGINT", async t => {
  const s = setup(t, { extra: { NIXI_FAKE_OMARCHY_SPEW_BYTES: String(17 * 1024 * 1024), NIXI_FAKE_OMARCHY_IGNORE_INT: "1" } });
  const started = Date.now();
  const result = await s.runner.run(conn(), msg(1, "agent_browser_open", { url: "example.com" }));
  assert.equal(isError(result), true, textOf(result));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  const pid = s.marks("start")[0]?.pid;
  assert.ok(pid, "the child started");
  assert.equal(s.marks("sigint", pid).length, 1);
});
