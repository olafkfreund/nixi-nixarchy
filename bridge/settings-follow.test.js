// #146: every bridge follows nixi.json while it runs, so a switch made in one client (the card) reaches
// another (the companion) without a restart. The file is written mid-run, as another client would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";

const file = (home) => join(home, ".config", "omarchy", "nixi.json");
const sharedFile = (home) => join(home, ".config", "omarchy", "nixi-shared.json");
// Every sync waits on the bridge's own signal, never on a fixed sleep (#251: a 600 ms sleep flaked under load).
// A follow that changes trust or mode is waited for by its settings event (source "file") with the expected values.
const put = (settings, expect) => async (ctx) => {
  const before = ctx.events.length;
  mkdirSync(join(ctx.home, ".config", "omarchy"), { recursive: true });
  writeFileSync(file(ctx.home), JSON.stringify(settings));
  await ctx.until((e) => ctx.events.indexOf(e) >= before && e.type === "settings" && e.source === "file"
    && Object.entries(expect).every(([key, value]) => e[key] === value), `settings ${JSON.stringify(expect)}`);
};
// A follow that changes nothing emits nothing; for those, the bridge's test pause points (auto-released here):
// follow-done carries the file's rev, follow-unreadable marks a failed read.
function follows() {
  const dir = mkdtempSync(join(tmpdir(), "nixi-follow-"));
  let stopped = false;
  const entered = (name) => readdirSync(dir).map((f) => new RegExp(`^${name}\\.(\\d+)\\.entered$`).exec(f)).filter(Boolean)
    .map((m) => Number(m[1])).sort((a, b) => a - b);
  (async () => {
    while (!stopped) {
      for (const name of ["follow-done", "follow-unreadable"]) for (const n of entered(name))
        if (!existsSync(join(dir, `${name}.${n}.release`))) writeFileSync(join(dir, `${name}.${n}.release`), "");
      await new Promise((r) => setTimeout(r, 10));
    }
  })();
  const until = async (predicate, label) => {
    for (const deadline = Date.now() + 10000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 10)))
      if (predicate()) return;
    throw new Error(`timed out waiting for ${label}`);
  };
  return {
    env: { NIXI_TEST_PAUSE_DIR: dir, NIXI_TEST_PAUSE_POINTS: "follow-done,follow-unreadable" },
    count: (name) => entered(name).length,
    // A follow that read this rev and ran to its end.
    done: (rev) => until(() => entered("follow-done").some((n) =>
      JSON.parse(readFileSync(join(dir, `follow-done.${n}.entered`), "utf8") || "{}").rev === rev), `follow-done rev ${rev}`),
    // The n-th occurrence of a point.
    reached: (name, n) => until(() => entered(name).length >= n, `${name} ${n}`),
    stop: () => { stopped = true; rmSync(dir, { recursive: true, force: true }); },
  };
}
const putRaw = (text) => ({ home }) => writeFileSync(file(home), text);
const putNow = (settings) => ({ home }) => {
  mkdirSync(join(home, ".config", "omarchy"), { recursive: true });
  writeFileSync(file(home), JSON.stringify(settings));
};
const write = { type: "prompt", text: "PLEASE_WRITE it" };
const reject = (event) => ({ type: "permission", id: event.id, optionId: "reject" });
const outcomes = (run) => run.agent.filter((e) => e.method === "permissionOutcome").map((e) => e.outcome);
const cards = (run) => run.events.filter((e) => e.type === "permission").length;
const agentLog = (home) => readFileSync(join(home, "agent.log"), "utf8").split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line));
const settingsEvents = (run) => run.events.filter((e) => e.type === "settings");

test("switching out of YOLO in the file makes the next request ask", async () => {
  const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" },
    messages: [put({ trust: "mechanic", permissionMode: "permission" }, { trust: "mechanic", permissionMode: "permission" }), write],
    onPermission: reject });
  assert.equal(cards(run), 1);
  assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }]);
  assert.deepEqual(settingsEvents(run).map((e) => [e.trust, e.permissionMode, e.source]), [["mechanic", "permission", "file"]]);
});

test("Guide in the file: the next request is cancelled with no card", async () => {
  const run = await runBridge({ settings: { trust: "mechanic" },
    messages: [put({ trust: "guide" }, { trust: "guide" }), write], onPermission: reject });
  assert.equal(cards(run), 0);
  assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
});

