#!/usr/bin/env node

import { spawn, execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { Readable, Writable } from "node:stream";
import { join, resolve } from "node:path";
import { mkdir, writeFile, rename, rm, realpath } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, chmodSync, watch } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveHarness, resolveExecutable, resolveAdapter, adapterOverride, parseCommand, resolveAiMirror, resolveOmarchyAgent, installedDesktopAgents } from "./harness-policy.js";
import { explainHarnessError, needsNewSession } from "./harness-errors.js";
import { groundPrompt } from "./grounding.js";
import { createLearnedFilter, appendLearned } from "./learned.js";
import { blockMarkdown, prepareMediaDir } from "./media.js";
import { createChartFilter } from "./chart.js";
import { SETTINGS_CAP, readLocalSettings, readLocalSettingsSync, resolveDesktopAgents, resolveTrust, trustPolicy, trustModes, claudePermissions, opencodePermissions, isSecretPath, touchesSecret, isWhatsappRead } from "./trust-policy.js";
import { leanOptions } from "./lean.js";
import { isClickOnly, isUnread, isGogSend, isWhatsapp, herdrWriteDetail, gogSendDetail, isOmarchyAgent, omarchyScreenVerb, omarchyVerb } from "./send-policy.js";
import { desktopAgentOf, desktopStepOf } from "./desktop-tool.js";
import { admitDecision, createBroker, grantCard, serveBroker } from "./grant-broker.js";
import { createRunner, launcherEnv } from "./omarchy-runner.js";
import { createDesk, createSignin } from "./signin.js";
import { createAlways, isChained, keyOf, rememberable, storePath } from "./always.js";
import { permissionDetail } from "./permission-detail.js";
import { createChanges } from "./changes.js";
import { checkImages, scrub } from "./images.js";
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from "@agentclientprotocol/sdk";

function startupValue(resolve) {
  try { return resolve(); }
  catch (error) {
    emit({ type: "fatal", message: error.message });
    process.exit(1);
  }
}
const agentName = startupValue(() => resolveHarness());
function configuredAgentCommand() {
  const raw = adapterOverride(agentName);
  if (!raw) return resolveAdapter(agentName);
  const command = parseCommand(raw);
  if (!command) throw new Error("NIXI_ACP_COMMAND must be a non-empty JSON array of non-empty strings");
  return command;
}
const agentCommand = startupValue(configuredAgentCommand);
// Desktop control. Null unless a build pinned ai-mirror, and even then the trust
// policy decides whether a session may attach it (never at Guide).
const aiMirrorCommand = startupValue(() => resolveAiMirror());
// Omarchy's agent browser and ask (#249): Nixi's own adapter, given the pinned tree in its env.
const omarchyAgent = startupValue(() => {
  const pin = resolveOmarchyAgent();
  return pin && { command: process.execPath, args: [fileURLToPath(new URL("./omarchy-mcp.js", import.meta.url))], path: pin.path };
});
// The agent runs in nixi's config directory when it exists: Codex reads the tutor
// brief (AGENTS.md) there; Claude and OpenCode are handed it (claudeBrief, opencodeBrief).
// Without it, HOME, as upstream did.
const nixiConfigDir = join(process.env.HOME || "", ".config", "nixi");
const cwd = process.env.NIXI_CWD
  || (process.env.HOME && existsSync(nixiConfigDir) ? nixiConfigDir : "")
  || process.env.HOME || process.cwd();
// Nixi chose this directory and never writes .codex into it, so the directory
// being there is always either a mistake or someone else's doing. codex loads
// <cwd>/.codex/config.toml as a project config layer when the directory is
// trusted in the user's own ~/.codex/config.toml, and an mcp_servers entry
// there runs AT SESSION START, outside any permission request -- so neither
// Guide nor Mechanic ever sees it (#74).
//
// Not parsed. Whether a given file is dangerous is codex's business, and its
// config format and trust rules both move; existence is the durable signal.
// A diagnostic rather than a refusal: the file is inert unless the directory
// is ALSO trusted, so refusing would block sessions that are provably safe.
function noticeUnaccountedEnvironment() {
  if (existsSync(join(cwd, ".codex")))
    emit({ type: "diagnostic", text: `Unexpected .codex directory in ${cwd} — Nixi never creates one. If you did not put it there, remove it: codex can run commands from it at session start.` });
  // These three cannot be pinned by the build -- two are HOME-relative and
  // NIXI_CWD is derived from whether ~/.config/nixi exists -- so saying they
  // are set is the honest equivalent of pinning them (#74, after #76/#77).
  for (const name of ["NIXI_CWD", "NIXI_DIR", "NIXI_DATA"])
    if (process.env[name])
      emit({ type: "diagnostic", text: `${name} is set in the environment; Nixi does not set it. It changes where the agent runs or what it is told.` });
  if (process.env.NIXI_TURN_STALL_MS)
    emit({ type: "diagnostic", text: "NIXI_TURN_STALL_MS is set in the environment; Nixi does not set it. It shortens how long a silent turn is allowed." });
}

const settingsDir = join(process.env.HOME || process.cwd(), ".config", "omarchy");
const settingsPath = join(settingsDir, "nixi.json");
const sharedPath = join(settingsDir, "nixi-shared.json");

// A broken shared file counts as empty.
async function sharedSettings() {
  const { trust, permissionMode } = (await readLocalSettings(sharedPath)).value;
  return { trust, permissionMode };
}

const installed = startupValue(() => installedDesktopAgents());
const enabledDesktopAgents = value => resolveDesktopAgents(value).filter(name => installed.includes(name));
let desktopAgents = [];
// #249 revocation. desktopGen: only the newest desktopAgents message applies its result in memory.
// desktopCeiling: the outstanding upper bound after a switch-off; follows, the fresh read in
// omarchyBlocked and every other write of the file are intersected with it. Only the newest
// message's successful write lifts it; a bridge restart starts without one.
let desktopGen = 0;
let desktopCeiling = null;
const capped = list => desktopCeiling ? list.filter(name => desktopCeiling.includes(name)) : list;
const desktopAgentSettings = () => ({ installed, enabled: desktopAgents });
function emitSettings(source, desktopChanged) {
  emit({ type: "settings", trust, permissionMode, source, desktopAgents: desktopAgentSettings() });
  if (desktopChanged && sessionId)
    emit({ type: "diagnostic", text: "Desktop agent changes apply to your next conversation; switching Omarchy off stops it at once." });
}

// An Omarchy shell command or MCP tool, while the switch is off in memory OR in nixi.json read now
// (closing the follow's 150 ms window). An unreadable file counts as off.
const isOmarchyCall = (toolCall) => isOmarchyAgent(toolCall)
  || String(toolCall?._meta?.claudeCode?.toolName ?? "").startsWith("mcp__omarchy__");
function omarchyOnDisk() {
  const local = readLocalSettingsSync(settingsPath);
  return local.state === "usable" && capped(enabledDesktopAgents(local.value.desktopAgents)).includes("omarchy");
}
const omarchyBlocked = (toolCall) => isOmarchyCall(toolCall) && (!desktopAgents.includes("omarchy") || !omarchyOnDisk());

// Test-only pause points (#249): absent unless NIXI_TEST_PAUSE_DIR and NIXI_TEST_PAUSE_POINTS are both set,
// and only the listed points are armed. They can only lengthen a wait (or, at the two write points, fail
// a write), never change a decision: the race tests use them as barriers.
const pauseDir = process.env.NIXI_TEST_PAUSE_DIR;
const pausePoints = new Set(pauseDir ? String(process.env.NIXI_TEST_PAUSE_POINTS || "").split(",").filter(Boolean) : []);
const pauseCounts = new Map();
function pauseRecord(name, content = "") {
  if (!pausePoints.has(name)) return null;
  const n = (pauseCounts.get(name) || 0) + 1;
  pauseCounts.set(name, n);
  writeFileSync(join(pauseDir, `${name}.${n}.entered`), content);
  return `${name}.${n}`;
}
async function pauseAt(name, { content = "", canFail = false } = {}) {
  const tag = pauseRecord(name, content);
  if (!tag) return;
  for (const deadline = Date.now() + 5000; Date.now() < deadline; await delay(10)) {
    if (existsSync(join(pauseDir, `${tag}.release`))) return;
    if (canFail && existsSync(join(pauseDir, `${tag}.fail`))) throw new Error("test write failure");
  }
  emit({ type: "diagnostic", text: `test pause ${tag} timed out` });
}

let permissionMode = "permission";
// Guide unless nixi.json says otherwise; unknown values are Guide too.
let trust = "guide";
// #279, per key. switches: the number of the last switch received; only that one may loosen the level.
// held: the number of a stricter switch that applies but is not saved (yet), else 0; the file cannot loosen
// the level while it stands, and only a saved switch by the owner lifts it.
// localGave: the local file, a saved switch or a broken start set the present level, not the shared file.
const switches = { trust: 0, permissionMode: 0 };
const held = { trust: 0, permissionMode: 0 };
const localGave = { trust: false, permissionMode: false };
let trustWrite = 0;           // the last trust switch whose write was queued
const effectiveTrust = () => (held.trust ? "guide" : trust);

async function loadSettings() {
  const shared = await sharedSettings();
  const local = await readLocalSettings(settingsPath);
  if (pausePoints.size) await pauseAt("start-read");
  desktopAgents = enabledDesktopAgents(local.value.desktopAgents);
  const broken = local.state === "broken";      // Guide, whatever the shared file says
  const settings = broken ? {} : { ...shared, ...local.value };
  permissionMode = settings.permissionMode === "yolo" ? "yolo" : "permission";
  trust = resolveTrust(settings.trust);
  for (const key in localGave) localGave[key] = broken || key in local.value;
  return local;
}

