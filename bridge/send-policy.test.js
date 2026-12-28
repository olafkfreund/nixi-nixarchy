import { test } from "node:test";
import assert from "node:assert/strict";
import * as policy from "./send-policy.js";
import { computed, everyday, hostile, missed, resolved } from "./testing/command-cases.js";
import { isHerdrWrite, herdrWriteDetail, isGogSend, isClickOnly, gogSendDetail, isWhatsapp, isOmarchyAgent, omarchyScreenVerb, omarchyVerb, isNixiSettings, isPhoneAct, withDefaults, withoutSubstitutions } from "./send-policy.js";

const call = (command) => ({ rawInput: { command } });

test("herdr writes are detected (#95)", () => {
  for (const command of [
    'herdr agent prompt 1-2 "hi"',
    "herdr --session main agent send-keys 1-2 Enter",
    '/nix/store/abc-herdr/bin/herdr pane send-text 1-2 "x"',
    "herdr pane send-keys 1-2 Enter",
    'cd x && herdr agent prompt 1-2 "hi"',
    'ls\nherdr agent prompt 1-2 "hi"',
    'env X=1 herdr agent prompt 1-2 "hi"',
    'sudo herdr agent prompt 1-2 "hi"',
    'timeout 5 herdr agent prompt 1-2 "hi"',
    'nohup herdr agent prompt 1-2 "hi"',
    `bash -c "herdr agent prompt 1-2 'hi'"`,
    'echo $(herdr agent prompt 1-2 "hi")',
    'echo `herdr agent prompt 1-2 "hi"`',
    'echo herdr agent prompt 1-2 "hi"',
    // the bypass list from the #95 review: any mention counts
    '"herdr" agent prompt 1-2 hi', 'her""dr agent prompt 1-2 hi', 'h\\erdr agent prompt 1-2 hi',
    "her\\\ndr agent prompt 1-2 hi",
    "herdr --machine agent prompt 1-2 hi", "herdr --session=s agent prompt 1-2 hi",
    "herdr pane run 1-2 ls", "herdr agent start claude", "echo 1-2 | xargs herdr agent prompt",
    "cat <<EOF\nherdr agent prompt 1-2 hi\nEOF",
    `python3 -c "import subprocess; subprocess.run(['herdr','agent','prompt','1-2','x'])"`,
    "echo hi | socat - UNIX-CONNECT:$HERDR_SOCKET_PATH", "nc -U $HERDR_SOCKET_PATH",
  ]) assert.ok(isHerdrWrite(call(command)), command);
  assert.ok(isHerdrWrite({ rawInput: { command: ["herdr", "agent", "prompt", "1-2", "x"] } }));
});

test("commands that never mention herdr, and other tools, are not herdr writes (#95)", () => {
  for (const command of [
    "ls -la", "git status", "node --test", "echo hello",
  ]) assert.ok(!isHerdrWrite(call(command)), command);
  assert.ok(!isHerdrWrite({ rawInput: { file_path: "/x" } }));
  assert.ok(!isHerdrWrite(undefined));
});

test("the audit detail is the pane and the text (#95)", () => {
  assert.deepEqual(herdrWriteDetail(call('herdr --session s agent prompt 1-2 "do it"')),
    { pane: "1-2", text: '"do it"' });
  assert.deepEqual(herdrWriteDetail(call(["herdr", "agent", "prompt", "p1", "hi there"])),
    { pane: "p1", text: "hi there" });
  assert.equal(herdrWriteDetail(call("ls")), null);
});

