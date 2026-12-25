import { test } from "node:test";
import assert from "node:assert/strict";
import { desktopAgentOf, desktopStepOf } from "./desktop-tool.js";

const tool = (name) => `mcp__ai-mirror__${name}`;
const omarchy = (name) => `mcp__omarchy__${name}`;

test("ai-mirror's acting tools are desktop actions (#259)", () => {
  for (const name of ["input", "a11y_act", "window", "launch"]) {
    assert.equal(desktopAgentOf(tool(name), {}), "ai-mirror", name);
    assert.equal(desktopAgentOf(tool(name)), "ai-mirror", `${name} with no input`);
  }
});

test("Omarchy's acting tools are desktop actions (#249)", () => {
  for (const name of ["agent_desktop_ask", ...["open", "press", "type", "key", "scroll", "back", "forward", "reload",
    "tab", "close", "quit", "dialog", "download"].map((verb) => `agent_browser_${verb}`)]) {
    assert.equal(desktopAgentOf(omarchy(name), {}), "omarchy", name);
    assert.equal(desktopAgentOf(omarchy(name)), "omarchy", `${name} with no input`);
  }
});

test("Omarchy's read-only browser tools are not marked (#249)", () => {
  for (const name of ["controls", "read", "screenshot", "tabs"])
    assert.equal(desktopAgentOf(omarchy(`agent_browser_${name}`), { action: "write" }), null, name);
});

test("Omarchy's agent_desktop acting tools are marked; windows, controls, read and screenshot are not (#251)", () => {
  for (const verb of ["press", "type", "key", "launch", "click", "move", "scroll", "drag", "borrow", "show", "hide"]) {
    assert.equal(desktopAgentOf(omarchy(`agent_desktop_${verb}`), {}), "omarchy", verb);
    assert.equal(desktopAgentOf(omarchy(`agent_desktop_${verb}`)), "omarchy", `${verb} with no input`);
  }
  for (const verb of ["windows", "controls", "read", "screenshot"])
    assert.equal(desktopAgentOf(omarchy(`agent_desktop_${verb}`), { foreground: true }), null, verb);
});

test("clipboard counts only when it writes (#259)", () => {
  assert.equal(desktopAgentOf(tool("clipboard"), { action: "write", text: "x" }), "ai-mirror");
  assert.equal(desktopAgentOf(tool("clipboard"), { action: "read" }), null);
  assert.equal(desktopAgentOf(tool("clipboard"), {}), null);
  assert.equal(desktopAgentOf(tool("clipboard")), null);
  assert.equal(desktopAgentOf(tool("clipboard"), null), null);
});

test("read-only ai-mirror tools are not desktop actions (#259)", () => {
  for (const name of ["status", "screenshot", "windows", "a11y_tree", "a11y_find", "ocr", "terminal_read",
    "browser_read", "index", "wait", "events", "shell_state", "control", "watch", "point"])
    assert.equal(desktopAgentOf(tool(name), { action: "write" }), null, name);
});

test("only the exact names count (#259, #249)", () => {
  for (const name of ["mcp__other__input", "mcp__ai-mirror__input_extra", "mcp__ai-mirror__", "input", "Bash",
    "xmcp__ai-mirror__input", "MCP__AI-MIRROR__INPUT", "mcp__omarchy__agent_browser_open_extra",
    "mcp__omarchy__agent_desktop_windows", "mcp__omarchy__", "mcp__other__agent_browser_open", "agent_browser_open"])
    assert.equal(desktopAgentOf(name, { action: "write" }), null, name);
});

test("a name that is not a string is never a desktop action (#259)", () => {
  for (const name of [undefined, null, 7, {}, ["mcp__ai-mirror__input"]])
    assert.equal(desktopAgentOf(name, { action: "write" }), null);
});

test("desktopStepOf: act, look or neither (#277)", () => {
  const table = [
    ...["input", "a11y_act", "window", "launch"].map((name) => [tool(name), {}, "act"]),
    ...["wait", "a11y_find", "a11y_tree", "windows", "screenshot", "ocr", "terminal_read", "shell_state", "events"]
      .map((name) => [tool(name), {}, "look"]),
    [tool("clipboard"), { action: "read" }, "look"],
    [tool("clipboard"), { action: "write" }, "act"],
    [tool("clipboard"), {}, null],
    [tool("watch"), { action: "status" }, "look"],
    [tool("watch"), { action: "start" }, null],
    [tool("input"), { screenshot: false }, "act"],
    [tool("input"), { screenshot: true }, "look"],
    [tool("input"), { confirm: { window: "x" } }, "look"],
    [tool("input"), { confirm: null }, "act"],
    ...["windows", "controls", "read", "screenshot"].map((verb) => [omarchy(`agent_desktop_${verb}`), {}, "look"]),
    ...["controls", "read", "tabs", "screenshot"].map((verb) => [omarchy(`agent_browser_${verb}`), {}, "look"]),
    [omarchy("agent_desktop_press"), {}, "act"],
    [omarchy("agent_browser_open"), {}, "act"],
    [omarchy("agent_desktop_signin"), {}, null],
    ...["show", "hide", "borrow", "ask"].map((verb) => [omarchy(`agent_desktop_${verb}`), {}, null]),
    ...["close", "quit"].map((verb) => [omarchy(`agent_browser_${verb}`), {}, null]),
    ["Bash", {}, null],
    [undefined, {}, null],
  ];
  for (const [name, input, step] of table)
    assert.equal(desktopStepOf(name, input), step, `${name} ${JSON.stringify(input)}`);
});