// #146: another client (the card, the companion, an editor) may change nixi.json while this
// bridge runs; follow it so every bridge enforces the level the user last chose. Never writes.
let stdinSwitching = 0;       // a trust/permission_mode switch from stdin is in flight: it owns the file
let followPending = false;
let followBroken = false;     // one diagnostic per bad spell, not per event
let followTimer = null;
let followGen = 0;            // bumped by every file event and stdin switch: a follow that awaited is stale if it moved
let following = false;        // one follow at a time; a request meanwhile reruns it after
let settingsApplied = false;  // a follow that comes due before start() waits for it (#279)
function followAgain() { followPending = false; followSettings().catch(() => {}); }
// Returns what went wrong, if anything: it runs before emit() can.
function watchSettings() {
  try {
    mkdirSync(settingsDir, { recursive: true });
    // The folder, not the file: saves rename a new file over the old one (#103), which ends a file watch.
    const watcher = watch(settingsDir, (_event, name) => {
      if (name && name !== "nixi.json" && name !== "nixi-shared.json") return;
      followGen++;
      clearTimeout(followTimer);
      followTimer = setTimeout(() => { followSettings().catch(() => {}); }, 150);
    });
    watcher.on("error", (error) => emit({ type: "diagnostic", text: `Stopped following ${settingsPath}: ${error.message}` }));
    watcher.unref();              // never keeps the bridge alive on its own
  } catch (error) {
    return `Not following ${settingsPath}: ${error.message}`;
  }
}
function switchSettled() {
  stdinSwitching--;
  if (stdinSwitching === 0 && followPending && !following) followAgain();
}
async function followSettings() {
  if (!settingsApplied || stdinSwitching > 0 || following || shuttingDown) { followPending = true; return; }
  following = true;
  try { await followOnce(); } finally {
    following = false;
    if (followPending && stdinSwitching === 0 && !shuttingDown) followAgain();
  }
}
// Once per key: an editor that deletes and then creates would repeat it on every save.
const keptSaid = new Set();
function sayKept(key) {
  if (keptSaid.has(key)) return;
  keptSaid.add(key);
  emit({ type: "notice", text: key === "trust"
    ? `\`${settingsPath}\` stopped setting the trust level, so this conversation stays at Guide. Set it in the file or type /mechanic to change it; a new conversation uses the shared settings.`
    : `\`${settingsPath}\` stopped setting the permission mode, so this conversation keeps asking before each change. Set it in the file or switch YOLO on to change it; a new conversation uses the shared settings.` });
}
async function followOnce() {
  const gen = followGen;
  // After any await, a newer file event or stdin switch makes this reading stale: stop, read again.
  const stale = () => { if (gen !== followGen || stdinSwitching > 0) { followPending = true; return true; } return false; };
  const shared = await sharedSettings();
  if (stale()) return;
  const { state, value: local } = await readLocalSettings(settingsPath);
  if (state === "broken") {
    if (pausePoints.size) await pauseAt("follow-unreadable");
    // Unreadable counts as off for Omarchy: resolve its waiting cards on this failed read, not a reread
    // (diff review F4, r2). Trust is left as it is.
    rejectBlockedPermissions({ unreadable: true });
    if (!followBroken) emit({ type: "diagnostic", text: `${settingsPath} is unreadable; trust left as it is` });
    followBroken = true;
    return;
  }
  const nextDesktop = capped(enabledDesktopAgents(local.desktopAgents));   // never past a held switch-off
  const settings = { ...shared, ...local };
  followBroken = false;
  if (stale()) return;
  let nextTrust = held.trust ? "guide" : resolveTrust(settings.trust);
  let nextMode = settings.permissionMode === "yolo" && !held.permissionMode ? "yolo" : "permission";
  // #279: a level set locally is not loosened because the local file stopped setting it.
  if (!("trust" in local) && localGave.trust && trust === "guide" && nextTrust === "mechanic") {
    nextTrust = "guide";
    sayKept("trust");
  }
  if (!("permissionMode" in local) && localGave.permissionMode && permissionMode === "permission" && nextMode === "yolo") {
    nextMode = "permission";
    if (nextTrust === "mechanic") sayKept("permissionMode");   // YOLO means nothing at Guide
  }
  // The shared file owns a level only once one from it is really taken: missing, broken or equal changes nothing.
  const noteSource = (key, was, now, wanted) => {
    if (now !== wanted) return;
    if (key in local) localGave[key] = true;
    else if (now !== was && shared[key] !== undefined) localGave[key] = false;
  };
  const trustWas = trust;
  const modeWas = permissionMode;
  const before = `${trust}/${permissionMode}`;
  if (nextTrust !== trust) {
    if (agentName === "codex") {
      emit({ type: "fatal", message: `Trust changed to ${nextTrust === "guide" ? "Guide" : "Mechanic"} — start a new conversation` });
      return shutdown().finally(() => process.exit(0));
    }
    if (nextTrust === "guide") {
      trust = "guide";                         // bites on receipt, as a switch from the card does (#106)
      cancelAllPendingPermissions();
      revokeAll("Guide");
      try {
        if (connection && sessionId) await applyTrustMode("guide", true);
      } catch (error) {
        emit({ type: "diagnostic", text: `Could not move the session to Guide: ${error.message}` });
      }
    } else {
      try {
        if (connection && sessionId) await applyTrustMode("mechanic", true);
        if (stale()) {                         // a newer change came in while the agent answered: don't loosen on old news
          await resetMode();
          return;
        }
        trust = "mechanic";
      } catch (error) {
        emit({ type: "diagnostic", text: `Could not move the session to Mechanic: ${error.message}` });
        resetMode();
      }
    }
  }
  noteSource("trust", trustWas, trust, nextTrust);
  if (stale()) {
    // A completed move to Guide still needs publishing; discard the stale file selection.
    if (`${trust}/${permissionMode}` !== before) emitSettings("file", false);
    return;
  }
  if (nextMode === "permission") permissionMode = "permission";
  else if (effectiveTrust() === "mechanic" && permissionMode !== "yolo") {
    permissionMode = "yolo";                   // YOLO only at Mechanic, as the card's own switch
    allowAllPendingPermissions().catch(() => {});
  }
  noteSource("permissionMode", modeWas, permissionMode, nextMode);
  const desktopChanged = desktopAgents.join() !== nextDesktop.join();
  desktopAgents = nextDesktop;
  rejectBlockedPermissions();
  if (desktopChanged || `${trust}/${permissionMode}` !== before) emitSettings("file", desktopChanged);
  if (pausePoints.size) await pauseAt("follow-done", { content: JSON.stringify({ rev: local.rev ?? null }) });
}

// The folder is watched before the first read, so a change saved during the start is followed. One read gives
// the level and "Ask for everything" (#27); the latter is fixed for the session: the agent's permission rules
// are set when it is spawned (OpenCode) or its session starts (Claude).
const notWatching = watchSettings();
const localAtStart = await loadSettings();
const askBeforeReading = localAtStart.asksReading;

// One write at a time per bridge, and rename() so the card never reads a
// half-written file (#103).
let settingsQueue = Promise.resolve();
let settingsWrites = 0;
// gen: only the desktopAgents handler passes it. Every other write, and a stale desktop one, is clamped to
// desktopCeiling, so no bridge write can turn a held switch-off back on (#249).
function mergeSettings(patch, gen) {
  const run = settingsQueue.then(async () => {
    if (pausePoints.size) await pauseAt("settings-write", { canFail: true });
    await mkdir(settingsDir, { recursive: true });
    // The UI writes its own keys (font scale) to this file. Merge a fresh read
    // rather than replace so changing one setting cannot drop the others.
    // Only a missing file starts empty. Anything unreadable fails the switch
    // rather than replacing the card's keys with this one patch.
    const { state, value: settings, reason } = await readLocalSettings(settingsPath);
    if (state === "broken") throw new Error(`${settingsPath} ${reason}`);
    Object.assign(settings, patch);
    if (desktopCeiling && !(gen !== undefined && gen === desktopGen))
      settings.desktopAgents = resolveDesktopAgents(settings.desktopAgents).filter(name => desktopCeiling.includes(name));
    const body = `${JSON.stringify(settings, null, 2)}\n`;
    if (Buffer.byteLength(body, "utf8") > SETTINGS_CAP)
      throw new Error(`${settingsPath} would be larger than 64 KiB`);
    const tmp = `${settingsPath}.tmp-${process.pid}-${++settingsWrites}`;
    try {
      await writeFile(tmp, body, { mode: 0o600 });
      if (pausePoints.size) await pauseAt("settings-rename", { canFail: true });
      await rename(tmp, settingsPath);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  });
  settingsQueue = run.catch(() => {});
  return run;
}

async function savePermissionMode(mode) {
  const nextMode = mode === "yolo" ? "yolo" : "permission";
  if (nextMode === "yolo" && effectiveTrust() !== "mechanic")
    throw new Error("YOLO is only available in Mechanic");
  const gen = ++switches.permissionMode;
  if (nextMode === "permission") {             // stricter: applies on receipt and holds until it is saved (#279)
    permissionMode = "permission";
    held.permissionMode = gen;
  }
  await mergeSettings({ permissionMode: nextMode });
  localGave.permissionMode = true;
  // A switch to Guide that arrived during the write: take the YOLO back (#106). Held until that is saved, or the
  // file would bring it back at the next /mechanic (#279).
  if (nextMode === "yolo" && effectiveTrust() !== "mechanic") {
    if (gen === switches.permissionMode) held.permissionMode = gen;
    await mergeSettings({ permissionMode: "permission" });
    if (held.permissionMode === gen) held.permissionMode = 0;
    throw new Error("YOLO is only available in Mechanic");
  }
  if (nextMode === "permission") {
    if (held.permissionMode === gen) held.permissionMode = 0;
  } else if (gen === switches.permissionMode) {
    permissionMode = "yolo";
    held.permissionMode = 0;
  }
}

function currentPolicy() {
  return trustPolicy(agentName, effectiveTrust(), permissionMode, aiMirrorCommand, desktopAgents, omarchyAgent);
}

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
  armStall(); // any event is progress (#102)
}

// #102: opencode's process once died mid-turn with no `done`, locking the UI.
// No update of any kind for IDLE (no tool running) or TOOL (one running) ends
// the SESSION: error, then fatal, then exit. The card shows its restart
// button and the companion starts a fresh bridge. A pending card pauses it.
// IDLE is 5 minutes and unmeasured: long enough that a slow model is not cut
// off, short enough to unlock a dead agent. NIXI_TURN_STALL_MS is for tests
// only: it can shorten the limits, never lengthen them, so it cannot switch
// the guard off.
const stallOverride = Number(process.env.NIXI_TURN_STALL_MS);
const stallScale = stallOverride > 0 && stallOverride < 300000 ? stallOverride / 300000 : 1;
const STALL_IDLE_MS = 300000 * stallScale;
const STALL_TOOL_MS = 15 * 60000 * stallScale;
const toolsInProgress = new Set();
// #259: ids of calls to ai-mirror's acting tools, so a later update that does not
// repeat the tool's name is still marked. Display metadata only; nothing here reads it.
const desktopCalls = new Map();   // call id -> "ai-mirror" | "omarchy" (#249)
// #277: an act that completed with no completed look after it gets one warning line.
// shortcut: it knows the agent looked, not what it saw; judging that needs the bridge to evaluate results.
const steps = new Map();   // call id -> "act" | "look"
let unchecked = false;
let stallTimer = null;
let stalled = false;

function armStall() {
  clearTimeout(stallTimer);
  stallTimer = null;
  if (!turnRunning || stalled || shuttingDown || pendingPermissions.size > 0) return;
  stallTimer = setTimeout(async () => {
    stalled = true;
    refusedThisTurn = ""; // the error says it; no second notice from a cancelled done
    connection?.cancel({ sessionId }).catch(() => {});
    emit({ type: "error", message: "The agent stopped responding, so this turn was ended." });
    try { for (const text of await changes.endTurn()) emit({ type: "notice", text }); } catch {}
    emit({ type: "fatal", message: "The agent stopped responding — start a new conversation." });
    shutdown().finally(() => process.exit(1));
  }, toolsInProgress.size ? STALL_TOOL_MS : STALL_IDLE_MS);
}

// The companion's pictures (#244): the digests of this turn's, so an echo is never saved, and the last image turn's
// data, so a late stderr line or error is still scrubbed. Never written anywhere.
let sentImages = new Set();
let lastSentData = [];        // the last 4 image turns' data: a line begun in one turn can end in the next
const digest = (data) => createHash("sha256").update(String(data)).digest("hex");

function messageText(content) {
  if (typeof content === "string") return content;
  if (content?.type === "text") return content.text || "";
  if (content?.type === "image" && sentImages.has(digest(content.data))) {
    emit({ type: "diagnostic", text: "Media skipped: the picture you sent" });
    return "";
  }
  // Media becomes markdown here, synchronously, so it keeps its place in the
  // stream. The text goes through the LEARNED filter like any other, but it
  // starts at a line break and its first character is "!" or "[", so it can
  // never read as a LEARNED line.
  // Guide never reads a named local file off disk; see blockMarkdown.
  const { markdown, error } = blockMarkdown(content, mediaDir, currentPolicy().permission !== "cancel");
  if (error) emit({ type: "diagnostic", text: `Media skipped: ${error}` });
  return markdown;
}

// Config options may be grouped one level deep.
function matchingValue(config, wanted) {
  if (!wanted) return "";
  const options = (config?.options || []).flatMap((option) => option.options ?? [option]);
  return options.some((option) => option.value === wanted) ? wanted : "";
}

async function applyRequestedModel(configOptions) {
  if (process.env.NIXI_INSPECT_CONFIG === "1")
    emit({ type: "config_options", configOptions });
  const requests = [
    { wanted: process.env.NIXI_MODEL, ids: ["model"], categories: ["model"] },
    { wanted: process.env.NIXI_REASONING_EFFORT,
      ids: ["reasoning_effort"], categories: ["thought_level"] },
  ];
  for (const request of requests) {
    if (!request.wanted) continue;
    const config = (configOptions || []).find((option) =>
      request.ids.includes(option.id) || request.categories.includes(option.category));
    // Claude's adapter resolves exact version IDs against its SDK metadata,
    // including versioned IDs exposed under aliases such as opus[1m].
    const value = matchingValue(config, request.wanted)
      || (agentName === "claude" && config?.category === "model" ? request.wanted : "");
    if (!config || !value) {
      throw new Error(`Configured ACP option unavailable: ${request.wanted}`);
    }
    const response = await connection.setSessionConfigOption({
      sessionId,
      configId: config.id,
      value,
    });
    configOptions = response.configOptions || configOptions;
    if (process.env.NIXI_INSPECT_CONFIG === "1")
      emit({ type: "config_options", configOptions });
  }
}