test("gog sends need a click, as strings and argv", () => {
  const sends = [
    "gog send", "gog gmail send-later x", "gog --gmail-no-send gmail list", "gog gmail send", "gog mail send", "gog gmail reply",
    "gog gmail reply-all", "gog gmail replyall", "gog gmail forward",
    "gog gmail fwd", "gog gmail autoreply", "gog gmail drafts send",
    "gog gmail drafts post", "gog chat messages send", "gog chat messages create",
    "gog chat messages post", "gog api gmail users messages send",
    'g""og gmail send', "g\\og gmail send",
    "gog gmail drafts create x; gog gmail send y", "g\\\nog gmail send",
  ];
  const reads = [
    "gog gmail list", "gog gmail search x", "gog chat spaces list",
    "gog gmail drafts create", "gog gmail drafts reply",
    "gog gmail drafts forward", "gog gmail drafts update",
    "blog send", "echo gogs",
  ];
  for (const command of sends) for (const value of [command, command.split(" ")]) {
    assert.ok(isGogSend(call(value)), JSON.stringify(value));
    assert.ok(isClickOnly(call(value)), JSON.stringify(value));
  }
  for (const command of reads) for (const value of [command, command.split(" ")]) {
    assert.ok(!isGogSend(call(value)), JSON.stringify(value));
    assert.ok(!isClickOnly(call(value)), JSON.stringify(value));
  }
  assert.ok(isClickOnly(call("herdr agent prompt 1-2 hi")));
  assert.ok(!isGogSend(call("herdr agent prompt 1-2 hi")));
  assert.ok(!isClickOnly(undefined));
});

test("Flux commands need a click", () => {
  for (const command of [
    "flux-cli send f", "flux `printf sms` send 1 hi", "unset X; VERB=ring; fl${X}ux $VERB", "flux-cli clip", "flux-cli url https://x", "flux sms send 1 hi", "flux ring",
    "echo x | nc -U /run/user/1000/flux/fluxd.sock", '"flux-cli" status', "${X:-flux-cli} send f",
    'fl""ux-cli status', "fl${X:-ux-cli} send f", "flux --json sms send 1 hi", "flux dnd on",
    "flux/*.sock", "fluxd.so?k", "/bin/flux-c[l]i status", "flux $VERB", "flux {sms,dnd}", "flux ?ms",
  ]) assert.ok(isClickOnly(call(command)), command);
  assert.ok(!isClickOnly(call("fluxcd get all")));
});

for (const phone of ["omarchy phone", "omarchy-phone"]) {
  test(`${phone} actions and ambiguous commands need a click`, () => {
    for (const tail of [
      "press Send", "type hello", "tap 1 2", "swipe 1 2 3 4", "key enter", "open tel:1",
      "open https://x", "unknown", "$V", "status; rm x", "status\n", "read > out", "apps | head",
      "controls --find n*", "open \`name\`", "open {x,y}", "open x?", "open [x]", "read < x",
      "status && true", "key", "scroll across", "screenshot --scale many", "status --device",
    ]) {
      const command = `${phone} ${tail}`;
      for (const value of [command, command.split(" ")]) assert.ok(isClickOnly(call(value)), command);
    }
  });

  test(`${phone} plain read-only forms retain their normal policy`, () => {
    for (const tail of [
      "status", "apps", "apps --find maps", "controls", "controls --find next", "controls --role button",
      "controls --boxes", "controls --find next --boxes --role button", "read", "screenshot",
      "screenshot --scale 2", "screenshot --jpeg", "screenshot --jpeg --scale 2",
      "key back", "key home", "key recents", "scroll up", "scroll down", "scroll left",
      "scroll right contacts", "open Maps", "open 'Google Maps'",
      "--device 127.0.0.1:5555 controls --json --boxes --no-changes",
    ]) {
      const command = `${phone} ${tail}`;
      for (const value of [command, command.split(" ")]) assert.ok(!isClickOnly(call(value)), command);
    }
    assert.ok(!isClickOnly(call(`/opt/bin/${phone} status`)));
  });
}

test("adb, wrapped phone actions and shell spellings need a click", () => {
  for (const command of ["adb shell input tap 1 1", "/opt/bin/adb devices", ["adb", "version"],
    "/bin/omarchy phone tap 1 2", "env /bin/omarchy-phone press ok", 'om""archy phone tap',
    "om${X}archy-phone press", "om${X:-archy} phone type hi"])
    assert.ok(isClickOnly(call(command)), JSON.stringify(command));
});

test("WhatsApp mentions need a click across shell spellings", () => {
  for (const command of ["whatsapp status", "cat messages.db", 'env WHATSAPP_HOME=/x true',
    'wha""tsapp status', "wha${X}tsapp status", "wha${X:-ts}app status", "cat runtime.json", "ls nixi-w*", "cat ~/.local/state/nixi/x", "cat $XDG_RUNTIME_DIR/*",
    "echo '${X:-messages.db}'", ["env", "whatsapp", "status"]]) {
    assert.ok(isWhatsapp(call(command)), JSON.stringify(command));
    assert.ok(isClickOnly(call(command)), JSON.stringify(command));
  }
  for (const command of ["echo hello", "cat messages.sqlite"])
    assert.ok(!isWhatsapp(call(command)), command);
});

