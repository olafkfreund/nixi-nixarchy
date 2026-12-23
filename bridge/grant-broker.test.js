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
