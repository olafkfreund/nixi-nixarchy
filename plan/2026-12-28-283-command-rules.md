---
status: draft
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
  - bridge/bridge.js                     # auditSend only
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
2. `bridge/command-programs.js`: `readCommand(command)` returns `{ unread, text }`: `unread` is true when a click is
   needed for D2 to D5, `text` is D6's reading. Tables in `bridge/testing/command-cases.js`: `computed`, `resolved` (gets
   its own rule), `everyday`, `missed`, `hostile`. Tests first. → verify by `node --test bridge/command-programs.test.js`
   Deps: 1
   Traps: the parser recovers from errors, so `ast.errors` must be read; `args` and `redirects` of a node are getters. A
   variable that gets a computed value anywhere in the command, or through `read`, `printf -v`, `mapfile`, `+=` or a
   nameref, counts as computed everywhere. A variable that is set only inside a function, a subshell or one branch can
   also be unset or hold an outer value: then it is computed. The walk must reach every child of every node type; a
   type it does not know is a click, so a new version of the parser cannot open a gap silently.
   Skills: none
3. `bridge/send-policy.js`: `isClickOnly` also asks `readCommand(…).unread`, and `spellings()` gets the filled-in text as
   its last reading. `bridge/bridge.js` `auditSend`: `kind: "unread"` when no other rule matches. The line in
   `Conversation.qml` and its assertion in `tools/test_nixi.py`. Tests: YOLO asks, "always" is not offered and an older
   "always" does not answer, the log line, Guide unchanged. → verify by all bridge tests and `python3 tools/test_nixi.py`
   Deps: 2
   Traps: `refusable()` counts readings by index, so a new one goes last. `isClickOnly` is asked several times for one
   request: keep the last answer. A present test that now gets a card is changed only when D4 or D5 means it to.
   Skills: none
4. `tools/count-command-cards.mjs`: reads commands as JSON lines from standard input and prints counts only: extra cards
   by cause, commands that lost a click against a given older `send-policy.js`, the slowest decision, and program names
   that differ from `shfmt --to-json`. Run it over the commands of the last 14 days. → verify by its output against O3, O4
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

None yet.

## Evidence

## Review triage
