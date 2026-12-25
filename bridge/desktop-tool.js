// #259, #249: which tool calls act on the desktop, and through which backend. ai-mirror is attached under the
// server name "ai-mirror" (trust-policy.js), so claude-agent-acp names its tools
// mcp__ai-mirror__<tool>. Exact names only: a prefix test would also match a
// tool some later ai-mirror adds, or one another server names alike.
//
// This is display metadata for the companion's timing. It is not a permission
// input and must never become one.
const ACTING = new Set(["input", "a11y_act", "window", "launch"].map((tool) => `mcp__ai-mirror__${tool}`));
const CLIPBOARD = "mcp__ai-mirror__clipboard";
// #249: Omarchy's adapter (omarchy-mcp.js) is attached as "omarchy". Its acting tools: desktop ask and the
// browser verbs that change something. controls, read, screenshot and tabs only read, so stay unmarked.
// #251: the desktop tools that act; windows, controls, read and screenshot only read, so stay unmarked.
const OMARCHY_ACTING = new Set(["mcp__omarchy__agent_desktop_ask", ...["open", "press", "type", "key", "scroll", "back",
  "forward", "reload", "tab", "close", "quit", "dialog", "download"].map((verb) => `mcp__omarchy__agent_browser_${verb}`),
  ...["press", "type", "key", "launch", "click", "move", "scroll", "drag", "borrow", "show", "hide"]
    .map((verb) => `mcp__omarchy__agent_desktop_${verb}`)]);

// "ai-mirror", "omarchy" or null.
export function desktopAgentOf(toolName, rawInput) {
  if (typeof toolName !== "string") return null;
  if (ACTING.has(toolName)) return "ai-mirror";
  if (toolName === CLIPBOARD && rawInput?.action === "write") return "ai-mirror";
  return OMARCHY_ACTING.has(toolName) ? "omarchy" : null;
}

// #277: does this call act on the desktop, or look at it? "act", "look" or null. It decides
// only the bridge's end-of-turn warning; like desktopAgentOf, never a permission input.
// Visibility, cleanup and asking the person are not the task's last action.
const NOT_A_STEP = new Set([...["show", "hide", "borrow", "ask"].map((verb) => `mcp__omarchy__agent_desktop_${verb}`),
  "mcp__omarchy__agent_browser_close", "mcp__omarchy__agent_browser_quit"]);
const LOOKING = new Set([
  ...["wait", "a11y_find", "a11y_tree", "windows", "screenshot", "ocr", "terminal_read", "shell_state", "events"]
    .map((tool) => `mcp__ai-mirror__${tool}`),
  ...["windows", "controls", "read", "screenshot"].map((verb) => `mcp__omarchy__agent_desktop_${verb}`),
  ...["controls", "read", "tabs", "screenshot"].map((verb) => `mcp__omarchy__agent_browser_${verb}`)]);

export function desktopStepOf(toolName, rawInput) {
  // An input that screenshots or confirms has observed for itself.
  if (toolName === "mcp__ai-mirror__input" && (rawInput?.screenshot === true
    || (rawInput?.confirm !== null && typeof rawInput?.confirm === "object"))) return "look";
  if (desktopAgentOf(toolName, rawInput)) return NOT_A_STEP.has(toolName) ? null : "act";
  if (toolName === CLIPBOARD) return rawInput?.action === "read" ? "look" : null;
  // watch's start returns at once, so only status observes.
  if (toolName === "mcp__ai-mirror__watch") return rawInput?.action === "status" ? "look" : null;
  return LOOKING.has(toolName) ? "look" : null;
}