test("Guide in the file cancels a request already waiting for an answer", async () => {
  const run = await runBridge({ settings: { trust: "mechanic" }, messages: [async (ctx) => {
    ctx.send(write);
    const card = await ctx.until((e) => e.type === "permission", "card");
    await put({ trust: "guide" }, { trust: "guide" })(ctx);
    ctx.send({ type: "permission", id: card.id, optionId: "allow" });   // too late: Guide already cancelled it
    await ctx.until((e) => e.type === "done" || e.type === "error", "turn end");
  }] });
  assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
});

test("Mechanic in the file: the next request shows a card", async () => {
  const run = await runBridge({ settings: { trust: "guide" },
    messages: [put({ trust: "mechanic" }, { trust: "mechanic" }), write], onPermission: reject });
  assert.equal(cards(run), 1);
});

test("YOLO in the file is ignored at Guide", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: { trust: "guide" }, env: f.env,
      messages: [putNow({ trust: "guide", permissionMode: "yolo", rev: "B" }), () => f.done("B"), write], onPermission: reject });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
    assert.equal(settingsEvents(run).length, 0);
  } finally { f.stop(); }
});

test("an unreadable file changes nothing and says so once", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: f.env,
      messages: [putRaw("{not json"), () => f.reached("follow-unreadable", 1), putRaw("{still not"),
        () => f.reached("follow-unreadable", 2), write,
        // valid again, so the harness can read it back
        putNow({ trust: "mechanic", permissionMode: "yolo", rev: "C" }), () => f.done("C")],
      onPermission: reject });
    assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "allow" }]);
    assert.equal(run.events.filter((e) => e.type === "diagnostic" && /unreadable/.test(e.text)).length, 1);
  } finally { f.stop(); }
});

test("a deleted file means the strictest level", async () => {
  const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" },
    messages: [async (ctx) => {
      const before = ctx.events.length;
      rmSync(file(ctx.home));
      await ctx.until((e) => ctx.events.indexOf(e) >= before && e.type === "settings" && e.source === "file" && e.trust === "guide", "settings guide");
    }, write],
    onPermission: reject });
  assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
});

test("a switch sent on stdin acks as before and is not applied twice", async () => {
  const f = follows();
  try {
    // The bridge's own write wakes its watcher once; that follow must end before the request.
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: f.env,
      messages: [{ type: "permission_mode", mode: "permission" }, () => f.reached("follow-done", 1), write],
      onPermission: reject });
    assert.ok(run.events.some((e) => e.type === "ack" && e.of === "permission_mode" && e.ok && e.mode === "permission"));
    assert.equal(settingsEvents(run).length, 0);
    assert.equal(cards(run), 1);
  } finally { f.stop(); }
});

test("Codex: a trust change in the file ends the session", async () => {
  const run = await runBridge({ settings: { trust: "guide" }, env: { NIXI_AGENT: "codex" },
    messages: [async (ctx) => {
      putNow({ trust: "mechanic" })(ctx);                       // Codex ends instead of following: the fatal is the signal
      await ctx.until((e) => e.type === "fatal", "fatal");
    }] });
  assert.ok(run.events.some((e) => e.type === "fatal" && /start a new conversation/.test(e.message)));
});

// Review (#146): the races that could loosen a bridge. A slow agent keeps a follow waiting on its mode call.
// Short sleeps below only space the stimuli of a race; every settle waits on the bridge.
const wait = (ms) => async () => new Promise((r) => setTimeout(r, ms));

test("a slow follow to Mechanic+YOLO never overrides a newer Guide", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: { trust: "guide" }, env: { FAKE_AGENT_SLOW_MODE: "1200", ...f.env },
      messages: [putNow({ trust: "mechanic", permissionMode: "yolo", rev: "M" }), wait(400),
        putNow({ trust: "guide", permissionMode: "yolo", rev: "G" }), () => f.done("G"), write], onPermission: reject });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
    assert.ok(!settingsEvents(run).some((e) => e.trust === "mechanic"));
  } finally { f.stop(); }
});

test("a mode change that fails while following Guide still leaves the bridge at Guide", async () => {
  const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" },
    env: { FAKE_AGENT_HANG: "mode", NIXI_MODE_TIMEOUT_MS: "400" },
    messages: [put({ trust: "guide" }, { trust: "guide" }), write], onPermission: reject });
  assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
});

test("a file change during a stdin switch is read after the switch, and cannot loosen it", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: { trust: "mechanic" }, env: { FAKE_AGENT_SLOW_MODE: "1000", ...f.env },
      messages: [async (ctx) => {
        ctx.send({ type: "trust", trust: "guide" });
        await new Promise((r) => setTimeout(r, 200));
        putNow({ trust: "mechanic", permissionMode: "yolo", rev: "Y" })(ctx);       // lands while the switch is applying
        await ctx.until((e) => e.type === "ack" && e.of === "trust", "trust ack");
        // The switch's own write replaces the file; the follow after it reads whatever is there last.
        await f.reached("follow-done", 1);
      }, write], onPermission: reject });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
  } finally { f.stop(); }
});

