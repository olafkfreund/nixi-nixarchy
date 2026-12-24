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
