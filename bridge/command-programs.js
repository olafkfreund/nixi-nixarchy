// Which programs does a shell command run, and can each of them be read (#283)? The command is parsed as Bash and
// nothing is run. In doubt the answer is "unread", and an unread command needs the owner's click (send-policy.js).
// What this cannot see is a closed list in SECURITY.md; bridge/testing/command-cases.js has a case for each entry.
import { posix } from "node:path";
import { forEachChild, parse } from "unbash";

const MAX_LENGTH = 16384, MAX_DEPTH = 8, MAX_VALUES = 64, MAX_NAMES = 500, MAX_VARIANTS = 1024, MAX_WRAPPERS = 32, MAX_WORK = 2e6;

// Every node type this module has been read against. A type a newer parser adds is unread, not skipped.
const KNOWN = new Set(("Script Statement CompoundList CaseItem Elif Command Redirected Function Coproc If For Select While "
  + "ArithmeticFor Subshell BraceGroup Case TestCommand ArithmeticCommand Pipeline Time Negation AndOr Word Literal Glob "
  + "SingleQuoted DoubleQuoted AnsiCQuoted LocaleString SimpleExpansion ParameterExpansion CommandExpansion "
  + "ArithmeticExpansion ProcessSubstitution ExtendedGlob BraceExpansion Assignment ArrayValue Redirect HereString HereDoc "
  + "FileDescriptor FileDescriptorVariable HereDocDelimiter HereDocBody ArithmeticBinary ArithmeticUnary ArithmeticTernary "
  + "ArithmeticGroup ArithmeticWord ArithmeticCommandExpansion TestUnary TestBinary TestLogical TestNot TestGroup Default "
  + "Remove Replace Slice CaseModification Transform Names").split(" "));

// Programs that start another one. flags and vals: short options without and with a value; long: the same for --long
// ones, those with a value end in "="; pre: words before the program; env: NAME=value may come first; text: options
// whose value is a command itself; none: options after which no program follows.
const WRAPPERS = {
  sudo: { flags: "AbEHknNPSB", vals: "CDghpRrTtuU", none: "eKlVv", shell: "is", env: true, long: "shell login preserve-env non-interactive stdin background set-home reset-timestamp askpass user= group= host= prompt= chdir= chroot= role= type= close-from= other-user= command-timeout=" },
  doas: { flags: "n", vals: "au", none: "CL", shell: "s" },
  env: { flags: "i0v", vals: "uC", text: "S", env: true, long: "ignore-environment null debug unset= chdir= split-string=" },
  nohup: {}, builtin: {},
  setsid: { flags: "cfw", long: "ctty fork wait" },
  time: { flags: "apqv", vals: "fo", long: "append portability quiet verbose format= output=" },
  nice: { vals: "n", numeric: true, long: "adjustment=" },
  ionice: { flags: "t", vals: "cn", none: "pPu", long: "ignore class= classdata=" },
  chrt: { flags: "abfiormRv", vals: "TPD", none: "p", pre: 1 },
  taskset: { flags: "ac", none: "p", pre: 1 },
  timeout: { flags: "fpv", vals: "ks", pre: 1, long: "foreground preserve-status verbose kill-after= signal=" },
  stdbuf: { vals: "ioe", long: "input= output= error=" },
  flock: { flags: "sxeonuFv", vals: "wE", text: "c", pre: 1, long: "shared exclusive nonblock nb unlock close no-fork verbose timeout= wait= conflict-exit-code= command=" },
  command: { flags: "p", none: "vV" },
  exec: { flags: "cl", vals: "a" },
  xargs: { flags: "0rtxpo", vals: "adEILlnPs", optional: "iel", stdin: true, long: "null no-run-if-empty verbose interactive exit open-tty arg-file= delimiter= eof max-lines max-args= max-procs= max-chars= replace= process-slot-var=" },
  su: { flags: "lmpfP", vals: "gGsw", text: "c", long: "login preserve-environment pty group= supp-group= shell= command=" },
  runuser: { flags: "lmpfP", vals: "gGswu", text: "c", long: "login preserve-environment pty group= supp-group= shell= command= user=" },
  watch: { flags: "bcdegtxCrwfp", vals: "nqs", joined: true, long: "beep color no-color differences errexit follow chgexit precise no-rerun no-title no-wrap exec interval= equexit= shotsdir=" },
  "systemd-run": { flags: "tPdqGr", vals: "pEuHM", shell: "S", expands: true, long: "user system scope pty pipe wait collect quiet no-block same-dir no-ask-password remain-after-exit send-sighup shell unit= property= description= slice= setenv= uid= gid= nice= working-directory= service-type= on-active= on-boot= on-startup= on-unit-active= on-calendar= timer-property=" },
};
// More programs that start another one, too rare for options of their own: every word has to be readable, and plain.
const STARTERS = new Set(("bwrap cgexec chroot dbus-run-session entr firejail gamemoderun ltrace nsenter numactl pkexec prlimit "
  + "run0 script setarch setpriv strace systemd-inhibit unbuffer unshare uwsm uwsm-app xvfb-run").split(" "));
const SHELL = /^(?:ba|rba|z|da|k|pdk|mk|a)?sh(?:-?\d[\d.]*)?$/;
const OTHER_SHELLS = "csh elvish fish nu pwsh tcsh xonsh".split(" ");   // not read, so always a click
// Bash's own commands (`compgen -b`, 5.3). HARMLESS ones start nothing and evaluate nothing they are given.
export const HARMLESS = new Set((": bg break caller cd compopt continue dirs disown echo exit false fg getopts help history "
  + "kill logout popd pushd pwd return set shift shopt suspend times true type ulimit umask unalias wait").split(" "));
