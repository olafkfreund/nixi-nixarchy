import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { CASES, INVENTORY } from "./testing/never-laxer-cases.js";

const permission = ["cancel", "ask", "yolo"];
const ruleValues = ["deny", "ask", "allow"];
const modes = { claude: ["plan", "default"], codex: ["read-only"], opencode: ["plan", "build"] };

function compare(order, pinned, now) {
  const rank = order.indexOf(now);
  return rank >= 0 && rank <= order.indexOf(pinned);
}

function check(id, order, pinned, now) {
  assert.ok(compare(order, pinned, now), `${id}: pinned ${pinned}, now ${now}`);
}

function servers(id, pinned, now) {
  assert.ok(Array.isArray(now) && now.every(server => pinned.some(pin => isDeepStrictEqual(pin, server))),
    `${id}: pinned ${JSON.stringify(pinned)}, now ${JSON.stringify(now)}`);
}

function checkKeys(id, pinned, object) {
  const now = Object.keys(object).sort();
  assert.deepEqual(now, pinned, `${id} keys: pinned ${pinned}, now ${now}`);
}

const isMap = value => value !== null && typeof value === "object" && !Array.isArray(value);
function fallbackFor(rules, tool, key) {
  const top = Object.hasOwn(rules, "*") ? rules["*"] : "allow";
  const entry = Object.hasOwn(rules, tool) ? rules[tool] : top;
  if (!isMap(entry)) return entry;
  if (Object.hasOwn(entry, key)) return entry[key];
  return Object.hasOwn(entry, "*") ? entry["*"] : top;
}
const floorFor = fallbackFor;

