// #283 through the real bridge: a command whose program cannot be read needs the owner's click.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";
import { isChained } from "./always.js";

const command = '"$X" a';
const options = [{ optionId: "allow", name: "Yes", kind: "allow_once" }, { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "reject", name: "No", kind: "reject_once" }];
const ask = (extra = {}) => ({ type: "prompt", text: "PLEASE_TOOL " + JSON.stringify({ toolCallId: "u1", title: command, kind: "execute", rawInput: { command }, options, ...extra }) });
const yolo = { trust: "mechanic", permissionMode: "yolo" };
const pick = (optionId) => (event) => ({ type: "permission", id: event.id, optionId });
const cards = (run) => run.events.filter((e) => e.type === "permission");
const outcome = (run) => run.agent.find((e) => e.method === "permissionOutcome").outcome;

test("YOLO shows a click-only card without always, and the log says why", async () => {
  let log;
  const run = await runBridge({ settings: yolo, onPermission: pick("allow"),
    messages: [ask(), ({ home }) => { log = JSON.parse(readFileSync(join(home, ".local", "share", "nixi", "sends.log"), "utf8")); }] });
  assert.equal(cards(run).length, 1);
  assert.equal(cards(run)[0].confirm, "click");
  assert.ok(!cards(run)[0].options.some((o) => o.kind === "allow_always"));
  assert.equal(outcome(run).optionId, "allow");
  assert.deepEqual([log.kind, log.text, log.decision], ["unread", command, "allow"]);
});

test("YOLO still runs a command that can be read without a card", async () => {
  const run = await runBridge({ settings: yolo, messages: [ask({ rawInput: { command: 'ls "$X"' } })], onPermission: pick("reject") });
  assert.equal(cards(run).length, 0);
  assert.equal(outcome(run).optionId, "allow");
});

test("an always from before does not answer for it", async () => {
  assert.equal(isChained({ rawInput: { command } }), false, "then the older rule for chained commands would answer, not this one");
  const run = await runBridge({ env: { NIXI_CWD: tmpdir() }, settings: { trust: "mechanic" }, onPermission: pick("reject"), messages: [({ home }) => {
    mkdirSync(join(home, ".local", "state", "nixi"), { recursive: true });
    writeFileSync(join(home, ".local", "state", "nixi", "always.json"), JSON.stringify({ version: 1,
      entries: [{ agent: "claude", cwd: tmpdir(), command, added: "t", lastUsed: "t" }] }));
  }, ask()] });
  assert.equal(cards(run).length, 1);
  assert.equal(outcome(run).optionId, "reject");
});

test("Guide cancels it like any other command", async () => {
  const run = await runBridge({ messages: [ask()] });
  assert.equal(cards(run).length, 0);
  assert.equal(outcome(run).outcome, "cancelled");
});

test("OpenCode: a request that calls itself a read but carries a command is not allowed as a read", async () => {
  const request = ask({ kind: "read", locations: [{ path: join(tmpdir(), "a.txt") }] });
  const guide = await runBridge({ env: { NIXI_AGENT: "opencode" }, messages: [request] });
  assert.equal(outcome(guide).outcome, "cancelled");
  const run = await runBridge({ env: { NIXI_AGENT: "opencode" }, settings: yolo, messages: [request], onPermission: pick("reject") });
  assert.equal(cards(run).length, 1);
  const secret = await runBridge({ env: { NIXI_AGENT: "opencode" }, settings: yolo, onPermission: pick("allow"), files: { "canary.age": "secret canary" },
    messages: [async ({ home, send, until }) => {
      send(ask({ kind: "read", locations: [{ path: join(home, "canary.age") }] }));
      await until((event) => event.type === "done", "read turn");
    }] });
  assert.equal(outcome(secret).optionId, "reject", "a secret path is refused, with a command too");
  const read = await runBridge({ env: { NIXI_AGENT: "opencode" }, messages: [ask({ kind: "read", locations: [{ path: join(tmpdir(), "a.txt") }], rawInput: {} })] });
  assert.equal(outcome(read).optionId, "allow", "a real read is still allowed");
});
