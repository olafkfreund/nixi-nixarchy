---
status: approved
issue: 283
spec: spec/2026-12-28-283-command-rules.md
tiers:
  1: "standard — a new pinned dependency, checked by the package build"
  2: "heavy — security: decides which commands always need a click"
  3: "heavy — security: the rules, YOLO, always and the audit log follow it"
  4: "standard — a measuring tool that only prints counts"
  5: "light — two documents"
reviewers:
  - codex         # plan review (agent-team default)
  - codex (diff)  # diff review by another provider than the implementer
files:
  - intent/2026-12-28-283-command-rules.md
  - spec/2026-12-28-283-command-rules.md
  - plan/2026-12-28-283-command-rules.md
  - bridge/package.json
  - bridge/package-lock.json
  - nix/package.nix                      # npmDepsHash and the comment on licences
  - bridge/command-programs.js           # new
  - bridge/command-programs.test.js      # new
  - bridge/testing/command-cases.js      # new: the tables
  - bridge/send-policy.js
  - bridge/bridge.js                     # auditSend, and the early allow for OpenCode reads
  - bridge/*.test.js                     # new cases; present ones only where a card is now intended
  - Conversation.qml                     # one line of text
  - tools/test_nixi.py                   # the same line
  - tools/count-command-cards.mjs        # new
  - docs/architecture.md
  - SECURITY.md
dependencies:
  - bridge/package.json                  # unbash 6.0.6
  - bridge/package-lock.json
  - nix/package.nix
---

# Plan: a command whose program cannot be read needs a click

Some commands always need the owner's click, also in YOLO. Nixi finds them by searching the command's text for names, in
a fixed list of readings, and a name that the shell puts together gets past it. Approved decisions, in short; the spec
has the full text:

- D1. `unbash` 6.0.6, pinned, parses the command as Bash. Nothing is run.
- D2. When in doubt, a click: a syntax error, an unknown construct, over 16 KB, nested over 8 deep, any exception.
- D3. Every program is looked at, wherever it stands, also behind a wrapper (`sudo`, `env`, `xargs`, `find -exec` …) and
  in the text of `sh -c` and of a here-document for a shell. An unknown option of a wrapper means a click.
- D4. A name can be read when it is plain text, or comes from a variable or loop that only gets plain text in the same
  command. Of `$dir/name` the last part counts. Any other name is computed: a click.
- D5. Always a click: `eval`; text piped or redirected to a shell; `source`/`.` of anything but a plain file name; `trap`
  and `alias` with a computed value; `sh -c` with a computed value.
  Also the parts of Bash that take text as a command (`mapfile -C`, `complete`, `compgen`, `bind`, `enable -f`, `hash -p`,
  `env -S`, `${x@P}`, and setting `PS4`, `ENV`, `BASH_ENV` or `PROMPT_COMMAND`): a click unless the text is plain and is
  read as a command itself. And the parts that evaluate text as arithmetic or as a variable name (`let`, `declare`,
  `test`, `[`, `[[`, `((`, `unset`, `read`, `printf -v`): a click when a quoted text with a `$(` or a backtick reaches
  them, also through a variable. An ordinary `[ "$x" = y ]` is not affected.
- D6. All rules and readings of today stay and get one more text: the command with the values of D4 filled in.
- D7. A command given as a list of words is read as those words.
- D8. The card says "Click yes or no: this can't be answered by a key". The audit log says `kind: "unread"`.
- D9. The documents name what is still missed, as a closed list of four entries, each with a test that shows it.

Owner's limits: at most 2% of everyday commands get an extra card; script files and code for an interpreter do not count
as unreadable.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 a click when the program cannot be read | table `computed` in `command-programs.test.js` | pre-merge |
| O2 the six disguises and every other computed name get a click | the same table: each kind in each place of D3 | pre-merge |
| O3 what needs a click today still does | all present tests, and step 4 finds no command that lost its click | pre-merge |
| O4 at most 2 in 100 everyday commands get an extra card | step 4, and table `everyday` | pre-merge |
| O5 what is missed is a closed list | D9 in both documents, table `missed` | pre-merge |
| O6 a decision takes bounded time | test of the hostile inputs | pre-merge |

## Steps

1. `bridge/package.json`, `bridge/package-lock.json`, `nix/package.nix`: add `unbash` 6.0.6 with an exact version; new
   `npmDepsHash`; name ISC in the licence comment. → verify by `nix build .#nixi` and an import from the built package
   Deps: none
   Traps: `node_modules` is not in the repository; tests of a worktree need it installed or linked
   Skills: none
2. `bridge/command-programs.js`: `readCommand(command)` takes the text or the list of words and returns
   `{ unread, text, programs }`: `unread` holds the reasons for a click by D2 to D5 (empty: none), `text` is D6's
   reading, `programs` the names it found, for step 4. Tables in `bridge/testing/command-cases.js`: `computed`, `resolved` (gets
   its own rule), `everyday`, `missed`, `hostile`. Tests first. → verify by `node --test bridge/command-programs.test.js`
   Deps: 1
   Traps: the parser recovers from errors, so `ast.errors` must be read; `args` and `redirects` of a node are getters. A
   variable that gets a computed value anywhere in the command, or through `read`, `printf -v`, `mapfile`, `+=` or a
   nameref, counts as computed everywhere. A variable that is set only inside a function, a subshell or one branch can
   also be unset or hold an outer value: then it is computed. The walk must reach every child of every node type; a
   type it does not know is a click, so a new version of the parser cannot open a gap silently. D5's list of builtins is
   checked against `compgen -b` of Bash 5.3: each builtin is named in the module, as harmless or with its rule, and a
   test fails for one that is not.
   Skills: none
3. `bridge/send-policy.js`: `isClickOnly` also asks `readCommand(…).unread`, and each rule gets the filled-in text as its
   last reading. It is made from the original `rawInput.command`, before a rule joins a list of words. `bridge/bridge.js`:
   `auditSend` writes `kind: "unread"` when no other rule matches; an OpenCode request of kind `read` that carries a
   command does not take the early allow for file reads, but goes through the ordinary decision. The line in
   `Conversation.qml` and its assertion in `tools/test_nixi.py`. Tests: YOLO asks, "always" is not offered and an older
   "always" does not answer, the log line, Guide unchanged, and that read request. The "always" test uses one plain command that was remembered before and
   is not chained. A resolved name is asserted at its own rule (`isHerdrWrite` and so on), not only at `isClickOnly`. → verify by all bridge tests and `python3 tools/test_nixi.py`
   Deps: 2
   Traps: `refusable()` counts readings by index, so a new one goes last. `isClickOnly` is asked several times for one
   request: keep the last answer. A present test that now gets a card is changed only when D4 or D5 means it to.
   Skills: none
4. `tools/count-command-cards.mjs`: reads commands as JSON lines from standard input and prints counts only: extra cards
   by cause, commands that lost a click against a given older `send-policy.js`, the slowest decision, and how many
   commands have `programs` that differ from those of `shfmt --to-json`; with `--differences <file>` it writes those for
   private reading. The input is fixed: the shell commands in the session files of this machine with a time from
   2026-12-14 12:00 to 2026-12-28 12:00 UTC. The evidence names their number and a checksum of the list. → verify by its output against O3, O4
   Deps: 3
   Traps: past commands can hold private text. They go to a file only the owner can read, in the scratch folder, deleted
   after the run; never into the repository, a log or a review. A difference with `shfmt` is looked at one by one.
   Skills: none
5. `SECURITY.md` ("Commands that always need a click", "The shell side door") and `docs/architecture.md` (the passage on
   `spellings()` and "Known limits"): D9's list. → verify by reading against table `missed`
   Deps: 3
   Traps: none
   Skills: none

## Tests

- `node --test bridge/*.test.js`, `python3 tools/test_nixi.py`, `nix flake check`: all pass.
- Red first: the `computed` table against the old `isClickOnly`. After that one rule at a time is broken on purpose, and a
  test must fail for each of D2 to D7.
- `hostile`: 18 inputs of 16 KB, each decided within 2 seconds, so a slow test machine does not fail it by chance.

## Rollback

Revert the commit. No stored data changes; log lines of the new kind stay readable.

## Post-merge

None here. The release and the update of the hosts are asked for separately.

## Deviations

- Step 2: found while building, and added to the click rules under D2 and D3: each possible value of a word is tried as an
  option (`for i in -c -x; do bash $i …`), a computed word that could be `find`'s `-exec`, an unquoted computed value
  before the program of `env`, a computed script for a shell, and rarer launchers (`strace`, `unshare`, `script` …) whose
  words must all be readable. Bounds were added for combinations of values, nested wrappers and total work.
- D4, stricter than approved: an unquoted computed folder (`$dir/name`) needs a click, because it can split into words of
  which another one is the program (`codex-diff` F6). `"$dir"/name` and `$HOME/name` still count by their last part. It
  costs about 120 of the 438 extra cards.
- Step 2, after the diff review: variables that Bash or another command changes out of sight, texts that reach a
  calculation, more shells, and the limits for size and nesting; each has a case in table `computed`.
- Step 4: the run is split into eight shares, because starting `shfmt` once per command takes five minutes in one process.

## Evidence

- 1: `nix build .#nixi` → exit 0, `unbash` in the built package's `bridge/node_modules`
- 2: `node --test bridge/command-programs.test.js` → 9 of 9 pass; slowest hostile input 0.5 s
- 2 red: `node -e isClickOnly` of master's `send-policy.js` over the table → a click for 0 of 149 computed and 0 of 10 resolved commands
- 3: `node --test bridge/send-policy.test.js bridge/unread-bridge.test.js` → 40 of 40 pass
- 3 red: `node --test unread-bridge.test.js` with master's `send-policy.js` and `bridge.js` → YOLO card, remembered "always" and OpenCode read tests fail
- 2: `random search, not in the repository: harmless commands run by the real Bash with a marker program as $X` → about 68,000 different commands in five runs, 0 confirmed where the marker ran without a click; the same search finds 17 in 3,138 with commit b66f4cd; `sudo`, `su`, `systemd-run` and `watch` are not in it
- 2: `the same search, every option of env, setsid, nice, timeout, stdbuf, ionice, taskset, chrt, flock, xargs and time, one by one` → 5,630 forms, 0 gaps; it finds 4 with commit e642417
- 2: `the same search for find, for calculations and for names put together from variables` → about 9,000, 28,000 and 19,000 different commands, 0 gaps; earlier versions of the reader had 10, over 300 candidates and 23
- 2: `the same search for texts that Bash runs or calculates with later (PS4, traps, read, printf -v, name references)` → about 36,000 different commands, 0 gaps; commit a4bfeff had 121 candidates in 4,290
- 4: `node tools/count-command-cards.mjs --against <master's send-policy.js>` over 49,278 commands (sha256 e8d9dc4d97c49792…), in eight shares → 438 extra cards (0.89%), 0 lost their click, slowest decision 27.2 ms; every program `shfmt` names is among ours; four syntax disagreements or errors, and `bash -n` agrees with us in all four
- 5: `node --test bridge/command-programs.test.js` → table `missed` has a case for entries 1 to 3 of the list; entry 4 is not visible in a command
- O1: `node --test bridge/command-programs.test.js` → pass
- O2: `node --test bridge/send-policy.test.js` → pass, each resolved name found by its own rule
- O3: `node tools/count-command-cards.mjs` → 0 commands lost their click
- O4: `node tools/count-command-cards.mjs` → 0.89% extra cards, under the 2% limit
- O5: `node --test bridge/command-programs.test.js` → pass, table `missed`
- O6: `node --test bridge/command-programs.test.js` → pass; slowest hostile input about 0.6 s

## Review triage

- codex r1: 6 findings
- codex r1 F1 [blocker] a request that OpenCode labels as a read is allowed before the click rule => fixed (step 3)
- codex r1 F2 [blocker] parts of Bash that take text as a command, such as `mapfile -C`, are not covered => fixed (D5, step 2)
- codex r1 F3 a list of words is joined before the new reading is made => fixed (step 3)
- codex r1 F4 the checks can pass for the wrong reason => fixed (step 3)
- codex r1 F5 the comparison with shfmt needs the program names => fixed (steps 2 and 4)
- codex r1 F6 the commands that are counted are not fixed => fixed (step 4)
- codex-diff r1: 10 findings
- codex-diff r1 F1 [blocker] An OpenCode read with a command skipped the secret-path refusal => fixed (bridge/bridge.js)
- codex-diff r1 F2 [blocker] `declare -u f` changes a later value => fixed (bridge/command-programs.js)
- codex-diff r1 F3 [blocker] The rules saw values paired by position, not every combination => fixed (bridge/command-programs.js)
- codex-diff r1 F4 [blocker] The total size of filled-in values had no limit => fixed (bridge/command-programs.js)
- codex-diff r1 F5 [blocker] A here-document on another descriptor was taken for a shell's input => fixed (bridge/command-programs.js)
- codex-diff r1 F6 [blocker] An unquoted computed folder can split => fixed (bridge/command-programs.js)
- codex-diff r1 F7 The nesting limit did not count shell syntax => fixed (bridge/command-programs.js)
- codex-diff r1 F8 The 16 KB limit counted characters, not bytes => fixed (bridge/command-programs.js)
- codex-diff r1 F9 The differences file could be written over an open one => fixed (tools/count-command-cards.mjs)
- codex-diff r1 F10 The time test allowed 5 seconds, not 2 => fixed (bridge/command-programs.test.js)
- codex-diff r2: 1 finding
- codex-diff r2 F1 [blocker] `printf` with `-v` from a variable changes a value unseen (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r3: 1 finding
- codex-diff r3 F1 [blocker] A name behind a folder that cannot be read was not passed on to the rules (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r4: 1 finding
- codex-diff r4 F1 [blocker] `sudo -s` gives its words to a shell (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r5: 2 findings
- codex-diff r5 F1 [blocker] An option's own word behind `bash -c` was taken for the command (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r5 F2 [blocker] `source --` was taken for the file name (review on PR 288) => fixed (bridge/command-programs.js)
- own-search r1: 2 findings
- own-search r1 F1 [blocker] `env -S 'A=1' env $X`: the words behind the text also count => fixed (bridge/command-programs.js)
- own-search r1 F2 [blocker] `env -- - NAME=b $X`: a lone "-" also stands behind "--" => fixed (bridge/command-programs.js)
- codex-diff r6: 1 finding
- codex-diff r6 F1 [blocker] A lone `+` was taken for the end of `find -exec` (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r7: 2 findings
- codex-diff r7 F1 [blocker] `flock -u` still runs its command (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r7 F2 [blocker] `xargs --max-lines` takes no word of its own (review on PR 288) => fixed (bridge/command-programs.js)
- own-search r2: 1 finding
- own-search r2 F1 [blocker] `chrt -o -D 0 bash …`: the priority may be left out => fixed (bridge/command-programs.js)
- codex-diff r8: 1 finding
- codex-diff r8 F1 [blocker] A computed word can be `-exec` next to a literal one (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r9: 1 finding
- codex-diff r9 F1 [blocker] A text for a calculation can be joined from halves (review on PR 288) => fixed (bridge/command-programs.js)
- own-search r3: 2 findings
- own-search r3 F1 [blocker] The index in an array list is calculated: `m=(['a[$(…)]']=1)` => fixed (bridge/command-programs.js)
- own-search r3 F2 [blocker] A text for a calculation can come as `$1` of a function, of `set` or of `bash -c` => fixed (bridge/command-programs.js)
- codex-diff r10: 3 findings
- codex-diff r10 F1 [blocker] `printf -vNAME` joined to its name (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r10 F2 [blocker] `compgen -W` expands its text again (review on PR 288) => fixed (bridge/command-programs.js)
- codex-diff r10 F3 [blocker] `read` and others can write PS4, which Bash runs (review on PR 288) => fixed (bridge/command-programs.js)
- own-search r4: 2 findings
- own-search r4 F1 [blocker] Bash calculates by name: `[[ b -eq 1 ]]`, `test -v 'm[b]'`, `${!n}`, `let b` => fixed (bridge/command-programs.js)
- own-search r4 F2 [blocker] A prompt or trap that calculates, and `\044` for `$` in a prompt => fixed (bridge/command-programs.js)
- codex-diff r11: 1 finding
- codex-diff r11 F1 [blocker] Quotes in PS4 are plain characters (review on PR 288) => fixed (bridge/command-programs.js)
- own-search r5: 2 findings
- own-search r5 F1 [blocker] Backslashes before a `$` in PS4 do not protect it => fixed (bridge/command-programs.js)
- own-search r5 F2 [blocker] Quotes in `${b:-'…'}` do not quote in a here-document => fixed (bridge/command-programs.js)
- codex-diff r12: 1 finding
- codex-diff r12 F1 [blocker] `declare "$o"` can be `declare -i` (review on PR 288) => fixed (bridge/command-programs.js)
