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
  const flights = new Set(); // the done promises of every desk launch in flight: owner, sign-in and cleanup, shows too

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
      flights.add(started.done);
      started.done.then(() => flights.delete(started.done));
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
  // It claims at once, then waits for every desk launch in flight (an owner hide, the sign-in's show) before it
  // decides, so two hides never overlap and the decision sees their result.
  function cleanup(reason) {
    if (claim) return claim;
    let mine;
    const release = () => { if (claim === mine) claim = null; };
    mine = claim = (async () => {
      await settled(); // guard:cleanup-settle
      if (!(shown || showKilled)) { release(); return true; }
      const started = launch("hide", {
        scope: null, // guard:cleanup-scope
        timeoutMs: reason === "stop" ? 500 : 1000,
        gate: () => true,
        onExit: () => { claim = null; }, // guard:cleanup-release
      });
      if (!started.ok) { release(); return false; }
      await started.done;
      return exitedOk(started.entry);
    })();
    return mine; // a launched hide releases the claim at its exit
  }

  // Every desk launch in flight has ended, including any that started while waiting.
  async function settled() {
    while (flights.size) await Promise.all([...flights]);
  }

  return {
    onDesk,
    launch, // the sign-in's own show and hide: counted, tracked and recorded like the owner's
    settled, // every desk launch in flight has ended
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
const CHECK_MS = 5000; // the hand-back's one read of the window

// #195 step 11: the hand-back rules, in one place. English, case-insensitive, whole words: a letter, digit or
// underscore on either side breaks a match ("unicode" is not "code"), a hyphen or space does not. Phrases need single
// spaces. Where the rules cannot decide, the answer is "could not tell", never "signed in".
const SIGNIN_WORDS = ["sign in", "log in", "password", "verification", "verify", "code", "one-time", "two-factor", "2FA",
  "authenticator", "continue with", "forgot",
  // Added by the owner's decision (step 11 review): they can only move an outcome toward "still on the sign-in page".
  "sign-in", "login", "log-in", "sign on", "sign-on", "passcode"];
const SIGNIN_WORDING = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${SIGNIN_WORDS.join("|")})(?![\\p{L}\\p{N}_])`, "iu");
export const MIN_SIGNED_IN_CHARS = 40;

// ok: the read succeeded within its cap. text: the read's text, used here only and never kept. titleNow: the window's
// title from the post-hide windows --own (null when that failed or the window is gone), titleThen: the request's.
export function classify({ ok, text, titleNow, titleThen }) { // guard:classify
  const page = ok && typeof text === "string" ? text.trim() : "";
  if (SIGNIN_WORDING.test(page) || (typeof titleNow === "string" && SIGNIN_WORDING.test(titleNow))) return "still on the sign-in page";
  if (!ok || page.length < MIN_SIGNED_IN_CHARS || typeof titleNow !== "string" || titleNow === titleThen) return "could not tell";
  return "signed in";
}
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

// runner: { runInternal, stopExternal }; desk: createDesk's. capable(): NIXI_SIGNIN_CARD=1 and the grant socket.
// admit(scope, turn) and bindTurn are the runner's own. setTimer/clearTimer run the 5-minute timer (a test's fake).
// States: none -> preparing -> waiting -> lent -> ending -> none. The pause holds in every state but none.
export function createSignin({ runner, desk, broker, emit, admit, bindTurn, capable, newId,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = timer => clearTimeout(timer) }) {
  let state = "none";
  let record = null; // { conn, call, gen, id, resolve, outcome, lease, timer }
  let counter = 0;
  let current = 0;
  const own = new Set(); // the entries of the sign-in's own launches, removed at exit
  const sameCall = (a, b) => typeof a === typeof b && a === b;
  const holdIdle = () => ["agent-desktop", "foreground"].forEach(scope => broker.used(scope)); // guard:idle-hold
  const exitedOk = entry => entry.child.exitCode === 0;
  const keep = started => { if (started.ok) own.add(started.entry); return started; };
  const untrack = entry => own.delete(entry);

  // The gate of every sign-in launch through runInternal: this sign-in, in one of `states`, with the agent-desktop
  // grant live and, from signin_go on, its one-shot signin lease.
  const gateFor = (gen, states, lease = false) => () => {
    if (!(gen === current)) return false; // guard:signin-gen
    return states.includes(state) && (!lease || record?.lease === true) && broker.state().agentDesktop === true;
  };

  // One of the bridge's own reads, capped (3 s; the check read 5 s): the parsed JSON, or null for any failure. In
  // preparing it is unleased; in the hand-back (ending) it needs the lease. The output is parsed here and never logged.
  async function read(verb, gen, { states = ["preparing"], lease = false, windowId, timeoutMs = READ_MS } = {}) {
    const started = keep(runner.runInternal({ verb, windowId, scope: "foreground", timeoutMs,
      gate: gateFor(gen, states, lease), onExit: untrack }));
    if (!started.ok) return null;
    const { error, stdout } = await started.done;
    if (error) return null;
    try { return JSON.parse(stdout); } catch { return null; }
  }

  // Ends a sign-in in preparing without a card: the companion never saw it, so nothing is emitted.
  function drop(mine, result) {
    if (record === mine && !mine.finished) {
      record = null;
      state = "none";
      current = ++counter;
      if (mine.id) holdIdle(); // guard:drop-idle: only a sign-in that reached preparing held the clocks
    }
    return result;
  }

  // Every end path. First wins and only for `mine`: a stale chain ends nothing. At once it bumps the generation,
  // drops the lease and the timer and moves to `ending`, so the pause holds and no button acts. Then it stops the
  // sign-in's own children, waits for `after` (a revoke's kill) and, unless Stop owns the hide (cleanup null), the
  // desk's cleanup. Only then does it lift the pause, emit the one signin_end (from waiting on) and resolve the tool.
  function end(mine, outcome, { cleanup = "signin", after = null } = {}) {
    if (!mine || record !== mine || mine.finished) return mine?.finished ?? Promise.resolve(false);
    const seen = state !== "preparing";
    state = "ending"; // guard:end-pause: the pause holds until the desktop is put away
    current = ++counter;
    if (mine.timer) clearTimer(mine.timer);
    mine.lease = false;
    mine.outcome = outcome;
    holdIdle();
    const children = [...own];
    mine.finished = (async () => {
      await Promise.all(children.map(async entry => { await entry.stop(); })); // guard:signin-stop-own
      await after;
      if (cleanup) await desk.cleanup(cleanup);
      record = null;
      state = "none";
      holdIdle();
      if (seen && mine.id) emit({ type: "signin_end", id: mine.id, outcome });
      mine.resolve?.(text(outcome));
      return true;
    })();
    return mine.finished;
  }

  // The runner's cancel(conn, call) and closeConn(conn) (call omitted).
  function cancelFor(conn, call) {
    if (!record || record.conn.connId !== conn.connId) return;
    if (arguments.length > 1 && !sameCall(record.call, call)) return;
    end(record, "cancelled");
  }

  // A grant revoke. Stop ends it as "stopped" and leaves the hide to the stop handler; every other revoke ends it as
  // "cancelled" and hides after the revoke's kill. True when a sign-in was open.
  // A sign-in already ending counts as none: the revoke's own cleanup then runs after its kill (the re-run rule).
  function revoked(reason, killed) {
    if (!record || record.finished) return false;
    if (reason === "stop") end(record, "stopped", { cleanup: null });
    else end(record, "cancelled", { cleanup: reason, after: killed });
    return true;
  }

  // signin_go {id}: acked at once by the caller. Mints the one-shot lease, waits for any internal hide in flight, runs
  // show, and only on exit 0 for this same sign-in enters lent and emits signin_lent.
  function go(id) {
    const mine = record;
    const named = typeof id === "string" && id === mine?.id; // guard:signin-id: only this sign-in's own id
    if (!mine || state !== "waiting" || !named) return { ok: false, message: "No sign-in is waiting for that" };
    if (mine.lease) return { ok: false, message: "Already showing" };
    mine.lease = true;
    const gen = mine.gen;
    (async () => {
      await desk.settled(); // an owner desk_hide in waiting, or a previous cleanup hide
      const started = keep(desk.launch("show", { scope: "foreground", timeoutMs: SHOW_MS, gate: gateFor(gen, ["waiting"], true), onExit: untrack }));
      if (!started.ok) return void end(mine, "could not show");
      await started.done;
      if (!(gen === current)) return; // guard:signin-resume-go
      if (!exitedOk(started.entry) || wasStopped(started.entry)) return void end(mine, "could not show"); // guard:show-stopped
      state = "lent";
      emit({ type: "signin_lent", id });
    })();
    return { ok: true };
  }

  // signin_done {id}: valid only while lent.
  function done(id) {
    const mine = record;
    if (!mine || typeof id !== "string" || id !== mine.id) return { ok: false, message: "No sign-in is waiting for that" };
    if (state === "waiting") return { ok: false, message: "not shown yet" };
    if (state !== "lent") return { ok: false, message: "The sign-in is already ending" };
    handBack(mine);
    return { ok: true };
  }

  // signin_notnow {id}, and desk_hide while lent: no check read, the desktop is only put away.
  function notnow(id) {
    const mine = record;
    if (!mine || typeof id !== "string" || id !== mine.id || !["waiting", "lent"].includes(state))
      return { ok: false, message: "No sign-in is waiting for that" };
    end(mine, "the owner said not now");
    return { ok: true };
  }

  async function start(conn, { call, toolUseId, args }) {
    if (record) return refused("A sign-in is already waiting");
    const gen = ++counter;
    current = gen;
    const mine = record = { conn, call, gen };
    const ended = async () => { await mine.finished; return text(mine.outcome ?? "cancelled"); };
    const bound = await bindTurn(toolUseId, "agent_desktop_signin");
    if (!(gen === current)) return ended(); // guard:signin-resume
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
    if (!(gen === current)) return ended(); // guard:signin-resume
    if (!first) return drop(mine, refused("Nixi could not list the agent desktop's windows"));
    const win = findWindow(first, args.window);
    if (!win) return drop(mine, refused("no single window on the agent desktop matches that name"));
    let host = null;
    if (browserOnly(first, win)) {
      const tabs = await read("tabs", gen);
      if (!(gen === current)) return ended(); // guard:signin-resume
      const open = Array.isArray(tabs?.tabs) ? tabs.tabs.filter(t => t?.current === true) : [];
      host = open.length === 1 ? hostOf(open[0].url) : null;
    }
    // The card shows the page the owner is asked about: a window that closed or changed title ends it, no card.
    const again = await read("windows", gen);
    if (!(gen === current)) return ended(); // guard:signin-resume
    const now = again && findWindow(again, win.address);
    if (!now || now.title !== win.title) return drop(mine, text("cancelled"));
    mine.address = win.address;
    mine.title = clean(win.title, 60); // the classifier compares the post-hide title with this one
    // No Super+U poll: no deployed output says shown or hidden (step 8a), so lent ends at Done, Not now, the timer or
    // Stop (and the other end paths).
    state = "waiting";
    mine.timer = setTimer(() => end(mine, "the owner did not sign in"), SIGNIN_TIMEOUT_MS);
    emit({ type: "signin_request", id: mine.id, app: clean(win.class, 60), title: clean(win.title, 60), host, reason,
      timeoutMs: SIGNIN_TIMEOUT_MS });
    return new Promise(resolve => { mine.resolve = resolve; });
  }

  // The hand-back after Done: hide (skipped when nothing is on screen), then exactly one windows --own for the title
  // now and exactly one read --limit 2000 of the window, both under the lease; then classify. Every await rechecks the
  // generation, so a cancel, the timer or Stop mid-chain stops it before the next launch and before any outcome.
  async function handBack(mine) {
    const gen = mine.gen;
    state = "ending";
    if (desk.shown() || desk.showKilled()) {
      const hidden = keep(desk.launch("hide", { scope: "foreground", timeoutMs: SHOW_MS, gate: gateFor(gen, ["ending"], true), onExit: untrack }));
      if (hidden.ok) await hidden.done;
      if (!(gen === current)) return; // guard:signin-resume
    }
    const listed = await read("windows", gen, { states: ["ending"], lease: true });
    if (!(gen === current)) return; // guard:signin-resume
    const now = listed && findWindow(listed, mine.address);
    const page = await read("read", gen, { states: ["ending"], lease: true, windowId: mine.address, timeoutMs: CHECK_MS });
    if (!(gen === current)) return; // guard:signin-resume
    end(mine, classify({ ok: typeof page?.text === "string", text: page?.text, titleNow: typeof now?.title === "string" ? clean(now.title, 60) : null,
      titleThen: mine.title }));
  }

  return {
    start, go, done, notnow, cancelFor, revoked, gateFor,
    cancel: outcome => end(record, outcome),
    pausedReason: () => (state === "none" ? null : "Waiting for the owner to sign in"),
    state: () => state,
    openId: () => record?.id ?? null,
    gen: () => current,
  };
}