test("gog audit detail reads only fixed command and recipient places", () => {
  assert.deepEqual(gogSendDetail(call("gog gmail send --to a@b")),
    { kind: "gog", command: "gmail send", to: "a@b" });
  assert.deepEqual(gogSendDetail(call(["gog", "gmail", "send", "--to=a@b"])),
    { kind: "gog", command: "gmail send", to: "a@b" });
  assert.deepEqual(gogSendDetail(call("gog gmail reply 123")),
    { kind: "gog", command: "gmail reply", to: "123" });
  for (const command of [["gog", "gmail", "send", "--to", "a@b", "--body", "--bcc=private body"],
    ["gog", "gmail", "send", "--to", "a@b", "--body", "--to=confidential"],
    ["gog", "gmail", "send", "--to", "a@b", "--subject", "--cc", "secret"],
    ["gog", "gmail", "send", "--to=private words here"]]) {
    const detail = gogSendDetail(call(command));
    assert.ok(!/private|confidential|secret/.test(JSON.stringify(detail)), command.join(" "));
  }
  assert.deepEqual(gogSendDetail(call('gog -a "me@x.y" --no-input gmail send --to a@b --body hi')),
    { kind: "gog", command: "gmail send", to: "a@b" });
  assert.deepEqual(gogSendDetail(call("gog --account=me@x.y -j chat dm send a@b --text hi")),
    { kind: "gog", command: "chat dm send", to: "a@b" });
  assert.ok(isGogSend(call('echo "${UNSET:-$(gog gmail send --to a@b --body hello)}"')));
  assert.ok(isGogSend(call('gog gmail "${UNSET:-se}nd" --to a@b --body hello')));
  assert.ok(isGogSend(call("gog gmail `echo send` --to a@b")));
  assert.ok(isGogSend(call("g${UNSET:-o}g gmail send --to a@b --body hello")));
  assert.equal(gogSendDetail(call("gog gmail send --to actual@example.com --body-file <(printf %s --bcc=secret@example.com)")).to, "");
  for (const command of ["gog gmail s{e..e}nd --to a@b", "gog gmail {se,x}nd --to a@b", "gog gmail s?nd --to a@b", "gog gmail s[e]nd --to a@b"])
    assert.ok(isGogSend(call(command)), command);
  assert.equal(gogSendDetail(call("gog gmail send --to actual@example.com --body=$(printf %s --bcc=secret@example.com)")).to, "");
  assert.equal(gogSendDetail(call("gog gmail send --to actual@example.com --body-file - <<'EOF'\n--bcc=secret@example.com\nEOF")).to, "");
  assert.ok(!JSON.stringify(gogSendDetail(call('gog gmail send --to actual@example.com --body="private "--bcc=secret@example.com'))).includes("secret"));
  for (const command of ["g$'o'g gmail send x", "g${X}og gmail send x", "gog calendar respond c e", "gog calendar rsvp c e"])
    assert.ok(isGogSend(call(command)), command);
  assert.deepEqual(gogSendDetail(call("gog gmail reply --body x 123")),
    { kind: "gog", command: "gmail reply", to: "" });
  assert.deepEqual(gogSendDetail(call("gog calendar create x")),
    { kind: "gog", command: "unknown", to: "" });
  assert.deepEqual(gogSendDetail(call("gog gmail send --body x")),
    { kind: "gog", command: "gmail send", to: "" });
  assert.deepEqual(gogSendDetail(call('gog gmail reply "secret-body send"')),
    { kind: "gog", command: "gmail reply", to: "" });
  assert.deepEqual(gogSendDetail(call("echo gog gmail send --to a@b")),
    { kind: "gog", command: "gmail send", to: "a@b" });
  for (const flag of ["--body", "--body=secret-body", "--body-html", "--body-file", "--raw-file", "--subject"]) {
    const command = `gog gmail send --to a@b ${flag} "secret-body send"`;
    const detail = gogSendDetail(call(command));
    assert.deepEqual(detail, { kind: "gog", command: "gmail send", to: "a@b" }, flag);
    assert.ok(!JSON.stringify(detail).includes("secret-body"), flag);
  }
});