const childEnvironment = { ...process.env };
// ACP is the transport adapter; the installed system harness owns execution.
// Explicit deployment overrides retain precedence. Never silently use the
// adapter's transitive harness dependency when the system install is absent.
if (agentName === "codex")
  childEnvironment.CODEX_PATH = startupValue(() => resolveExecutable(agentName));
else if (agentName === "claude")
  childEnvironment.CLAUDE_CODE_EXECUTABLE = startupValue(() => resolveExecutable(agentName));
// Replaces any value from the environment: Nixi's permission rules are what
// make Guide safe with OpenCode, so the user's env must not be able to weaken them.
let noBrief = "";                // said by start(): emit() does not work this early
if (agentName === "opencode") {
  childEnvironment.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...opencodePermissions(askBeforeReading), ...opencodeBrief() });
  // ...and the cwd must not be able to weaken them either (#63). The agent's
  // cwd is ~/.config/nixi, which is unmanaged, so OpenCode was reading a second
  // config layer from a directory the agent can write to. Nixi's rules do not
  // win against it: an `opencode.json` there introduces `bash`/`edit`/`write`,
  // the keys the `"*": "ask"` wildcard never names, and a named key beats the
  // wildcard -- while a `.opencode/agent/*.md` permission block is appended
  // AFTER Nixi's rules, and the last matching rule is the one that applies, so
  // it overrides even `plan_exit: "deny"`. Both make a write produce no
  // permission request at all, which is precisely what Guide cannot cancel.
  //
  // This is #66's answer in OpenCode's dialect: remove the capability rather
  // than police a path. It drops only the cwd-derived layer -- the user's own
  // ~/.opencode and ~/.config/opencode still load, so it constrains the AGENT
  // against itself and leaves what the PERSON configured alone.
  childEnvironment.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
}
if (agentName === "codex") {
  let codexConfig = {};
  try { codexConfig = JSON.parse(process.env.CODEX_CONFIG || "{}"); } catch {}
  if (process.env.NIXI_MODEL) codexConfig.model = process.env.NIXI_MODEL;
  if (process.env.NIXI_REASONING_EFFORT)
    codexConfig.model_reasoning_effort = process.env.NIXI_REASONING_EFFORT;
  childEnvironment.CODEX_CONFIG = JSON.stringify(codexConfig);
}

const child = spawn(agentCommand[0], agentCommand.slice(1), {
  cwd,
  env: childEnvironment,
  stdio: ["pipe", "pipe", "pipe"],
});

child.stderr.setEncoding("utf8");
// Whole lines only, so a base64 run split across chunks is still scrubbed (#244). A line that never ends (a
// progress bar) is dropped past 64 KB, with a fixed notice, rather than held or sent in pieces.
const STDERR_LINE_MAX = 64 * 1024;
let stderrTail = "", stderrDropping = false;
child.stderr.on("data", (chunk) => {
  const lines = (stderrTail + String(chunk)).split("\n");
  stderrTail = lines.pop();
  for (const line of lines) {
    if (stderrDropping) { stderrDropping = false; continue; }      // the end of a dropped line
    if (line.length > STDERR_LINE_MAX) {                          // a long line whose end shares this chunk (#261)
      emit({ type: "diagnostic", text: "[a long agent stderr line was omitted]" });
      continue;
    }
    if (line.trim()) emit({ type: "diagnostic", text: scrub(line.trim(), lastSentData) });
  }
  if (stderrTail.length > STDERR_LINE_MAX) {
    if (!stderrDropping) emit({ type: "diagnostic", text: "[a long agent stderr line was omitted]" });
    stderrDropping = true;
    stderrTail = "";
  }
});
function flushStderr() {
  if (stderrTail.trim() && !stderrDropping) emit({ type: "diagnostic", text: scrub(stderrTail.trim(), lastSentData) });
  stderrTail = "";
  stderrDropping = false;
}
child.stderr.on("end", flushStderr);

const pendingPermissions = new Map();
let permissionSequence = 0;
let sessionId = null;
let connection = null;
let turnRunning = false;
// #251: the grant broker, its socket, the launcher runner, and the turn binding.
let broker = null;
let grantServer = null;
let runner = null;
let desk = null;
let signin = null;
let turn = 0;                      // incremented at each prompt
let modeStoppedThrough = -1;       // #279: the last turn whose cards the mode guard withdrew
let sweeps = 0;                    // #279: how often all cards were withdrawn; an edit in backup then is too
let stoppedThrough = 0;            // monotonic: every Stop raises it to the current turn
let turnEnded = Promise.resolve(); // settles when the running prompt's finally has run
const turnOf = new Map();          // Omarchy toolCallId -> the turn it was first reported in
const stoppedIds = new Set();      // tombstones of pruned ids: never bound again
const decisionOf = new Map();      // Omarchy toolCallId -> { state: pending|allowed|refused, tool }
const bindWaiters = new Map();     // toolCallId -> wakers of bindTurn calls holding for its report
const ranIds = new Set();          // ids that already started a run: one run per tool use (review F3)
const BIND_HOLD_MS = 1000;
const OMARCHY_PREFIX = "mcp__omarchy__";
const staleOmarchy = (toolCall, reqTurn) => isOmarchyCall(toolCall) && reqTurn <= stoppedThrough;
const withdrawn = (reqTurn) => reqTurn <= modeStoppedThrough;

// First sight only, never for a pruned id: a late report cannot re-enter an id under a later turn (r5 M-a).
function noteOmarchyCall(id) {
  if (typeof id !== "string" || !id || turnOf.has(id) || stoppedIds.has(id)) return;
  turnOf.set(id, turn);
  for (const wake of bindWaiters.get(id) ?? []) wake();
  bindWaiters.delete(id);
}

// The turn a run belongs to, from its ACP report. Never the current turn by default: unknown is refused.
async function bindTurn(toolUseId, tool) {
  const refuse = why => ({ ok: false, why });
  if (typeof toolUseId !== "string" || !toolUseId) return refuse("Nixi could not tie this call to a turn");
  if (stoppedIds.has(toolUseId)) return refuse("this call belongs to a stopped turn");
  if (!turnOf.has(toolUseId)) {
    await new Promise(resolve => {
      const wakers = bindWaiters.get(toolUseId) ?? [];
      const wake = () => { clearTimeout(timer); resolve(); };
      // Timed out: take this waker back, so an id never reported leaves nothing behind (review F5).
      const timer = setTimeout(() => {
        wakers.splice(wakers.indexOf(wake), 1);
        if (!wakers.length && bindWaiters.get(toolUseId) === wakers) bindWaiters.delete(toolUseId);
        resolve();
      }, BIND_HOLD_MS);
      wakers.push(wake);
      bindWaiters.set(toolUseId, wakers);
    });
    if (stoppedIds.has(toolUseId)) return refuse("this call belongs to a stopped turn");
    if (!turnOf.has(toolUseId)) return refuse("Nixi could not tie this call to a turn");
  }
  const decision = decisionOf.get(toolUseId);
  if (decision) {
    if (decision.tool !== tool) return refuse("this call was allowed for a different tool");
    if (decision.state === "pending") return refuse("this call's permission is still waiting for an answer");
    if (decision.state !== "allowed") return refuse("this call's permission was not given");
  }
  if (ranIds.has(toolUseId)) return refuse("this call already ran");
  ranIds.add(toolUseId);
  return { ok: true, turn: turnOf.get(toolUseId) };
}
// #102: opencode ends a turn on any refusal, leaving nothing on screen. Track
// what Guide refused, to explain a turn that ends cancelled after it.
let refusedThisTurn = "";
let userStopped = false; // the stop button, not a refusal, ended the turn

// #90: Mechanic backs up a file before the agent is allowed to write it. The
// agent writes after we answer, so the answer waits for the copy. Shell edits
// arrive as `execute` and are not covered. Edits get no "allow always" (see
// requestPermission): a standing yes would skip this backup on later edits.
const EDIT_KINDS = new Set(["edit", "delete", "move"]);
const stateHome = process.env.XDG_STATE_HOME || join(process.env.HOME || process.cwd(), ".local", "state");
// Remembered approvals (#114): exact commands the user answered "always", per agent and folder.
const always = createAlways(storePath(stateHome));
const changes = createChanges({
  stateDir: join(stateHome, "nixi", "changes"),
  cwd,
  home: process.env.HOME || process.cwd(),
  exec: (args) => new Promise((resolve) =>
    execFile("hyprctl", args, { timeout: 5000 }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout || "") }))),
});

async function guarded(toolCall, outcome, options, reqTurn) {
  // Only an allow* answer is a yes; a reject must not copy anything.
  const picked = options.find((o) => o.id === outcome.outcome.optionId);
  if (!String(picked?.kind || "").startsWith("allow")) return outcome;
  const stop = (answer) => {
    // A late answer to an earlier turn must not touch the watchdog of the one running now.
    if (reqTurn === turn) { toolsInProgress.delete(toolCall?.toolCallId); armStall(); }
    return answer;
  };
  // Every allow from every caller passes here: a stopped turn (#279, #251) or a switched-off Omarchy (#249) is
  // stopped at the last moment.
  if (withdrawn(reqTurn)) return stop({ outcome: { outcome: "cancelled" } });
  if (omarchyBlocked(toolCall) || staleOmarchy(toolCall, reqTurn)) return stop(choose(options, "reject_once"));
  if (effectiveTrust() === "mechanic" && EDIT_KINDS.has(toolCall?.kind)) {
    const before = sweeps;
    for (const text of await changes.backup(toolCall)) emit({ type: "notice", text });
    // /guide came during the copy (#279), also when /mechanic followed it.
    if (sweeps !== before || effectiveTrust() !== "mechanic") return stop({ outcome: { outcome: "cancelled" } });
  }
  if (withdrawn(reqTurn)) return stop({ outcome: { outcome: "cancelled" } });
  if (omarchyBlocked(toolCall) || staleOmarchy(toolCall, reqTurn)) return stop(choose(options, "reject_once"));
  return outcome;
}
let steeringSupported = false;
let imagesSupported = false;
let shuttingDown = false;
// Settles when the child exits. A spawn error rejects once(); the exit path
// only races this against a timeout, so a failed spawn just ends the wait.
const childExited = once(child, "exit").catch(() => {});

// #74: an MCP server named by a project config file is spawned at session start,
// outside the permission layer, and Nixi cannot stop it. It can notice it.
// claude-agent-acp forwards _meta.claudeCode.mcpServer = { name, source } on a
// permission request (dist/acp-agent.js:5627), where source "sdk" means the host
// registered it -- that is Nixi's own ai-mirror and nothing else. A request from
// any other server is one Nixi never attached, so it is reported.
//
// This is detection, not a control: the request is still handled by the policy
// below, cancelled at Guide like everything else. Its absence is logged once,
// because an adapter bump that drops the field would otherwise go quiet.
let mcpNoticed = false;
let mcpFieldSeen = false;
function noticeMcpSource(params) {
  const tool = params.toolCall?._meta?.claudeCode;
  if (!tool) return;
  if (tool.mcpServer === undefined) {
    if (!mcpFieldSeen && String(tool.toolName || "").startsWith("mcp__")) {
      mcpFieldSeen = true;
      emit({ type: "diagnostic", text: "This adapter does not say which MCP server a tool came from; unregistered servers cannot be noticed." });
    }
    return;
  }
  mcpFieldSeen = true;
  const registered = attachedMcpServers.indexOf(tool.mcpServer.name) >= 0;
  if (tool.mcpServer.source === "sdk" && registered) return;
  if (mcpNoticed) return;
  mcpNoticed = true;
  emit({ type: "diagnostic", text: `A tool arrived from an MCP server Nixi did not attach: ${String(tool.mcpServer.name).slice(0, 60)} (${String(tool.mcpServer.source).slice(0, 20)}). Nixi's permission rules still apply to it.` });
}

