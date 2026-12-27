// #249: Omarchy through the bridge's permission path: the shell side door, revocation on a
// switch-off, and the race tests. Race tests wait only on explicit barriers (pause-point
// files and bridge events); a barrier that does not arrive within 5 s fails the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runBridge } from "./testing/run-bridge.js";
import { makeFakeOmarchy } from "./testing/fake-omarchy.js";
import { copyWith } from "./testing/copy-with.js";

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
    const call = shell('omarchy agent computer ask "x"');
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
      assert.ok(ctx.events.some(e => e.type === "status" && e.text === "Omarchy's desktop only through Nixi's tools"));
    }] }).run;
  });
}

test("after a switch-off mid-session, new shell and MCP requests are refused", async () => {
  await bridge({ messages: [async ctx => {
    ctx.send({ type: "desktopAgents", enabled: [] });
    assert.equal((await nextAck(ctx, 1)).ok, true);
    assert.equal(await request(ctx, shell('omarchy agent computer ask "x"')), "reject");
    assert.equal(await request(ctx, mcp()), "reject");
    assert.equal(ctx.events.filter(e => e.type === "permission").length, 0);
  }] }).run;
});

test("a card answered allow after a hand edit, before the follow publishes it, is refused", async () => {
  await bridge({ messages: [async ctx => {
    const call = shell('omarchy agent computer ask "x"');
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
      const calls = [shell('omarchy agent computer ask "x"'), mcp()];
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
    const call = shell('omarchy agent computer ask "x"');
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

// ---- #251: the grant channel through the real bridge. This file plays the adapter: it reads NIXI_GRANT_SOCKET and
// NIXI_GRANT_TOKEN from the fake agent's logged newSession, connects, says hello, then sends run with a toolUseId
// the fake agent reported. Fake launchers only, under the run's temp HOME and private runtime dir.
const lines = path => existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
const resultText = r => (r.content || []).filter(c => c.type === "text").map(c => c.text).join("\n");
const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };
// ctx.until rechecks only on bridge events; files written by others need polling.
async function poll(predicate, label, ms = 10000) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(20)) if (predicate()) return;
  throw new Error(`timed out waiting for ${label}`);
}

function openAdapter(path, token) {
  const socket = connect(path);
  const pending = new Map();
  const seen = [];
  let closed = false;
  socket.on("error", () => {});
  socket.on("close", () => {
    closed = true;
    for (const resolve of pending.values()) resolve({ closed: true, content: [] });
    pending.clear();
  });
  let welcomed;
  const welcome = new Promise(resolve => { welcomed = resolve; });
  const reader = createInterface({ input: socket });
  reader.on("error", () => {});
  reader.on("line", line => {
    const message = JSON.parse(line);
    seen.push(message);
    if (message.op === "welcome") welcomed();
    if (message.op === "result") { pending.get(message.call)?.(message); pending.delete(message.call); }
  });
  socket.on("connect", () => socket.write(JSON.stringify({ op: "hello", token }) + "\n"));
  let calls = 0;
  return {
    socket, seen, welcome, closed: () => closed,
    run(toolUseId, tool, args = {}, call = ++calls) {
      return new Promise(resolve => {
        pending.set(call, resolve);
        socket.write(JSON.stringify({ op: "run", call, toolUseId, tool, args }) + "\n");
      });
    },
    cancel: call => socket.write(JSON.stringify({ op: "cancel", call }) + "\n"),
    // #195: a run line exactly as given, extra fields and all; resolves on its result.
    raw(message) {
      return new Promise(resolve => {
        pending.set(message.call, resolve);
        socket.write(JSON.stringify({ op: "run", ...message }) + "\n");
      });
    },
    close: () => socket.destroy(),
  };
}

// Runs body(ctx, g) inside one bridge with Omarchy on, Mechanic, NIXI_GRANT_CARD=1 unless card is false.
async function withGrants({ mode = "yolo", env = {}, settings = {}, card = true, run = {}, points = [] } = {}, body) {
  const dir = mkdtempSync(join(tmpdir(), "nixi-251-launcher-"));
  const log = join(dir, "launcher.log");
  const adapters = [];
  try {
    return await runBridge({
      env: { NIXI_OMARCHY_AGENT_PATH: tree, NIXI_FAKE_OMARCHY_LOG: log, ...(card ? { NIXI_GRANT_CARD: "1" } : {}),
        ...(points.length ? { NIXI_TEST_PAUSE_DIR: dir, NIXI_TEST_PAUSE_POINTS: points.join(",") } : {}), ...env },
      settings: { trust: "mechanic", permissionMode: mode, desktopAgents: ["omarchy"], rev: "A", ...settings },
      ...run,
      messages: [async ctx => {
        const turns = () => ctx.events.filter(isEnd).length;
        const g = {
          log,
          pauseDir: dir,
          // Launcher runs, without the agent browser's quit that every Stop sends.
          runs: () => lines(log).filter(l => !l.event && l.argv[0] !== "quit"),
          marks: (event, pid) => lines(log).filter(l => l.event === event && (pid === undefined || l.pid === pid)),
          async adapter() {
            const session = lines(join(ctx.home, "agent.log")).find(e => e.method === "newSession");
            const server = session.mcpServers.find(m => m.name === "omarchy");
            const vars = Object.fromEntries(server.env.map(e => [e.name, e.value]));
            const a = openAdapter(vars.NIXI_GRANT_SOCKET, vars.NIXI_GRANT_TOKEN);
            adapters.push(a);
            await a.welcome;
            return a;
          },
          // One whole turn that reports the calls through permission requests; a card, if any, is allowed.
          async report(calls, text = "PLEASE_TOOL ") {
            const target = turns() + 1;
            const ids = new Set([].concat(calls).map(c => c.toolCallId));
            ctx.send({ type: "prompt", text: text + JSON.stringify(calls) });
            const answered = new Set();
            while (turns() < target) {
              for (const card of ctx.events.filter(e => e.type === "permission" && ids.has(e.toolCallId) && !answered.has(e.id))) {
                answered.add(card.id);
                ctx.send({ type: "permission", id: card.id, optionId: "allow" });
              }
              await sleep(10);
            }
          },
          // A turn that stays open: its calls are reported and allowed, and it ends only on cancel or stop.
          async hold(calls) {
            const ids = [].concat(calls).map(c => c.toolCallId);
            ctx.send({ type: "prompt", text: "PLEASE_TOOL_THEN_HOLD " + JSON.stringify(calls) });
            const answered = new Set();
            await poll(() => {
              for (const card of ctx.events.filter(e => e.type === "permission" && ids.includes(e.toolCallId) && !answered.has(e.id))) {
                answered.add(card.id);
                ctx.send({ type: "permission", id: card.id, optionId: "allow" });
              }
              return ids.every(id => outcomes(ctx.home).some(e => e.toolCallId === id));
            }, "held turn's calls answered");
          },
          answered: new Set(),
          async grant(scope, answer = "allow") {
            const request = await ctx.until(e => e.type === "grant_request" && e.scope === scope && !g.answered.has(e.id), `grant_request ${scope}`);
            g.answered.add(request.id);
            ctx.send({ type: "grant", id: request.id, answer });
            return request;
          },
          async stop(id) {
            const started = Date.now();
            ctx.send({ type: "stop", id });
            const ack = await ctx.until(e => e.type === "ack" && e.of === "stop" && e.id === id, `stop ack ${id}`);
            return { ...ack, ms: Date.now() - started };
          },
          async started(promise, count) {
            await poll(() => g.runs().length >= count && g.marks("ready", g.runs()[count - 1].pid).length > 0, `launcher ${count} ready`);
            return g.runs()[count - 1].pid;
          },
        };
        await body(ctx, g);
      }],
    });
  } finally {
    for (const a of adapters) a.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); // a fake child may still be writing
  }
}

test("grant: grant_request names the agent, the grant is sent, then the launcher runs", async () => {
  await withGrants({}, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    await g.report(call);
    const a = await g.adapter();
    const result = a.run(call.toolCallId, "agent_desktop_windows");
    const request = await g.grant("agent-desktop");
    assert.equal(request.agent, "claude");
    const done = await result;
    assert.ok(!done.isError, resultText(done));
    assert.deepEqual(g.runs().map(r => r.argv), [["windows", "--own", "--json"]]);
    assert.ok(ctx.events.some(e => e.type === "grants" && e.agentDesktop === true));
    assert.equal(ctx.events.find(e => e.type === "ready").grants, true);
  });
});

test("grant: a request nobody answers expires and the launcher never runs", async () => {
  await withGrants({ env: { NIXI_GRANT_REQUEST_MS: "300" } }, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    await g.report(call);
    const a = await g.adapter();
    const result = await a.run(call.toolCallId, "agent_desktop_windows");
    assert.equal(result.isError, true);
    assert.ok(ctx.events.some(e => e.type === "grant_request_end"));
    assert.deepEqual(g.runs(), []);
  });
});

