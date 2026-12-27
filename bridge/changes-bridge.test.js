// #90 through the real bridge: the backup, the Hyprland check and /undo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";

const bindings = ".config/hypr/bindings.lua";
const edit = (text) => ({ type: "prompt", text: `PLEASE_HYPR ${text}` });
const allow = (event) => ({ type: "permission", id: event.id, optionId: "allow" });
const setup = (extra = {}) => ({
  hyprctl: true, files: { [bindings]: "old\n" }, settings: { trust: "mechanic" }, onPermission: allow, ...extra,
});
const read = (home, path = bindings) => readFileSync(join(home, path), "utf8");
const notices = (events) => events.filter((e) => e.type === "notice").map((e) => e.text);
// What the machine looked like at that point in the message sequence.
const snap = (seen, state = ".local/state") => ({ home }) => {
  seen.file = read(home);
  const dir = join(home, state, "nixi", "changes");
  seen.turns = existsSync(dir) ? readdirSync(dir) : [];
  seen.backups = seen.turns.map((t) => readdirSync(join(dir, t)).filter((n) => n !== "manifest.json")
    .map((n) => readFileSync(join(dir, t, n), "utf8")));
};

test("Mechanic + allow from the card: backed up, then written (a)", async () => {
  const seen = {};
  await runBridge(setup({ messages: [edit("new"), snap(seen)] }));
  assert.equal(seen.file, "new\n");
  assert.deepEqual(seen.backups, [["old\n"]]);
});

test("YOLO: the same backup, with no card prompt (b), under XDG_STATE_HOME", async () => {
  const state = mkdtempSync(join(tmpdir(), "nixi-state-"));
  const seen = {};
  const run = await runBridge(setup({
    settings: { trust: "mechanic", permissionMode: "yolo" }, env: { XDG_STATE_HOME: state },
    messages: [edit("new"), ({ home }) => { seen.file = read(home); }],
  }));
  assert.equal(seen.file, "new\n");
  assert.ok(!run.events.some((e) => e.type === "permission"));
  const turns = readdirSync(join(state, "nixi", "changes"));
  assert.equal(turns.length, 1);
  assert.deepEqual(readdirSync(join(state, "nixi", "changes", turns[0])).sort().length, 2);
});

test("an edit is never offered allow_always; a plain command still is, a chained one isn't (c, S26)", async () => {
  const offered = {}, seen = {};
  const decline = (event) => { offered[event.title] = event.options.map((o) => o.kind); seen[event.title] = event; return { type: "permission", id: event.id, optionId: "reject" }; };
  await runBridge(setup({ env: { FAKE_AGENT_OPTIONS: "always" }, onPermission: decline,
    messages: [edit("new"), { type: "prompt", text: "PLEASE_RUN it" }, { type: "prompt", text: "PLEASE_PLAIN it" },
      { type: "prompt", text: "PLEASE_ARGV it" }] }));
  assert.ok(!offered["bash -lc"].includes("allow_always"));  // chained inside an argv array
  assert.deepEqual(offered["Edit bindings.lua"], ["allow_once", "reject_once", "reject_always"]);
  assert.ok(!offered["Run a long command"].includes("allow_always"));  // "... && echo TAIL"
  assert.ok(offered["uname -r"].includes("allow_always"));
  // S26: the plain words come as summary, and the detail says them once.
  assert.equal(seen["uname -r"].summary, "Show the kernel version");
  assert.equal(seen["uname -r"].detail.split("Show the kernel version").length - 1, 1);
  assert.match(seen["uname -r"].detail, /^uname -r\n/);
  assert.equal(seen["Run a long command"].summary, undefined);
});

test("a rejected edit is not backed up", async () => {
  const seen = {};
  await runBridge(setup({ onPermission: (e) => ({ type: "permission", id: e.id, optionId: "reject" }),
    messages: [edit("new"), snap(seen)] }));
  assert.deepEqual(seen.turns, []);
  assert.equal(seen.file, "old\n");
});

test("a Hyprland error the edit caused restores the file and says so (d)", async () => {
  const seen = {};
  const run = await runBridge(setup({ messages: [edit("BROKEN"), (c) => { seen.log = read(c.home, "hyprctl.log"); seen.file = read(c.home); }] }));
  assert.equal(seen.file, "old\n");
  const said = notices(run.events).join("\n");
  assert.match(said, /bindings\.lua/);
  assert.match(said, /bad bind/);
  assert.match(seen.log, /^reload$/m);
});

