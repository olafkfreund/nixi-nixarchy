// #249: the Omarchy MCP adapter, driven over stdio against fake launchers only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { makeFakeOmarchy, STDERR_SENTINEL } from "./testing/fake-omarchy.js";
import { childTimeoutMs, scopeOf } from "./omarchy-mcp.js";
import { createServer } from "node:net";

const adapter = join(dirname(fileURLToPath(import.meta.url)), "omarchy-mcp.js");

// One adapter per test, under a temp HOME and XDG_RUNTIME_DIR.
function start({ desktopAgents = ["omarchy"], absentKey = false, settings = true, refuse = false, env = {}, nodeArgs = [], script } = {}) {
  const home = mkdtempSync(join(tmpdir(), "nixi-omarchy-mcp-"));
  const runtime = join(home, "run");
  mkdirSync(runtime, { mode: 0o700 });
  const path = makeFakeOmarchy(join(home, "omarchy"), { refuse });
  const log = join(home, "launcher.log");
  const settingsFile = join(home, ".config/omarchy/nixi.json");
  if (settings) {
    mkdirSync(dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify(absentKey ? {} : { desktopAgents }));
  }
  if (typeof script === "function") script = script(home);
  const child = spawn(process.execPath, [...nodeArgs, script ?? adapter], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: runtime, NIXI_OMARCHY_AGENT_PATH: path,
      NIXI_FAKE_OMARCHY_LOG: log, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let next = 1;
  const pending = new Map();
  createInterface({ input: child.stdout }).on("line", line => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 20000);
    pending.set(id, message => { clearTimeout(timer); resolve(message); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  const call = (name, args = {}, meta) => request("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
  const lines = () => existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  // Run lines; the fake's event lines (#251: ready, start, sigint, released, ...) carry "event".
  const runs = () => lines().filter(line => !line.event);
  const stop = () => { child.kill(); rmSync(home, { recursive: true, force: true }); };
  return { child, home, runtime, path, settingsFile, request, notify, call, runs, lines, stop, next: () => next };
}

const text = result => result.result.content.filter(c => c.type === "text").map(c => c.text).join("\n");

test("initialize names both desktop agents' roles; tools/list is exactly the option A surface", async () => {
  const a = start();
  try {
    const init = await a.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.match(init.result.instructions, /ai-mirror/);
    assert.match(init.result.instructions, /agent_desktop_ask/);
    assert.match(init.result.instructions, /browser/i);
    assert.deepEqual(init.result.capabilities, { tools: {} });
    a.notify("notifications/initialized");
    assert.deepEqual((await a.request("ping")).result, {});

    const { tools } = (await a.request("tools/list")).result;
    const shape = Object.fromEntries(tools.map(t => [t.name, {
      required: t.inputSchema.required ?? [], props: Object.keys(t.inputSchema.properties ?? {}),
    }]));
    assert.deepEqual(shape, {
      agent_desktop_ask: { required: ["message"], props: ["message", "wait", "timeout"] },
      agent_browser_open: { required: ["url"], props: ["url", "new_tab"] },
      agent_browser_controls: { required: [], props: ["all", "find", "role", "limit"] },
      agent_browser_press: { required: ["target"], props: ["target", "role", "text", "enter", "confirm"] },
      agent_browser_type: { required: ["text"], props: ["text"] },
      agent_browser_key: { required: ["keys"], props: ["keys", "confirm"] },
      agent_browser_scroll: { required: ["notches"], props: ["notches"] },
      agent_browser_read: { required: [], props: ["limit"] },
      agent_browser_back: { required: [], props: [] },
      agent_browser_forward: { required: [], props: [] },
      agent_browser_reload: { required: [], props: [] },
      agent_browser_tabs: { required: [], props: [] },
      agent_browser_quit: { required: [], props: [] },
      agent_browser_tab: { required: ["n"], props: ["n"] },
      agent_browser_close: { required: [], props: ["n"] },
      agent_browser_screenshot: { required: [], props: ["full", "jpeg"] },
      agent_browser_dialog: { required: ["action"], props: ["action", "text", "confirm"] },
      agent_browser_download: { required: ["target"], props: ["target", "confirm"] },
      // #251: the desktop tools, behind Nixi's grants.
      agent_desktop_windows: { required: [], props: ["foreground"] },
      agent_desktop_controls: { required: [], props: ["window", "find", "role", "limit", "foreground"] },
      agent_desktop_read: { required: [], props: ["window", "limit", "foreground"] },
      agent_desktop_press: { required: ["control"], props: ["control", "window", "role", "text", "enter", "confirm", "foreground"] },
      agent_desktop_type: { required: ["text"], props: ["text", "window", "foreground"] },
      agent_desktop_key: { required: ["keys"], props: ["keys", "window", "confirm", "foreground"] },
      agent_desktop_screenshot: { required: [], props: ["window", "jpeg", "foreground"] },
      agent_desktop_launch: { required: ["app_id"], props: ["app_id", "foreground"] },
      agent_desktop_borrow: { required: ["reason"], props: ["reason", "timeout"] },
      agent_desktop_show: { required: [], props: [] },
      agent_desktop_hide: { required: [], props: [] },
      agent_desktop_click: { required: ["x", "y"], props: ["x", "y", "button", "double", "foreground"] },
      agent_desktop_move: { required: ["x", "y"], props: ["x", "y", "foreground"] },
      agent_desktop_scroll: { required: ["notches"], props: ["notches", "x", "y", "horizontal", "foreground"] },
      agent_desktop_drag: { required: ["x1", "y1", "x2", "y2"], props: ["x1", "y1", "x2", "y2", "button", "steps", "foreground"] },
    });
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, "object", tool.name);
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} is closed`);
      if (tool.name === "agent_desktop_ask" || tool.name.startsWith("agent_browser_"))
        assert.ok(!("foreground" in (tool.inputSchema.properties ?? {})), `${tool.name} has no foreground`);
      assert.ok(tool.description, tool.name);
    }
    const byName = Object.fromEntries(tools.map(t => [t.name, t.inputSchema.properties]));
    assert.deepEqual(byName.agent_desktop_ask.timeout, { type: "integer", minimum: 1, maximum: 600 });
    assert.deepEqual(byName.agent_browser_scroll.notches.minimum, -100);
    assert.deepEqual(byName.agent_browser_dialog.action.enum, ["accept", "dismiss"]);
    assert.equal(byName.agent_browser_key.keys.maxItems, 16);
    // Never exposed (#251): watch, sequence, click-at, and no caller --out or crop anywhere.
    for (const verb of ["watch", "sequence", "click_at", "click-at"])
      assert.ok(!tools.some(t => t.name.includes(verb)), verb);
    for (const tool of tools) for (const prop of ["out", "crop", "region", "monitor", "command"])
      assert.ok(!(prop in (tool.inputSchema.properties ?? {})), `${tool.name} has no ${prop}`);

    for (const [name, args] of [
      ["agent_browser_controls", { limit: 2.5 }], ["agent_browser_controls", { limit: "3" }],
      ["agent_browser_scroll", { notches: 0 }], ["agent_browser_scroll", { notches: 101 }],
      ["agent_browser_scroll", { notches: -101 }], ["agent_browser_dialog", { action: "click" }],
      ["agent_desktop_ask", { message: "x", timeout: 601 }], ["agent_desktop_ask", {}],
      ["agent_browser_type", { text: "x".repeat(64 * 1024 + 1) }], ["agent_browser_press", { target: "x".repeat(4097) }],
      ["agent_browser_key", { keys: [] }], ["agent_browser_key", { keys: Array(17).fill("a") }],
    ]) assert.equal((await a.call(name, args)).result.isError, true, `${name} ${JSON.stringify(args).slice(0, 80)}`);
    assert.deepEqual(a.runs(), [], "no refused call ran the launcher");
  } finally { a.stop(); }
});

test("successful calls run the exact launcher, argv, stdin and OMARCHY_PATH", async () => {
  const a = start();
  try {
    const computer = join(a.path, "bin/omarchy-agent-computer");
    const browser = join(a.path, "bin/omarchy-agent-browser");
    const cases = [
      ["agent_desktop_ask", { message: "Please sign in", wait: true, timeout: 120 },
        computer, ["ask", "Please sign in", "--wait", "--timeout=120", "--json"], ""],
      ["agent_browser_type", { text: "secret words" }, browser, ["type", "-", "--json"], "secret words"],
      ["agent_browser_press", { target: "Search", text: "cats", enter: true }, browser,
        ["press", "Search", "--text=-", "--enter", "--json"], "cats"],
      ["agent_browser_open", { url: "example.com" }, browser, ["open", "https://example.com/", "--json"], ""],
      ["agent_browser_open", { url: "http://example.com/a?b=1", new_tab: true }, browser,
        ["open", "http://example.com/a?b=1", "--new-tab", "--json"], ""],
      ["agent_browser_controls", { all: true, find: "Log in", limit: 5 }, browser,
        ["controls", "--all", "--find=Log in", "--limit=5", "--json"], ""],
      ["agent_browser_key", { keys: ["ctrl+l", "Return"] }, browser, ["key", "ctrl+l", "Return", "--json"], ""],
      ["agent_browser_scroll", { notches: -3 }, browser, ["scroll", "-3", "--json"], ""],
      ["agent_browser_read", { limit: 1000 }, browser, ["read", "--limit=1000", "--json"], ""],
      ["agent_browser_back", {}, browser, ["back", "--json"], ""],
      ["agent_browser_tab", { n: 2 }, browser, ["tab", "2", "--json"], ""],
      ["agent_browser_close", {}, browser, ["close", "--json"], ""],
      ["agent_browser_dialog", { action: "accept", text: "ok", confirm: true }, browser,
        ["dialog", "accept", "--text=ok", "--confirm", "--json"], ""],
      ["agent_browser_download", { target: "Report.pdf", confirm: true }, browser,
        ["download", "Report.pdf", "--confirm", "--json"], ""],
    ];
    for (const [name, args, exe, argv, stdin] of cases) {
      const before = a.runs().length;
      const response = await a.call(name, args);
      assert.ok(!response.result.isError, `${name}: ${text(response)}`);
      assert.deepEqual(JSON.parse(text(response)), { ok: true, verb: argv[0] }, name);
      const runs = a.runs();
      assert.equal(runs.length, before + 1, name);
      const { exe: ranExe, argv: ranArgv, stdin: ranStdin, OMARCHY_PATH } = runs.at(-1);
      assert.deepEqual({ exe: ranExe, argv: ranArgv, stdin: ranStdin, OMARCHY_PATH }, { exe, argv, stdin, OMARCHY_PATH: a.path }, name);
    }

    // Screenshots: --out= inside the 0700 dir, an image block back, the file gone afterwards.
    const shot = await a.call("agent_browser_screenshot", { full: true });
    assert.ok(!shot.result.isError, text(shot));
    const run = a.runs().at(-1);
    const dir = join(a.runtime, "nixi-omarchy");
    assert.equal(run.exe, browser);
    assert.equal(run.argv[0], "screenshot");
    const out = run.argv.find(arg => arg.startsWith("--out="))?.slice("--out=".length);
    assert.equal(dirname(out), dir);
    assert.match(out, /\.png$/);
    assert.deepEqual(run.argv.slice(2), ["--full", "--json"]);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    const image = shot.result.content.find(c => c.type === "image");
    assert.equal(image.mimeType, "image/png");
    assert.ok(Buffer.from(image.data, "base64").subarray(1, 4).toString() === "PNG");
    assert.ok(!existsSync(out), "screenshot deleted");
    assert.deepEqual(readdirSync(dir), []);
  } finally { a.stop(); }
});

test("no socket: every scoped desktop tool is refused; no foreground on ask or the browser; the launcher never runs", async () => {
  const a = start();
  try {
    const { tools } = (await a.request("tools/list")).result;
    // #251: with no grant socket, the desktop tools behind a grant are refused before any launcher runs.
    for (const [name, args] of [["agent_desktop_windows", {}], ["agent_desktop_read", { window: "w" }],
      ["agent_desktop_press", { control: "OK", window: "w" }], ["agent_desktop_launch", { app_id: "a.desktop" }],
      ["agent_desktop_move", { x: 1, y: 1 }], ["agent_desktop_borrow", { reason: "x" }], ["agent_desktop_show", {}]]) {
      const response = await a.call(name, args);
      assert.equal(response.result.isError, true, name);
      assert.match(text(response), /grant/i, name);
    }
    assert.deepEqual(a.runs(), [], "no scoped call ran the launcher");
    for (const tool of tools.filter(t => t.name === "agent_desktop_ask" || t.name.startsWith("agent_browser_"))) {
      const args = Object.fromEntries((tool.inputSchema.required ?? []).map(key => [key,
        { message: "hi", url: "example.com", target: "x", text: "x", keys: ["a"], notches: 1, n: 1, action: "accept" }[key]]));
      for (const extra of [{ foreground: true }, { bogus: 1 }]) {
        const response = await a.call(tool.name, { ...args, ...extra });
        assert.equal(response.result.isError, true, `${tool.name} ${JSON.stringify(extra)}`);
      }
    }
    for (const [name, args] of [
      ["agent_desktop_ask", { message: "--foreground" }], ["agent_browser_press", { target: "-x" }],
      ["agent_browser_key", { keys: ["--foreground"] }], ["agent_browser_download", { target: "--folder=/tmp" }],
    ]) assert.equal((await a.call(name, args)).result.isError, true, `${name} ${JSON.stringify(args)}`);
    for (const verb of ["watch", "sequence", "click_at", "click-at"]) {
      const response = await a.call(`agent_desktop_${verb}`, {});
      assert.equal(response.error?.code, -32602, verb);
      assert.match(response.error.message, /unknown tool/i, verb);
    }
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "localhost:3000", "https://", "ftp://example.com"])
      assert.equal((await a.call("agent_browser_open", { url })).result.isError, true, url);
    assert.deepEqual(a.runs(), [], "no refused call ran the launcher");

    // --foreground as text values: it never reaches argv as a flag; --out never comes from the caller.
    for (const [name, args] of [
      ["agent_browser_type", { text: "--foreground" }], ["agent_browser_press", { target: "x", text: "--foreground" }],
      ["agent_browser_controls", { find: "--foreground", role: "--out=/tmp/x" }],
      ["agent_browser_dialog", { action: "accept", text: "--foreground --out=/tmp/x" }],
      ["agent_desktop_ask", { message: "say --foreground borrow" }],
    ]) assert.ok(!(await a.call(name, args)).result.isError, name);
    const runs = a.runs();
    assert.equal(runs.length, 5);
    for (const run of runs) {
      for (const arg of run.argv) {
        assert.ok(arg !== "--foreground" && !arg.startsWith("--foreground"), JSON.stringify(run.argv));
        assert.ok(arg !== "borrow", JSON.stringify(run.argv));
        assert.ok(!arg.startsWith("--out="), JSON.stringify(run.argv));
      }
      if (run.exe.endsWith("omarchy-agent-computer")) assert.equal(run.argv[0], "ask");
    }
  } finally { a.stop(); }
});

test("the switch: off in nixi.json, or no file, refuses before the launcher runs", async () => {
  for (const options of [{ desktopAgents: ["ai-mirror"] }, { desktopAgents: [] }, { absentKey: true },
    { settings: false }]) {
    const a = start(options);
    try {
      for (const [name, args] of [["agent_desktop_ask", { message: "hi" }], ["agent_browser_back", {}]]) {
        const response = await a.call(name, args);
        assert.equal(response.result.isError, true, JSON.stringify(options));
        assert.match(text(response), /Omarchy is switched off/);
      }
      assert.deepEqual(a.runs(), [], JSON.stringify(options));
      // Checked at the last moment: turning it on takes effect on the next call.
      mkdirSync(dirname(a.settingsFile), { recursive: true });
      writeFileSync(a.settingsFile, JSON.stringify({ desktopAgents: ["omarchy"] }));
      assert.ok(!(await a.call("agent_browser_back", {})).result.isError);
      assert.equal(a.runs().length, 1);
    } finally { a.stop(); }
  }
  // Unreadable settings fail closed.
  const a = start();
  try {
    writeFileSync(a.settingsFile, "{not json");
    assert.match(text(await a.call("agent_browser_back", {})), /Omarchy is switched off/);
    assert.deepEqual(a.runs(), []);
  } finally { a.stop(); }
});

test("no pin: every call is refused", async () => {
  const a = start({ env: { NIXI_OMARCHY_AGENT_PATH: "" } });
  try {
    const response = await a.call("agent_browser_back", {});
    assert.equal(response.result.isError, true);
    assert.match(text(response), /NIXI_OMARCHY_AGENT_PATH/);
    assert.deepEqual(a.runs(), []);
  } finally { a.stop(); }
});

test("notifications/cancelled kills the slow child", async () => {
  const a = start({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "30000" } });
  try {
    const id = a.next();
    a.call("agent_browser_read", {}).catch(() => {});
    let run;
    for (let i = 0; i < 100 && !(run = a.runs()[0]); i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(run, "the launcher started");
    process.kill(run.pid, 0);
    a.notify("notifications/cancelled", { requestId: id, reason: "test" });
    let alive = true;
    for (let i = 0; i < 100 && alive; i++) {
      await new Promise(r => setTimeout(r, 50));
      try { process.kill(run.pid, 0); } catch { alive = false; }
    }
    assert.equal(alive, false, "the child was killed");
  } finally { a.stop(); }
});

test("upstream refusals pass through as isError with stderr cut to 8 KiB", async () => {
  const a = start({ refuse: true });
  try {
    for (const [name, args] of [["agent_desktop_ask", { message: "hi" }], ["agent_browser_back", {}]]) {
      const response = await a.call(name, args);
      assert.equal(response.result.isError, true, name);
      const body = text(response);
      assert.ok(body.includes(STDERR_SENTINEL), name);
      assert.ok(Buffer.byteLength(body) <= 8 * 1024 + 200, `${name}: ${Buffer.byteLength(body)} bytes`);
    }
    assert.equal(a.runs().length, 2);
  } finally { a.stop(); }
});

// ---- Diff review r1.
test("a waiting ask without a timeout gets the launcher's 600 s default plus 10 s (F5)", () => {
  assert.equal(childTimeoutMs("agent_desktop_ask", { message: "x", wait: true }), 610000);
  assert.equal(childTimeoutMs("agent_desktop_ask", { message: "x", wait: true, timeout: 120 }), 130000);
  assert.equal(childTimeoutMs("agent_desktop_ask", { message: "x", timeout: 600 }), 610000);
  assert.equal(childTimeoutMs("agent_browser_read", {}), 60000);
});

test("a client that disconnects mid-screenshot still gets the image deleted (F6)", async () => {
  const a = start({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "30000" } });
  try {
    a.call("agent_browser_screenshot", {}).catch(() => {});
    const dir = join(a.runtime, "nixi-omarchy");
    let shot;
    for (const deadline = Date.now() + 5000; !shot && Date.now() < deadline; await new Promise(r => setTimeout(r, 20)))
      shot = existsSync(dir) && readdirSync(dir)[0];
    assert.ok(shot, "the launcher wrote its screenshot");
    const exited = new Promise(resolve => a.child.once("exit", resolve));
    a.child.stdin.end();
    await exited;
    assert.deepEqual(readdirSync(dir), [], "the screenshot was removed before the adapter exited");
  } finally { a.stop(); }
});

// ---- Diff review r2.
test("started through a symlink with --preserve-symlinks-main, the adapter still serves (r2 F4)", async () => {
  const a = start({ nodeArgs: ["--preserve-symlinks-main"], script: home => {
    const link = join(home, "bridge-link");   // a symlinked directory, as with /proc/self/cwd
    symlinkSync(dirname(adapter), link);
    return join(link, "omarchy-mcp.js");
  } });
  try {
    const listed = await a.request("tools/list", {});
    assert.ok(listed.result.tools.some(t => t.name === "agent_desktop_ask"));
  } finally { a.stop(); }
});

test("imported from a stdin module, the adapter neither serves nor throws (r2 F4)", () => {
  const run = spawnSync(process.execPath, ["--input-type=module", "-"], {
    input: `import { childTimeoutMs } from ${JSON.stringify(adapter)}; console.log(childTimeoutMs("agent_browser_read", {}));`,
    encoding: "utf8", timeout: 20000, env: { PATH: process.env.PATH, HOME: tmpdir() } });
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.trim(), "60000");
  assert.equal(run.status, 0);
});

// ---- #251: scopes and the proxy to the bridge's grant socket.
test("scopeOf: null for ask and the browser; foreground for foreground and the pointer tools; agent-desktop otherwise", async () => {
  const a = start();
  try {
    const { tools } = (await a.request("tools/list")).result;
    const pointer = ["borrow", "show", "hide", "click", "move", "scroll", "drag"].map(v => `agent_desktop_${v}`);
    for (const { name, inputSchema } of tools) {
      const expected = name === "agent_desktop_ask" || name.startsWith("agent_browser_") ? null
        : pointer.includes(name) ? "foreground" : "agent-desktop";
      assert.equal(scopeOf(name, {}), expected, name);
      if ("foreground" in (inputSchema.properties ?? {})) assert.equal(scopeOf(name, { foreground: true }), "foreground", name);
      assert.equal(scopeOf(name, { foreground: false }), expected, `${name} foreground false`);
    }
  } finally { a.stop(); }
});

// A test grant socket: records lines, answers run with a canned result unless told to hold.
async function grantServer(home, { hold = false } = {}) {
  const path = join(home, "g.sock");
  const lines = [];
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    createInterface({ input: socket }).on("line", line => {
      const message = JSON.parse(line);
      lines.push(message);
      if (message.op === "hello") socket.write(JSON.stringify({ op: "welcome" }) + "\n");
      if (message.op === "run" && !hold)
        socket.write(JSON.stringify({ op: "result", call: message.call, content: [{ type: "text", text: "from the bridge" }] }) + "\n");
    });
    socket.on("error", () => {});
  });
  await new Promise(resolve => server.listen(path, resolve));
  const until = async (predicate, label) => {
    for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 20)); }
    throw new Error(`timed out waiting for ${label}`);
  };
  return { path, lines, until, close: () => { for (const s of sockets) s.destroy(); server.close(); } };
}
const socketEnv = path => ({ NIXI_GRANT_SOCKET: path, NIXI_GRANT_TOKEN: "tok-251" });
const meta = id => ({ "claudecode/toolUseId": id });

test("socket mode: hello is sent at startup, with no call made", async () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-omarchy-sock-"));
  const g = await grantServer(home);
  const a = start({ env: socketEnv(g.path) });
  try {
    await g.until(() => g.lines.some(l => l.op === "hello"), "hello");
    assert.deepEqual(g.lines[0], { op: "hello", token: "tok-251" });
  } finally { a.stop(); g.close(); rmSync(home, { recursive: true, force: true }); }
});

test("socket mode: every call is sent as run with its toolUseId, and the adapter never runs a launcher", async () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-omarchy-sock-"));
  const g = await grantServer(home);
  const a = start({ env: socketEnv(g.path) });
  try {
    await g.until(() => g.lines.some(l => l.op === "hello"), "hello");
    for (const [name, args] of [["agent_browser_back", {}], ["agent_desktop_ask", { message: "hi" }],
      ["agent_desktop_windows", { foreground: true }]]) {
      const response = await a.call(name, args, meta(`toolu_${name}`));
      assert.equal(response.result.isError, undefined, name);
      assert.equal(text(response), "from the bridge");
      const run = g.lines.filter(l => l.op === "run").at(-1);
      assert.deepEqual({ ...run, call: undefined }, { op: "run", call: undefined, toolUseId: `toolu_${name}`, tool: name, args });
    }
    assert.deepEqual(a.runs(), [], "the adapter spawned nothing");
  } finally { a.stop(); g.close(); rmSync(home, { recursive: true, force: true }); }
});

test("socket mode: refused without a toolUseId, with no bridge listening, and with only one grant variable", async () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-omarchy-sock-"));
  const g = await grantServer(home);
  const a = start({ env: socketEnv(g.path) });
  try {
    await g.until(() => g.lines.some(l => l.op === "hello"), "hello");
    for (const m of [undefined, {}, { "claudecode/toolUseId": 7 }]) {
      const response = await a.call("agent_browser_back", {}, m);
      assert.equal(response.result.isError, true, JSON.stringify(m));
      assert.match(text(response), /toolUseId|tie/i);
    }
    assert.equal(g.lines.filter(l => l.op === "run").length, 0);
  } finally { a.stop(); g.close(); }
  const missing = start({ env: socketEnv(join(home, "nobody.sock")) });
  try {
    const response = await missing.call("agent_browser_back", {}, meta("t1"));
    assert.equal(response.result.isError, true);
    assert.match(text(response), /bridge/i);
    assert.deepEqual(missing.runs(), []);
  } finally { missing.stop(); }
  for (const env of [{ NIXI_GRANT_SOCKET: join(home, "g.sock") }, { NIXI_GRANT_TOKEN: "tok" }]) {
    const half = start({ env });
    try {
      const response = await half.call("agent_browser_back", {}, meta("t1"));
      assert.equal(response.result.isError, true, JSON.stringify(env));
      assert.deepEqual(half.runs(), [], JSON.stringify(env));
    } finally { half.stop(); }
  }
  rmSync(home, { recursive: true, force: true });
});

test("socket mode: notifications/cancelled sends cancel; a closed socket finishes pending calls; stdin close exits", async () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-omarchy-sock-"));
  const g = await grantServer(home, { hold: true });
  const a = start({ env: socketEnv(g.path) });
  try {
    await g.until(() => g.lines.some(l => l.op === "hello"), "hello");
    const id = a.next();
    const pending = a.call("agent_browser_read", {}, meta("t1"));
    await g.until(() => g.lines.some(l => l.op === "run"), "run");
    a.notify("notifications/cancelled", { requestId: id, reason: "test" });
    await g.until(() => g.lines.some(l => l.op === "cancel"), "cancel");
    assert.equal(g.lines.find(l => l.op === "cancel").call, g.lines.find(l => l.op === "run").call);
    const second = a.call("agent_browser_read", {}, meta("t2"));
    await g.until(() => g.lines.filter(l => l.op === "run").length === 2, "second run");
    g.close();
    const response = await second;
    assert.equal(response.result.isError, true);
    assert.match(text(response), /bridge went away/);
    pending.catch(() => {});
    const exited = new Promise(resolve => a.child.on("exit", resolve));
    a.child.stdin.end();
    assert.equal(await Promise.race([exited.then(() => "exited"), new Promise(r => setTimeout(() => r("hung"), 3000))]), "exited");
  } finally { a.stop(); rmSync(home, { recursive: true, force: true }); }
});

test("no socket: a cancelled browser child gets one SIGINT, then is released, even when stdin close follows", async () => {
  const a = start({ env: { NIXI_FAKE_OMARCHY_SLEEP_MS: "30000", NIXI_FAKE_OMARCHY_SLOW_INT_MS: "200" } });
  try {
    const id = a.next();
    a.call("agent_browser_read", {}).catch(() => {});
    let run;
    for (let i = 0; i < 100 && !(run = a.runs()[0]); i++) await new Promise(r => setTimeout(r, 50));
    for (let i = 0; i < 100 && !a.lines().some(l => l.event === "ready"); i++) await new Promise(r => setTimeout(r, 20));
    a.notify("notifications/cancelled", { requestId: id, reason: "test" });
    a.child.stdin.end();
    await new Promise(resolve => a.child.on("exit", resolve));
    for (let i = 0; i < 50 && !a.lines().some(l => l.event === "released"); i++) await new Promise(r => setTimeout(r, 20));
    const events = a.lines().filter(l => l.pid === run.pid && l.event).map(l => l.event);
    assert.deepEqual(events.filter(e => e === "sigint"), ["sigint"]);
    assert.ok(events.includes("released"));
    assert.ok(!events.includes("landed"));
  } finally { a.stop(); }
});

// #195: agent_desktop_signin is the adapter's own closed schema entry, listed only with the card and the socket,
// handled before the TOOLS check and forwarded over the grant socket like any tool.
test("sign-in tool: listed with NIXI_SIGNIN_CARD=1 and the socket, forwarded as run; absent and unknown otherwise", async () => {
  const home = mkdtempSync(join(tmpdir(), "nixi-omarchy-signin-"));
  const g = await grantServer(home);
  const a = start({ env: { ...socketEnv(g.path), NIXI_SIGNIN_CARD: "1" } });
  try {
    await g.until(() => g.lines.some(l => l.op === "hello"), "hello");
    const init = await a.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.match(init.result.instructions, /For a sign-in, call agent_desktop_signin/);
    const { tools } = (await a.request("tools/list")).result;
    const signin = tools.find(t => t.name === "agent_desktop_signin");
    assert.deepEqual(signin.inputSchema, { type: "object", required: ["window", "reason"], additionalProperties: false,
      properties: { window: { type: "string", minLength: 1, maxLength: 200 }, reason: { type: "string", minLength: 1, maxLength: 500 } } });
    const args = { window: "0xb1", reason: "sign in", host: "evil.example" };
    const response = await a.call("agent_desktop_signin", args, meta("toolu_s1"));
    assert.equal(text(response), "from the bridge");
    const run = g.lines.filter(l => l.op === "run").at(-1);
    assert.deepEqual({ ...run, call: undefined }, { op: "run", call: undefined, toolUseId: "toolu_s1", tool: "agent_desktop_signin", args });
    assert.deepEqual(a.runs(), [], "the adapter spawned nothing");
  } finally { a.stop(); g.close(); }
  for (const env of [socketEnv(g.path), { NIXI_SIGNIN_CARD: "1" }]) {
    const off = start({ env });
    try {
      const init = await off.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
      assert.ok(!init.result.instructions.includes("agent_desktop_signin"), JSON.stringify(env));
      assert.ok(!(await off.request("tools/list")).result.tools.some(t => t.name === "agent_desktop_signin"), JSON.stringify(env));
      const response = await off.call("agent_desktop_signin", { window: "x", reason: "y" }, meta("toolu_s2"));
      assert.match(response.error.message, /^Unknown tool/, JSON.stringify(env));
      assert.deepEqual(off.runs(), []);
    } finally { off.stop(); }
  }
  rmSync(home, { recursive: true, force: true });
});

test("a FIFO in place of nixi.json counts as switched off and does not freeze the adapter (#279)", async () => {
  const a = start();
  try {
    rmSync(a.settingsFile);
    execFileSync("mkfifo", [a.settingsFile]);
    assert.match(text(await a.call("agent_browser_back", {})), /Omarchy is switched off/);
    assert.equal(a.runs().length, 0);
  } finally { a.child.kill("SIGKILL"); a.stop(); }
});
