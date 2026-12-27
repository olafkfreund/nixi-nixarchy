// What Nixi lets the agent do, per trust level.
//
// Guide is the default and must stay safe: the agent may explain, never CHANGE
// the machine. Neither adapter offers a mode that guarantees that by itself --
// asked over ACP, Claude describes `plan` as "Create a plan before making
// changes" and Codex's closest, `read-only`, as "Always ask to edit external
// files and use the internet". So Guide's guarantee is the bridge CANCELLING
// every permission request it receives except OpenCode reads, with the session mode as a
// second layer. OpenCode reads are checked against resolved paths in the bridge.
//
// Permission coverage matters (#41).
// Reading is not changing, and Guide deliberately allows it: a tutor that
// cannot look at your configuration cannot teach you about it. Read, Grep and
// Glob are granted below in BOTH trust levels, and Claude Code applies that
// allowlist itself -- so those three never reach ACP as a permission request,
// and there is nothing for the bridge to cancel. Everything that writes,
// executes, or reaches the network still produces a request, and in Guide every
// one of those is cancelled.
//
// Secret reads are fenced in both levels: see SECRET_PATHS.
//
// Mechanic asks before each change: every request is shown in the card and
// needs an explicit yes. YOLO (auto-approve) is upstream's and is only honoured
// from Mechanic; it can never be reached from Guide.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export function resolveTrust(value) {
  return value === "mechanic" ? "mechanic" : "guide";
}

