import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Qt reads the text of most items as HTML when it looks like HTML, and its HTML
// loads remote images on render; some Controls items crash the process on a tag
// (#279, measured on Qt 6.12.1). Titles, file names, commands and status lines
// are written by other programs. So this test knows every type and every name
// the card uses, and how each may show text. What it does not know fails: to use
// something new, find out how it reads its text and add it here.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = [".", "button", "tools"].flatMap((dir) =>
  readdirSync(join(ROOT, dir)).filter((name) => name.endsWith(".qml")).map((name) => join(dir, name)));

const words = (text) => new Set(text.trim().split(/\s+/));

const IMPORTS = new Set([
  "QtQuick", "QtQuick.Controls", "Quickshell", "Quickshell.Hyprland", "Quickshell.Io", "Quickshell.Wayland",
  "qs.Commons", "qs.Commons as Commons", "qs.Ui", '"TextFormat.js" as TextFormat', '"SettingsModel.js" as SettingsModel', '"TourModel.js" as TourModel',
  '"file:///run/current-system/sw/share/omarchy/shell/plugins/menu/MenuModel.js" as MenuModel',
  '"nixi-source" as Nixi', '"nixi-source/button" as NixiBar',
]);

// The types that may show text that is not fixed, and how.
const TEXT = {
  Text: "says PlainText", TextEdit: "is PlainText unless told otherwise", TextArea: "is PlainText unless told otherwise",
  Button: "of the shell, which says PlainText", BarIconButton: "of the shell, which says PlainText", PopupMenuRow: "of the shell, which says PlainText",
  ComboBox: "reads its rows as HTML, so they are a table in the file",
};
// The types that draw no text of their own. A window's title is drawn by the compositor.
const SILENT = words(`Behavior BorderSurface Canvas Column Component Connections FileView Flickable FloatingWindow Grid Image
  IpcHandler Item KeyboardPanel ListModel ListView Loader MouseArea NumberAnimation PanelKeyCatcher PanelWindow PauseAnimation Process
  PropertyAction QtObject Rectangle Region Repeater Row ScriptAction ScrollBar ScrollView SequentialAnimation ShellRoot Shortcut
  SplitParser StdioCollector TextMetrics Timer WheelHandler BarWidget Nixi.Conversation NixiBar.BarWidget`);
// Every other capitalised name: enums, singletons, attached properties and JavaScript's own.
const NAMES = words(`Accessible Animation Array Boolean Border Commons Date Easing Error ExclusionMode FileViewError Font Hyprland JSON Keys
  Math MenuModel Nixi NixiBar Number Object PointerDevice Qt Quickshell SettingsModel String Style TextFormat TourModel Util WlrKeyboardFocus
  WlrLayer WlrLayershell`);

// What a script may not do at all: make an item from a string or a file, or write to one in a way this test cannot follow.
const NEVER = words(`createQmlObject createComponent setSource incubateObject insert defineProperty defineProperties eval include with`);
// Properties that decide what an item shows, and the only assignments to them.
const SHOWN = words(`text textFormat title label model displayText placeholderText source delegate contentItem`);
const ASSIGNED = { "Conversation.qml": ["prompt.text"], "Ask.qml": ["selector.model", "root.changedSettings.model"] };
// Plain JavaScript maps that are written by key.
const MAPS = words("data next appItems nextWhen nextChecked");
const APPENDED = words("messages");