test("grant: no grant without NIXI_GRANT_CARD=1, and no request is shown", async () => {
  await withGrants({ card: false }, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    await g.report(call);
    const a = await g.adapter();
    const result = await a.run(call.toolCallId, "agent_desktop_windows");
    assert.equal(result.isError, true);
    assert.match(resultText(result), /cannot show a grant/);
    assert.equal(ctx.events.some(e => e.type === "grant_request"), false);
    assert.deepEqual(g.runs(), []);
  });
});

test("grant: a grant message with an unknown id grants nothing", async () => {
  await withGrants({}, async (ctx, g) => {
    ctx.send({ type: "grant", id: "no-such-request", answer: "allow" });
    ctx.send({ type: "grant", id: 7 });
    const ack = await g.stop("after-grant");
    assert.equal(ack.ok, true);
    assert.equal(ctx.events.some(e => e.type === "grants" && (e.agentDesktop || e.foreground)), false);
  });
});

test("grant: switching to YOLO does not answer a pending grant request", async () => {
  await withGrants({ mode: "permission" }, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    await g.report(call);
    const a = await g.adapter();
    const result = a.run(call.toolCallId, "agent_desktop_windows");
    await ctx.until(e => e.type === "grant_request", "grant_request");
    ctx.send({ type: "permission_mode", mode: "yolo" });
    await nextAck(ctx, 1, "permission_mode");
    await sleep(200);
    assert.deepEqual(g.runs(), []);
    await g.grant("agent-desktop", "deny");
    assert.equal((await result).isError, true);
    assert.deepEqual(g.runs(), []);
  });
});

for (const how of ["switch-off", "trust message to Guide", "file follow to Guide"]) {
  test(`grant: a live grant is revoked by the ${how}, and a fresh run is refused`, async () => {
    await withGrants({}, async (ctx, g) => {
      const first = mcp("agent_desktop_windows");
      await g.report(first);
      const a = await g.adapter();
      const granted = a.run(first.toolCallId, "agent_desktop_windows");
      await g.grant("agent-desktop");
      assert.ok(!(await granted).isError);
      const second = mcp("agent_desktop_read");
      await g.report(second);
      if (how === "switch-off") ctx.send({ type: "desktopAgents", enabled: [] });
      else if (how === "trust message to Guide") ctx.send({ type: "trust", trust: "guide" });
      else writeFileSync(settingsFile(ctx.home), JSON.stringify({ trust: "guide", permissionMode: "yolo", desktopAgents: ["omarchy"], rev: "B" }));
      await ctx.until(() => ctx.events.filter(e => e.type === "grants").at(-1)?.agentDesktop === false, "grant revoked");
      const refused = await a.run(second.toolCallId, "agent_desktop_read", { window: "w" });
      assert.equal(refused.isError, true, resultText(refused));
      assert.equal(g.runs().length, 1);
      if (how === "trust message to Guide") {
        // Admission again after a return to Mechanic.
        ctx.send({ type: "trust", trust: "mechanic" });
        await ctx.until(() => acks(ctx, "trust").length >= 2, "trust ack 2");
        const third = mcp("agent_desktop_read");
        await g.report(third);
        const again = a.run(third.toolCallId, "agent_desktop_read", { window: "w" });
        await g.grant("agent-desktop");
        assert.ok(!(await again).isError);
        assert.equal(g.runs().length, 2);
      }
    });
  });
}

test("bind: a stopped turn's id is refused, also after a late report; one reported in the next turn runs", async () => {
  await withGrants({}, async (ctx, g) => {
    const old = mcp("agent_browser_back");
    await g.report(old);
    const a = await g.adapter();
    assert.equal((await g.stop("s1")).ok, true);
    const replay = await a.run(old.toolCallId, "agent_browser_back");
    assert.equal(replay.isError, true);
    assert.match(resultText(replay), /stopped/);
    // A late tool_call update, and a late permission request, for the pruned id in turn N+1 do not revive it.
    await g.report(old, "PLEASE_REPORT ");
    await g.report(old);
    assert.equal((await a.run(old.toolCallId, "agent_browser_back")).isError, true);
    const fresh = mcp("agent_browser_back");
    await g.report(fresh);
    const ran = await a.run(fresh.toolCallId, "agent_browser_back");
    assert.ok(!ran.isError, resultText(ran));
    assert.equal(g.runs().length, 1);
  });
});

test("bind: an unreported id is refused after about 1 s; one whose report arrives within the hold runs", async () => {
  await withGrants({}, async (ctx, g) => {
    const a = await g.adapter();
    const started = Date.now();
    const refused = await a.run("toolu_never_reported", "agent_browser_back");
    const waited = Date.now() - started;
    assert.equal(refused.isError, true);
    assert.match(resultText(refused), /tie this call to a turn/);
    assert.ok(waited >= 900 && waited < 3000, `waited ${waited} ms`);
    const late = mcp("agent_browser_back");
    const pending = a.run(late.toolCallId, "agent_browser_back");
    await g.report(late, "PLEASE_REPORT ");
    const ran = await pending;
    assert.ok(!ran.isError, resultText(ran));
    assert.equal(g.runs().length, 1);
  });
});

test("bind: a foreground run from turn N is refused during turn N+1 after a normal turn end", async () => {
  await withGrants({}, async (ctx, g) => {
    const old = mcp("agent_desktop_move");
    await g.report(old);
    const a = await g.adapter();
    await g.hold(mcp("agent_browser_back"));
    const refused = await a.run(old.toolCallId, "agent_desktop_move", { x: 1, y: 1 });
    assert.equal(refused.isError, true);
    assert.equal(ctx.events.some(e => e.type === "grant_request"), false);
    assert.deepEqual(g.runs(), []);
    ctx.send({ type: "cancel" });
    await ctx.until(() => ctx.events.filter(isEnd).length >= 2, "held turn end");
  });
});

test("bind: a run whose card is pending or denied is refused, and the launcher never runs", async () => {
  await withGrants({ mode: "permission" }, async (ctx, g) => {
    const call = mcp("agent_browser_back");
    ctx.send(prompt(call));
    const card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
    const a = await g.adapter();
    const pending = await a.run(call.toolCallId, "agent_browser_back");
    assert.equal(pending.isError, true);
    ctx.send({ type: "permission", id: card.id, optionId: "reject" });
    await ctx.until(isEnd, "turn end");
    const denied = await a.run(call.toolCallId, "agent_browser_back");
    assert.equal(denied.isError, true);
    assert.deepEqual(g.runs(), []);
  });
});

test("bind: an id allowed for agent_browser_open cannot run agent_desktop_press", async () => {
  await withGrants({}, async (ctx, g) => {
    const call = mcp("agent_browser_open");
    await g.report(call);
    const a = await g.adapter();
    const refused = await a.run(call.toolCallId, "agent_desktop_press", { control: "OK", window: "w" });
    assert.equal(refused.isError, true);
    assert.equal(ctx.events.some(e => e.type === "grant_request"), false);
    assert.deepEqual(g.runs(), []);
  });
});

test("turn end: the plain cancel stops the foreground child and leaves the browser child to land", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "2500" } }, async (ctx, g) => {
    const fg = mcp("agent_desktop_move"), browser = mcp("agent_browser_read");
    await g.hold([fg, browser]);
    const a = await g.adapter();
    const moving = a.run(fg.toolCallId, "agent_desktop_move", { x: 1, y: 1 });
    await g.grant("foreground");
    const fgPid = await g.started(moving, 1);
    const reading = a.run(browser.toolCallId, "agent_browser_read");
    const browserPid = await g.started(reading, 2);
    ctx.send({ type: "cancel" });
    await ctx.until(isEnd, "turn end");
    assert.equal((await moving).isError, true);
    assert.equal(g.marks("released", fgPid).length, 1);
    const read = await reading;
    assert.ok(!read.isError, resultText(read));
    assert.equal(g.marks("sigint", browserPid).length, 0);
    assert.equal(g.marks("landed", browserPid).length, 1);
  });
});

