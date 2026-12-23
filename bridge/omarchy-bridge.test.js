// #249: Omarchy through the bridge's permission path: the shell side door, revocation on a
// switch-off, and the race tests. Race tests wait only on explicit barriers (pause-point
// files and bridge events); a barrier that does not arrive within 5 s fails the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runBridge } from "./testing/run-bridge.js";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";

const tree = makeFakeOmarchy(mkdtempSync(join(tmpdir(), "nixi-249-bridge-tree-")));
const settingsFile = home => join(home, ".config/omarchy/nixi.json");
const sharedFile = home => join(home, ".config/omarchy/nixi-shared.json");
const readSettings = home => JSON.parse(readFileSync(settingsFile(home), "utf8"));
const isEnd = e => e.type === "done" || e.type === "error";

let ids = 0;
const mcp = (tool = "agent_browser_open") => {
  const toolName = `mcp__omarchy__${tool}`;
  return { toolCallId: `o${++ids}`, title: toolName, kind: "other", _meta: { claudeCode: { toolName } }, rawInput: { url: "example.com" } };
};
const shell = command => ({ toolCallId: `s${++ids}`, title: "Bash", kind: "execute", rawInput: { command } });
const prompt = calls => ({ type: "prompt", text: "PLEASE_TOOL " + JSON.stringify(calls) });

function outcomes(home) {
  const log = join(home, "agent.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l))
    .filter(e => e.method === "permissionOutcome" && e.toolCallId) : [];
}
const outcomeOf = (home, id) => {
  const entry = outcomes(home).find(e => e.toolCallId === id);
  return entry?.outcome?.outcome === "selected" ? entry.outcome.optionId : entry?.outcome?.outcome;
};

// One request and how it ended: "allow", "reject", "cancelled", or "card" (a card was shown;
// it is then rejected so the turn ends).
async function request(ctx, toolCall) {
  const turn = ctx.events.filter(isEnd).length + 1;
  ctx.send(prompt(toolCall));
  const card = () => ctx.events.find(e => e.type === "permission" && e.toolCallId === toolCall.toolCallId);
  await ctx.until(() => card() || ctx.events.filter(isEnd).length >= turn, `decision on ${toolCall.toolCallId}`);
  if (card() && ctx.events.filter(isEnd).length < turn) {
    ctx.send({ type: "permission", id: card().id, optionId: "reject" });
    await ctx.until(() => ctx.events.filter(isEnd).length >= turn, "turn end after card");
    return "card";
  }
  return outcomeOf(ctx.home, toolCall.toolCallId);
}

const acks = (ctx, of = "desktopAgents") => ctx.events.filter(e => e.type === "ack" && e.of === of);
async function nextAck(ctx, count, of = "desktopAgents") {
  await ctx.until(() => acks(ctx, of).length >= count, `${of} ack ${count}`);
  return acks(ctx, of)[count - 1];
}
const omarchySettings = (events, from = 0) =>
  events.slice(from).filter(e => e.type === "settings" && e.desktopAgents?.enabled?.includes("omarchy"));

// Pause points: a barrier on <dir>/<tag>.entered, released or failed by writing a file.
async function barrier(dir, tag) {
  const path = join(dir, `${tag}.entered`);
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    if (existsSync(path)) return readFileSync(path, "utf8");
    await sleep(10);
  }
  throw new Error(`barrier ${tag} timed out`);
}
const release = (dir, tag) => writeFileSync(join(dir, `${tag}.release`), "");
const fail = (dir, tag) => writeFileSync(join(dir, `${tag}.fail`), "");
const occurrences = (dir, name) => readdirSync(dir).map(f => new RegExp(`^${name}\\.(\\d+)\\.entered$`).exec(f))
  .filter(Boolean).map(m => Number(m[1]));
