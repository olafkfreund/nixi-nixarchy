// A herdr write is a command that types into another agent's session (#95).
// The bridge forces a card for it in every mode, so detection must not miss one.
// Fail-safe, not a parser: ANY command that mentions herdr (or its socket) counts,
// also with quotes and backslashes removed so `her""dr` and `h\erdr` are caught.
// A false positive is an extra card, never a hidden write.
// Known residual: `$H agent prompt` with H set earlier has no "herdr" text.
const MENTIONS_HERDR = /herdr/i;

export function isHerdrWrite(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");   // an argv, as permission-detail.js also handles
  if (typeof command !== "string") return false;
  return MENTIONS_HERDR.test(command) || MENTIONS_HERDR.test(command.replace(/\\\n/g, "").replace(/['"\\]/g, ""));
}

// Best effort, for the audit line only: the exact shape of a plain send.
const HERDR_WRITE = /\bherdr\b(?:\s+--session\s+\S+)?\s+(?:agent\s+(?:prompt|send-keys)|pane\s+(?:send-text|send-keys))\s*(\S*)\s*([\s\S]*)/;

// {pane, text} for the audit line, or null when the command does not parse.
export function herdrWriteDetail(toolCall) {
  const command = toolCall?.rawInput?.command;
  const text = Array.isArray(command) ? command.join(" ") : (command ?? "");
  const match = HERDR_WRITE.exec(text);
  return match ? { pane: match[1], text: match[2].trim() } : null;
}

// A wrapper or alias without the word gog remains a residual hidden send.
const GOG = /\bgog\b/i;
const FLUX = /\bflux-cli\b|\bflux(?:\s+--[\w-]+(?:=\S+)?)*\s+(?:send|clip|url|sms|ring|ping|notify|share|dnd)\b|fluxd\.sock/i;
const API = /\bapi\b/i;
const SEND = /\b(?:send|reply-all|replyall|reply|forward|fwd|autoreply|post|create|respond|rsvp)\b/i;
const DRAFT_ONLY = /\bdrafts\s+(?:create|reply|forward|update)\b/gi;

export function isGogSend(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return false;
  // Two readings, and either counts: quotes removed (keeps a send inside ${UNSET:-$(gog …)}), and also ${…} and
  // $ removed (g$'o'g and g${X}og are gog to the shell) (#219 reviews).
  const plain = command.replace(/\\\n/g, "").replace(/['"\\]/g, "");
  // Any shell expansion or pattern ($…, `…`, {a,b}, s{e..e}nd, *, ?, [..]) in a gog command can assemble a send word,
  // so it counts (#219 reviews). A false positive costs a card.
  // A third reading keeps a default's word: g${U:-o}g is gog when U is unset.
  const defaults = plain.replace(/\$\{[^}:]*:?[-=+?]([^}]*)\}/g, "$1");
  return [plain, defaults, plain.replace(/\$\{[^}]*\}/g, "").replace(/\$/g, "")].some((words) =>
    GOG.test(words) && (API.test(words) || /[$`{}*?[]/.test(command) || SEND.test(words.replace(DRAFT_ONLY, ""))));
}

function commandReadings(command) {
  const clean = command.replace(/\\\n/g, "").replace(/\$\{[^}]*\}/g, "").replace(/['"\\$]/g, "");
  const defaults = command.replace(/\$\{[^}:]*:?[-=+?]([^}]*)\}/g, "$1").replace(/['"\\]/g, "");
  return [command, clean, defaults];
}

function isFlux(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return false;
  const expands = /[$`\{\}*?[]/.test(command);   // (markers checked on the raw command: cleaning erases them)
  return commandReadings(command).some((text) => FLUX.test(text) || (/\bflux(?:-cli|d)?\b/i.test(text) && expands));
}

// Twin of app/server.py _is_phone_act in nixoarchy-snowflake.
const PHONE = /\bomarchy(?:\s+|-)phone\b|\badb\b/;
const PHONE_READ = /^(?:status|read|apps(?: --find [\w.][\w.-]*)?|controls(?: --(?:find|role) [\w.][\w.-]*| --boxes)*|screenshot(?: --scale \d+| --jpeg)*|key (?:back|home|recents)|scroll (?:up|down|left|right)(?: [\w.][\w.-]*)?)$/;
// A bare `omarchy` beside the word "phone" or any shell expansion may still build a phone command ("omarchy $(echo phone) press",
// an interpreter's ['omarchy','phone',...] list): fail closed. A name split across strings is not caught; a deny-list can't be complete.
const PHONE_OMARCHY = /(?<![\w.])omarchy(?![\w.])/;
const PHONE_EXPAND = /[$`{}*?\[\\]/;

export function isPhoneAct(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return false;
  if (!commandReadings(command).some((text) => PHONE.test(text)) && !(PHONE_OMARCHY.test(command) && (/\bphone\b/.test(command) || PHONE_EXPAND.test(command)))) return false;
  if (/[$`{}*?\[;|&<>\r\n]/.test(command)) return true;
  const match = /^[ \t]*(?:[\w./+-]*\/)?(?:omarchy[ \t]+phone[ \t]+|omarchy-phone[ \t]+|omarchy-phone-(?=[a-z]))(.+?)[ \t]*$/.exec(command);   // upstream ships one omarchy-phone-<verb> per verb
  if (!match) return true;
  const args = match[1].match(/(?:'[^']*'|"[^"]*"|[^ \t'"]+)+|['"]/g) ?? [];
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json" || arg === "--no-changes") continue;
    if (arg === "--device") {
      if (!args[i + 1] || !/^[\w.:][\w.:-]*$/.test(args[++i])) return true;
      continue;
    }
    words.push(arg);
  }
  if (words[0] === "open" && words.length === 2)
    return !/^(?:(?!-)[^:\s'"\\()#!~]+|'(?!-)[^':]+'|"(?!-)[^":\\]+")$/u.test(words[1]);
  return !PHONE_READ.test(words.join(" "));
}

// Twin of app/server.py _WA_RE in nixoarchy-snowflake.
const WHATSAPP = /whatsapp|messages\.db|runtime\.json|nixi-w|\.local\/state\/nixi|downloads\/whatsapp/i;
const WA_EXPAND = /[$`*?\[]/;
const WA_HINT = /nixi|messages\.d|\/run\/user|xdg_runtime_dir|\.local\/state|downloads/i;
export function isWhatsapp(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return false;
  const plain = command.replace(/\\\n/g, "").replace(/['"\\]/g, "");
  const defaults = plain.replace(/\$\{[^}:]*:?[-=+?]([^}]*)\}/g, "$1");
  return [command, defaults, plain.replace(/\$\{[^}]*\}/g, "").replace(/\$/g, "")]
    .some((text) => WHATSAPP.test(text) || (WA_EXPAND.test(command) && WA_HINT.test(text)));
}

// Omarchy's agent tools and Nixi's own settings files, from the shell (#249). isWhatsapp's readings, with runs of
// whitespace collapsed so `omarchy  agent\tcomputer` still reads as one phrase.
function readings(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return [];
  const plain = command.replace(/\\\n/g, "").replace(/['"\\]/g, "");
  const defaults = plain.replace(/\$\{[^}:]*:?[-=+?]([^}]*)\}/g, "$1");
  return [command, defaults, plain.replace(/\$\{[^}]*\}/g, "").replace(/\$/g, "")].map((text) => text.replace(/\s+/g, " "));
}
// Any spelling that may name a launcher (review F2): `omarchy agent <anything>`, `omarchy-agent-…`, the Python module,
// or a bare `omarchy` whose first argument is computed (`omarchy $(echo agent) computer`).
const OMARCHY_MENTION = /omarchy agent (?=\S)|omarchy-agent-|omarchy_computer|(?<![\w.-])omarchy (?=\S*[$`{}*?\[\\(])/gi;
const OMARCHY_AGENT = new RegExp(OMARCHY_MENTION.source, "i");
// What a mention may safely be: a browser launcher (any verb), or the computer launcher's `ask`.
const OMARCHY_SAFE = /(?:omarchy agent browser|omarchy-agent-browser|omarchy_computer\.browser)(?![\w-])|(?:omarchy agent computer|omarchy-agent-computer|omarchy_computer(?!\.))(?: --?[^\s]+)* ask(?![\w-])/iy;
// The launcher (group 1, which names its kind), any options before the verb, then the verb (group 2).
// omarchy_computer.browser is the browser launcher's module, not the computer launcher.
const OMARCHY_VERB = /(omarchy agent (?:computer|browser)|omarchy-agent-(?:computer|browser)|omarchy_computer(?!\.browser))(?: --?[^\s]+)* ([\w-]+)/i;
const OMARCHY_VERBS = new Set(["ask", "windows", "launch", "controls", "read", "press", "type", "key", "screenshot",
  "click", "move", "scroll", "drag", "borrow", "show", "hide", "watch", "sequence", "click-at", "open", "back",
  "forward", "reload", "tabs", "quit", "tab", "close", "dialog", "download"]);
const NIXI_SETTINGS = /omarchy\/nixi(?:-shared)?\.json/i;

export const isOmarchyAgent = (toolCall) => readings(toolCall).some((text) => OMARCHY_AGENT.test(text));

// For the audit line only: the launcher verb, or "other".
export function omarchyVerb(toolCall) {
  for (const text of readings(toolCall)) {
    const verb = OMARCHY_VERB.exec(text)?.[2]?.toLowerCase();
    if (OMARCHY_VERBS.has(verb)) return verb;
  }
  return "other";
}

// Omarchy's desktop only through Nixi's tools (#251): from the shell, every computer launcher verb but ask is refused
// with no card, a live grant included. Every invocation in the command counts, and so does any abbreviation of
// --foreground, which the launcher's argparse accepts (diff review F1, F2). Browser verbs never match.
// Fail closed (review F2): in every reading, each mention must parse as a browser call or `ask`, or it is refused.
const unaccounted = (text) => [...text.matchAll(OMARCHY_MENTION)].some((m) => {
  OMARCHY_SAFE.lastIndex = m.index;
  return !OMARCHY_SAFE.test(text);
});
const foregroundFlag = (word) => /^--[a-z]/i.test(word) && "foreground".startsWith(word.slice(2).split("=")[0].toLowerCase());
// Words split at whitespace, shell punctuation and quotes, so `--fore;` and `"--fore"` count too (r2).
export const omarchyScreenVerb = (toolCall) => isOmarchyAgent(toolCall) && readings(toolCall).some((text) =>
  text.split(/[\s;&|()<>`'"$]+/).some(foregroundFlag) || unaccounted(text));

export const isNixiSettings = (toolCall) => readings(toolCall).some((text) => NIXI_SETTINGS.test(text));

export const isClickOnly = (toolCall) => isHerdrWrite(toolCall) || isGogSend(toolCall) || isFlux(toolCall) || isWhatsapp(toolCall)
  || isOmarchyAgent(toolCall) || isNixiSettings(toolCall) || isPhoneAct(toolCall);

const GOG_COMMANDS = [
  "chat messages create", "chat messages post", "chat messages send", "gmail drafts post",
  "gmail drafts send", "gmail reply-all", "gmail replyall", "gmail autoreply",
  "gmail forward", "gmail reply", "gmail send", "gmail fwd", "mail send", "send", "api",
  "chat dm send", "chat dm create", "chat dm post", "calendar respond", "calendar rsvp", "calendar reply",
];
const POSITIONAL_ID = new Set([
  "gmail reply", "gmail reply-all", "gmail replyall", "gmail forward", "gmail fwd",
  "gmail drafts send", "gmail drafts post", "chat messages send", "chat messages create", "chat messages post",
  "chat dm send", "chat dm create", "chat dm post",
]);
// gog's global flags, which may come before the command words (the gog skill writes `gog -a "$ACCT" --no-input
// gmail send …`). These take a value; any other leading flag is taken as a switch.
const GLOBAL_VALUE_FLAGS = new Set(["-a", "--account", "--color", "--home", "--client", "--access-token",
  "--quota-project", "--enable-commands", "--enable-commands-exact", "--disable-commands", "--select"]);

const VALUE_FLAGS = new Set(["--body", "--body-html", "--body-file", "--raw-file", "--subject", "--text", "--html", "--file", "--attach"]);
const ADDRESS = /^[^\s@,'"]+@[^\s@,'"]+$/;

const unquote = (word) => word.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (_, d, s, e) =>
  d !== undefined ? d.replace(/\\(.)/g, "$1") : s !== undefined ? s : e);

export function gogSendDetail(toolCall) {
  const raw = toolCall?.rawInput?.command;
  const words = Array.isArray(raw) ? raw : typeof raw === "string"
    // whole shell words: adjacent quoted and unquoted parts are one argument (--body="a "--bcc=x is one)
    ? (raw.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s'"\\])+/g) ?? []).map(unquote) : [];
  const start = words.findIndex((word) => /(?:^|\/)gog$/.test(word));
  let tail = words.slice(start + 1);
  while (tail[0]?.startsWith("-")) tail = tail.slice(GLOBAL_VALUE_FLAGS.has(tail[0]) ? 2 : 1);
  const command = start < 0 ? "unknown" : GOG_COMMANDS.find((entry) =>
    entry.split(" ").every((word, index) => tail[index] === word)) ?? "unknown";
  if (command === "unknown") return { kind: "gog", command, to: "" };
  // A heredoc or a second line is stdin or another command, not arguments: no recipient is read from it.
  // Nor from an expansion ($(…), `…`, ${…}), whose words aren't top-level arguments.
  if (typeof raw === "string" && /<<|\n|[$`]|[<>]\(/.test(raw)) return { kind: "gog", command, to: "" };
  const count = command.split(" ").length;
  const recipients = [];
  for (let i = count; i < tail.length; i++) {
    if (VALUE_FLAGS.has(tail[i])) { i++; continue; }        // its value is message text, whatever it looks like
    const flag = /^(--to|--cc|--bcc)(?:=(.*))?$/.exec(tail[i]);
    if (!flag) continue;
    const value = (flag[2] ?? tail[++i] ?? "").replace(/^(['"])(.*)\1$/, "$2");
    // Only addresses are kept: anything else is ambiguous and may be text (#219 review).
    if (!value.split(",").every((one) => ADDRESS.test(one.trim()))) return { kind: "gog", command, to: "" };
    recipients.push(value);
  }
  const positional = tail[count]?.replace(/^(['"])(.*)\1$/, "$2") ?? "";
  const to = recipients.length ? recipients.join(", ")
    : POSITIONAL_ID.has(command) && !positional.startsWith("-") && /^[\w@./:+-]+$/.test(positional) ? positional : "";
  return { kind: "gog", command, to };
}