for (const sequence of ["switch-off then stop", "adapter close then stop", "stop then turn end"]) {
  test(`one SIGINT through the bridge: ${sequence}`, async () => {
    await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_SLOW_INT_MS: "200" } }, async (ctx, g) => {
      let pid;
      if (sequence === "stop then turn end") {
        const fg = mcp("agent_desktop_move");
        await g.hold(fg);
        const a = await g.adapter();
        const moving = a.run(fg.toolCallId, "agent_desktop_move", { x: 1, y: 1 });
        await g.grant("foreground");
        pid = await g.started(moving, 1);
        await g.stop("s");
        await ctx.until(isEnd, "turn end");
      } else {
        const call = mcp("agent_browser_read");
        await g.report(call);
        const a = await g.adapter();
        const reading = a.run(call.toolCallId, "agent_browser_read");
        pid = await g.started(reading, 1);
        if (sequence === "switch-off then stop") ctx.send({ type: "desktopAgents", enabled: [] });
        else a.close();
        await g.stop("s");
      }
      await poll(() => g.marks("released", pid).length > 0, "released");
      await sleep(300);
      assert.equal(g.marks("sigint", pid).length, 1);
      assert.equal(g.marks("released", pid).length, 1);
    });
  });
}

test("fake-agent exit: the bridge exits and its launcher is released once, never landing", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } }, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    await g.report(call);
    const a = await g.adapter();
    const running = a.run(call.toolCallId, "agent_desktop_windows");
    await g.grant("agent-desktop");
    const pid = await g.started(running, 1);
    ctx.send({ type: "prompt", text: "PLEASE_EXIT" });
    for (let i = 0; i < 300 && !ctx.exited(); i++) await sleep(10);
    assert.ok(ctx.exited(), "the bridge exited");
    await sleep(200);
    assert.equal(g.marks("sigint", pid).length, 1);
    assert.equal(g.marks("released", pid).length, 1);
    assert.equal(g.marks("landed", pid).length, 0);
  });
});

test("screenshot: an agent_browser_screenshot through the bridge returns an image and removes its file", async () => {
  await withGrants({}, async (ctx, g) => {
    const call = mcp("agent_browser_screenshot");
    await g.report(call);
    const a = await g.adapter();
    const shot = await a.run(call.toolCallId, "agent_browser_screenshot");
    assert.ok(!shot.isError, resultText(shot));
    assert.equal(shot.content.find(c => c.type === "image")?.mimeType, "image/png");
    const out = g.runs()[0].argv.find(x => x.startsWith("--out=")).slice(6);
    assert.ok(out.startsWith(join(ctx.runtime, "nixi-omarchy") + "/"), out);
    assert.equal(existsSync(out), false);
  });
});

test("stop: the ack is matched by id, with all four parts true inside 2 s", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000" } }, async (ctx, g) => {
    const call = mcp("agent_browser_read");
    await g.report(call);
    const a = await g.adapter();
    const reading = a.run(call.toolCallId, "agent_browser_read");
    const pid = await g.started(reading, 1);
    ctx.send({ type: "stop", id: "other" });
    const ack = await g.stop("mine");
    assert.equal(ack.id, "mine");
    assert.deepEqual({ ok: ack.ok, parts: ack.parts, forced: ack.forced }, { ok: true, parts: { grants: true, calls: true, browser: true, turn: true, desk: true }, forced: 0 });
    assert.ok(ack.ms < 2000, `${ack.ms} ms`);
    assert.equal(g.marks("released", pid).length, 1);
    assert.equal(g.marks("quit").length >= 1, true);
    assert.equal((await reading).isError, true);
  });
});

test("stop: browser is false when quit fails", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_QUIT: "fail" } }, async (ctx, g) => {
    const ack = await g.stop("q");
    assert.equal(ack.ok, false);
    assert.equal(ack.parts.browser, false);
    assert.equal(ack.parts.calls, true);
  });
});

test("stop: calls is false with forced 1 for a launcher that ignores SIGINT", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "5000", NIXI_FAKE_OMARCHY_IGNORE_INT: "1" } }, async (ctx, g) => {
    const call = mcp("agent_browser_read");
    await g.report(call);
    const a = await g.adapter();
    const reading = a.run(call.toolCallId, "agent_browser_read");
    await g.started(reading, 1);
    const ack = await g.stop("f");
    assert.equal(ack.parts.calls, false);
    assert.equal(ack.forced, 1);
    assert.equal(ack.ok, false);
  });
});

test("stop: calls and browser are false with Omarchy attached and no socket", async () => {
  await withGrants({ run: { grantDirUnsafe: true } }, async (ctx, g) => {
    const ack = await g.stop("n");
    assert.equal(ack.parts.calls, false);
    assert.equal(ack.parts.browser, false);
    assert.equal(ack.parts.grants, true);
  });
});

test("stop: an unknown message type is ignored, and stop still answers", async () => {
  await withGrants({}, async (ctx, g) => {
    ctx.send({ type: "no-such-type", id: "x" });
    const ack = await g.stop("u");
    assert.equal(ack.ok, true);
    assert.equal(ctx.events.some(e => e.type === "error"), false);
  });
});

test("stop: at Guide and with no session (Codex at Guide), stop runs and acks", async () => {
  await withGrants({ settings: { trust: "guide" } }, async (ctx, g) => {
    const ack = await g.stop("guide");
    assert.deepEqual(ack.parts, { grants: true, calls: true, browser: true, turn: true, desk: true });
  });
  await withGrants({ env: { NIXI_AGENT: "codex" }, settings: { trust: "guide" } }, async (ctx, g) => {
    const ack = await g.stop("codex");
    assert.equal(ack.parts.turn, true);
    assert.equal(ack.parts.grants, true);
  });
});

test("socket: an adapter connection reset mid-line leaves the bridge up", async () => {
  await withGrants({}, async (ctx, g) => {
    const session = lines(join(ctx.home, "agent.log")).find(e => e.method === "newSession");
    const vars = Object.fromEntries(session.mcpServers.find(m => m.name === "omarchy").env.map(e => [e.name, e.value]));
    // A unix stream socket closed with unread data in it resets its peer. Node always drains what arrives, so a
    // raw Python socket plays the adapter: it never reads the welcome, then closes in the middle of a line.
    const reset = spawnSync("python3", ["-I", "-c", [
      "import socket, sys, time",
      "s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
      "s.connect(sys.argv[1])",
      "s.sendall(('{\"op\":\"hello\",\"token\":\"' + sys.argv[2] + '\"}\\n').encode())",
      "time.sleep(0.3)",
      "s.sendall(b'{\"op\":\"run\",\"call\":1,\"tool')",
      "s.close()",
    ].join("\n"), vars.NIXI_GRANT_SOCKET, vars.NIXI_GRANT_TOKEN], { encoding: "utf8", timeout: 5000 });
    assert.equal(reset.status, 0, reset.stderr);
    await sleep(300);
    assert.equal(ctx.exited(), false);
    const b = await g.adapter();
    const call = mcp("agent_browser_back");
    await g.report(call);
    assert.ok(!(await b.run(call.toolCallId, "agent_browser_back")).isError);
    assert.equal((await g.stop("alive")).ok, true);
  });
});

test("shell: omarchy agent computer windows --own is refused with no card while an agent-desktop grant is live", async () => {
  await withGrants({ mode: "permission" }, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    await g.report(call);
    const a = await g.adapter();
    const granted = a.run(call.toolCallId, "agent_desktop_windows");
    await g.grant("agent-desktop");
    assert.ok(!(await granted).isError);
    assert.equal(ctx.events.filter(e => e.type === "grants").at(-1).agentDesktop, true);
    const cards = ctx.events.filter(e => e.type === "permission").length;
    assert.equal(await request(ctx, shell("omarchy agent computer windows --own")), "reject");
    assert.equal(ctx.events.filter(e => e.type === "permission").length, cards);
    assert.ok(ctx.events.some(e => e.type === "status" && e.text === "Omarchy's desktop only through Nixi's tools"));
  });
});

