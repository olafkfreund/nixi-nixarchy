// #195: reds by substitution, never by removing a line. copyWith copies a bridge module into a temp dir, points its
// relative imports back at the real files, and replaces `from` by `to` on the line carrying `mark` (the nth such
// line). It throws unless exactly one `from` sits on exactly that line. The test then builds real objects from it.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bridge = join(dirname(fileURLToPath(import.meta.url)), "..");

// also: more [mark, from, to, nth] substitutions in the same copy, for a guard another guard masks. load: false
// returns the copy's path instead of importing it (bridge.js runs as a process, so a test spawns the copy).
export async function copyWith(t, file, mark, from, to, { nth = 1, also = [], load = true } = {}) {
  const lines = readFileSync(join(bridge, file), "utf8").split("\n");
  for (const [m, f, r, n = 1] of [[mark, from, to, nth], ...also]) {
    const whole = new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])"); // guard:pause is not guard:pause-early
    const marked = lines.map((line, index) => (whole.test(line) ? index : -1)).filter(index => index >= 0);
    assert.ok(marked.length >= n, `${file}: fewer than ${n} lines carry ${m}`);
    const at = marked[n - 1];
    assert.equal(lines[at].split(f).length, 2, `${file}: "${f}" must occur exactly once on the ${m} line`);
    lines[at] = lines[at].replace(f, r);
  }
  const copy = lines.join("\n")
    .replace(/from "\.\/([^"]+)"/g, (_, name) => `from "${pathToFileURL(join(bridge, name)).href}"`)
    .replace(/new URL\("\.\/([^"]+)", import\.meta\.url\)/g, (_, name) => `new URL(${JSON.stringify(pathToFileURL(join(bridge, name)).href)})`);
  assert.ok(!copy.includes('from "./'), "the copy still has a relative import");
  const dir = mkdtempSync(join(tmpdir(), "nixi-copy-with-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Bare package imports resolve from the copy's own folder: point it at the bridge's packages.
  if (existsSync(join(bridge, "node_modules"))) symlinkSync(join(bridge, "node_modules"), join(dir, "node_modules"), "dir");
  const path = join(dir, file.replace(/\.js$/, ".mjs"));
  writeFileSync(path, copy);
  return load ? import(pathToFileURL(path).href) : path;
}