// Releases every occurrence of the named points that the test does not hold itself.
function autoRelease(dir, names, held) {
  let stopped = false;
  (async () => {
    while (!stopped) {
      for (const name of names) for (const n of occurrences(dir, name)) {
        const tag = `${name}.${n}`;
        if (!held.has(tag) && !existsSync(join(dir, `${tag}.release`))) release(dir, tag);
      }
      await sleep(10);
    }
  })();
  return () => { stopped = true; };
}
// A follow that read rev R after the watermark: the first later follow-done occurrence whose content has it.
async function followRead(dir, watermark, rev) {
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    for (const n of occurrences(dir, "follow-done").filter(n => n > watermark).sort((a, b) => a - b)) {
      const text = readFileSync(join(dir, `follow-done.${n}.entered`), "utf8");
      if (text && JSON.parse(text).rev === rev) return n;
    }
    await sleep(10);
  }
  throw new Error(`no follow read rev ${rev} after ${watermark}`);
}
const watermark = dir => Math.max(0, ...occurrences(dir, "follow-done"));
const noPauseTimeouts = events =>
  assert.deepEqual(events.filter(e => e.type === "diagnostic" && /test pause .* timed out/.test(e.text)), []);

function bridge({ mode = "permission", desktopAgents = ["omarchy"], points = [], env = {}, messages }) {
  const pauseDir = points.length ? mkdtempSync(join(tmpdir(), "nixi-249-pause-")) : null;
  return {
    pauseDir,
    run: runBridge({
      env: { NIXI_OMARCHY_AGENT_PATH: tree, ...(pauseDir ? { NIXI_TEST_PAUSE_DIR: pauseDir, NIXI_TEST_PAUSE_POINTS: points.join(",") } : {}), ...env },
      settings: { trust: "mechanic", permissionMode: mode, desktopAgents, rev: "A" },
      messages,
    }),
  };
}

test("in YOLO, an Omarchy shell command gets a click card and is not auto-allowed", async () => {
  await bridge({ mode: "yolo", messages: [async ctx => {
    const call = shell("omarchy agent computer windows");
    assert.equal(await request(ctx, call), "card");
    assert.equal(ctx.events.find(e => e.toolCallId === call.toolCallId && e.type === "permission").confirm, "click");
  }] }).run;
});

for (const mode of ["permission", "yolo"]) {
  test(`screen verbs are refused with no card (${mode})`, async () => {
    await bridge({ mode, messages: [async ctx => {
      for (const command of ["omarchy agent computer windows --foreground", 'omarchy agent computer borrow "x"']) {
        const call = shell(command);
        assert.equal(await request(ctx, call), "reject", command);
      }
      assert.equal(ctx.events.filter(e => e.type === "permission").length, 0);
      assert.ok(ctx.events.some(e => e.type === "status" && /A4/.test(e.text)));
    }] }).run;
  });
}

test("after a switch-off mid-session, new shell and MCP requests are refused", async () => {
  await bridge({ messages: [async ctx => {
    ctx.send({ type: "desktopAgents", enabled: [] });
    assert.equal((await nextAck(ctx, 1)).ok, true);
    assert.equal(await request(ctx, shell("omarchy agent computer windows")), "reject");
    assert.equal(await request(ctx, mcp()), "reject");
    assert.equal(ctx.events.filter(e => e.type === "permission").length, 0);
  }] }).run;
});

test("a card answered allow after a hand edit, before the follow publishes it, is refused", async () => {
  await bridge({ messages: [async ctx => {
    const call = shell("omarchy agent computer windows");
    ctx.send(prompt(call));
    const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    writeFileSync(settingsFile(ctx.home), JSON.stringify({ trust: "mechanic", desktopAgents: [], rev: "B" }));
    ctx.send({ type: "permission", id: card.id, optionId: "allow" });
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
    // The answer's own check refused it, before any settings event from the file follow.
    const refused = ctx.events.findIndex(e => e.type === "status" && e.text === "Omarchy is switched off");
    const followed = ctx.events.findIndex(e => e.type === "settings" && e.source === "file");
    assert.ok(refused >= 0 && (followed < 0 || refused < followed), JSON.stringify({ refused, followed }));
  }] }).run;
});