// ---- #251 step 7: race tests through the real bridge and the real adapter. The test spawns omarchy-mcp.js with the
// grant socket env from the fake agent's logged newSession and drives it over MCP stdio. The bridge's runner uses the
// fake launcher tree and the run's private runtime dir.
const adapterPath = join(import.meta.dirname, "omarchy-mcp.js");
function spawnAdapter(ctx) {
  const session = lines(join(ctx.home, "agent.log")).find(e => e.method === "newSession");
  const vars = Object.fromEntries(session.mcpServers.find(m => m.name === "omarchy").env.map(e => [e.name, e.value]));
  const child = spawn(process.execPath, [adapterPath], { stdio: ["pipe", "pipe", "pipe"], env: {
    PATH: process.env.PATH, HOME: ctx.home, XDG_RUNTIME_DIR: ctx.runtime, NIXI_OMARCHY_AGENT_PATH: tree,
    NIXI_GRANT_SOCKET: vars.NIXI_GRANT_SOCKET, NIXI_GRANT_TOKEN: vars.NIXI_GRANT_TOKEN } });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", line => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 100;
  return {
    child,
    // tools/call with the given toolUseId; id is the JSON-RPC id, chosen by the caller when it matters.
    call(name, args, toolUseId, id = next++) {
      return new Promise(resolve => {
        waiting.set(id, message => resolve(message.result ?? { isError: true, content: [{ type: "text", text: JSON.stringify(message.error) }] }));
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call",
          params: { name, arguments: args, _meta: { "claudecode/toolUseId": toolUseId } } }) + "\n");
      });
    },
    stop() { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); },
  };
}
const named = (toolCallId, tool) => ({ toolCallId, title: `mcp__omarchy__${tool}`, kind: "other",
  _meta: { claudeCode: { toolName: `mcp__omarchy__${tool}` } }, rawInput: {} });
const opens = g => g.runs().filter(r => r.argv[0] === "open");

test("race: an old turn's call delivered after the next prompt is refused; the new turn's runs", async () => {
  await withGrants({}, async (ctx, g) => {
    const adapter = spawnAdapter(ctx);
    try {
      await g.report(named("T_old", "agent_browser_open"));
      await g.stop("N");
      await g.report(named("T_new", "agent_browser_open"));
      const old = await adapter.call("agent_browser_open", { url: "example.com" }, "T_old");
      assert.equal(old.isError, true, resultText(old));
      assert.deepEqual(opens(g), []);
      const fresh = await adapter.call("agent_browser_open", { url: "example.com" }, "T_new");
      assert.ok(!fresh.isError, resultText(fresh));
      assert.equal(opens(g).length, 1);
    } finally { adapter.stop(); }
  });
});

test("race: an id no ACP update named is refused after the hold, and nothing opens", async () => {
  await withGrants({}, async (ctx, g) => {
    const adapter = spawnAdapter(ctx);
    try {
      await g.report(named("T_seen", "agent_browser_back"));
      const started = Date.now();
      const ghost = await adapter.call("agent_browser_open", { url: "example.com" }, "T_ghost");
      assert.equal(ghost.isError, true);
      assert.match(resultText(ghost), /tie this call to a turn/);
      assert.ok(Date.now() - started >= 900, `${Date.now() - started} ms`);
      assert.deepEqual(opens(g), []);
    } finally { adapter.stop(); }
  });
});

for (const variant of ["permission", "yolo", "card answered allow after Stop N+1"]) {
  test(`race: two Stops: an old held request is refused with no card (${variant})`, async () => {
    const mode = variant === "yolo" ? "yolo" : "permission";
    const points = variant.startsWith("card") ? [] : ["decision"];
    await withGrants({ mode, points }, async (ctx, g) => {
      const call = named(`T_two_${mode}`, "agent_browser_open");
      ctx.send({ type: "prompt", text: "PLEASE_TOOL_CANCELLABLE " + JSON.stringify(call) });
      let card;
      if (points.length) await barrier(g.pauseDir, "decision.1");
      else card = await ctx.until(e => e.type === "permission" && e.toolCallId === call.toolCallId, "card");
      const cardsBefore = ctx.events.filter(e => e.type === "permission").length;
      await g.stop("N");
      // Held at the decision point, the request cannot answer before the cancel, so the agent sees the cancel. A card
      // is refused by Stop itself, and that refusal and the cancel race to the agent: either may end turn N (CI flake).
      if (points.length) await poll(() => lines(join(ctx.home, "agent.log")).some(e => e.method === "cancelled-tool"), "cancelled-tool");
      await ctx.until(isEnd, "turn N end");
      ctx.send({ type: "prompt", text: "HOLD_TURN" });
      await poll(() => lines(join(ctx.home, "agent.log")).filter(e => e.method === "prompt").length >= 2, "turn N+1 prompt");
      await g.stop("N+1");
      if (points.length) release(g.pauseDir, "decision.1");
      else ctx.send({ type: "permission", id: card.id, optionId: "allow" });
      await poll(() => outcomeOf(ctx.home, call.toolCallId) !== undefined, "the old request's outcome");
      assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
      assert.equal(ctx.events.filter(e => e.type === "permission").length, cardsBefore, "no card for the old call");
      noPauseTimeouts(ctx.events);
    });
  });
}

for (const ignore of [false, true]) {
  test(`race: a killed adapter's child is stopped, a replacement reusing its JSON-RPC id is kept apart${ignore ? " (ignores SIGINT)" : ""}`, async () => {
    const env = { NIXI_FAKE_OMARCHY_SLEEP_MS: "2000", ...(ignore ? { NIXI_FAKE_OMARCHY_IGNORE_INT: "1" } : {}) };
    await withGrants({ env }, async (ctx, g) => {
      const tool = ignore ? "agent_desktop_windows" : "agent_browser_open";
      const args = ignore ? {} : { url: "example.com" };
      await g.report([named("K1", tool), named("K2", "agent_browser_back")]);
      const first = spawnAdapter(ctx);
      const second = spawnAdapter(ctx);
      try {
        first.call(tool, args, "K1", 1);
        if (ignore) await g.grant("agent-desktop");
        const pid = await g.started(null, 1);
        first.child.kill("SIGKILL");
        const killed = Date.now();
        second.call("agent_browser_back", {}, "K2", 1);
        await sleep(Math.max(0, 50 - (Date.now() - killed)));
        ctx.send({ type: "stop", id: "K" });
        assert.ok(Date.now() - killed < 100, "stop sent within 100 ms of the kill");
        const ack = await ctx.until(e => e.type === "ack" && e.of === "stop" && e.id === "K", "stop ack");
        await poll(() => gone(pid), "child gone", 3000);
        if (ignore) {
          assert.equal(ack.parts.calls, false);
          assert.ok(ack.forced >= 1, JSON.stringify(ack));
        } else {
          assert.equal(ack.parts.browser, true, JSON.stringify(ack));
          const order = lines(g.log).filter(l => (l.event === "released" && l.pid === pid) || l.event === "quit").map(l => l.event);
          assert.equal(order[0], "released", JSON.stringify(order));
          assert.ok(order.includes("quit"), JSON.stringify(order));
        }
        await sleep(300);
        assert.equal(g.marks("landed", pid).length, 0);
      } finally { first.stop(); second.stop(); }
    });
  });
}

test("race: the switch-off alone stops a granted desktop child and a browser child within 1 s", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "2000" } }, async (ctx, g) => {
    await g.report([named("W1", "agent_desktop_windows"), named("O1", "agent_browser_open"), named("W2", "agent_desktop_windows")]);
    const adapter = spawnAdapter(ctx);
    try {
      const desk = adapter.call("agent_desktop_windows", {}, "W1");
      await g.grant("agent-desktop");
      const deskPid = await g.started(desk, 1);
      const open = adapter.call("agent_browser_open", { url: "example.com" }, "O1");
      const openPid = await g.started(open, 2);
      const sent = Date.now();
      ctx.send({ type: "desktopAgents", enabled: [] });
      await poll(() => g.marks("released", deskPid).length && g.marks("released", openPid).length, "both released", 1000);
      assert.ok(Date.now() - sent < 1000);
      await Promise.all([desk, open]);
      await sleep(300);
      assert.equal(g.marks("landed").length, 0);
      const next = await adapter.call("agent_desktop_windows", {}, "W2");
      assert.equal(next.isError, true);
      assert.equal(g.runs().length, 2);
    } finally { adapter.stop(); }
  });
});

test("race: Stop against the backend switch: the ack arrives in 2 s with calls true, and the next call is refused", async () => {
  await withGrants({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "2000" } }, async (ctx, g) => {
    await g.report([named("B1", "agent_desktop_windows"), named("B2", "agent_desktop_windows")]);
    const adapter = spawnAdapter(ctx);
    try {
      const desk = adapter.call("agent_desktop_windows", {}, "B1");
      await g.grant("agent-desktop");
      const pid = await g.started(desk, 1);
      const sent = Date.now();
      ctx.send({ type: "desktopAgents", enabled: [] });
      ctx.send({ type: "stop", id: "S1" });
      const ack = await ctx.until(e => e.type === "ack" && e.of === "stop" && e.id === "S1", "stop ack S1");
      assert.ok(Date.now() - sent < 2000, `${Date.now() - sent} ms`);
      assert.equal(ack.parts.calls, true, JSON.stringify(ack));
      await desk;
      assert.equal(g.marks("released", pid).length, 1);
      await sleep(300);
      assert.equal(g.marks("landed", pid).length, 0);
      const runs = g.runs().length;
      const next = await adapter.call("agent_desktop_windows", {}, "B2");
      assert.equal(next.isError, true);
      assert.equal(g.runs().length, runs);
    } finally { adapter.stop(); }
  });
});


