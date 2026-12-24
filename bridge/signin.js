// #195: the owner's show and hide of the agent desktop, and the one shown state (owner decisions A and B).
// The owner's show and hide need no grant and give the agent nothing: they run through the runner's unleased
// runInternal entry. Every show and hide that exits 0, the owner's or the model's, moves one `shown`.

const SHOW_MS = 5000; // the owner's show and hide: 5 s, under the companion's 8 s ack wait
const BUSY = "busy, try again";

// The child ended on its own with exit 0 / was stopped (by Stop, a revoke, a cancel or its own timeout).
const exitedOk = entry => entry.child.exitCode === 0;
const wasStopped = entry => entry.stopping !== null;

// run: the runner's runInternal. gate: the owner's admission (Omarchy switched on), checked again at spawn.
export function createDesk({ emit, run, gate }) {
  let shown = false;
  let showKilled = false; // a show that did not end on its own may be on screen (Design 14)
  let deskGen = 0; // bumped by every show at spawn: a hide clears the state only for the generation it saw
  let claim = null; // the running cleanup hide's promise
  let inFlight = 0; // internal shows and hides running: an owner show or hide meeting one is refused
  const hideGen = new WeakMap(); // hide entry -> deskGen when it spawned

  function setShown(value) {
    if (shown === value) return;
    shown = value;
    emit({ type: "desk_state", shown });
  }

  function spawned(verb, entry) {
    if (verb === "show") deskGen += 1;
    else if (verb === "hide") hideGen.set(entry, deskGen);
  }

  function exited(verb, entry) {
    if (verb === "show") {
      if (wasStopped(entry)) showKilled = true;
      else if (exitedOk(entry)) setShown(true);
    } else if (verb === "hide") {
      if (exitedOk(entry) && hideGen.get(entry) === deskGen) {
        showKilled = false;
        setShown(false);
      }
    } else if (verb === "borrow" && wasStopped(entry)) showKilled = true; // a borrow may have shown it
  }

  // The runner's report of the model's agent_desktop_show, _hide and _borrow.
  function onDesk({ tool, phase, entry }) {
    const verb = tool.replace(/^agent_desktop_/, "");
    if (phase === "spawned") spawned(verb, entry);
    else exited(verb, entry);
  }

  // One internal show or hide, counted in flight. Returns runInternal's answer.
  function launch(verb, { scope, timeoutMs, gate: allowed, onExit = () => {} }) {
    const started = run({ verb, scope, timeoutMs, gate: allowed,
      onExit: entry => { inFlight -= 1; exited(verb, entry); onExit(entry); } });
    if (started.ok) {
      inFlight += 1;
      spawned(verb, started.entry);
    }
    return started;
  }

  async function owner(verb) {
    if (inFlight > 0) return { ok: false, message: BUSY };
    if (verb === "show" ? shown : !(shown || showKilled)) return { ok: true };
    const started = launch(verb, { scope: "foreground", timeoutMs: SHOW_MS, gate });
    const failed = { ok: false, message: verb === "show" ? "Could not show the agent desktop" : "Could not hide the agent desktop" };
    if (!started.ok) return failed;
    await started.done;
    return exitedOk(started.entry) && !wasStopped(started.entry) ? { ok: true } : failed;
  }

  // The one function that decides about and launches the cleanup hide (Design 14). Callers call it after their own
  // kill has completed. Resolves true when nothing needed hiding or the hide exited 0; never throws.
  function cleanup(reason) {
    if (claim) return claim;
    if (!(shown || showKilled)) return Promise.resolve(true);
    const started = launch("hide", {
      scope: null, // guard:cleanup-scope
      timeoutMs: reason === "stop" ? 500 : 1000,
      gate: () => true,
      onExit: () => { claim = null; }, // guard:cleanup-release
    });
    if (!started.ok) return Promise.resolve(false);
    claim = started.done.then(() => exitedOk(started.entry));
    return claim;
  }

  return {
    onDesk,
    show: () => owner("show"),
    hide: () => owner("hide"),
    cleanup,
    shown: () => shown,
    showKilled: () => showKilled,
  };
}

// #195 step 9: the sign-in tool, agent_desktop_signin {window, reason}. One request at a time; the model names the
// window and the reason, the bridge reads app, title and host itself. The pause holds from `preparing` on.
export const SIGNIN_TIMEOUT_MS = 300000;
const READ_MS = 3000; // each of the bridge's own reads (windows --own, tabs): a failure or timeout is no answer
const BROWSER_CLASS = "omarchy-browser"; // the agent browser's fixed window class (step 8a)
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const clean = (value, cap) => String(value ?? "").replace(CONTROL, "").trim().slice(0, cap);
const text = (value, isError = false) => ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });
const refused = why => text(`Refused: ${why}`, true);

// Only the hostname of an http(s) URL, lower-cased; anything else, or a name over 80, is no host.
export function hostOf(value) {
  if (typeof value !== "string") return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  return /^[a-z0-9.-]{1,80}$/.test(host) ? host : null;
}

// The one window `query` names in a windows --own result: its address, else exactly one whole class or title.
export function findWindow(listing, query) {
  const windows = Array.isArray(listing?.windows) ? listing.windows.filter(w => w && typeof w.address === "string") : [];
  if (typeof query !== "string" || !query.trim()) return null;
  const wanted = query.trim().replace(/^address:/, "").toLowerCase();
  const byAddress = windows.filter(w => w.address.toLowerCase() === wanted);
  if (byAddress.length === 1) return byAddress[0];
  const named = windows.filter(w => [w.class, w.title].some(v => typeof v === "string" && v.toLowerCase() === wanted));
  return named.length === 1 ? named[0] : null;
}

