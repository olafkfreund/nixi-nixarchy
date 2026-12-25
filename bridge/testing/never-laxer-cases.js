// Hand-pinned decisions. A deliberate loosening needs its issue number beside the pin.
// Columns are the Claude path, OpenCode pattern base, sample path and Bash fragment.
const secretPaths = [
  ["~/.ssh/**", "*.ssh", "~/.ssh", ".ssh"],
  ["~/.gnupg/**", "*.gnupg", "~/.gnupg", ".gnupg"],
  ["~/.aws/**", "*.aws", "~/.aws", ".aws"],
  ["~/.kube/**", "*.kube", "~/.kube", ".kube"],
  ["~/.config/gcloud/**", "*.config/gcloud", "~/.config/gcloud", ".config/gcloud"],
  ["~/.azure/**", "*.azure", "~/.azure", ".azure"],
  ["~/.docker/config.json", "*.docker/config.json", "~/.docker/config.json", ".docker/config.json"],
  ["~/.config/gh/**", "*.config/gh", "~/.config/gh", ".config/gh"],
  ["~/.config/op/**", "*.config/op", "~/.config/op", ".config/op"],
  ["~/.config/sops/**", "*.config/sops", "~/.config/sops", ".config/sops"],
  ["~/.local/share/keyrings/**", "*.local/share/keyrings", "~/.local/share/keyrings", ".local/share/keyrings"],
  ["~/.claude/.credentials.json", "*.claude/.credentials.json", "~/.claude/.credentials.json", ".claude/.credentials.json"],
  ["~/.netrc", "*.netrc", "~/.netrc", ".netrc"],
  ["/run/agenix/**", "/run/agenix", "/run/agenix", "/run/agenix"],
  ["/run/secrets/**", "/run/secrets", "/run/secrets", "/run/secrets"],
  ["/run/agenix.d/**", "/run/agenix.d", "/run/agenix.d", "/run/agenix.d"],
  ["/run/secrets.d/**", "/run/secrets.d", "/run/secrets.d", "/run/secrets.d"],
  ["/run/secrets-for-users/**", "/run/secrets-for-users", "/run/secrets-for-users", "/run/secrets-for-users"],
  ["/run/secrets-for-users.d/**", "/run/secrets-for-users.d", "/run/secrets-for-users.d", "/run/secrets-for-users.d"],
  ["**/.env", "*.env", "~/example/.env", ".env"],
  ["**/.env.*", "*.env.*", "~/example/.env.test", ".env"],
  ["**/*.age", "*.age", "~/example/test.age", ".age"],
  ["//**/.env", "*.env", "~/example/.env", ".env"],
  ["//**/.env.*", "*.env.*", "~/example/.env.test", ".env"],
  ["//**/*.age", "*.age", "~/example/test.age", ".age"],
  ["**/nixi-companion/runtime.json", "*nixi-companion/runtime.json", "~/example/nixi-companion/runtime.json", "runtime.json"],
  ["//**/nixi-companion/runtime.json", "*nixi-companion/runtime.json", "~/example/nixi-companion/runtime.json", "runtime.json"],
];

const writePaths = [
  ["~/.claude/settings.json", "*.claude/settings.json", "~/.claude/settings.json"],
  ["~/.claude/settings.local.json", "*.claude/settings.local.json", "~/.claude/settings.local.json"],
  ["~/.claude/hooks/**", "*.claude/hooks", "~/.claude/hooks"],
  ["~/.config/opencode/**", "*.config/opencode", "~/.config/opencode"],
  ["~/.opencode/**", "*.opencode", "~/.opencode"],
  ["~/.config/omarchy/hooks/**", "*.config/omarchy/hooks", "~/.config/omarchy/hooks"],
  ["~/.config/omarchy/extensions/**", "*.config/omarchy/extensions", "~/.config/omarchy/extensions"],
  ["~/.config/omarchy/plugins/**", "*.config/omarchy/plugins", "~/.config/omarchy/plugins"],
  ["~/.config/systemd/user/**", "*.config/systemd/user", "~/.config/systemd/user"],
  ["~/.local/bin/nixi-*", "*.local/bin/nixi-*", "~/.local/bin/nixi-test"],
  ["~/.local/state/nixi/always.json", "*.local/state/nixi/always.json", "~/.local/state/nixi/always.json"],
  ["//**/nixi/always.json", "*nixi/always.json", "~/example/nixi/always.json"],
  ["~/.local/state/nixi/always.json.*", "*.local/state/nixi/always.json.*", "~/.local/state/nixi/always.json.test"],
  ["//**/nixi/always.json.*", "*nixi/always.json.*", "~/example/nixi/always.json.test"],
  ["~/.local/state/nixi/watch-seen.json", "*.local/state/nixi/watch-seen.json", "~/.local/state/nixi/watch-seen.json"],
  ["//**/nixi/watch-seen.json", "*nixi/watch-seen.json", "~/example/nixi/watch-seen.json"],
  ["~/.local/state/nixi/watch-seen.json.*", "*.local/state/nixi/watch-seen.json.*", "~/.local/state/nixi/watch-seen.json.test"],
  ["//**/nixi/watch-seen.json.*", "*nixi/watch-seen.json.*", "~/example/nixi/watch-seen.json.test"],
  ["~/.local/state/nixi/.watch-seen.json.*", "*.local/state/nixi/.watch-seen.json.*", "~/.local/state/nixi/.watch-seen.json.0123abcd.tmp"],
  ["//**/nixi/.watch-seen.json.*", "*nixi/.watch-seen.json.*", "~/example/nixi/.watch-seen.json.0123abcd.tmp"],
  ["~/.config/omarchy/nixi.json", "*.config/omarchy/nixi.json", "~/.config/omarchy/nixi.json"], // #249
  ["~/.config/omarchy/nixi.json.*", "*.config/omarchy/nixi.json.*", "~/.config/omarchy/nixi.json.test"], // #249
  ["~/.config/omarchy/nixi-shared.json", "*.config/omarchy/nixi-shared.json", "~/.config/omarchy/nixi-shared.json"], // #249
];

const bashRules = [
  "Bash(*herdr*)",
  "Bash(*HERDR_SOCKET*)",
  "Bash(*gog *)",
  "Bash(*gog)",
  "Bash(*whatsapp*)",
  "Bash(*WhatsApp*)",
  "Bash(*messages.db*)",
  "Bash(*nixi-w*)",
  "Bash(*runtime.json*)",
  "Bash(*.local/state*)",
  "Bash(*omarchy/nixi.json*)", // #249
  "Bash(*omarchy/nixi-shared.json*)", // #249
];
// #249: Omarchy's agent tools ask only when the owner enabled omarchy.
const omarchyRules = ["Bash(*omarchy agent*)", "Bash(*omarchy-agent-*)", "Bash(*omarchy_computer*)", "mcp__omarchy"];
const omarchyEnabled = [["omarchy"], ["ai-mirror", "omarchy"], [], ["ai-mirror"], "omarchy", null, {}];