// #279: an edit that claude-agent-acp reports as kind "other", so EDIT_KINDS misses it.
const isNotebookEdit = (toolCall) => toolCall?._meta?.claudeCode?.toolName === "NotebookEdit"
  || toolCall?.title === "NotebookEdit" || toolCall?.rawInput?.notebook_path !== undefined;

// #114/#116: offer a standing yes only where Nixi can safely keep it. #279: nor where it would take the agent out
// of the level Nixi set: a mode card (the end of a plan), a notebook edit, Codex's permissions for the session.
function offersAlways(toolCall) {
  if (isClickOnly(toolCall) || isChained(toolCall)) return false;
  if (toolCall?.kind === "switch_mode" || isNotebookEdit(toolCall) || toolCall?.name === "request_permissions") return false;
  if (toolCall?.kind === "execute") return rememberable(toolCall, cwd);
  if (toolCall?.kind === "read" || toolCall?.kind === "search" || EDIT_KINDS.has(toolCall?.kind)) return false;
  return true;
}

const client = {
  sessionUpdate(params) {
    armStall(); // any update is progress, shown or not (#102)
    const update = params.update || {};
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = charts.push(learned.push(messageText(update.content) || ""));
        lastMessageId = update.messageId || lastMessageId;
        if (text) emit({ type: "text", text, messageId: update.messageId || "" });
        break;
      }
      case "tool_call":
      case "tool_call_update":
        if (update.status === "completed" || update.status === "failed") toolsInProgress.delete(update.toolCallId);
        else toolsInProgress.add(update.toolCallId);
        if (update.status === "completed") {
          changes.completed(update.toolCallId).catch((error) =>
            emit({ type: "diagnostic", text: `Could not record the finished edit: ${error.message}` }));
        }
        if (String(update._meta?.claudeCode?.toolName ?? "").startsWith(OMARCHY_PREFIX)) noteOmarchyCall(update.toolCallId);
        const desktopAgent = desktopAgentOf(update._meta?.claudeCode?.toolName, update.rawInput);
        if (desktopAgent) desktopCalls.set(update.toolCallId, desktopAgent);
        const step = desktopStepOf(update._meta?.claudeCode?.toolName, update.rawInput);
        // The adapter's result and hook updates repeat the name without the input (claude-agent-acp
        // renderer.js): never let them turn an input that observed for itself back into an act.
        if (step && (update.rawInput !== undefined || !steps.has(update.toolCallId))) steps.set(update.toolCallId, step);
        if (update.status === "completed" && steps.has(update.toolCallId)) unchecked = steps.get(update.toolCallId) === "act";
        emit({
          type: "tool",
          title: update.title || update.name || "Using a tool",
          status: update.status || "in_progress",
          toolCallId: update.toolCallId,  // opaque; lets a client tie this to its permission card (#96). Never logged.
          // desktop (#259): present, and true, only for a call to one of ai-mirror's acting
          // tools (input, a11y_act, window, launch, a clipboard write), from the first update
          // that shows it. It marks the request, not that it ran: this event is sent before
          // any permission answer, so "the agent acted" is desktop with status "completed".
          // Absent otherwise, never false. Not a security signal. Never logged.
          // desktopAgent (#249): which backend, beside desktop. Display metadata too. Never logged.
          ...(desktopCalls.has(update.toolCallId) ? { desktop: true, desktopAgent: desktopCalls.get(update.toolCallId) } : {}),
        });
        // After the event is built, or the finished one would lose its mark.
        if (update.status === "completed" || update.status === "failed") {
          desktopCalls.delete(update.toolCallId);
          steps.delete(update.toolCallId);
        }
        break;
      case "agent_thought_chunk":
        emit({ type: "status", text: "Thinking…" });
        break;
      // #279: the mode is Nixi's to set. A subagent's session is not this one.
      case "current_mode_update":
        if (params.sessionId === sessionId) modeReported(update.currentModeId);
        break;
      case "config_option_update":
        if (params.sessionId === sessionId) modeReported(modeOf(update.configOptions));
        break;
      default:
        break;
    }
    return Promise.resolve();
  },

  requestPermission(params) {
    armStall();
    // #251: the request's own turn, before any await; every Omarchy fence compares it with stoppedThrough.
    const reqTurn = turn;
    const callId = params.toolCall?.toolCallId;
    const omarchyTool = isOmarchyCall(params.toolCall) && typeof callId === "string" && callId;
    if (omarchyTool) {
      noteOmarchyCall(callId);
      const name = String(params.toolCall?._meta?.claudeCode?.toolName ?? "");
      decisionOf.set(callId, { state: "pending", tool: name.startsWith(OMARCHY_PREFIX) ? name.slice(OMARCHY_PREFIX.length) : name });
    }
    const requestId = `permission-${++permissionSequence}`;
    const title = params.toolCall?.title || params.toolCall?.name || "Use a tool";
    const options = (params.options || []).map((option) => ({
      id: option.optionId,
      label: option.name,
      kind: option.kind,
    })).filter((option) => option.kind !== "allow_always" || offersAlways(params.toolCall));
    noticeMcpSource(params);
    return (async () => {
      if (await isWhatsappRead(params.toolCall, cwd)) {
        toolsInProgress.delete(params.toolCall?.toolCallId);
        emit({ type: "status", text: "Read refused: WhatsApp data" });
        return guarded(params.toolCall, choose(options, "reject_once"), options, reqTurn);
      }
      if (agentName === "opencode" && params.toolCall?.kind === "read") {
        try {
          const path = resolve(cwd, params.toolCall.locations?.[0]?.path ?? params.toolCall.rawInput?.path);
          if (isSecretPath(await realpath(path))) {
            toolsInProgress.delete(params.toolCall.toolCallId);
            emit({ type: "status", text: "Read refused: secret path" });
            return guarded(params.toolCall, choose(options, "reject_once"), options, reqTurn);
          }
        } catch (error) {
          if (error.code !== "ENOENT") {
            toolsInProgress.delete(params.toolCall.toolCallId);
            emit({ type: "status", text: "Read refused: path could not be resolved" });
            return guarded(params.toolCall, choose(options, "reject_once"), options, reqTurn);
          }
          // A missing file holds no secret; it is an ordinary read below (OpenCode reports it).
        }
        // A request with a command in it is not a read, whatever it calls itself (#283).
        if (!askBeforeReading && params.toolCall.rawInput?.command === undefined) return guarded(params.toolCall, choose(options, "allow_once"), options, reqTurn);
      }
      // #251: Omarchy's desktop from the shell is refused, a live grant included; a switched-off Omarchy is refused.
      // No card either way.
      for (const [refuse, text] of [[omarchyScreenVerb, "Omarchy's desktop only through Nixi's tools"], [omarchyBlocked, "Omarchy is switched off"]]) {
        if (!refuse(params.toolCall)) continue;
        toolsInProgress.delete(params.toolCall?.toolCallId);
        if (isClickOnly(params.toolCall)) auditSend(params.toolCall, options.find((o) => o.kind === "reject_once") ?? null);
        emit({ type: "status", text });
        return choose(options, "reject_once");
      }
      const policy = currentPolicy();
      // Guide: non-read requests that ask for permission never run, and nothing
      // is shown to approve. OpenCode reads were checked above.
      if (policy.permission === "cancel") {
        refusedThisTurn = title;
        toolsInProgress.delete(params.toolCall?.toolCallId); // refused: it will not run
        if (isClickOnly(params.toolCall)) auditSend(params.toolCall, null);
        emit({ type: "status", text: `Guide · not run: ${title}` });
        return { outcome: { outcome: "cancelled" } };
      }
      // A herdr write skips YOLO's auto-yes: the click is the only guard (#95).
      const clickOnly = isClickOnly(params.toolCall);
      const secret = policy.permission === "yolo" && await touchesSecret(params.toolCall, cwd);
      if (pausePoints.size) await pauseAt("decision");
      if (policy.permission === "yolo" && currentPolicy().permission === "cancel") {
        refusedThisTurn = title;
        toolsInProgress.delete(params.toolCall?.toolCallId);
        if (clickOnly) auditSend(params.toolCall, null);
        emit({ type: "status", text: `Guide · not run: ${title}` });
        return { outcome: { outcome: "cancelled" } };
      }
      if (secret) emit({ type: "status", text: "YOLO · asks: secret path" });
      if (policy.permission === "yolo" && currentPolicy().permission === "yolo" && !clickOnly && !secret) {
        const outcome = choose(options, "allow_once");
        if (outcome.outcome.outcome === "selected") emit({ type: "status", text: `YOLO · ${title}` });
        const answer = await guarded(params.toolCall, outcome, options, reqTurn);
        if (answer.outcome.outcome === "cancelled" || currentPolicy().permission !== "ask") return answer;   // else YOLO went off during the backup: the card asks (#279)
      }
      // #114: after Guide and YOLO, never before. rememberable() rechecks secrets and chaining
      // at match time, and the adapter only ever hears allow_once.
      if (policy.permission === "ask" && rememberable(params.toolCall, cwd) && options.some((o) => o.kind === "allow_once")) {
        const command = keyOf(params.toolCall);
        let hit = false;
        try { hit = await always.match(agentName, cwd, command); }
        catch (error) { emit({ type: "diagnostic", text: `Remembered approvals: ${error.message}` }); }
        // The lookup awaited: a switch to Guide meanwhile wins, as it does for a queued card.
        if (currentPolicy().permission === "cancel") {
          refusedThisTurn = title;
          toolsInProgress.delete(params.toolCall?.toolCallId);
          emit({ type: "status", text: `Guide · not run: ${title}` });
          return { outcome: { outcome: "cancelled" } };
        }
        if (hit) {
          always.touch(agentName, cwd, command).catch(() => {});
          emit({ type: "status", text: `Remembered · ${title}` });
          return guarded(params.toolCall, choose(options, "allow_once"), options, reqTurn);
        }
      }
      // An await above may have ended after the mode guard's sweep, a switch-off's, or a Stop: no card for it
      // (#279, #249, #251).
      if (withdrawn(reqTurn)) {
        toolsInProgress.delete(params.toolCall?.toolCallId);
        if (clickOnly) auditSend(params.toolCall, null);
        return { outcome: { outcome: "cancelled" } };
      }
      if (omarchyBlocked(params.toolCall) || staleOmarchy(params.toolCall, reqTurn)) {
        toolsInProgress.delete(params.toolCall?.toolCallId);
        if (clickOnly) auditSend(params.toolCall, options.find((o) => o.kind === "reject_once") ?? null);
        emit({ type: "status", text: "Omarchy is switched off" });
        return choose(options, "reject_once");
      }
      const { detail, omitted } = permissionDetail(params.toolCall);
      const summary = params.toolCall?.rawInput?.description;  // plain words for the companion's question (S26)
      emit({ type: "permission", id: requestId, title, options, detail, omitted,
        ...(typeof summary === "string" && summary.trim() ? { summary: summary.trim() } : {}),
        ...(clickOnly ? { confirm: "click" } : {}),
        // the exact command, so a client can check it is the one it asked for (companion stages, #144)
        ...(typeof params.toolCall?.rawInput?.command === "string" ? { command: params.toolCall.rawInput.command } : {}),
        ...(typeof params.toolCall?.toolCallId === "string" && params.toolCall.toolCallId ? { toolCallId: params.toolCall.toolCallId } : {}) });
      return new Promise((resolve) => {
        pendingPermissions.set(requestId, { resolve, options, toolCall: params.toolCall, reqTurn });
        armStall();
      });
    })().then((outcome) => {
      // #251: the final decision is written before the agent hears it, for the card, YOLO and remembered allows alike.
      if (omarchyTool) {
        const picked = options.find((o) => o.id === outcome?.outcome?.optionId);
        const allowed = outcome?.outcome?.outcome === "selected" && String(picked?.kind || "").startsWith("allow");
        // A request Stop pruned stays pruned: no decision re-enters for a tombstoned id (review F5).
        if (stoppedIds.has(callId)) decisionOf.delete(callId);
        else decisionOf.set(callId, { state: allowed ? "allowed" : "refused", tool: decisionOf.get(callId)?.tool ?? "" });
      }
      return outcome;
    });
  },
};