for (const command of ["echo x > ~/.config/omarchy/nixi.json", "echo x > ~/.config/omarchy/nixi-shared.json"]) {
  test(`YOLO gives a click card for ${command}`, async () => {
    await bridge({ mode: "yolo", messages: [async ctx => {
      const call = shell(command);
      assert.equal(await request(ctx, call), "card");
      assert.equal(ctx.events.find(e => e.toolCallId === call.toolCallId && e.type === "permission").confirm, "click");
    }] }).run;
  });
}

for (const how of ["message", "file"]) {
  test(`pending shell and MCP cards are rejected by a switch-off (${how})`, async () => {
    await bridge({ messages: [async ctx => {
      const calls = [shell("omarchy agent computer windows"), mcp()];
      ctx.send(prompt(calls));
      await ctx.until(() => ctx.events.filter(e => e.type === "permission").length >= 2, "two cards");
      if (how === "message") ctx.send({ type: "desktopAgents", enabled: [] });
      else writeFileSync(settingsFile(ctx.home), JSON.stringify({ trust: "mechanic", desktopAgents: [], rev: "B" }));
      await ctx.until(isEnd, "turn end");
      for (const call of calls) assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject", call.toolCallId);
    }] }).run;
  });
}

test("a pending MCP card, a switch-off, then YOLO: it is not released", async () => {
  await bridge({ messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    ctx.send({ type: "desktopAgents", enabled: [] });
    await nextAck(ctx, 1);
    ctx.send({ type: "permission_mode", mode: "yolo" });
    await nextAck(ctx, 1, "permission_mode");
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
  }] }).run;
});

test("allow_always on an Omarchy MCP card reaches the agent as allow_once", async () => {
  await bridge({ env: { FAKE_AGENT_OPTIONS: "always" }, messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    assert.ok(card.options.some(o => o.kind === "allow_always"));
    ctx.send({ type: "permission", id: card.id, optionId: "allow-all" });
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "allow");
  }] }).run;
});

test("an Omarchy shell decision is audited as {kind, verb} with no payload", async () => {
  let log;
  await bridge({ messages: [async ctx => {
    for (const optionId of ["allow", "reject"]) {
      const call = shell('omarchy agent browser press "SENTINEL-249-PAYLOAD"');
      const turn = ctx.events.filter(isEnd).length + 1;
      ctx.send(prompt(call));
      const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
      ctx.send({ type: "permission", id: card.id, optionId });
      await ctx.until(() => ctx.events.filter(isEnd).length >= turn, "turn end");
    }
    log = readFileSync(join(ctx.home, ".local/share/nixi/sends.log"), "utf8");
  }] }).run;
  const lines = log.trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(lines.map(({ kind, verb, decision }) => ({ kind, verb, decision })),
    [{ kind: "omarchy", verb: "press", decision: "allow" }, { kind: "omarchy", verb: "press", decision: "deny" }]);
  assert.ok(lines.every(l => !("text" in l)));
  assert.ok(!log.includes("SENTINEL"));
});

// ---- Race tests: explicit barriers only.

test("paused decision, auto-allow path: a switch-off during the pause refuses", async () => {
  const b = bridge({ mode: "yolo", points: ["decision"], messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    await barrier(b.pauseDir, "decision.1");
    ctx.send({ type: "desktopAgents", enabled: [] });
    assert.equal((await nextAck(ctx, 1)).ok, true);
    release(b.pauseDir, "decision.1");
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
    noPauseTimeouts(ctx.events);
  }] });
  await b.run;
});

test("paused decision, card path: no card, refused", async () => {
  const b = bridge({ mode: "yolo", points: ["decision"], messages: [async ctx => {
    const call = shell("omarchy agent computer windows");
    ctx.send(prompt(call));
    await barrier(b.pauseDir, "decision.1");
    ctx.send({ type: "desktopAgents", enabled: [] });
    assert.equal((await nextAck(ctx, 1)).ok, true);
    release(b.pauseDir, "decision.1");
    await ctx.until(isEnd, "turn end");
    assert.equal(ctx.events.filter(e => e.type === "permission").length, 0);
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
    noPauseTimeouts(ctx.events);
  }] });
  await b.run;
});