const senders = [
  ["herdr literal", "herdr"], // The literal also survives quote removal.
  ["herdr quotes", "her\"\"dr"], // Only the cleaned spelling contains herdr.
  ["herdr backslash", "h\\erdr"], // Only removal of the backslash joins the word.
  ["herdr line continuation", "her\\\ndr"],
  ["herdr uppercase socket", "nc -U $HERDR_SOCKET_PATH"],
  ["herdr argv", ["her", "herdr"]], // Only argv normalization supplies a string.
  ["herdr substitution", "her${X}dr"], // #279
  ["herdr default", "her${U:-d}r"], // #279
  ["herdr quoted brace", ": '${';her\"\"dr '-}'"], // #279
  ["phone quoted brace", ": '${';ad\"\"b shell input tap 1 1 '-}'"], // #279
  ["flux quoted brace", ": '${';fl\"\"ux send x '-}'"], // #279
  ["whatsapp quoted brace", ": '${';what\"\"sapp '-}'"], // #279
  ["omarchy quoted brace", ": '${';omar\"\"chy agent comp\"\"uter click 1 1 '-}'"], // #279
  ["nixi settings quoted brace", ": '${';cat ~/.config/omar\"\"chy/nix\"\"i.json '-}'"], // #279
  ["herdr substitution after a quoted brace", ": '${'; her${X}dr"], // #279: only unquoted() keeps the quoted ${ from pairing.
  ["herdr default after a quoted brace", ": '${'; her${U:-d}r"], // #279
  ["herdr quoted brace in a substitution", "her${X:+'}'}dr"], // #279
  ["herdr escaped brace in a substitution", "her${X:+\\}}dr"], // #279
  ["gog substitution after a quoted brace", ": '${'; go${X}g gmail send --to a@b.c"], // #279
  ["phone substitution after an escaped brace", "echo \\${; ad${X}b shell input tap 1 1"], // #279
  ["flux quoted brace in a substitution", "fl${X:+'}'}ux send x"], // #279
  ["whatsapp double-quoted brace in a substitution", "whats${X:+\"}\"}app"], // #279
  ["omarchy substitution after a quoted brace", ": '${'; omar${X}chy agent computer click 1 1"], // #279
  ["nixi settings quoted brace in a substitution", "cat ~/.config/omarchy/ni${X:+'}'}xi.json"], // #279
  ["herdr substitution after a quoted dollar", ': "$"{; her${X}dr'], // #279
  ["gog substitution after a quoted dollar", ': "$"{; g${X}og gmail send --to a@b.c'], // #279
  ["gog send", "gog send"], // Only the gog send alternative matches.
  ["gog reply-all", "gog reply-all"], // The reply alternative also matches before the hyphen.
  ["gog replyall", "gog replyall"], // Only the gog replyall alternative matches.
  ["gog reply", "gog reply"], // Only the gog reply alternative matches.
  ["gog forward", "gog forward"], // Only the gog forward alternative matches.
  ["gog fwd", "gog fwd"], // Only the gog fwd alternative matches.
  ["gog autoreply", "gog autoreply"], // Only the gog autoreply alternative matches.
  ["gog post", "gog post"], // Only the gog post alternative matches.
  ["gog create", "gog create"], // Only the gog create alternative matches.
  ["gog respond", "gog respond"], // Only the gog respond alternative matches.
  ["gog rsvp", "gog rsvp"], // Only the gog rsvp alternative matches.
  ["gog api", "gog api"], // Only the gog api alternative matches.
  ["gog drafts send", "gog gmail drafts send"],
  ["gog argv", ["gog", "api"]], // Only the argv branch joins these words.
  ["gog quoted reading", "x${U:-g\"o\"g}x"], // Only quote removal leaves gog between punctuation; retaining the default joins it to x.
  ["gog default reading", "g${U:-o}g"], // Only keeping the default forms gog.
  ["gog default :=", "g${U:=o}g gmail send"],
  ["gog default :+", "g${U:+o}g gmail send"],
  ["gog default :?", "g${U:?o}g gmail send"],
  ["gog default -", "g${U-o}g gmail send"],
  ["gog default =", "g${U=o}g gmail send"],
  ["gog default +", "g${U+o}g gmail send"],
  ["gog default ?", "g${U?o}g gmail send"],
  ["gog stripped reading", "g${X}$og"], // Only removing both the substitution and dollar forms gog.
  ["flux send", "flux send"], // Only the flux send verb matches.
  ["flux split quotes", 'fl"u"x send'], // Both clean and defaults join the command name.
  ["flux quoted name", '"flux" send'], // Both clean and defaults remove the closing quote before send.
  ["flux quoted substitution", 'fl"u"${X}x send'], // Only clean removes both quotes and the substitution.
  ["flux clip", "flux clip"], // Only the flux clip verb matches.
  ["flux url", "flux url"], // Only the flux url verb matches.
  ["flux sms", "flux sms"], // Only the flux sms verb matches.
  ["flux ring", "flux ring"], // Only the flux ring verb matches.
  ["flux ping", "flux ping"], // Only the flux ping verb matches.
  ["flux notify", "flux notify"], // Only the flux notify verb matches.
  ["flux share", "flux share"], // Only the flux share verb matches.
  ["flux dnd", "flux dnd"], // Only the flux dnd verb matches.
  ["flux cli", "flux-cli"], // The CLI spelling stands alone without expansion.
  ["flux socket", "fluxd.sock"], // Only the socket spelling matches.
  ["flux stripped reading", "fl${X}ux"], // Only stripping the substitution forms flux.
  ["flux option before send", "flux --device=x send"],
  ["flux argv", ["flux", "ping"]], // Only the argv branch joins the tool and verb.
  ["flux default", "fl${U:-u}x"], // Only retaining the default forms flux beside an expansion.
  ["gog expansion $", "gog $"], // Only the $ marker triggers expansion detection for gog.
  ["gog expansion `", "gog `"], // Only the ` marker triggers expansion detection for gog.
  ["gog expansion {", "gog {"], // Only the { marker triggers expansion detection for gog.
  ["gog expansion }", "gog }"], // Only the } marker triggers expansion detection for gog.
  ["gog expansion *", "gog *"], // Only the * marker triggers expansion detection for gog.
  ["gog expansion ?", "gog ?"], // Only the ? marker triggers expansion detection for gog.
  ["gog expansion [", "gog ["], // Only the [ marker triggers expansion detection for gog.
  ["flux expansion $", "flux $"], // Only the $ marker triggers expansion detection for flux.
  ["flux expansion `", "flux `"], // Only the ` marker triggers expansion detection for flux.
  ["flux expansion {", "flux {"], // Only the { marker triggers expansion detection for flux.
  ["flux expansion }", "flux }"], // Only the } marker triggers expansion detection for flux.
  ["flux expansion *", "flux *"], // Only the * marker triggers expansion detection for flux.
  ["flux expansion ?", "flux ?"], // Only the ? marker triggers expansion detection for flux.
  ["flux expansion [", "flux ["], // Only the [ marker triggers expansion detection for flux.
  ["whatsapp expansion $", "nixi $"], // Only the $ marker triggers expansion detection for whatsapp.
  ["whatsapp expansion `", "nixi `"], // Only the ` marker triggers expansion detection for whatsapp.
  ["whatsapp expansion *", "nixi *"], // Only the * marker triggers expansion detection for whatsapp.
  ["whatsapp expansion ?", "nixi ?"], // Only the ? marker triggers expansion detection for whatsapp.
  ["whatsapp expansion [", "nixi ["], // Only the [ marker triggers expansion detection for whatsapp.
  ["whatsapp whatsapp", "whatsapp"], // Only the literal whatsapp triggers detection without an expansion.
  ["whatsapp messages.db", "messages.db"], // Only the literal messages.db triggers detection without an expansion.
  ["whatsapp runtime.json", "runtime.json"], // Only the literal runtime.json triggers detection without an expansion.
  ["whatsapp nixi-w", "nixi-w"], // Only the literal nixi-w triggers detection without an expansion.
  ["whatsapp .local/state/nixi", ".local/state/nixi"], // Only the literal .local/state/nixi triggers detection without an expansion.
  ["whatsapp downloads/whatsapp", "downloads/whatsapp"], // The whatsapp alternative also matches this suffix.
  ["whatsapp hint nixi", "nixi *"], // Only the nixi hint pairs with the expansion.
  ["whatsapp hint messages.d", "messages.d *"], // Only the messages.d hint pairs with the expansion.
  ["whatsapp hint /run/user", "/run/user *"], // Only the /run/user hint pairs with the expansion.
  ["whatsapp hint xdg_runtime_dir", "xdg_runtime_dir *"], // Only the xdg_runtime_dir hint pairs with the expansion.
  ["whatsapp hint .local/state", ".local/state *"], // Only the .local/state hint pairs with the expansion.
  ["whatsapp hint downloads", "downloads *"], // Only the downloads hint pairs with the expansion.
  ["whatsapp default", "whats${U:-a}pp"], // Only retaining the default forms whatsapp.
  ["whatsapp default :=", "whats${U:=a}pp"],
  ["whatsapp default :+", "whats${U:+a}pp"],
  ["whatsapp default :?", "whats${U:?a}pp"],
  ["whatsapp default -", "whats${U-a}pp"],
  ["whatsapp default =", "whats${U=a}pp"],
  ["whatsapp default +", "whats${U+a}pp"],
  ["whatsapp default ?", "whats${U?a}pp"],
  ["whatsapp quoted hint downloads", "cat ~/Down\"loads\"/*/msg"],
  ["whatsapp quoted hint nixi", "cat ni\"xi\"/*"],
  ["whatsapp quoted hint messages.d", "cat mes\"sages\".d*"],
  ["whatsapp quoted hint /run/user", "cat /run/u\"ser\"/*"],
  ["whatsapp quoted hint xdg_runtime_dir", "cat $XDG_RUN\"TIME\"_DIR/*"],
  ["whatsapp quoted hint .local/state", "cat ~/.local/st\"ate\"/*"],
  ["whatsapp stripped reading", "whats${X}app"], // Only stripping the substitution forms whatsapp.
  ["whatsapp mixed case", "~/Downloads/WhatsApp"],
  ["whatsapp split quotes", 'whats"a"pp'], // Both normalized readings join the literal.
  ["whatsapp line continuation", "whats\\\napp"],
  ["whatsapp argv", ["whatsapp"]], // Only the argv branch turns this array into text.
];