// #97: Codex's read-only sandbox reads every file, and codex-acp 2.1.1 rejects
// the permission profile that would fence secrets, so Guide can't be kept.
const CODEX_GUIDE_REFUSAL = "Guide can't keep secrets from Codex — use Claude for Guide, or switch to Mechanic";

// With a broken nixi.json the switch cannot be saved, so the advice is the repair (#279).
const CODEX_REFUSED = localAtStart.state !== "broken" ? CODEX_GUIDE_REFUSAL
  : `\`${settingsPath}\` ${localAtStart.reason}, so Nixi starts at Guide, and Codex cannot run at Guide. Fix or delete the file, then start a new conversation.`;

let codexRefused = false;

// #251: the broker. Admission reads live state on every call; nothing here caches it. Its events go to the companion.
// A test may only shorten the broker's waits (30 s request, 10 min idle), never lengthen them, as NIXI_TURN_STALL_MS.
const grantOverride = Number(process.env.NIXI_GRANT_REQUEST_MS);
const grantScale = grantOverride > 0 && grantOverride < 30000 ? grantOverride / 30000 : 1;
const admit = (scope, callTurn) => admitDecision({
  card: grantCard(process.env), session: sessionId !== null, trust: effectiveTrust(),
  omarchyOn: desktopAgents.includes("omarchy"), omarchyOnDisk: omarchyOnDisk(),
  turnRunning, turn, stoppedThrough,
}, scope, callTurn);
function startBroker() {
  broker = createBroker({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms * grantScale),
    clearTimer: timer => clearTimeout(timer),
    // grant_request carries the agent's name for the card (spec §1), capped plain text.
    emit: event => emit(event.type === "grant_request" ? { ...event, agent: String(agentName).slice(0, 40) } : event),
    admit,
    // Every end of a grant stops its children (spec §3). #195: after that kill, the desk may put the desktop away.
    // Stop calls it itself; a turn-end or idle revoke only for a killed show, never for one the owner showed.
    onRevoke: (scopes, all, reason) => {
      const killed = runner?.stopScopes(scopes, all) ?? Promise.resolve();
      if (signin?.revoked(reason, killed)) return; // an open sign-in ends; it hides after the kill (Stop: the stop handler)
      if (reason === "stop") return;
      killed.then(() => { if (!["turn", "idle"].includes(reason) || desk.showKilled()) desk.cleanup(reason); });
    },
  });
  desk = createDesk({ emit, run: options => runner.runInternal(options),
    gate: () => desktopAgents.includes("omarchy") && omarchyOnDisk() });
  // #195: the sign-in is offered only with the card (NIXI_SIGNIN_CARD=1) and the grant socket.
  signin = createSignin({ runner: { runInternal: o => runner.runInternal(o), stopExternal: () => runner.stopExternal() },
    desk, broker, emit, admit, bindTurn, capable: () => Boolean(signinReady().signin && grantServer), newId: randomUUID });
  runner = createRunner({ broker, admit, bindTurn, env: launcherEnv(process.env, omarchyAgent?.path ?? ""),
    pause: name => (pausePoints.size ? pauseAt(name) : undefined), onDesk: event => desk.onDesk(event), signin });
}

const revokeAll = reason => broker?.revoke("all", reason);
function fenceTurn(reason) {
  revokeAll(reason);
  stoppedThrough = Math.max(stoppedThrough, turn);
  for (const [id, callTurn] of turnOf) if (callTurn <= stoppedThrough) { turnOf.delete(id); decisionOf.delete(id); ranIds.delete(id); stoppedIds.add(id); }
}

// The bare exits stop the launchers first, capped at 1 s; process.on("exit") is the last resort for any other path.
function exitAfterStop(code) {
  Promise.race([runner ? runner.stop() : null, delay(1000)]).finally(() => process.exit(code));
}
process.on("exit", () => runner?.killAllSync());

// #195: ready says signin only when the companion asked for the card with NIXI_SIGNIN_CARD exactly 1; the shown
// state follows ready, then every change.
const signinReady = () => (process.env.NIXI_SIGNIN_CARD === "1" ? { signin: true } : {});
const emitDeskState = () => { if (signinReady().signin) emit({ type: "desk_state", shown: desk?.shown() ?? false }); };

// #195: the owner's desk_show and desk_hide. Admission is only Omarchy switched on (memory and disk).
async function deskCommand(message) {
  const of = message.type;
  const id = stopId(message.id);
  if (!desk || !desktopAgents.includes("omarchy") || !omarchyOnDisk())
    return ack(of, false, { id, message: "Omarchy is switched off: turn it on in Nixi's Settings" });
  // While a sign-in is open: desk_hide in waiting hides and leaves it waiting, in lent it is Not now; the rest waits.
  const open = signin?.state() ?? "none";
  if (open === "lent" && of === "desk_hide") return ack(of, signin.notnow(signin.openId()).ok, { id });
  if (open !== "none" && !(open === "waiting" && of === "desk_hide")) return ack(of, false, { id, message: "A sign-in is waiting" });
  const result = await (of === "desk_show" ? desk.show() : desk.hide());
  ack(of, result.ok, { id, ...(result.message ? { message: result.message } : {}) });
  if (desk.showKilled()) desk.cleanup("owner"); // after the ack: a killed show may be on screen
}

// #195: the card's buttons. Acked at once, before any show or hide runs.
function signinCommand(message) {
  const of = message.type;
  const result = signin ? signin[of.slice("signin_".length)](message.id) : { ok: false, message: "No sign-in is waiting for that" };
  ack(of, result.ok, { id: stopId(message.id), ...(result.message ? { message: result.message } : {}) });
}

const stopId = id => (typeof id === "string" ? id.slice(0, 200) : Number.isFinite(id) ? id : null);
// The Stop button (#251). Never gated by trust, session or Codex. Answers within a 2 s budget.
async function stopEverything(message) {
  const late = Symbol("late");
  const budget = delay(2000, late, { ref: false });
  fenceTurn("stop");
  for (const [id, pending] of [...pendingPermissions.entries()]) {
    if (!isOmarchyCall(pending.toolCall)) continue;
    pendingPermissions.delete(id);
    emit({ type: "permission_end", id });
    toolsInProgress.delete(pending.toolCall?.toolCallId);
    if (isClickOnly(pending.toolCall)) auditSend(pending.toolCall, pending.options.find((o) => o.kind === "reject_once") ?? null);
    pending.resolve(choose(pending.options, "reject_once"));
  }
  const attached = attachedMcpServers.includes("omarchy");
  const unbound = attached && !grantServer;   // the adapter then runs children the bridge cannot see
  // #195: after every child is dead, the desk's cleanup hide runs beside quit; parts.desk races the budget alone.
  let deskStarted;
  const deskPart = new Promise(resolve => { deskStarted = resolve; });
  const work = (async () => {
    const result = runner ? await runner.stop() : { calls: true, forced: 0 };
    deskStarted(desk ? desk.cleanup("stop") : true);
    const browser = attached ? await runner.quit() : true;
    return { ...result, browser };
  })();
  let turnPart = Promise.resolve(true);
  if (turnRunning && connection && sessionId) {
    userStopped = true;
    connection.cancel({ sessionId }).catch(() => {});
    turnPart = turnEnded.then(() => true);
  }
  const [done, turnOver, deskDone] = await Promise.all([Promise.race([work, budget]), Promise.race([turnPart, budget]),
    Promise.race([deskPart, budget])]);
  const finished = done !== late;
  const parts = {
    grants: true,
    calls: finished && done.calls && !unbound,
    browser: finished && done.browser && !unbound,
    turn: turnOver === true,
    desk: deskDone === true,
  };
  const forced = finished ? done.forced : 0;
  // Test-only, non-blocking: what Stop left behind (review F5).
  pauseRecord("stop-acked", JSON.stringify({ bindWaiters: bindWaiters.size, decisions: decisionOf.size, turns: turnOf.size }));
  ack("stop", Object.values(parts).every(Boolean), { id: stopId(message.id), parts, forced });
}

// #251: the socket, before newSession, so the omarchy server's env can name it. No XDG_RUNTIME_DIR, no socket.
async function startGrantSocket() {
  if (!process.env.XDG_RUNTIME_DIR || !omarchyAgent) return;
  const token = randomUUID();
  try {
    grantServer = await serveBroker(process.env.XDG_RUNTIME_DIR, {
      token,
      onRun: (conn, message) => runner.run(conn, message), // guard:socket-run: only ever the model's tool under scopeOf
      onCancel: (conn, call) => runner.cancel(conn, call),
      onClose: conn => runner.closeConn(conn),
    });
  } catch {
    // Never the path: only a fixed text crosses.
    emit({ type: "diagnostic", text: "Nixi's grant socket is off: its folder is missing or not safe, so Omarchy's desktop tools stay refused." });
    return;
  }
  omarchyAgent.grantSocket = grantServer.path;
  omarchyAgent.grantToken = token;
  omarchyAgent.signin = signinReady().signin === true; // the adapter lists agent_desktop_signin only then (#195)
}

// Claude's tutor brief, for a session in nixi's config directory. settingSources ["user"] (#63) also drops the
// CLAUDE.md there (measured with Claude Code 2.1.358, #275), so it is sent as an appended system prompt. Read from
// the package, never from the config directory: the agent can write there.
// OPENCODE_DISABLE_PROJECT_CONFIG also drops the AGENTS.md in the cwd (#284).
function opencodeBrief() {
  if (resolve(cwd) !== resolve(nixiConfigDir)) return {};
  const path = fileURLToPath(new URL("../share/CLAUDE.md", import.meta.url));
  if (existsSync(path)) return { instructions: [path] };
  noBrief = "Nixi's brief could not be read, so OpenCode starts without it.";
  return {};
}

function claudeBrief() {
  if (resolve(cwd) !== resolve(nixiConfigDir)) return {};
  try {
    return { systemPrompt: { append: readFileSync(new URL("../share/CLAUDE.md", import.meta.url), "utf8") } };
  } catch (error) {
    emit({ type: "diagnostic", text: `Nixi's brief could not be read, so Claude starts without it: ${error.message}` });
    return {};
  }
}