test("Omarchy agent commands need a click across shell spellings (#249)", () => {
  for (const command of [
    "omarchy agent computer windows", "omarchy agent browser open https://example.com",
    "/nix/store/x/share/omarchy/bin/omarchy-agent-browser read", "python3 -m omarchy_computer windows",
    "'omarchy' agent \"computer\" windows", "omarchy  agent\tbrowser   tabs", "omarchy \\\nagent computer ask hi",
    "${X:-omarchy} agent computer windows", "o${U}marchy agent computer windows", "env omarchy agent computer windows",
  ]) {
    assert.ok(isOmarchyAgent(call(command)), command);
    assert.ok(isClickOnly(call(command)), command);
  }
  assert.ok(isOmarchyAgent(call(["bash", "-lc", "omarchy agent browser tabs"])), "argv");
  for (const command of ["omarchy menu", "omarchy theme set x", "omarchy-agent", "echo agent computer", "omarchy agentx computer"])
    assert.ok(!isOmarchyAgent(call(command)), command);
});

test("Omarchy screen verbs: --foreground, and every computer verb but ask (#249, #251)", () => {
  for (const command of ["omarchy agent computer windows --foreground", 'omarchy agent computer borrow "x"',
    "omarchy agent computer show", "omarchy agent computer hide", "omarchy-agent-computer --foreground click 1 2",
    "omarchy agent computer --json borrow", "omarchy agent computer windows", "omarchy agent computer windows --own",
    'omarchy agent computer press "OK"', "omarchy agent computer launch --app-id=x.desktop firefox",
    "omarchy agent computer screenshot", "omarchy agent computer screenshot --own", "omarchy agent computer windows --fore",
    "python -m omarchy_computer windows", "omarchy agent browser tabs && omarchy-agent-computer read --own"])
    assert.ok(omarchyScreenVerb(call(command)), command);
  for (const command of ['omarchy agent computer ask "show me the hide button"', "omarchy agent browser open https://example.com",
    "echo borrow --foreground", "omarchy agent browser read", 'omarchy agent browser press "OK"', "omarchy agent browser type x",
    "omarchy agent browser key Return", "omarchy agent browser screenshot --full", "omarchy agent browser open x",
    "omarchy-agent-browser screenshot", "python -m omarchy_computer.browser read", "omarchy agent computer --json ask x"])
    assert.ok(!omarchyScreenVerb(call(command)), command);
  assert.equal(omarchyVerb(call("omarchy agent browser open https://example.com")), "open");
  assert.equal(omarchyVerb(call("omarchy-agent-computer --json windows")), "windows");
  assert.equal(omarchyVerb(call("omarchy agent computer frobnicate")), "other");
  assert.equal(omarchyVerb(call("echo hi")), "other");
});

test("shell commands naming Nixi's settings files need a click (#249)", () => {
  for (const command of ["echo x > ~/.config/omarchy/nixi.json", "cat ~/.config/omarchy/nixi-shared.json",
    "jq . '/home/u/.config/omarchy/nixi.json'", 'sed -i s/a/b/ "${XDG_CONFIG_HOME:-$HOME/.config}/omarchy/nixi.json"',
    "cp x ${XDG_CONFIG_HOME:-~/.config}/omarchy/nixi-shared.json"]) {
    assert.ok(isNixiSettings(call(command)), command);
    assert.ok(isClickOnly(call(command)), command);
  }
  for (const command of ["cat ~/.config/omarchy/nixi-other.json", "cat ~/.config/nixi/nixi.json", "cat nixi.json"])
    assert.ok(!isNixiSettings(call(command)), command);
});

test("every Omarchy invocation in a command is checked for screen verbs (#249 diff review F1)", () => {
  for (const command of ["omarchy agent browser open https://x && omarchy agent computer show",
    "omarchy agent browser tabs; omarchy-agent-computer hide", 'omarchy agent computer windows | omarchy agent computer borrow "x"'])
    assert.ok(omarchyScreenVerb(call(command)), command);
  assert.equal(omarchyVerb(call("omarchy agent browser open https://x && omarchy agent computer show")), "open", "the audit keeps the first verb");
});

