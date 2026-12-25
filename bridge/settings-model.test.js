// #279 O10: the card's handling of the bridge's `settings` event. Conversation.qml cannot run under node, so
// the decision is SettingsModel.follow and the card only applies its answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// SettingsModel.js is shared with QML, so it is CommonJS like TourModel.js.
const { follow } = createRequire(import.meta.url)("../SettingsModel.js");
const event = (trust, permissionMode) => ({ type: "settings", trust, permissionMode, source: "file" });

test("the badge takes the level and mode the event carries", () => {
  assert.deepEqual(follow(event("guide", "permission"), "mechanic", "yolo"), { trust: "guide", permissionMode: "permission", cards: "clear" });
  assert.deepEqual(follow(event("mechanic", "permission"), "guide", "permission"), { trust: "mechanic", permissionMode: "permission", cards: "keep" });
  assert.deepEqual(follow(event("mechanic", "yolo"), "mechanic", "permission"), { trust: "mechanic", permissionMode: "yolo", cards: "unconfirmed" });
});

test("waiting cards follow what the bridge did with their requests", () => {
  // Guide: the bridge cancelled every one.
  assert.equal(follow(event("guide", "yolo"), "mechanic", "permission").cards, "clear");
  // YOLO coming on: the bridge answered all but the click-only ones.
  assert.equal(follow(event("mechanic", "yolo"), "guide", "yolo").cards, "unconfirmed");
  // Leaving YOLO, or an event for something else (a desktop switch): the bridge answered nothing.
  assert.equal(follow(event("mechanic", "permission"), "mechanic", "yolo").cards, "keep");
  assert.equal(follow(event("mechanic", "permission"), "mechanic", "permission").cards, "keep");
  assert.equal(follow(event("mechanic", "yolo"), "mechanic", "yolo").cards, "keep");
});

test("anything unknown is Guide and permission, as the bridge resolves it", () => {
  for (const bad of [undefined, null, {}, { trust: "MECHANIC", permissionMode: "YOLO" }, { trust: ["mechanic"], permissionMode: true }])
    assert.deepEqual(follow(bad, "mechanic", "yolo"), { trust: "guide", permissionMode: "permission", cards: "clear" });
});

test("Conversation.qml applies the answer for a settings event", () => {
  const qml = readFileSync(new URL("../Conversation.qml", import.meta.url), "utf8");
  assert.match(qml, /import "SettingsModel\.js" as SettingsModel/);
  const branch = qml.slice(qml.indexOf('event.type === "settings"'));
  // Whole lines in order: matching only the names let a call that never runs pass.
  assert.match(branch.slice(0, 600), /\n +var followed = SettingsModel\.follow\(event, trust, permissionMode\)\n +trust = followed\.trust\n +permissionMode = followed\.permissionMode\n +if \(followed\.cards === "clear"\) clearPermissions\(\)\n +else if \(followed\.cards === "unconfirmed"\) clearUnconfirmedPermissions\(\)\n/);
});

test("Conversation.qml drops the waiting cards on any trust ack that says Guide, saved or not", () => {
  const qml = readFileSync(new URL("../Conversation.qml", import.meta.url), "utf8");
  const branch = qml.slice(qml.indexOf('if (of === "trust") {'));
  assert.match(branch.slice(0, branch.indexOf("if (event.ok)")), /if \(trust === "guide"\) clearPermissions\(\)/);
});