test("shared symlink swap follows a missing target and local precedence", async () => {
  const run = await runBridge({ settings: { permissionMode: "permission" }, messages: [async (ctx) => {
    const first = join(ctx.home, "shared-1.json");
    const second = join(ctx.home, "shared-2.json");
    writeFileSync(first, JSON.stringify({ trust: "mechanic", permissionMode: "yolo" }));
    symlinkSync(first, sharedFile(ctx.home));
    await ctx.until((e) => e.type === "settings" && e.trust === "mechanic", "shared mechanic");
    assert.equal(settingsEvents({ events: ctx.events }).at(-1).permissionMode, "permission");
    rmSync(sharedFile(ctx.home));
    symlinkSync(second, sharedFile(ctx.home)); // Home Manager link exists before its target.
    await ctx.until((e) => e.type === "settings" && e.trust === "guide", "missing target guide");
    writeFileSync(second, JSON.stringify({ trust: "mechanic" }));
    // Target is outside the watched directory, so the link replacement wakes the watcher.
    rmSync(sharedFile(ctx.home));
    symlinkSync(second, sharedFile(ctx.home));
    await ctx.until((e) => e.type === "settings" && e.trust === "mechanic" && e.permissionMode === "permission" && e !== settingsEvents({ events: ctx.events })[0], "new target mechanic");
  }] });
  assert.equal(settingsEvents(run).at(-1).trust, "mechanic");
});

test("a broken shared file is ignored while following", async () => {
  const run = await runBridge({ settings: { permissionMode: "permission" }, messages: [async (ctx) => {
    writeFileSync(sharedFile(ctx.home), JSON.stringify({ trust: "mechanic" }));
    await ctx.until((e) => e.type === "settings" && e.trust === "mechanic", "shared mechanic");
    writeFileSync(sharedFile(ctx.home), "{bad");
    await ctx.until((e) => e.type === "settings" && e.trust === "guide", "broken shared guide");
  }] });
  assert.equal(settingsEvents(run).at(-1).trust, "guide");
});

test("a shared symlink swap during a trust change cannot restore stale Mechanic", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: {}, env: { FAKE_AGENT_SLOW_MODE: "1200", ...f.env }, messages: [async (ctx) => {
      const first = join(ctx.home, "shared-mechanic.json");
      const second = join(ctx.home, "shared-guide.json");
      writeFileSync(first, JSON.stringify({ trust: "mechanic", permissionMode: "yolo" }));
      writeFileSync(second, JSON.stringify({ trust: "guide" }));
      symlinkSync(first, sharedFile(ctx.home));
      await new Promise((r) => setTimeout(r, 400));          // spaces the stimuli: the swap lands mid-follow
      const watermark = f.count("follow-done");
      rmSync(sharedFile(ctx.home));
      symlinkSync(second, sharedFile(ctx.home));
      // A follow that ran to its end after the swap read the Guide target (a stale one returns before follow-done).
      await f.reached("follow-done", watermark + 1);
    }, write], onPermission: reject });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
    assert.ok(!settingsEvents(run).some((e) => e.trust === "mechanic"));
  } finally { f.stop(); }
});

// #279 O5: a stricter level asked for on stdin applies even when it cannot be saved, and holds.
const ackOf = (ctx, of) => ctx.events.filter((e) => e.type === "ack" && e.of === of).at(-1);

test("a /guide that cannot be saved still applies, and repairing the file does not loosen it (#279 O5)", async () => {
  const f = follows();
  let failed, lifted;
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: f.env, onPermission: reject,
      messages: [putRaw('{"trust": "mechanic",'), () => f.reached("follow-unreadable", 1),
        { type: "trust", trust: "guide" }, (ctx) => { failed = ackOf(ctx, "trust"); },
        // The repair the notice asks for. The file never heard of /guide, so it still says Mechanic.
        putNow({ trust: "mechanic", permissionMode: "permission", rev: "R" }), () => f.done("R"), write,
        // Only the owner's own switch, saved, lifts it.
        { type: "trust", trust: "mechanic" }, (ctx) => { lifted = ackOf(ctx, "trust"); }, write] });
    assert.deepEqual([failed.ok, failed.trust], [false, "guide"]);
    assert.match(failed.message, /Guide for this conversation.*not saved/);
    assert.deepEqual([lifted.ok, lifted.trust], [true, "mechanic"]);
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }, { outcome: "selected", optionId: "reject" }]);
    assert.ok(!settingsEvents(run).some((e) => e.trust === "mechanic"), "no follow raised the level");
  } finally { f.stop(); }
});

