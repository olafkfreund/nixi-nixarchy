// Runs the real bridge.js against testing/fake-agent.js and returns what the
// agent received. Shared by the bridge's behavioural tests.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const bridge = join(here, "..", "bridge.js");
const fakeAgent = join(here, "fake-agent.js");

function executable(path, body) {
  writeFileSync(path, body, { mode: 0o700 });
}

// options.context: text the stub nixi-context prints (null = no stub on PATH)
// options.configDir: create ~/.config/nixi before starting
// options.codexProjectDir: also create ~/.config/nixi/.codex
// options.hyprctl: a stub hyprctl on PATH. It appends its arguments to
//   <home>/hyprctl.log; `configerrors` prints "error: bad bind" while
//   ~/.config/hypr/bindings.lua contains BROKEN, then <home>/hypr-baseline-errors.
// options.files: { "relative/path": "text" } created under HOME before start
// options.messages: stdin messages sent in order, each after the previous turn.
//   An "undo" waits for its notice. A function is called as fn({ home, events })
//   between messages, to change or read files while the bridge is running. It also
//   gets `until(predicate, label)` and `write(message)`, which sends without waiting.
export async function runBridge(options = {}) {
  const home = mkdtempSync(join(tmpdir(), "nixi-bridge-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  // resolveExecutable() insists on a real harness binary; the fake agent never runs it.
  executable(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
  executable(join(bin, "codex"), "#!/bin/sh\nexit 0\n");
  executable(join(bin, "opencode"), "#!/bin/sh\nexit 0\n");
  if (options.context !== null && options.context !== undefined) {
    executable(join(bin, "nixi-context"),
      `#!/bin/sh\nprintf '%s\\n' "$*" > "${join(home, "context-args")}"\ncat <<'NIXI_EOF'\n${options.context}\nNIXI_EOF\n`);
  }
  if (options.hyprctl) {
    executable(join(bin, "hyprctl"), `#!/bin/sh
echo "$*" >> "${join(home, "hyprctl.log")}"
if [ "$1" = configerrors ]; then
  grep -qs BROKEN "${join(home, ".config", "hypr", "bindings.lua")}" && echo "error: bad bind"
  cat "${join(home, "hypr-baseline-errors")}" 2>/dev/null
fi
exit 0
`);
  }
  for (const [path, text] of Object.entries(options.files || {})) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  }
  // options.prepare(home): anything options.files cannot make before the start (a link, a folder).
  options.prepare?.(home);
  if (options.configDir) mkdirSync(join(home, ".config", "nixi"), { recursive: true });
  // options.codexProjectDir: plant <cwd>/.codex, the directory codex reads a
  // project config layer from and Nixi never creates (#74).
  if (options.codexProjectDir) mkdirSync(join(home, ".config", "nixi", ".codex"), { recursive: true });
  if (options.settings) {
    mkdirSync(join(home, ".config", "omarchy"), { recursive: true });
    writeFileSync(join(home, ".config", "omarchy", "nixi.json"), JSON.stringify(options.settings));
  }
  const log = join(home, "agent.log");
  // #251: every run gets a private XDG_RUNTIME_DIR under its temp HOME, set after options.env so no caller can
  // point a bridge at the live /run/user dir (where it would create a grant socket). A caller reads it from the
  // run context or the result.
  const callerRuntime = options.env?.XDG_RUNTIME_DIR;
  if (callerRuntime !== undefined && !resolve(callerRuntime).startsWith(resolve(tmpdir()) + "/"))
    throw new Error("runBridge: an XDG_RUNTIME_DIR outside tmpdir() is never allowed; use the run's own runtime");
  const runtime = join(home, "run");
  mkdirSync(runtime, { mode: 0o700 });
  // options.grantDirUnsafe (#251): a group-readable nixi-grants folder, so the bridge refuses to make a socket.
  if (options.grantDirUnsafe) { mkdirSync(join(runtime, "nixi-grants")); chmodSync(join(runtime, "nixi-grants"), 0o755); }
  const env = {
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    NIXI_AGENT: "claude",
    NIXI_ACP_COMMAND: JSON.stringify([process.execPath, fakeAgent]),
    FAKE_AGENT_LOG: log,
    // Always explicit: a machine with nixi installed has the real nixi-context
    // on PATH, which silently grounded the "missing nixi-context" test.
    NIXI_CONTEXT_COMMAND: JSON.stringify([options.context === null || options.context === undefined
      ? join(home, "no-such-nixi-context") : join(bin, "nixi-context")]),
    ...(options.env || {}),
    XDG_RUNTIME_DIR: runtime,
  };
  if (!env.XDG_RUNTIME_DIR.startsWith(home + "/")) throw new Error("runBridge: XDG_RUNTIME_DIR is not under the temp HOME");
  // options.script (#195): a copy of bridge.js built by copyWith for a red; the real one otherwise.
  const child = spawn(process.execPath, [options.script ?? bridge], { env, stdio: ["pipe", "pipe", "pipe"] });
  // options.early: [{ after: ms, message }] written that long after spawn, before ready.
  for (const { after, message } of options.early || [])
    setTimeout(() => child.stdin.write(JSON.stringify(message) + "\n"), after);
  const events = [];
  let exited = false;
  child.on("exit", () => { exited = true; });
  let permissionFailure = null;
  const waiters = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    events.push(event);
    // options.onPermission answers a permission prompt the way the card would.
    if (event.type === "permission" && options.onPermission) {
      // May return a list; a number in it waits that many ms before the next message.
      (async () => {
        try {
          for (const m of [].concat(options.onPermission(event))) {
            if (typeof m === "number") await new Promise((r) => setTimeout(r, m));
            else child.stdin.write(JSON.stringify(m) + "\n");
          }
        } catch (error) { permissionFailure = error; }
      })();
    }
    for (const waiter of waiters.splice(0)) waiter();
  });
  const until = (predicate, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}; events: ${JSON.stringify(events)}`)), 15000);
    const check = () => {
      const found = events.find(predicate);
      if (found) { clearTimeout(timer); resolve(found); } else waiters.push(check);
    };
    check();
  });
  try {
    const ready = await until((e) => e.type === "ready" || e.type === "fatal", "ready");
    if (ready.type === "fatal") throw new Error(`bridge fatal: ${ready.message}`);
    let turns = 0;
    for (const message of options.messages || []) {
      if (typeof message === "function") { await message({ home, runtime, events, exited: () => exited, until, send: (m) => child.stdin.write(JSON.stringify(m) + "\n"), write: (m) => child.stdin.write(JSON.stringify(m) + "\n"), end: () => child.stdin.end() }); continue; }
      child.stdin.write(JSON.stringify(message) + "\n");
      if (message.type === "prompt") {
        const target = ++turns;
        // A failed turn ends with an error rather than done.
        await until(() => events.filter((e) => e.type === "done" || e.type === "error").length >= target, `turn ${target}`);
      } else if (message.type === "undo") {
        const count = events.filter((e) => e.type === "notice").length;
        await until(() => events.filter((e) => e.type === "notice").length > count, "undo notice");
      } else if (message.type === "trust" || message.type === "permission_mode") {
        // One ack shape since #44: { type: "ack", of, ok }. `of` matches the
        // inbound message type, so waiting for a reply is the same expression
        // whatever was asked -- which is the point of collapsing the triples.
        const acks = () => events.filter((e) => e.type === "ack" && e.of === message.type).length;
        const count = acks();
        await until(() => acks() > count, `${message.type} acknowledgement`);
      }
    }
    const agent = existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
      : [];
    if (permissionFailure) throw permissionFailure;
    checkGrantEnv(agent, runtime, options.grantDirUnsafe === true);
    const contextArgsPath = join(home, "context-args");
    const settingsPath = join(home, ".config", "omarchy", "nixi.json");
    const learnedPath = join(home, ".local", "share", "nixi", "LEARNED.md");
    return {
      home,
      runtime,
      events,
      agent,
      contextArgs: existsSync(contextArgsPath) ? readFileSync(contextArgsPath, "utf8").trim() : null,
      learnedAfter: existsSync(learnedPath) ? readFileSync(learnedPath, "utf8") : null,
      settingsAfter: existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : null,
    };
  } finally {
    child.kill("SIGTERM");
    // The bridge can still be writing under HOME while it exits: retry ENOTEMPTY.
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

// #251: an attached omarchy server's grant socket must be under this run's private runtime dir; with no omarchy
// server, no server env may carry a grant variable. Never looks at other runs' directories.
function checkGrantEnv(agent, runtime, socketOff = false) {
  for (const session of agent.filter(e => e.method === "newSession")) {
    for (const server of session.mcpServers || []) {
      const vars = Object.fromEntries((server.env || []).map(e => [e.name, e.value]));
      if (server.name === "omarchy" && !socketOff) {
        if (typeof vars.NIXI_GRANT_SOCKET !== "string" || !vars.NIXI_GRANT_SOCKET.startsWith(join(runtime, "nixi-grants") + "/"))
          throw new Error("runBridge: the grant socket is not under the run's private runtime dir");
      } else if ("NIXI_GRANT_SOCKET" in vars || "NIXI_GRANT_TOKEN" in vars) {
        throw new Error(`runBridge: ${server.name} carries a grant variable`);
      }
    }
  }
}