test("abbreviations of --foreground count, as the launcher's argparse accepts them (#249 diff review F2)", () => {
  for (const flag of ["--f", "--fo", "--fore", "--foregr", "--foreground"])
    assert.ok(omarchyScreenVerb(call(`omarchy agent computer windows ${flag}`)), flag);
  // #251: the computer launcher's verbs now count on their own; --forex is not --foreground on the browser.
  for (const command of ["omarchy agent computer controls --find x", "omarchy agent computer windows --own",
    "omarchy agent computer windows --forex"])
    assert.ok(omarchyScreenVerb(call(command)), command);
  for (const command of ["omarchy agent browser screenshot --full", "omarchy agent browser open --forex"])
    assert.ok(!omarchyScreenVerb(call(command)), command);
});

test("--foreground and its abbreviations count next to shell separators and quotes (r2 F1)", () => {
  for (const command of ["omarchy agent computer windows --foreground;echo", "omarchy agent computer windows --fore&&true",
    "omarchy agent computer windows --fo|cat", "(omarchy agent computer windows --foreground)", "omarchy agent computer windows --f>out",
    'omarchy agent computer windows "--foreground"', "omarchy agent computer windows '--fore'", "x=$(omarchy agent computer windows --foreground)",
    "omarchy agent computer windows\t--foreground", "omarchy agent computer windows --foreground=1;"])
    assert.ok(omarchyScreenVerb(call(command)), command);
  for (const command of ["omarchy agent computer windows --own;echo", "omarchy agent computer controls --find x|cat"])
    assert.ok(omarchyScreenVerb(call(command)), command);   // #251: computer verbs count on their own
  for (const command of ["omarchy agent browser read;echo", "omarchy agent browser open x|cat"])
    assert.ok(!omarchyScreenVerb(call(command)), command);
});

test("an omarchy-phone-<verb> command called directly follows the same phone rule", () => {
  for (const command of ["omarchy-phone-press Send", "omarchy-phone-type hello", "/x/bin/omarchy-phone-tap 1 2",
    "omarchy-phone-open tel:1", "omarchy-phone-key enter", "omarchy-phone-swipe 1 2 3 4"])
    assert.ok(isClickOnly(call(command)), command);
  for (const command of ["omarchy-phone-status", "omarchy-phone-read", "omarchy-phone-key back", "omarchy-phone-open Maps",
    "omarchy-phone-scroll down"])
    assert.ok(!isClickOnly(call(command)), command);
});

test("an expansion or interpreter that builds the phone command fails closed; flags never pass as names", () => {
  for (const command of ["omarchy $(echo phone) press Send", "omarchy `echo phone` press Send", "p=phone; omarchy $p press Send",
    "omarchy ph*ne press Send", "omarchy ph?ne press Send",
    "python3 -c \"import subprocess; subprocess.run(['omarchy','phone','press','Send'])\"",
    "python3 -c \"import subprocess; subprocess.run(['omarchy', 'phone', 'tap', '1', '2'])\"",
    "omarchy phone open -x", "omarchy phone open --text", "omarchy phone scroll down --text",
    "omarchy phone --device -x status", "omarchy phone open '-x'"])
    assert.ok(isClickOnly(call(command)), command);
  for (const command of ["omarchy theme set nord", "omarchy-theme-set nord", "ls ~/phone-backups", "omarchy phone open Maps", "omarchy phone scroll down list"])
    assert.ok(!isClickOnly(call(command)), command);
});

// Review F2: a launcher name the parse cannot read as a browser call or `ask` fails closed: refused, no card.
const F2_SLIPS = ["x=computer; omarchy agent $x windows --foreground", "omarchy agent computer\\\nwindows",
  "omarchy agent c* windows", "omarchy-agent-c* windows", "omarchy agent comp?ter windows", "omarchy agent {computer,} windows",
  "omarchy $(echo agent) computer windows", "omarchy agent browser open x; omarchy agent c* windows"];
test("review F2: an Omarchy launcher the parse cannot read is refused, not carded", () => {
  for (const command of F2_SLIPS) assert.ok(omarchyScreenVerb(call(command)), JSON.stringify(command));
  for (const command of ["omarchy agent browser open https://example.com", "omarchy-agent-browser screenshot",
    "python -m omarchy_computer.browser read", "omarchy agent computer ask x", "omarchy agent computer --json ask x",
    'omarchy agent browser open "$URL"', "omarchy theme set \"$t\"", "echo omarchy agent-free"])
    assert.ok(!omarchyScreenVerb(call(command)), command);
});

