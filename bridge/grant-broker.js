// #251: the grant broker. One grant per scope, held in bridge memory only, given only by the person's click.
// Pure: the clock and timers are injected, and admission reads live bridge state through `admit` every time.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const SCOPES = ["agent-desktop", "foreground"];
const REQUEST_MS = 30_000;
const IDLE_MS = 10 * 60_000;

// The admission rule, pinned row by row in never-laxer. True, or the reason for refusing.
// A null scope (ask, the browser) needs no card; every other check applies to it.
// The companion says it can show a grant card: NIXI_GRANT_CARD exactly "1", nothing looser.
export const grantCard = env => env?.NIXI_GRANT_CARD === "1";

export function admitDecision(state, scope, callTurn) {
  if (scope && !state.card) return "This Nixi companion cannot show a grant yet";
  if (!state.session) return "There is no session";
  if (state.trust !== "mechanic") return "Omarchy's tools need Mechanic trust";
  if (!state.omarchyOn || !state.omarchyOnDisk) return "Omarchy is switched off";
  if (!Number.isInteger(callTurn) || callTurn <= state.stoppedThrough) return "This call's turn was stopped";
  if (scope === "foreground" && !(state.turnRunning && callTurn === state.turn))
    return "Your screen is only for the turn it was granted in";
  return true;
}

export function createBroker({ now, setTimer, clearTimer, emit, admit, onRevoke }) {
  const grants = new Map();   // scope -> { lastUsed, idle }
  const pending = new Map();  // scope -> { id, timer, waiters: Map("conn\0call" -> waiter) }
  const epochs = Object.fromEntries(SCOPES.map(scope => [scope, 0]));
  let last = JSON.stringify(state());

  function state() {
    return {
      agentDesktop: grants.has("agent-desktop"),
      foreground: grants.has("foreground"),
      pending: pending.keys().next().value ?? null,
    };
  }

  function changed() {
    const current = state();
    const text = JSON.stringify(current);
    if (text === last) return;
    last = text;
    emit({ type: "grants", ...current });
  }

  const key = (conn, call) => `${conn}\0${call}`;

  // Ends a pending request, refusing every waiter still on it.
  function endRequest(scope, why) {
    const request = pending.get(scope);
    if (!request) return;
    pending.delete(scope);
    clearTimer(request.timer);
    for (const waiter of request.waiters.values()) waiter.resolve({ ok: false, why });
    emit({ type: "grant_request_end", id: request.id });
  }

  function armIdle(scope) {
    const grant = grants.get(scope);
    if (grant.idle) clearTimer(grant.idle);
    grant.lastUsed = now();
    grant.idle = setTimer(() => revoke([scope], "idle"), IDLE_MS);
  }

  function request(scope, callTurn, conn, call) {
    if (!SCOPES.includes(scope)) return Promise.resolve({ ok: false, why: "Unknown grant scope" });
    const admitted = admit(scope, callTurn);
    if (admitted !== true) return Promise.resolve({ ok: false, why: admitted });
    if (grants.has(scope)) return Promise.resolve({ ok: true, epoch: epochs[scope] });
    return new Promise(resolve => {
      let open = pending.get(scope);
      if (!open) {
        open = { id: randomUUID(), waiters: new Map() };
        open.timer = setTimer(() => { endRequest(scope, "No answer within 30 s"); changed(); }, REQUEST_MS);
        pending.set(scope, open);
        emit({ type: "grant_request", id: open.id, scope });
      }
      const k = key(conn, call);
      open.waiters.get(k)?.resolve({ ok: false, why: "Replaced by a newer call" });
      open.waiters.set(k, { conn, call, callTurn, resolve });
      changed();
    });
  }

  function withdrawWhere(match) {
    for (const [scope, open] of [...pending]) {
      for (const [k, waiter] of [...open.waiters]) {
        if (!match(waiter)) continue;
        open.waiters.delete(k);
        waiter.resolve({ ok: false, why: "The call was withdrawn" });
      }
      if (open.waiters.size === 0) endRequest(scope, "The call was withdrawn");
    }
    changed();
  }

  // Answers the request with this id. Unknown and old ids are ignored. Returns whether the id was pending.
  function answer(id, allow) {
    const scope = [...pending].find(([, open]) => open.id === id)?.[0];
    if (!scope) return false;
    const open = pending.get(scope);
    pending.delete(scope);
    clearTimer(open.timer);
    emit({ type: "grant_request_end", id });
    const waiters = [...open.waiters.values()];
    if (!allow) {
      for (const waiter of waiters) waiter.resolve({ ok: false, why: "The person said no" });
      changed();
      return true;
    }
    // Admission again, per waiter, against live state: a call the bridge would no longer admit grants nothing.
    const verdicts = waiters.map(waiter => admit(scope, waiter.callTurn));
    if (verdicts.some(verdict => verdict === true)) {
      grants.set(scope, {});
      armIdle(scope);
    }
    waiters.forEach((waiter, i) => waiter.resolve(verdicts[i] === true
      ? { ok: true, epoch: epochs[scope] } : { ok: false, why: verdicts[i] }));
    changed();
    return true;
  }

  // Ends the named scopes' grants and pending requests. "all" names every scope and also tells onRevoke to stop
  // null-scope children. Every revoked scope's epoch moves, so a call granted before it can no longer start.
  function revoke(scopes, reason) {
    const all = scopes === "all";
    const named = all ? [...SCOPES] : scopes.filter(scope => SCOPES.includes(scope));
    for (const scope of named) {
      const grant = grants.get(scope);
      if (grant) {
        if (grant.idle) clearTimer(grant.idle);
        grants.delete(scope);
      }
      endRequest(scope, `The grant ended (${reason})`);
      epochs[scope] += 1;
    }
    changed();
    onRevoke(named, all, reason); // #195: the desk decides on the reason (Design 14)
  }

  return {
    request,
    withdraw: (conn, call) => withdrawWhere(waiter => waiter.conn === conn && waiter.call === call),
    withdrawAll: conn => withdrawWhere(waiter => waiter.conn === conn),
    answer,
    epochOf: scope => epochs[scope],
    used: scope => { if (grants.has(scope)) armIdle(scope); },
    revoke,
    endTurn: () => revoke(["foreground"], "turn"),
    state,
  };
}

