---
status: approved
issue: 291
author: olafkfreund
---

# Intent: Nixi's Claude sessions stay out of Remote Control

## Problem

Nixi's Claude conversations follow the person's own Claude Code settings. When "Remote Control at startup" is on there,
every Nixi conversation can also be opened and continued from another device signed in to the same account. The card
does not say so.

Nixi's trust levels and permission cards were designed for a person sitting at the card. Nobody has checked what they
do when a turn comes from another device. A conversation can also be in YOLO, where nothing is asked.

There is a visible side effect. Claude announces the connection with a short text, and the card takes that for the
start of an answer. A new card says "Replying…" before anything was asked, and keeps saying it.

## Proposed outcome

- **O1.** A Nixi conversation does not connect to Remote Control, whatever the person's own setting is.
- **O2.** Text that arrives while no question is open does not change the card's status.
- **O3.** Both have a regression test.

## Affected users and systems

- People who use Nixi with Claude and have "Remote Control at startup" on. The owner's p620 is one.
- The bridge, where a Claude conversation is started, and the card's status line.
- The companion, which uses the same bridge.
- Not affected: the person's other Claude sessions. Codex and OpenCode conversations get no change for O1.

## Constraints

- The person's own Claude settings file is not changed.
- Everything else the person configured for Claude keeps working in Nixi as it does today.
- The trust levels, permission cards and YOLO rules do not change.
- A reply to an open question, also one that was steered, still shows "Replying…".
- Installed machines change only after a release and a deploy, and the owner asks for those.

## Open questions

1. Should Nixi offer a setting to allow Remote Control again? Recommended: no. Nobody asked for it, and it would first
   need an answer to how trust levels treat a turn from another device.
