// #279 O10: the card's handling of the bridge's `settings` and `permission_end` events. Conversation.qml
// cannot run under node, so the decisions live in SettingsModel.js and the card only applies them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// SettingsModel.js is shared with QML, so it is CommonJS like TourModel.js.
const { follow, dismiss } = createRequire(import.meta.url)("../SettingsModel.js");
const event = (trust, permissionMode) => ({ type: "settings", trust, permissionMode, source: "file" });

test("the badge takes the level and mode the event carries", () => {
  assert.deepEqual(follow(event("guide", "permission"), "mechanic", "yolo"), { trust: "guide", permissionMode: "permission", cards: "clear" });
  assert.deepEqual(follow(event("mechanic", "permission"), "guide", "permission"), { trust: "mechanic", permissionMode: "permission", cards: "keep" });
  assert.deepEqual(follow(event("mechanic", "yolo"), "mechanic", "permission"), { trust: "mechanic", permissionMode: "yolo", cards: "keep" });
});

test("waiting cards follow what the bridge did with their requests", () => {
  // Guide: the bridge cancelled every one.
  assert.equal(follow(event("guide", "yolo"), "mechanic", "permission").cards, "clear");
  // YOLO coming on: the bridge may leave secret-path and click-only requests open, so permission_end removes
  // only the ones it really answered.
  assert.equal(follow(event("mechanic", "yolo"), "guide", "yolo").cards, "keep");
  // Leaving YOLO, or an event for something else (a desktop switch): the bridge answered nothing.
  assert.equal(follow(event("mechanic", "permission"), "mechanic", "yolo").cards, "keep");
  assert.equal(follow(event("mechanic", "permission"), "mechanic", "permission").cards, "keep");
  assert.equal(follow(event("mechanic", "yolo"), "mechanic", "yolo").cards, "keep");
});

test("dismiss removes only the card the bridge named, keeping secret-path cards open", () => {
  const empty = { id: "" };
  const secret = { id: "permission-1", title: "Read ~/.ssh/id_rsa" };
  const plain = { id: "permission-2", title: "Write ~/probe" };
  // Active card answered: promotes the next queued card.
  assert.deepEqual(dismiss(plain, [secret], "permission-2", empty), { pending: secret, queue: [], changed: true });
  // Queued card answered while secret card is active: secret card stays active.
  assert.deepEqual(dismiss(secret, [plain], "permission-2", empty), { pending: secret, queue: [], changed: true });
  // Last card answered: falls back to empty.
  assert.deepEqual(dismiss(plain, [], "permission-2", empty), { pending: empty, queue: [], changed: true });
  // Unknown id: untouched.
  assert.deepEqual(dismiss(secret, [plain], "permission-99", empty), { pending: secret, queue: [plain], changed: false });
});

test("anything unknown is Guide and permission, as the bridge resolves it", () => {
  for (const bad of [undefined, null, {}, { trust: "MECHANIC", permissionMode: "YOLO" }, { trust: ["mechanic"], permissionMode: true }])
    assert.deepEqual(follow(bad, "mechanic", "yolo"), { trust: "guide", permissionMode: "permission", cards: "clear" });
});

test("Conversation.qml applies the answer for settings and permission_end events", () => {
  const qml = readFileSync(new URL("../Conversation.qml", import.meta.url), "utf8");
  assert.match(qml, /import "SettingsModel\.js" as SettingsModel/);
  const branch = qml.slice(qml.indexOf('event.type === "settings"'));
  // Whole lines in order: matching only the names let a call that never runs pass.
  assert.match(branch.slice(0, 600), /\n +var followed = SettingsModel\.follow\(event, trust, permissionMode\)\n +trust = followed\.trust\n +permissionMode = followed\.permissionMode\n +if \(followed\.cards === "clear"\) clearPermissions\(\)\n +\} else if \(event\.type === "permission_end"\) \{\n +dismissPermission\(String\(event\.id \|\| ""\)\)\n/);
});

test("Conversation.qml drops the waiting cards on any trust ack that says Guide, saved or not", () => {
  const qml = readFileSync(new URL("../Conversation.qml", import.meta.url), "utf8");
  const branch = qml.slice(qml.indexOf('if (of === "trust") {'));
  assert.match(branch.slice(0, branch.indexOf("if (event.ok)")), /if \(trust === "guide"\) clearPermissions\(\)/);
});

test("Conversation.qml says Replying only while a question is open, and always hands the text on (#291)", () => {
  const qml = readFileSync(new URL("../Conversation.qml", import.meta.url), "utf8");
  const branch = /\} else if \(event\.type === "text"\) \{\n([\s\S]*?)\n +\} else if \(event\.type === "done"\)/.exec(qml);
  assert.ok(branch, "the text branch was not found");
  const receive = new Function("event", "waiting", "statusText", "appendReply", `${branch[1]}\nreturn statusText;`);
  for (const [waiting, before, after] of [[false, "", ""], [false, "Session lost", "Session lost"], [true, "Thinking…", "Replying…"]]) {
    const replies = [];
    const status = receive({ type: "text", text: "hi", messageId: "m1" }, waiting, before, (...args) => replies.push(args));
    assert.equal(status, after);
    assert.deepEqual(replies, [["hi", "m1"]]);
  }
});
