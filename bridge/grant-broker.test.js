// #251: the grant broker, on a fake clock. No socket, no launcher, no desktop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBroker, admitDecision } from "./grant-broker.js";

const SCOPES = ["agent-desktop", "foreground"];

// A fake clock: timers fire only when the test advances time.
function fakeClock() {
  let t = 0;
  const timers = new Set();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const timer = { at: t + ms, fn }; timers.add(timer); return timer; },
    clearTimer: timer => { timers.delete(timer); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        t = due.at;
        due.fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

function setup() {
  const clock = fakeClock();
  const events = [];
  const revokes = [];
  const live = { ok: true, why: "refused" };
  const admitted = [];
  const broker = createBroker({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    emit: event => events.push(event),
    admit: (scope, callTurn) => { admitted.push([scope, callTurn]); return live.ok ? true : live.why; },
    onRevoke: (scopes, all) => revokes.push([scopes, all]),
  });
  const requests = () => events.filter(e => e.type === "grant_request");
  const grants = () => events.filter(e => e.type === "grants");
  return { clock, events, revokes, live, admitted, broker, requests, grants };
}

// Opens a request and allows it, returning the resolved result.
async function granted(s, scope, conn = "c1", call = 1, turn = 1) {
  const p = s.broker.request(scope, turn, conn, call);
  const id = s.requests().at(-1).id;
  s.broker.answer(id, true);
  return p;
}

test("a fresh broker holds nothing", () => {
  const { broker } = setup();
  assert.deepEqual(broker.state(), { agentDesktop: false, foreground: false, pending: null });
  for (const scope of SCOPES) assert.equal(broker.epochOf(scope), 0);
});

test("scope cases: each grant covers only its own scope", async () => {
  const s = setup();
  const r = await granted(s, "agent-desktop");
  assert.deepEqual(r, { ok: true, epoch: 0 });
  assert.deepEqual(s.broker.state(), { agentDesktop: true, foreground: false, pending: null });
  // A live agent-desktop grant does not cover foreground: a new request opens.
  const before = s.requests().length;
  const p = s.broker.request("foreground", 1, "c1", 2);
  assert.equal(s.requests().length, before + 1);
  assert.equal(s.requests().at(-1).scope, "foreground");
  // And the agent-desktop scope is served at once while live.
  assert.deepEqual(await s.broker.request("agent-desktop", 1, "c1", 3), { ok: true, epoch: 0 });
  s.broker.answer(s.requests().at(-1).id, false);
  assert.equal((await p).ok, false);
  assert.equal(s.broker.state().foreground, false);
  // An unknown scope is refused.
  assert.equal((await s.broker.request("everything", 1, "c1", 4)).ok, false);
});

test("answer is the only grant; unknown and old ids are ignored", async () => {
  const s = setup();
  const p = s.broker.request("agent-desktop", 1, "c1", 1);
  assert.equal(s.requests().length, 1);
  assert.equal(s.requests()[0].scope, "agent-desktop");
  assert.equal(s.broker.state().agentDesktop, false);
  assert.equal(s.broker.answer("not-an-id", true), false);
  assert.equal(s.broker.state().agentDesktop, false);
  const id = s.requests()[0].id;
  assert.equal(s.broker.answer(id, true), true);
  assert.deepEqual(await p, { ok: true, epoch: 0 });
  // The same id again is old now, after a revoke too.
  s.broker.revoke("all", "stop");
  assert.equal(s.broker.answer(id, true), false);
  assert.equal(s.broker.state().agentDesktop, false);
});

test("one pending request per scope; a second waiter joins it", async () => {
  const s = setup();
  const a = s.broker.request("agent-desktop", 1, "c1", 1);
  const b = s.broker.request("agent-desktop", 1, "c1", 2);
  assert.equal(s.requests().length, 1);
  s.broker.answer(s.requests()[0].id, true);
  assert.deepEqual(await a, { ok: true, epoch: 0 });
  assert.deepEqual(await b, { ok: true, epoch: 0 });
});

test("an unanswered request ends at 30 s and grants nothing", async () => {
  const s = setup();
  const p = s.broker.request("foreground", 1, "c1", 1);
  const id = s.requests()[0].id;
  s.clock.advance(29_999);
  assert.equal(s.broker.state().pending, "foreground");
  s.clock.advance(1);
  const r = await p;
  assert.equal(r.ok, false);
  assert.match(r.why, /30 s/);
  assert.ok(s.events.some(e => e.type === "grant_request_end" && e.id === id));
  assert.equal(s.broker.state().pending, null);
  assert.equal(s.broker.answer(id, true), false);
  assert.equal(s.broker.state().foreground, false);
});

test("admission refuses when a request opens, then admits again once state recovers", async () => {
  const s = setup();
  s.live.ok = false;
  s.live.why = "needs Mechanic trust";
  const r = await s.broker.request("agent-desktop", 7, "c1", 1);
  assert.deepEqual(r, { ok: false, why: "needs Mechanic trust" });
  assert.equal(s.requests().length, 0);
  assert.deepEqual(s.admitted.at(-1), ["agent-desktop", 7]);
  s.live.ok = true;
  const ok = await granted(s, "agent-desktop", "c1", 2, 7);
  assert.equal(ok.ok, true);
});

test("an answer after admission turned false grants nothing and refuses the waiters", async () => {
  const s = setup();
  const p = s.broker.request("agent-desktop", 1, "c1", 1);
  s.live.ok = false;
  s.live.why = "Omarchy is switched off";
  s.broker.answer(s.requests()[0].id, true);
  assert.deepEqual(await p, { ok: false, why: "Omarchy is switched off" });
  assert.equal(s.broker.state().agentDesktop, false);
  assert.equal(s.broker.state().pending, null);
});

test("withdrawing the last waiter ends the request, so a late allow grants nothing", async () => {
  const s = setup();
  const p = s.broker.request("agent-desktop", 1, "c1", 1);
  const id = s.requests()[0].id;
  s.broker.withdraw("c1", 1);
  assert.equal((await p).ok, false);
  assert.ok(s.events.some(e => e.type === "grant_request_end" && e.id === id));
  assert.equal(s.broker.answer(id, true), false);
  assert.equal(s.broker.state().agentDesktop, false);
});

test("withdrawing one of two waiters leaves the other and keeps the card", async () => {
  const s = setup();
  const a = s.broker.request("agent-desktop", 1, "c1", 1);
  const b = s.broker.request("agent-desktop", 1, "c2", 1);
  const id = s.requests()[0].id;
  s.broker.withdraw("c1", 1);
  assert.equal((await a).ok, false);
  assert.equal(s.broker.state().pending, "agent-desktop");
  assert.ok(!s.events.some(e => e.type === "grant_request_end"));
  s.broker.answer(id, true);
  assert.deepEqual(await b, { ok: true, epoch: 0 });
});

test("withdrawAll touches only that connection's waiters", async () => {
  const s = setup();
  const a1 = s.broker.request("agent-desktop", 1, "c1", 1);
  const f1 = s.broker.request("foreground", 1, "c1", 2);
  const a2 = s.broker.request("agent-desktop", 1, "c2", 1);
  s.broker.withdrawAll("c1");
  assert.equal((await a1).ok, false);
  assert.equal((await f1).ok, false);
  assert.equal(s.broker.state().pending, "agent-desktop");
  s.broker.answer(s.requests()[0].id, true);
  assert.deepEqual(await a2, { ok: true, epoch: 0 });
});

test("a revoke ends the scope's pending request and refuses its waiters", async () => {
  const s = setup();
  const p = s.broker.request("foreground", 1, "c1", 1);
  const id = s.requests()[0].id;
  s.broker.revoke(["foreground"], "switch-off");
  assert.equal((await p).ok, false);
  assert.ok(s.events.some(e => e.type === "grant_request_end" && e.id === id));
  assert.equal(s.broker.answer(id, true), false);
  assert.equal(s.broker.state().foreground, false);
});

test("onRevoke: foreground at endTurn, the idle scope at 10 minutes, all for a full revoke", async () => {
  const s = setup();
  await granted(s, "agent-desktop");
  s.broker.endTurn();
  assert.deepEqual(s.revokes.at(-1), [["foreground"], false]);
  s.clock.advance(10 * 60_000);
  assert.deepEqual(s.revokes.at(-1), [["agent-desktop"], false]);
  s.broker.revoke("all", "stop");
  assert.deepEqual(s.revokes.at(-1), [SCOPES, true]);
});

test("foreground ends at endTurn; agent-desktop survives it", async () => {
  const s = setup();
  await granted(s, "agent-desktop", "c1", 1);
  await granted(s, "foreground", "c1", 2);
  assert.deepEqual(s.broker.state(), { agentDesktop: true, foreground: true, pending: null });
  s.broker.endTurn();
  assert.deepEqual(s.broker.state(), { agentDesktop: true, foreground: false, pending: null });
});

test("idle: a grant ends 10 minutes after its last use", async () => {
  const s = setup();
  await granted(s, "agent-desktop");
  s.clock.advance(9 * 60_000);
  s.broker.used("agent-desktop");
  s.clock.advance(9 * 60_000);
  assert.equal(s.broker.state().agentDesktop, true);
  s.clock.advance(60_000);
  assert.equal(s.broker.state().agentDesktop, false);
  assert.equal(s.broker.epochOf("agent-desktop"), 1);
});

test("per-scope epochs: an old grant no longer matches after a revoke, a fresh one does", async () => {
  const s = setup();
  const old = await granted(s, "agent-desktop", "c1", 1);
  assert.equal(old.epoch, s.broker.epochOf("agent-desktop"));
  const fg = await granted(s, "foreground", "c1", 2);
  s.broker.revoke(["foreground"], "turn");
  assert.notEqual(fg.epoch, s.broker.epochOf("foreground"));
  assert.equal(old.epoch, s.broker.epochOf("agent-desktop"), "a foreground revoke leaves agent-desktop alone");
  s.broker.revoke(["agent-desktop"], "idle");
  assert.notEqual(old.epoch, s.broker.epochOf("agent-desktop"));
  const fresh = await granted(s, "agent-desktop", "c1", 3);
  assert.equal(fresh.epoch, s.broker.epochOf("agent-desktop"));
});

test("revoke bumps the epoch and ends every grant on Stop, switch-off and Guide", async () => {
  for (const reason of ["stop", "switch-off", "guide"]) {
    const s = setup();
    await granted(s, "agent-desktop", "c1", 1);
    await granted(s, "foreground", "c1", 2);
    s.broker.revoke("all", reason);
    assert.deepEqual(s.broker.state(), { agentDesktop: false, foreground: false, pending: null });
    for (const scope of SCOPES) assert.equal(s.broker.epochOf(scope), 1);
    // The next call needs a fresh grant.
    s.broker.request("agent-desktop", 1, "c1", 3);
    assert.equal(s.broker.state().pending, "agent-desktop");
  }
});

test("one grants event per change, and none without a change", async () => {
  const s = setup();
  const p = s.broker.request("agent-desktop", 1, "c1", 1);
  assert.deepEqual(s.grants().at(-1), { type: "grants", agentDesktop: false, foreground: false, pending: "agent-desktop" });
  s.broker.answer(s.requests()[0].id, true);
  await p;
  assert.deepEqual(s.grants().at(-1), { type: "grants", agentDesktop: true, foreground: false, pending: null });
  const count = s.grants().length;
  s.broker.used("agent-desktop");
  await s.broker.request("agent-desktop", 1, "c1", 2);
  s.broker.endTurn(); // nothing held in foreground: no change
  assert.equal(s.grants().length, count);
  s.clock.advance(10 * 60_000);
  assert.equal(s.grants().length, count + 1);
  assert.deepEqual(s.grants().at(-1), { type: "grants", agentDesktop: false, foreground: false, pending: null });
  assert.equal(s.clock.pending(), 0, "no timer left behind");
});

test("admitDecision refuses for each reason and admits a valid state", () => {
  const ok = { card: true, session: true, trust: "mechanic", omarchyOn: true, omarchyOnDisk: true,
    turnRunning: true, turn: 3, stoppedThrough: 1 };
  assert.equal(admitDecision(ok, "agent-desktop", 3), true);
  assert.equal(admitDecision(ok, "foreground", 3), true);
  assert.equal(admitDecision(ok, null, 2), true);
  assert.equal(admitDecision({ ...ok, card: false }, null, 3), true, "ask and the browser need no card");
  const refused = [
    [{ ...ok, card: false }, "agent-desktop", 3],
    [{ ...ok, session: false }, null, 3],
    [{ ...ok, trust: "guide" }, null, 3],
    [{ ...ok, omarchyOn: false }, null, 3],
    [{ ...ok, omarchyOnDisk: false }, null, 3],
    [ok, null, 1],                                   // stale: at stoppedThrough
    [ok, null, undefined],                           // no turn bound
    [{ ...ok, turnRunning: false }, "foreground", 3],
    [ok, "foreground", 2],                           // from an earlier, unstopped turn
  ];
  for (const [state, scope, turn] of refused) {
    const why = admitDecision(state, scope, turn);
    assert.equal(typeof why, "string", JSON.stringify([state, scope, turn]));
    assert.ok(why.length > 0);
  }
});

// ---- Step 2: the socket (serveBroker). Temp runtime dirs only, never the live XDG_RUNTIME_DIR.
import { serveBroker } from "./grant-broker.js";
import { connect } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, statSync, lstatSync, symlinkSync, readlinkSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

function tempRuntime(t) {
  const dir = mkdtempSync(join(tmpdir(), "nixi-grant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A test client: send lines, read replies, see the close.
function client(path) {
  const socket = connect(path);
  const lines = [];
  const waiters = [];
  let closed = false;
  createInterface({ input: socket }).on("line", line => { lines.push(JSON.parse(line)); waiters.splice(0).forEach(w => w()); });
  socket.on("close", () => { closed = true; waiters.splice(0).forEach(w => w()); });
  socket.on("error", () => {});
  const wait = (predicate, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 3000);
    const check = () => { if (predicate()) { clearTimeout(timer); resolve(); } else waiters.push(check); };
    check();
  });
  return {
    lines, socket,
    send: message => socket.write(typeof message === "string" ? message : JSON.stringify(message) + "\n"),
    reply: async op => { await wait(() => lines.some(l => l.op === op) || closed, op); return lines.find(l => l.op === op); },
    closed: () => wait(() => closed, "close").then(() => true),
    isClosed: () => closed,
    end: () => socket.destroy(),
  };
}

async function served(t, options = {}) {
  const runtime = tempRuntime(t);
  const calls = { run: [], cancel: [], close: [] };
  const server = await serveBroker(runtime, {
    token: "tok-1",
    onRun: async (conn, message) => { calls.run.push([conn.connId, message]); return { content: [{ type: "text", text: "ran" }] }; },
    onCancel: (conn, call) => calls.cancel.push([conn.connId, call]),
    onClose: conn => calls.close.push(conn.connId),
    ...options,
  });
  t.after(() => server.close());
  return { runtime, server, calls };
}

test("socket: a new nixi-grants dir is created with mode 0700, and the socket lives in it", async t => {
  const { runtime, server } = await served(t);
  const dir = join(runtime, "nixi-grants");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(server.path.startsWith(dir + "/"), true);
  assert.match(server.path, /\/[0-9a-f-]{36}\.sock$/);
});

test("socket: two servers started at once on one runtime dir both listen; one close leaves the other", async t => {
  const runtime = tempRuntime(t);
  const options = { token: "tok", onRun: async () => ({ content: [] }), onCancel() {}, onClose() {} };
  const [a, b] = await Promise.all([serveBroker(runtime, options), serveBroker(runtime, options)]);
  assert.notEqual(a.path, b.path);
  a.close();
  assert.equal(existsSync(a.path), false);
  assert.equal(existsSync(b.path), true);
  const c = client(b.path);
  c.send({ op: "hello", token: "tok" });
  assert.equal((await c.reply("welcome")).op, "welcome");
  c.end();
  b.close();
  assert.equal(existsSync(b.path), false);
});

test("socket: a pre-existing 0755 dir of ours is refused and left as it was", async t => {
  const runtime = tempRuntime(t);
  const dir = join(runtime, "nixi-grants");
  mkdirSync(dir, { mode: 0o755 });
  const before = statSync(dir).mode;
  await assert.rejects(serveBroker(runtime, { token: "t", onRun: async () => ({}), onCancel() {}, onClose() {} }), /not safe/);
  assert.equal(statSync(dir).mode, before);
  assert.deepEqual(readdirSync(dir), []);
});

test("socket: a pre-existing symlink is refused, with the link and its target unchanged", async t => {
  const runtime = tempRuntime(t);
  const target = mkdtempSync(join(tmpdir(), "nixi-grant-target-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const dir = join(runtime, "nixi-grants");
  symlinkSync(target, dir);
  const targetMode = statSync(target).mode;
  await assert.rejects(serveBroker(runtime, { token: "t", onRun: async () => ({}), onCancel() {}, onClose() {} }), /not safe/);
  assert.equal(lstatSync(dir).isSymbolicLink(), true);
  assert.equal(readlinkSync(dir), target);
  assert.equal(statSync(target).mode, targetMode);
  assert.deepEqual(readdirSync(target), []);
});

test("socket: run before hello closes the connection, and so does a wrong token", async t => {
  const { server, calls } = await served(t);
  const early = client(server.path);
  early.send({ op: "run", call: 1, toolUseId: "x", tool: "agent_desktop_ask", args: {} });
  assert.equal(await early.closed(), true);
  const wrong = client(server.path);
  wrong.send({ op: "hello", token: "nope" });
  assert.equal(await wrong.closed(), true);
  assert.equal(wrong.lines.length, 0);
  assert.equal(calls.run.length, 0);
});

test("socket: hello with the token gets welcome; run reaches onRun and its result comes back with the same call", async t => {
  const { server, calls } = await served(t);
  const c = client(server.path);
  c.send({ op: "hello", token: "tok-1" });
  await c.reply("welcome");
  c.send({ op: "run", call: 7, toolUseId: "toolu_1", tool: "agent_desktop_ask", args: { question: "q" } });
  const result = await c.reply("result");
  assert.deepEqual(result, { op: "result", call: 7, content: [{ type: "text", text: "ran" }] });
  assert.equal(calls.run.length, 1);
  assert.deepEqual(calls.run[0][1], { op: "run", call: 7, toolUseId: "toolu_1", tool: "agent_desktop_ask", args: { question: "q" } });
  c.send({ op: "cancel", call: 7 });
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(calls.cancel, [[calls.run[0][0], 7]]);
  c.end();
});

test("socket: each connection gets its own connId, and a close calls onClose once", async t => {
  const { server, calls } = await served(t);
  const a = client(server.path);
  const b = client(server.path);
  for (const c of [a, b]) { c.send({ op: "hello", token: "tok-1" }); await c.reply("welcome"); }
  for (const c of [a, b]) c.send({ op: "run", call: 1, toolUseId: "t", tool: "agent_desktop_ask", args: {} });
  await a.reply("result"); await b.reply("result");
  assert.notEqual(calls.run[0][0], calls.run[1][0]);
  a.end();
  await new Promise(r => setTimeout(r, 100));
  assert.equal(calls.close.length, 1);
  b.end();
  await new Promise(r => setTimeout(r, 100));
  assert.equal(calls.close.length, 2);
});

test("socket: malformed lines and unknown ops close the connection, and no op grants", async t => {
  for (const bad of ["not json\n", JSON.stringify({ op: "grant", id: "x", answer: true }) + "\n",
    JSON.stringify({ op: "answer", id: "x", allow: true }) + "\n", JSON.stringify(["hello"]) + "\n",
    JSON.stringify({ op: "run", call: { nested: 1 }, toolUseId: "t", tool: "x", args: {} }) + "\n"]) {
    const { server, calls } = await served(t);
    const c = client(server.path);
    c.send({ op: "hello", token: "tok-1" });
    await c.reply("welcome");
    c.send(bad);
    assert.equal(await c.closed(), true, bad);
    assert.equal(calls.run.length, 0, bad);
  }
});