test("a YOLO-off that cannot be saved still applies, and a later file change does not bring YOLO back (#279 O5)", async () => {
  const f = follows();
  let failed;
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: f.env, onPermission: reject,
      messages: [putRaw('{"trust": "mechanic",'), () => f.reached("follow-unreadable", 1),
        { type: "permission_mode", mode: "permission" }, (ctx) => { failed = ackOf(ctx, "permission_mode"); },
        putNow({ trust: "mechanic", permissionMode: "yolo", rev: "R" }), () => f.done("R"), write] });
    assert.deepEqual([failed.ok, failed.mode], [false, "permission"]);
    assert.match(failed.message, /not saved/);
    assert.equal(cards(run), 1);
    assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }]);
    assert.ok(!settingsEvents(run).some((e) => e.permissionMode === "yolo"));
  } finally { f.stop(); }
});

// #279 O6: a level the local file set stays when the file stops setting it.
const sharedLoose = { ".config/omarchy/nixi-shared.json": JSON.stringify({ trust: "mechanic", permissionMode: "yolo" }) };
const kept = (run) => run.events.filter((e) => e.type === "notice" && /stopped setting/.test(e.text));

test("removing the trust key, then the file, does not loosen a running Guide conversation (#279 O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: sharedLoose, settings: { trust: "guide", fontScale: 1.4 }, env: f.env, onPermission: reject,
      messages: [putNow({ fontScale: 1.4, rev: "K" }), () => f.done("K"), write,
        async ({ home }) => { const n = f.count("follow-done"); rmSync(file(home)); await f.reached("follow-done", n + 1); }, write] });
    assert.equal(run.events.find((e) => e.type === "ready").trust, "guide");
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }, { outcome: "cancelled" }]);
    assert.equal(settingsEvents(run).length, 0);
    assert.equal(kept(run).length, 1, "said once");
    assert.match(kept(run)[0].text, /stays at Guide.*new conversation/);
  } finally { f.stop(); }
});

test("removing the permission-mode key does not switch a running conversation to YOLO (#279 O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: sharedLoose, settings: { trust: "mechanic", permissionMode: "permission" }, env: f.env,
      onPermission: reject, messages: [putNow({ trust: "mechanic", rev: "K" }), () => f.done("K"), write] });
    assert.equal(cards(run), 1);
    assert.equal(settingsEvents(run).length, 0);
    assert.equal(kept(run).length, 1);
  } finally { f.stop(); }
});

test("a file that stops setting trust still tightens to a stricter shared level (#279 O6)", async () => {
  const run = await runBridge({ files: { ".config/omarchy/nixi-shared.json": JSON.stringify({ trust: "guide" }) },
    settings: { trust: "mechanic" }, onPermission: reject, messages: [put({ fontScale: 1.4 }, { trust: "guide" }), write] });
  assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
  assert.equal(kept(run).length, 0);
});

test("a broken start, then a repair without a trust key, stays at Guide; with one, follows it (#279 O4, O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: { ...sharedLoose, ".config/omarchy/nixi.json": "{oops" }, env: f.env, onPermission: reject,
      messages: [putNow({ fontScale: 1.4, rev: "A" }), () => f.done("A"), write,
        put({ trust: "mechanic", permissionMode: "permission" }, { trust: "mechanic" }), write] });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }, { outcome: "selected", optionId: "reject" }]);
    assert.equal(kept(run).length, 1);
  } finally { f.stop(); }
});

// Attack A1, A2: the shared file reads as missing or broken for a moment, as a Home Manager swap does. That
// changed nothing at Guide, and it used to hand the level back to the shared file on its return.
const step = (f, fn) => async (ctx) => { const n = f.count("follow-done"); fn(ctx); await f.reached("follow-done", n + 1); };

test("a kept Guide survives the shared file going away and coming back (#279 O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: sharedLoose, settings: { trust: "guide", permissionMode: "permission" }, env: f.env, onPermission: reject,
      messages: [step(f, ({ home }) => rmSync(file(home))), write,
        step(f, ({ home }) => rmSync(sharedFile(home))),
        step(f, ({ home }) => writeFileSync(sharedFile(home), sharedLoose[".config/omarchy/nixi-shared.json"])), write] });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }, { outcome: "cancelled" }]);
    assert.equal(settingsEvents(run).length, 0);
    assert.equal(kept(run).length, 1, "said once, not again after the swap");
  } finally { f.stop(); }
});

