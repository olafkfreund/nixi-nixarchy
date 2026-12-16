import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLearnedFilter, appendLearned } from "./learned.js";
import { createChartFilter } from "./chart.js";
import { runBridge } from "./testing/run-bridge.js";

function streamed(chunks) {
  const filter = createLearnedFilter();
  let visible = "";
  for (const chunk of chunks) visible += filter.push(chunk);
  const end = filter.flush();
  return { visible: visible + end.visible, facts: end.facts };
}

test("LEARNED lines never reach the card, however the stream is split", () => {
  const answer = "Use nixarchy apply.\nLEARNED: apps are queued in apps.nix\n";
  const whole = streamed([answer]);
  assert.equal(whole.visible, "Use nixarchy apply.\n");
  assert.deepEqual(whole.facts, ["apps are queued in apps.nix"]);
  // Every split point, including inside the marker itself.
  for (let i = 1; i < answer.length; i++) {
    const split = streamed([answer.slice(0, i), answer.slice(i)]);
    assert.equal(split.visible, whole.visible, `split at ${i}`);
    assert.deepEqual(split.facts, whole.facts, `split at ${i}`);
  }
});

// A partial line already sent to the card can never become a LEARNED line: the
// chunk after it is the rest of that line, not a new one (#89).
const REPLIES = [
  "Done LEARNED: not a fact\n",
  "Use apply.\nLEARNED: apps are queued\nok LEARNED: no\n  LEARNED: yes",
  "a\nLEAR\nLEARNED: x\nLEARNEDy\n",
];
const chunked = (text, size) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

test("a reply means the same thing at every chunk size (#89)", () => {
  assert.deepEqual(streamed([REPLIES[0]]), { visible: REPLIES[0], facts: [] });
  for (const reply of REPLIES) {
    const whole = streamed([reply]);
    for (let size = 1; size < reply.length; size++)
      assert.deepEqual(streamed(chunked(reply, size)), whole, `${JSON.stringify(reply)} in chunks of ${size}`);
  }
});

