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
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
if (process.env.NIXI_FAKE_OMARCHY_LOG)
  fs.appendFileSync(process.env.NIXI_FAKE_OMARCHY_LOG,
    JSON.stringify({ exe, argv, stdin, OMARCHY_PATH: process.env.OMARCHY_PATH ?? null, pid: process.pid }) + "\\n");
if (${JSON.stringify(refuse)}) {
  process.stderr.write(${JSON.stringify(STDERR_SENTINEL)} + " " + "x".repeat(20 * 1024));
  process.exit(1);
}
if (path.basename(exe) === "omarchy-agent-browser" && argv[0] === "screenshot") {
  const out = argv.find((a) => a.startsWith("--out="));
  if (out) fs.writeFileSync(out.slice("--out=".length), Buffer.from(${JSON.stringify(TINY_PNG)}, "base64"));
}
// A slow call, for cancellation tests (after any screenshot is written).
if (process.env.NIXI_FAKE_OMARCHY_SLEEP_MS)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.NIXI_FAKE_OMARCHY_SLEEP_MS));
process.stdout.write(JSON.stringify({ ok: true, verb: argv[0] ?? null }) + "\\n");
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