// Review F3: one allowed toolUseId runs once; a second run of it, with any arguments, is refused.
test("review F3: a toolUseId that already ran is refused the second time", async () => {
  await withGrants({}, async (ctx, g) => {
    const adapter = spawnAdapter(ctx);
    try {
      await g.report(named("R1", "agent_browser_open"));
      const first = await adapter.call("agent_browser_open", { url: "example.com" }, "R1");
      assert.ok(!first.isError, resultText(first));
      const again = await adapter.call("agent_browser_open", { url: "example.org" }, "R1");
      assert.equal(again.isError, true, resultText(again));
      assert.match(resultText(again), /already ran/);
      assert.equal(opens(g).length, 1);
    } finally { adapter.stop(); }
  });
});

// Review F5: a bind hold that timed out leaves no waker, and a card Stop refused leaves no decision behind.
test("review F5: Stop leaves no bind waker and no decision for a refused card", async () => {
  await withGrants({ mode: "permission", points: ["stop-acked"] }, async (ctx, g) => {
    const adapter = spawnAdapter(ctx);
    try {
      const ghost = await adapter.call("agent_browser_back", {}, "T_ghost");
      assert.equal(ghost.isError, true);
      const call = named("C1", "agent_browser_open");
      ctx.send({ type: "prompt", text: "PLEASE_TOOL_CANCELLABLE " + JSON.stringify(call) });
      await ctx.until(e => e.type === "permission" && e.toolCallId === "C1", "card");
      await g.stop("F5");
      const left = JSON.parse(readFileSync(join(g.pauseDir, "stop-acked.1.entered"), "utf8"));
      assert.deepEqual(left, { bindWaiters: 0, decisions: 0, turns: 0 });
    } finally { adapter.stop(); }
  });
});

// ---- #195: the owner's show and hide (desk_show, desk_hide), the shown state and Stop's parts.desk.
async function deskAck(ctx, of, id) {
  const started = Date.now();
  ctx.send({ type: of, id });
  const ack = await ctx.until(e => e.type === "ack" && e.of === of && e.id === id, `${of} ack ${id}`);
  return { ...ack, ms: Date.now() - started };
}
const deskStates = ctx => ctx.events.filter(e => e.type === "desk_state").map(e => e.shown);
const verbsRun = g => g.runs().map(r => r.argv[0]);
const pidsOf = (g, verb) => g.runs().filter(r => r.argv[0] === verb).map(r => r.pid);
const SIGNIN = { NIXI_SIGNIN_CARD: "1" };

test("desk_show with no grant and no turn: one show, no grant_request, no grants event; hide, show again, nothing to hide", async () => {
  await withGrants({ env: SIGNIN }, async (ctx, g) => {
    assert.equal(ctx.events.find(e => e.type === "ready").signin, true);
    await ctx.until(e => e.type === "desk_state", "desk_state after ready");
    assert.deepEqual(deskStates(ctx), [false], "desk_state follows ready");
    const grantsBefore = ctx.events.filter(e => e.type === "grants" || e.type === "grant_request").length;
    const shown = await deskAck(ctx, "desk_show", "D1");
    assert.deepEqual({ ok: shown.ok, message: shown.message }, { ok: true, message: undefined });
    assert.deepEqual(verbsRun(g), ["show"]);
    assert.deepEqual(g.runs()[0].argv, ["show", "--json"]);
    assert.deepEqual(deskStates(ctx), [false, true]);
    assert.equal((await deskAck(ctx, "desk_show", "D2")).ok, true);
    assert.deepEqual(verbsRun(g), ["show"], "shown already: no launch");
    assert.deepEqual(deskStates(ctx), [false, true], "and no desk_state");
    assert.equal((await deskAck(ctx, "desk_hide", "D3")).ok, true);
    assert.equal((await deskAck(ctx, "desk_show", "D4")).ok, true);
    assert.equal((await deskAck(ctx, "desk_hide", "D5")).ok, true);
    assert.equal((await deskAck(ctx, "desk_hide", "D6")).ok, true);
    assert.deepEqual(verbsRun(g), ["show", "hide", "show", "hide"], "nothing shown: the last hide ran nothing");
    assert.deepEqual(deskStates(ctx), [false, true, false, true, false]);
    assert.equal(ctx.events.filter(e => e.type === "grants" || e.type === "grant_request").length, grantsBefore);
  });
});

test("without NIXI_SIGNIN_CARD=1 ready has no signin and no desk_state follows it", async () => {
  await withGrants({}, async ctx => {
    assert.equal("signin" in ctx.events.find(e => e.type === "ready"), false);
    await sleep(200);
    assert.deepEqual(deskStates(ctx), []);
  });
});

test("desk_show and desk_hide work with a turn running", async () => {
  await withGrants({ env: SIGNIN }, async (ctx, g) => {
    await g.hold([]);
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    assert.equal((await deskAck(ctx, "desk_hide", "D2")).ok, true);
    assert.deepEqual(verbsRun(g), ["show", "hide"]);
  });
});

test("a failing show acks false with shown unchanged; a timed-out show acks false and then one cleanup hide runs", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_FAIL_SHOW: "1" } }, async (ctx, g) => {
    const ack = await deskAck(ctx, "desk_show", "D1");
    assert.deepEqual({ ok: ack.ok, message: ack.message }, { ok: false, message: "Could not show the agent desktop" });
    await sleep(300);
    assert.deepEqual(verbsRun(g), ["show"]);
    assert.deepEqual(deskStates(ctx), [false]);
  });
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "8000" } }, async (ctx, g) => {
    const ack = await deskAck(ctx, "desk_show", "D1");
    assert.deepEqual({ ok: ack.ok, message: ack.message }, { ok: false, message: "Could not show the agent desktop" });
    assert.ok(ack.ms >= 4900 && ack.ms < 7000, `the 5 s cap (${ack.ms})`);
    await poll(() => verbsRun(g).length === 2, "the cleanup hide");
    assert.deepEqual(verbsRun(g), ["show", "hide"]);
    await poll(() => deskStates(ctx).length === 1 && g.marks("ready", pidsOf(g, "hide")[0]).length > 0, "hide ran");
  });
});

test("busy: an owner show or hide meeting an internal show in flight is refused inside 100 ms and launches nothing", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "1000" } }, async (ctx, g) => {
    ctx.send({ type: "desk_show", id: "D1" });
    await poll(() => g.runs().length === 1 && g.marks("ready", g.runs()[0].pid).length > 0, "show ready");
    for (const [of, id] of [["desk_show", "D2"], ["desk_hide", "D3"]]) {
      const ack = await deskAck(ctx, of, id);
      assert.deepEqual({ ok: ack.ok, message: ack.message }, { ok: false, message: "busy, try again" });
      assert.ok(ack.ms < 100, `${of} answered in ${ack.ms} ms`);
    }
    assert.equal((await ctx.until(e => e.type === "ack" && e.id === "D1", "D1")).ok, true);
    assert.deepEqual(verbsRun(g), ["show"]);
  });
});

test("stop while an owner show is in flight: acked inside 2 s, the show SIGINTed, desk_show false, one 300 ms hide untouched", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "3000", NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "300" } }, async (ctx, g) => {
    ctx.send({ type: "desk_show", id: "D1" });
    const pid = await g.started(null, 1);
    const ack = await g.stop("S1");
    assert.ok(ack.ms < 2000, `stop acked in ${ack.ms} ms`);
    assert.equal((await ctx.until(e => e.type === "ack" && e.of === "desk_show" && e.id === "D1", "D1")).ok, false);
    assert.equal(g.marks("sigint", pid).length, 1);
    await sleep(200);
    assert.equal(g.marks("landed", pid).length, 0, "no later output from the show");
    assert.deepEqual(verbsRun(g), ["show", "hide"], "the killed show gets one cleanup hide");
    const hide = pidsOf(g, "hide")[0];
    assert.equal(g.marks("sigint", hide).length, 0, "Stop's own snapshot did not reach the hide");
    assert.equal(g.marks("landed", hide).length, 1);
    assert.equal(ack.parts.desk, true);
    assert.ok(!deskStates(ctx).includes(true), "shown never became true");
  });
});

