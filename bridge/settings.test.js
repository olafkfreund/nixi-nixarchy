// mergeSettings keeps keys it does not own and never leaves a temp file (#103).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "./testing/run-bridge.js";
import { readLocalSettings, readLocalSettingsSync } from "./trust-policy.js";

test("a trust switch keeps the card's keys, leaves no temp file, writes 0600 (#103)", async () => {
  let dir, mode;
  const run = await runBridge({
    settings: { fontScale: 1.4, permissionMode: "yolo", askBeforeReading: true },
    messages: [{ type: "trust", trust: "mechanic" }, ({ home }) => {
      dir = readdirSync(join(home, ".config", "omarchy"));
      mode = statSync(join(home, ".config", "omarchy", "nixi.json")).mode & 0o777;
    }],
  });
  assert.deepEqual(run.settingsAfter,
    { fontScale: 1.4, permissionMode: "yolo", askBeforeReading: true, trust: "mechanic" });
  assert.deepEqual(dir, ["nixi.json"]);
  assert.equal(mode, 0o600);
});

test("a permission-mode switch and a trust switch sent together both persist (#103)", async () => {
  const run = await runBridge({
    // At Mechanic, so YOLO is allowed whichever message the bridge handles first.
    settings: { fontScale: 1.4, trust: "mechanic" },
    // Written together, without waiting for the first ack, so the two writes overlap.
    messages: [async ({ write, until, events }) => {
      write({ type: "permission_mode", mode: "yolo" });
      write({ type: "trust", trust: "mechanic" });
      await until(() => events.filter((e) => e.type === "ack").length >= 2, "both acks");
    }],
  });
  assert.equal(run.settingsAfter.trust, "mechanic");
  assert.equal(run.settingsAfter.permissionMode, "yolo");
  assert.equal(run.settingsAfter.fontScale, 1.4);
});

test("a trust switch leaves an unparsable nixi.json alone and says so (#103)", async () => {
  let raw;
  const run = await runBridge({
    messages: [({ home }) => {
      mkdirSync(join(home, ".config", "omarchy"), { recursive: true });
      writeFileSync(join(home, ".config", "omarchy", "nixi.json"), '{"fontScale": 1.4,');
    }, { type: "trust", trust: "mechanic" }, ({ home }) => {
      raw = readFileSync(join(home, ".config", "omarchy", "nixi.json"), "utf8");
      writeFileSync(join(home, ".config", "omarchy", "nixi.json"), "{}"); // the harness parses it afterwards
    }],
  });
  assert.equal(raw, '{"fontScale": 1.4,');
  const ack = run.events.find((e) => e.type === "ack" && e.of === "trust");
  assert.equal(ack.ok, false);
});

test("shared settings apply at startup and local values win", async () => {
  const shared = { ".config/omarchy/nixi-shared.json": JSON.stringify({ trust: "mechanic", permissionMode: "yolo" }) };
  const inherited = await runBridge({ files: shared });
  assert.equal(inherited.events.find((e) => e.type === "ready").trust, "mechanic");
  assert.equal(inherited.events.find((e) => e.type === "ready").permissionMode, "yolo");
  const local = await runBridge({ files: shared, settings: { trust: "guide", permissionMode: "permission" } });
  assert.equal(local.events.find((e) => e.type === "ready").trust, "guide");
  assert.equal(local.events.find((e) => e.type === "ready").permissionMode, "permission");
  const broken = await runBridge({ files: { ".config/omarchy/nixi-shared.json": "{bad" } });
  assert.equal(broken.events.find((e) => e.type === "ready").trust, "guide");
});

// #279: the local file has three states, and broken is never read as missing.
const sharedLoose = { ".config/omarchy/nixi-shared.json": JSON.stringify({ trust: "mechanic", permissionMode: "yolo" }) };
const localPath = ".config/omarchy/nixi.json";
const BROKEN = { "cut short": '{"trust": "mechanic", "permissionMode": "yolo", "secretNote": "hunter2",', "null": "null",
  "an array": "[]", "a string": '"mechanic"', "empty": "" };