const EVALUATES = new Set("[ declare export let local printf read readonly test typeset unset".split(" "));
const DECLARES = new Set("declare export local readonly typeset".split(" "));
export const RULED = new Set([...EVALUATES, ..."eval source . trap alias mapfile readarray complete compgen bind enable hash command builtin exec fc jobs".split(" ")]);
const OTHERS = new Set([...OTHER_SHELLS, "busybox", "find", "parallel", "toybox"]);   // starts() has a rule for them
const NESTS = /^(?:Subshell|BraceGroup|If|For|Select|While|ArithmeticFor|Case|Function|Coproc|CommandExpansion|ProcessSubstitution)$/;
// Bash itself changes these, whatever a command assigns to them.
const SPECIAL = /^(?:_|\W|\d+|BASH_.*|BASHPID|COMP_.*|COPROC|DIRSTACK|EPOCH.*|E?UID|FUNCNAME|GROUPS|HISTCMD|LINENO|MAPFILE|OLDPWD|OPTARG|OPTIND|PIPESTATUS|PPID|PWD|RANDOM|READLINE_.*|REPLY|SECONDS|SRANDOM)$/;
const WRITERS = new Set([...DECLARES, ..."getopts let mapfile printf read readarray unset wait".split(" ")]);
const RUN_BY_BASH = /^(?:PS[0-4]|ENV|SHELL|BASH_ENV|PROMPT_COMMAND)$/;
const SUBSTITUTES = /\$\(|`|\$\{\s/;   // a command inside a text that something evaluates later
const STDIN = /^(?:-|\/dev\/(?:stdin|fd\/.*)|\/proc\/.*\/fd\/.*)$/;
const NAME = /^[A-Za-z_]\w*$/;

// { unread: the reasons a click is needed, text: the command with every readable value filled in ("" when there was
// nothing to fill in), programs: the names found }. command: a text, or a list of words, which no shell reads (D7).
export function readCommand(command) {
  const key = JSON.stringify(command);
  if (key !== last.key) last = { key, answer: read(command) };
  return last.answer;                  // asked several times for one request
}
let last = {};

function read(command) {
  const out = { unread: new Set(), lines: [], programs: [], work: 0, source: String(command) };
  try {
    if (Buffer.byteLength(Array.isArray(command) ? command.join(" ") : command) > MAX_LENGTH) out.unread.add("too long");
    else if (Array.isArray(command)) new Reader(out, 0).run(command.map((word) => plain(String(word))), []);
    else readText(command, out, 0);
  } catch { out.unread.add("not understood"); }
  return { unread: [...out.unread], text: out.lines.join("\n"), programs: out.programs };
}

function readText(text, out, depth, args = [], tainted = []) {
  if (depth > MAX_DEPTH) return void out.unread.add("nested too deep");
  const tree = parse(text);
  if (tree.errors?.length) out.unread.add("syntax error");
  const reader = new Reader(out, depth);
  reader.outer = tainted;
  if (args.length) reader.given.push(["@", { value: args.join("") }]);
  reader.walk(tree, new Set());
  reader.finish();
  return reader;
}

// A word as program() sees it. fields: what it can expand to, a list of words per possible value, or null when that
// is computed. tail: the plain name after its last "/", when only the folder is computed. whole: it stays one word.
const plain = (text) => ({ fields: [[text]], whole: true, text });
const COMPUTED = { fields: null, whole: false, text: "" };
const only = (word) => (word?.fields?.length === 1 && word.fields[0].length === 1 ? word.fields[0][0] : undefined);

class Reader {
  constructor(out, depth) {
    this.out = out; this.depth = depth;
    this.values = new Map();           // variable -> [{ word, set }], every plain assignment; null: computed somewhere
    this.known = new Map();            // the word of an assignment -> its values, once worked out
    this.anyName = false;              // something writes to a variable whose name is computed
    this.nesting = 0;                  // loops, functions, $(…) and the like around the node being walked
    this.given = [];                   // [variable, word]: everything it is given, for taint()
    this.functions = new Set(["set"]); // these give their words to $1, $2 …, as "@" in given
    this.calls = [];                   // [program, its words]
    this.integer = false;              // a variable whose value is evaluated: declare -i
    this.wrappers = 0;                 // how many are around the program being read
    this.sites = [];                   // commands, read once every assignment is known
  }
  unread(reason) { this.out.unread.add(reason); }
  nested(text, args) {
    if (!this.out.source.includes(text)) { this.spend(text.length); this.out.lines.push(text); }   // worked out here, so the rules have not seen it
    return readText(text, this.out, this.depth + 1, args, this.tainted ??= this.taint());
  }
  // Text that runs in this same shell, at a moment of its own: what it assigns may hold anywhere.
  here(text) {
    const inner = this.nested(text);
    if (inner && (inner.values.size || inner.anyName)) this.anyName = true;
    for (const name of inner ? (inner.tainted ??= inner.taint()) : []) this.tainted.add(name);
  }
  // Everything that can multiply is paid for, in characters. read() turns the exception into a click.
  spend(size) { if ((this.out.work += size) > MAX_WORK) throw new RangeError("too much to read"); }

  // ---- variables

  assign(name, word, set) {
    if (word && set) for (const one of [word].flat()) this.given.push([name, one]);
    const known = this.values.get(name);
    if (known === null) return;
    if (word) this.values.set(name, [...(known ?? []), { word, set }]); else this.values.set(name, null);
    if (this.values.size > MAX_NAMES) this.unread("too many variables");
  }
  // The values a variable can have where `set` names the variables surely assigned by then, or null.
  valuesOf(name, set, busy = new Set()) {
    const assigned = this.values.get(name);
    if (!assigned || SPECIAL.test(name) || this.anyName || !set.has(name) || busy.has(name)) return null;
    busy = new Set(busy).add(name);
    const all = new Set();
    for (const { word, set: then } of assigned) {
      if (!this.known.has(word)) this.known.set(word, this.texts(word, then, busy));
      const values = this.known.get(word);
      if (!values) return null;
      for (const value of values) all.add(value);
      if (all.size > MAX_VALUES) return null;
    }
    return [...all];
  }
  // The texts of a word where the shell does not split it (an assignment), or null.
  texts(word, set, busy) {
    if (Array.isArray(word)) {         // a loop's words: each of them is a value
      const all = word.map((item) => this.expand(item, set, busy));
      return all.every(Boolean) ? all.flat(2) : null;
    }
    let all = [""];
    for (const part of word.parts ?? [{ type: "Literal", value: word.value }]) {
      const values = part.type === "Glob" ? [part.text] : this.part(part, set, busy);
      if (!values || all.length * values.length > MAX_VALUES) return null;
      all = all.flatMap((text) => values.map((value) => text + value));
      for (const text of all) this.spend(text.length + 1);
    }
    return all;
  }
  part(part, set, busy) {
    switch (part.type) {
      case "Literal": case "SingleQuoted": case "AnsiCQuoted": return [part.value];
      case "DoubleQuoted": case "LocaleString": return this.texts(part, set, busy);
      case "SimpleExpansion": return this.valuesOf(part.text.slice(1), set, busy);
      case "ParameterExpansion": {
        if (part.prefix || part.index) return null;
        const values = this.valuesOf(part.parameter, set, busy);
        if (!part.operation || !values) return values;
        const other = part.operation.type === "Default" && this.texts(part.operation.operand, set, busy);
        return other ? [...values, ...other] : null;
      }
      default: return null;
    }
  }
  // The words that one word becomes, split as the shell does it, once per possible value; or null.
  expand(word, set, busy) {
    let all = [{ done: [], now: "", open: false }];
    for (const part of word.parts ?? [{ type: "Literal", value: word.value }]) {
      const values = this.part(part, set, busy);
      const splits = /Expansion$/.test(part.type);
      if (!values || all.length * values.length > MAX_VALUES) return null;
      if (splits && (this.values.has("IFS") || values.some((value) => /[*?[]/.test(value)))) return null;
      all = all.flatMap(({ done, now, open }) => values.map((value) => {
        if (!splits) return { done, now: now + value, open: true };
        const [first, ...more] = value.split(/[ \t\n]+/), result = { done: [...done], now: now + first, open: open || first !== "" };
        for (const piece of more) {
          if (result.open) result.done.push(result.now);
          result.now = piece; result.open = piece !== "";
        }
        this.spend(result.now.length + result.done.length + 1);
        return result;
      }));
    }
    return all.map(({ done, now, open }) => (open ? [...done, now] : done));
  }
  // The plain end of a word whose beginning is computed: "$dir/name" and "$dir"/name run name.
  tailOf(word, set) {
    let tail = "";
    for (const part of (word.parts ?? []).flatMap((p) => (p.type === "DoubleQuoted" ? p.parts : [p])).reverse()) {
      const values = this.part(part, set);
      if (values?.length !== 1) break;
      tail = values[0] + tail;
    }
    return tail.includes("/") ? tail.slice(tail.lastIndexOf("/") + 1) || undefined : undefined;
  }
  item(word, set) {
    if (word.type === "Assignment") {
      const values = word.value.type === "Word" && !word.index && this.texts(word.value, set);
      return { ...(values ? { fields: values.map((value) => [`${word.name}${word.append ? "+" : ""}=${value}`]) } : { fields: null }),
        whole: true, text: word.text, assignment: word, set };
    }
    const fields = this.expand(word, set);
    // Whether a computed word stays one word: every part that is not plain stands in quotes.
    const whole = (word.parts ?? []).every((p) => /Quoted$|^LocaleString$|^Literal$/.test(p.type) && !/\$[@*]|\[@\]/.test(p.type === "DoubleQuoted" ? p.text : ""));
    // Without quotes a computed folder can become several words, and then another one is the program. HOME does not.
    const folder = whole || (/^\$(?:HOME|\{HOME\})\//.test(word.text) && !this.values.has("HOME"));
    return { fields, whole, text: word.text, tail: fields || !folder ? undefined : this.tailOf(word, set), word, set };
  }

  // ---- the walk: `set` holds the variables surely assigned when a node runs

  // Runs one after the other in this shell: an assignment that always runs counts for what follows.
  list(statements, set) {
    for (const statement of statements) {
      this.check(statement);
      const after = this.walk(statement.command, set);
      if (!statement.background) set = after;
    }
    return set;
  }
  check(node) { if (!KNOWN.has(node.type)) this.unread(`unknown syntax ${node.type}`); }
  children(node, set) { forEachChild(node, (child) => { this.walk(child, set); }); }
  // Returns what is set after the node.
  walk(node, set) {
    this.check(node);
    if (!NESTS.test(node.type)) return this.visit(node, set);
    if (this.nesting === MAX_DEPTH) { this.unread("nested too deep"); return set; }
    this.nesting++;
    const after = this.visit(node, set);
    this.nesting--;
    return after;
  }
  visit(node, set) {
    switch (node.type) {
      case "Script": case "CompoundList": return this.list(node.commands, set);
      case "BraceGroup": return this.walk(node.body, set);
      case "Redirected": {
        const after = this.walk(node.command, set);
        for (const redirect of node.redirects) this.walk(redirect, set);
        this.sites.push({ words: [], redirects: node.redirects, set });
        return after;
      }
      case "AndOr": {
        let after, now = set;
        node.commands.forEach((command, i) => {
          if (node.operators[i - 1] === "||") now = after;
          now = this.walk(command, now);
          after ??= now;
        });
        return after;
      }
      case "If": {
        const inside = this.walk(node.clause, set);
        this.walk(node.then, inside);
        for (const branch of node.elif) { this.check(branch); this.walk(branch.then, this.walk(branch.clause, inside)); }
        if (node.else) this.walk(node.else, inside);
        return set;
      }
      case "While": this.walk(node.body, this.walk(node.clause, set)); return set;
      case "For": case "Select": {
        const name = node.name.value;
        for (const word of node.wordlist ?? []) this.walk(word, set);
        this.assign(name, node.type === "For" && node.wordlist ? node.wordlist : null, set);
        for (const word of node.wordlist ?? [null]) this.ran(name, word);
        this.walk(node.body, new Set(set).add(name));
        return set;
      }
      case "ArithmeticExpansion": case "ArithmeticCommand": case "ArithmeticFor": this.arithmetic(node, set); this.children(node, set); return set;
      case "TestCommand": this.sites.push({ test: node, set }); this.children(node, set); return set;
      case "Function": this.functions.add(node.name.value); this.children(node, set); return set;
      case "Coproc": this.assign(node.name?.value ?? "COPROC", null); this.children(node, set); return set;
      case "ParameterExpansion":
        if (node.operation?.type === "Transform" && /P/.test(node.operation.operand.value)) this.unread("text evaluated as a prompt");
        if (node.operation?.type === "Default" && /=/.test(node.operation.operator)) {
          this.assign(node.parameter, null);
          this.ran(node.parameter, node.operation.operand);
          if (node.operation.operand) this.given.push([node.parameter, node.operation.operand]);
        }
        if (node.prefix === "!") this.evaluated({ value: node.parameter }, set);
        for (const word of [node.index, node.operation?.type === "Slice" && node.operation.offset, node.operation?.type === "Slice" && node.operation.length])
          if (word) this.evaluated(word, set);
        this.children(node, set);
        return set;
      case "DoubleQuoted": case "LocaleString": case "HereDocBody": this.plainQuotes(node.parts); this.children(node, set); return set;
      case "FileDescriptorVariable": this.assign(node.name, null); return set;
      case "Assignment":
        if (node.index) this.evaluated(node.index, set);
        for (const word of node.value?.type === "ArrayValue" ? node.value.elements : [node.value]) {
          if (!word) continue;
          this.given.push([node.name, word]);
          if (word !== node.value && word.text?.startsWith("[")) this.evaluated(word, set);   // a=([index]=value)
        }
        this.children(node, set);
        return set;
      case "Command": return this.command(node, set);
      default: this.children(node, set); return set;   // each in a shell of its own, or without an effect on variables
    }
  }
  // In "${a:-'…'}" and in a here-document the inner quotes are plain characters to Bash. The parser takes them for quotes.
  plainQuotes(parts, inside = false) {
    for (const part of parts ?? []) {
      if (inside && /^(?:SingleQuoted|AnsiCQuoted)$/.test(part.type) && /[$`]/.test(part.text)) this.unread("quotes that do not quote");
      if (part.type === "DoubleQuoted") this.plainQuotes(part.parts, inside);
      if (part.type === "ParameterExpansion") for (const word of Object.values(part.operation ?? {})) if (word?.type === "Word") this.plainQuotes(word.parts, true);
    }
  }
  command(node, set) {
    this.children(node, set);
    const redirects = [...node.prefix, ...node.suffix].filter((part) => part.type !== "Word" && part.type !== "Assignment");
    const words = [node.name, ...node.suffix.filter((part) => part.type === "Word" || part.type === "Assignment")].filter(Boolean);
    const prefix = node.prefix.filter((part) => part.type === "Assignment");
    this.sites.push({ words, prefix, redirects, set });
    if (!node.name) return this.assignments(prefix, set);
    const name = words.find((word) => !/^(?:command|builtin)$/.test(word.value ?? ""))?.value ?? "";
    this.sites.at(-1).name = name;
    this.calls.push([name, words.slice(1)]);
    if (!DECLARES.has(name)) {
      // For this command only: no later command sees it, but its value must still not pass as another one's.
      for (const { name: variable, value, append, index } of prefix) this.assign(variable, append || index || value.type !== "Word" ? null : value, set);
      this.writes(name, words.slice(words.findIndex((word) => word.value === name) + 1).filter((part) => part.type === "Word"), redirects);
      return set;
    }
    const options = node.suffix.filter((part) => part.type === "Word" && /^[-+]/.test(part.value)).map((part) => part.value).join("");
    const parts = node.suffix.filter((part) => part.type === "Assignment");
    const bare = words.slice(words.findIndex((word) => word.value === name) + 1).filter((word) => word.type === "Word" && !/^[-+]/.test(word.value));
    if (words.some((word) => word.type === "Word" && /[$`{*?[]/.test(word.text)) || bare.some((word) => word.parts || word.text !== word.value) || /n/.test(options) && name !== "export") this.anyName = true;
    // -i calculates what is assigned later, -n is another name for any variable. A computed word can be either.
    if (/i/.test(options) || /n/.test(options) && name !== "export" || node.suffix.some((part) => part.type === "Word" && /[$`{*?[]/.test(part.text))) this.integer = true;
    if (/[iulcaA]/.test(options)) { for (const variable of [...parts.map((part) => part.name), ...bare.map((word) => word.value)]) this.assign(variable, null); return set; }
    // `local a` hides the value a had: it is empty from there on.
    if (!/^(?:export|readonly)$/.test(name)) for (const { value } of bare) this.assign(value, { type: "Word", text: "", value: "" }, set);
    return this.assignments(parts, set);
  }
  assignments(parts, set) {
    for (const part of parts) {
      const simple = !part.append && !part.index && part.value.type === "Word";
      this.assign(part.name, simple ? part.value : null, set);
      set = new Set(set).add(part.name);
    }
    return set;
  }
  // A write to a variable that Bash runs, other than a plain assignment: runByBash reads those.
  ran(name, word) {
    if (RUN_BY_BASH.test(name) && (!word || word.parts || /[$`\\]/.test(word.value ?? "$"))) this.unread("text the shell runs later is computed");
  }
  // Commands that write to a variable they name: its value is computed from then on, and before.
  writes(name, words, redirects) {
    const texts = [...redirects.map((r) => (r.type === "HereDoc" ? { value: r.body.text } : r.type === "HereString" ? r.target : null)).filter(Boolean), ...(name === "printf" ? words : [])];
    for (const word of words) this.given.push(["_", word]);
    for (const variable of name === "read" ? ["REPLY"] : /^(?:mapfile|readarray)$/.test(name) ? ["MAPFILE"] : []) {
      this.assign(variable, null);
      for (const text of texts) this.given.push([variable, text]);
    }
    if (name === "getopts") for (const word of [...words, { parts: [{ type: "SimpleExpansion", text: "$@" }] }]) this.given.push(["OPTARG", word]);
    // printf only writes with -v as its first word, which an expansion can also turn out to be.
    const written = name === "printf" ? /^[-$`{]/.test(words[0]?.value ?? "") : /^(?:read|mapfile|readarray|getopts|unset|let|wait)$/.test(name);
    for (const word of !written ? [] : name === "printf" ? words.slice(0, 2) : words) {
      if (word.parts?.some((part) => /Expansion$|Glob$/.test(part.type) || (part.type === "DoubleQuoted" && /[$`]/.test(part.text)))) {
        this.anyName = true;
        for (const text of texts) this.given.push(["*", text]);   // it can be any variable, also one that Bash runs
      }
      // The name can be joined to its option: read -aname.
      const joined = word.value.startsWith("-") ? Array.from(word.value.slice(1, 40), (_, at) => word.value.slice(at + 1)) : [];
      for (const [variable] of [word.value, ...joined].flatMap((text) => [...text.matchAll(/[A-Za-z_]\w*/g)])) {
        this.assign(variable, null);
        if (name !== "unset") this.ran(variable);
        for (const text of texts) this.given.push([variable, text]);
      }
    }
  }
  // Bash calculates with this word.
  evaluated(word, set) { this.sites.push({ evaluated: word, set }); }
  arithmetic(node, set) {
    const visit = (child) => {
      if (child.type === "ArithmeticWord") {
        this.evaluated(child, set);
      }
      if (/^Arithmetic(?:Binary|Unary)$/.test(child.type) && /^(?:\+\+|--|(?:[-+*/%&^|]|<<|>>)?=)$/.test(child.operator)) {
        const target = child.left ?? child.operand;
        for (const [variable] of String(target.value ?? "").matchAll(/^[A-Za-z_]\w*/g)) this.assign(variable, null);
      }
      if (/^Arithmetic/.test(child.type)) forEachChild(child, visit);
    };
    forEachChild(node, visit);
  }

  // ---- the commands

  finish() {
    const before = this.anyName;
    this.look();
    if (this.anyName !== before) { this.known.clear(); this.look(); }   // found late, but it holds for all of them
    if (this.integer && this.given.some(([, word]) => this.substitutes(word)) || (this.tainted ??= this.taint()).has("*")) this.unread("text evaluated by the shell");
  }
  look() {
    for (const site of this.sites) {
      this.name = site.name;
      if (site.evaluated) { if (this.calculates(site.evaluated)) this.unread("text evaluated by the shell"); continue; }
      if (site.test) { const visit = (n) => { if (n.type === "Word") { if (this.calculates(n)) this.unread("text evaluated by the shell"); } else if (n.type.startsWith("Test")) forEachChild(n, visit); }; forEachChild(site.test, visit); continue; }
      const { words, redirects, prefix = [], set } = site;
      for (const part of prefix) this.runByBash(part, set);
      const items = words.map((word) => this.item(word, set));
      this.fill([...prefix.map((part) => this.item(part, set)), ...items, ...redirects.filter((r) => r.target).map((r) => this.item(r.target, set))]);
      if (items.length) this.run(items, redirects);
    }
  }
  // For a word Bash calculates with: a name in it, with or without a "$", counts with the text it holds.
  calculates(word) {
    const tainted = this.tainted ??= this.taint();
    return this.substitutes(word) || (word.value ?? "").match(/[A-Za-z_]\w*/g)?.some((name) => tainted.has(name));
  }
  // Whether a plain text that can hold a command reaches this word, also through variables. A "$" alone is enough: the rest
  // can come from another text it is joined to.
  substitutes(word, busy = new Set()) {
    const parts = word.parts ?? [{ type: "Literal", value: word.value }];
    return parts.some((part) => {
      if (/^(?:Literal|SingleQuoted|AnsiCQuoted)$/.test(part.type)) return /[$`]/.test(part.value);
      if (part.type === "ParameterExpansion" && part.operation) {
        if (Object.values(part.operation).some((word) => word?.type === "Word" && this.substitutes(word, busy))) return true;
      }
      if (part.type === "DoubleQuoted" || part.type === "LocaleString") return this.substitutes(part, busy);
      let name = part.type === "SimpleExpansion" ? part.text.slice(1) : part.type === "ParameterExpansion" ? part.parameter : "";
      if (/^(?:[1-9]\d*|[@*])$/.test(name)) name = "@";
      if (!name || busy.has(name)) return false;
      busy.add(name);
      return (this.tainted ??= this.taint()).has(name);
    });
  }
  // The variables that are given such a text anywhere, whatever else happens to them.
  taint() {
    const tainted = new Set([...this.outer ?? [], "BASH_ARGV", "BASH_COMMAND", "BASH_EXECUTION_STRING"]);   // these hold the command itself
    for (const [name, words] of this.calls) if (this.functions.has(name)) for (const word of words) this.given.push(["@", word.type === "Assignment" ? { value: word.text } : word]);
    this.tainted = tainted;
    for (let size = -1; size !== tainted.size;) {
      size = tainted.size;
      this.spend(8 * this.given.length);
      for (const [name, word] of this.given) if (!tainted.has(name) && this.calculates(word)) tainted.add(name);
    }
    return tainted;
  }
  // PS4, BASH_ENV and their like: Bash runs what is in them.
  runByBash(part, set) {
    if (!RUN_BY_BASH.test(part.name)) return;
    const values = part.value.type === "Word" && !part.append ? this.texts(part.value, set) : null;
    if (!values) return this.unread("text the shell runs later is computed");
    for (const value of values) if (/[$`]|\\[0-7]/.test(value) || part.name === "PROMPT_COMMAND") this.here(/^PS/.test(part.name) ? `: <<END_OF_PROMPT\n${value.replace(/\\([0-7]{1,3})/g, (_, code) => String.fromCharCode(parseInt(code, 8) & 255)).replace(/\\+(?=[$`])/g, "")}\nEND_OF_PROMPT` : value);
    // Quotes are plain characters in a prompt, as in a here-document. It loses a layer of backslashes first, so none protects a "$".
  }
  // D6: a line for the rules, when the shell's own work changes what the command says.
  fill(items) {
    items = items.map((item) => (item.tail && !item.text.endsWith(item.tail) ? { ...item, text: `./${item.tail}`, filled: true } : item));
    const changes = ({ word, assignment, fields, filled }) => filled || fields && /\$|\\/.test((assignment?.value ?? word)?.text ?? "");
    if (!items.some(changes)) return;
    const variants = this.variants(items);
    if (!variants) return this.unread("too many values");
    for (const words of variants) this.out.lines.push(words.map((word) => word.text).join(" "));
  }

  // items[0] is the program.
  run(items, redirects) {
    const [first, ...rest] = items;
    if (!first) return;
    if (!first.fields) {
      if (!first.tail) return this.unread("computed program name");
      return this.program(first.tail, rest, redirects);
    }
    for (const words of first.fields) {
      if (words.length) this.program(words[0], [...words.slice(1).map(plain), ...rest], redirects);
      else this.run(rest, redirects);
    }
  }
  program(path, args, redirects) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    this.out.programs.push(name);
    if (DECLARES.has(name) && name !== this.name) this.integer = true;
    if (WRITERS.has(name) && name !== this.name) this.anyName = true;   // not seen by command(): "$a" or sudo stood there
    if (!SHELL.test(name) && !Object.hasOwn(WRAPPERS, name) && !STARTERS.has(name) && !RULED.has(name) && !OTHERS.has(name)) return;
    const variants = this.variants(args);
    if (!variants) return this.unread("too many values");
    if (this.wrappers === MAX_WRAPPERS) return this.unread("nested too deep");
    this.wrappers++;
    for (const words of variants) this.starts(name, words, redirects);
    this.wrappers--;
  }
  // Every combination of the values the words can have, because any of them may be an option: each word of a variant is
  // one plain text, or computed. Words made of the same one variable have its same value at the same time ("$f" "$f.bak").
  variants(args) {
    let all = [{ words: [], at: new Map() }];
    for (const arg of args) {
      if (!arg.fields) { for (const { words } of all) words.push(arg); continue; }
      const names = (arg.assignment?.value ?? arg.word)?.parts?.flatMap((p) => (p.type === "DoubleQuoted" ? p.parts : [p])).filter((p) => /Expansion$/.test(p.type)) ?? [];
      const name = names.length === 1 && names[0].type === "SimpleExpansion" ? names[0].text.slice(1) : names.length === 1 && !names[0].operation ? names[0].parameter : undefined;
      const next = [];
      for (const { words, at } of all) {
        const fixed = name && at.get(name);
        for (const i of fixed !== undefined && fixed < arg.fields.length ? [fixed] : arg.fields.keys()) {
          this.spend(words.length + 1);
          next.push({ words: [...words, ...(arg.assignment ? [{ ...arg, fields: [arg.fields[i]], text: arg.fields[i][0] }] : arg.fields[i].map((text) => ({ ...plain(text), word: arg.word })))],
            at: name && arg.fields.length > 1 ? new Map(at).set(name, i) : at });
        }
        if (next.length > MAX_VARIANTS) return null;
      }
      all = next;
    }
    return all.map(({ words }) => words);
  }
  starts(name, args, redirects) {
    if (SHELL.test(name)) return this.shell(args, redirects);
    if (Object.hasOwn(WRAPPERS, name)) return this.wrapper(WRAPPERS[name], args, redirects);
    if (STARTERS.has(name)) { if (args.some((arg) => /[$`]/.test(only(arg) ?? "$"))) this.unread(`${name} can run what cannot be read`); return; }
    if (name === "busybox" || name === "toybox") return this.run(args, redirects);
    if (name === "find") return this.find(args, redirects);
    if (OTHER_SHELLS.includes(name) || name === "parallel" || name === "eval") return this.unread(`${name} runs text`);
    if (EVALUATES.has(name)) {
      if (DECLARES.has(name)) for (const { assignment, set } of args) if (assignment) this.runByBash(assignment, set);
      if (args.some(({ word }) => word && (name === "let" || word.value?.includes("[") ? this.calculates(word) : this.substitutes(word)) && !(name === "printf" && !/^-v/.test(only(args[0]) ?? "-v")))) this.unread("text evaluated by the shell");
    }
    if (name === "jobs") { const at = args.findIndex((arg) => /^-\w*x/.test(only(arg) ?? "-x")); if (at >= 0) this.run(args.slice(only(args[at]) ? at + 1 : at), redirects); return; }
    if (name === "fc") { if (!/^-\w*l/.test(only(args[0]) ?? "")) this.unread("fc runs text"); return; }
    if (name === "." || name === "source") {
      const first = only(args[0]);
      return first?.startsWith("-") && first !== "--" ? this.unread("text given to a shell") : this.file(args[first === "--" ? 1 : 0]);
    }
    if (name === "trap") return only(args[0]) === "--" ? this.trap(args[1]) : this.trap(args[0]);
    if (name === "alias") return args.forEach((arg) => {
      if (!arg.fields) return this.unread("computed alias");
      for (const [text = ""] of arg.fields) if (text.includes("=")) this.here(text.slice(text.indexOf("=") + 1));
    });
    if (name === "mapfile" || name === "readarray") return args.forEach((arg, i) => {
      const option = only(arg);
      if (option === undefined || /^-[a-zA-Z]*C/.test(option)) this.text(option?.endsWith("C") ? [args[i + 1] ?? COMPUTED] : [COMPUTED], "computed callback", true);
    });
    if (name === "bind" || name === "enable" || name === "hash" || name === "complete" || name === "compgen") {
      const plainArgs = args.map(only);
      if (plainArgs.includes(undefined) || plainArgs.some((arg) => /[$`]/.test(arg)) || (name === "bind" && args.length)
        || plainArgs.some((arg) => (name === "enable" ? /^-\w*f/ : name === "hash" ? /^-\w*p/ : /^-\w*C/).test(arg))) this.unread(`${name} can run text`);
    }
  }
  // Text that is run as a command: words joined by spaces, as the program does it.
  text(items, reason, here, args) {
    const values = items.map(only);
    if (values.includes(undefined)) return this.unread(reason);
    if (here) this.here(values.join(" ")); else this.nested(values.join(" "), args);
  }
  trap(item) {
    if (!item) return;
    const text = only(item);
    if (text === undefined) return this.unread("computed trap");
    if (!/^(?:-[lpP]*)?$/.test(text)) this.here(text);
  }
  // A script file may be anything (SECURITY.md), but not text that comes from this command.
  file(item) {
    const path = item?.fields ? only(item) : item?.tail;
    if (path === undefined || STDIN.test(posix.normalize(path)) || /[<>]\(/.test(item.word?.text ?? "")) this.unread("text given to a shell");
  }
  // The options as Bash reads them: each o and O takes a word, -c and -s only say what comes after the last option.
  shell(args, redirects) {
    let i = 0, text = false, input = false;
    for (; i < args.length; i++) {
      const arg = only(args[i]);
      if (arg === undefined && !(args[i].tail && !text)) return this.unread("computed text for a shell");
      if (arg === undefined || !/^[-+]./.test(arg)) { if (arg === "-") i++; break; }
      if (arg === "--") { i++; break; }
      if (/^--(?:version|help)$/.test(arg)) return;
      if (/^--(?:rcfile|init-file)$/.test(arg)) { this.file(args[++i]); continue; }
      if (/^--(?:norc|noprofile|login|posix|verbose|noediting)$/.test(arg)) continue;
      if (!/^[-+][abcefhiklmnoprstuvxBCDEHOPT]+$/.test(arg)) return this.unread("unknown option of a shell");
      text ||= /^-.*c/.test(arg); input ||= /^-.*s/.test(arg);
      for (const _ of arg.match(/[oO]/g) ?? []) if (only(args[++i]) === undefined && !args[i]?.whole) return this.unread("computed option");
    }
    if (text) return this.text([args[i] ?? COMPUTED], "computed text for a shell", false, args.slice(i + 1).map(only).filter(Boolean));
    return input || !args[i] ? this.input(redirects) : this.file(args[i]);
  }
  // A shell without a script reads its commands from its input: only a here-document or here-string can be read.
  input(redirects) {
    const given = redirects.filter((r) => (r.descriptor ? r.descriptor.value === 0 : r.type !== "Redirect" || r.operator.startsWith("<")));
    const last = given.at(-1);
    if (last?.type === "HereDoc" && (last.delimiter?.quoted || !last.body.parts?.some((part) => part.type !== "Literal"))) return void this.nested(last.delimiter?.quoted ? last.body.text : last.body.text.replace(/\\([\\$`\n])/g, (_, c) => (c === "\n" ? "" : c)));
    if (last?.type === "HereString" && last.target) return this.text([{ ...this.item(last.target, new Set()), whole: true }], "computed text for a shell");
    this.unread("text given to a shell");
  }
  find(args, redirects) {
    let end = -1;
    args.forEach((arg, i) => {
      const word = only(arg), run = (to) => this.run(this.holes(args.slice(i + 1, to), "{}"), redirects);
      if (/^-(?:exec|execdir|ok|okdir)$/.test(word ?? "")) {
        const at = args.findIndex((other, j) => j > i && (only(other) === ";" || (only(other) === "+" && only(args[j - 1]) === "{}")));
        end = Math.max(end, at < 0 ? args.length : at);
        run(at < 0 ? undefined : at);
      } else if (word === undefined && i > end) {
        // A computed word can be -exec itself, if a word that ends it can follow. Without quotes it can hold all of it.
        if (!arg.whole) this.unread("computed option");
        const last = args.findLastIndex((other) => /^[;+]$/.test(only(other) ?? ";"));
        if (last > i + 1) run(last);
      }
    });
  }
  // The words of a program that gets a name put in for `hole`: such a word is computed.
  holes(items, hole) { return items.map((item) => (hole && (item.fields ? item.fields.flat() : [item.text]).some((text) => text.includes(hole)) ? { ...COMPUTED, text: item.text } : item)); }

  wrapper(kind, args, redirects) {
    const { flags = "", vals = "", none = "", text = "", shell = "", optional = "", pre = 0 } = kind;
    const long = (kind.long ?? "").split(" ");
    let i = 0, hole = "", shellAsked = false, user = false;
    // su -s and runuser -s name the program itself; a property of systemd-run can hold commands.
    const special = (option, item) => {
      if ((kind === WRAPPERS.su || kind === WRAPPERS.runuser) && /^(?:s|shell)$/.test(option) && !SHELL.test(posix.basename(only(item) ?? ""))) this.run([item ?? COMPUTED], []);
      if (kind === WRAPPERS["systemd-run"] && /^(?:p|property)$/.test(option) && only(item) === undefined) this.unread("computed option");
    };
    // env -S splits a text into words of its own, with its own quotes and variables, and goes on with what follows.
    const split = (item, rest) => {
      const words = only(item);
      if (!/^[\w\s=./:,+-]*$/.test(words ?? "$")) return this.unread("computed text for a shell");
      this.wrapper(kind, [...words.split(/\s+/).filter(Boolean).map(plain), ...rest], redirects);
    };
    const value = (item) => { if (!item || (!item.whole && only(item) === undefined)) { this.unread("computed option"); return undefined; } return only(item); };
    for (; i < args.length; i++) {
      const arg = only(args[i]);
      if (arg === undefined || !/^-/.test(arg)) break;
      if (arg === "--") { i++; break; }
      if (arg === "-") { if (kind === WRAPPERS.env || kind === WRAPPERS.su) continue; break; }
      if (/^--(?:version|help)$/.test(arg)) return;
      if (arg.startsWith("--")) {
        const [, name, given] = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg) ?? [];
        const takes = long.includes(`${name}=`);
        if (!takes && !long.includes(name)) return this.unread("unknown option of a wrapper");
        const item = takes && given === undefined && !(kind.stdin && name === "replace") ? args[++i] : plain(given ?? "");
        if (name === "split-string") return split(item, args.slice(i + 1));
        if (name === "command") return this.text([item ?? COMPUTED], "computed text for a shell");
        if (name === "replace") hole = given || "{}";
        else if (takes) { value(item); special(name, item); }
        if (/^(?:shell|login)$/.test(name) && !takes) shellAsked = true;
        if (name === "user") user = true;
        continue;
      }
      if (kind.numeric && /^--?\d+$/.test(arg)) continue;
      for (let j = 1; j < arg.length; j++) {
        const letter = arg[j], rest = arg.slice(j + 1);
        // No program follows here, unless this table is wrong: then what cannot be read still needs a click.
        if (none.includes(letter)) {
          if (kind !== WRAPPERS.command && args.slice(i + 1).some((item) => /[$`]/.test(only(item) ?? "$"))) this.unread("computed option");
          return;
        }
        if (optional.includes(letter)) { if (letter === "i") hole = rest || "{}"; break; }
        if (letter === "S" && text.includes("S")) return rest ? split(plain(rest), args.slice(i + 1)) : split(args[i + 1], args.slice(i + 2));
        if (text.includes(letter)) return this.text([rest ? plain(rest) : args[i + 1] ?? COMPUTED], "computed text for a shell");
        if (vals.includes(letter)) {
          if (letter === "u") user = true;
          const given = rest ? rest : value(args[++i]);
          special(letter, rest ? plain(rest) : args[i]);
          if (kind.stdin && letter === "I") { if (given === undefined) return this.unread("computed option"); hole = given; }
          break;
        }
        if (shell.includes(letter)) shellAsked = true;
        else if (!flags.includes(letter)) return this.unread("unknown option of a wrapper");
      }
    }
    if (kind === WRAPPERS.env && only(args[i]) === "-") i++;   // the old spelling of -i, also behind --
    if (kind.env) for (; i < args.length; i++) {
      const word = args[i], name = /^([^=]+)=/.exec(word.text)?.[1];
      if (!name) break;
      if (RUN_BY_BASH.test(name) || name.startsWith("BASH_FUNC")) return this.unread("text the shell runs later");
      if (only(word) === undefined && !word.whole) return this.unread("computed option");
    }
    if (kind === WRAPPERS.su || (kind === WRAPPERS.runuser && !user)) {   // options may follow the user's name
      const at = args.findIndex((arg, j) => j >= i && /^-./.test(only(arg) ?? "-?"));
      if (at < 0) return this.input(redirects);
      return this.text([/^(?:-c|--command)$/.test(only(args[at]) ?? "") ? args[at + 1] ?? COMPUTED : COMPUTED], "computed text for a shell");
    }
    if (kind === WRAPPERS.chrt && !/^\d+$/.test(only(args[i]) ?? "")) return this.unread("computed option");   // the priority may be left out
    for (let skipped = 0; skipped < pre && i < args.length; skipped++, i++) value(args[i]);
    if (kind === WRAPPERS.flock && /^(?:-c|--command)$/.test(only(args[i]) ?? "")) return this.text([args[i + 1] ?? COMPUTED], "computed text for a shell");
    if (kind.joined) return i < args.length ? this.text(args.slice(i), "computed text for a shell") : undefined;
    let rest = this.holes(args.slice(i), hole);
    if (kind.stdin && rest.length && !hole) rest = [...rest, COMPUTED];   // xargs puts words of its input there
    if (!rest.length) { if (shellAsked) this.input(redirects); return; }
    // sudo -s gives its words to a shell, and systemd-run fills in variables: both only leave a "$" alive.
    if ((shellAsked || kind.expands) && rest.some((arg) => only(arg)?.includes("$"))) this.unread("computed text for a shell");
    // No program is called "-c" or "5": the options above were not read as the wrapper reads them.
    if (/^(?:-.*|[\d.]+\w?)$/s.test(only(rest[0]) ?? "")) this.unread("unknown option of a wrapper");
    this.run(rest, redirects);
  }
}
