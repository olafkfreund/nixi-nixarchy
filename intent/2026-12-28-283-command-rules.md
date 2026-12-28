---
status: draft
issue: 283
author: olafkfreund
---

# Intent: a command whose program cannot be read needs a click

## Problem

Some commands always need the owner's click, also in YOLO: herdr writes, `gog` and flux sends, WhatsApp, phone actions,
Omarchy's agent commands and Nixi's own settings. Nixi finds them by searching the command's text for their names, in a
fixed list of readings (`spellings()` in `bridge/send-policy.js`).

The shell can build a name in more ways than such a list can hold. `docs/architecture.md` and `SECURITY.md` say so.
Ten kinds of disguise were tried on 0.11.1, one command each, and none got a click:

- the name is put together inside the command: a variable, a command substitution, a brace expansion, escape codes, a
  file pattern (six of the ten);
- the name is not visible as a program at all: decoded text piped to a shell, a script file, a program inside
  `python -c`, an alias or wrapper (four of the ten).

This matters where Nixi does not ask anyway: in YOLO, and for commands the owner has allowed always. Then an agent that is
misled by a web page or a message could send something in the owner's name without a click.

## Proposed outcome

- **O1.** When Nixi cannot tell from the command which program runs, the command needs a click, whatever the program is.
- **O2.** The six disguises of the first kind get a click, and so does every other way of computing a program's name.
- **O3.** Everything that needs a click today still does.
- **O4.** Everyday commands still run without a card. How many extra cards are acceptable is question 2.
- **O5.** What is still not recognised is a short, closed list in `SECURITY.md`, not "disguises we did not think of".
- **O6.** A decision takes bounded time, also for a very long or malformed command. What cannot be parsed needs a click.

## Affected users and systems

`bridge/send-policy.js` and the places that use it: YOLO, "always" approvals, and the cards. All agents. No change at
Guide, and none to which programs are on the list.

## Constraints

- No reading of the command can see what a script or another program will do when it runs. This work does not claim to.
- The never-laxer cases in `bridge/testing/` stay green in both directions.
- A new dependency needs a reason: the bridge has two today.

## How often everyday commands look like this

Counted with rough patterns in 56,046 shell commands of coding agents on one machine, over 14 days. Conversations with
Nixi are usually simpler, so read these as an upper range, not as a forecast.

| Form | Share |
|---|---|
| program name computed in the command | 6.6% |
| code given to an interpreter, such as `python -c` | 14.9% |
| a script file, or text piped to a shell | 6.8% |
| `eval` or `source` | 0.8% |

Part of the first row can be resolved without a card, for example a variable set to plain text in the same command.

## Open questions

1. **Where does the rule stop?** Recommended: at the command itself. Computed names, `eval` and text piped to a shell need
   a click. Script files and code for an interpreter do not, unless a known name appears in them, and go on O5's list. The
   stricter choice asks for those too, which is about one command in five in the count above.
2. **How many extra cards are acceptable?** Recommended: at most 2 in 100 everyday commands, measured on the same count
   before the change is merged. If the design cannot reach that, it comes back to the owner.
3. **Which direction?** Recommended: ask when the program cannot be read, and run the rest as today. The other way is to
   run only what is known to be harmless and ask for everything else. That is stricter and has no gaps for unknown
   programs, but it makes YOLO ask for most commands that change something.