test("readLocalSettings: missing, usable, broken, the same from both entries (#279)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nixi-local-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (name) => join(dir, name);
  const read = async (path) => {
    const answer = await readLocalSettings(path);
    assert.deepEqual(readLocalSettingsSync(path), answer, path);
    return answer;
  };
  const missing = { state: "missing", value: {}, asksReading: false };
  assert.deepEqual(await read(at("none.json")), missing);
  assert.deepEqual(await read(at("no-folder/none.json")), missing);
  for (const asks of [true, false, "yes"]) {
    writeFileSync(at("ok.json"), JSON.stringify({ trust: "guide", askBeforeReading: asks }));
    assert.deepEqual(await read(at("ok.json")), { state: "usable", value: { trust: "guide", askBeforeReading: asks }, asksReading: asks === true });
  }
  for (const [name, raw] of Object.entries(BROKEN)) {
    writeFileSync(at("bad.json"), raw);
    const { state, value, reason, asksReading, ...rest } = await read(at("bad.json"));
    assert.deepEqual([state, value, asksReading, rest], ["broken", {}, false, {}], name);
    assert.ok(reason && !/hunter2|mechanic/.test(reason), `${name}: the reason never quotes the file`);
  }
  // asksReading: the damaged text names the setting, whatever value it had, also as an editor's UTF-16.
  for (const raw of ['{"askBeforeReading": true,', '{"askBeforeReading": false,', '["askBeforeReading"]', Buffer.from('{"askBeforeReading": true}', "utf16le")]) {
    writeFileSync(at("bad.json"), raw);
    const answer = await read(at("bad.json"));
    assert.deepEqual([answer.state, answer.asksReading], ["broken", true], String(raw));
  }
  // What cannot be read at all is broken and asks.
  mkdirSync(at("folder.json"));
  symlinkSync(at("gone.json"), at("dangling.json"));
  symlinkSync(at("loop.json"), at("loop.json"));
  execFileSync("mkfifo", [at("fifo.json")]);
  writeFileSync(at("big.json"), JSON.stringify({ trust: "mechanic", pad: "x".repeat(64 * 1024) }));
  for (const [name, reason] of [["folder", /not a regular file/], ["dangling", /link to a missing file/], ["loop", /cannot be read \(ELOOP\)/],
    ["fifo", /not a regular file/], ["big", /larger than/]]) {
    const answer = await read(at(`${name}.json`));
    assert.deepEqual([answer.state, answer.value, answer.asksReading], ["broken", {}, true], name);
    assert.match(answer.reason, reason, name);
  }
  symlinkSync(at("ok.json"), at("link.json"));
  assert.equal((await read(at("link.json"))).state, "usable");
});

const refuse = (event) => ({ type: "permission", id: event.id, optionId: "reject" });
const brokenNotices = (run) => run.events.filter((e) => e.type === "notice" && /nixi\.json/.test(e.text));

test("a broken local file starts at Guide and says why once; reads are fenced only when the file asked for it (#279 O4)", async () => {
  const cases = Object.entries({ ...BROKEN, "asks before reading": '{"askBeforeReading": true, "trust": "mechanic",' })
    .map(([name, raw]) => [name, { files: { ...sharedLoose, [localPath]: raw } }, name === "asks before reading"]);
  cases.push(["a link to a missing file", { files: sharedLoose,
    prepare: (home) => symlinkSync(join(home, "dotfiles-not-mounted", "nixi.json"), join(home, localPath)) }, true]);
  cases.push(["a FIFO", { files: sharedLoose, prepare: (home) => execFileSync("mkfifo", [join(home, localPath)]) }, true]);
  await Promise.all(cases.map(async ([name, options, asks]) => {
    const run = await runBridge({ ...options, onPermission: refuse,
      messages: [{ type: "prompt", text: "PLEASE_WRITE it" },
        // gone, so the harness does not read it back
        ({ home }) => { rmSync(join(home, localPath), { force: true }); }] });
    const ready = run.events.find((e) => e.type === "ready");
    assert.deepEqual([ready.trust, ready.permissionMode], ["guide", "permission"], name);
    assert.equal(brokenNotices(run).length, 1, `${name}: one notice`);
    assert.match(brokenNotices(run)[0].text, /runs at Guide.*Fix or delete the file, then start a new conversation/, name);
    assert.equal(/refuse to read/.test(brokenNotices(run)[0].text), asks, name);
    assert.doesNotMatch(brokenNotices(run)[0].text, /hunter2/, `${name}: the notice never quotes the file`);
    const { allow } = run.agent.find((e) => e.method === "newSession").meta.claudeCode.options.settings.permissions;
    assert.equal(allow.length === 0, asks, `${name}: reads`);
    assert.deepEqual(run.agent.filter((e) => e.method === "permissionOutcome").map((e) => e.outcome), [{ outcome: "cancelled" }], name);
    assert.equal(run.events.filter((e) => e.type === "permission").length, 0, name);
  }));
});

