// Fake Omarchy agent launchers for tests (#249). Tests never run the real
// omarchy-agent-* tools: these stand-ins log what they were given and answer
// with canned output.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A 1x1 transparent PNG.
export const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export const STDERR_SENTINEL = "FAKE-OMARCHY-STDERR-SENTINEL";

const script = (refuse) => `
const fs = require("node:fs");
const path = require("node:path");
const exe = process.argv[1];
const argv = process.argv.slice(2);
const LOG = process.env.NIXI_FAKE_OMARCHY_LOG;
// Event lines carry "event"; run lines do not.
const note = event => { if (LOG) fs.appendFileSync(LOG, JSON.stringify({ event, pid: process.pid, verb: argv[0] ?? null }) + "\\n"); };
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
if (LOG)
  fs.appendFileSync(LOG, JSON.stringify({ exe, argv, stdin, OMARCHY_PATH: process.env.OMARCHY_PATH ?? null, pid: process.pid,
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? null, HYPRLAND_INSTANCE_SIGNATURE: process.env.HYPRLAND_INSTANCE_SIGNATURE ?? null,
    envNames: Object.keys(process.env).sort() }) + "\\n");
if (${JSON.stringify(refuse)}) {
  process.stderr.write(${JSON.stringify(STDERR_SENTINEL)} + " " + "x".repeat(20 * 1024));
  process.exit(1);
}
// #251: SIGINT is the release signal. Every SIGINT logs "sigint"; the first logs "released" and exits 130, after
// NIXI_FAKE_OMARCHY_SLOW_INT_MS when set, so a second SIGINT in that window shows. IGNORE_INT=1 ignores it.
let released = false;
const slow = Number(process.env.NIXI_FAKE_OMARCHY_SLOW_INT_MS || 0);
process.on("SIGINT", () => {
  note("sigint");
  if (process.env.NIXI_FAKE_OMARCHY_IGNORE_INT === "1" || released) return;
  released = true;
  note("released");
  if (slow) setTimeout(() => process.exit(130), slow); else process.exit(130);
});
note("ready");
// #195: NIXI_FAKE_OMARCHY_SLEEP_<VERB>_MS and NIXI_FAKE_OMARCHY_FAIL_<VERB> act on one verb only (SHOW, HIDE, ...).
const VERB = String(argv[0] ?? "").toUpperCase();
const sleepMs = process.env["NIXI_FAKE_OMARCHY_SLEEP_" + VERB + "_MS"] || process.env.NIXI_FAKE_OMARCHY_SLEEP_MS;
// NIXI_FAKE_OMARCHY_HOLD_<VERB>_MS: a grandchild keeps stdout open that long, so the launcher's end is reported late
// even after a SIGKILL (the runner waits for its output to close): a hide slower than any cap.
const holdMs = Number(process.env["NIXI_FAKE_OMARCHY_HOLD_" + VERB + "_MS"] || 0);
if (holdMs) require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, " + holdMs + ")"],
  { stdio: ["ignore", "inherit", "ignore"] }).unref();
const out = argv.find((a) => a.startsWith("--out="));
if (out) fs.writeFileSync(out.slice("--out=".length), Buffer.from(${JSON.stringify(TINY_PNG)}, "base64"));
// #195: NIXI_FAKE_OMARCHY_OUT_<VERB> names a file holding a JSON list of outputs: each run prints the first and keeps
// the rest (the last one repeats), so a test can change a window's title between two reads.
const outFile = process.env["NIXI_FAKE_OMARCHY_OUT_" + VERB];
const canned = () => {
  const list = JSON.parse(fs.readFileSync(outFile, "utf8"));
  if (list.length > 1) fs.writeFileSync(outFile, JSON.stringify(list.slice(1)));
  return typeof list[0] === "string" ? list[0] : JSON.stringify(list[0]);
};
const finish = () => { process.stdout.write((outFile ? canned() : JSON.stringify({ ok: true, verb: argv[0] ?? null })) + "\\n"); };
if (path.basename(exe) === "omarchy-agent-browser" && argv[0] === "quit") {
  note("quit");
  const mode = process.env.NIXI_FAKE_OMARCHY_QUIT;
  if (mode === "fail") { process.stderr.write("quit failed"); process.exit(1); }
  if (mode === "hang") setInterval(() => {}, 1 << 30);
  else finish();
} else if (process.env.NIXI_FAKE_OMARCHY_SPEW_BYTES) {
  // Review F4: more output than the runner keeps, then a long wait, so the overflow stop shows.
  note("start");
  process.stdout.write("x".repeat(Number(process.env.NIXI_FAKE_OMARCHY_SPEW_BYTES)));
  setInterval(() => {}, 1 << 30);
} else if (process.env["NIXI_FAKE_OMARCHY_FAIL_" + VERB] === "1") {
  // #195: one verb fails (exit 1), e.g. a show that cannot run.
  note("failed");
  process.exit(1);
} else if (sleepMs) {
  // A slow call: an interruptible sleep, so the SIGINT handler can run.
  note("start");
  setTimeout(() => { note("landed"); finish(); }, Number(sleepMs));
} else finish();
`;

// Writes <dir>/share/omarchy/bin/omarchy-agent-{computer,browser} and returns
// <dir>/share/omarchy, the value NIXI_OMARCHY_AGENT_PATH takes.
export function makeFakeOmarchy(dir, { refuse = false } = {}) {
  const bin = join(dir, "share/omarchy/bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["omarchy-agent-computer", "omarchy-agent-browser"]) {
    const file = join(bin, name);
    writeFileSync(file, `#!${process.execPath}\n${script(refuse)}`);
    chmodSync(file, 0o755);
  }
  return join(dir, "share/omarchy");
}
