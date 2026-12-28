import { readCommand } from "./command-programs.js";

// A herdr write is a command that types into another agent's session (#95).
// The bridge forces a card for it in every mode, so detection must not miss one.
// Fail-safe, not a parser: ANY command that mentions herdr (or its socket) counts, in any of the shared readings():
// quotes and backslashes removed (`her""dr`, `h\erdr`), and ${…} resolved either way (`her${X}dr`, `her${U:-d}r`) (#279).
// See spellings() for what the readings do not cover.
// A false positive is an extra card, never a hidden write.
const MENTIONS_HERDR = /herdr/i;

// The command with every value filled in that can be read, a text per command in it (#283). Made from the command as it
// came, so a list of words is not joined first. Always the last readings: refusable() counts the ones before them.
function filled(toolCall) {
  const { text } = readCommand(toolCall.rawInput.command);
  return text ? text.split("\n") : [];
}

export function isHerdrWrite(toolCall) {
  return readings(toolCall).some((text) => MENTIONS_HERDR.test(text));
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

// The two ways the rules read ${…}, each in one pass. As regexes (/\$\{[^}]*\}/g and /\$\{[^}:]*:?[-=+?]([^}]*)\}/g)
// they rescanned a run of unclosed `${` from every start: 16 kB of it held the bridge for 1.5 s (#279).
export const withoutSubstitutions = (text) => text.replace(/\$\{[^}]*(\}?)/g, (all, close) => close ? "" : all);
// ${name<op>word} becomes word, where <op> is the last of - = + ? in the name, or the one after its colon.
export function withDefaults(text) {
  let out = "", copied = 0, from = 0;
  for (let start; (start = text.indexOf("${", from)) >= 0;) {
    let stop = start + 2, word = -1;
    for (; stop < text.length && text[stop] !== "}" && text[stop] !== ":"; stop++) if ("-=+?".includes(text[stop])) word = stop + 1;
    if (text[stop] === ":" && "-=+?".includes(text[stop + 1] ?? " ")) word = stop + 2;
    from = stop;                                     // no ${ before stop can do better: it has the same name end
    if (word < 0) continue;
    const close = text.indexOf("}", word);
    if (close < 0) break;
    out += text.slice(copied, start) + text.slice(word, close);
    copied = from = close + 1;
  }
  return out + text.slice(copied);
}

const LAST_DOLLAR = /\$(?:\\\n)*"/y;   // a $ that ends "…": nothing left for it to expand

// The command with its quotes and backslashes removed, and a "\0" for each $ { } the shell takes as text: in '…' or
// $'…', after a backslash, a brace in "…" that no ${ in quotes opened, and a $ that ends "…". Left as they are, those pair
// up with real ones once the quotes are gone (#279). Not a parser: quotes nested in an expansion, $(…), backticks, comments and
// heredocs can put it out of step, so it is only ever read next to the plain quote removal.
function unquoted(command) {
  const text = (c) => "${}".includes(c) ? "\0" : c;
  let out = "", quote = "", open = 0;                 // open: the ${ begun inside "…" and not closed there
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\" && quote !== "'") { if (++i < command.length && command[i] !== "\n") out += text(command[i]); }
    else if (quote === "'" || quote === "$'") { if (c === "'") quote = ""; else out += text(c); }
    else if (c === '"') quote = quote ? "" : '"';
    else if (!quote && c === "'") quote = "'";
    else if (!quote && c === "$" && command[i + 1] === "'") { quote = "$'"; i++; }
    else if (quote && c === "$" && command[i + 1] === "{") { open++; out += "${"; i++; }
    else if (quote && c === "}" && open > 0) { open--; out += c; }
    else if (quote && c === "$") { LAST_DOLLAR.lastIndex = i; out += LAST_DOLLAR.test(command) ? "\0" : c; }
    else if (c !== "'") out += quote ? text(c) : c;
  }
  return out;
}