async function start() {
  if (notWatching) emit({ type: "diagnostic", text: notWatching });
  if (noBrief) emit({ type: "diagnostic", text: noBrief });
  startBroker();
  settingsApplied = true;
  if (followPending) followAgain();
  if (agentName === "codex" && trust === "guide") {
    // No session. Stay up (ready) so the card's switch to Mechanic can reach us;
    // the stdin loop below answers only trust, close and prompt in this state.
    codexRefused = true;
    await killChild(); // the module-load spawn is kept; its exit is expected, not a fatal
    emit({ type: "notice", text: CODEX_REFUSED });
    emit({ type: "ready", steeringSupported: false, steeringIdleSafe: false, images: false, permissionMode, trust, desktopAgents: desktopAgentSettings(), grants: true, ...signinReady() });
    emitDeskState();
    return;
  }
  if (localAtStart.state === "broken")
    emit({ type: "notice", text: `\`${settingsPath}\` ${localAtStart.reason}, so this conversation runs at Guide${
      askBeforeReading ? " and may refuse to read files" : ""}. Fix or delete the file, then start a new conversation.` });
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout),
  );
  connection = new ClientSideConnection(() => client, stream);
  const initialized = await connection.initialize({
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { session: { configOptions: {} } },
  });
  steeringSupported = initialized?._meta?.steering?.supported === true;
  imagesSupported = initialized?.agentCapabilities?.promptCapabilities?.image === true;
  const model = process.env.NIXI_MODEL;
  // Fixed for the life of the session: ACP has no way to attach or detach a
  // server afterwards. A session started at Guide therefore has no desktop
  // control even if the user switches to Mechanic later -- see the note in the
  // trust handler, which says so rather than leaving it a mystery.
  // One snapshot feeds both the servers and the permission rules (#249): copy the list before any await.
  await startGrantSocket();
  const { mcpServers } = currentPolicy();
  const enabledAtStart = [...desktopAgents];
  const session = await connection.newSession({ cwd, mcpServers,
    ...(agentName === "claude" ? {
      _meta: { ...claudeBrief(), claudeCode: { options: {
        ...(model ? { model } : {}),
        // The agent's cwd is ~/.config/nixi, so Claude Code would read
        // .claude/settings.json and PreToolUse hooks from a directory the agent
        // can write to -- letting an approved write grant it standing
        // permissions, or install a hook that runs a shell command with no
        // prompt (#63). The adapter's default is ["user","project","local"];
        // naming only "user" drops the two that live in the cwd.
        //
        // "user", not [], because Nixi is a card on someone else's machine: it
        // constrains what the AGENT can do to itself and leaves what the PERSON
        // configured alone. It drops the cwd's CLAUDE.md too, so
        // claudeBrief() sends the tutor brief instead (#275).
        settingSources: ["user"],
        // #279: no bypassPermissions in this session. The adapter allows it unless this is exactly false.
        allowDangerouslySkipPermissions: false,
        // Light mode (snowflake#175): only removes tools; strict at this session's own Guide.
        ...leanOptions(process.env, agentName, effectiveTrust()),
        settings: {
          remoteControlAtStartup: false,   // #291: the person's own setting must not open a Nixi session to other devices
          ...(model ? { model, availableModels: [model] } : {}),
          permissions: claudePermissions(askBeforeReading, trust, enabledAtStart),
        },
      } } },
    } : {}),
  });
  sessionId = session.sessionId;
  attachedMcpServers = mcpServers.map((server) => server.name);
  sessionModes = session.modes || null;
  configOptions = session.configOptions || [];
  await applyRequestedModel(configOptions);
  await applyTrustMode();
  // Armed only now (#279): the session starts in the agent's own mode, and a change of model reports one too.
  modeGuard = true;
  judgeMode();
  // Before ready, not after: the card reads this stdout from the moment it
  // spawns the bridge, so there is nothing to wait for -- and anything emitted
  // after ready races every consumer that treats ready as "the session is up
  // and I can look at what arrived".
  noticeUnaccountedEnvironment();
  emit({
    type: "ready",
    steeringSupported,
    desktopAgents: desktopAgentSettings(),
    steeringIdleSafe: true,
    images: imagesSupported,
    permissionMode,
    trust,
    grants: true,
    ...signinReady(),
  });
  emitDeskState();
}

// One filter per turn: a LEARNED line split across chunks is still caught.
let learned = createLearnedFilter();
// After it: the card sees text with each nixi-chart block already drawn.
let charts = createChartFilter("");
let lastMessageId = "";
const learnedDir = process.env.NIXI_DATA || join(process.env.HOME || process.cwd(), ".local", "share", "nixi");
// Images the agent sends, written by the bridge. Pruned once, here at startup.
const mediaDir = join(learnedDir, "images");
try { prepareMediaDir(mediaDir); }
catch (error) { emit({ type: "diagnostic", text: `Media directory unavailable: ${error.message}` }); }

async function finishLearned() {
  const { facts, visible: tail } = learned.flush();
  const visible = charts.push(tail) + charts.flush();
  if (visible) emit({ type: "text", text: visible, messageId: lastMessageId });
  // Guide does not write. LEARNED.md is a write, and one that steers later
  // sessions -- nixi-context reads it as a notes source and grounding.js
  // prepends the result to future prompts. #41 settled that reading is not
  // changing and writing is, which is why Guide keeps unprompted reads; the
  // same distinction says it must not accumulate durable state that alters its
  // own future behaviour behind a promise that nothing changes (#51).
  if (effectiveTrust() === "guide" || facts.length === 0) return;
  try {
    await appendLearned(facts, learnedDir);
    // Kept, so say so. Hiding the write was deliberate -- a bare LEARNED: line
    // is noise -- but the user could not see their tutor forming a belief about
    // their machine, or correct it.
    emit({ type: "learned", facts });
  } catch (error) {
    emit({ type: "diagnostic", text: `Could not record LEARNED facts: ${error.message}` });
  }
}

async function prompt(text, images = []) {
  if (!connection || !sessionId) throw new Error("ACP session is not ready");
  if (turnRunning) throw new Error("The agent is already handling a prompt");
  turnRunning = true;
  turn += 1;
  let settleTurn;
  turnEnded = new Promise(resolve => { settleTurn = resolve; });
  refusedThisTurn = "";
  userStopped = false;
  stalled = false;
  toolsInProgress.clear();
  desktopCalls.clear();   // a refused call gets no finished update, so its id would stay (#259)
  steps.clear();
  unchecked = false;
  emit({ type: "status", text: "Thinking…" });
  try {
    const grounding = await groundPrompt(text);
    // Stop pressed while grounding: connection.cancel had nothing to cancel yet.
    if (userStopped) { emit({ type: "done", stopReason: "cancelled" }); return; }
    if (grounding.error) emit({ type: "diagnostic", text: `nixi-context unavailable: ${grounding.error}` });
    learned = createLearnedFilter();
    charts = createChartFilter(mediaDir);
    sentImages = new Set(images.map((block) => digest(block.data)));
    if (images.length) lastSentData = [...images.map((block) => block.data), ...lastSentData].slice(0, 4 * 4);
    const response = await connection.prompt({
      sessionId,
      prompt: [{ type: "text", text: grounding.prompt }, ...images],
    });
    if (stalled) return; // the guard has ended the session
    await finishLearned();
    // text, not notice: the companion shows it in the reply (same messageId) and speaks it (#277).
    if (unchecked && !userStopped && (response.stopReason || "end_turn") === "end_turn")
      emit({ type: "text", text: "\n\nI couldn't confirm that this worked: nothing was checked after the last action. Please have a look.", messageId: lastMessageId });
    for (const text of await changes.endTurn()) emit({ type: "notice", text });
    if (response.stopReason === "cancelled" && refusedThisTurn && !userStopped)
      emit({ type: "notice", text: `The agent stopped instead of answering — at Guide it can't do what it tried (${refusedThisTurn.slice(0, 80)}). Try Mechanic, or ask differently.` });
    emit({ type: "done", stopReason: response.stopReason || "end_turn" });
  } finally {
    turnRunning = false;
    broker?.endTurn();   // foreground lasts the turn it was given in
    settleTurn();
    sentImages.clear();
    armStall(); // clears the timer
    // A failed or cancelled turn skips the endTurn above; without this its change
    // set stays open and the next turn's edits join it. A no-op after success.
    for (const text of await changes.endTurn()) emit({ type: "notice", text });
    // A cancelled or failed turn never reaches finishLearned, so anything the
    // chart filter is still holding -- a block whose closing fence never
    // arrived -- would be dropped. flush() is idempotent: on the success path
    // it has already run and returns nothing.
    const held = charts.flush();
    if (held) emit({ type: "text", text: held, messageId: lastMessageId });
  }
}

function steerFailure(id, message, outcome = null) {
  ack("steer", false, { outcome, id, message });
}

async function steer(text, id) {
  if (!connection || !sessionId) throw new Error("ACP session is not ready");
  if (!turnRunning) throw new Error("There is no active turn to steer");
  if (!steeringSupported) throw new Error("This ACP agent does not support steering");
  const response = await connection.request("_session/steering", {
    sessionId,
    prompt: [{ type: "text", text }],
    _meta: { steering: { idleBehavior: "promptRequired" } },
  });
  const outcome = response?.outcome ?? null;
  if (outcome === "injected") ack("steer", true, { outcome, id });
  else steerFailure(id, "The task had already finished", outcome);
}

// One JSON line per decision on a herdr write (#95). Append-only, 0600, and the
// command only: never terminal output.
let sendsLogChecked = false;
function auditSend(toolCall, picked) {
  // Omarchy (#249): the verb only, never the command's arguments.
  const omarchy = isOmarchyAgent(toolCall);
  const whatsapp = !omarchy && isWhatsapp(toolCall);
  const command = toolCall?.rawInput?.command;
  const gog = !omarchy && isGogSend(toolCall);
  const detail = omarchy ? { kind: "omarchy", verb: omarchyVerb(toolCall) } : whatsapp ? { kind: "whatsapp" }
    : gog ? gogSendDetail(toolCall) : (herdrWriteDetail(toolCall)
    || { ...(isUnread(toolCall) ? { kind: "unread" } : { pane: "" }), text: String(Array.isArray(command) ? command.join(" ") : (command ?? "")) });
  try {
    const path = join(learnedDir, "sends.log");
    mkdirSync(learnedDir, { recursive: true });
    appendFileSync(path, JSON.stringify({
      ts: new Date().toISOString(), ...detail, ...(gog || whatsapp || omarchy ? {} : { text: detail.text.slice(0, 500) }), cwd,
      // No picked option = cancelled (Guide, shutdown, trust change, an unknown id).
      decision: !picked ? "cancelled" : String(picked.kind).startsWith("allow") ? "allow" : "deny",
      optionKind: picked?.kind || "cancelled",
    }) + "\n", { mode: 0o600 });
    // appendFile's mode only applies to a new file; tighten one that already existed.
    if (!sendsLogChecked) { sendsLogChecked = true; try { chmodSync(path, 0o600); } catch {} }
  } catch (error) {
    emit({ type: "diagnostic", text: `Could not write the send audit: ${error.message}` });
  }
}

function answerPermission(message) {
  const pending = pendingPermissions.get(message.id);
  if (!pending) return;
  pendingPermissions.delete(message.id);
  let picked = pending.options.find((item) => item.id === String(message.optionId || ""));
  // #249: switched off since the card was shown (a hand edit counts before the follow publishes it).
  // #251: or its turn was stopped.
  if (omarchyBlocked(pending.toolCall) || staleOmarchy(pending.toolCall, pending.reqTurn)) {
    toolsInProgress.delete(pending.toolCall?.toolCallId);
    if (isClickOnly(pending.toolCall)) auditSend(pending.toolCall, pending.options.find((o) => o.kind === "reject_once") ?? null);
    pending.resolve(choose(pending.options, "reject_once"));
    emit({ type: "status", text: "Omarchy is switched off" });
    return;
  }
  // No standing yes for Omarchy's MCP tools: "always" reaches the agent as once. With no allow_once, the call is
  // cancelled and reported like any refusal (diff review F3, r2).
  if (picked?.kind === "allow_always" && isOmarchyCall(pending.toolCall)) {
    picked = pending.options.find((o) => o.kind === "allow_once");
    pending.resolve(picked ? guarded(pending.toolCall, choose(pending.options, "allow_once"), pending.options, pending.reqTurn)
      : { outcome: { outcome: "cancelled" } });
  } else
  // #114: "always" for a plain command is kept by the bridge; the adapter gets allow_once, so no
  // adapter-side rule (Claude's own can be wildcards) ever widens it. Anything else is forwarded as picked.
  if (picked?.kind === "allow_always" && rememberable(pending.toolCall, cwd)
      && pending.options.some((o) => o.kind === "allow_once")) {
    const command = keyOf(pending.toolCall);
    always.record(agentName, cwd, command)
      .then(() => emit({ type: "notice", text: `Remembered: ${command} — /always to review` }))
      .catch((error) => emit({ type: "diagnostic", text: `Remembered approvals: ${error.message}` }));
    pending.resolve(guarded(pending.toolCall, choose(pending.options, "allow_once"), pending.options, pending.reqTurn));
  } else {
    pending.resolve(guarded(pending.toolCall, select(pending.options, String(message.optionId || "")), pending.options, pending.reqTurn));
  }
  if (!String(picked?.kind || "").startsWith("allow")) toolsInProgress.delete(pending.toolCall?.toolCallId);
  if (isClickOnly(pending.toolCall)) auditSend(pending.toolCall, picked ?? null);
  emit({ type: "status", text: String(picked?.kind || "").startsWith("allow") ? "Working…" : "Tool denied" });
}

