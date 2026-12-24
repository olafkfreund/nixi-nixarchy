// #251: the bridge runs Omarchy's launchers itself (spec §7). The adapter only forwards run and cancel over the
// grant socket. The bridge holds each child as a ChildProcess, so a signal never reaches a reused pid, and its
// exit proves the child ended. A dead or replaced adapter cannot leave a launcher outside Stop.
import { finishCall, prepareCall, scopeOf, startChild } from "./omarchy-mcp.js";
import { resolveOmarchyAgent } from "./harness-policy.js";

// The launcher env is an allowlist from the bridge's env: display, session, locale and path. Never the whole env,
// which holds the companion's, keys included.
export const LAUNCHER_ENV_NAMES = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ",
  "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XDG_SESSION_ID", "XDG_CURRENT_DESKTOP", "XDG_DATA_DIRS", "XDG_CONFIG_DIRS",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "WAYLAND_DISPLAY", "DISPLAY",
  "HYPRLAND_INSTANCE_SIGNATURE", "DBUS_SESSION_BUS_ADDRESS"];

export function launcherEnv(source, pin) {
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    // NIXI_FAKE_OMARCHY_* is the test launcher's route; the real launchers ignore it.
    if (LAUNCHER_ENV_NAMES.includes(name) || name.startsWith("LC_") || name.startsWith("NIXI_FAKE_OMARCHY_")) env[name] = value;
  }
  env.NIXI_OMARCHY_AGENT_PATH = pin;
  env.OMARCHY_PATH = pin;
  return env;
}

const refused = text => ({ content: [{ type: "text", text: `Refused: ${text}` }], isError: true });
const QUIT_STOP_MS = 500; // quit is stopped at 500 ms and killed by 1 s: its cap

// #195: the bridge's own launches (runInternal) are registered under this conn. Its connId is a string, so no
// adapter connection (a number) can collide with it.
export const INTERNAL = { connId: "internal" };
// #195: the closed table of the bridge's own launches. The argv comes from here plus one checked window id, never
// from model text, so prepareCall and the model-facing schemas do not change.
const INTERNAL_VERBS = {
  show: { exe: "computer", argv: () => ["show", "--json"] },
  hide: { exe: "computer", argv: () => ["hide", "--json"] },
  windows: { exe: "computer", argv: () => ["windows", "--own", "--json"] },
  tabs: { exe: "browser", argv: () => ["tabs", "--json"] },
  read: { exe: "computer", argv: id => ["read", "--own", "--window", id, "--limit", "2000", "--json"], window: true },
};
const WINDOW_ID = /^[^-\s]\S{0,199}$/;
// #195: the model's tools that change what the owner sees; the desk records them (Design 2 and 14).
const DESK_TOOLS = new Set(["agent_desktop_show", "agent_desktop_hide", "agent_desktop_borrow"]);