// The bridge's end of the adapter channel: $XDG_RUNTIME_DIR/nixi-grants/<uuid>.sock, newline-delimited JSON.
// No op grants. hello {token} first; then run {call, toolUseId, tool, args} -> result {call, ...}, and cancel {call}.
// Anything else, or a malformed line, closes the connection. Refuses an unsafe directory without changing it.
export async function serveBroker(runtimeDir, { token, onRun, onCancel, onClose }) {
  const dir = join(runtimeDir, "nixi-grants");
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700)
    throw new Error("The grant socket directory is not safe");
  const path = join(dir, `${randomUUID()}.sock`);
  const sockets = new Set();
  let nextConn = 1;
  const server = createServer(socket => {
    sockets.add(socket);
    const conn = { connId: nextConn++, welcomed: false };
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      sockets.delete(socket);
      onClose(conn);
    };
    const drop = () => socket.destroy();
    socket.on("error", () => {});
    socket.on("close", finish);
    const write = message => { if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n"); };
    // readline re-emits socket errors (ECONNRESET when an adapter dies); unhandled, it would crash the bridge.
    createInterface({ input: socket }).on("error", () => {}).on("line", line => {
      let message;
      try { message = JSON.parse(line); } catch { return drop(); }
      if (!message || typeof message !== "object" || Array.isArray(message)) return drop();
      if (!conn.welcomed) {
        if (message.op !== "hello" || message.token !== token) return drop();
        conn.welcomed = true;
        return write({ op: "welcome" });
      }
      const call = message.call;
      const validCall = (typeof call === "number" && Number.isFinite(call)) || (typeof call === "string" && call.length <= 200);
      if (message.op === "run" && validCall) {
        Promise.resolve()
          .then(() => onRun(conn, message))
          .catch(error => ({ content: [{ type: "text", text: `Refused: ${error.message}` }], isError: true }))
          .then(result => write({ op: "result", call, ...result }));
        return;
      }
      if (message.op === "cancel" && validCall) return onCancel(conn, call);
      drop();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => { server.off("error", reject); resolve(); });
  });
  return {
    path,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
      try { unlinkSync(path); } catch {}
    },
  };
}
