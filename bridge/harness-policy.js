import { readFileSync, accessSync, statSync, constants } from "node:fs";
import { isAbsolute, join } from "node:path";

const AGENTS = ["claude", "codex", "opencode"];

export function agentLabel(agent) {
  return { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" }[agent] || agent;
}

export function resolveHarness(env = process.env) {
  let agent = String(env.NIXI_AGENT || "").trim();
  if (!agent) {
    try { agent = readFileSync(join(env.HOME, ".config/omarchy/defaults/agent"), "utf8").trim(); }
    catch (error) {
      if (error.code !== "ENOENT") throw new Error("Nixi could not read Omarchy’s default agent. Check its file permissions.");
    }
  }
  // Claude Code is Nixi's default agent: a fresh desktop with no Omarchy
  // default agent gets a working card rather than an error (nixarchy#709).
  //
  // But "claude" only keeps that promise where claude's adapter is installed,
  // and it is not always. nixarchy pins adapters through `services.nixi.agents`,
  // whose upstream default carries claude only when `allowUnfree` is set -- so a
  // machine that says no to unfree, or one that pins opencode and codex
  // deliberately (nixarchy#731, where claude-agent-acp and the unfree
  // claude-code are 651 MiB of a public 5 GB cache for two packages that are
  // fetched rather than built), lands on the one agent it cannot start. The
  // fallback that exists to prevent an error produces one.
  //
  // So fall back to an agent that can actually be STARTED, claude first, which
  // leaves every machine that has claude's adapter behaving exactly as before.
  // An agent somebody explicitly chose is still honoured below and still fails
  // loudly if its adapter is missing: an explicit choice deserves an explicit
  // error, and silently starting a different agent than the one asked for would
  // be worse than saying so.
  if (!agent) {
    const startable = AGENTS.find((candidate) => adapterAvailable(candidate, env));
    if (startable) return startable;
    throw new Error(`No ACP adapter is installed for any agent Nixi supports. Install one of ${AGENTS.map(agentLabel).join(", ")} and its adapter (claude-agent-acp, codex-acp, or opencode, which needs none), or choose an agent in Nixi (Super+,).`);
  }
  if (!AGENTS.includes(agent))
    throw new Error(`Omarchy’s selected agent (${agent}) is not supported by Nixi yet. Choose Claude, Codex or OpenCode in Nixi (Super+,).`);
  return agent;
}

export function resolveExecutable(agent, env = process.env) {
  const override = env[{ codex: "CODEX_PATH", claude: "CLAUDE_CODE_EXECUTABLE" }[agent]];
  const executable = override || agent;
  const found = firstExecutable(executable.includes("/") ? [executable] : onPath(executable, env));
  if (found) return found;
  throw new Error(`${agentLabel(agent)} could not be launched: ${override ? "the configured executable is missing or not executable" : "it is not on the system PATH"}. Repair the system installation or choose another harness in Nixi (Super+,).`);
}

function onPath(name, env) {
  return (env.PATH || "").split(":").filter(Boolean).map(directory => join(directory, name));
}

function firstExecutable(candidates) {
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

// Nixi does not bundle the ACP adapters. Upstream's npm copies bring
// @anthropic-ai/claude-agent-sdk and its platform binaries, which are not
// open-source licensed, into node_modules; building those into a Nix package
// would ship them past Nix's license check. The adapters come from the user's
// own system instead (nixpkgs' claude-agent-acp and codex-acp), resolved the
// same way the harness itself is, so a missing one fails at startup with a
// message that says what to install -- not as a bare spawn ENOENT.
//
// OpenCode needs no adapter: it speaks ACP itself as `opencode acp`.
// Can this agent be started at all? Not "is its adapter on PATH": bridge.js
// also accepts NIXI_CLAUDE_ACP_COMMAND / NIXI_CODEX_ACP_COMMAND /
// NIXI_OPENCODE_COMMAND (and NIXI_ACP_COMMAND for any of them), and
// nix/package.nix sets exactly those for the agents a build pins. A probe that
// only looked at PATH would call a pinned agent unavailable and fall past a
// harness that works. Kept beside resolveAdapter so the two stay in step; the
// variable names are also read in bridge.js's configuredAgentCommand.
function adapterAvailable(agent, env = process.env) {
  if (adapterOverride(agent, env)) return true;
  try { resolveAdapter(agent, env); return true; }
  catch { return false; }
}

// The adapter command a deployment pinned for this agent, as raw JSON text, or
// "". NIXI_ACP_COMMAND pins one for any agent.
export function adapterOverride(agent, env = process.env) {
  const name = { codex: "NIXI_CODEX_ACP_COMMAND", opencode: "NIXI_OPENCODE_COMMAND" }[agent]
    || "NIXI_CLAUDE_ACP_COMMAND";
  return String(env[name] || env.NIXI_ACP_COMMAND || "").trim();
}

// A command given as a JSON array of non-empty strings, or null.
export function parseCommand(raw) {
  try {
    const command = JSON.parse(raw);
    if (Array.isArray(command) && command.length > 0
        && command.every((part) => typeof part === "string" && part !== "")) return command;
  } catch {}
  return null;
}

export function resolveAdapter(agent, env = process.env) {
  if (agent === "opencode") return [resolveExecutable(agent, env), "acp"];
  const name = agent === "codex" ? "codex-acp" : "claude-agent-acp";
  const found = firstExecutable(onPath(name, env));
  if (found) return [found];
  const variable = agent === "codex" ? "NIXI_CODEX_ACP_COMMAND" : "NIXI_CLAUDE_ACP_COMMAND";
  // Two routes, nixarchy's first: this fork ships on nixarchy machines, where
  // `services.nixi.agents` is what pins an adapter and merges with the list
  // nixarchy already sets. `pkgs.<name>` works anywhere and stays for a plain
  // NixOS machine. Naming only the second sent nixarchy users around the
  // mechanism built for them (nixarchy#741).
  //
  // Claude's route carries a prerequisite the message has to state, or it
  // hands the user a configuration that cannot build: claude-agent-acp
  // references the unfree claude-code, so it THROWS where allowUnfree is off.
  // Measured with `env -u NIXPKGS_ALLOW_UNFREE`, because the variable in an
  // interactive shell answers for the config otherwise: claude-agent-acp
  // throws, codex-acp evaluates. So the clause is Claude's alone -- putting it
  // on both would be a warning Codex users cannot act on.
  const unfree = agent === "claude" ? " It needs unfree allowed, which nixarchy sets by default." : "";
  throw new Error(`${agent === "codex" ? "Codex" : "Claude Code"}'s ACP adapter (${name}) is not on the system PATH. On nixarchy add services.nixi.agents = [ "${agent}" ] to your Home Manager configuration; on plain NixOS add pkgs.${name}.${unfree} Either way: rebuild, then run omarchy-restart-shell -- a rebuild alone does not reach a shell that is already running. Or point ${variable} at an adapter you already have.`);
}

// Desktop control, resolved like the adapters above: nix/package.nix pins the
// command with --set-default, so the environment can still override it, and a
// machine that was never given an ai-mirror package has none.
//
// Validated exactly as bridge.js validates NIXI_ACP_COMMAND, because this is a
// program Nixi spawns on the user's behalf: a malformed value must fail here
// rather than reach spawn as something unintended.
export function resolveAiMirror(env = process.env) {
  const raw = String(env.NIXI_AI_MIRROR_COMMAND || "").trim();
  if (!raw) return null;
  const command = parseCommand(raw);
  // This names a program Nixi spawns on the user's behalf, so a malformed value
  // fails here rather than reaching spawn as something unintended.
  if (!command)
    throw new Error("NIXI_AI_MIRROR_COMMAND must be a non-empty JSON array of non-empty strings");
  return command;
}

// Omarchy's agent tools (#249): nix/package.nix pins the Omarchy tree with --set
// (or --unset), never --set-default. Both launchers must be executable regular
// files: a bad pin fails here, not when the adapter spawns it.
export function resolveOmarchyAgent(env = process.env) {
  const path = String(env.NIXI_OMARCHY_AGENT_PATH || "").trim();
  if (!path) return null;
  if (!isAbsolute(path)) throw new Error("NIXI_OMARCHY_AGENT_PATH must be an absolute path");
  for (const name of ["omarchy-agent-computer", "omarchy-agent-browser"]) {
    const file = join(path, "bin", name);
    try {
      if (!statSync(file).isFile()) throw new Error("not a regular file");
      accessSync(file, constants.X_OK);
    } catch {
      throw new Error(`NIXI_OMARCHY_AGENT_PATH must name an Omarchy tree with an executable bin/${name}`);
    }
  }
  return { path };
}

export function installedDesktopAgents(env = process.env) {
  return [["ai-mirror", resolveAiMirror], ["omarchy", resolveOmarchyAgent]]
    .filter(([, resolve]) => resolve(env)).map(([name]) => name);
}