// The local nixi.json, read one way by every reader (#279): { state, value, reason, asksReading }.
//   missing: nothing is there, so the shared file applies.
//   usable:  a JSON object.
//   broken:  something is there and cannot be used. Never treated as missing: that let a damaged file
//            hand the level to the shared one.
// `reason` never quotes the file. asksReading is askBeforeReading; for a broken file it is true when the text
// mentions that setting or could not be read. bin/nixi-watch-attention mirrors these rules.
export const SETTINGS_CAP = 64 * 1024;                          // its SETTINGS_CAP
const SETTINGS_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK; // opening a FIFO must not block
const unread = (reason) => ({ state: "broken", value: {}, reason, asksReading: true });
function unsuitable(stat) {
  if (!stat.isFile()) return unread("is not a regular file");
  return stat.size > SETTINGS_CAP ? unread("is larger than 64 KiB") : null;
}
function unopened(error, isLink) {
  if (error.code !== "ENOENT") return unread(`cannot be read (${error.code || "error"})`);
  return isLink ? unread("is a link to a missing file") : { state: "missing", value: {}, asksReading: false };
}
function parseSettings(bytes) {
  if (bytes.length > SETTINGS_CAP) return unread("is larger than 64 KiB"); // it grew since the stat
  const text = bytes.toString("utf8");
  // An editor that saved UTF-16 leaves a NUL between the letters.
  const broken = (reason) => ({ ...unread(reason), asksReading: text.replaceAll("\0", "").includes("askBeforeReading") });
  let value;
  try { value = JSON.parse(text); } catch { return broken("is not valid JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return broken("does not hold a JSON object");
  return { state: "usable", value, asksReading: value.askBeforeReading === true };
}

// Read at most cap + 1 bytes so a file that grows after stat (or has stat.size === 0, like /proc) cannot
// exhaust memory before parseSettings rejects it, matching _read_capped in bin/nixi-watch-attention (#279).
async function readCapped(handle, cap) {
  const buf = Buffer.allocUnsafe(cap + 1);
  let total = 0;
  while (total < buf.length) {
    const { bytesRead } = await handle.read(buf, total, buf.length - total, null);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buf.subarray(0, total);
}

function readCappedSync(fd, cap) {
  const buf = Buffer.allocUnsafe(cap + 1);
  let total = 0;
  while (total < buf.length) {
    const bytesRead = readSync(fd, buf, total, buf.length - total, null);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buf.subarray(0, total);
}

export async function readLocalSettings(path) {
  let handle;
  try {
    handle = await open(path, SETTINGS_FLAGS);
    return unsuitable(await handle.stat()) ?? parseSettings(await readCapped(handle, SETTINGS_CAP));
  } catch (error) {
    return unopened(error, await lstat(path).then((stat) => stat.isSymbolicLink(), () => false));
  } finally { await handle?.close().catch(() => {}); }
}

// For callers that may not await between the check and the answer (#249).
export function readLocalSettingsSync(path) {
  let fd;
  try {
    fd = openSync(path, SETTINGS_FLAGS);
    return unsuitable(fstatSync(fd)) ?? parseSettings(readCappedSync(fd, SETTINGS_CAP));
  } catch (error) {
    let isLink = false;
    try { isLink = lstatSync(path).isSymbolicLink(); } catch {}
    return unopened(error, isLink);
  } finally { if (fd !== undefined) closeSync(fd); }
}

const MODES = {
  claude: { guide: "plan", mechanic: "default" },
  codex: { guide: "read-only", mechanic: "read-only" },
  opencode: { guide: "plan", mechanic: "build" },
};

// #279. allowed: the modes a level may be in, its own first; Guide's is never looser.
// known: every mode Nixi sets, in the order to try them when the agent does not offer the first.
export function trustModes(agent, trust) {
  const modes = MODES[agent] || MODES.claude;
  const allowed = [...new Set([modes[resolveTrust(trust)], modes.guide])];
  return { allowed, known: [...new Set([...allowed, modes.mechanic])] };
}

// OpenCode's own defaults resolve every tool to "allow": a write runs without
// any permission request, so Guide's cancel would have nothing to cancel, and
// its plan mode still allows bash. Nixi's rules are appended after OpenCode's
// built-in ones and win: everything asks, and the agent may not
// leave plan mode itself. `*` also covers MCP and plugin tools from the user's
// opencode.json. Verified on p620 (plan step 17b).
//
// #102: opencode 2.0.32 ends the whole turn on any refusal, and its own
// external_directory check asks for every read outside the project, so Guide
// could not read /etc/hostname. external_directory is allowed; `read` is
// asked, with SECRET_PATHS also config-denied (a deny is enforced by
// opencode itself, no card). Measured: grep/glob apply no path denies, so
// grep/glob/list ask for every path instead of silently reaching ~/.ssh.
//
// opencode matches a path relative to its project root when the file is inside
// it (the cwd falls back to $HOME), as well as absolute ones, so the patterns
// are anchor-free: `*.ssh/*` matches `.ssh/k` and `/home/u/.ssh/k`, and `*.ssh`
// the directory itself, which its read tool lists. Over-matching is fine for a deny.
export function opencodePathDenies(paths) {
  const denies = [];
  for (const path of paths) {
    if (path.startsWith("//")) continue; // Claude's absolute spelling; these cover it already
    const dir = path.endsWith("/**");
    const base = dir ? path.slice(0, -3) : path;
    const free = base.startsWith("~/") ? `*${base.slice(2)}` : base.startsWith("**/") ? `*${base.slice(3).replace(/^\*/, "")}` : base;
    denies.push(...(dir ? [`${free}/*`, free] : [free]));
  }
  return denies;
}

export const opencodeSecretDenies = () => opencodePathDenies(SECRET_PATHS);

export function isSecretPath(realPath) {
  return opencodeSecretDenies().some((pattern) => {
    const regex = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${regex}$`, "s").test(realPath);
  });
}

// The real path of `path`, or of its deepest existing parent plus the rest: a new file
// inside a symlinked secret directory still resolves into that directory.
async function realpathOfExisting(path) {
  const rest = [];
  for (let head = path; ; head = dirname(head)) {
    try { return join(await realpath(head), ...rest); }
    catch {
      if (dirname(head) === head) return path;
      rest.unshift(basename(head));
    }
  }
}

export async function touchesSecret(toolCall, cwd) {
  const input = toolCall?.rawInput;
  const paths = [
    ...(Array.isArray(toolCall?.locations) ? toolCall.locations : []).map((location) => location?.path),
    input?.file_path, input?.filePath, input?.path, input?.notebook_path, input?.cwd, input?.workdir,
  ];
  for (const path of paths) {
    if (typeof path !== "string") continue;
    const resolved = path.startsWith("~/")
      ? resolve(process.env.HOME || "/", path.slice(2))
      : resolve(cwd, path);
    // Both: a secret name can link to an innocent target, and an innocent name to a secret.
    if (isSecretPath(resolved) || isSecretPath(await realpathOfExisting(resolved))) return true;
  }
  // A search names its target in a glob or pattern too (Grep glob: ".ssh/*", Glob "$HOME/.ssh/*").
  return [input?.command, input?.glob, input?.pattern, input?.include].some(namesSecret);
}

function opencodeRules() {
  const read = { "*": "ask" };
  for (const pattern of opencodeSecretDenies()) read[pattern] = "deny";
  return { permission: {
    "*": "ask",
    external_directory: "allow",
    read,
    edit: {
      "*": "ask",
      ...Object.fromEntries(opencodePathDenies(EXEC_WRITE_PATHS).map((p) => [p, "deny"])),
      "*nixi/always.json": "deny", "*nixi/always.json.*": "deny",  // remembered approvals (#114)
      "*nixi/watch-seen.json": "deny", "*nixi/watch-seen.json.*": "deny",  // the watch record (#266)
      "*nixi/.watch-seen.json.*": "deny",                                   // and its temp file
    },
    grep: "ask",
    glob: "ask",
    list: "ask",
    lsp: "allow",
    todowrite: "allow",
    question: "allow",
    plan_exit: "deny",
  } };
}

// Agents whose MCP permission path Nixi has VERIFIED, not assumed. Read from
// claude-agent-acp 0.81.2: ACP `mcpServers` are mapped into the Claude Code
// SDK's own mcpServers option (dist/acp-agent.js:6214), and an `mcp__*` tool
// call arrives at canUseTool (:5552) which ends in requestPermissionFromClient
// (:5657) -- an ordinary ACP session/request_permission. So a server attached
// here is INSIDE the permission layer.
//
// That is not true in general. Issue #74 established that an MCP server named
// by a project config file is spawned at session start, outside the turn
// sandbox, with no permission request at all. Codex and OpenCode are not on
// this list because nobody has proved the attached-server path for them; an
// agent joins it when someone does, not when it seems likely.
export const MCP_CAPABLE_AGENTS = ["claude"];
export const DESKTOP_AGENTS = ["ai-mirror", "omarchy"];

export function resolveDesktopAgents(value) {
  if (value === undefined) return ["ai-mirror"];
  return Array.isArray(value) ? DESKTOP_AGENTS.filter(name => value.includes(name)) : [];
}

// The bridge answers ordinary OpenCode reads silently unless askBeforeReading
// is set; OpenCode must ask so the bridge can check symlink targets first.
export function opencodePermissions() {
  return opencodeRules();
}

// Claude asks before every Read/Grep/Glob outside its cwd (~/.config/nixi), so
// in Mechanic one edit came after five or six lookup prompts and Allow became a
// reflex (#27). Claude Code itself applies these rules, from its own tool names:
// the bridge never trusts an agent's self-reported ACP `kind`. Only those three
// tools are allowed; Bash, edits, web and MCP tools still ask. Secrets ask even
// in Mechanic: Claude checks deny > ask > allow across all settings sources, so
// these win over the allow, and the user's own ask/deny rules win too.
//
// Paths, not rules: the rules are generated over every tool the allow grants.
// Claude matches a rule per TOOL NAME, so a list of Read(...) patterns left
// Grep and Glob -- two of the three allowed read tools -- free to reach the
// same paths with no prompt (#41). Keeping one path list is what makes a path
// added later cover all three automatically, which is the property whose
// absence caused that.
export const SECRET_PATHS = [
  "~/.ssh/**", "~/.gnupg/**", "~/.aws/**",
  "~/.kube/**", "~/.config/gcloud/**", "~/.azure/**",
  "~/.docker/config.json", "~/.config/gh/**", "~/.config/op/**",
  "~/.config/sops/**", "~/.local/share/keyrings/**",
  "~/.claude/.credentials.json", "~/.netrc",
  "/run/agenix/**", "/run/secrets/**",
  // The symlink targets of the two above on NixOS; Read/opencode match the literal path (#102).
  "/run/agenix.d/**", "/run/secrets.d/**",
  // sops-nix neededForUsers, and its target (#128).
  "/run/secrets-for-users/**", "/run/secrets-for-users.d/**",
  "**/.env", "**/.env.*", "**/*.age",
  // `**/x` is relative to the session directory; `//` is absolute (#95). Without
  // these a canary ~/foo.age was read with no card. OpenCode has its own list.
  "//**/.env", "//**/.env.*", "//**/*.age",
  // The companion's window token (#210); `**/` covers any XDG_DATA_HOME.
  "**/nixi-companion/runtime.json", "//**/nixi-companion/runtime.json",
];

// Writes that will later run with nobody present (#52).
//
// `ask` would be a no-op here: Mechanic is Claude's `default` mode, where every
// Write/Edit already prompts -- the test below asserts it. SECRET_PATHS above
// works because it claws paths back out of a standing allow; there is no write
// allow to claw back from. Only `deny` moves.
//
// The line is NOT "deny what executes". That would ban ~/.config/hypr/**, which
// is the README's flagship Mechanic demo and which SKILL.md tells the agent to
// edit -- it would deny the product's purpose. The line is WHO PULLS THE
// TRIGGER. A keybinding runs when the user presses the key and a menu row when
// the user picks it: a person is present, so those keep asking. A menu `when:`
// guard runs on the next reload, a post-boot.d hook at boot, a PreToolUse hook
// on the agent's next tool call. Nobody pulled anything. Those are denied.
//
// ~/.claude/** is here and ~/.config/nixi/.claude/** is not, which looks
// backwards until you read #66: settingSources ["user"] already stops the cwd's
// project settings loading at all, so denying that path would police a
// capability that is gone -- but "user" is precisely the scope still loaded.
//
// ~/.local/bin is narrow where ~/.config/systemd/user is broad: every file in
// the latter is a unit, unattended by definition, while a file in the former
// only runs unattended if a unit names it. The pair holds together -- writing a
// unit to reach some other binary is itself denied. Loosening either alone
// opens both.
export const EXEC_WRITE_PATHS = [
  "~/.claude/settings.json",         // the agent's own permission rules (user scope)
  "~/.claude/settings.local.json",
  "~/.claude/hooks/**",              // PreToolUse: a shell command, no prompt
  "~/.config/opencode/**",          // OpenCode's own permission config, loaded (#116)
  "~/.opencode/**",                  // OpenCode's home config dir: config, agents, plugins; loaded even with project config off (#116)
  "~/.config/omarchy/hooks/**",      // post-boot.d runs at every boot
  "~/.config/omarchy/extensions/**", // #52 as filed: `when:` guards are bash
  "~/.config/omarchy/plugins/**",    // bridge scripts spawn on card load
  "~/.config/systemd/user/**",       // units and drop-ins
  "~/.local/bin/nixi-*",             // the binaries those units run at login
  // Remembered approvals (#114): a write would grant standing yeses. `//**` (absolute, #95) also
  // covers a non-default XDG_STATE_HOME; a bare `**/` would only match under the session dir.
  "~/.local/state/nixi/always.json",
  "//**/nixi/always.json",
  // ...and its lock and temp files: a planted lock would stall every remembered request.
  "~/.local/state/nixi/always.json.*",
  "//**/nixi/always.json.*",
  // The watch helper's once-per-id record (#266), and its lock and temp files: a planted id silences the owner's
  // next notification, a planted lock stalls the helper.
  "~/.local/state/nixi/watch-seen.json",
  "//**/nixi/watch-seen.json",
  "~/.local/state/nixi/watch-seen.json.*",
  "//**/nixi/watch-seen.json.*",
  // ...and nixi_safeio's temp file, .watch-seen.json.<hex>.tmp, which becomes the record on rename.
  "~/.local/state/nixi/.watch-seen.json.*",
  "//**/nixi/.watch-seen.json.*",
  // The desktop-agent switch's file is the owner's (#249). This also closes a gap older than #249: an
  // agent could write its own trust and permissionMode here, or in nixi-shared.json, which the bridge
  // reads for those two keys when the local ones are absent.
  "~/.config/omarchy/nixi.json",
  "~/.config/omarchy/nixi.json.*",
  "~/.config/omarchy/nixi-shared.json",
];

export const OPENCODE_PERMISSIONS = opencodeRules();

const READ_TOOLS = ["Read", "Grep", "Glob"];
const SECRET_READS = READ_TOOLS.flatMap((tool) => SECRET_PATHS.map((path) => `${tool}(${path})`));

// Generated over the tool names for the reason #41 records: Claude matches a
// rule per TOOL NAME, so a hand-written Write(...) list would leave Edit free to
// reach the same paths. MultiEdit and NotebookEdit are named because naming a
// tool that does not exist costs nothing, and omitting one that does is the bug.
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const EXEC_WRITES = WRITE_TOOLS.flatMap((tool) => EXEC_WRITE_PATHS.map((path) => `${tool}(${path})`));
const WHATSAPP_DIRS = [
  "~/.local/state/nixi-whatsapp/**",
  "~/Downloads/WhatsApp/**",
  `//${(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`).replace(/^\/+/, "")}/nixi-whatsapp/**`,
];
const WHATSAPP_READS = ["~/.local/share/nixi-companion/runtime.json"];
const WHATSAPP_DENIES = [
  ...[...READ_TOOLS, ...WRITE_TOOLS].flatMap((tool) => WHATSAPP_DIRS.map((path) => `${tool}(${path})`)),
  ...READ_TOOLS.flatMap((tool) => WHATSAPP_READS.map((path) => `${tool}(${path})`)),
];

export async function isWhatsappRead(toolCall, cwd) {
  const tool = String(toolCall?.name ?? toolCall?.title?.split(" ")[0] ?? "").toLowerCase();
  if (toolCall?.kind !== "read" && !["read", "grep", "glob"].includes(tool)) return false;
  const input = toolCall.rawInput ?? {};
  const paths = [...(Array.isArray(toolCall.locations) ? toolCall.locations.map((location) => location?.path) : []),
    input.file_path, input.filePath, input.path, tool === "glob" ? input.pattern : undefined];
  const home = process.env.HOME || "/";
  const plain = [resolve(home, ".local/state/nixi-whatsapp"), resolve(home, "Downloads/WhatsApp"),
    resolve(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, "nixi-whatsapp")];
  // compare against both spellings: a symlinked ~/.local/state must not hide the real folder
  const dirs = [...new Set([...plain, ...(await Promise.all(plain.map((dir) => realpathOfExisting(dir))))])];
  const runtime = resolve(home, ".local/share/nixi-companion/runtime.json");
  const runtimes = new Set([runtime, await realpathOfExisting(runtime)]);
  for (const path of paths) {
    if (typeof path !== "string") continue;
    const absolute = path === "~" ? home : path.startsWith("~/") ? resolve(home, path.slice(2)) : resolve(cwd, path);
    for (const candidate of [absolute, await realpathOfExisting(absolute)]) {
      if (runtimes.has(candidate) || dirs.some((dir) => candidate === dir || candidate.startsWith(`${dir}/`))) return true;
    }
  }
  if (["grep", "glob"].includes(tool)) {
    const root = input.path || input.cwd || cwd;
    const absolute = root === "~" ? home : typeof root === "string" && root.startsWith("~/") ? resolve(home, root.slice(2)) : resolve(cwd, root);
    // any ancestor of a protected folder (/, /home, ~, ~/Downloads ...) can search into it
    for (const root of [absolute, await realpathOfExisting(absolute)]) {
      const prefix = root.endsWith("/") ? root : `${root}/`;
      if ([...dirs, ...runtimes].some((dir) => dir === root || dir.startsWith(prefix))) return true;
    }
  }
  return false;
}

// Bash patterns from SECRET_PATHS, for sessions that start at Mechanic (#96).
// Mechanic (Claude's default mode) already asks for shell commands; these matter
// because an `ask` rule beats the user's own allow rules and an earlier "always
// allow" (deny > ask > allow), so a secret-path command still shows a card.
// One pattern per path, without `~/`, so `~/`, `$HOME/`, absolute, `~user/` and
// `../../` spellings all match. Best effort: a shell can build a path any way.
export function secretBashRules() {
  const rules = new Set();
  for (const path of SECRET_PATHS) {
    const p = path.replace(/\/\*\*$/, "");
    if (p.startsWith("~/")) rules.add(p.slice(2));
    else if (p.includes("**/")) rules.add(p.split("/").pop().replace(/^\*|\.\*$/g, ""));
    else rules.add(p);
  }
  return [...rules].map((r) => `Bash(*${r}*)`);
}

export const namesSecret = (command) => {
  const text = Array.isArray(command) ? command.join(" ") : command;
  return typeof text === "string" && secretBashRules().some((rule) =>
    text.includes(rule.slice("Bash(*".length, -"*)".length)));
};

// Rules are fixed per session, so they follow the level it STARTS at (#96). At
// Guide a bare `Bash` ask makes every shell command a request, which Guide
// cancels: otherwise `head ~/x.age` ran with no request at all. An unknown trust
// is Guide.
// Omarchy's agent tools from the shell or MCP (#249): ask when the owner enabled
// omarchy, deny otherwise. Anything but a real array is "not enabled".
const OMARCHY_RULES = ["Bash(*omarchy agent*)", "Bash(*omarchy-agent-*)", "Bash(*omarchy_computer*)", "mcp__omarchy"];
const omarchyEnabled = (enabled) => Array.isArray(enabled) && enabled.includes("omarchy");

export function claudePermissions(askBeforeReading, trust = "guide", enabled = ["ai-mirror"]) {
  const omarchy = omarchyEnabled(enabled) ? OMARCHY_RULES : [];
  return {
    allow: askBeforeReading ? [] : READ_TOOLS,
    // ask beats the user's own allow rules (Bash(env:*), Bash(python3:*) ...), which
    // would otherwise let Claude run a herdr write without ever asking the bridge, so
    // the bridge's click-only card (#95) could not be skipped by a standing allow.
    // The same for a gog send (#219): `env gog gmail send …` matches Bash(env:*).
    ask: [...new Set([...SECRET_READS, "Bash(*herdr*)", "Bash(*HERDR_SOCKET*)", "Bash(*gog *)", "Bash(*gog)",
      "Bash(*whatsapp*)", "Bash(*WhatsApp*)", "Bash(*messages.db*)", "Bash(*nixi-w*)", "Bash(*runtime.json*)", "Bash(*.local/state*)",
      "Bash(*omarchy/nixi.json*)", "Bash(*omarchy/nixi-shared.json*)", ...omarchy,
      ...(resolveTrust(trust) === "guide" ? ["Bash"] : secretBashRules())])],
    deny: [...EXEC_WRITES, ...WHATSAPP_DENIES, ...(omarchy.length ? [] : OMARCHY_RULES)],
  };
}

// permission: "cancel" (never shown), "ask" (queued in the card), "yolo" (auto allow_once)
// mcpServers: what newSession may attach. Empty at Guide -- a desktop the agent
// can drive after a dialog is still a desktop it can drive, and Guide's promise
// is that it cannot act on the machine at all.
// omarchy: { command, args, path } for bridge/omarchy-mcp.js when the Omarchy pin resolves (#249).
export function trustPolicy(agent, trust, permissionMode, aiMirror = null, enabled = ["ai-mirror"], omarchy = null) {
  const level = resolveTrust(trust);
  const modeId = (MODES[agent] || MODES.claude)[level];
  if (level === "guide") return { modeId, permission: "cancel", mcpServers: [] };
  const mcpServers = aiMirror && MCP_CAPABLE_AGENTS.includes(agent) && Array.isArray(enabled) && enabled.includes("ai-mirror")
    ? [{ name: "ai-mirror", command: aiMirror[0], args: aiMirror.slice(1), env: [] }]
    : [];
  if (omarchy && MCP_CAPABLE_AGENTS.includes(agent) && omarchyEnabled(enabled))
    mcpServers.push({ name: "omarchy", command: omarchy.command, args: omarchy.args,
      env: [{ name: "NIXI_OMARCHY_AGENT_PATH", value: omarchy.path },
        // #251: the grant socket and its session token, only when the bridge serves one.
        ...(omarchy.grantSocket ? [{ name: "NIXI_GRANT_SOCKET", value: omarchy.grantSocket },
          { name: "NIXI_GRANT_TOKEN", value: omarchy.grantToken },
          // #195: the sign-in tool, only with the grant socket and the companion's sign-in card.
          ...(omarchy.signin ? [{ name: "NIXI_SIGNIN_CARD", value: "1" }] : [])] : [])] });
  return { modeId, permission: permissionMode === "yolo" ? "yolo" : "ask", mcpServers };
}