// /always list | forget <n> | clear, for this agent in this folder (#114). Never adds.
async function alwaysCommand(message) {
  const action = String(message.action || "list");
  try {
    if (action === "forget") {
      if (!(await always.forget(agentName, cwd, Number(message.n)))) emit({ type: "notice", text: `No remembered approval ${message.n}.` });
    } else if (action === "clear") await always.clear(agentName, cwd);
    else if (action !== "list") return emit({ type: "notice", text: `Unknown /always action: ${action}. Use list, forget <n> or clear.` });
    const entries = await always.list(agentName, cwd);
    emit({ type: "notice", text: entries.length
      ? `Remembered for ${agentName} here:\n${entries.map((e) => `${e.n}. ${e.command}`).join("\n")}\n/always forget <n> or /always clear to take one back.`
      : `Nothing remembered for ${agentName} here.` });
    emit({ type: "always_list", entries });
  } catch (error) {
    emit({ type: "diagnostic", text: `Remembered approvals: ${error.message}` });
  }
}

// The ACP answer for the option of this kind, or cancelled if there is none.
// Honour the option the user actually picked. choose() below selects a KIND on
// the user's behalf, which is right for YOLO and the allow-all path and wrong
// for an answer -- collapsing every answer to allow_once is what discarded the
// agent's "allow always" entirely (#53).
function select(options, id) {
  // The SDK delivers options to the client as { id, label, kind }; only the
  // ACP response back to the agent calls the field optionId. choose() below
  // already matched on .id -- select() must too.
  const option = options.find((item) => item.id === id);
  return { outcome: option ? { outcome: "selected", optionId: option.id } : { outcome: "cancelled" } };
}

// #44: one acknowledgement shape for every request the card makes. There were
// three near-identical triples -- trust/trust_error, permission_mode/
// permission_mode_error, steered/steering_error -- each with its own pending
// flag on the card and its own reset path. Two of the three forgot to reset,
// which is #40. One shape means one place to clear, so that class of bug
// cannot recur per-request-kind.
//
// `of` names the request being answered and matches the inbound message type,
// so a reader can follow one word from the card's write to the bridge's reply.
function ack(of, ok, extra = {}) {
  emit({ type: "ack", of, ok, ...extra });
}

function choose(options, kind) {
  const option = options.find((item) => item.kind === kind);
  return { outcome: option ? { outcome: "selected", optionId: option.id } : { outcome: "cancelled" } };
}

function cancelAllPendingPermissions() {
  sweeps++;
  for (const [id, pending] of pendingPermissions.entries()) {
    pendingPermissions.delete(id);
    if (!shuttingDown) emit({ type: "permission_end", id });
    toolsInProgress.delete(pending.toolCall?.toolCallId);
    if (isClickOnly(pending.toolCall)) auditSend(pending.toolCall, null);
    pending.resolve({ outcome: { outcome: "cancelled" } });
  }
}

// A switch-off resolves every pending card it now blocks (#249).
function rejectBlockedPermissions({ unreadable = false } = {}) {
  if (unreadable || !desktopAgents.includes("omarchy")) revokeAll("Omarchy switched off");
  for (const [id, pending] of [...pendingPermissions.entries()]) {
    if (!(unreadable ? isOmarchyCall(pending.toolCall) : omarchyBlocked(pending.toolCall))) continue;
    pendingPermissions.delete(id);
    emit({ type: "permission_end", id });
    toolsInProgress.delete(pending.toolCall?.toolCallId);
    if (isClickOnly(pending.toolCall)) auditSend(pending.toolCall, pending.options.find((o) => o.kind === "reject_once") ?? null);
    pending.resolve(choose(pending.options, "reject_once"));
  }
}

let sessionModes = null;
let configOptions = [];
// The MCP servers this session was created with. ACP fixes them at newSession,
// so a later trust change cannot add or remove one -- which is exactly why the
// diagnostic below must compare against THIS, not against the current policy.
let attachedMcpServers = [];

// The session mode is the second layer under the permission policy. An agent that does not offer the level's own
// mode gets the other one Nixi knows; one that offers neither is refused, because its own mode may write without
// asking, and then Guide has nothing to cancel (#279). An agent with no modes at all relies on permission handling.
// An agent that never answers leaves the card's trustPending set forever, so
// /mechanic, /guide and the YOLO badge become silent no-ops for the life of the
// conversation (#40). Bounded like shutdown()'s close, but this one REJECTS:
// the caller has to be able to tell a hang from a success. ref: false so the
// losing timer cannot hold the bridge open.
const MODE_TIMEOUT_MS = Number(process.env.NIXI_MODE_TIMEOUT_MS) || 8000;
async function withModeTimeout(promise) {
  const expired = Symbol("expired");
  const result = await Promise.race([promise, delay(MODE_TIMEOUT_MS, expired, { ref: false })]);
  if (result === expired)
    throw Object.assign(new Error(`the agent did not answer within ${MODE_TIMEOUT_MS / 1000}s`), { timedOut: true });
  return result;
}

const MODE_ECHO_MS = 5000;       // how long after Nixi's own set the agent may still report that mode
const MODE_SAVE_MS = 30000;      // how long a save may keep Mechanic's mode tolerated before it is in force (#281)
let modeGuard = false;           // armed once the first mode is set
let modeQueue = Promise.resolve();
let modePending = 0;             // sets under way or waiting in it
let modeSent;                    // the mode Nixi asked for last
let modeSaid;                    // { id, fitted }: the agent's last report since the last set; fitted: it was right then
let modeOpen = new Set();        // the mode the agent confirmed last and those Nixi sent since: it can be in any of them
let endModeSave = () => {};      // ends the tolerance of a switch to Mechanic that is being saved
const modeAsked = new Map();     // mode -> number of sets and saves still tolerating reports of it
const modeSetFor = {};           // level -> the mode Nixi used for it, which can be the fallback
let modeRestoring = false;
let modeTimes = 0;               // sets whose time for a late report still runs; a save is not one
let modeSets = 0;                // sets of the restore under way, or of the last one while its time runs
let modeStopped = false;         // a turn was stopped for the mode and the notice has not said so yet

const levelName = (level) => (level === "mechanic" ? "Mechanic" : "Guide");
const modeOption = (options) => (options || []).find((item) => item.category === "mode");
const modeOf = (options) => modeOption(options)?.currentValue;
const sessionModeIds = () => (sessionModes?.availableModes || []).map((mode) => mode.id);
const offeredModes = () => [...sessionModeIds(),
  ...(modeOption(configOptions)?.options || []).flatMap((item) => item.options ?? [item]).map((item) => item.value)];
const modeFor = (level) => trustModes(agentName, level).known.find((id) => offeredModes().includes(id));
const modeFits = (id) => trustModes(agentName, effectiveTrust()).allowed.includes(id) || modeSetFor[effectiveTrust()] === id;
const modeWrong = () => modeSaid !== undefined && !modeFits(modeSaid.id) && !(modeAsked.get(modeSaid.id) > 0);

// Returns what ends it. Not at once: the agent's report of a switch can come after its answer, and after the next one's.
function tolerateModes(ids, ofSet = true) {
  if (ofSet) modeTimes++;
  for (const id of ids) modeAsked.set(id, (modeAsked.get(id) || 0) + 1);
  let ending = false;
  return () => {
    if (ending) return;
    ending = true;
    setTimeout(() => {
      for (const id of ids) modeAsked.set(id, modeAsked.get(id) - 1);
      if (ofSet) modeTimes--;
      if (!modeWrong() && modeTimes === 0) modeSets = 0;
      judgeMode();
    }, MODE_ECHO_MS).unref();
  };
}

// #281: the agent is in Mechanic's mode already while a slow disk still has Guide in force.
function tolerateModeSave() {
  endModeSave = tolerateModes([modeSetFor.mechanic], false); // the mode it asked for; the agent's answer can offer others
  setTimeout(endModeSave, MODE_SAVE_MS).unref();
  return endModeSave;
}

// One change at a time, so the agent ends in the mode of the last one (#279). targetTrust is explicit so the mode
// can be applied BEFORE the global `trust` is updated; without it, the level in force when the change is sent.
function applyTrustMode(targetTrust, ownerSwitch = false) {
  if (ownerSwitch) endModeSave();
  modePending++;
  const run = modeQueue.then(() => setTrustMode(targetTrust ?? effectiveTrust(), ownerSwitch)).finally(() => { modePending--; });
  modeQueue = run.catch(() => {});
  return run;
}

// Returns the mode the agent's answer names, if it names one.
async function setTrustMode(level, ownerSwitch) {
  const { allowed, known } = trustModes(agentName, level);
  const modeId = modeFor(level);
  if (modeId === undefined) {
    if (offeredModes().length > 0)
      throw new Error(`this agent offers no ${known.join(" or ")} mode, so Nixi cannot hold ${levelName(level)}`);
    emit({ type: "diagnostic", text: `Session mode ${allowed[0]} is not offered by this agent; relying on permission handling` });
    return;
  }
  if (modeId !== allowed[0])
    emit({ type: "diagnostic", text: `Session mode ${allowed[0]} is not offered by this agent; using ${modeId}` });
  const before = modeSaid;
  modeSaid = undefined;          // said before this set, so out of date once it is answered
  const settled = tolerateModes(ownerSwitch ? new Set([...modeOpen, modeId]) : [modeId]);
  modeSent = modeSetFor[level] = modeId;
  modeOpen.add(modeId);
  try {
    if (sessionModeIds().includes(modeId)) {
      await withModeTimeout(connection.setSessionMode({ sessionId, modeId }));
      modeOpen = new Set([modeId]);
      return;
    }
    // OpenCode offers its modes as a config option rather than ACP session modes.
    const answered = await withModeTimeout(connection.setSessionConfigOption({ sessionId, configId: modeOption(configOptions).id, value: modeId })
      .then((response) => {
        configOptions = response.configOptions || configOptions;
        modeReported(modeOf(response.configOptions));
        return modeOf(response.configOptions);
      }));
    if (answered === undefined || answered === modeId) modeOpen = new Set([modeId]);
    return answered;
  } catch (error) {
    // Not changed, so what it said before still counts. Except when it never answered and the mode was right when
    // it was reported: such an agent keeps the conversation (#40).
    if (!(error.timedOut && before?.fitted)) modeSaid ??= before;
    throw error;
  } finally {
    settled();
  }
}

// The mode of the level in force again, after a switch to Mechanic that did not happen (#279). Still part of the
// owner's switch, so the agent may yet report the mode it is leaving (#281). Not when another set is under way: a newer
// switch has its own time for that, and this must not make it longer.
async function resetMode() {
  if (!connection || !sessionId) return;
  try { await applyTrustMode(undefined, modePending === 0); } catch (error) {
    if (!shuttingDown) emit({ type: "diagnostic", text: `Could not set the session mode again: ${error.message}` });
  }
}

// #279: the mode guard. The agent can change its own mode without a card, and from then on most cards stop. Only
// what the agent reports is judged, never what Nixi asked for.
function modeReported(id) {
  if (typeof id !== "string" || offeredModes().length === 0) return;
  // Also right: the mode Nixi asked for last. During /mechanic the report comes before the level changes.
  modeSaid = { id, fitted: modeFits(id) || id === modeSent };
  judgeMode(true);
}
function judgeMode(fresh = false) {
  if (!modeGuard || shuttingDown || !modeWrong()) return;
  if (turnRunning) {
    modeStopped = true;
    userStopped = true;          // Nixi's stop, not a refusal
    connection.cancel({ sessionId }).catch(() => {});
  }
  modeStoppedThrough = turn;     // a card still being prepared is not in the sweep
  cancelAllPendingPermissions();
  fenceTurn("mode");
  if (modeRestoring) return;     // it looks at modeSaid itself
  modeRestoring = true;
  const was = `The agent was in ${modeSaid.id.slice(0, 40)} mode, which ${levelName(effectiveTrust())} does not allow`;
  (modeSets === 2 && fresh ? Promise.reject(new Error("it changed again")) : restoreMode(fresh)).then(() => {
    emit({ type: "notice", text: `${was}. Nixi ${modeStopped ? "stopped the turn and " : ""}put the mode back.` });
    modeStopped = false;
  }).catch((error) => {
    if (shuttingDown) return;
    emit({ type: "fatal", message: `${was}, and Nixi could not keep it in the right mode: ${error.message}. Start a new conversation.` });
    return shutdown().finally(() => process.exit(1));
  }).finally(() => { modeRestoring = false; });
}
// Twice at most: nothing says whether a report that comes during a set is older or newer than its answer. A fresh
// report soon after the first set's answer gets the second one, or an agent that always goes back would never end.
async function restoreMode(fresh) {
  const unsure = modeSets === 2; // the restore before this one ended with a wrong report too
  if (!fresh || modeSets === 0) {
    await applyTrustMode();
    modeSets = 1;
    if (!modeWrong()) return;
  }
  const answered = await applyTrustMode();
  modeSets = 2;
  if (modeWrong() && (unsure || answered === modeSaid.id)) throw new Error("it stayed there");
}