// #279 O9: a quoted `${` … `}` pair made both ${…} readings drop the command between the braces, and the raw reading
// still had quotes inside the name. Every rule now also reads the command with only the quotes removed.
// Each rule with a command whose name is split by quotes.
const SPLIT = [
  [isHerdrWrite, 'her""dr agent prompt 1 hi'],
  [isHerdrWrite, 'nc -U $HERDR""_SOCKET_PATH'],
  [isGogSend, 'g""og gmail send --to a@b.c'],
  [isPhoneAct, 'ad""b shell input tap 1 1'],
  [isPhoneAct, 'omar""chy phone press Send'],
  [isClickOnly, 'fl""ux send x'],                      // isFlux is not exported
  [isClickOnly, 'flux""-cli x'],
  [isWhatsapp, 'cat ~/.local/share/what""sapp/mess""ages.db'],
  [isWhatsapp, 'sqlite3 ~/.local/state/ni""xi/x.db'],
  [isOmarchyAgent, 'omar""chy agent comp""uter click 1 1'],
  [omarchyScreenVerb, 'omar""chy agent comp""uter click 1 1'],   // refused with no card, as the plain spelling is
  [omarchyScreenVerb, 'omar""chy agent browser open x --fore""ground'],
  [isNixiSettings, 'cat ~/.config/omar""chy/nix""i.json'],
  [isNixiSettings, "echo {} > ~/.config/omarchy/nixi-sha''red.json"],
];

test("a quoted ${ … } pair around a name split by quotes hides nothing (#279)", () => {
  const wrap = (inner, open = "'${'", close = "'-}'") => `: ${open};${inner} ${close}`;
  for (const [rule, inner] of SPLIT) {
    // each operator the defaults reading accepts, both quote kinds, a backslash-split name, and an argv
    for (const close of ["'-}'", "':-}'", "'=}'", "'+}'", "'?}'", '"-}"']) {
      for (const open of ["'${'", '"${"', "'${X'"]) {
        const command = wrap(inner, open, close);
        assert.equal(rule(call(command)), true, `${rule.name || "rule"}: ${command}`);
        assert.equal(isClickOnly(call(command)), true, command);
        assert.equal(isClickOnly(call(["bash", "-c", command])), true, command);
      }
    }
    assert.equal(rule(call(wrap(inner.replaceAll('""', "\\\n")))), true, inner);
  }
  assert.equal(omarchyVerb(call(wrap('omar""chy agent comp""uter click 1 1'))), "click");
});

// The same names split by an expansion: a $ { } that is quoted or escaped is text to the shell, and once the quotes
// were gone it paired with a real one. `: '${'; her${X}dr` and `her${X:+'}'}dr` both ran herdr with no card.
test("a quoted or escaped $ { } does not pair with a real one (#279)", () => {
  const splits = ["${X}", "${X-}", "${X:+zz}", "${X:+'}'}", "${X:+\\}}", '${X:+"}"}', "${X:+'${'}", "$''", '"${X}"'];
  const defaults = ["${U:-C}", "${U=C}", "$'C'", "${U:-'C'}", '"${U:-C}"'];
  const prefixes = ["", ": '${'; ", ": '${X:-'; ", "echo \\${; ", ": '${' '}' '${'; ", ': "a}"; ', ": $'\\'${'; ", "echo '${'\n",
    ': "$"{; ', ': "$$"{; ', ': "$\\\n"{; '];                          // a $ that ends "…" is text too, or the end of $$
  const suffixes = ["", " '}'", " '-}'", " \\}", ' "}"'];
  for (const [rule, inner] of SPLIT) {
    const names = [...splits.map((split) => inner.replace(/""|''/g, () => split)),
      ...defaults.map((form) => inner.replace(/(?:""|'')(.)/g, (all, letter) => form.replace("C", () => letter)))];
    for (const name of names) for (const prefix of prefixes) for (const suffix of suffixes) {
      const command = prefix + name + suffix;
      assert.equal(rule(call(command)), true, `${rule.name || "rule"}: ${command}`);
      assert.equal(isClickOnly(call(command)), true, command);
      assert.equal(isClickOnly(call(["bash", "-c", command])), true, command);
    }
  }
  assert.equal(omarchyVerb(call(": '${'; omar${X}chy agent computer click 1 1")), "click");
  // quoted text is not joined to its neighbours: these are not the names
  for (const command of ["echo her'{'dr", "echo 'her{' dr", 'echo "$a{b}" her"}"dr', "awk '{print $1}' her.txt dr.txt", "jq '.her | {dr}' f.json"])
    assert.equal(isClickOnly(call(command)), false, command);
});