const TOKEN = /(\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')|([A-Za-z_$][\w$]*)|(\d[\w.]*)|(>>>=|\*\*=|<<=|>>=|&&=|\|\|=|\?\?=|===|!==|==|!=|<=|>=|=>|[-+*/%&|^]=|\+\+|--|&&|\|\||[-+*/%&|^!~=<>?:;,.(){}[\]])/y;
const REGEX = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
// "++" and the head of "for (x of y)" write as well.
const SETS = /^(?:\+\+|--|of|in)$|^(?:=|[-+*/%&|^]=|>>>=|\*\*=|<<=|>>=|&&=|\|\|=|\?\?=)$/;

// Comments go, a string is one token. Anything unread, a template literal too, throws: a file this cannot read must not pass.
function tokens(source) {
  const out = [];
  for (let at = 0, line = 1, first = true; at < source.length;) {
    const last = out[out.length - 1];
    const value = !last || (last.kind === "sign" ? !/^[)\]}]$/.test(last.text) : last.kind === "name" && /^(?:return|typeof|case|in|of)$/.test(last.text));
    REGEX.lastIndex = TOKEN.lastIndex = at;
    const regex = source[at] === "/" && !/^\/[/*]/.test(source.slice(at, at + 2)) && value ? REGEX.exec(source) : null;
    const match = regex || TOKEN.exec(source);
    if (!match) throw new Error(`line ${line}: cannot read ${JSON.stringify(source.slice(at, at + 20))}`);
    if (regex || match[1] === undefined) {
      out.push({ kind: regex ? "regex" : match[2] ? "string" : match[3] ? "name" : match[4] ? "number" : "sign", text: match[0], line, first });
      first = false;
    }
    if (match[0].includes("\n")) first = true;
    line += match[0].split("\n").length - 1;
    at += match[0].length;
  }
  return out;
}

function offences(file, source) {
  const all = [];
  const say = (token, why) => all.push(`${file}:${token.line} ${token.text}: ${why}`);
  let list;
  try { list = tokens(source); } catch (error) { return { out: [`${file}: ${error.message}`], replies: 0 }; }
  const text = (i) => list[i]?.text;
  const name = (i) => list[i]?.kind === "name";
  // The tokens of the value that starts at i, up to a ";" or a line that begins something else.
  const value = (i) => {
    let out = "";
    for (let k = i; k < list.length && (k === i || !list[k].first || !name(k) || /^(?:in|instanceof)$/.test(text(k))) && !/^[;}]$/.test(text(k)); k++) out += text(k);
    return out;
  };
  // Where the dotted name that ends at i begins.
  const begin = (i) => { while (text(i - 1) === "." && name(i - 2)) i -= 2; return i; };
  const joined = (from, to) => list.slice(from, to + 1).map((token) => token.text).join("");

  const imported = [];
  const known = new Set([...Object.keys(TEXT), ...SILENT, ...NAMES, ...FILES.map((path) => basename(path, ".qml"))]);
  list.forEach((token, i) => { if (token.text === "component" && name(i + 1) && text(i + 2) === ":") known.add(text(i + 1)); });

  let replies = 0;
  const frames = [], fine = new Set();
  const endOf = (frame) => {
    const { type, token, own } = frame;
    const has = (key) => own.has(key) ? value(own.get(key) + 2) : undefined;
    const format = has("textFormat");
    if (Object.hasOwn(TEXT, type)) {
      const reply = file === "Conversation.qml" && type === "TextEdit" && has("id") === "agentText"
        && format === "TextEdit.RichText" && has("text") === "root.richText(turn.body)";
      if (reply) replies++;
      if (reply || format === (type === "Text" ? "Text.PlainText" : "TextEdit.PlainText")) fine.add(own.get("textFormat"));
      else if (type === "Text") say(token, "needs textFormat: Text.PlainText");
      if (/^(?:Button|BarIconButton|PopupMenuRow)$/.test(type) && !(imported.lastIndexOf("qs.Ui") > imported.lastIndexOf("QtQuick.Controls")))
        say(token, "is the shell's only when qs.Ui is imported after QtQuick.Controls");
      if (type === "ComboBox") {
        const rows = /\breadonly property var modelChoices:([^]*?)\n\s*(?:\/\/|property|readonly)/.exec(source)?.[1];
        const fixed = rows && tokens(rows).every((part) => part.kind !== "name" || /^(?:draftAgent|label|value)$/.test(part.text));
        if (file !== "HarnessSelector.qml" || has("model") !== "root.modelChoices" || !fixed) say(token, "reads its rows as HTML: they must be a table in the file");
      }
    }
    if (has("placeholderText") !== undefined && !/^"[^"<&\\]*"$/.test(has("placeholderText"))) say(token, "reads its placeholder as HTML: use a literal");
    // Our own files, which this test reads too.
    if (type === "Loader" && has("source") !== undefined && !FILES.some((path) => has("source") === `Qt.resolvedUrl("${path}")`)) say(token, "loads a file this test does not read");
    for (const key of ["property", "properties"])
      if (/^(?:PropertyAction|NumberAnimation)$/.test(type) && has(key) !== undefined && (!/^"\w+"$/.test(has(key)) || SHOWN.has(has(key).slice(1, -1)))) say(token, "sets what an item shows");
  };

  for (let i = 0; i < list.length; i++) {
    const token = list[i], frame = frames[frames.length - 1];
    if (token.text === "import" && token.first && frames.length === 0) {
      let end = i + 1;
      while (end < list.length && !list[end].first && text(end) !== ";") end++;
      const what = joined(i + 1, end - 1).replace(/as(?=[A-Z]\w*$)/, " as ");
      if (!IMPORTS.has(what)) say(token, `${what} is not an import this test knows`);
      imported.push(what);
      i = end - 1;
      continue;
    }
    if (token.text === "{") {
      // Name { or Name on property {
      let last = name(i - 1) ? i - 1 : -1;
      if (last >= 0 && text(begin(last) - 1) === "on" && name(begin(last) - 2)) last = begin(last) - 2;
      const from = last < 0 ? -1 : begin(last);
      const type = last >= 0 && /^[A-Z]/.test(text(last)) ? joined(from, last) : "";
      if (type && !Object.hasOwn(TEXT, type) && !SILENT.has(type) && (type.includes(".") || !known.has(type) || NAMES.has(type)))
        say(list[last], `${type} is not a type this test knows`);
      frames.push({ type, token: list[last], own: new Map() });
      continue;
    }
    if (token.text === "}") {
      if (frame?.type) endOf(frame);
      frames.pop();
      if (SETS.test(text(i + 1) ?? "")) say(token, "assigns through a pattern");
      continue;
    }
    if (token.text === ")" && SETS.test(text(i + 1) ?? "") && !(/^(?:\+\+|--)$/.test(text(i + 1)) && name(i + 2))) say(token, "assigns to something in brackets");
    if (/^(?:\+\+|--)$/.test(token.text) && (name(i + 1) || /^[([]$/.test(text(i + 1) ?? "")) && !list[i + 1].first) {
      let end = i + 1;
      while (name(end) && text(end + 1) === ".") end += 2;
      if (!name(end) || SHOWN.has(text(end)) || /^[([.]$/.test(text(end + 1) ?? "")) say(token, "counts up something this test cannot follow");
    }
    if (SETS.test(token.text) && text(i - 1) === "]") {
      let open = i - 1;
      for (let depth = 0; open >= 0; open--) {
        if (text(open) === "]") depth++;
        else if (text(open) === "[" && --depth === 0) break;
      }
      if (!MAPS.has(text(open - 1)) || text(open - 2) === "." || list.slice(open, i).some((part) => part.kind === "string")) say(token, "assigns to a property it does not name");
    }
    if (token.kind !== "name") continue;

    const member = text(i - 1) === ".";
    if (!member && /^[A-Z]/.test(token.text) && !known.has(token.text)) say(token, "is not a name this test knows");
    if (NEVER.has(token.text)) say(token, "may not be used");
    if (token.text === "openUrlExternally" && joined(i - 11, i + 3) !== "if(TextFormat.openableLink(link))Qt.openUrlExternally(link)")
      say(token, "opens only a link that openableLink allows");
    if (token.text === "append" && member && !APPENDED.has(text(i - 2))) say(token, "is known on the transcript's model only");
    if (token.text === "assign" && !(joined(i - 2, i + 3) === "Object.assign({}")) say(token, "may only fill a new object");
    if (token.text === "agentText" && !(joined(i - 2, i) === "id:agentText" || joined(i, i + 2) === "agentText.contentHeight")) say(token, "is written by its binding only");
    if (SHOWN.has(token.text) && SETS.test(text(i + 1) ?? "")) {
      const target = joined(begin(i), i);
      const local = /^(?:var|let|const)$/.test(text(i - 1) ?? "");
      // A plain name in a handler is the property of the item around it.
      const around = frames.findLast((one) => one.type)?.type;
      if (!local && !(member ? text(begin(i) - 1) !== "." && ASSIGNED[file]?.includes(target) : token.text === "text" && around === "TextArea"))
        say(token, `${target} is assigned in script`);
    }
    if (frame?.type && text(i + 1) === ":" && !member && !frame.own.has(token.text) && text(i - 1) !== "?") frame.own.set(token.text, i);
  }
  list.forEach((token, i) => { if (token.text.includes("textFormat") && !fine.has(i)) say(token, "only textFormat: PlainText is allowed, and RichText on the reply"); });
  if (frames.length) all.push(`${file}: braces do not match`);
  return { out: all, replies };
}

test("every item that shows text shows it as typed, except the one reply (#279)", () => {
  let replies = 0;
  const all = [];
  for (const file of FILES) {
    const result = offences(file, readFileSync(join(ROOT, file), "utf8"));
    all.push(...result.out);
    replies += result.replies;
  }
  assert.deepEqual(all, []);
  assert.equal(replies, 1, "the reply is the one RichText item, bound to root.richText(turn.body)");
  assert.match(readFileSync(join(ROOT, "Conversation.qml"), "utf8"),
    /\n  function richText\(text\) \{\n    return TextFormat\.richText\(text, root\.imageRoot\)\n  \}\n/);
});

test("the check sees what it is meant to see", () => {
  const CONTROLS = "import QtQuick\nimport QtQuick.Controls\n";
  const count = (qml, file = "X.qml") => offences(file, qml).out.length;
  const bad = (qml, file) => assert.ok(count(qml, file) > 0, `passed: ${qml}`);
  const good = (qml, file) => assert.deepEqual(offences(file ?? "X.qml", qml).out, [], qml);

  good("Text {\n  text: model.title\n  textFormat: Text.PlainText\n}");
  good('Text { textFormat: Text.PlainText; text: "a // b" + c }');
  good("TextEdit { text: a }\nTextArea { text: a; Keys.onPressed: function(event) { text = text.slice(1) } }");
  good('component Pill: Rectangle { property string label }\nPill { label: a }');
  good('import QtQuick.Controls\nimport qs.Ui\nButton { text: model.label; tooltipText: a }');
  good('TextArea { placeholderText: "Ask" }');
  good('Item { property var a: /[/"]/.test(b) ? 1 / 2 : (c) / 2; Component.onCompleted: { var next = {}; next[a] = b } }');

  // A format that is missing, another one, or one that is only a comment, a string or a child's.
  for (const own of ["text: a", 'text: "fixed"', "textFormat: Text.StyledText; text: a", "textFormat: Text.AutoText", "textFormat: rich ? Text.RichText : Text.PlainText",
    "textFormat: Text.PlainText + 1", "textFormat: Text.PlainText\n && rich ? Text.RichText : 0", "// textFormat: Text.PlainText\n text: a", 'text: "textFormat: Text.PlainText"', "Rectangle { Text { textFormat: Text.PlainText } }",
    "property var u: ({ textFormat: Text.PlainText })"]) bad(`Text { ${own} }`);
  bad("Text on x { text: a }");
  bad("Text\n{ text: a }");
  bad("component Pill: Text { text: a }");
  bad("Item { property string u: `http://x`; Text { text: a } }");
  bad("TextEdit { textFormat: TextEdit.MarkdownText; text: a }");
  const reply = (text) => `TextEdit { id: agentText\n textFormat: TextEdit.RichText\n text: ${text}\n }`;
  good(reply("root.richText(turn.body)"), "Conversation.qml");
  bad(reply("root.richText(turn.body)"));
  bad(reply("turn.body"), "Conversation.qml");
  bad(reply("root.richText(turn.body) + a"), "Conversation.qml");

  // Another type, or a known one under another name.
  for (const item of ["Label { text: a }", "ToolTip { text: a }", "GroupBox { title: a }", "Dialog { title: a }", "Menu { title: a }", "MenuItem { text: a }", "CheckBox { text: a }",
    "SwipeDelegate { text: a }", "Button { action: Action { text: a } }", "TextField { text: a }", "Item { ToolTip.text: a }", "Item { MouseArea { onEntered: ToolTip.show(a) } }",
    "Binding { target: b; value: a }", "Binding on text { value: a }", "PropertyChanges { target: b }", "Commons.Label { text: a }", "ComboBox { model: rows }", 'ComboBox { model: ["a"] }',
    "TextArea { placeholderText: a }", 'TextArea { placeholderText: "<b>" }', 'Loader { source: "http://a.example/x.qml" }', "Loader { source: a }"]) bad(CONTROLS + "import qs.Ui\n" + item);
  for (const line of ["import QtQuick.Controls as C", "import QtQuick as Q", "import QtQuick.Controls.Basic", "import qs.Ui as Ui", 'import "other"', "import QtQuick.Controls 2.15"]) bad(`${line}\nItem { }`);
  bad("import QtQuick as Q\nQ.Text { text: a; textFormat: Q.Text.PlainText }");
  bad(CONTROLS + "Button { text: a }");
  bad("import qs.Ui\n" + CONTROLS + "Button { text: a }");
  bad(CONTROLS + "import qs.Ui as Ui\nButton { text: a }");
  bad(CONTROLS + "import qs.Ui\nimport QtQuick.Controls.Basic\nButton { text: a }");

  // Assignments in script.
  for (const script of ["b.text = a", 'b["text"] = a', "b[k] = a", "b.c[k] = a", "b.text += a", "b.textFormat = Text.RichText", "b.textFormat = 2", "({ text: b.text } = a)", "[b.text] = a",
    "for (b.text of [a]) ;", "for (b.text in a) ;", "for (text of [a]) ;", "for (b[k] of [a]) ;", 'for (this["text" + "Format"] of [4]) ;', "for ({ a: b.text } of [a]) ;", "for ((b.text) of [a]) ;",
    "(b.text) = a", "b.source++", "b[k]++", "++b[k]", "++b.text", "++(b.text)", "(b.text)++", "b.model = a", "b.placeholderText = a", "b.insert(0, a)", "b.append(a)", "agentText.text = a", "f().prompt.text = a", "Object.assign(b, { text: a })", "Qt.createQmlObject(a, b)", 'Qt.createComponent("x.qml")'])
    bad(`Item { Component.onCompleted: { ${script} } }`, "Conversation.qml");
  bad("Item { function f() { text = a } }");
  bad('Loader { id: l; Component.onCompleted: { for (l.source of ["http://x/a.qml"]) ; } }');
  good("Item { function f() { for (var text of a) b++; for (const k in a) ++b.count; if (k in a) c-- } }");

  // What a click may open (#42).
  const click = (script) => `TextEdit { onLinkActivated: function(link) { ${script} } }`;
  good(click("if (TextFormat.openableLink(link)) Qt.openUrlExternally(link)\n else a = b"));
  for (const script of ["Qt.openUrlExternally(link)", "if (true) Qt.openUrlExternally(link)", "if (!TextFormat.openableLink(link)) Qt.openUrlExternally(link)",
    "if (TextFormat.openableLink(link)) a = b\n Qt.openUrlExternally(link)", "if (TextFormat.openableLink(link)) Qt.openUrlExternally(link + a)", "var open = Qt.openUrlExternally"]) bad(click(script));
  bad('PropertyAction { target: b; property: "text"; value: a }');
  bad("Item { property alias t: agentText.text }", "Conversation.qml");
  bad("T\\u0065xt { text: a }");
});