test("held write: narrowing applies on receipt, before the file changes", async () => {
  const b = bridge({ mode: "yolo", points: ["settings-write"], messages: [async ctx => {
    ctx.send({ type: "desktopAgents", enabled: [] });
    await barrier(b.pauseDir, "settings-write.1");
    assert.deepEqual(readSettings(ctx.home).desktopAgents, ["omarchy"]);
    assert.equal(await request(ctx, mcp()), "reject");
    release(b.pauseDir, "settings-write.1");
    assert.equal((await nextAck(ctx, 1)).ok, true);
    assert.deepEqual(readSettings(ctx.home).desktopAgents, []);
    noPauseTimeouts(ctx.events);
  }] });
  await b.run;
});

test("overlapping messages: the older write cannot republish on", async () => {
  const b = bridge({ mode: "yolo", points: ["settings-write", "desktop-received"], messages: [async ctx => {
    ctx.send({ type: "desktopAgents", enabled: ["omarchy"] });
    await barrier(b.pauseDir, "settings-write.1");
    ctx.send({ type: "desktopAgents", enabled: [] });
    await barrier(b.pauseDir, "desktop-received.2");
    const from = ctx.events.length;
    assert.equal(await request(ctx, mcp()), "reject");
    release(b.pauseDir, "settings-write.1");
    const first = await nextAck(ctx, 1);
    assert.equal(first.ok, true);
    // The stale ack reports memory, already narrowed on receipt: never on.
    assert.deepEqual(first.desktopAgents.enabled, []);
    assert.deepEqual(readSettings(ctx.home).desktopAgents, [], "the stale write carried the ceiling");
    assert.equal(await request(ctx, mcp()), "reject");
    assert.deepEqual(omarchySettings(ctx.events, from), []);
    await barrier(b.pauseDir, "settings-write.2");
    release(b.pauseDir, "settings-write.2");
    assert.equal((await nextAck(ctx, 2)).ok, true);
    const ackAt = ctx.events.indexOf(acks(ctx)[1]);
    await ctx.until(e => e.type === "settings" && ctx.events.indexOf(e) > ackAt, "settings after the second ack");
    const settings = ctx.events.slice(from).filter(e => e.type === "settings");
    assert.equal(settings.length, 1, JSON.stringify(settings));
    assert.deepEqual(settings[0].desktopAgents.enabled, []);
    assert.deepEqual(readSettings(ctx.home).desktopAgents, []);
    noPauseTimeouts(ctx.events);
  }] });
  await b.run;
});