export function createRunner({ broker, admit, bindTurn, env, pause = async () => {}, timeoutOf, onDesk = () => {}, signin = null }) {
  const waiting = new Map(); // key -> { conn, call }
  const running = new Map(); // key -> { entry, scope, conn }
  // Keyed by the connection and the call: a replacement adapter reuses JSON-RPC ids (r5 H3).
  const keyOf = (conn, call) => `${conn.connId}\0${typeof call}:${call}`;

  async function run(conn, { call, toolUseId, tool, args }) {
    // #195: the sign-in is not a launcher tool: TOOLS and prepareCall do not know it.
    if (tool === "agent_desktop_signin" && signin) return signin.start(conn, { call, toolUseId, args });
    const prepared = prepareCall(tool, args ?? {}, env);
    if (prepared.refused) return prepared.refused;
    // #195: while a sign-in is open no brokered call binds a turn or asks for a grant.
    const early = signin && signin.pausedReason(); if (early) return refused(early); // guard:pause-early
    if (timeoutOf) prepared.timeoutMs = Math.min(prepared.timeoutMs, timeoutOf(tool, args));
    const scope = scopeOf(tool, args);
    const key = keyOf(conn, call);
    if (waiting.has(key) || running.has(key)) return refused("this call is already running");
    waiting.set(key, { conn, call });
    let entry;
    try {
      const bound = await bindTurn(toolUseId, tool);
      if (!bound?.ok) return refused(bound?.why || "Nixi could not tie this call to a turn");
      if (!waiting.has(key)) return refused("the call was cancelled"); // withdrawn during the bind hold: no card
      let seen = null;
      if (scope) {
        const lease = await broker.request(scope, bound.turn, conn.connId, call);
        if (!lease.ok) return refused(lease.why);
        seen = lease.epoch;
      }
      await pause("granted");
      // One synchronous section, no await: recheck everything, then spawn and register.
      if (!waiting.has(key)) return refused("the call was cancelled");
      if (scope && broker.epochOf(scope) !== seen) return refused("the grant ended before the call could start"); // guard:epoch
      const admitted = admit(scope, bound.turn);
      if (admitted !== true) return refused(admitted);
      const stopped = signin && signin.pausedReason(); if (stopped) return refused(stopped); // guard:pause
      entry = startChild(prepared, env, () => { running.delete(key); if (DESK_TOOLS.has(tool)) onDesk({ tool, phase: "exit", entry }); });
      running.set(key, { entry, scope, conn }); // guard:register
      if (DESK_TOOLS.has(tool)) onDesk({ tool, phase: "spawned", entry });
      waiting.delete(key);
      if (scope) broker.used(scope);
    } finally {
      if (!entry) waiting.delete(key);
    }
    await pause("child-spawned");
    const outcome = await entry.done;
    if (scope) broker.used(scope);
    return finishCall(prepared, outcome);
  }

  // #195: the only way the bridge launches omarchy for itself. Unleased: no prepareCall, no bindTurn, no request.
  // Never throws: { ok: true, entry, done } or { ok: false, why }. onExit(entry) runs at exit, before done resolves.
  let internalCount = 0;
  function runInternal({ verb, windowId, scope = null, timeoutMs, gate = () => true, onExit = () => {} }) {
    const spec = Object.hasOwn(INTERNAL_VERBS, verb) ? INTERNAL_VERBS[verb] : null;
    if (!spec) return { ok: false, why: "unknown verb" };
    if (spec.window ? !(typeof windowId === "string" && WINDOW_ID.test(windowId)) : windowId !== undefined)
      return { ok: false, why: "bad window id" };
    let pin;
    try { pin = resolveOmarchyAgent(env); } catch { return { ok: false, why: "Omarchy's agent tools are not installed" }; }
    if (!pin) return { ok: false, why: "Omarchy's agent tools are not installed" };
    const prepared = { exe: `${pin.path}/bin/omarchy-agent-${spec.exe}`, argv: spec.argv(windowId), stdin: "",
      pin: pin.path, timeoutMs };
    // One synchronous section, no await: the gate, then spawn and register.
    if (gate() !== true) return { ok: false, why: "refused" };
    const key = keyOf(INTERNAL, `internal-${++internalCount}`);
    const entry = startChild(prepared, env, () => { running.delete(key); onExit(entry); });
    running.set(key, { entry, scope, conn: INTERNAL }); // guard:internal-register
    return { ok: true, entry, done: entry.done };
  }

  function cancel(conn, call) {
    const key = keyOf(conn, call);
    if (waiting.delete(key)) broker.withdraw(conn.connId, call);
    running.get(key)?.entry.stop();
    signin?.cancelFor(conn, call);
  }

  function closeConn(conn) {
    for (const [key, item] of waiting) if (item.conn.connId === conn.connId) waiting.delete(key);
    broker.withdrawAll(conn.connId);
    for (const item of running.values()) if (item.conn.connId === conn.connId) item.entry.stop();
    signin?.cancelFor(conn);
  }

  // Stops the children in those scopes, or every child with all. Resolves with each child's forced flag.
  function stopScopes(scopes, all) {
    const targets = [...running.values()].filter(item => all || (item.scope && scopes.includes(item.scope)));
    return Promise.all(targets.map(item => item.entry.stop()));
  }

  // #195: stops every running child the adapter started, scoped or not (stopScopes never selects scope-null
  // children: the browser and ask). Resolves when they are all dead.
  function stopExternal() {
    return Promise.all([...running.values()].filter(item => item.conn !== INTERNAL).map(item => item.entry.stop()));
  }

  // forced counts only the children this stop waited on that ended by SIGKILL, whoever sent it.
  async function stop() {
    const forced = (await stopScopes([], true)).filter(Boolean).length;
    return { calls: forced === 0, forced };
  }

  // Closes the agent browser. Runs whatever the switch says, with the launcher env, capped at 1 s.
  async function quit() {
    let pin;
    try { pin = resolveOmarchyAgent(env); } catch { return false; }
    if (!pin) return false;
    const entry = startChild({ exe: `${pin.path}/bin/omarchy-agent-browser`, argv: ["quit", "--json"], stdin: "",
      pin: pin.path, timeoutMs: QUIT_STOP_MS }, env);
    const { error } = await entry.done;
    return !error;
  }

  // From process.on("exit"): the event loop never runs again. SIGINT each held child not already stopping, wait
  // the grace, then SIGKILL every held child. An unreaped child's pid cannot be reused, so this is safe.
  function killAllSync() {
    const held = [...running.values()];
    if (!held.length) return;
    for (const { entry } of held) {
      if (entry.stopping || entry.exited) continue;
      entry.stopping = entry.done.then(() => entry.forced);
      try { entry.child.kill("SIGINT"); } catch {}
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    for (const { entry } of held) { try { entry.child.kill("SIGKILL"); } catch {} }
  }

  return { run, runInternal, cancel, closeConn, stopScopes, stopExternal, stop, quit, killAllSync };
}