test("a healthy or missing local file adds no notice and no read prompt (#279 O4)", async () => {
  for (const files of [sharedLoose, { ...sharedLoose, [localPath]: "{}" }, { ...sharedLoose, [localPath]: '{"fontScale": 1.4}' }]) {
    const run = await runBridge({ files });
    const ready = run.events.find((e) => e.type === "ready");
    assert.deepEqual([ready.trust, ready.permissionMode], ["mechanic", "yolo"]);
    assert.equal(run.events.filter((e) => e.type === "notice").length, 0);
    assert.notDeepEqual(run.agent.find((e) => e.method === "newSession").meta.claudeCode.options.settings.permissions.allow, []);
  }
});

test("Codex with a broken local file: one notice that names the repair, not the switch that cannot be saved (#279 O4)", async () => {
  let ack;
  const run = await runBridge({ env: { NIXI_AGENT: "codex" }, files: { ...sharedLoose, [localPath]: BROKEN["cut short"] },
    messages: [{ type: "prompt", text: "hi" }, { type: "permission_mode", mode: "yolo" }, { type: "trust", trust: "mechanic" }, ({ home, events }) => {
      ack = events.find((e) => e.type === "ack" && e.of === "trust");
      rmSync(join(home, localPath));
    }] });
  assert.equal(run.events.find((e) => e.type === "ready").trust, "guide");
  const notices = run.events.filter((e) => e.type === "notice");
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /nixi\.json.*Codex cannot run at Guide.*Fix or delete the file, then start a new conversation/);
  assert.doesNotMatch(notices[0].text, /switch to Mechanic/);
  assert.equal(ack.ok, false, "the switch cannot be saved while the file is broken");
  // Every later refusal names the repair too, never the switch (attack F3).
  const said = [run.events.find((e) => e.type === "error").message, run.events.find((e) => e.type === "ack" && e.of === "permission_mode").message];
  for (const text of said) { assert.match(text, /Fix or delete the file/); assert.doesNotMatch(text, /switch to Mechanic/); }
});

test("OpenCode with a broken local file: reads are fenced only when the file asked for it (#279 O4)", async () => {
  for (const [raw, outcome] of [[BROKEN["cut short"], "selected"], ['{"askBeforeReading": true,', "cancelled"]]) {
    const run = await runBridge({ env: { NIXI_AGENT: "opencode", FAKE_AGENT_OPTIONS: "always" },
      files: { ...sharedLoose, [localPath]: raw, "plain.txt": "ordinary text" },
      messages: [async ({ home, send, until }) => {
        send({ type: "prompt", text: `PLEASE_OCREAD ${join(home, "plain.txt")}` });
        await until((event) => event.type === "done" || event.type === "error", "read turn");
        rmSync(join(home, localPath));
      }] });
    assert.equal(run.events.find((e) => e.type === "ready").trust, "guide");
    assert.equal(run.agent.find((event) => event.method === "permissionOutcome")?.outcome.outcome, outcome, raw);
  }
});

test("mergeSettings refuses a save that pretty-printing pushes over 64 KiB, leaving the file intact (#279)", async () => {
  // Compact JSON is ~48 KiB (usable), but 2-space pretty-printing expands each element onto its own line (>80 KiB).
  const compact = JSON.stringify({ trust: "guide", a: Array(12000).fill("x") });
  assert.ok(Buffer.byteLength(compact, "utf8") < 64 * 1024);
  let after, dir;
  const run = await runBridge({
    files: { [localPath]: compact },
    messages: [{ type: "trust", trust: "mechanic" }, ({ home }) => {
      after = readFileSync(join(home, localPath), "utf8");
      dir = readdirSync(join(home, ".config", "omarchy"));
      writeFileSync(join(home, localPath), "{}");
    }],
  });
  const ack = run.events.find((e) => e.type === "ack" && e.of === "trust");
  assert.equal(ack.ok, false);
  assert.match(ack.message, /64 KiB/);
  assert.equal(after, compact, "the original file was replaced");
  assert.deepEqual(dir, ["nixi.json"], "a temp file was left behind");
});

test("readLocalSettings and readLocalSettingsSync cap reads at 64 KiB + 1 even when stat.size is 0 (#279)", async () => {
  const rchar = () => Number(/^rchar:\s*(\d+)/m.exec(readFileSync("/proc/self/io", "utf8"))[1]);
  // /proc/kallsyms is a regular file with stat.size === 0 and megabytes of content.
  for (const [label, fn] of [["sync", readLocalSettingsSync], ["async", readLocalSettings]]) {
    const before = rchar();
    const answer = await fn("/proc/kallsyms");
    const delta = rchar() - before;
    assert.deepEqual([answer.state, answer.asksReading], ["broken", true], label);
    assert.match(answer.reason, /larger than 64 KiB/, label);
    assert.ok(delta < 128 * 1024, `${label}: read ${delta} bytes from /proc/kallsyms instead of stopping at 64 KiB + 1`);
  }
});