test("a failed switch-off holds through follows, other writes and hand edits", async () => {
  const held = new Set(["settings-rename.1", "settings-write.2"]);
  const b = bridge({ points: ["settings-rename", "settings-write", "follow-done", "desktop-received"], messages: [async ctx => {
    const dir = b.pauseDir;
    const stop = autoRelease(dir, ["follow-done", "settings-write", "settings-rename"], held);
    try {
      // 1. Write 1 serializes "on"; the switch-off arrives; write 1 lands on.
      ctx.send({ type: "desktopAgents", enabled: ["omarchy"] });
      await barrier(dir, "settings-rename.1");
      ctx.send({ type: "desktopAgents", enabled: [] });
      await barrier(dir, "desktop-received.2");
      release(dir, "settings-rename.1");
      assert.equal((await nextAck(ctx, 1)).ok, true);
      assert.deepEqual(readSettings(ctx.home).desktopAgents, ["omarchy"], "in flight (S8)");
      // 2. The switch-off's write fails.
      await barrier(dir, "settings-write.2");
      fail(dir, "settings-write.2");
      assert.equal((await nextAck(ctx, 2)).ok, false);
      assert.deepEqual(readSettings(ctx.home).desktopAgents, ["omarchy"]);
      // 3. A follow of the unchanged file (rev A) cannot turn it back on.
      let mark = watermark(dir);
      writeFileSync(sharedFile(ctx.home), "{}");
      await followRead(dir, mark, "A");
      assert.equal(await request(ctx, mcp()), "reject");
      assert.deepEqual(omarchySettings(ctx.events), []);
      // 4. Another bridge write carries the ceiling by default.
      ctx.send({ type: "permission_mode", mode: "yolo" });
      assert.equal((await nextAck(ctx, 1, "permission_mode")).ok, true);
      assert.deepEqual(readSettings(ctx.home).desktopAgents, []);
      assert.equal(await request(ctx, mcp()), "reject");
      // 5. Hand edits cannot raise it: a newer mtime, and the same mtime as an "off" edit.
      const edit = (desktopAgents, rev) => writeFileSync(settingsFile(ctx.home),
        JSON.stringify({ trust: "mechanic", permissionMode: "yolo", desktopAgents, rev }));
      mark = watermark(dir);
      edit(["omarchy"], "B");
      const later = new Date(Date.now() + 10000);
      utimesSync(settingsFile(ctx.home), later, later);
      await followRead(dir, mark, "B");
      assert.equal(await request(ctx, mcp()), "reject");
      mark = watermark(dir);
      edit([], "C");
      const m = statSync(settingsFile(ctx.home)).mtime;
      await followRead(dir, mark, "C");
      mark = watermark(dir);
      edit(["omarchy"], "D");
      utimesSync(settingsFile(ctx.home), m, m);
      assert.equal(statSync(settingsFile(ctx.home)).mtimeMs, m.getTime());
      await followRead(dir, mark, "D");
      assert.equal(await request(ctx, mcp()), "reject");
      assert.deepEqual(omarchySettings(ctx.events), []);
      // 6. A newer Settings message whose write succeeds lifts it.
      ctx.send({ type: "desktopAgents", enabled: ["omarchy"] });
      assert.equal((await nextAck(ctx, 3)).ok, true);
      await ctx.until(e => omarchySettings([e]).length > 0, "settings with omarchy");
      assert.equal(await request(ctx, mcp()), "allow");
      noPauseTimeouts(ctx.events);
    } finally { stop(); }
  }] });
  await b.run;
});

test("initially off: an on whose write lands, then a failed off, stays off", async () => {
  const held = new Set(["settings-rename.1", "settings-rename.2"]);
  const b = bridge({ mode: "yolo", desktopAgents: [], points: ["settings-rename", "follow-done", "desktop-received"],
    messages: [async ctx => {
      const dir = b.pauseDir;
      const stop = autoRelease(dir, ["follow-done", "settings-rename"], held);
      try {
        ctx.send({ type: "desktopAgents", enabled: ["omarchy"] });
        await barrier(dir, "settings-rename.1");
        ctx.send({ type: "desktopAgents", enabled: [] });
        await barrier(dir, "desktop-received.2");
        release(dir, "settings-rename.1");
        assert.equal((await nextAck(ctx, 1)).ok, true);
        await barrier(dir, "settings-rename.2");
        fail(dir, "settings-rename.2");
        assert.equal((await nextAck(ctx, 2)).ok, false);
        assert.deepEqual(readSettings(ctx.home).desktopAgents, ["omarchy"]);
        assert.deepEqual(readdirSync(join(ctx.home, ".config/omarchy")).filter(f => f.includes(".tmp-")), [], "temp file removed");
        const mark = watermark(dir);
        writeFileSync(sharedFile(ctx.home), "{}");
        await followRead(dir, mark, "A");
        assert.equal(await request(ctx, mcp()), "reject");
        assert.deepEqual(omarchySettings(ctx.events), []);
        noPauseTimeouts(ctx.events);
      } finally { stop(); }
    }] });
  await b.run;
});

test("two failed switch-offs: still off", async () => {
  const held = new Set(["settings-write.1", "settings-write.2"]);
  const b = bridge({ mode: "yolo", points: ["settings-write", "follow-done", "desktop-received"], messages: [async ctx => {
    const dir = b.pauseDir;
    const stop = autoRelease(dir, ["follow-done", "settings-write"], held);
    try {
      ctx.send({ type: "desktopAgents", enabled: [] });
      await barrier(dir, "settings-write.1");
      ctx.send({ type: "desktopAgents", enabled: [] });
      await barrier(dir, "desktop-received.2");
      fail(dir, "settings-write.1");
      assert.equal((await nextAck(ctx, 1)).ok, false);
      await barrier(dir, "settings-write.2");
      fail(dir, "settings-write.2");
      assert.equal((await nextAck(ctx, 2)).ok, false);
      assert.deepEqual(readSettings(ctx.home).desktopAgents, ["omarchy"]);
      const mark = watermark(dir);
      writeFileSync(sharedFile(ctx.home), "{}");
      await followRead(dir, mark, readSettings(ctx.home).rev);
      assert.equal(await request(ctx, mcp()), "reject");
      assert.deepEqual(omarchySettings(ctx.events), []);
      noPauseTimeouts(ctx.events);
    } finally { stop(); }
  }] });
  await b.run;
});