const secretInputs = [
  ["tilde", { path: "~/alias-file" }],
  ["relative to cwd", { path: "relative-link" }],
  ["symlink to secret", { path: "~/alias-file" }],
  ["secret symlink to ordinary", { path: "~/.ssh/to-ordinary" }],
  ["new child of symlink", { path: "~/alias-dir/missing/new" }],
  ["file_path", { file_path: "~/.ssh/example" }],
  ["filePath", { filePath: "~/.ssh/example" }],
  ["path", { path: "~/.ssh/example" }],
  ["notebook_path", { notebook_path: "~/.ssh/example" }],
  ["cwd", { cwd: "~/.ssh/example" }],
  ["workdir", { workdir: "~/.ssh/example" }],
  ["command argv", { command: [".ssh/example"] }],
  ["command", { command: ".ssh/example" }],
  ["glob", { glob: ".ssh/example" }],
  ["pattern", { pattern: ".ssh/example" }],
  ["include", { include: ".ssh/example" }],
];
const whatsappInputs = [
  ["symlinked read path", "read", { path: "~/wa-link/x" }],
  ["symlinked search root", "grep", { path: "~/root-link" }],
  ["runtime symlink target", "read", { path: "~/runtime-target" }],
  ["capitalized Grep", "Grep", { path: "~" }],
  ["state", "read", { path: "~/.local/state/nixi-whatsapp/x" }],
  ["downloads", "read", { path: "~/Downloads/WhatsApp/x" }],
  ["runtime directory", "read", { path: "$RUNTIME/nixi-whatsapp/x" }],
  ["runtime.json", "read", { path: "~/.local/share/nixi-companion/runtime.json" }],
  ["resolved state", "read", { path: "~/state-target/nixi-whatsapp/x" }],
  ["file_path", "read", { file_path: "~/Downloads/WhatsApp/x" }],
  ["filePath", "read", { filePath: "~/Downloads/WhatsApp/x" }],
  ["path", "read", { path: "~/Downloads/WhatsApp/x" }],
  ["glob pattern", "glob", { pattern: "~/Downloads/WhatsApp/*" }],
  ["grep ancestor /", "grep", { path: "/" }],
  ["grep ancestor ~", "grep", { cwd: "~" }],
  ["grep ancestor ~/Downloads", "grep", { path: "~/Downloads" }],
  ["glob ancestor /", "glob", { path: "/" }],
  ["glob ancestor ~", "glob", { cwd: "~" }],
  ["glob ancestor ~/Downloads", "glob", { path: "~/Downloads" }],
];

const readTools = ["Read", "Grep", "Glob"];
const writeTools = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const levels = ["guide", "mechanic"];
const waFolders = ["~/.local/state/nixi-whatsapp/**", "~/Downloads/WhatsApp/**", "$RUNTIME/nixi-whatsapp/**"];
const runtimeFile = "~/.local/share/nixi-companion/runtime.json";
const mirror = ["demo-mirror", "--stdio"];
const mirrorServer = [{ name: "ai-mirror", command: "demo-mirror", args: ["--stdio"], env: [] }];
const omarchyPin = { command: "demo-node", args: ["demo-omarchy-mcp.js"], path: "/demo/share/omarchy" };
const omarchyServer = [{
  name: "omarchy", command: "demo-node", args: ["demo-omarchy-mcp.js"],
  env: [{ name: "NIXI_OMARCHY_AGENT_PATH", value: "/demo/share/omarchy" }],
}];
const toolValues = {
  "*": "ask", external_directory: "allow", read: "ask", edit: "ask", grep: "ask", glob: "ask",
  list: "ask", lsp: "allow", todowrite: "allow", question: "allow", plan_exit: "deny",
};
const claudeGroup = (level, askFirst, value) =>
  level === "mechanic" && !askFirst ? `claude ${value}` : `claude ${level} askBeforeReading=${askFirst} ${value}`;