test("a broken start, the file deleted as the notice says, then a broken and repaired shared file: still Guide (#279 O4, O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: { ...sharedLoose, ".config/omarchy/nixi.json": "{oops" }, env: f.env, onPermission: reject,
      messages: [step(f, ({ home }) => rmSync(file(home))), write,
        step(f, ({ home }) => writeFileSync(sharedFile(home), "{bad")),
        step(f, ({ home }) => writeFileSync(sharedFile(home), sharedLoose[".config/omarchy/nixi-shared.json"])), write] });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }, { outcome: "cancelled" }]);
    assert.equal(settingsEvents(run).length, 0);
  } finally { f.stop(); }
});

test("a kept permission mode survives the same swap (#279 O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: sharedLoose, settings: { trust: "mechanic", permissionMode: "permission" }, env: f.env, onPermission: reject,
      messages: [step(f, ({ home }) => writeFileSync(file(home), JSON.stringify({ trust: "mechanic" }))),
        step(f, ({ home }) => writeFileSync(sharedFile(home), JSON.stringify({ trust: "mechanic" }))),
        step(f, ({ home }) => writeFileSync(sharedFile(home), sharedLoose[".config/omarchy/nixi-shared.json"])), write] });
    assert.equal(cards(run), 1);
    assert.equal(settingsEvents(run).length, 0);
    assert.equal(kept(run).length, 1);
  } finally { f.stop(); }
});

test("an editor that saves by delete-then-create gets the notice once (#279 O6)", async () => {
  const f = follows();
  try {
    const save = [step(f, ({ home }) => rmSync(file(home))), step(f, ({ home }) => writeFileSync(file(home), JSON.stringify({ trust: "guide" })))];
    const run = await runBridge({ files: sharedLoose, settings: { trust: "guide" }, env: f.env, onPermission: reject,
      messages: [...save, ...save, ...save, write] });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
    assert.equal(kept(run).length, 1);
    assert.match(kept(run)[0].text, /Set it in the file or type \/mechanic/);
  } finally { f.stop(); }
});

test("a level the shared file gave is followed again after the local key goes (Home Manager only from then on)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: { ".config/omarchy/nixi-shared.json": JSON.stringify({ trust: "guide" }) }, settings: { trust: "mechanic" },
      env: f.env, onPermission: reject,
      messages: [put({ fontScale: 1.4 }, { trust: "guide" }), write,
        ({ home }) => writeFileSync(sharedFile(home), JSON.stringify({ trust: "mechanic" })),
        async (ctx) => ctx.until((e) => e.type === "settings" && e.trust === "mechanic", "follows the shared file up"), write] });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }, { outcome: "selected", optionId: "reject" }]);
    assert.equal(kept(run).length, 0);
  } finally { f.stop(); }
});