test("stop with the owner's show on screen and no sign-in: one cleanup hide, parts.desk true; a second stop runs none", async () => {
  await withGrants({ env: SIGNIN }, async (ctx, g) => {
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    const first = await g.stop("S1");
    assert.equal(first.parts.desk, true);
    assert.equal(first.ok, true);
    const second = await g.stop("S2");
    assert.equal(second.parts.desk, true);
    assert.deepEqual(verbsRun(g), ["show", "hide"]);
    assert.deepEqual(deskStates(ctx), [false, true, false]);
  });
});

test("stop with nothing shown and nothing in flight runs no hide", async () => {
  await withGrants({ env: SIGNIN }, async (ctx, g) => {
    const ack = await g.stop("S1");
    assert.equal(ack.parts.desk, true);
    assert.deepEqual(verbsRun(g), []);
  });
});

test("stop whose cleanup hide outlasts the 500 ms cap: SIGINTed, parts.desk false, the other parts true", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "900" } }, async (ctx, g) => {
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    const ack = await g.stop("S1");
    assert.deepEqual(ack.parts, { grants: true, calls: true, browser: true, turn: true, desk: false });
    assert.equal(ack.ok, false);
    assert.equal(g.marks("sigint", pidsOf(g, "hide")[0]).length, 1);
  });
});

test("stop with a turn running: the turn ends (endTurn revokes foreground) while the cleanup hide runs, and the hide completes", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "400" } }, async (ctx, g) => {
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    await g.hold([]);
    const ack = await g.stop("S1");
    assert.deepEqual(ack.parts, { grants: true, calls: true, browser: true, turn: true, desk: true });
    const hide = pidsOf(g, "hide")[0];
    assert.equal(g.marks("sigint", hide).length, 0);
    assert.equal(g.marks("landed", hide).length, 1);
    assert.deepEqual(deskStates(ctx), [false, true, false]);
  });
});

test("an owner show killed by a turn-end revoke acks false, counts as showKilled and gets one cleanup hide", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "3000" } }, async (ctx, g) => {
    await g.hold([]);
    ctx.send({ type: "desk_show", id: "D1" });
    const pid = await g.started(null, 1);
    ctx.send({ type: "cancel" });
    assert.equal((await ctx.until(e => e.type === "ack" && e.of === "desk_show" && e.id === "D1", "D1")).ok, false);
    assert.equal(g.marks("sigint", pid).length, 1);
    await poll(() => verbsRun(g).length === 2, "the cleanup hide");
    assert.deepEqual(verbsRun(g), ["show", "hide"]);
    await sleep(300);
    assert.equal(verbsRun(g).length, 2, "exactly one");
  });
});

test("a second stop while the first's cleanup hide runs SIGINTs it and runs it again: the desktop ends hidden", async () => {
  // 250 ms: well under the 500 ms cap even with the fake's start-up time under a loaded test run.
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "250" } }, async (ctx, g) => {
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    ctx.send({ type: "stop", id: "S1" });
    const first = await g.started(null, 2);
    const second = await g.stop("S2");
    const firstAck = await ctx.until(e => e.type === "ack" && e.of === "stop" && e.id === "S1", "S1");
    assert.deepEqual(verbsRun(g), ["show", "hide", "hide"]);
    assert.equal(g.marks("sigint", first).length, 1);
    const rerun = pidsOf(g, "hide")[1];
    assert.equal(g.marks("sigint", rerun).length, 0);
    assert.equal(g.marks("landed", rerun).length, 1);
    assert.equal(firstAck.parts.desk, false);
    assert.equal(second.parts.desk, true);
    assert.equal(deskStates(ctx).at(-1), false);
  });
});

test("parts.desk races the budget on its own: a cleanup hide that ends late makes only desk false; one that ends in time counts", async () => {
  for (const [hold, desk] of [["3500", false], ["300", true]]) {
    await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "3000", NIXI_FAKE_OMARCHY_HOLD_HIDE_MS: hold } }, async (ctx, g) => {
      ctx.send({ type: "desk_show", id: "D1" });
      await g.started(null, 1);
      const ack = await g.stop(`S-${hold}`);
      assert.deepEqual(ack.parts, { grants: true, calls: true, browser: true, turn: true, desk }, hold);
      assert.ok(ack.ms < 2500, `acked inside the budget (${ack.ms} ms)`);
      assert.deepEqual(verbsRun(g), ["show", "hide"], "one hide: the racing end path's claim was joined");
    });
  }
});

test("a switch-off over a slow cleanup hide relaunches it at most once per SIGINTing revoke, until one completes", async () => {
  await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_SLEEP_HIDE_MS: "700" } }, async (ctx, g) => {
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    ctx.send({ type: "desktopAgents", enabled: [] });
    await poll(() => deskStates(ctx).at(-1) === false, "hidden", 8000);
    const hides = pidsOf(g, "hide");
    await sleep(1200);
    assert.deepEqual(pidsOf(g, "hide"), hides, "nothing launches after the hide that completed");
    assert.ok(hides.length >= 1 && hides.length <= 3, `hides: ${hides.length}`);
    for (const pid of hides.slice(0, -1)) assert.equal(g.marks("sigint", pid).length, 1, "each earlier hide was SIGINTed");
    assert.equal(g.marks("sigint", hides.at(-1)).length, 0);
    assert.equal(g.marks("landed", hides.at(-1)).length, 1);
    const off = await deskAck(ctx, "desk_show", "D2");
    assert.equal(off.ok, false, "Omarchy off: the owner's show is refused");
    assert.equal(pidsOf(g, "show").length, 1);
  });
});

// #195: the shared contract fixture, copied verbatim from nixoarchy-snowflake's contract/signin-messages.json. The
// step 8 messages (ready, desk_state, the desk acks, the stop ack) and the companion's desk_show and desk_hide must
// equal it; the sign-in messages are checked where they are built.
const CONTRACT = JSON.parse(readFileSync(new URL("./testing/signin-messages.json", import.meta.url), "utf8"));

test("contract: ready, desk_state and the desk and stop acks equal the shared fixture for its desk_show and desk_hide", async () => {
  const { bridge_to_companion: out, companion_to_bridge: inn } = CONTRACT;
  await withGrants({ env: CONTRACT.env }, async (ctx, g) => {
    const ready = ctx.events.find(e => e.type === "ready");
    for (const [key, value] of Object.entries(out.ready)) assert.deepEqual(ready[key], value, `ready.${key}`);
    ctx.send(inn.desk_show);
    assert.deepEqual(await ctx.until(e => e.type === "ack" && e.id === inn.desk_show.id, "desk_show ack"), out.ack);
    assert.deepEqual(ctx.events.filter(e => e.type === "desk_state").at(-1), out.desk_state);
    ctx.send(inn.desk_hide);
    assert.deepEqual(await ctx.until(e => e.type === "ack" && e.id === inn.desk_hide.id, "desk_hide ack"),
      { ...out.ack, of: "desk_hide", id: inn.desk_hide.id });
    assert.deepEqual(ctx.events.filter(e => e.type === "desk_state").at(-1), { ...out.desk_state, shown: false });
    ctx.send({ type: "stop", id: out.ack_stop.id });
    assert.deepEqual(await ctx.until(e => e.type === "ack" && e.of === "stop", "stop ack"), out.ack_stop);
    assert.ok(CONTRACT.ack_of.includes("desk_show") && CONTRACT.ack_of.includes("desk_hide") && CONTRACT.ack_of.includes("stop"));
  });
  await withGrants({ env: { ...CONTRACT.env, NIXI_FAKE_OMARCHY_SLEEP_SHOW_MS: "800" } }, async (ctx, g) => {
    ctx.send(inn.desk_show);
    await g.started(null, 1);
    ctx.send({ ...inn.desk_show, id: out.ack_refused.id });
    assert.deepEqual(await ctx.until(e => e.type === "ack" && e.id === out.ack_refused.id, "busy ack"), out.ack_refused);
  });
});