async function allowAllPendingPermissions() {
  if (effectiveTrust() !== "mechanic") return;
  for (const [id, pending] of [...pendingPermissions.entries()]) {
    if (isClickOnly(pending.toolCall)) continue; // still needs its own click (#95)
    if (await touchesSecret(pending.toolCall, cwd)) continue; // so does a secret (#127)
    // The check awaited: the card may have been answered, or the trust level left.
    if (!pendingPermissions.has(id) || effectiveTrust() !== "mechanic" || permissionMode !== "yolo") continue;
    if (omarchyBlocked(pending.toolCall)) continue;   // the switch-off sweep owns it (#249)
    pendingPermissions.delete(id);
    emit({ type: "permission_end", id });
    pending.resolve(guarded(pending.toolCall, choose(pending.options, "allow_once"), pending.options, pending.reqTurn).then((answer) => {
      if (answer.outcome.outcome === "cancelled" || currentPolicy().permission !== "ask") return answer;
      // YOLO went off again during the backup, and the card is gone: not run (#279).
      toolsInProgress.delete(pending.toolCall?.toolCallId);
      emit({ type: "status", text: `YOLO is off · not run: ${pending.toolCall?.title || "a tool"}` });
      return choose(pending.options, "reject_once");
    }));
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(stallTimer);
  clearTimeout(followTimer);
  cancelAllPendingPermissions();
  revokeAll("shutdown");
  grantServer?.close();
  // Bound graceful ACP close before signalling the child. Remain alive long
  // enough to reap it; a detached kill timer cannot help after bridge exit.
  try {
    if (connection && sessionId)
      await Promise.race([connection.closeSession({ sessionId }), delay(350)]);
  } catch {}
  await killChild();
}

// SIGTERM, wait, SIGKILL, wait: the child is gone when this returns.
async function killChild() {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await Promise.race([childExited, delay(500)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([childExited, delay(150)]);
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    emit({ type: "error", message: "Invalid UI command" });
    return;
  }
  // #251: Stop is never gated by trust, session or Codex. A grant answer is the companion's click; malformed is ignored.
  if (message.type === "stop") return void stopEverything(message);
  // #195: the owner's show and hide. No grant, no card, between tasks too; Stop is the only other ungated message.
  if (message.type === "desk_show" || message.type === "desk_hide") return void deskCommand(message);
  if (message.type === "signin_go" || message.type === "signin_done" || message.type === "signin_notnow") return void signinCommand(message);
  if (message.type === "grant") {
    if (typeof message.id !== "string" || !["allow", "deny"].includes(message.answer)) return;
    if (!broker?.answer(message.id, message.answer === "allow"))
      emit({ type: "diagnostic", text: "A grant answer named no open request; nothing was granted." });
    return;
  }
  // /always only reads or narrows, so it works at any trust level and with no session (#114).
  if (message.type === "always") return alwaysCommand(message);
  if (message.type === "remember") {
    appendLearned([String(message.text || "")], learnedDir).then(
      (written) => written ? ack("remember", true) : ack("remember", false, { message: String(message.text || "").trim() ? "LEARNED.md is a link, so nothing was saved" : "Nothing to remember" }),
      (error) => ack("remember", false, { message: error.message }),
    );
    return;
  }
  const steerId = typeof message.id === "string" ? message.id : null;
  if (codexRefused) {
    if (message.type === "prompt") emit({ type: "error", message: CODEX_REFUSED });
    else if (message.type === "trust") {
      if (resolveTrust(message.trust) === "guide") return ack("trust", true, { trust: "guide" });
      stdinSwitching++; followGen++;           // this switch exits on its own message; the watch must not race it
      mergeSettings({ trust: "mechanic" }).then(() => {
        ack("trust", true, { trust: "mechanic" });
        emit({ type: "fatal", message: "Trust set to Mechanic — start a new conversation to use Codex" });
        exitAfterStop(0);
      }).catch((error) => { switchSettled(); ack("trust", false, { trust: "guide", message: `Could not change trust level: ${error.message}` }); });
    } else if (message.type === "close") exitAfterStop(0);
    else if (message.type === "steer") steerFailure(steerId, CODEX_REFUSED);
    else if (message.type === "desktopAgents") ack("desktopAgents", false, { message: CODEX_REFUSED });
    else if (message.type === "permission_mode")
      ack("permission_mode", false, { mode: permissionMode, message: CODEX_REFUSED });
    else if (message.type === "undo") emit({ type: "notice", text: "Nothing to undo: no session." });
    return;
  }
  if (message.type === "prompt") {
    // Pictures from the companion (#244). A refusal is an error alone, like any failed prompt: the companion ends
    // its turn on it, so a done after it would answer the next prompt.
    const checked = checkImages(message.images, imagesSupported);
    if (checked.error) return emit({ type: "error", message: checked.error });
    prompt(String(message.text || ""), checked.blocks).catch((error) => {
      if (stalled) return; // the guard already reported; the closed connection is its doing
      const fatal = needsNewSession(error);
      emit({ type: fatal ? "fatal" : "error", message: scrub(explainHarnessError(error, agentName), lastSentData) });
      if (fatal) shutdown().finally(() => process.exit(1));
    });
  } else if (message.type === "steer") {
    steer(String(message.text || ""), steerId).catch((error) => {
      steerFailure(steerId, error?.message ?? String(error));
    });
  } else if (message.type === "undo") {
    // Undo changes the machine; Guide promises nothing does. Leaving Guide is typed.
    if (turnRunning) emit({ type: "notice", text: "Undo is refused while a turn is running." });
    else if (effectiveTrust() === "guide") emit({ type: "notice", text: "Undo changes your machine: type /mechanic first." });
    else changes.undo().then((result) => emit({ type: "notice", text: result.message }));
  } else if (message.type === "permission") {
    answerPermission(message);
  } else if (message.type === "desktopAgents") {
    if (!Array.isArray(message.enabled)) return ack("desktopAgents", false, { message: "enabled must be an array" });
    // Before the session exists its servers are being chosen: a change now could
    // be reported as applied while the session starts with the old list.
    if (!sessionId) return ack("desktopAgents", false, { message: "Nixi is still starting. Try again in a moment." });
    stdinSwitching++; followGen++;
    const next = enabledDesktopAgents(message.enabled);
    // #249: narrowing applies on receipt, the newest message wins, and a switch-off holds until a newer
    // message's write succeeds (desktopCeiling). Widening still waits for the write.
    const gen = ++desktopGen;
    const before = desktopAgents;
    desktopCeiling = (desktopCeiling ?? desktopAgents).filter(name => next.includes(name));
    if (desktopAgents.some(name => !next.includes(name))) {
      desktopAgents = desktopAgents.filter(name => next.includes(name));
      rejectBlockedPermissions();
    }
    pauseRecord("desktop-received");
    mergeSettings({ desktopAgents: next }, gen).then(() => {
      if (gen !== desktopGen) return ack("desktopAgents", true, { desktopAgents: desktopAgentSettings() });   // stale: no settings event
      desktopAgents = next;
      desktopCeiling = null;
      rejectBlockedPermissions();
      ack("desktopAgents", true, { desktopAgents: desktopAgentSettings() });   // same shape as ready and settings
      emitSettings("stdin", before.join() !== next.join());
    }).catch(error => ack("desktopAgents", false, { message: error.message })).finally(switchSettled);
  } else if (message.type === "trust") {
    stdinSwitching++; followGen++;
    const next = resolveTrust(message.trust);
    const gen = ++switches.trust;
    const refused = agentName === "codex" && next === "guide";
    // Apply the ACP mode FIRST, then persist and publish. A failed switch to
    // Mechanic writes nothing and leaves `trust` alone, and the failed ack
    // carries the level actually in force (#40).
    // A switch to Guide is stricter, so it bites on receipt, not on confirmation
    // (#106), and holds when the agent or the write fails (#279).
    if (next === "guide") {
      if (!refused) { trust = "guide"; held.trust = gen; }
      cancelAllPendingPermissions();
      revokeAll("Guide");
    }
    (async () => {
      if (refused) throw new Error(CODEX_GUIDE_REFUSAL);
      if (connection && sessionId) await applyTrustMode(next, true);
      // An overtaken switch writes nothing, or the file would end on the older choice. Guide still does
      // until a newer write is queued: the newer switch can fail.
      if (next === "guide" ? gen > trustWrite : gen === switches.trust) {
        trustWrite = gen;
        const saved = next === "mechanic" ? tolerateModeSave() : () => {};
        try { await mergeSettings({ trust: next }); } finally { saved(); }
        localGave.trust = true;
        if (held.trust === gen) held.trust = 0;
      }
      if (next === "mechanic" && gen === switches.trust) {
        trust = "mechanic";
        held.trust = 0;
        // A restore can have sent Guide's mode while this switch was being saved.
        if (modeSent !== modeFor("mechanic")) resetMode();
      }
      // Leaving Mechanic must not leave an approval waiting in the card.
      if (trust === "guide") cancelAllPendingPermissions();
      ack("trust", true, { trust });
      // The session's MCP servers were fixed when it was created. Switching up
      // to Mechanic cannot attach ai-mirror to a session that started at Guide,
      // and silently lacking desktop control would read as a broken feature.
      // Rebuilding the session here would instead discard the conversation.
      if (trust === "mechanic" && attachedMcpServers.length === 0
          && currentPolicy().mcpServers.length > 0)
        emit({ type: "diagnostic", text: "Desktop control starts with a new session: this one began at Guide." });
    })().catch((error) => {
      ack("trust", false, { trust: effectiveTrust(), message: held.trust === gen
        ? `Guide for this conversation, until you type /mechanic. It was not saved: ${error.message}`
        : `Could not change trust level: ${error.message}` });
      // The agent may be in Mechanic's mode already (#279). A newer switch sends its own.
      if (next === "mechanic" && gen === switches.trust) resetMode();
    }).finally(switchSettled);
  } else if (message.type === "permission_mode") {
    stdinSwitching++; followGen++;
    savePermissionMode(message.mode).then(() => {
      if (permissionMode === "yolo") allowAllPendingPermissions().catch(() => {});
      ack("permission_mode", true, { mode: permissionMode });
    }).catch((error) => {
      ack("permission_mode", false, { mode: permissionMode, message: message.mode !== "yolo" && held.permissionMode
        ? `Asking before each change in this conversation, until you switch YOLO on again. It was not saved: ${error.message}`
        : `Could not save permission mode: ${error.message}` });
    }).finally(switchSettled);
  } else if (message.type === "cancel" && connection && sessionId) {
    userStopped = true;
    connection.cancel({ sessionId }).catch(() => {});
  } else if (message.type === "close") {
    shutdown().finally(() => process.exit(0));
  }
});
input.on("close", () => shutdown());

child.on("exit", (code, signal) => {
  if (!shuttingDown && !codexRefused) {
    // Its last stderr first, scrubbed (#244): the companion stops reading at fatal.
    Promise.race([once(child.stderr, "end"), delay(500)]).catch(() => {}).finally(() => {
      flushStderr();
      emit({ type: "fatal", message: `ACP agent exited (${signal || code})` });
      exitAfterStop(code || 0);
    });
  }
});
child.on("error", (error) => {
  emit({ type: "fatal", message: error.message });
  process.exit(1);
});

process.on("SIGTERM", () => shutdown().finally(() => process.exit(0)));
process.on("SIGINT", () => shutdown().finally(() => process.exit(0)));

start().catch((error) => {
  emit({ type: "fatal", message: explainHarnessError(error, agentName) });
  child.kill("SIGTERM");
  exitAfterStop(1);
});