test("learned and chart agree at every chunk size (#89)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nixi-learned-chart-"));
  try {
    const reply = "Sizes:\n```nixi-chart\ntitle: S\na 1\n```\nDone LEARNED: x\nLEARNED: real\n";
    // The order bridge.js uses: chart downstream of learned, then finishLearned's flush.
    const run = (chunks) => {
      const learned = createLearnedFilter();
      const chart = createChartFilter(dir);
      let shown = chunks.map((chunk) => chart.push(learned.push(chunk))).join("");
      const end = learned.flush();
      shown += chart.push(end.visible) + chart.flush();
      return { shown, facts: end.facts };
    };
    const whole = run([reply]);
    assert.deepEqual(whole.facts, ["real"]);
    for (let size = 1; size < reply.length; size++)
      assert.deepEqual(run(chunked(reply, size)), whole, `chunks of ${size}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a final LEARNED line without a newline is still caught", () => {
  const out = streamed(["Done.\n  LEARN", "ED:  the bar is omarchy-shell  "]);
  assert.equal(out.visible, "Done.\n");
  assert.deepEqual(out.facts, ["the bar is omarchy-shell"]);
});

test("ordinary text streams through without waiting for a newline", () => {
  const filter = createLearnedFilter();
  assert.equal(filter.push("Press SUPER"), "Press SUPER");
  assert.equal(filter.push("+RETURN"), "+RETURN");
  assert.equal(filter.push("\nL"), "\n", "a line starting with L is held until it cannot be the marker");
  assert.equal(filter.push("ook here"), "Look here");
  assert.deepEqual(filter.flush(), { visible: "", facts: [] });
  const mention = streamed(["The word LEARNED: appears mid-line.\n"]);
  assert.equal(mention.visible, "The word LEARNED: appears mid-line.\n");
  assert.deepEqual(mention.facts, []);
});

test("facts are bounded, private, and appended atomically", async () => {
  const root = mkdtempSync(join(tmpdir(), "nixi-learned-"));
  const dir = join(root, "data");
  try {
    const long = "x".repeat(500);
    const out = streamed([`LEARNED: ${long}\n`]);
    assert.equal(out.facts[0].length, 300);
    assert.equal(await appendLearned(["one", "two", "three", "four", "five", "six"], dir, new Date("2026-09-15T10:00:00Z")), true);
    const file = join(dir, "LEARNED.md");
    const text = readFileSync(file, "utf8");
    assert.equal(text, "# Learned on this machine\n" + ["one", "two", "three", "four", "five"].map((f) => `- 2026-09-15: ${f}\n`).join(""));
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(await appendLearned(["seven"], dir, new Date("2026-09-16T10:00:00Z")), true);
    assert.ok(readFileSync(file, "utf8").endsWith("- 2026-09-15: five\n- 2026-09-16: seven\n"), "appends, never replaces");
    assert.deepEqual(readdirSync(dir), ["LEARNED.md"], "a temp file was left behind");
    writeFileSync(file, "y".repeat(270000));
    assert.equal(await appendLearned(["newest"], dir), true);
    const trimmed = readFileSync(file, "utf8");
    assert.equal(trimmed.length, 200000);
    assert.ok(trimmed.endsWith(": newest\n"), "trimming kept the oldest instead of the newest");
    assert.equal(await appendLearned([], dir), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a symlinked LEARNED.md is left alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nixi-learned-"));
  try {
    const target = join(dir, "elsewhere");
    writeFileSync(target, "untouched");
    symlinkSync(target, join(dir, "LEARNED.md"));
    assert.equal(await appendLearned(["fact"], dir), false);
    assert.equal(readFileSync(target, "utf8"), "untouched");
    assert.deepEqual(readdirSync(dir).sort(), ["LEARNED.md", "elsewhere"], "a temp file was left behind");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("appendLearned normalises whitespace, cuts to 300 chars, and drops empty facts", async () => {
  const root = mkdtempSync(join(tmpdir(), "nixi-learned-norm-"));
  const dir = join(root, "nested");
  const day = new Date("2026-09-15T10:00:00Z");
  try {
    assert.equal(await appendLearned([], dir, day), false);
    assert.equal(await appendLearned(["", "   ", "\n\t\r  "], dir, day), false);
    assert.equal(existsSync(join(dir, "LEARNED.md")), false, "empty facts should not create LEARNED.md");

    assert.equal(await appendLearned(["  uses\n  Thunderbird\r\n\tfor   mail  "], dir, day), true);
    assert.equal(await appendLearned(["  " + "a".repeat(350) + "\nextra"], dir, day), true);
    assert.equal(await appendLearned(["\n  ", "kept", "   "], dir, day), true);

    assert.equal(statSync(dir).mode & 0o777, 0o700);
    const file = join(dir, "LEARNED.md");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dir), ["LEARNED.md"], "a temp file was left behind");
    assert.equal(
      readFileSync(file, "utf8"),
      "# Learned on this machine\n" +
        "- 2026-09-15: uses Thunderbird for mail\n" +
        `- 2026-09-15: ${"a".repeat(300)}\n` +
        "- 2026-09-15: kept\n",
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("concurrent appendLearned calls are serialised without losing writes", async () => {
  const root = mkdtempSync(join(tmpdir(), "nixi-learned-conc-"));
  const pairDir = join(root, "pair");
  const burstDir = join(root, "burst");
  const day = new Date("2026-09-15T10:00:00Z");
  try {
    const pair = await Promise.all([
      appendLearned(["a"], pairDir, day),
      appendLearned(["b"], pairDir, day),
    ]);
    assert.deepEqual(pair, [true, true]);
    const pairText = readFileSync(join(pairDir, "LEARNED.md"), "utf8");
    assert.ok(pairText.includes("- 2026-09-15: a\n"), "lost write a");
    assert.ok(pairText.includes("- 2026-09-15: b\n"), "lost write b");

    const burst = await Promise.all(
      Array.from({ length: 12 }, (_, i) => appendLearned([`entry-${i}`], burstDir, day)),
    );
    assert.deepEqual(burst, Array(12).fill(true));
    const burstText = readFileSync(join(burstDir, "LEARNED.md"), "utf8");
    for (let i = 0; i < 12; i++) {
      assert.ok(burstText.includes(`- 2026-09-15: entry-${i}\n`), `lost entry-${i}`);
    }
    assert.equal(statSync(burstDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(burstDir, "LEARNED.md")).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(burstDir), ["LEARNED.md"], "a temp file was left behind");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a filesystem rejection does not wedge subsequent appendLearned writes", async () => {
  const root = mkdtempSync(join(tmpdir(), "nixi-learned-err-"));
  const blockedPath = join(root, "blocked");
  const otherDir = join(root, "other");
  const roDir = join(root, "readonly");
  const day = new Date("2026-09-15T10:00:00Z");
  try {
    writeFileSync(blockedPath, "not a directory");
    const [failed, behind] = await Promise.allSettled([
      appendLearned(["blocked"], blockedPath, day),
      appendLearned(["queued-behind"], otherDir, day),
    ]);
    assert.equal(failed.status, "rejected");
    assert.equal(behind.status, "fulfilled");
    assert.equal(behind.value, true);
    assert.equal(
      readFileSync(join(otherDir, "LEARNED.md"), "utf8"),
      "# Learned on this machine\n- 2026-09-15: queued-behind\n",
    );

    rmSync(blockedPath);
    assert.equal(await appendLearned(["recovered"], blockedPath, day), true);
    assert.equal(
      readFileSync(join(blockedPath, "LEARNED.md"), "utf8"),
      "# Learned on this machine\n- 2026-09-15: recovered\n",
    );

    if (process.getuid?.() !== 0) {
      assert.equal(await appendLearned(["initial"], roDir, day), true);
      chmodSync(roDir, 0o500);
      await assert.rejects(() => appendLearned(["denied"], roDir, day), { code: "EACCES" });
      chmodSync(roDir, 0o700);
      assert.equal(await appendLearned(["after-chmod"], roDir, day), true);
      assert.equal(
        readFileSync(join(roDir, "LEARNED.md"), "utf8"),
        "# Learned on this machine\n- 2026-09-15: initial\n- 2026-09-15: after-chmod\n",
      );
      assert.equal(statSync(join(roDir, "LEARNED.md")).mode & 0o777, 0o600);
      assert.deepEqual(readdirSync(roDir), ["LEARNED.md"], "a temp file was left behind");
    }
  } finally {
    if (existsSync(roDir)) chmodSync(roDir, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("Mechanic: the card never sees the LEARNED line, LEARNED.md gets the fact, and the user is told", async () => {
  const run = await runBridge({
    settings: { trust: "mechanic" },
    messages: [{ type: "prompt", text: "PLEASE_LEARN something" }],
  });
  const shown = run.events.filter((e) => e.type === "text").map((e) => e.text).join("");
  assert.equal(shown, "Use nixarchy apply.\n");
  assert.match(run.learnedAfter, /^# Learned on this machine\n- \d{4}-\d{2}-\d{2}: apps queue in apps\.nix\n$/);
  const events = run.events.map((e) => e.type);
  assert.ok(events.lastIndexOf("text") < events.indexOf("done"), "text arrived after done");
  // The write used to be invisible: stripped from the transcript, appended to
  // disk, and fed back into every later prompt with nothing shown (#51).
  const learned = run.events.find((e) => e.type === "learned");
  assert.ok(learned, `no learned event; got ${JSON.stringify(events)}`);
  assert.deepEqual(learned.facts, ["apps queue in apps.nix"]);
});

test("Guide records nothing: it promises your machine does not change (#51)", async () => {
  // LEARNED.md is a write, and one that steers later sessions -- nixi-context
  // reads it as a notes source and grounding.js prepends the result. #41 settled
  // that reading is not changing and writing is; that is why Guide keeps
  // unprompted reads and must not accumulate durable state behind a promise
  // that nothing changes.
  const run = await runBridge({ messages: [{ type: "prompt", text: "PLEASE_LEARN something" }] });
  assert.equal(run.events.find((e) => e.type === "ready").trust, "guide", "not the default trust");
  const shown = run.events.filter((e) => e.type === "text").map((e) => e.text).join("");
  assert.equal(shown, "Use nixarchy apply.\n", "Guide still strips the marker line");
  assert.equal(run.learnedAfter, null, "Guide wrote to LEARNED.md");
  assert.ok(!run.events.some((e) => e.type === "learned"),
    "Guide announced a fact it did not keep");
});