// unaccounted() no longer reads a run of options once for each launcher named in it; its answers are the old ones.
test("a launcher named in another launcher's options is read as before (#279)", () => {
  for (const [command, refused] of [
    ["omarchy-agent-computer -omarchy-agent-computer ask what", false],
    ["omarchy agent computer -omarchy_computer --json ask what", false],
    ["omarchy-agent-computer -omarchy-agent-browser ask what", false],
    ["omarchy-agent-computer -omarchy-agent-computer click 1 1", true],
    ["omarchy-agent-computer -omarchy-agent-computerx ask what", true],
    ["omarchy-agent-computer -omarchy-agent-computer asks", true],
    ["omarchy-agent-computer --x=omarchy -y$ ask what", true],
    ["omarchy-agent-computer -a ask x; omarchy-agent-computer -a click", true],
  ]) assert.equal(omarchyScreenVerb(call(command)), refused, command);
});

// What this rule finds is refused with no card, so a search that only names omarchy must not match (#279).
test("a quoted omarchy before a backslash or a default word gets a card, not a refusal (#279)", () => {
  for (const command of [`rg "omarchy" 'foo\\.nix'`, `rg -i "nixi|omarchy" 'plugins\\x'`, `git log --grep "omarchy" --format='%h\\t%s'`,
    'grep -r "omarchy" "${DIR:-.}"', `rg 'omarchy' "\${1:-src}"`, 'cp -r "$HOME/omarchy" "${DEST:-backup}"']) {
    assert.equal(omarchyScreenVerb(call(command)), false, command);
    assert.equal(isOmarchyAgent(call(command)), false, command);   // or it is refused while Omarchy is switched off
    assert.equal(isClickOnly(call(command)), true, command);
  }
  for (const command of ["omarchy $(echo agent) computer click 1 1", '"omarchy" $(echo agent) computer click 1 1', "omarchy ${X:-agent} computer click 1 1"])
    assert.equal(omarchyScreenVerb(call(command)), true, command);
  // Only the new readings find the computed argument here: still never without a click.
  assert.equal(isClickOnly(call(": '${'; omar${X}chy $(echo agent) computer click 1 1")), true);
});

// Quotes inside an expansion put unquoted() out of step; its count of open ${ must outlive the quote it began in.
test("a default word in its own quotes is read after a quoted brace (#279)", () => {
  assert.equal(isHerdrWrite(call(": '${'; her\"${X:-\"d\"}\"r agent prompt 1 hi")), true);
});

// The two readings flux and phone had before the shared list. Each line is caught by one of them alone.
test("flux and phone keep their older readings (#279)", () => {
  for (const command of [
    '$""{; fl"${Y:-"a"}"ux send x}', '${X}"$"{; {a"${Y:-"a"}"d"$"b shell input tap 1 1',   // ${…} dropped, then quotes and $
    `"$'C'\\\nfl""ux send x`, `"$'C'\\\na""db shell input tap 1 1`,                       // default words, then quotes
  ]) assert.equal(isClickOnly(call(command)), true, command);
});

test("herdr is read through ${…} as its siblings are (#279)", () => {
  for (const command of [
    "her${X}dr agent prompt 1 hi", "her${U:-d}r agent prompt 1 hi", "her$'d'r agent prompt 1 hi",
    'h${X}e"r"${Y}dr pane send-text 1 hi', "nc -U $HERDR${X}_SOCKET_PATH", "her${U:=d}r agent prompt 1 hi",
  ]) {
    assert.equal(isHerdrWrite(call(command)), true, command);
    assert.equal(isClickOnly(call(command)), true, command);
  }
  // the extra readings do not make ordinary commands herdr writes
  for (const command of ['echo "${HOME}/drafts"', "ls $OTHER/$DRAFTS", 'rsync -a "${src:-.}/" "$dst/"', "git log --format='%h %s' -- her dr"])
    assert.equal(isHerdrWrite(call(command)), false, command);
});

