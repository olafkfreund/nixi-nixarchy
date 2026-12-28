---
status: approved
issue: 283
intent: intent/2026-12-28-283-command-rules.md
---

# Spec: a command whose program cannot be read needs a click

## Design

A new module, `bridge/command-programs.js`, parses the command as Bash and answers two questions: can every program it
runs be read, and what does the command say once the shell's own text work is done. `isClickOnly()` in
`bridge/send-policy.js` asks it. Everything that reads `isClickOnly()` today (YOLO, "always" approvals, the audit log,
the card) follows without a change of its own.

- D1. **The parser is `unbash`**, pinned to 6.0.6 in `bridge/package.json`. Plain JavaScript, 375 KB, no dependencies, no
  install scripts, ISC licence, made for this use. It is used only to read; nothing is run.
- D2. **When in doubt, a click.** That covers: a syntax error, a construct the module does not know, a command longer than
  16 KB, commands nested more than 8 deep, and any exception.
- D3. **Every program is looked at**, wherever it stands: pipelines, loops, functions, `$(…)`, `<(…)`, backticks and
  here-documents that expand. Also the program that a wrapper starts (`sudo`, `env`, `timeout`, `nohup`, `xargs`,
  `find -exec`, `command`, `exec` and their like), and the text of `sh -c`, `bash -c` and a here-document for a shell,
  which is read as a command itself. An option of a wrapper that the module does not know means a click.
- D4. **A name can be read** when it is plain text, quoted or not, or when it comes from a variable or loop that only gets
  plain text in the same command. For `$dir/name` the last part counts, so a computed folder is fine. Any other name
  is computed and means a click: an unset variable, command output, a brace list, a file pattern, `"$@"`.
- D5. **Always a click:** `eval`; text piped or redirected to a shell; `source` and `.` of anything but a plain file name;
  `trap` and `alias` with a computed value; `sh -c` with a computed value.
  Also the parts of Bash that take text as a command (`mapfile -C`, `complete`, `compgen`, `bind`, `enable -f`, `hash -p`,
  `env -S`, `${x@P}`, and setting `PS4`, `ENV`, `BASH_ENV` or `PROMPT_COMMAND`): a click unless the text is plain and is
  read as a command itself. And the parts that evaluate text as arithmetic or as a variable name (`let`, `declare`,
  `test`, `[`, `[[`, `((`, `unset`, `read`, `printf -v`): a click when a quoted text with a `$(` or a backtick reaches
  them, also through a variable. An ordinary `[ "$x" = y ]` is not affected.
- D6. **The rules of today stay**, and get one more text to read: the command with every value D4 can work out filled in.
  So a known name that is put together from readable pieces is found by its own rule. The other readings stay too, which
  is what keeps O3 true. Removing them is not part of this work.
- D7. A command given as a list of words, as Codex sends it, is read as those words and not joined with spaces first.
- D8. The card's line "a send can't be answered by a key" becomes true for both cases: "Click yes or no: this can't be
  answered by a key". The audit log records such a command as `kind: "unread"`, with its text as for herdr.
- D9. `SECURITY.md` and `docs/architecture.md` replace the open list of misses with a closed one:
  1. what a script file, or code given to another program (`python -c`, `ssh host '…'`), does when it runs,
     and text that only arrives while the command runs and that Bash then evaluates;
  2. a name that means something else on this machine: an alias, a function or a program of the owner's, a changed `PATH`;
  3. a file name put together by the shell, for the rules that look for files (WhatsApp, Nixi's settings);
  4. a command that the agent's own rules let through without asking Nixi.

## What the prototype showed

A throwaway version ran over the 56,099 shell commands of the count in the intent:

| | Result | Limit |
|---|---|---|
| commands that would get an extra card | 142 (0.25%) | 2% |
| slowest decision on those commands | 4 ms | |
| slowest of 18 hostile inputs of 16 KB | 334 ms | |
| commands longer than 16 KB | 37 (0.07%) | |

The rough patterns in the intent said 6.6%. Most of those names can be read: a computed folder, or a variable set in the
same command. Of 62 hand-written hard cases the prototype let 16 through. Those are harmless, or get their own rule by
D6, or are named in D9, or are the gaps that D5 closes (`trap`, `source`) and D3 closes (`xargs` with a placeholder).

## Alternatives rejected

- `shfmt --to-json`: the best-known parser, but a separate program for each decision, and absent on a system without Nix.
- `sh-syntax`, `web-tree-sitter`: compiled to WebAssembly, 4 to 5 MB, and must be loaded before the first decision.
- `bash-parser`: no release since 2022, and 21 dependencies.
- An own parser: here-documents and nested quotes are where the present code goes wrong.
- More readings in `spellings()`: the open list that this issue is about.

## Risks

- `unbash` can misread a command and give the wrong program. Then a click is missing, as today. Checked by comparing its
  program names with those of `shfmt` on the same commands before the merge; each difference is looked at.
- It is mostly one person's project. The version is pinned, and an update is a reviewed change with the same comparison.
- It reads Bash. In another shell, some text means something else. The owner's shell is Bash.
- In YOLO, some commands ask that did not ask before. That is the purpose; O4 limits how many.

## Verification

- O1, O2: a table of commands in `bridge/testing/`, each kind of computed name in each place of D3; all need a click. The
  six from the intent are in it. A name put together from readable pieces needs a click by its own rule.
- O3: `never-laxer-cases.js` and all present tests stay green. Over the counted commands, none that needs a click today
  loses it.
- O4: the count is repeated with the finished code, over commands of a fixed time: at most 2% extra. A table of everyday commands without a card is a test.
- O5: both documents carry D9's list, and each entry of it has a test that shows the miss, so the list stays true.
- O6: the hostile inputs are a test with a time limit.