test("an error that was already there is not blamed on the edit (e)", async () => {
  const seen = {};
  const run = await runBridge(setup({ files: { [bindings]: "old\n", "hypr-baseline-errors": "error: old problem\n" },
    messages: [edit("good"), snap(seen)] }));
  assert.equal(seen.file, "good\n");
  assert.deepEqual(notices(run.events), []);
});

test("/undo restores the file and never reaches the agent (f)", async () => {
  const seen = {};
  const run = await runBridge(setup({ messages: [edit("new"), { type: "undo" }, snap(seen)] }));
  assert.equal(seen.file, "old\n");
  assert.equal(run.agent.filter((e) => e.method === "prompt").length, 1);
  assert.match(notices(run.events).join("\n"), /Undone/);
});

test("/undo refuses after a hand edit, and touches nothing (g)", async () => {
  const seen = {};
  const run = await runBridge(setup({ messages: [edit("new"),
    ({ home }) => writeFileSync(join(home, bindings), "by hand\n"), { type: "undo" }, snap(seen)] }));
  assert.equal(seen.file, "by hand\n");
  assert.match(notices(run.events).join("\n"), /Not undone.*bindings\.lua/);
});

test("/undo at Guide is refused (h)", async () => {
  const run = await runBridge(setup({ settings: { trust: "guide" }, messages: [{ type: "undo" }] }));
  assert.match(notices(run.events).join("\n"), /type \/mechanic first/);
});

test("Guide cancels the edit: no backup, no change (i)", async () => {
  const seen = {};
  await runBridge(setup({ settings: { trust: "guide" }, messages: [edit("new"), snap(seen)] }));
  assert.equal(seen.file, "old\n");
  assert.deepEqual(seen.turns, []);
});

// The backup of a Hyprland file runs hyprctl first, which can take seconds.
const slowly = (home) => writeFileSync(join(home, "bin", "hyprctl"), "#!/bin/sh\nsleep 1\n");
const midBackup = (...messages) => async ({ until, write }) => {
  write(edit("new"));
  await until((e) => e.type === "status" && /^(Working|YOLO · )/.test(e.text), "the allow");
  for (const message of messages) write(message);
  await until((e) => e.type === "done", "the turn");
};
const heard = (run) => run.agent.filter((e) => e.method === "permissionOutcome").map((e) => e.outcome.optionId ?? e.outcome.outcome);

test("/guide during the backup: the edit is not allowed any more (#279)", async () => {
  for (const permissionMode of ["permission", "yolo"]) {
    const seen = {};
    const run = await runBridge(setup({ prepare: slowly, settings: { trust: "mechanic", permissionMode },
      messages: [midBackup({ type: "trust", trust: "guide" }), snap(seen)] }));
    assert.deepEqual(heard(run), ["cancelled"], permissionMode);
    assert.equal(seen.file, "old\n");
  }
});

test("/guide and then /mechanic during the backup: the edit stays cancelled (#279)", async () => {
  for (const permissionMode of ["permission", "yolo"]) {
    const seen = {};
    const run = await runBridge(setup({ prepare: slowly, settings: { trust: "mechanic", permissionMode },
      messages: [midBackup({ type: "trust", trust: "guide" }, { type: "trust", trust: "mechanic" }), snap(seen)] }));
    assert.deepEqual(run.events.filter((e) => e.type === "ack" && e.of === "trust").map((e) => e.ok), [true, true]);
    assert.deepEqual(heard(run), ["cancelled"], permissionMode);
    assert.equal(seen.file, "old\n");
  }
});

test("YOLO off during the backup: the card asks after all (#279)", async () => {
  const run = await runBridge(setup({ prepare: slowly, settings: { trust: "mechanic", permissionMode: "yolo" },
    onPermission: (e) => ({ type: "permission", id: e.id, optionId: "reject" }), messages: [midBackup({ type: "permission_mode", mode: "permission" })] }));
  assert.equal(run.events.filter((e) => e.type === "permission").length, 1);
  assert.deepEqual(heard(run), ["reject"]);
});

