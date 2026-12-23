import { test } from "node:test";
import assert from "node:assert/strict";
import { isDesktopAction } from "./desktop-tool.js";

const tool = (name) => `mcp__ai-mirror__${name}`;

test("ai-mirror's acting tools are desktop actions (#259)", () => {
  for (const name of ["input", "a11y_act", "window", "launch"]) {
    assert.equal(isDesktopAction(tool(name), {}), true, name);
    assert.equal(isDesktopAction(tool(name)), true, `${name} with no input`);
  }
});

test("clipboard counts only when it writes (#259)", () => {
  assert.equal(isDesktopAction(tool("clipboard"), { action: "write", text: "x" }), true);
  assert.equal(isDesktopAction(tool("clipboard"), { action: "read" }), false);
  assert.equal(isDesktopAction(tool("clipboard"), {}), false);
  assert.equal(isDesktopAction(tool("clipboard")), false);
  assert.equal(isDesktopAction(tool("clipboard"), null), false);
});

test("read-only ai-mirror tools are not desktop actions (#259)", () => {
  for (const name of ["status", "screenshot", "windows", "a11y_tree", "a11y_find", "ocr", "terminal_read",
    "browser_read", "index", "wait", "events", "shell_state", "control", "watch", "point"])
    assert.equal(isDesktopAction(tool(name), { action: "write" }), false, name);
});

test("only the exact names count (#259)", () => {
  for (const name of ["mcp__other__input", "mcp__ai-mirror__input_extra", "mcp__ai-mirror__", "input", "Bash",
    "xmcp__ai-mirror__input", "MCP__AI-MIRROR__INPUT"])
    assert.equal(isDesktopAction(name, { action: "write" }), false, name);
});

test("a name that is not a string is never a desktop action (#259)", () => {
  for (const name of [undefined, null, 7, {}, ["mcp__ai-mirror__input"]])
    assert.equal(isDesktopAction(name, { action: "write" }), false);
});