test("the one-pass ${…} readings give the text the two regexes gave (#279)", () => {
  const parts = ["${", "$", "{", "}", ":", "-", "=", "+", "?", "a", "her", "dr", " ", "'", '"', "\\", ":-", "${X}", "${U:-d}", "\n"];
  let seed = 279;
  const next = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 20000; round++) {
    const text = Array.from({ length: 1 + next(14) }, () => parts[next(parts.length)]).join("");
    assert.equal(withDefaults(text), text.replace(/\$\{[^}:]*:?[-=+?]([^}]*)\}/g, "$1"), JSON.stringify(text));
    assert.equal(withoutSubstitutions(text), text.replace(/\$\{[^}]*\}/g, ""), JSON.stringify(text));
  }
});

// Each of these but the two quoted ones held the bridge before #279: the first for hours (two ways to read every option), the
// rest for a second or more at the 128 kB one argument may have. Those two are for unquoted(). The limit is loose for a
// slow machine.
test("a hostile command is read quickly (#279)", () => {
  const size = 32768;
  for (const [name, command] of [
    ["options", "omarchy agent computer" + " --x".repeat(26) + " click"],
    ["unclosed ${", "${".repeat(size / 2)],
    ["unclosed ${a:-", "her${a:-".repeat(size / 8)],
    ["flux options", "flux" + " --flux".repeat(size / 7)],
    ["phone and blanks only", "omarchy phone " + " ".repeat(4 * size)],
    ["phone blanks", "omarchy phone x" + " ".repeat(size) + "y"],
    ["launchers in options", "omarchy-agent-computer" + " -omarchy-agent-computer".repeat(size / 6) + " ask"],   // 128 kB
    ["quoted braces", "'${' her\"${a}\"} '-}' ".repeat(size / 20)],
    ["quoted dollars", '"' + "$\\\n".repeat(size / 3) + '"'],
    ["gog flags", "gog " + "-a x ".repeat(26214) + "send"],                                                       // 128 kB
  ]) {
    const started = process.cpuUsage();              // not the clock: other programs' work must not fail this
    isClickOnly(call(command)); omarchyScreenVerb(call(command)); omarchyVerb(call(command)); gogSendDetail(call(command));
    const { user, system } = process.cpuUsage(started);
    assert.ok(user + system < 500_000, `${name}: ${Math.round((user + system) / 1000)} ms`);
  }
});

// ---- #283: a command whose program cannot be read

test("a known name put together from readable pieces is found by its own rule (#283, O2)", () => {
  const wrong = resolved.filter(([rule, command]) => !policy[rule]({ rawInput: { command } }));
  assert.deepEqual(wrong, []);
  assert.deepEqual(resolved.filter(([, command]) => policy.isUnread({ rawInput: { command } })), [], "found by name, not as unread");
});

test("every command that cannot be read needs a click, everyday ones and the listed misses do not (#283)", () => {
  const click = (command) => policy.isClickOnly({ rawInput: { command } });
  assert.deepEqual(computed.filter(([, command]) => !click(command)), []);
  assert.deepEqual(everyday.filter(click), []);
  assert.deepEqual(missed.filter(([, command]) => click(command)), []);
});

test("the words of a list stay words, for the rules too (#283, D7)", () => {
  const unread = (command) => policy.isUnread({ rawInput: { command } });
  assert.equal(unread(["ls", "$(x); $Y"]), false);
  assert.equal(unread("ls $(x); $Y"), true);
  assert.equal(unread(["bash", "-lc", "$Y a"]), true);
  assert.equal(policy.isHerdrWrite({ rawInput: { command: ["bash", "-lc", "a=her; ${a}dr agent list"] } }), true);
});

test("a tool without a shell command is not judged as one (#283)", () => {
  for (const rawInput of [undefined, {}, { command: undefined }, { command: null }, { path: "$X" }]) assert.equal(policy.isClickOnly({ rawInput }), false);
});

test("all rules together take bounded time on hostile commands (#283, O6)", () => {
  for (const [name, command] of Object.entries(hostile)) {
    const start = performance.now();
    policy.isClickOnly({ rawInput: { command } });
    assert.ok(performance.now() - start < 5000, `${name}: ${Math.round(performance.now() - start)} ms`);
  }
});