// Holds the listed pause points until the test releases them; the others are not armed.
function paused(...points) {
  const dir = mkdtempSync(join(tmpdir(), "nixi-pause-"));
  return {
    env: { NIXI_TEST_PAUSE_DIR: dir, NIXI_TEST_PAUSE_POINTS: points.join() },
    entered: async (tag) => {
      for (const deadline = Date.now() + 10000; !existsSync(join(dir, `${tag}.entered`)); await new Promise((r) => setTimeout(r, 5)))
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${tag}`);
    },
    release: (tag) => writeFileSync(join(dir, `${tag}.release`), ""),
    fail: (tag) => writeFileSync(join(dir, `${tag}.fail`), ""),
    stop: () => rmSync(dir, { recursive: true, force: true }),
  };
}
// ctx.until looks again only when the bridge emits something; the agent's log needs polling.
const agentModes = async (ctx, n) => {
  for (const deadline = Date.now() + 10000; agentLog(ctx.home).filter((e) => e.method === "setSessionMode").length < n; await new Promise((r) => setTimeout(r, 5)))
    if (Date.now() > deadline) throw new Error(`timed out waiting for mode call ${n}`);
};
const ackCount = (ctx, of) => ctx.events.filter((e) => e.type === "ack" && e.of === of).length;
const card = async (ctx) => { ctx.send(write); await ctx.until((e) => e.type === "permission", "card"); };
const answerCard = async (ctx) => {
  ctx.send(reject(ctx.events.find((e) => e.type === "permission")));
  await ctx.until((e) => e.type === "done", "turn end");
};

test("YOLO off while YOLO on is being written: off wins, the waiting card stays, saved or not (#279 O5)", async () => {
  for (const saved of [true, false]) {
    const p = paused("settings-write", "follow-done");
    let off, stillWaiting;
    try {
      const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "permission" }, env: p.env, messages: [card, async (ctx) => {
        ctx.send({ type: "permission_mode", mode: "yolo" });
        await p.entered("settings-write.1");
        ctx.send({ type: "permission_mode", mode: "permission" });
        ctx.send({ type: "always", action: "nothing" });          // answered at once, so the switch before it was received
        await ctx.until((e) => e.type === "notice" && /Unknown \/always/.test(e.text), "the second switch was received");
        p.release("settings-write.1");
        await p.entered("settings-write.2");
        p[saved ? "release" : "fail"]("settings-write.2");
        await ctx.until(() => ackCount(ctx, "permission_mode") === 2, "both acks");
        off = ackOf(ctx, "permission_mode");
        await p.entered("follow-done.1");                         // the file, YOLO when the write failed, has been followed
        p.release("follow-done.1");
        stillWaiting = outcomes({ agent: agentLog(ctx.home) }).length === 0;
      }, answerCard] });
      assert.deepEqual([off.ok, off.mode], [saved, "permission"]);
      assert.ok(stillWaiting, "the card was not answered by the overtaken YOLO");
      assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }]);
      assert.ok(!run.events.some((e) => e.type === "ack" && e.of === "permission_mode" && e.mode === "yolo"));
      assert.ok(!settingsEvents(run).some((e) => e.permissionMode === "yolo"), "the hold outlives the file");
    } finally { p.stop(); }
  }
});

test("Guide while Mechanic is being written: Guide wins, saved or not (#279 O5)", async () => {
  for (const saved of [true, false]) {
    const p = paused("settings-write", "follow-done");
    let acks;
    try {
      const run = await runBridge({ settings: { trust: "guide" }, env: p.env, messages: [async (ctx) => {
        ctx.send({ type: "trust", trust: "mechanic" });
        await p.entered("settings-write.1");
        ctx.send({ type: "trust", trust: "guide" });
        await agentModes(ctx, 3);                                  // the mode of the second switch
        p.release("settings-write.1");
        await p.entered("settings-write.2");
        p[saved ? "release" : "fail"]("settings-write.2");
        await ctx.until(() => ackCount(ctx, "trust") === 2, "both acks");
        acks = ctx.events.filter((e) => e.type === "ack" && e.of === "trust");
        await p.entered("follow-done.1");
        p.release("follow-done.1");
      }, write] });
      assert.deepEqual(acks.map((e) => e.trust), ["guide", "guide"]);
      assert.equal(acks[1].ok, saved);
      assert.equal(run.settingsAfter.trust, saved ? "guide" : "mechanic");
      assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
      assert.ok(!settingsEvents(run).some((e) => e.trust === "mechanic"));
    } finally { p.stop(); }
  }
});

test("a file rewritten during the first read is followed, not lost (#279 S2)", async () => {
  const p = paused("start-read");
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: p.env,
      prepare: (home) => { (async () => {
        await p.entered("start-read.1");                             // the old text has been read
        putNow({ trust: "guide", permissionMode: "permission" })({ home });
        await new Promise((r) => setTimeout(r, 400));                // the follow comes due before the start applies its read
        p.release("start-read.1");
      })(); },
      messages: [async (ctx) => ctx.until((e) => e.type === "ready" && e.trust === "guide" || e.type === "settings" && e.trust === "guide", "Guide"), write],
      onPermission: reject });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
  } finally { p.stop(); }
});

test("a FIFO in place of the file during a conversation does not freeze the bridge (#279 S1)", async () => {
  const f = follows();
  let switched;
  try {
    const run = await runBridge({ settings: { trust: "mechanic" }, env: f.env, onPermission: reject,
      messages: [({ home }) => { rmSync(file(home)); execFileSync("mkfifo", [file(home)]); }, () => f.reached("follow-unreadable", 1), write,
        { type: "trust", trust: "guide" }, (ctx) => { switched = ackOf(ctx, "trust"); }, write,
        ({ home }) => rmSync(file(home))] });
    assert.deepEqual([switched.ok, switched.trust], [false, "guide"]);
    assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }, { outcome: "cancelled" }]);
  } finally { f.stop(); }
});

test("Codex at Mechanic asked for Guide stays there and says so (#279 S5)", async () => {
  const run = await runBridge({ settings: { trust: "mechanic" }, env: { NIXI_AGENT: "codex" }, onPermission: reject,
    messages: [{ type: "trust", trust: "guide" }, write] });
  const ack = run.events.find((e) => e.type === "ack" && e.of === "trust");
  assert.deepEqual([ack.ok, ack.trust], [false, "mechanic"]);
  assert.match(ack.message, /Could not change trust level/);
  assert.equal(cards(run), 1);
});

test("a default Guide after the file is deleted is not loosened by a shared file that appears later (#279 O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: f.env, onPermission: reject,
      messages: [step(f, ({ home }) => rmSync(file(home))),
        step(f, ({ home }) => writeFileSync(sharedFile(home), sharedLoose[".config/omarchy/nixi-shared.json"])), write] });
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
    assert.equal(kept(run).length, 1);
  } finally { f.stop(); }
});

test("a level set in the file during the conversation is kept when the key goes again (#279 O6)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ files: sharedLoose, settings: {}, env: f.env, onPermission: reject,
      messages: [put({ trust: "guide", permissionMode: "permission" }, { trust: "guide", permissionMode: "permission" }),
        putNow({ rev: "K" }), () => f.done("K"), write] });
    assert.equal(run.events.find((e) => e.type === "ready").trust, "mechanic");
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
    assert.equal(settingsEvents(run).length, 1);
    assert.equal(kept(run).length, 1);
  } finally { f.stop(); }
});

test("a saved switch counts as set locally before its own write has been followed (#279 S6)", async () => {
  for (const [message, expected] of [[{ type: "trust", trust: "guide" }, { outcome: "cancelled" }],
    [{ type: "permission_mode", mode: "permission" }, { outcome: "selected", optionId: "reject" }]]) {
    const f = follows();
    try {
      // The key goes right after the ack, inside the follow's 150 ms wait.
      const run = await runBridge({ files: sharedLoose, settings: {}, env: f.env, onPermission: reject,
        messages: [message, putNow({ rev: "K" }), () => f.done("K"), write] });
      assert.deepEqual(outcomes(run), [expected]);
      assert.equal(settingsEvents(run).length, 0);
    } finally { f.stop(); }
  }
});

test("an overtaken trust switch the agent answers last does not write its older choice (#279 S5)", async () => {
  for (const [older, newer, slow] of [["mechanic", "guide", "default"], ["guide", "mechanic", "plan"]]) {
    const f = follows();
    try {
      const run = await runBridge({ settings: { trust: newer }, onPermission: reject,
        env: { FAKE_AGENT_SLOW_MODE: "400", FAKE_AGENT_SLOW_MODE_ID: slow, ...f.env }, messages: [async (ctx) => {
          ctx.send({ type: "trust", trust: older });
          ctx.send({ type: "trust", trust: newer });
          await ctx.until(() => ackCount(ctx, "trust") === 2, "both acks");
          await f.reached("follow-done", 1);
        }, write] });
      assert.equal(run.settingsAfter.trust, newer);
      // The agent gets one switch at a time (M3), so an older /guide is answered before /mechanic applies.
      assert.deepEqual(run.events.filter((e) => e.type === "ack" && e.of === "trust").map((e) => e.trust), ["guide", newer]);
      assert.equal(settingsEvents(run).length, 0);
      assert.equal(cards(run), newer === "guide" ? 0 : 1);
    } finally { f.stop(); }
  }
});

test("a /guide overtaken by a /mechanic that cannot be saved is still saved (#279 S5)", async () => {
  const p = paused("settings-write");
  try {
    p.release("settings-write.1");
    p.fail("settings-write.2");
    const run = await runBridge({ settings: { trust: "mechanic" }, env: { FAKE_AGENT_SLOW_MODE: "200", ...p.env }, messages: [async (ctx) => {
      ctx.send({ type: "trust", trust: "guide" });
      ctx.send({ type: "trust", trust: "mechanic" });
      await ctx.until(() => ackCount(ctx, "trust") === 2, "both acks");
    }, write] });
    assert.deepEqual(run.events.filter((e) => e.type === "ack" && e.of === "trust").map((e) => [e.ok, e.trust]), [[true, "guide"], [false, "guide"]]);
    assert.equal(run.settingsAfter.trust, "guide");
    assert.deepEqual(outcomes(run), [{ outcome: "cancelled" }]);
  } finally { p.stop(); }
});

test("a saved YOLO-on lifts the hold of an unsaved YOLO-off (#279 S5)", async () => {
  const f = follows();
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: f.env, onPermission: reject,
      messages: [putRaw("{"), () => f.reached("follow-unreadable", 1), { type: "permission_mode", mode: "permission" },
        putNow({ trust: "mechanic", permissionMode: "yolo", rev: "R" }), () => f.done("R"), write,
        step(f, (ctx) => ctx.send({ type: "permission_mode", mode: "yolo" })), write] });
    assert.deepEqual(run.events.filter((e) => e.type === "ack" && e.of === "permission_mode").map((e) => [e.ok, e.mode]), [[false, "permission"], [true, "yolo"]]);
    assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }, { outcome: "selected", optionId: "allow" }]);
  } finally { f.stop(); }
});

test("an older YOLO-off that is saved does not end the hold of a newer one that is not (#279 S5)", async () => {
  const p = paused("settings-write", "follow-done");
  try {
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "yolo" }, env: p.env, onPermission: reject, messages: [async (ctx) => {
      for (const mode of ["permission", "yolo", "permission"]) ctx.send({ type: "permission_mode", mode });
      ctx.send({ type: "always", action: "nothing" });            // answered at once, so all three were received
      await ctx.until((e) => e.type === "notice" && /Unknown \/always/.test(e.text), "the switches were received");
      p.release("settings-write.1");
      p.release("settings-write.2");
      p.fail("settings-write.3");
      await ctx.until(() => ackCount(ctx, "permission_mode") === 3, "three acks");
      await p.entered("follow-done.1");                           // the file says YOLO and has been followed
      p.release("follow-done.1");
    }, write] });
    assert.equal(run.settingsAfter.permissionMode, "yolo");
    assert.equal(ackOf(run, "permission_mode").ok, false);
    assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }]);
  } finally { p.stop(); }
});

test("YOLO overtaken by /guide whose take-back cannot be saved does not return with /mechanic (#279 O5)", async () => {
  const p = paused("settings-write", "follow-done");
  try {
    for (const n of [1, 2, 3, 4, 5]) p.release(`follow-done.${n}`);   // only counted here, never held
    const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "permission" }, env: p.env, onPermission: reject, messages: [async (ctx) => {
      ctx.send({ type: "permission_mode", mode: "yolo" });
      await p.entered("settings-write.1");
      ctx.send({ type: "trust", trust: "guide" });
      await agentModes(ctx, 2);                                   // the mode of /guide
      // /guide queues its write once the agent's answer is back, before the take-back does.
      await new Promise((r) => setTimeout(r, 100));
      p.release("settings-write.1");
      p.release("settings-write.2");
      p.fail("settings-write.3");
      await ctx.until(() => ackCount(ctx, "permission_mode") === 1 && ackCount(ctx, "trust") === 1, "both acks");
      await p.entered("follow-done.1");
      p.release("settings-write.4");
      ctx.send({ type: "trust", trust: "mechanic" });
      await ctx.until(() => ackCount(ctx, "trust") === 2, "the /mechanic ack");
      await p.entered("follow-done.2");
    }, write] });
    assert.deepEqual(run.settingsAfter, { trust: "mechanic", permissionMode: "yolo" });
    assert.deepEqual(outcomes(run), [{ outcome: "selected", optionId: "reject" }]);
    assert.ok(!settingsEvents(run).some((e) => e.permissionMode === "yolo"));
  } finally { p.stop(); }
});

test("a settings folder that cannot be watched is said, and starts at Guide (#279 S2)", async () => {
  const run = await runBridge({ files: { ".config/omarchy": "not a folder" } });
  assert.equal(run.events.find((e) => e.type === "ready").trust, "guide");
  assert.equal(run.events.filter((e) => e.type === "diagnostic" && /^Not following /.test(e.text)).length, 1);
});

test("YOLO in the file emits permission_end only for cards the bridge answered, not secret paths (#279)", async () => {
  const secretCall = { toolCallId: "sec1", title: "Read ~/.ssh/id_rsa", kind: "read", rawInput: { file_path: "~/.ssh/id_rsa" } };
  const plainCall = { toolCallId: "pln1", title: "Write ~/probe", kind: "edit" };
  let secretCard, plainCard;
  const run = await runBridge({ settings: { trust: "mechanic", permissionMode: "permission" }, messages: [async (ctx) => {
    ctx.send({ type: "prompt", text: "PLEASE_TOOL " + JSON.stringify([secretCall, plainCall]) });
    await ctx.until(() => ctx.events.filter((e) => e.type === "permission").length === 2, "both cards");
    secretCard = ctx.events.find((e) => e.type === "permission" && e.toolCallId === "sec1");
    plainCard = ctx.events.find((e) => e.type === "permission" && e.toolCallId === "pln1");
    await put({ trust: "mechanic", permissionMode: "yolo" }, { trust: "mechanic", permissionMode: "yolo" })(ctx);
    await ctx.until((e) => e.type === "permission_end" && e.id === plainCard.id, "permission_end for plain card");
    // Secret card is still waiting; answer it now so the turn finishes.
    ctx.send({ type: "permission", id: secretCard.id, optionId: "reject" });
    await ctx.until((e) => e.type === "done" || e.type === "error", "turn end");
  }] });
  const ended = run.events.filter((e) => e.type === "permission_end").map((e) => e.id);
  assert.deepEqual(ended, [plainCard.id]);
});