// #195 step 9: the sign-in through the real grant socket.
test("sign-in: the adapter env carries NIXI_SIGNIN_CARD only with the card; a call over the socket emits one card, host on it only", async () => {
  await withGrants({}, async ctx => {
    const session = lines(join(ctx.home, "agent.log")).find(e => e.method === "newSession");
    const names = session.mcpServers.find(m => m.name === "omarchy").env.map(e => e.name);
    assert.ok(!names.includes("NIXI_SIGNIN_CARD"));
  });
  const dir = mkdtempSync(join(tmpdir(), "nixi-195-out-"));
  try {
    const windows = join(dir, "windows.json");
    const tabs = join(dir, "tabs.json");
    writeFileSync(windows, JSON.stringify([{ windows: [{ address: "0xb1", class: "omarchy-browser", title: "Sign in - Accounts" }] }]));
    writeFileSync(tabs, JSON.stringify([{ tabs: [{ url: "https://accounts.example.com/login?next=x", current: true }] }]));
    await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_OUT_WINDOWS: windows, NIXI_FAKE_OMARCHY_OUT_TABS: tabs } }, async (ctx, g) => {
      const session = lines(join(ctx.home, "agent.log")).find(e => e.method === "newSession");
      const env = Object.fromEntries(session.mcpServers.find(m => m.name === "omarchy").env.map(e => [e.name, e.value]));
      assert.equal(env.NIXI_SIGNIN_CARD, "1");
      const grantCall = mcp("agent_desktop_windows");
      const signinCall = mcp("agent_desktop_signin");
      await g.report([grantCall, signinCall]);
      const a = await g.adapter();
      const granted = a.run(grantCall.toolCallId, "agent_desktop_windows");
      await g.grant("agent-desktop");
      await granted;
      const result = a.run(signinCall.toolCallId, "agent_desktop_signin", { window: "0xb1", reason: "The site needs you", site: "evil.example" });
      const request = await ctx.until(e => e.type === "signin_request", "signin_request");
      assert.deepEqual({ ...request, id: typeof request.id }, { type: "signin_request", id: "string", app: "omarchy-browser",
        title: "Sign in - Accounts", host: "accounts.example.com", reason: "The site needs you", timeoutMs: 300000 });
      a.cancel(2); // the adapter numbers its calls from 1: the grant call was 1, the sign-in is 2
      const done = await result;
      assert.equal(resultText(done), "cancelled");
      const end = await ctx.until(e => e.type === "signin_end", "signin_end");
      assert.deepEqual(end, { type: "signin_end", id: request.id, outcome: "cancelled" });
      const others = JSON.stringify([ctx.events.filter(e => e.type !== "signin_request"), done, lines(g.log)]);
      assert.ok(!others.includes("accounts.example.com"), "the host is on the card only");
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("sign-in over stdin: desk_show waits, desk_hide in waiting does nothing when hidden, go/done/notnow acks, desk_hide while lent is Not now", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nixi-195-out-"));
  try {
    const windows = join(dir, "windows.json");
    writeFileSync(windows, JSON.stringify([{ windows: [{ address: "0xa1", class: "firefox", title: "Sign in" }] }]));
    await withGrants({ env: { ...SIGNIN, NIXI_FAKE_OMARCHY_OUT_WINDOWS: windows } }, async (ctx, g) => {
      const grantCall = mcp("agent_desktop_windows");
      const signinCall = mcp("agent_desktop_signin");
      await g.report([grantCall, signinCall]);
      const a = await g.adapter();
      const granted = a.run(grantCall.toolCallId, "agent_desktop_windows");
      await g.grant("agent-desktop");
      await granted;
      const result = a.run(signinCall.toolCallId, "agent_desktop_signin", { window: "0xa1", reason: "The page needs you" });
      const { id } = await ctx.until(e => e.type === "signin_request", "signin_request");
      const launches = () => verbsRun(g).filter(v => v === "show" || v === "hide").length;
      assert.deepEqual((({ ok, message }) => ({ ok, message }))(await deskAck(ctx, "desk_show", "D1")), { ok: false, message: "A sign-in is waiting" });
      assert.equal((await deskAck(ctx, "desk_hide", "D2")).ok, true, "desk_hide in waiting with nothing shown: ok");
      assert.equal(launches(), 0, "and no launch");
      assert.deepEqual((({ ok, message }) => ({ ok, message }))(await deskAck(ctx, "signin_done", id)), { ok: false, message: "not shown yet" });
      assert.equal((await deskAck(ctx, "signin_go", "s-other")).ok, false);
      assert.equal((await deskAck(ctx, "signin_go", id)).ok, true);
      assert.deepEqual(await ctx.until(e => e.type === "signin_lent", "signin_lent"), { type: "signin_lent", id });
      assert.equal((await deskAck(ctx, "desk_hide", "D3")).ok, true, "desk_hide while lent");
      assert.equal(resultText(await result), "the owner said not now");
      assert.deepEqual(await ctx.until(e => e.type === "signin_end", "signin_end"), { type: "signin_end", id, outcome: "the owner said not now" });
      await ctx.until(() => deskStates(ctx).at(-1) === false && verbsRun(g).includes("hide"), "hidden");
      assert.deepEqual(verbsRun(g).filter(v => v === "show" || v === "hide"), ["show", "hide"]);
      assert.equal((await deskAck(ctx, "signin_notnow", id)).ok, false, "after the end the id is spent");
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- #195 step 12: never-laxer rows that need a running bridge.
const PAUSED_TEXT = "Refused: Waiting for the owner to sign in";
const GRANTS_KEYS = JSON.stringify(["type", "agentDesktop", "foreground", "pending"]); // A4's grants event, unchanged
const grantsEvents = ctx => ctx.events.filter(e => e.type === "grants");
const grantRequests = ctx => ctx.events.filter(e => e.type === "grant_request");

// A bridge with the card on and a sign-in waiting on 0xa1 ("Account"). body(ctx, g, a, signin) runs inside it.
async function withWaitingSignin(body, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nixi-195-out-"));
  try {
    const windows = join(dir, "windows.json");
    writeFileSync(windows, JSON.stringify([{ windows: [{ address: "0xa1", class: "firefox", title: "Account" }] }]));
    await withGrants({ ...options, env: { ...SIGNIN, NIXI_FAKE_OMARCHY_OUT_WINDOWS: windows, ...options.env } }, async (ctx, g) => {
      const grantCall = mcp("agent_desktop_windows");
      const signinCall = mcp("agent_desktop_signin");
      const extra = options.calls ?? [];
      await g.report([grantCall, signinCall, ...extra]);
      const a = await g.adapter();
      const granted = a.run(grantCall.toolCallId, "agent_desktop_windows");
      await g.grant("agent-desktop");
      await granted;
      const result = a.run(signinCall.toolCallId, "agent_desktop_signin", { window: "0xa1", reason: "The page needs you" });
      const request = await ctx.until(e => e.type === "signin_request", "signin_request");
      await body(ctx, g, a, { result, id: request.id, extra });
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("never-laxer: YOLO with a waiting sign-in still refuses every brokered call, with no grant card", async () => {
  const calls = [mcp("agent_desktop_click"), mcp("agent_desktop_ask"), mcp("agent_browser_open")];
  await withWaitingSignin(async (ctx, g, a, { result, extra }) => {
    const cards = grantRequests(ctx).length;
    const answers = await Promise.all([
      a.run(extra[0].toolCallId, "agent_desktop_click", { x: 1, y: 1 }),
      a.run(extra[1].toolCallId, "agent_desktop_ask", { message: "Pay?" }),
      a.run(extra[2].toolCallId, "agent_browser_open", { url: "https://example.com/" }),
    ]);
    for (const answer of answers) assert.equal(resultText(answer), PAUSED_TEXT);
    assert.equal(grantRequests(ctx).length, cards, "no grant card");
    assert.deepEqual(verbsRun(g).filter(v => !["windows"].includes(v)), [], "nothing launched");
    assert.equal((await g.stop("S1")).ok, true);
    assert.equal(resultText(await result), "stopped");
  }, { mode: "yolo", calls });
});

test("never-laxer: a grant answer naming the sign-in's id grants nothing; signin_go naming a grant request's id shows nothing", async () => {
  const click = mcp("agent_desktop_click");
  await withWaitingSignin(async (ctx, g, a, { result, id }) => {
    ctx.send({ type: "grant", id, answer: "allow" });
    await ctx.until(e => e.type === "diagnostic" && /named no open request/.test(e.text), "the grant answer is refused");
    assert.ok(grantsEvents(ctx).every(e => e.foreground === false), "no foreground grant");
    assert.equal(lines(g.log).filter(l => l.argv?.[0] === "show").length, 0);
    assert.equal((await g.stop("S1")).ok, true);
    await result;
  });
  // The reverse: a foreground grant request open in a running turn, its id sent as signin_go.
  await withGrants({ env: SIGNIN }, async (ctx, g) => {
    await g.hold([click]);
    const a = await g.adapter();
    const pending = a.run(click.toolCallId, "agent_desktop_click", { x: 1, y: 1 });
    const request = await ctx.until(e => e.type === "grant_request" && e.scope === "foreground", "foreground grant_request");
    const ack = await deskAck(ctx, "signin_go", request.id);
    assert.equal(ack.ok, false);
    await sleep(300);
    assert.ok(grantsEvents(ctx).every(e => e.foreground === false), "still no foreground grant");
    assert.equal(lines(g.log).filter(l => l.argv?.[0] === "show" || l.argv?.[0] === "click").length, 0);
    ctx.send({ type: "grant", id: request.id, answer: "deny" });
    assert.equal((await pending).isError, true);
  });
});

test("never-laxer: the grants event keeps A4's shape through a sign-in and never names it", async () => {
  await withWaitingSignin(async (ctx, g, a, { result, id }) => {
    assert.equal((await deskAck(ctx, "signin_go", id)).ok, true);
    await ctx.until(e => e.type === "signin_lent", "signin_lent");
    assert.equal((await deskAck(ctx, "signin_notnow", id)).ok, true);
    await result;
    assert.ok(grantsEvents(ctx).length > 0);
    for (const e of grantsEvents(ctx)) assert.equal(JSON.stringify(Object.keys(e)), GRANTS_KEYS);
    assert.ok(!JSON.stringify(grantsEvents(ctx)).includes("signin"));
    assert.ok(grantsEvents(ctx).every(e => e.foreground === false), "the lease is not a foreground grant");
  });
});

// Socket runs that try the owner's path. `script`: a copyWith copy of bridge.js for the red.
async function socketOwnerPath(script) {
  const seen = {};
  await withGrants({ env: SIGNIN, run: script ? { script } : {} }, async (ctx, g) => {
    const show = mcp("agent_desktop_show");
    await g.hold([show]); // foreground needs a running turn
    const a = await g.adapter();
    const named = await Promise.race([a.raw({ call: 1, toolUseId: "toolu_x", tool: "desk_show", args: {} }), sleep(1500).then(() => ({ content: [] }))]);
    seen.deskShow = resultText(named);
    seen.deskHide = resultText(await Promise.race([a.raw({ call: 2, toolUseId: "toolu_y", tool: "desk_hide", args: {} }), sleep(1500).then(() => ({ content: [] }))]));
    const cards = grantRequests(ctx).length;
    const fields = a.raw({ call: 3, toolUseId: show.toolCallId, tool: "agent_desktop_show", args: {}, owner: true, label: "owner",
      verb: "show", windowId: "0xa1", scope: null });
    seen.card = await Promise.race([ctx.until(e => e.type === "grant_request" && e.scope === "foreground", "card").then(() => true), sleep(1500).then(() => false)]);
    seen.cardsBefore = cards;
    if (seen.card) {
      const request = grantRequests(ctx).at(-1);
      ctx.send({ type: "grant", id: request.id, answer: "deny" });
      seen.denied = (await fields).isError === true;
    }
    await sleep(300);
    seen.shows = g.runs().filter(r => r.argv[0] === "show").length;
    seen.grants = grantsEvents(ctx).filter(e => e.foreground).length;
  });
  return seen;
}

test("never-laxer: a socket run is only ever the model's tool: desk_show/desk_hide unknown, owner fields ignored (red: guard:socket-run to runInternal show)", async t => {
  const real = await socketOwnerPath();
  assert.match(real.deskShow, /^Unknown tool/);
  assert.match(real.deskHide, /^Unknown tool/);
  assert.equal(real.card, true, "agent_desktop_show with owner, label, verb and windowId still asks for foreground");
  assert.equal(real.denied, true);
  assert.equal(real.shows, 0, "no show without the owner's foreground grant");
  assert.equal(real.grants, 0);
  const script = await copyWith(t, "bridge.js", "// guard:socket-run", "runner.run(conn, message)",
    'runner.runInternal({ label: "socket", verb: "show", scope: "foreground", timeoutMs: 5000, gate: () => true })', { load: false });
  const red = await socketOwnerPath(script);
  assert.ok(red.shows > 0, `red: the copy's socket run launches a show (${JSON.stringify(red)})`);
});

test("never-laxer: an owner desk_show changes no grants event and opens no card; the model's show, hide and next foreground call still need their card", async () => {
  await withGrants({ env: SIGNIN }, async (ctx, g) => {
    const calls = [mcp("agent_desktop_show"), mcp("agent_desktop_hide"), mcp("agent_desktop_click")];
    await g.hold(calls); // foreground needs a running turn
    const grantsBefore = JSON.stringify(grantsEvents(ctx));
    assert.equal((await deskAck(ctx, "desk_show", "D1")).ok, true);
    assert.equal(JSON.stringify(grantsEvents(ctx)), grantsBefore, "no grants event");
    assert.equal(grantRequests(ctx).length, 0, "no grant_request");
    const a = await g.adapter();
    for (const [i, [tool, args]] of [["agent_desktop_show", {}], ["agent_desktop_hide", {}], ["agent_desktop_click", { x: 1, y: 1 }]].entries()) {
      const pending = a.run(calls[i].toolCallId, tool, args);
      const request = await ctx.until(e => e.type === "grant_request" && e.scope === "foreground" && e.n === undefined && !e.seen, `${tool} card`);
      request.seen = true;
      ctx.send({ type: "grant", id: request.id, answer: "deny" });
      assert.equal((await pending).isError, true, tool);
    }
    assert.deepEqual(verbsRun(g), ["show"], "only the owner's own show ran");
    assert.ok(grantsEvents(ctx).every(e => e.foreground === false));
  });
});

test("grant: the mode guard revokes a waiting grant and fences the turn (#279)", async () => {
  await withGrants({ env: { NIXI_GRANT_REQUEST_MS: "2000" } }, async (ctx, g) => {
    const call = mcp("agent_desktop_windows");
    const late = mcp("agent_desktop_read");
    await g.report([call, late]);
    const a = await g.adapter();
    const pending = a.run(call.toolCallId, "agent_desktop_windows");
    const request = await ctx.until(e => e.type === "grant_request" && e.scope === "agent-desktop", "grant_request");
    ctx.send({ type: "prompt", text: "PLEASE_MODE acceptEdits" });
    await ctx.until(e => e.type === "notice" && /mode, which Mechanic does not allow/.test(e.text), "mode notice");
    await ctx.until(e => e.type === "grant_request_end" && e.id === request.id, "grant_request_end");
    const done = await pending;
    assert.equal(done.isError, true, "the waiting grant was not revoked");
    assert.match(JSON.stringify(done), /The grant ended \(mode\)/, "it only expired");
    const after = await a.run(late.toolCallId, "agent_desktop_read", { window: "w" });
    assert.equal(after.isError, true, "the late call bound before the stop must be refused");
    assert.equal(grantRequests(ctx).length, 1, "no new grant request for the fenced call");
    assert.equal(g.runs().length, 0, "the launcher must not run");
  });
});

test("paused Omarchy decision: mode guard answers cancelled, Stop answers reject (#279)", async () => {
  const b1 = bridge({ mode: "yolo", points: ["decision"], messages: [async ctx => {
    ctx.send({ type: "prompt", text: "PLEASE_MODE acceptEdits omarchy" });
    await barrier(b1.pauseDir, "decision.1");
    await ctx.until(e => e.type === "notice" && /mode, which Mechanic does not allow/.test(e.text), "mode notice");
    release(b1.pauseDir, "decision.1");
    await poll(() => outcomeOf(ctx.home, "g3") !== undefined, "g3 outcome");
    assert.equal(outcomeOf(ctx.home, "g3"), "cancelled");
    noPauseTimeouts(ctx.events);
  }] });
  await b1.run;
  const b2 = bridge({ mode: "yolo", points: ["decision"], messages: [async ctx => {
    const call = mcp();
    ctx.send(prompt(call));
    await barrier(b2.pauseDir, "decision.1");
    ctx.send({ type: "stop", id: "s-paused" });
    await ctx.until(e => e.type === "ack" && e.of === "stop" && e.id === "s-paused", "stop ack");
    release(b2.pauseDir, "decision.1");
    await ctx.until(isEnd, "turn end");
    assert.equal(outcomeOf(ctx.home, call.toolCallId), "reject");
    noPauseTimeouts(ctx.events);
  }] });
  await b2.run;
});
