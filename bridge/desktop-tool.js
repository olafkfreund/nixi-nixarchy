// #259: which tool calls act on the desktop. ai-mirror is attached under the
// server name "ai-mirror" (trust-policy.js), so claude-agent-acp names its tools
// mcp__ai-mirror__<tool>. Exact names only: a prefix test would also match a
// tool some later ai-mirror adds, or one another server names alike.
//
// This is display metadata for the companion's timing. It is not a permission
// input and must never become one.
const ACTING = new Set(["input", "a11y_act", "window", "launch"].map((tool) => `mcp__ai-mirror__${tool}`));
const CLIPBOARD = "mcp__ai-mirror__clipboard";

export function isDesktopAction(toolName, rawInput) {
  if (typeof toolName !== "string") return false;
  if (ACTING.has(toolName)) return true;
  return toolName === CLIPBOARD && rawInput?.action === "write";
}
