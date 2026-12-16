import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";

const ack = (ok) => (event) => event.type === "ack" && event.of === "remember" && event.ok === ok;

test("remember writes at Guide, Mechanic, and after a filesystem rejection", async () => {
  const run = await runBridge({ env: { NIXI_CWD: process.cwd() }, messages: [async ({ home, write, until }) => {
    const path = join(home, ".local/share/nixi");
    mkdirSync(path, { recursive: true });
    chmodSync(path, 0o500);
    write({ type: "remember", text: "I use Thunderbird" });
    await until(ack(false), "remember failure");
    chmodSync(path, 0o700);
    write({ type: "remember", text: "I use Thunderbird" });
    await until(ack(true), "remember success");
  }] });
  assert.match(run.learnedAfter, /I use Thunderbird/);
});

test("empty remember is rejected", async () => {
  const run = await runBridge({ messages: [async ({ write, until }) => {
    write({ type: "remember", text: "  " });
    await until(ack(false), "empty remember ack");
  }] });
  assert.equal(run.learnedAfter, null);
});

test("remember works at Guide", async () => {
  const run = await runBridge({ messages: [async ({ write, until }) => {
    write({ type: "remember", text: "I use Thunderbird" });
    await until(ack(true), "remember ack");
  }] });
  assert.match(run.learnedAfter, /I use Thunderbird/);
});
