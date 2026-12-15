// The companion's pictures through the real bridge and the fake ACP agent (#244).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { runBridge } from "./testing/run-bridge.js";

// A real 1x1 JPEG (over 200 base64 characters) and a real 1x1 PNG (under 200).
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxgRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAgBAQAAPwD70//Z";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const sha = (b64) => createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
const ask = (images, text = "how do I look?") => ({ type: "prompt", text, images });
const prompts = (agent) => agent.filter((e) => e.method === "prompt");
const files = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();
const seeing = { FAKE_AGENT_IMAGES: "1" };

test("ready says whether the agent takes pictures (O2)", async () => {
  const yes = await runBridge({ env: seeing });
  assert.equal(yes.events.find((e) => e.type === "ready").images, true);
  const no = await runBridge({});
  assert.equal(no.events.find((e) => e.type === "ready").images, false);
  const codexGuide = await runBridge({ env: { NIXI_AGENT: "codex" } });
  assert.equal(codexGuide.events.find((e) => e.type === "ready").images, false);
});

test("two pictures reach the agent after the text, in order, byte for byte (O1)", async () => {
  const { agent } = await runBridge({ env: seeing, messages: [ask([
    { mimeType: "image/jpeg", data: JPEG }, { mimeType: "image/png", data: PNG }])] });
  const [p] = prompts(agent);
  assert.deepEqual(p.blocks, ["text", "image", "image"]);
  assert.deepEqual(p.images, [{ mimeType: "image/jpeg", sha256: sha(JPEG) }, { mimeType: "image/png", sha256: sha(PNG) }]);
  assert.ok(p.text.includes("how do I look?"));
});

test("a refused picture is one error, no done, nothing to the agent; the next prompt still works (O3)", async () => {
  const cases = [
    [{}, [{ mimeType: "image/jpeg", data: JPEG }], "This agent can't see pictures."],
    [seeing, [{ mimeType: "image/gif", data: JPEG }], "Unsupported image type."],
    [seeing, [{ mimeType: "image/jpeg", data: Buffer.alloc(1_000_001).toString("base64") }], "Image too large."],
  ];
  for (const [env, images, message] of cases) {
    const { events, agent } = await runBridge({ env, messages: [ask(images), { type: "prompt", text: "hello" }] });
    const errors = events.filter((e) => e.type === "error");
    assert.deepEqual(errors.map((e) => e.message), [message], message);
    assert.equal(events.filter((e) => e.type === "done").length, 1, `${message}: only the plain prompt is done`);
    assert.deepEqual(prompts(agent).map((p) => p.blocks), [["text"]], `${message}: the picture never reached the agent`);
  }
});

test("a picture the agent sends back is not saved (O4)", async () => {
  let before, after;
  const { events } = await runBridge({
    env: { ...seeing, FAKE_AGENT_ECHO_IMAGE: "1" },
    messages: [
      ({ home }) => { before = files(home); },
      ask([{ mimeType: "image/jpeg", data: JPEG }]),
      ({ home }) => { after = files(home); },
    ],
  });
  assert.deepEqual(after, before);
  assert.ok(events.some((e) => e.type === "diagnostic" && e.text === "Media skipped: the picture you sent"));
  assert.ok(!JSON.stringify(events).includes(JPEG));
});

const slices = (s, n = 200) => {
  const out = [];
  for (let i = 0; i + n <= s.length; i += 50) out.push(s.slice(i, i + n));
  if (s.length >= n) out.push(s.slice(-n));
  return out;
};

test("picture data in the agent's stderr or error never reaches an event (O4)", async () => {
  const { events } = await runBridge({
    env: { ...seeing, FAKE_AGENT_LEAK: "1" },
    messages: [ask([{ mimeType: "image/jpeg", data: JPEG }]),
      async ({ until }) => { await until((e) => e.type === "diagnostic" && e.text.includes("LEAKDIAG"), "the leak diagnostic"); }],
  });
  const all = JSON.stringify(events);
  const diag = events.find((e) => e.type === "diagnostic" && e.text.includes("LEAKDIAG"));
  assert.ok(diag.text.includes("[image data omitted]"), diag.text);
  const err = events.find((e) => e.type === "error");
  assert.ok(err.message.includes("LEAKERR") && err.message.includes("[image data omitted]"), err.message);
  for (const s of slices(JPEG)) assert.ok(!all.includes(s), "a 200-character slice of the picture leaked");
});

const halves = (s) => [s.slice(0, Math.floor(s.length / 2)), s.slice(Math.floor(s.length / 2))];

test("a small picture split across stderr writes is one scrubbed line (O4)", async () => {
  const { events } = await runBridge({
    env: { ...seeing, FAKE_AGENT_LEAK: "1" },
    messages: [ask([{ mimeType: "image/png", data: PNG }]),
      async ({ until }) => { await until((e) => e.type === "diagnostic" && e.text.includes("LEAKDIAG"), "the leak diagnostic"); }],
  });
  const diags = events.filter((e) => e.type === "diagnostic" && e.text.includes("LEAKDIAG"));
  assert.deepEqual(diags.map((e) => e.text), ["LEAKDIAG [image data omitted]"]);
  const all = JSON.stringify(events);
  for (const h of halves(PNG)) assert.ok(!all.includes(h), "half of the picture leaked");
});

test("an agent that dies mid-line leaks no fragment, and its last line comes before fatal (O4)", async () => {
  const { events } = await runBridge({
    env: { ...seeing, FAKE_AGENT_LEAK: "cut" },
    messages: [async ({ write, until }) => {           // (a fatal turn has no done or error for the turn counter)
      write(ask([{ mimeType: "image/png", data: PNG }]));
      await until((e) => e.type === "fatal", "fatal");
    }],
  });
  const all = JSON.stringify(events);
  assert.ok(!all.includes(halves(PNG)[0]), "the cut-off half leaked");
  const diag = events.findIndex((e) => e.type === "diagnostic" && e.text === "LEAKDIAG [image data omitted]");
  assert.ok(diag >= 0 && diag < events.findIndex((e) => e.type === "fatal"), JSON.stringify(events));
});

test("an endless stderr line is dropped with a notice, and the next line still comes", async () => {
  const { events } = await runBridge({
    env: { FAKE_AGENT_LEAK: "flood" }, messages: [{ type: "prompt", text: "hello" },
      async ({ until }) => { await until((e) => e.type === "diagnostic" && e.text === "AFTERFLOOD", "the next line"); }],
  });
  const diags = events.filter((e) => e.type === "diagnostic").map((e) => e.text);
  assert.equal(diags.filter((t) => t === "[a long agent stderr line was omitted]").length, 1);
  assert.ok(!diags.some((t) => t.includes("xxxxxxxxxx")));
});

test("a plain prompt is unchanged (O5)", async () => {
  const { agent, events } = await runBridge({ env: seeing, messages: [{ type: "prompt", text: "hello" }] });
  assert.deepEqual(prompts(agent).map((p) => p.blocks), [["text"]]);
  assert.equal(events.filter((e) => e.type === "done").length, 1);
});
