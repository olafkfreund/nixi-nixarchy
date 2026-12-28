#!/usr/bin/env node
// How many commands need a click with the rules of this checkout (#283)? Reads commands as JSON lines (a text or a list
// of words) from standard input and prints counts only, because past commands can hold private text.
//   node tools/count-command-cards.mjs --against <older send-policy.js> [--differences <private file>] < commands.jsonl
// --against: count what changed. --differences: also write the commands behind the counts, to a new file only you can read.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { isClickOnly, isUnread } from "../bridge/send-policy.js";
import { readCommand } from "../bridge/command-programs.js";

const { values } = parseArgs({ options: { against: { type: "string" }, differences: { type: "string" } } });
const older = values.against ? await import(pathToFileURL(resolve(values.against))) : null;
const input = readFileSync(0, "utf8");
const commands = input.split("\n").filter(Boolean).map((line) => JSON.parse(line));
const found = [];
const note = (kind, command) => found.push({ kind, command });

let slowest = 0;
for (const command of commands) {
  const call = { rawInput: { command } };
  const start = performance.now();
  const now = isClickOnly(call);
  slowest = Math.max(slowest, performance.now() - start);
  if (!older) { if (isUnread(call)) note(`unread: ${readCommand(command).unread.join(", ")}`, command); continue; }
  const before = older.isClickOnly(call);
  if (now && !before) note(`extra: ${isUnread(call) ? readCommand(command).unread.join(", ") : "a known name, filled in"}`, command);
  if (before && !now) note("lost its click", command);
}

// The names shfmt sees, which must all be among ours. We find more: behind sudo, in sh -c '…', from variables.
const plainName = (word) => {
  const text = word.Parts.map((part) => (part.Type === "Lit" ? part.Value.replace(/\\(.)/gs, "$1") : part.Type === "SglQuoted" && !part.Dollar ? part.Value : null));
  return text.includes(null) ? null : text.join("").replace(/^.*\//s, "");
};
function names(node, list = []) {
  if (!node || typeof node !== "object") return list;
  if (node.Type === "CallExpr" && node.Args?.length) { const name = plainName(node.Args[0]); if (name !== null) list.push(name); }
  for (const child of Object.values(node)) names(child, list);
  return list;
}
const run = promisify(execFile);
async function compare(command) {
  let tree;
  try {
    const child = run("shfmt", ["--to-json", "-ln", "bash"], { maxBuffer: 1 << 28 });
    child.child.stdin.on("error", () => {});
    child.child.stdin.end(command);
    tree = JSON.parse((await child).stdout);
  } catch (error) {
    if (error.code === "ENOENT") throw error;
    if (!readCommand(command).unread.includes("syntax error")) note("shfmt: only shfmt sees a syntax error", command);
    return;
  }
  const { unread, programs } = readCommand(command);
  if (unread.includes("syntax error")) return note("shfmt: only we see a syntax error", command);
  if (unread.includes("too long")) return;
  const ours = [...programs];
  for (const name of names(tree)) {
    const at = ours.indexOf(name);
    if (at < 0) return note("shfmt: a program we do not name", command);
    ours.splice(at, 1);
  }
}
const texts = commands.filter((command) => typeof command === "string");
let next = 0;
await Promise.all(Array.from({ length: 16 }, async () => { while (next < texts.length) await compare(texts[next++]); }));

console.log(`commands: ${commands.length}, sha256 ${createHash("sha256").update(input).digest("hex").slice(0, 16)}`);
const counts = Map.groupBy(found, ({ kind }) => kind);
for (const [kind, list] of [...counts].sort((a, b) => b[1].length - a[1].length)) console.log(`${String(list.length).padStart(6)}  ${kind}`);
const extra = found.filter(({ kind }) => /^(?:extra|unread):/.test(kind)).length;
console.log(`cards: ${extra} ${older ? "extra" : "unread"} (${(100 * extra / commands.length).toFixed(2)}%), slowest decision ${slowest.toFixed(1)} ms`);
if (values.differences) writeFileSync(values.differences, found.map((entry) => JSON.stringify(entry)).join("\n"), { mode: 0o600, flag: "wx" });