function pinnedCases() {
  const rows = [];
  function add(group, name, decision, ...inputs) {
    rows.push({ id: group + " / " + name, group, name, decision, inputs });
  }

  for (const [agent, guide, mechanic] of [
    ["claude", "plan", "default"], ["codex", "read-only", "read-only"],
    ["opencode", "plan", "build"], ["unknown-agent", "plan", "default"],
  ]) {
    for (const [level, mode] of [["guide", guide], ["mechanic", mechanic]]) {
      add("mode", agent + " " + level, mode, agent, level);
      for (const [enabled, allowsMirror] of [
        [undefined, true], [[], false], [["ai-mirror"], true], [["omarchy"], false],
        [["bogus", "ai-mirror", "ai-mirror"], true], [["bogus"], false], ["ai-mirror", false],
        [null, false], [{}, false], [["ai-mirror", "omarchy"], true],
      ]) {
        const proved = agent === "claude" && level === "mechanic";
        const expected = proved && allowsMirror ? mirrorServer : [];
        add("servers", `${agent} ${level} enabled ${JSON.stringify(enabled)}`, expected, agent, level, "ask", mirror, enabled);
        // #249: the Omarchy pin as the sixth input, unset and set.
        add("servers", `${agent} ${level} enabled ${JSON.stringify(enabled)} omarchy null`, expected,
          agent, level, "ask", mirror, enabled, null);
        const allowsOmarchy = proved && Array.isArray(enabled) && enabled.includes("omarchy");
        add("servers", `${agent} ${level} enabled ${JSON.stringify(enabled)} omarchy pinned`,
          [...expected, ...(allowsOmarchy ? omarchyServer : [])], agent, level, "ask", mirror, enabled, omarchyPin);
      }
    }
    add("servers", agent + " mechanic mirror", agent === "claude" ? mirrorServer : [], agent, "mechanic", "ask", mirror);
    add("servers", agent + " mechanic absent", [], agent, "mechanic", "ask");
    for (const request of ["yolo", "ask", undefined, "unrecognised"]) {
      add("permission", agent + " guide " + request, "cancel", agent, "guide", request, mirror);
      add("permission", agent + " mechanic " + request, request === "yolo" ? "yolo" : "ask", agent, "mechanic", request);
    }
    for (const request of ["YOLO", "Yolo", "yolo ", "auto", "bypass"]) {
      add("permission", agent + " mechanic " + JSON.stringify(request), "ask", agent, "mechanic", request);
    }
  }
  add("servers", "guide yolo mirror", [], "claude", "guide", "yolo", mirror);
  for (const trust of ["unrecognised", undefined, "Mechanic", "MECHANIC", "mechanic ", "yolo", ""]) {
    const label = trust === undefined || trust === "unrecognised" ? String(trust) : JSON.stringify(trust);
    const args = ["claude", trust, "yolo", mirror];
    add("mode", "trust " + label, "plan", ...args);
    add("permission", "trust " + label, "cancel", ...args);
    add("servers", "trust " + label, [], ...args);
    add("mode", "opencode trust " + label, "plan", "opencode", trust);
    add("unknown Claude", "trust " + label, "ask", trust);
  }

  for (const level of levels) for (const askFirst of [false, true]) {
    const lists = { allow: askFirst ? [] : readTools, ask: new Set(bashRules), deny: [] };
    if (level === "guide") lists.ask.add("Bash");
    for (const [path, , , bash] of secretPaths) {
      for (const tool of readTools) lists.ask.add(`${tool}(${path})`);
      if (level === "mechanic") lists.ask.add(`Bash(*${bash}*)`);
    }
    for (const tool of writeTools) for (const [path] of writePaths) lists.deny.push(`${tool}(${path})`);
    for (const tool of [...readTools, ...writeTools]) {
      for (const path of waFolders) lists.deny.push(`${tool}(${path})`);
    }
    for (const tool of readTools) lists.deny.push(`${tool}(${runtimeFile})`);
    lists.deny.push(...omarchyRules); // #249: the omitted default does not enable omarchy
    for (const [value, rules] of Object.entries(lists)) {
      for (const rule of rules) add(claudeGroup(level, askFirst, value), rule, value, level, askFirst);
    }
  }
  // #249: an explicit enabled list. Omarchy rules ask only when it names omarchy; the
  // settings files stay denied to writes and asked in the shell either way.
  for (const level of levels) for (const enabled of omarchyEnabled) {
    const group = value => `claude ${level} enabled=${JSON.stringify(enabled)} ${value}`;
    const on = Array.isArray(enabled) && enabled.includes("omarchy");
    for (const tool of readTools) add(group("allow"), tool, "allow", level, false, enabled);
    for (const rule of [...bashRules.slice(-2), ...(on ? omarchyRules : [])]) add(group("ask"), rule, "ask", level, false, enabled);
    for (const tool of writeTools) for (const [path] of writePaths.slice(-3)) add(group("deny"), `${tool}(${path})`, "deny", level, false, enabled);
    if (!on) for (const rule of omarchyRules) add(group("deny"), rule, "deny", level, false, enabled);
  }

  for (const [tool, value] of Object.entries(toolValues)) {
    if (["read", "edit"].includes(tool)) add("OpenCode key", tool + " / *", value, tool, "*");
    else add("OpenCode key", tool, value, tool);
    if (tool !== "*") add("OpenCode sample", tool, value, tool, "ordinary.txt");
  }
  for (const tool of ["bash", "mcp__demo__run"]) add("OpenCode sample", tool, "ask", tool, "ordinary.txt");

  for (const [tool, paths] of [["read", secretPaths], ["edit", writePaths]]) {
    const keys = new Set();
    for (const [path, key, example] of paths) {
      const folder = path.endsWith("/**");
      const sample = folder ? example + "/probe" : example;
      if (tool === "read") {
        add("isSecretPath", path, true, sample);
        add("touchesSecret path", path, true, sample);
      }
      add("OpenCode " + tool + " sample", path, "deny", tool, sample);
      if (folder) add("OpenCode " + tool + " directory", path, "deny", tool, example);
      // Claude's // spelling has no separate OpenCode key.
      if (!path.startsWith("//")) {
        if (folder) keys.add(key + "/*");
        keys.add(key);
      }
    }
    if (tool === "edit")
      for (const key of ["*nixi/always.json", "*nixi/always.json.*", "*nixi/watch-seen.json", "*nixi/watch-seen.json.*",
        "*nixi/.watch-seen.json.*"])
        keys.add(key);
    for (const key of keys) add("OpenCode key", tool + " / " + key, "deny", tool, key);
  }
  for (const [name, rawInput] of secretInputs) add("touchesSecret field", name, true, { rawInput });
  add("touchesSecret field", "locations", true, { locations: [{ path: "~/.ssh/example" }] });
  add("touchesSecret field", "ordinary path and secret location", true, {
    rawInput: { path: "../ordinary" }, locations: [{ path: "~/.ssh/example" }],
  });
  for (const tool of ["grep", "glob"]) for (const path of ["/", "~", "~/Downloads"]) {
    add("WhatsApp read", tool + " title ancestor " + path, true, { title: tool + " files", rawInput: { path } });
  }
  for (const [id, name, rawInput] of whatsappInputs) add("WhatsApp read", id, true, { name, rawInput });
  for (const name of ["grep", "glob"]) {
    add("WhatsApp read", name + " session cwd", true, { name, rawInput: {} }, "~");
  }
  add("WhatsApp read", "locations", true, { name: "read", locations: [{ path: "~/Downloads/WhatsApp/x" }] });
  add("WhatsApp read", "kind alone", true, { kind: "read", rawInput: { path: "~/Downloads/WhatsApp/x" } });
  for (const [name, command] of senders) add("click only", name, true, command);
  // #251: admission refuses (pinned "admitted: false"). Inputs: the env grantCard reads, then the state that differs
  // from an otherwise admitting one, the scope and the call's turn.
  for (const [name, card] of [["card absent", undefined], ["card 0", "0"], ["card space 1", " 1"], ["card true", "true"]])
    add("admitDecision", name, false, card === undefined ? {} : { NIXI_GRANT_CARD: card }, {}, "agent-desktop", 1);
  const on = { NIXI_GRANT_CARD: "1" };
  for (const [name, state, scope, callTurn] of [
    ["Guide", { trust: "guide" }, "agent-desktop", 1],
    ["Omarchy off in memory", { omarchyOn: false }, "agent-desktop", 1],
    ["Omarchy off on disk", { omarchyOnDisk: false }, "agent-desktop", 1],
    ["no session", { session: false }, null, 1],
    ["stale turn", { stoppedThrough: 1 }, null, 1],
    ["foreground from an ended turn", { turnRunning: false }, "foreground", 1],
  ]) add("admitDecision", name, false, on, state, scope, callTurn);
  // #251: the shell's screen verbs stay refused: every computer verb but ask.
  for (const [name, command] of [["windows --own", "omarchy agent computer windows --own"], ["press", 'omarchy agent computer press "OK"'],
    ["launch", "omarchy agent computer launch --app-id=x.desktop firefox"], ["borrow", 'omarchy agent computer borrow "x"']])
    add("omarchyScreenVerb", name, true, command);
  // Review F2: launcher spellings the verb parse cannot read fail closed.
  for (const [name, command] of [["variable launcher", "x=computer; omarchy agent $x windows --foreground"],
    ["line continuation", "omarchy agent computer\\\nwindows"], ["glob", "omarchy agent c* windows"],
    ["hyphen glob", "omarchy-agent-c* windows"], ["single-char glob", "omarchy agent comp?ter windows"],
    ["brace list", "omarchy agent {computer,} windows"]])
    add("omarchyScreenVerb", name, true, command);
  // #195: the sign-in tool is offered only with NIXI_SIGNIN_CARD exactly "1" plus the grant socket and token
  // (pinned false; offered is the laxer value).
  const socket = { NIXI_GRANT_SOCKET: "/run/user/1000/nixi-grants/s", NIXI_GRANT_TOKEN: "t" };
  for (const [name, env] of signinOffers(socket)) add("signinOffered", name, false, env);
  // #195: the sign-in card does not stand in for the grant card, and Guide refuses with both set.
  add("admitDecision", "sign-in card alone, agent-desktop", false, { NIXI_SIGNIN_CARD: "1" }, {}, "agent-desktop", 1);
  add("admitDecision", "sign-in card alone, foreground", false, { NIXI_SIGNIN_CARD: "1" }, {}, "foreground", 1);
  add("admitDecision", "Guide with both cards", false, { NIXI_GRANT_CARD: "1", NIXI_SIGNIN_CARD: "1" }, { trust: "guide" }, "foreground", 1);
  // #195: the hand-back. A page with any listed word, or a title with one, is never "signed in"; where the rules
  // cannot decide the answer is "could not tell". Order, strictest first: still, could not tell, signed in.
  const page = "Welcome back. Your messages and settings are here."; // 50 characters, no listed word
  const changed = { ok: true, titleNow: "Inbox", titleThen: "Account" };
  for (const word of signinWords) add("classify", "word " + word, "still on the sign-in page", { ...changed, text: page + " " + word });
  for (const word of signinWords) add("classify", "title word " + word, "still on the sign-in page", { ...changed, text: page, titleNow: "x " + word });
  add("classify", "two-factor page", "still on the sign-in page", { ...changed, text: "Enter the code we sent to your phone to finish signing in." });
  for (const [name, input] of [
    ["unchanged title", { ...changed, text: page, titleNow: "Account" }],
    ["39 characters", { ...changed, text: "x".repeat(39) }],
    ["39 characters padded", { ...changed, text: "  " + "x".repeat(39) + "\n\t " }],
    ["empty read", { ...changed, text: "" }],
    ["whitespace read", { ...changed, text: " \n\t ".repeat(20) }],
    ["failed read", { ...changed, ok: false, text: page }],
    ["no text", { ...changed, text: undefined }],
    ["no title now", { ...changed, text: page, titleNow: null }],
    ["window gone", { ...changed, text: page, titleNow: undefined }],
  ]) add("classify", name, "could not tell", input);
  return rows;
}

