---
status: approved
issue: 248
author: olafkfreund
---

# Intent: "Remember that…" works in Nixi mode

## Problem

In Nixi (bridged) mode, the companion skips its memory-add handler: there is a `!info.bridge` guard at
`nixoarchy-snowflake/app/static/index.html:4859`. "Remember that I use Thunderbird" therefore goes to the agent as
an ordinary prompt (`index.html:4916`). Nothing makes sure it is kept.

Nixi already has a store for learned facts on this machine. `LEARNED.md` is written by `appendLearned`
(`bridge/learned.js:72-88`) and searched by `nixi-context` (`learned.js:1-4`). But only the agent's own
`LEARNED:` lines reach it, and those are skipped at Guide (`learned.js:6-10`). The user has no direct way in.

## Proposed outcome

- **O1.** In Nixi mode, "Remember that…" (the companion's `MEM_ADD` phrases) adds the fact to `LEARNED.md`. He
  confirms that he will remember it.
- **O2.** A fact saved this way is available to later Nixi chats, the way `LEARNED.md` facts are today.
- **O3.** Questions still go to the agent as questions: "remember what…", or anything ending in `?`
  (`index.html:4855`).
- **O4.** A saved fact keeps `learned.js`'s guarantees: bounded size, private file modes (0700/0600), symlink-safe,
  atomic writes.

## Affected users and systems

- **Repos:**
  - olafkfreund/nixi-nixarchy: `bridge/learned.js`, plus the message dispatch in `bridge/bridge.js` (not read).
  - olafkfreund/nixoarchy-snowflake: `app/static/index.html:4859`, plus forwarding in `app/server.py` (not read).
- **Hosts:** p620 first. razer deploys via p620. p510 needs the owner's OK.

## Constraints

- Reuse `LEARNED.md` and `appendLearned`. No second store, and no revival of the standalone companion memory.
- The agent's own `LEARNED:` lines stay blocked at Guide.
- The standalone (non-bridged) companion's memory keeps working as today.

## Open questions

- Settled by the owner (2026-12-16): an explicit "Remember that…" saves at Guide too, because the user asked, and
  he says so out loud. The agent's own `LEARNED:` lines stay blocked at Guide.
- For the spec: "forget…" (`MEM_DEL`) and "what do you remember" (`MEM_SHOW`) are proposed as out of scope.
