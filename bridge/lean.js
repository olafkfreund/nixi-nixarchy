// Light mode for Claude sessions (olafkfreund/nixoarchy-snowflake#175). The companion
// turns it on with NIXI_LEAN=1 and names the MCP servers the person did NOT pick in
// NIXI_LEAN_DENY (a JSON list of mcp__<server> prefixes). It only ever removes tools:
// trust and permissions are set elsewhere and stay as they are.
//
// Fails closed: Guide, no list, or anything malformed loads no user servers and no
// connectors at all (strictMcpConfig). nixi's own servers (ai-mirror) are passed as
// session mcpServers, which the adapter merges after these options, so they still load.

// The same eight as the companion's standalone Light mode. No Skill: the tutor brief
// (~/.config/nixi/CLAUDE.md) says to read SKILL.md directly when there is no skill tool.
export const LEAN_TOOLS = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "WebFetch", "WebSearch"];

const PREFIX = /^mcp__[A-Za-z0-9_-]{1,128}$/;

function denyList(raw) {
  try {
    const list = JSON.parse(raw);
    // An empty list is valid: every listed server was picked, so none is denied.
    return Array.isArray(list) && list.every((p) => typeof p === "string" && PREFIX.test(p)) ? list : null;
  } catch { return null; }
}

export function leanOptions(env, agentName, trust) {
  if (agentName !== "claude" || env.NIXI_LEAN !== "1") return {};
  const options = {
    tools: [...LEAN_TOOLS],
    extraArgs: { "exclude-dynamic-system-prompt-sections": null, "disable-slash-commands": null },
  };
  // The bridge's own trust at session start, not the companion's (possibly older) reading.
  const deny = trust === "guide" || env.NIXI_LEAN_DENY === undefined ? null : denyList(env.NIXI_LEAN_DENY);
  return deny ? { ...options, disallowedTools: deny } : { ...options, strictMcpConfig: true };
}
