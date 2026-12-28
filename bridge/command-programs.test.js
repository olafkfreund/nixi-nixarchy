import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { HARMLESS, RULED, readCommand } from "./command-programs.js";
import { computed, everyday, hostile, missed } from "./testing/command-cases.js";

const wrong = (cases, unread) => cases.filter(([, command]) => (readCommand(command).unread.length > 0) !== unread)
  .map(([name, command]) => `${name}: ${command} (${readCommand(command).unread})`);

test("a program that cannot be read is unread, of whatever kind and in whatever place (O1, O2)", () => {
  assert.deepEqual(wrong(computed, true), []);
});

test("everyday commands can be read (O4)", () => {
  assert.deepEqual(wrong(everyday.map((command) => ["everyday", command]), false), []);
});

test("what is missed is what SECURITY.md lists: a case that is caught now has to leave the list (O5)", () => {
  assert.deepEqual(wrong(missed, false), []);
});

test("every program is found, wherever it stands", () => {
  const programs = (command) => readCommand(command).programs.sort().join(" ");
  assert.equal(programs("a | b && c || d; e & (f; g) ; { h; }"), "a b c d e f g h");
  assert.equal(programs("a=/opt/x; $a/bin/b; sudo -u me c d; find . -exec e {} +"), "b c e find sudo");
  assert.equal(programs("for i in 1; do a \"$(b)\" <(c); done; f() { d; }; f; bash -c 'e; g'"), "a b bash c d e f g");
  assert.equal(programs("for a in b c; do $a; done"), "b c");
});

test("the text for the rules has the readable values filled in (D6)", () => {
  assert.match(readCommand('a=one; b="two three"; x $a "$b" > ${a}.txt').text, /^x one two three one\.txt$/m);
  assert.match(readCommand("a='sudo -n'; $a ls").text, /^sudo -n ls$/m);
  assert.deepEqual(readCommand("a='sudo -n'; $a ls").programs, ["sudo", "ls"]);
  assert.equal(readCommand("for a in 1 2; do for b in 3 4; do x $a $b; done; done").text, "x 1 3\nx 1 4\nx 2 3\nx 2 4");
  assert.equal(readCommand('for a in 1 2; do x $a "$a.b"; done').text, "x 1 1.b\nx 2 2.b", "the same variable has one value at a time");
  assert.equal(readCommand("ls 'a' \"b\"").text, "", "nothing to fill in, so nothing more for the rules to read");
});

test("a list of words is read as those words (D7)", () => {
  assert.deepEqual(readCommand(["ls", "$(x) `y`; z"]), { unread: [], text: "", programs: ["ls"] });
  assert.deepEqual(readCommand(["bash", "-lc", "ls | cat"]).programs, ["bash", "ls", "cat"]);
  assert.deepEqual(readCommand(["bash", "-lc", "$X a"]).unread, ["computed program name"]);
  assert.deepEqual(readCommand(["two words"]).programs, ["two words"]);
});

test("too long, too deep or not a command is unread, never an exception (D2)", () => {
  assert.deepEqual(readCommand(`ls ${"a".repeat(16384)}`).unread, ["too long"]);
  assert.deepEqual(readCommand(`ls ${"é".repeat(8192)}`).unread, ["too long"], "in bytes");
  assert.deepEqual(readCommand(`ls ${"a".repeat(16000)}`).unread, []);
  let deep = "ls";
  for (let i = 0; i < 12; i++) deep = `sh -c ${JSON.stringify(deep).replace(/\$/g, "\\$")}`;
  assert.deepEqual(readCommand(deep).unread, ["nested too deep"]);
  for (const command of [null, 1, {}, undefined]) assert.equal(readCommand(command).unread.length, 1, String(command));
});

test("every command of Bash itself is named, as harmless or with a rule (D5)", () => {
  const builtins = execFileSync("bash", ["-c", "compgen -b"], { encoding: "utf8" }).trim().split("\n");
  assert.ok(builtins.length > 50);
  assert.deepEqual(builtins.filter((name) => !HARMLESS.has(name) && !RULED.has(name)), []);
});

test("a decision takes bounded time, also on hostile input (O6)", () => {
  for (const [name, command] of Object.entries(hostile)) {
    const start = performance.now();
    readCommand(command);
    assert.ok(performance.now() - start < 2000, `${name}: ${Math.round(performance.now() - start)} ms`);
  }
});
