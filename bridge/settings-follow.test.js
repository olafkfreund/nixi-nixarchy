// #146: every bridge follows nixi.json while it runs, so a switch made in one client (the card) reaches
// another (the companion) without a restart. The file is written mid-run, as another client would.
import { test } from "node:test";
import assert from "node:assert/strict";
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