// ---- Marking the backend (display metadata only).
for (const [kind, id, desktopAgent] of [["DESKTOP", "d2", "ai-mirror"], ["DESKTOP_OMARCHY", "d9", "omarchy"]]) {
  test(`a named first update and an unnamed completed one carry desktopAgent ${desktopAgent}`, async () => {
    const { events } = await runBridge({ messages: [{ type: "prompt", text: `PLEASE_${kind} now` }] });
    const tools = events.filter(e => e.type === "tool" && e.toolCallId === id);
    assert.deepEqual(tools.map(e => e.status), ["pending", "completed"]);
    assert.deepEqual(tools.map(e => [e.desktop, e.desktopAgent]), [[true, desktopAgent], [true, desktopAgent]]);
  });
}

test("Omarchy's read-only browser tool has no desktop fields", async () => {
  const { events } = await runBridge({ messages: [{ type: "prompt", text: "PLEASE_DESKTOP_OMARCHYREAD now" }] });
  const tools = events.filter(e => e.type === "tool" && e.toolCallId === "d10");
  assert.equal(tools.length, 2);
  assert.ok(tools.every(e => !("desktop" in e) && !("desktopAgent" in e)));
});

// ---- Diff review r1.
test("allow_always with no allow_once on an Omarchy card is never forwarded as a standing yes (F3)", async () => {
  await bridge({ env: { FAKE_AGENT_OPTIONS: "always-only" }, messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    assert.ok(card.options.some(o => o.kind === "allow_always"));
    assert.ok(!card.options.some(o => o.kind === "allow_once"));
    ctx.send({ type: "permission", id: card.id, optionId: "allow-all" });
    await ctx.until(isEnd, "turn end");
    assert.notEqual(outcomeOf(ctx.home, call.toolCallId), "allow-all");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "cancelled");
    // Reported as not run, like the other refusals (r2 F3).
    const status = ctx.events.slice(ctx.events.indexOf(card)).find(e => e.type === "status");
    assert.equal(status?.text, "Tool denied");
  }] }).run;
});

test("an unreadable nixi.json rejects a pending Omarchy card; repairing the file cannot revive it (F4)", async () => {
  await bridge({ messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    writeFileSync(settingsFile(ctx.home), "{broken");
    await ctx.until(e => e.type === "diagnostic" && /is unreadable/.test(e.text), "unreadable diagnostic");
    writeFileSync(settingsFile(ctx.home), JSON.stringify({ trust: "mechanic", desktopAgents: ["omarchy"], rev: "B" }));
    ctx.send({ type: "permission", id: card.id, optionId: "allow" });
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
  }] }).run;
});

// ---- Diff review r2.
test("the unreadable-file sweep rejects on the failed read, even if the file is repaired before the sweep (r2 F2)", async () => {
  const b = bridge({ points: ["follow-unreadable"], messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    writeFileSync(settingsFile(ctx.home), "{broken");
    await barrier(b.pauseDir, "follow-unreadable.1");
    writeFileSync(settingsFile(ctx.home), JSON.stringify({ trust: "mechanic", desktopAgents: ["omarchy"], rev: "B" }));
    release(b.pauseDir, "follow-unreadable.1");
    await ctx.until(e => e.type === "diagnostic" && /is unreadable/.test(e.text), "unreadable diagnostic");
    ctx.send({ type: "permission", id: card.id, optionId: "allow" });
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
    noPauseTimeouts(ctx.events);
  }] });
  await b.run;
});