test("YOLO on and off again during the backup of a waiting card's edit: not run (#279)", async () => {
  const run = await runBridge(setup({ prepare: slowly, onPermission: () => ({ type: "permission_mode", mode: "yolo" }),
    messages: [async ({ until, write }) => {
      write(edit("new"));
      await until((e) => e.type === "ack" && e.of === "permission_mode" && e.mode === "yolo", "YOLO");
      write({ type: "permission_mode", mode: "permission" });
      await until((e) => e.type === "done", "the turn");
    }] }));
  assert.deepEqual(heard(run), ["reject"]);
  assert.ok(run.events.some((e) => e.type === "status" && /^YOLO is off · not run/.test(e.text)));
});

test("a turn that fails still closes its change set, and is checked (j)", async () => {
  const seen = {};
  const run = await runBridge(setup({ messages: [edit("BROKEN THEN_FAIL"), snap(seen)] }));
  assert.ok(run.events.some((e) => e.type === "error"), "the turn should have failed");
  assert.equal(seen.file, "old\n");
  assert.match(notices(run.events).join("\n"), /bindings\.lua/);
});

test("/guide, /mechanic and YOLO off during a YOLO backup: the edit stays cancelled, with no card (#279)", async () => {
  const seen = {};
  const run = await runBridge(setup({ prepare: slowly, settings: { trust: "mechanic", permissionMode: "yolo" },
    onPermission: (e) => ({ type: "permission", id: e.id, optionId: "reject" }),
    messages: [midBackup({ type: "trust", trust: "guide" }, { type: "trust", trust: "mechanic" }, { type: "permission_mode", mode: "permission" }), snap(seen)] }));
  assert.equal(run.events.filter((e) => e.type === "permission").length, 0, "a card was shown for a cancelled edit");
  assert.deepEqual(heard(run), ["cancelled"]);
  assert.equal(seen.file, "old\n");
});

test("/guide, /mechanic and YOLO off during the backup of a waiting card's edit: stays cancelled, not rejected (#279)", async () => {
  const seen = {};
  const run = await runBridge(setup({ prepare: slowly, onPermission: () => ({ type: "permission_mode", mode: "yolo" }),
    messages: [async ({ until, write }) => {
      write(edit("new"));
      const card = await until((e) => e.type === "permission", "the card");
      await until((e) => e.type === "permission_end" && e.id === card.id, "the card ended for YOLO");
      write({ type: "trust", trust: "guide" });
      write({ type: "trust", trust: "mechanic" });
      write({ type: "permission_mode", mode: "permission" });
      await until((e) => e.type === "done", "the turn");
    }, snap(seen)] }));
  assert.deepEqual(heard(run), ["cancelled"]);
  assert.equal(seen.file, "old\n");
});

test("stall guard: a backup cancelled by /guide drops the tool limit (#279)", async () => {
  const brief = (home) => writeFileSync(join(home, "bin", "hyprctl"), "#!/bin/sh\nsleep 0.4\n");
  for (const path of ["yolo", "waiting-card"]) {
    let guidedAt = 0, stalledAt = 0;
    // idle limit 1.2 s, tool limit 3.6 s: stalling well before 3.6 s means the idle limit applied.
    const run = await runBridge(setup({
      prepare: brief,
      env: { NIXI_TURN_STALL_MS: "1200" },
      settings: { trust: "mechanic", permissionMode: path === "yolo" ? "yolo" : "permission" },
      onPermission: path === "yolo" ? allow : () => ({ type: "permission_mode", mode: "yolo" }),
      messages: [async ({ until, write }) => {
        write(edit("new THEN_STALL"));
        if (path === "yolo") {
          await until((e) => e.type === "status" && /^YOLO · /.test(e.text), "YOLO allow");
        } else {
          const card = await until((e) => e.type === "permission", "the card");
          await until((e) => e.type === "permission_end" && e.id === card.id, "the card ended for YOLO");
        }
        write({ type: "trust", trust: "guide" });
        await until((e) => e.type === "ack" && e.of === "trust" && e.trust === "guide", "guide ack");
        guidedAt = Date.now();
        await until((e) => e.type === "error" && e.message.includes("stopped responding"), "stall error");
        stalledAt = Date.now();
      }],
    }));
    assert.deepEqual(heard(run), ["cancelled"], path);
    assert.ok(stalledAt - guidedAt < 2500, `${path}: stalled after ${stalledAt - guidedAt} ms (expected idle limit, not tool limit)`);
  }
});