// What every rule reads besides the command itself (#279): ${…} as its default word and ${…} dropped, each over the
// plain quote removal and over unquoted(), and the plain quote removal alone, which stays because it cannot get out of
// step with the quotes. `: '${'; her${X}dr` and `her${X:+'}'}dr` are only read through unquoted().
// This is not a shell parser, and is no longer added to: command-programs.js reads the command as Bash does, filled() adds
// what that finds, and a program whose name it cannot read needs a click by itself (#283).
function spellings(command) {
  const plain = command.replace(/\\\n/g, "").replace(/['"\\]/g, ""), literal = unquoted(command);
  return [withDefaults(plain), withoutSubstitutions(plain).replace(/\$/g, ""), plain,
    withDefaults(literal), withoutSubstitutions(literal).replace(/\$/g, "")];
}

// A wrapper or alias without the word gog remains a residual hidden send.
const GOG = /\bgog\b/i;
const FLUX_NAME = /\bflux-cli\b|fluxd\.sock/i;
// `flux`, its options, then a sending verb. A match takes the options whether or not the verb follows, so that
// `flux --flux --flux …` is read once and not again from every option (#279).
const FLUX_VERB = /\bflux(?:\s+--[\w-]+(?:=\S+)?)*(\s+(?:send|clip|url|sms|ring|ping|notify|share|dnd)\b)?/gi;
const fluxSends = (text) => FLUX_NAME.test(text) || [...text.matchAll(FLUX_VERB)].some((match) => match[1]);
const API = /\bapi\b/i;
const SEND = /\b(?:send|reply-all|replyall|reply|forward|fwd|autoreply|post|create|respond|rsvp)\b/i;
const DRAFT_ONLY = /\bdrafts\s+(?:create|reply|forward|update)\b/gi;

export function isGogSend(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return false;
  // Any reading counts: quotes removed keeps a send inside ${UNSET:-$(gog …)}; g$'o'g, g${X}og and g${U:-o}g are gog to
  // the shell (#219 reviews).
  // Any shell expansion or pattern ($…, `…`, {a,b}, s{e..e}nd, *, ?, [..]) in a gog command can assemble a send word,
  // so it counts (#219 reviews). A false positive costs a card.
  return [...spellings(command), ...filled(toolCall)].some((words) =>
    GOG.test(words) && (API.test(words) || /[$`{}*?[]/.test(command) || SEND.test(words.replace(DRAFT_ONLY, ""))));
}

function commandReadings(command) {
  const clean = withoutSubstitutions(command.replace(/\\\n/g, "")).replace(/['"\\$]/g, "");
  const defaults = withDefaults(command).replace(/['"\\]/g, "");
  return [command, clean, defaults, ...spellings(command)];
}

function isFlux(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return false;
  const expands = /[$`\{\}*?[]/.test(command);   // (markers checked on the raw command: cleaning erases them)
  return [...commandReadings(command), ...filled(toolCall)].some((text) => fluxSends(text) || (/\bflux(?:-cli|d)?\b/i.test(text) && expands));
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
  if (![...commandReadings(command), ...filled(toolCall)].some((text) => PHONE.test(text)) && !(PHONE_OMARCHY.test(command) && (/\bphone\b/.test(command) || PHONE_EXPAND.test(command)))) return false;
  if (/[$`{}*?\[;|&<>\r\n]/.test(command)) return true;
  const match = /^[ \t]*(?:[\w./+-]*\/)?(?:omarchy[ \t]+phone[ \t]+|omarchy-phone[ \t]+|omarchy-phone-(?=[a-z]))([^ \t](?:.*\S)?)[ \t]*$/.exec(command);   // upstream ships one omarchy-phone-<verb> per verb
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
  return [command, ...spellings(command), ...filled(toolCall)]
    .some((text) => WHATSAPP.test(text) || (WA_EXPAND.test(command) && WA_HINT.test(text)));
}

// Omarchy's agent tools and Nixi's own settings files, from the shell (#249). isWhatsapp's readings, with runs of
// whitespace collapsed so `omarchy  agent\tcomputer` still reads as one phrase.
function readings(toolCall) {
  let command = toolCall?.rawInput?.command;
  if (Array.isArray(command)) command = command.join(" ");
  if (typeof command !== "string") return [];
  return [command, ...spellings(command), ...filled(toolCall)].map((text) => text.replace(/\s+/g, " "));
}
// Any spelling that may name a launcher (review F2): `omarchy agent <anything>`, `omarchy-agent-…`, the Python module,
// or a bare `omarchy` whose first argument is computed (`omarchy $(echo agent) computer`).
const OMARCHY_MENTION = /omarchy agent (?=\S)|omarchy-agent-|omarchy_computer|(?<![\w.-])omarchy (?=\S*[$`{}*?\[\\(])/gi;
const OMARCHY_AGENT = new RegExp(OMARCHY_MENTION.source, "i");
// The mentions that may be refused with no card, also when Omarchy is switched off. The bare `omarchy` is a guess: in the
// readings added by #279 it also finds `rg "omarchy" 'foo\.nix'`, whose quotes are gone and whose backslash is not, so
// there it asks for a click only.
const refusable = (text, index) => [...text.matchAll(OMARCHY_MENTION)].filter((found) => index < 3 || found[0].toLowerCase() !== "omarchy ");
// What a mention may safely be: a browser launcher (any verb), or the computer launcher's `ask`.
// Three patterns read from one place each, not one alternation: see unaccounted().
const OMARCHY_BROWSER = /(?:omarchy agent browser|omarchy-agent-browser|omarchy_computer\.browser)(?![\w-])/iy;
const OMARCHY_COMPUTER = /omarchy agent computer|omarchy-agent-computer|omarchy_computer(?!\.)/iy;
const OMARCHY_ASK = /(?: -[^\s]+)* ask(?![\w-])/iy;
// The launcher (group 1, which names its kind), any options before the verb, then the verb (group 2).
// An option is ` -` and one way to read the rest: ` --?[^\s]+` had two per option, and 24 options took 0.4 s (#279).
// omarchy_computer.browser is the browser launcher's module, not the computer launcher.
const OMARCHY_VERB = /(omarchy agent (?:computer|browser)|omarchy-agent-(?:computer|browser)|omarchy_computer(?!\.browser))(?: -[^\s]+)* ([\w-]+)/i;
const OMARCHY_VERBS = new Set(["ask", "windows", "launch", "controls", "read", "press", "type", "key", "screenshot",
  "click", "move", "scroll", "drag", "borrow", "show", "hide", "watch", "sequence", "click-at", "open", "back",
  "forward", "reload", "tabs", "quit", "tab", "close", "dialog", "download"]);
const NIXI_SETTINGS = /omarchy\/nixi(?:-shared)?\.json/i;

export const isOmarchyAgent = (toolCall) => readings(toolCall).some((text, index) => refusable(text, index).length > 0);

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
function unaccounted(text, index) {
  let to = -1;                                        // the end of the last options-then-ask that parsed
  for (const mention of refusable(text, index)) {
    OMARCHY_BROWSER.lastIndex = OMARCHY_COMPUTER.lastIndex = mention.index;
    if (OMARCHY_BROWSER.test(text)) continue;
    if (!OMARCHY_COMPUTER.test(text)) return true;
    const at = OMARCHY_ASK.lastIndex = OMARCHY_COMPUTER.lastIndex;
    // A launcher named inside those options has the rest of them and the same `ask` after it: do not read them again
    // for each one (`omarchy-agent-computer -omarchy-agent-computer … ask` took 1.5 s at 128 kB, #279).
    if (at < to && text.startsWith(" -", at)) continue;
    if (!OMARCHY_ASK.test(text)) return true;
    to = OMARCHY_ASK.lastIndex;
  }
  return false;
}
const foregroundFlag = (word) => /^--[a-z]/i.test(word) && "foreground".startsWith(word.slice(2).split("=")[0].toLowerCase());
// Words split at whitespace, shell punctuation and quotes, so `--fore;` and `"--fore"` count too (r2).
export const omarchyScreenVerb = (toolCall) => isOmarchyAgent(toolCall) && readings(toolCall).some((text, index) =>
  text.split(/[\s;&|()<>`'"$]+/).some(foregroundFlag) || unaccounted(text, index));

export const isNixiSettings = (toolCall) => readings(toolCall).some((text) => NIXI_SETTINGS.test(text));

const isListed = (toolCall) => isHerdrWrite(toolCall) || isGogSend(toolCall) || isFlux(toolCall) || isWhatsapp(toolCall)
  || readings(toolCall).some((text) => OMARCHY_AGENT.test(text)) || isNixiSettings(toolCall) || isPhoneAct(toolCall);
// A command none of the rules above knows, and of which it cannot be read which programs it runs (#283).
export function isUnread(toolCall) {
  const command = toolCall?.rawInput?.command;
  return (typeof command === "string" || Array.isArray(command)) && !isListed(toolCall) && readCommand(command).unread.length > 0;
}
export const isClickOnly = (toolCall) => isListed(toolCall) || isUnread(toolCall);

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
  let first = start + 1;                              // an index: a slice per flag took 4 s for 128 kB of flags (#279)
  while (words[first]?.startsWith("-")) first += GLOBAL_VALUE_FLAGS.has(words[first]) ? 2 : 1;
  const tail = words.slice(first);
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