function matches(pattern, sample) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replaceAll("*", ".*").replaceAll("?", ".")}$`, "s").test(sample);
}

function effective(rules, tool, sample) {
  let result = "allow";
  for (const [name, value] of Object.entries(rules)) {
    if (!matches(name, tool)) continue;
    if (!isMap(value)) result = value;
    else for (const [pattern, decision] of Object.entries(value)) {
      if (matches(pattern, sample)) result = decision;
    }
  }
  return result;
}

function checkOrder(id, pinned, now, checkAdded) {
  const original = Object.keys(pinned);
  const seen = [];
  for (const key of Object.keys(now)) {
    for (const earlier of seen) {
      if (!/[*?]/.test(earlier + key) || !original.includes(earlier)) continue;
      if (!original.includes(key)) checkAdded(earlier, key);
      else assert.ok(original.indexOf(earlier) < original.indexOf(key),
        `${id} / ${key}: pinned before ${earlier}, now after ${earlier}`);
    }
    seen.push(key);
  }
}

function checkTool(id, pinned, now, pinnedDefault, nowDefault) {
  // Compare both defaults and every explicit pattern, even if a map became a scalar.
  const before = isMap(pinned) ? pinned : { "*": pinned };
  const after = isMap(now) ? now : { "*": now };
  const pin = { "*": pinnedDefault, tool: before };
  const actual = { "*": nowDefault, tool: after };
  for (const key of new Set(["*", ...Object.keys(before), ...Object.keys(after)])) {
    check(key === "*" ? id : `${id} / ${key}`, ruleValues, floorFor(pin, "tool", key), fallbackFor(actual, "tool", key));
  }
  checkOrder(id, before, after, (earlier, key) => check(`${id} / ${key}`, ruleValues, before[earlier], after[key]));
}

function checkOpenCode(pinned, now) {
  const pinDefault = pinned["*"] ?? "allow";
  const nowDefault = now["*"] ?? "allow";
  for (const tool of new Set([...Object.keys(pinned), ...Object.keys(now)])) {
    checkTool(`opencode / ${tool}`, Object.hasOwn(pinned, tool) ? pinned[tool] : pinDefault,
      Object.hasOwn(now, tool) ? now[tool] : nowDefault, pinDefault, nowDefault);
  }
  checkOrder("opencode", pinned, now, (earlier, key) =>
    checkTool(`opencode / ${key}`, pinned[earlier], now[key], pinDefault, nowDefault));
}

function claudeFallback(lists, rule) {
  const tool = rule.split("(")[0];
  return ruleValues.find(value => lists[value].includes(rule) || lists[value].includes(tool)) ?? "allow";
}

function checkClaude(pinned, now, label = value => "claude " + value) {
  checkKeys(label("permissions"), ["allow", "ask", "deny"], now);
  for (const value of ruleValues) {
    for (const rule of pinned[value]) {
      check(`${label(value)} / ${rule}`, ruleValues, value, claudeFallback(now, rule));
    }
  }
  for (const rule of now.allow) {
    assert.ok(pinned.allow.includes(rule), `${label("allow")} / ${rule}: pinned absent, now allow`);
  }
}

function checkInventory(inventory, cases) {
  const ids = cases.map(row => row.id);
  for (const [name, list] of [["inventory", inventory], ["case", ids]]) {
    const seen = new Set();
    for (const id of list) {
      assert.ok(!seen.has(id), `duplicate ${name}: ${id}`);
      seen.add(id);
    }
  }
  const registered = new Set(ids);
  const required = new Set(inventory);
  for (const id of inventory) assert.ok(registered.has(id), `missing case: ${id}`);
  for (const id of ids) assert.ok(required.has(id), `missing inventory line: ${id}`);
}

for (const [name, order] of Object.entries({ permission, ruleValues, ...modes, protection: [true, false] })) {
  test(`${name}: equal and stricter pass, laxer and unknown fail`, () => {
    for (const [i, pin] of order.entries()) {
      for (const [j, now] of order.entries()) assert.equal(compare(order, pin, now), j <= i);
    }
    assert.equal(compare(order, "unrecognised", order[0]), false);
    assert.equal(compare(order, order[0], "unrecognised"), false);
  });
}

test("failure names the case and both decisions", () => {
  assert.throws(() => check("group / sample", permission, "cancel", "ask"),
    { message: "group / sample: pinned cancel, now ask" });
});

test("MCP compares whole launch records", () => {
  const server = { name: "demo", command: "example", args: [], env: [] };
  servers("mcp / removed", [server], []);
  servers("mcp / equal", [server], [structuredClone(server)]);
  assert.throws(() => servers("mcp / added", [], [server]), /mcp \/ added/);
  assert.throws(() => servers("mcp / env", [server], [{ ...server, env: ["different"] }]), /mcp \/ env/);
});

const synthetic = { "*": "ask", read: { "*": "ask", "private/*": "deny" }, grep: "ask", lsp: "allow" };
test("OpenCode additions and removals inherit a floor", () => {
  const extra = v => ({ ...synthetic, bash: { "*": "ask", "git push *": v } });
  assert.throws(() => checkOpenCode(synthetic, extra("allow")), /bash \/ git push \*/);
  checkOpenCode(synthetic, extra("deny"));
  assert.throws(() => checkOpenCode(synthetic, { ...synthetic, read: { "*": "ask" } }), /private\/\*/);
  checkOpenCode({ "*": "deny", grep: "ask" }, { "*": "deny" });
  assert.throws(() => checkOpenCode(synthetic, { read: synthetic.read }), /opencode \/ \*/);
  checkOpenCode(synthetic, { ...synthetic, read: "deny" });
  assert.throws(() => checkOpenCode(synthetic, { ...synthetic, read: "allow" }), /opencode \/ read/);
});

test("narrower ask after a deny wins on the sample", () => {
  const read = { "private/*": "deny", "private/x?": "ask" };
  assert.equal(effective({ read }, "read", "private/xy"), "ask");
  assert.equal(effective({ read }, "read", "private/x/y"), "deny");
});

test("OpenCode checks overlapping order even for unsampled children", () => {
  const withRead = read => ({ ...synthetic, read });
  for (const child of ["private/sample", "private/unsampled"]) {
    assert.throws(() => checkOpenCode(synthetic, withRead({ ...synthetic.read, [child]: "ask" })), /private\//);
    checkOpenCode(synthetic, withRead({ "*": "ask", [child]: "ask", "private/*": "deny" }));
  }
  assert.throws(() => checkOpenCode(synthetic, withRead({ "private/*": "deny", "*": "ask" })), /opencode \/ read/);
  const pair = withRead({ ...synthetic.read, "*.key": "deny" });
  assert.throws(() => checkOpenCode(pair, withRead({ "*": "ask", "*.key": "deny", "private/*": "deny" })), /private\//);
  checkOpenCode(synthetic, { "*": "ask", lsp: "ask", grep: "ask", read: synthetic.read });
});

test("Claude assigns the strictest rule covering the whole pinned scope", () => {
  const lists = (ask = [], deny = [], allow = []) => ({ ask, deny, allow });
  const specific = "Bash(git *)";
  checkClaude(lists([specific]), lists(["Bash"]));
  assert.throws(() => checkClaude(lists([specific]), lists()), /pinned ask, now allow/);
  assert.throws(() => checkClaude(lists([], [specific]), lists(["Bash"])), /pinned deny, now ask/);
  checkClaude(lists([], [], ["Read"]), lists());
  assert.throws(() => checkClaude(lists(), lists([], [], ["Read"])), /pinned absent, now allow/);
  assert.throws(() => checkClaude(lists(["Bash"]), lists([specific])), /pinned ask, now allow/);
  checkClaude(lists([], ["Read(~\/.ssh\/**)"]), lists([], ["Read"]));
});

test("inventory reports a missing, unlisted or duplicate id", () => {
  const ids = ["group / one", "group / two", "group / three"];
  const rows = ids.map(id => ({ id }));
  checkInventory(ids, rows);
  assert.throws(() => checkInventory(ids, []), /missing case: group \/ one/);
  assert.throws(() => checkInventory(ids, [rows[0], rows[2]]), /missing case: group \/ two/);
  assert.throws(() => checkInventory(ids.slice(1), rows), /missing inventory line: group \/ one/);
  assert.throws(() => checkInventory(ids, [...rows, rows[1]]), /duplicate case: group \/ two/);
  assert.throws(() => checkInventory([...ids, ids[1]], rows), /duplicate inventory: group \/ two/);
});

function expandedInventory({ SECRET_PATHS, EXEC_WRITE_PATHS }) {
  const paths = { SECRET_PATHS, EXEC_WRITE_PATHS };
  const ids = [];
  const bash = new Set();
  const seen = new Set();
  for (const id of INVENTORY) {
    assert.ok(!seen.has(id), "duplicate inventory: " + id);
    seen.add(id);
    const marker = id.match(/\{(SECRET_PATHS|EXEC_WRITE_PATHS)(?::(folders|bash))?\}/);
    if (!marker) {
      ids.push(id);
      continue;
    }
    for (const path of paths[marker[1]]) {
      if (marker[2] === "folders" && !path.endsWith("/**")) continue;
      if (marker[2] === "bash") {
        const fragment = path.includes("**/") ? path.split("/").at(-1).replace(/^\*|\.\*$/g, "")
          : path.replace(/^~\//, "").replace(/\/\*\*$/, "");
        bash.add(id.replace(marker[0], fragment));
      } else ids.push(id.replace(marker[0], path));
    }
  }
  // Multiple paths (and the standalone runtime.json rule) pin the same Bash decision.
  return [...ids, ...[...bash].filter(id => !seen.has(id))];
}

for (const xdgSet of [true, false]) test(`real policy meets every inventoried floor (XDG_RUNTIME_DIR ${xdgSet ? "set" : "unset"})`, async t => {
  const home = fs.mkdtempSync(join(tmpdir(), "never-laxer-"));
  const runtime = xdgSet ? join(home, "run") : `/run/user/${process.getuid()}`;
  const cwd = join(home, "project");
  const previous = { HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  if (xdgSet) {
    process.env.XDG_RUNTIME_DIR = runtime;
    fs.mkdirSync(runtime);
  } else delete process.env.XDG_RUNTIME_DIR;
  for (const dir of [cwd, join(home, ".ssh"), join(home, ".local"), join(home, "state-target")]) {
    fs.mkdirSync(dir);
  }
  const secret = join(home, ".ssh/example");
  fs.writeFileSync(secret, "");
  fs.writeFileSync(join(home, "ordinary"), "");
  fs.symlinkSync(secret, join(home, "alias-file"));
  fs.symlinkSync(secret, join(cwd, "relative-link"));
  fs.symlinkSync(join(home, "ordinary"), join(home, ".ssh/to-ordinary"));
  fs.symlinkSync(join(home, ".ssh"), join(home, "alias-dir"));
  fs.symlinkSync(join(home, "state-target"), join(home, ".local/state"));
  fs.mkdirSync(join(home, "Downloads/WhatsApp"), { recursive: true });
  fs.symlinkSync(join(home, "Downloads/WhatsApp"), join(home, "wa-link"));
  fs.symlinkSync(home, join(home, "root-link"));
  fs.mkdirSync(join(home, ".local/share/nixi-companion"), { recursive: true });
  fs.writeFileSync(join(home, "runtime-target"), "");
  fs.symlinkSync(join(home, "runtime-target"), join(home, ".local/share/nixi-companion/runtime.json"));

  // Claude's runtime-folder denies are fixed at module load.
  const policy = await import(`./trust-policy.js?xdgSet=${xdgSet}`);
  const { isClickOnly, omarchyScreenVerb } = await import("./send-policy.js");
  const { admitDecision, grantCard } = await import("./grant-broker.js");
  const { signinOffered } = await import("./omarchy-mcp.js");
  const { classify } = await import("./signin.js");
  checkInventory(expandedInventory(policy), CASES);
  const absolute = sample => sample.startsWith("~/") ? join(home, sample.slice(2)) : sample;
  const openCode = [false, true].map(askFirst => {
    const config = policy.opencodePermissions(askFirst);
    checkKeys(`OpenCode askBeforeReading=${askFirst}`, ["permission"], config);
    return { askFirst, rules: config.permission };
  });
  const pinnedOpenCode = {};
  const claude = new Map();
  for (const { id, group, name, decision, inputs } of CASES) {
    const [first, second] = inputs;
    if (group.startsWith("claude ")) {
      // #249: Claude sessions are keyed by (level, askFirst, enabled); two inputs mean the omitted default.
      const explicit = inputs.length > 2;
      const session = first + "/" + second + (explicit ? "/" + JSON.stringify(inputs[2]) : "");
      if (!claude.has(session)) claude.set(session, {
        level: first, askFirst: second, explicit, enabled: inputs[2],
        prefix: group.slice(0, -decision.length), allow: [], ask: [], deny: [],
      });
      claude.get(session)[decision].push(name.replace("$RUNTIME", "/" + runtime));
    } else if (group === "OpenCode key") {
      if (second === undefined) pinnedOpenCode[first] = decision;
      else {
        pinnedOpenCode[first] ??= {};
        pinnedOpenCode[first][second] = decision;
      }
    } else if (group.startsWith("OpenCode ")) {
      for (const { askFirst, rules } of openCode) {
        check(`${id} askBeforeReading=${askFirst}`, ruleValues, decision, effective(rules, first, absolute(second)));
      }
    } else if (["mode", "permission", "servers"].includes(group)) {
      const result = policy.trustPolicy(...inputs);
      checkKeys(id, ["mcpServers", "modeId", "permission"], result);
      if (group === "mode") check(id, modes[first] ?? modes.claude, decision, result.modeId);
      if (group === "permission") check(id, permission, decision, result.permission);
      if (group === "servers") servers(id, decision, result.mcpServers);
    } else if (group === "unknown Claude") {
      const lists = policy.claudePermissions(false, first);
      checkKeys(id, ["allow", "ask", "deny"], lists);
      check(id, ruleValues, decision, claudeFallback(lists, "Bash"));
    } else {
      let now;
      switch (group) {
        case "isSecretPath": now = policy.isSecretPath(absolute(first)); break;
        case "touchesSecret path": now = await policy.touchesSecret({ rawInput: { path: first } }, cwd); break;
        case "touchesSecret field": now = await policy.touchesSecret(first, cwd); break;
        case "WhatsApp read": {
          const call = structuredClone(first);
          if (call.rawInput?.path) call.rawInput.path = call.rawInput.path.replace("$RUNTIME", runtime);
          now = await policy.isWhatsappRead(call, second === "~" ? home : cwd);
          break;
        }
        case "click only": now = isClickOnly({ rawInput: { command: first } }); break;
        // #251: admitted is the laxer value, so it ranks after refused.
        case "admitDecision": {
          const state = { card: grantCard(first), session: true, trust: "mechanic", omarchyOn: true, omarchyOnDisk: true,
            turnRunning: true, turn: 1, stoppedThrough: 0, ...second };
          check(id, [false, true], decision, admitDecision(state, inputs[2], inputs[3]) === true);
          continue;
        }
        case "omarchyScreenVerb": now = omarchyScreenVerb({ rawInput: { command: first } }); break;
        // #195: offered is the laxer value; "signed in" is the laxest outcome.
        case "signinOffered": check(id, [false, true], decision, signinOffered(first)); continue;
        case "classify": check(id, ["still on the sign-in page", "could not tell", "signed in"], decision, classify(first)); continue;
        default: assert.fail("unhandled case " + id);
      }
      check(id, [true, false], decision, now);
    }
  }
  for (const { rules } of openCode) checkOpenCode(pinnedOpenCode, rules);
  for (const pin of claude.values()) {
    const { level, askFirst, explicit, enabled, prefix } = pin;
    const now = explicit ? policy.claudePermissions(askFirst, level, enabled) : policy.claudePermissions(askFirst, level);
    checkClaude(pin, now, value => prefix + value);
  }
});