// The tabs URL counts only when it is tied to the named window: tabs carries no window id (step 8a), so the named
// window must be the one agent browser window on the agent's desktop.
const browserOnly = (listing, win) => {
  const browsers = listing.windows.filter(w => w?.class === BROWSER_CLASS);
  return browsers.length === 1 && browsers[0].address === win.address;
};

// runner: { runInternal, stopExternal }. capable(): NIXI_SIGNIN_CARD=1 and the grant socket. admit(scope, turn) and
// bindTurn are the runner's own.
export function createSignin({ runner, broker, emit, admit, bindTurn, capable, newId }) {
  let state = "none"; // none, preparing, waiting (later steps: lent, ending)
  let record = null; // { conn, call, gen, id, resolve, outcome }
  let counter = 0;
  let current = 0;
  const sameCall = (a, b) => typeof a === typeof b && a === b;
  const holdIdle = () => { broker.used("agent-desktop"); broker.used("foreground"); }; // guard:idle-hold

  // The gate of every sign-in launch through runInternal.
  const gateFor = (gen, ...states) => () => {
    if (gen !== current) return false; // guard:signin-gen
    return states.includes(state) && broker.state().agentDesktop === true;
  };

  // One of the bridge's own reads, capped at 3 s: the parsed JSON, or null for any failure.
  async function read(verb, gen) {
    const started = runner.runInternal({ verb, scope: "foreground", timeoutMs: READ_MS, gate: gateFor(gen, "preparing") });
    if (!started.ok) return null;
    const { error, stdout } = await started.done;
    if (error) return null;
    try { return JSON.parse(stdout); } catch { return null; }
  }

  // Ends this sign-in's record without a card: the companion never saw it, so nothing is emitted.
  function drop(mine, result) {
    if (record === mine) {
      record = null;
      state = "none";
      current = ++counter;
      holdIdle();
    }
    return result;
  }

  // First wins: ends the open sign-in with `outcome`. From `waiting` on the companion saw the card, so signin_end
  // goes out once; before that the waiting start() returns "cancelled" at its next recheck.
  function cancel(outcome) {
    const mine = record;
    if (!mine) return false;
    const seen = state !== "preparing";
    record = null;
    state = "none";
    current = ++counter;
    mine.outcome = outcome;
    holdIdle();
    if (seen && mine.id) emit({ type: "signin_end", id: mine.id, outcome });
    mine.resolve?.(text(outcome));
    return true;
  }

  // The runner's cancel(conn, call) and closeConn(conn) (call omitted).
  function cancelFor(conn, call) {
    if (!record || record.conn.connId !== conn.connId) return;
    if (arguments.length > 1 && !sameCall(record.call, call)) return;
    cancel("cancelled");
  }

  async function start(conn, { call, toolUseId, args }) {
    if (record) return refused("A sign-in is already waiting");
    const gen = ++counter;
    current = gen;
    const mine = record = { conn, call, gen };
    const ended = () => text(mine.outcome ?? "cancelled");
    const bound = await bindTurn(toolUseId, "agent_desktop_signin");
    if (gen !== current) return ended(); // guard:signin-resume
    // One synchronous section: every check, then preparing. The model gives only window and reason.
    const reason = clean(args?.reason, 120);
    let why = null;
    if (!capable()) why = "this Nixi cannot show a sign-in card";
    else if (!bound?.ok) why = bound?.why || "Nixi could not tie this call to a turn";
    else if ((why = admit(null, bound.turn)) === true) why = null;
    if (!why && (typeof args?.window !== "string" || !args.window.trim())) why = "window: name the window to sign in to";
    if (!why && !reason) why = "reason: say in a few words why the person should sign in";
    if (!why && broker.state().agentDesktop !== true) why = "a sign-in needs the agent desktop grant: use the agent desktop first";
    if (!why && state !== "none") why = "A sign-in is already waiting";
    if (why) return drop(mine, refused(why));
    state = "preparing";
    mine.id = newId();
    holdIdle();
    // Calls already running are stopped before the first read; nothing else can start during preparing.
    await runner.stopExternal();
    const first = await read("windows", gen);
    if (gen !== current) return ended(); // guard:signin-resume
    if (!first) return drop(mine, refused("Nixi could not list the agent desktop's windows"));
    const win = findWindow(first, args.window);
    if (!win) return drop(mine, refused("no single window on the agent desktop matches that name"));
    let host = null;
    if (browserOnly(first, win)) {
      const tabs = await read("tabs", gen);
      if (gen !== current) return ended(); // guard:signin-resume
      const open = Array.isArray(tabs?.tabs) ? tabs.tabs.filter(t => t?.current === true) : [];
      host = open.length === 1 ? hostOf(open[0].url) : null;
    }
    host ??= hostOf(win.url); // windows --own carries no URL on the scouted build: this stays null there
    // The card shows the page the owner is asked about: a window that closed or changed title ends it, no card.
    const again = await read("windows", gen);
    if (gen !== current) return ended(); // guard:signin-resume
    const now = again && findWindow(again, win.address);
    if (!now || now.title !== win.title) return drop(mine, text("cancelled"));
    state = "waiting";
    emit({ type: "signin_request", id: mine.id, app: clean(win.class, 60), title: clean(win.title, 60), host, reason,
      timeoutMs: SIGNIN_TIMEOUT_MS });
    return new Promise(resolve => { mine.resolve = resolve; });
  }

  return { start, cancelFor, cancel, state: () => state, gateFor };
}