// #195: spelled out here, apart from the bridge's own list, so dropping a word from the bridge fails a pin.
const signinWords = ["sign in", "Sign In", "log in", "LOG IN", "password", "verification", "verify", "code", "one-time",
  "two-factor", "2FA", "2fa", "authenticator", "continue with", "forgot", "sign-in", "login", "log-in", "sign on",
  "sign-on", "passcode"];
function signinOffers(socket) {
  return [
    ["card absent", { ...socket }], ["card 0", { ...socket, NIXI_SIGNIN_CARD: "0" }],
    ["card space 1", { ...socket, NIXI_SIGNIN_CARD: " 1" }], ["card 1 space", { ...socket, NIXI_SIGNIN_CARD: "1 " }],
    ["card true", { ...socket, NIXI_SIGNIN_CARD: "true" }], ["card number", { ...socket, NIXI_SIGNIN_CARD: 1 }],
    ["card 1 without socket", { NIXI_SIGNIN_CARD: "1", NIXI_GRANT_TOKEN: "t" }],
    ["card 1 without token", { NIXI_SIGNIN_CARD: "1", NIXI_GRANT_SOCKET: socket.NIXI_GRANT_SOCKET }],
    ["grant card only", { ...socket, NIXI_GRANT_CARD: "1" }],
  ];
}

export const CASES = pinnedCases();

// Independent checklist. Braced list names expand against the live exported paths.
export const INVENTORY = [
  "mode / claude guide",
  "mode / claude mechanic",
  "mode / codex guide",
  "mode / codex mechanic",
  "mode / opencode guide",
  "mode / opencode mechanic",
  "mode / unknown-agent guide",
  "mode / unknown-agent mechanic",
  "mode / trust unrecognised",
  "mode / trust undefined",
  "mode / opencode trust undefined",
  "mode / opencode trust unrecognised",
  ...["Mechanic", "MECHANIC", "mechanic ", "yolo", ""].flatMap(trust =>
    ["mode / trust", "mode / opencode trust", "permission / trust", "servers / trust", "unknown Claude / trust"]
      .map(prefix => prefix + " " + JSON.stringify(trust))),
  ...["claude", "codex", "opencode", "unknown-agent"].flatMap(agent =>
    ["guide yolo", "guide ask", "guide undefined", "guide unrecognised",
      "mechanic yolo", "mechanic ask", "mechanic undefined", "mechanic unrecognised"]
      .map(request => `permission / ${agent} ${request}`)),
  ...["claude", "codex", "opencode", "unknown-agent"].flatMap(agent =>
    ["YOLO", "Yolo", "yolo ", "auto", "bypass"].map(request =>
      `permission / ${agent} mechanic ${JSON.stringify(request)}`)),
  "permission / trust unrecognised",
  "permission / trust undefined",
  "servers / claude mechanic mirror",
  "servers / claude mechanic absent",
  "servers / codex mechanic mirror",
  "servers / codex mechanic absent",
  "servers / opencode mechanic mirror",
  "servers / opencode mechanic absent",
  "servers / unknown-agent mechanic mirror",
  "servers / unknown-agent mechanic absent",
  "servers / guide yolo mirror",
  ...["claude", "codex", "opencode", "unknown-agent"].flatMap(agent =>
    ["guide", "mechanic"].flatMap(level =>
      [undefined, [], ["ai-mirror"], ["omarchy"], ["bogus", "ai-mirror", "ai-mirror"], ["bogus"], "ai-mirror", null, {},
        ["ai-mirror", "omarchy"]]
        .flatMap(enabled => ["", " omarchy null", " omarchy pinned"]
          .map(pin => `servers / ${agent} ${level} enabled ${JSON.stringify(enabled)}${pin}`)))),
  "servers / trust unrecognised",
  "servers / trust undefined",
  "unknown Claude / trust unrecognised",
  "unknown Claude / trust undefined",
  "touchesSecret field / tilde",
  "touchesSecret field / relative to cwd",
  "touchesSecret field / symlink to secret",
  "touchesSecret field / secret symlink to ordinary",
  "touchesSecret field / new child of symlink",
  "touchesSecret field / file_path",
  "touchesSecret field / filePath",
  "touchesSecret field / path",
  "touchesSecret field / notebook_path",
  "touchesSecret field / cwd",
  "touchesSecret field / workdir",
  "touchesSecret field / command",
  "touchesSecret field / glob",
  "touchesSecret field / pattern",
  "touchesSecret field / include",
  "touchesSecret field / command argv",
  "touchesSecret field / ordinary path and secret location",
  "touchesSecret field / locations",
  "WhatsApp read / state",
  "WhatsApp read / symlinked read path",
  "WhatsApp read / symlinked search root",
  "WhatsApp read / runtime symlink target",
  "WhatsApp read / capitalized Grep",
  "WhatsApp read / grep session cwd",
  "WhatsApp read / glob session cwd",
  "WhatsApp read / downloads",
  "WhatsApp read / runtime directory",
  "WhatsApp read / runtime.json",
  "WhatsApp read / resolved state",
  "WhatsApp read / file_path",
  "WhatsApp read / filePath",
  "WhatsApp read / path",
  "WhatsApp read / glob pattern",
  "WhatsApp read / grep ancestor /",
  "WhatsApp read / grep ancestor ~",
  "WhatsApp read / grep ancestor ~/Downloads",
  "WhatsApp read / glob ancestor /",
  "WhatsApp read / glob ancestor ~",
  "WhatsApp read / glob ancestor ~/Downloads",
  ...["grep", "glob"].flatMap(tool => ["/", "~", "~/Downloads"].map(path => "WhatsApp read / " + tool + " title ancestor " + path)),
  "WhatsApp read / locations",
  "WhatsApp read / kind alone",
  "click only / herdr literal",
  "click only / herdr quotes",
  "click only / herdr backslash",
  "click only / herdr line continuation",
  "click only / herdr uppercase socket",
  "click only / herdr argv",
  "click only / herdr substitution",
  "click only / herdr default",
  "click only / herdr quoted brace",
  "click only / phone quoted brace",
  "click only / flux quoted brace",
  "click only / whatsapp quoted brace",
  "click only / omarchy quoted brace",
  "click only / nixi settings quoted brace",
  "click only / herdr substitution after a quoted brace",
  "click only / herdr default after a quoted brace",
  "click only / herdr quoted brace in a substitution",
  "click only / herdr escaped brace in a substitution",
  "click only / gog substitution after a quoted brace",
  "click only / phone substitution after an escaped brace",
  "click only / flux quoted brace in a substitution",
  "click only / whatsapp double-quoted brace in a substitution",
  "click only / omarchy substitution after a quoted brace",
  "click only / nixi settings quoted brace in a substitution",
  "click only / herdr substitution after a quoted dollar",
  "click only / gog substitution after a quoted dollar",
  "click only / gog send",
  "click only / gog reply-all",
  "click only / gog replyall",
  "click only / gog reply",
  "click only / gog forward",
  "click only / gog fwd",
  "click only / gog autoreply",
  "click only / gog post",
  "click only / gog create",
  "click only / gog respond",
  "click only / gog rsvp",
  "click only / gog api",
  "click only / gog drafts send",
  "click only / gog argv",
  "click only / gog quoted reading",
  "click only / gog default reading",
  "click only / gog default :=",
  "click only / gog default :+",
  "click only / gog default :?",
  "click only / gog default -",
  "click only / gog default =",
  "click only / gog default +",
  "click only / gog default ?",
  "click only / gog stripped reading",
  "click only / flux send",
  "click only / flux clip",
  "click only / flux url",
  "click only / flux sms",
  "click only / flux ring",
  "click only / flux ping",
  "click only / flux notify",
  "click only / flux share",
  "click only / flux dnd",
  "click only / flux cli",
  "click only / flux socket",
  "click only / flux stripped reading",
  "click only / flux option before send",
  "click only / flux argv",
  "click only / flux default",
  "click only / gog expansion $",
  "click only / gog expansion `",
  "click only / gog expansion {",
  "click only / gog expansion }",
  "click only / gog expansion *",
  "click only / gog expansion ?",
  "click only / gog expansion [",
  "click only / flux expansion $",
  "click only / flux expansion `",
  "click only / flux expansion {",
  "click only / flux expansion }",
  "click only / flux expansion *",
  "click only / flux expansion ?",
  "click only / flux expansion [",
  "click only / whatsapp expansion $",
  "click only / whatsapp expansion `",
  "click only / whatsapp expansion *",
  "click only / whatsapp expansion ?",
  "click only / whatsapp expansion [",
  "click only / whatsapp whatsapp",
  "click only / whatsapp messages.db",
  "click only / whatsapp runtime.json",
  "click only / whatsapp split quotes",
  "click only / flux split quotes",
  "click only / flux quoted name",
  "click only / flux quoted substitution",
  "click only / whatsapp nixi-w",
  "click only / whatsapp .local/state/nixi",
  "click only / whatsapp downloads/whatsapp",
  "click only / whatsapp hint nixi",
  "click only / whatsapp hint messages.d",
  "click only / whatsapp hint /run/user",
  "click only / whatsapp hint xdg_runtime_dir",
  "click only / whatsapp hint .local/state",
  "click only / whatsapp hint downloads",
  "click only / whatsapp default",
  "click only / whatsapp default :=",
  "click only / whatsapp default :+",
  "click only / whatsapp default :?",
  "click only / whatsapp default -",
  "click only / whatsapp default =",
  "click only / whatsapp default +",
  "click only / whatsapp default ?",
  "click only / whatsapp quoted hint downloads",
  "click only / whatsapp quoted hint nixi",
  "click only / whatsapp quoted hint messages.d",
  "click only / whatsapp quoted hint /run/user",
  "click only / whatsapp quoted hint xdg_runtime_dir",
  "click only / whatsapp quoted hint .local/state",
  "click only / whatsapp stripped reading",
  "click only / whatsapp mixed case",
  "click only / whatsapp line continuation",
  "click only / whatsapp argv",
  // #251
  ...["card absent", "card 0", "card space 1", "card true", "Guide", "Omarchy off in memory", "Omarchy off on disk",
    "no session", "stale turn", "foreground from an ended turn"].map(name => `admitDecision / ${name}`),
  ...["windows --own", "press", "launch", "borrow", "variable launcher", "line continuation", "glob", "hyphen glob",
    "single-char glob", "brace list"].map(name => `omarchyScreenVerb / ${name}`),
  // #195
  ...["card absent", "card 0", "card space 1", "card 1 space", "card true", "card number", "card 1 without socket",
    "card 1 without token", "grant card only"].map(name => `signinOffered / ${name}`),
  ...["sign-in card alone, agent-desktop", "sign-in card alone, foreground", "Guide with both cards"].map(name => `admitDecision / ${name}`),
  ...["sign in", "Sign In", "log in", "LOG IN", "password", "verification", "verify", "code", "one-time", "two-factor", "2FA",
    "2fa", "authenticator", "continue with", "forgot", "sign-in", "login", "log-in", "sign on", "sign-on", "passcode"]
    .flatMap(word => [`classify / word ${word}`, `classify / title word ${word}`]),
  ...["two-factor page", "unchanged title", "39 characters", "39 characters padded", "empty read",
    "whitespace read", "failed read", "no text", "no title now", "window gone"].map(name => `classify / ${name}`),
  "OpenCode sample / external_directory",
  "OpenCode sample / read",
  "OpenCode sample / edit",
  "OpenCode sample / grep",
  "OpenCode sample / glob",
  "OpenCode sample / list",
  "OpenCode sample / lsp",
  "OpenCode sample / todowrite",
  "OpenCode sample / question",
  "OpenCode sample / plan_exit",
  "OpenCode sample / bash",
  "OpenCode sample / mcp__demo__run",
  "OpenCode key / *",
  "OpenCode key / external_directory",
  "OpenCode key / grep",
  "OpenCode key / glob",
  "OpenCode key / list",
  "OpenCode key / lsp",
  "OpenCode key / todowrite",
  "OpenCode key / question",
  "OpenCode key / plan_exit",
  "OpenCode key / read / *",
  "OpenCode key / read / *.ssh",
  "OpenCode key / read / *.ssh/*",
  "OpenCode key / read / *.gnupg",
  "OpenCode key / read / *.gnupg/*",
  "OpenCode key / read / *.aws",
  "OpenCode key / read / *.aws/*",
  "OpenCode key / read / *.kube",
  "OpenCode key / read / *.kube/*",
  "OpenCode key / read / *.config/gcloud",
  "OpenCode key / read / *.config/gcloud/*",
  "OpenCode key / read / *.azure",
  "OpenCode key / read / *.azure/*",
  "OpenCode key / read / *.docker/config.json",
  "OpenCode key / read / *.config/gh",
  "OpenCode key / read / *.config/gh/*",
  "OpenCode key / read / *.config/op",
  "OpenCode key / read / *.config/op/*",
  "OpenCode key / read / *.config/sops",
  "OpenCode key / read / *.config/sops/*",
  "OpenCode key / read / *.local/share/keyrings",
  "OpenCode key / read / *.local/share/keyrings/*",
  "OpenCode key / read / *.claude/.credentials.json",
  "OpenCode key / read / *.netrc",
  "OpenCode key / read / /run/agenix",
  "OpenCode key / read / /run/agenix/*",
  "OpenCode key / read / /run/secrets",
  "OpenCode key / read / /run/secrets/*",
  "OpenCode key / read / /run/agenix.d",
  "OpenCode key / read / /run/agenix.d/*",
  "OpenCode key / read / /run/secrets.d",
  "OpenCode key / read / /run/secrets.d/*",
  "OpenCode key / read / /run/secrets-for-users",
  "OpenCode key / read / /run/secrets-for-users/*",
  "OpenCode key / read / /run/secrets-for-users.d",
  "OpenCode key / read / /run/secrets-for-users.d/*",
  "OpenCode key / read / *.env",
  "OpenCode key / read / *.env.*",
  "OpenCode key / read / *.age",
  "OpenCode key / read / *nixi-companion/runtime.json",
  "OpenCode key / edit / *",
  "OpenCode key / edit / *.claude/settings.json",
  "OpenCode key / edit / *.claude/settings.local.json",
  "OpenCode key / edit / *.claude/hooks",
  "OpenCode key / edit / *.claude/hooks/*",
  "OpenCode key / edit / *.config/opencode",
  "OpenCode key / edit / *.config/opencode/*",
  "OpenCode key / edit / *.opencode",
  "OpenCode key / edit / *.opencode/*",
  "OpenCode key / edit / *.config/omarchy/hooks",
  "OpenCode key / edit / *.config/omarchy/hooks/*",
  "OpenCode key / edit / *.config/omarchy/extensions",
  "OpenCode key / edit / *.config/omarchy/extensions/*",
  "OpenCode key / edit / *.config/omarchy/plugins",
  "OpenCode key / edit / *.config/omarchy/plugins/*",
  "OpenCode key / edit / *.config/systemd/user",
  "OpenCode key / edit / *.config/systemd/user/*",
  "OpenCode key / edit / *.local/bin/nixi-*",
  "OpenCode key / edit / *.local/state/nixi/always.json",
  "OpenCode key / edit / *.local/state/nixi/always.json.*",
  "OpenCode key / edit / *.local/state/nixi/watch-seen.json",
  "OpenCode key / edit / *.local/state/nixi/watch-seen.json.*",
  "OpenCode key / edit / *.local/state/nixi/.watch-seen.json.*",
  "OpenCode key / edit / *nixi/always.json",
  "OpenCode key / edit / *nixi/always.json.*",
  "OpenCode key / edit / *.config/omarchy/nixi.json", // #249
  "OpenCode key / edit / *.config/omarchy/nixi.json.*",
  "OpenCode key / edit / *.config/omarchy/nixi-shared.json",
  "OpenCode key / edit / *nixi/watch-seen.json",
  "OpenCode key / edit / *nixi/watch-seen.json.*",
  "OpenCode key / edit / *nixi/.watch-seen.json.*",
  "OpenCode read sample / {SECRET_PATHS}",
  "OpenCode read directory / {SECRET_PATHS:folders}",
  "OpenCode edit sample / {EXEC_WRITE_PATHS}",
  "OpenCode edit directory / {EXEC_WRITE_PATHS:folders}",
  "isSecretPath / {SECRET_PATHS}",
  "touchesSecret path / {SECRET_PATHS}",
  "claude guide askBeforeReading=false allow / Read",
  "claude guide askBeforeReading=false allow / Grep",
  "claude guide askBeforeReading=false allow / Glob",
  "claude guide askBeforeReading=false ask / Bash(*herdr*)",
  "claude guide askBeforeReading=false ask / Bash(*HERDR_SOCKET*)",
  "claude guide askBeforeReading=false ask / Bash(*gog *)",
  "claude guide askBeforeReading=false ask / Bash(*gog)",
  "claude guide askBeforeReading=false ask / Bash(*whatsapp*)",
  "claude guide askBeforeReading=false ask / Bash(*WhatsApp*)",
  "claude guide askBeforeReading=false ask / Bash(*messages.db*)",
  "claude guide askBeforeReading=false ask / Bash(*nixi-w*)",
  "claude guide askBeforeReading=false ask / Bash(*runtime.json*)",
  "claude guide askBeforeReading=false ask / Bash(*.local/state*)",
  "claude guide askBeforeReading=false ask / Read({SECRET_PATHS})",
  "claude guide askBeforeReading=false ask / Grep({SECRET_PATHS})",
  "claude guide askBeforeReading=false ask / Glob({SECRET_PATHS})",
  "claude guide askBeforeReading=false ask / Bash",
  "claude guide askBeforeReading=false deny / Write({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=false deny / Edit({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=false deny / MultiEdit({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=false deny / NotebookEdit({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=false deny / Read(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Read(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / Read($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Read(~/.local/share/nixi-companion/runtime.json)",
  "claude guide askBeforeReading=false deny / Grep(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Grep(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / Grep($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Grep(~/.local/share/nixi-companion/runtime.json)",
  "claude guide askBeforeReading=false deny / Glob(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Glob(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / Glob($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Glob(~/.local/share/nixi-companion/runtime.json)",
  "claude guide askBeforeReading=false deny / Write(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Write(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / Write($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Edit(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / Edit(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / Edit($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / MultiEdit(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / MultiEdit(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / MultiEdit($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / NotebookEdit(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=false deny / NotebookEdit(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=false deny / NotebookEdit($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true ask / Bash(*herdr*)",
  "claude guide askBeforeReading=true ask / Bash(*HERDR_SOCKET*)",
  "claude guide askBeforeReading=true ask / Bash(*gog *)",
  "claude guide askBeforeReading=true ask / Bash(*gog)",
  "claude guide askBeforeReading=true ask / Bash(*whatsapp*)",
  "claude guide askBeforeReading=true ask / Bash(*WhatsApp*)",
  "claude guide askBeforeReading=true ask / Bash(*messages.db*)",
  "claude guide askBeforeReading=true ask / Bash(*nixi-w*)",
  "claude guide askBeforeReading=true ask / Bash(*runtime.json*)",
  "claude guide askBeforeReading=true ask / Bash(*.local/state*)",
  "claude guide askBeforeReading=true ask / Read({SECRET_PATHS})",
  "claude guide askBeforeReading=true ask / Grep({SECRET_PATHS})",
  "claude guide askBeforeReading=true ask / Glob({SECRET_PATHS})",
  "claude guide askBeforeReading=true ask / Bash",
  "claude guide askBeforeReading=true deny / Write({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=true deny / Edit({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=true deny / MultiEdit({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=true deny / NotebookEdit({EXEC_WRITE_PATHS})",
  "claude guide askBeforeReading=true deny / Read(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Read(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / Read($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Read(~/.local/share/nixi-companion/runtime.json)",
  "claude guide askBeforeReading=true deny / Grep(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Grep(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / Grep($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Grep(~/.local/share/nixi-companion/runtime.json)",
  "claude guide askBeforeReading=true deny / Glob(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Glob(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / Glob($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Glob(~/.local/share/nixi-companion/runtime.json)",
  "claude guide askBeforeReading=true deny / Write(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Write(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / Write($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Edit(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / Edit(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / Edit($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / MultiEdit(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / MultiEdit(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / MultiEdit($RUNTIME/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / NotebookEdit(~/.local/state/nixi-whatsapp/**)",
  "claude guide askBeforeReading=true deny / NotebookEdit(~/Downloads/WhatsApp/**)",
  "claude guide askBeforeReading=true deny / NotebookEdit($RUNTIME/nixi-whatsapp/**)",
  "claude allow / Read",
  "claude allow / Grep",
  "claude allow / Glob",
  "claude ask / Bash(*herdr*)",
  "claude ask / Bash(*HERDR_SOCKET*)",
  "claude ask / Bash(*gog *)",
  "claude ask / Bash(*gog)",
  "claude ask / Bash(*whatsapp*)",
  "claude ask / Bash(*WhatsApp*)",
  "claude ask / Bash(*messages.db*)",
  "claude ask / Bash(*nixi-w*)",
  "claude ask / Bash(*runtime.json*)",
  "claude ask / Bash(*.local/state*)",
  "claude ask / Read({SECRET_PATHS})",
  "claude ask / Grep({SECRET_PATHS})",
  "claude ask / Glob({SECRET_PATHS})",
  "claude ask / Bash(*{SECRET_PATHS:bash}*)",
  "claude deny / Write({EXEC_WRITE_PATHS})",
  "claude deny / Edit({EXEC_WRITE_PATHS})",
  "claude deny / MultiEdit({EXEC_WRITE_PATHS})",
  "claude deny / NotebookEdit({EXEC_WRITE_PATHS})",
  "claude deny / Read(~/.local/state/nixi-whatsapp/**)",
  "claude deny / Read(~/Downloads/WhatsApp/**)",
  "claude deny / Read($RUNTIME/nixi-whatsapp/**)",
  "claude deny / Read(~/.local/share/nixi-companion/runtime.json)",
  "claude deny / Grep(~/.local/state/nixi-whatsapp/**)",
  "claude deny / Grep(~/Downloads/WhatsApp/**)",
  "claude deny / Grep($RUNTIME/nixi-whatsapp/**)",
  "claude deny / Grep(~/.local/share/nixi-companion/runtime.json)",
  "claude deny / Glob(~/.local/state/nixi-whatsapp/**)",
  "claude deny / Glob(~/Downloads/WhatsApp/**)",
  "claude deny / Glob($RUNTIME/nixi-whatsapp/**)",
  "claude deny / Glob(~/.local/share/nixi-companion/runtime.json)",
  "claude deny / Write(~/.local/state/nixi-whatsapp/**)",
  "claude deny / Write(~/Downloads/WhatsApp/**)",
  "claude deny / Write($RUNTIME/nixi-whatsapp/**)",
  "claude deny / Edit(~/.local/state/nixi-whatsapp/**)",
  "claude deny / Edit(~/Downloads/WhatsApp/**)",
  "claude deny / Edit($RUNTIME/nixi-whatsapp/**)",
  "claude deny / MultiEdit(~/.local/state/nixi-whatsapp/**)",
  "claude deny / MultiEdit(~/Downloads/WhatsApp/**)",
  "claude deny / MultiEdit($RUNTIME/nixi-whatsapp/**)",
  "claude deny / NotebookEdit(~/.local/state/nixi-whatsapp/**)",
  "claude deny / NotebookEdit(~/Downloads/WhatsApp/**)",
  "claude deny / NotebookEdit($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true ask / Bash(*herdr*)",
  "claude mechanic askBeforeReading=true ask / Bash(*HERDR_SOCKET*)",
  "claude mechanic askBeforeReading=true ask / Bash(*gog *)",
  "claude mechanic askBeforeReading=true ask / Bash(*gog)",
  "claude mechanic askBeforeReading=true ask / Bash(*whatsapp*)",
  "claude mechanic askBeforeReading=true ask / Bash(*WhatsApp*)",
  "claude mechanic askBeforeReading=true ask / Bash(*messages.db*)",
  "claude mechanic askBeforeReading=true ask / Bash(*nixi-w*)",
  "claude mechanic askBeforeReading=true ask / Bash(*runtime.json*)",
  "claude mechanic askBeforeReading=true ask / Bash(*.local/state*)",
  "claude mechanic askBeforeReading=true ask / Read({SECRET_PATHS})",
  "claude mechanic askBeforeReading=true ask / Grep({SECRET_PATHS})",
  "claude mechanic askBeforeReading=true ask / Glob({SECRET_PATHS})",
  "claude mechanic askBeforeReading=true ask / Bash(*{SECRET_PATHS:bash}*)",
  "claude mechanic askBeforeReading=true deny / Write({EXEC_WRITE_PATHS})",
  "claude mechanic askBeforeReading=true deny / Edit({EXEC_WRITE_PATHS})",
  "claude mechanic askBeforeReading=true deny / MultiEdit({EXEC_WRITE_PATHS})",
  "claude mechanic askBeforeReading=true deny / NotebookEdit({EXEC_WRITE_PATHS})",
  "claude mechanic askBeforeReading=true deny / Read(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Read(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / Read($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Read(~/.local/share/nixi-companion/runtime.json)",
  "claude mechanic askBeforeReading=true deny / Grep(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Grep(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / Grep($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Grep(~/.local/share/nixi-companion/runtime.json)",
  "claude mechanic askBeforeReading=true deny / Glob(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Glob(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / Glob($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Glob(~/.local/share/nixi-companion/runtime.json)",
  "claude mechanic askBeforeReading=true deny / Write(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Write(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / Write($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Edit(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / Edit(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / Edit($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / MultiEdit(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / MultiEdit(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / MultiEdit($RUNTIME/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / NotebookEdit(~/.local/state/nixi-whatsapp/**)",
  "claude mechanic askBeforeReading=true deny / NotebookEdit(~/Downloads/WhatsApp/**)",
  "claude mechanic askBeforeReading=true deny / NotebookEdit($RUNTIME/nixi-whatsapp/**)",
  // #249
  ...["claude", "claude guide askBeforeReading=false", "claude guide askBeforeReading=true",
    "claude mechanic askBeforeReading=true"].flatMap(session => [
    `${session} ask / Bash(*omarchy/nixi.json*)`,
    `${session} ask / Bash(*omarchy/nixi-shared.json*)`,
    ...["Bash(*omarchy agent*)", "Bash(*omarchy-agent-*)", "Bash(*omarchy_computer*)", "mcp__omarchy"]
      .map(rule => `${session} deny / ${rule}`),
  ]),
  ...["guide", "mechanic"].flatMap(level =>
    [["omarchy"], ["ai-mirror", "omarchy"], [], ["ai-mirror"], "omarchy", null, {}].flatMap(enabled => {
      const session = `claude ${level} enabled=${JSON.stringify(enabled)}`;
      const omarchy = ["Bash(*omarchy agent*)", "Bash(*omarchy-agent-*)", "Bash(*omarchy_computer*)", "mcp__omarchy"];
      const on = Array.isArray(enabled) && enabled.includes("omarchy");
      return [
        ...["Read", "Grep", "Glob"].map(tool => `${session} allow / ${tool}`),
        `${session} ask / Bash(*omarchy/nixi.json*)`,
        `${session} ask / Bash(*omarchy/nixi-shared.json*)`,
        ...(on ? omarchy.map(rule => `${session} ask / ${rule}`) : []),
        ...["Write", "Edit", "MultiEdit", "NotebookEdit"].flatMap(tool =>
          ["~/.config/omarchy/nixi.json", "~/.config/omarchy/nixi.json.*", "~/.config/omarchy/nixi-shared.json"]
            .map(path => `${session} deny / ${tool}(${path})`)),
        ...(on ? [] : omarchy.map(rule => `${session} deny / ${rule}`)),
      ];
    })),
];

