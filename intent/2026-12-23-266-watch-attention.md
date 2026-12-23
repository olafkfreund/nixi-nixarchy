---
status: approved
issue: 266
author: olafkfreund
---

# Intent: tell the owner when an ai-mirror watch ends

## Problem

ai-mirror#145 (merged in ai-mirror PR #166, approved artifacts `intent|spec|plan/2026-12-21-145-watch.md` on
ai-mirror's master) added a `watch` MCP tool. It runs one background check on one `wait`-style condition, for at
most 30 minutes, one watch at a time per user session, and needs no control grant. Its whole interface to Nixi is
the side file `$XDG_RUNTIME_DIR/ai-mirror/watch.json`. ai-mirror's O3 ("Nixi's attention path notifies the owner
once") is left open there, to be proven by this issue after merge.

Nixi cannot yet use it:

- The bridge attaches ai-mirror's MCP server only at Mechanic, for an MCP-capable agent, when a build pinned the
  command and the owner left it enabled (`bridge/trust-policy.js:334-342`, `bridge/bridge.js:48-50`,
  `bridge/harness-policy.js:133-150`). So an agent can already call `watch` at Mechanic, but nothing tells the owner
  when the watch ends. The owner has to ask in the chat again.
- Nixi has two attention paths, and neither knows about watches. One is the card's window urgency when a turn ends
  (`Conversation.qml:233-241`). The other is an ordinary desktop notification with its own app name, which the
  companion takes over and gives back. `share/command-done.sh:41-46` (app `nixi-job`, `nix/hm-module.nix:283-296`)
  and `bin/nixi-watch:132` (`omarchy-notification-send`) use it.
- `bridge/desktop-tool.js:8-9` lists ai-mirror's acting tools for display only. `watch` is not acting and is not
  listed. At Mechanic it gets the bridge's ordinary permission card, as any other MCP tool does.
- The watch lives inside the ai-mirror MCP server, and the bridge's agent starts that server for each conversation.
  When the conversation ends (card closed, new chat, the stall guard), the server exits. On exit it marks the watch
  `cancelled`. So a watch cannot outlive the conversation that started it.
- Other agents on the host (for example Claude Code in a terminal) run their own ai-mirror servers. They share the
  same one watch slot and the same file, and the file does not say who started a watch.

The companion half, the wiring and the notification takeover, is nixoarchy-snowflake#225. It follows this one.

## Proposed outcome

- **O1.** At Mechanic, with ai-mirror enabled, the owner can say "tell me when <X>" and Nixi's agent starts one
  ai-mirror watch through the bridge's existing permission card. The reply says what is watched, for how long
  (the time limit ai-mirror reports, at most 30 minutes), and how to stop it.
- **O2.** For every ended watch record with a notifying result that Nixi first observes after it has started
  tracking, the owner gets one desktop notification (up to 3 send attempts, then a diagnostic). Never more than one is
  sent per `id`, except when a helper is killed, or its record cannot be written, between a successful send and writing its
  record, which can repeat that one notification. Records already ended when tracking starts are recorded silently. This holds whether the record is at the top level of `watch.json` or only in `last`, and
  across a restart of the card or of whatever reads the file. Known limit: the file holds only the current record
  and one `last`, so a watch that starts and ends entirely between two reads can be missed.
- **O3.** The notification shows only the watch's kind and result, mapped from ai-mirror's closed lists (for
  example "Window appeared" or "Timed out after 30 min"). It never shows the watch's `label`, a window title or any
  other free text from the file.
- **O4.** A `watching` record past its `expires_at` gets no notification and is not reported as running. A
  missing, unreadable or malformed file, or a field outside ai-mirror's lists, gets no notification and no crash.
- **O5.** The owner can cancel a running watch from Nixi. This uses ai-mirror's own cancel (`ai-mirror watch
  cancel`), which the kill switch (`ai-mirror control off`) also triggers.
- **O6.** Guide, an unverified agent, ai-mirror switched off, or a build without ai-mirror (or with one older than
  `watch`) behaves exactly as today. No watch can start, nothing reads the file, and the never-laxer test (#258)
  still passes.

## Affected users and systems

- nixi-nixarchy:
  - the bridge: `bridge/bridge.js` (session start and the existing `fs.watch` pattern at `:145-146`),
    `bridge/trust-policy.js`, `bridge/desktop-tool.js`, `bridge/harness-policy.js`, and their tests, including
    `bridge/never-laxer.test.js` and `bridge/testing/never-laxer-cases.js`;
  - the card's attention path: `Conversation.qml`;
  - the agent brief `share/CLAUDE.md`, so the agent knows how to start a watch;
  - `nix/hm-module.nix` and `nix/package.nix` only if a reader outside the bridge is chosen (open question 1);
  - the README's "Trust: what Nixi may change" and "Desktop agent" sections.
- ai-mirror: read-only. Nixi depends on its `watch` tool, the `watch.json` schema and the
  `ai-mirror watch status|cancel` CLI. Nothing changes there.
- nixoarchy-snowflake#225: takes over the notification, and keeps it quiet in meetings and calls (#215).
- Hosts: p620 and razer. A desk check after deploy needs the owner's OK.

## Constraints

- **ai-mirror's limits are never bypassed.** Nixi does not extend, restart or chain a watch to get past the
  30-minute limit, and does not work around the one-watch slot (`busy` is reported, not retried). It adds no
  grant, does not touch the kill switch or ai-mirror's consent dialog, and never polls the screen itself (no
  `wait` loop, screenshot or OCR) as a substitute.
- **Trust never gets laxer.** Guide still attaches no ai-mirror, and so gets no watch. `watch` does not join the
  acting set in `desktop-tool.js` (that set is display-only, #259). It is not auto-allowed at Mechanic, and YOLO
  keeps its current behaviour. No new input can widen `trustPolicy`, and the never-laxer cases cover any new
  input.
- **The file is untrusted input.** Any process of the user can write `$XDG_RUNTIME_DIR/ai-mirror/watch.json`.
  Nixi reads it without following symlinks (the `nixi_safeio` / descriptor-bound pattern), caps its size,
  validates `id`, `phase`, `kind`, `result` and the times against ai-mirror's schema, and builds the text only
  from fixed strings.
- **Labels stay out.** The issue says labels are never written to the file, but ai-mirror's approved spec puts
  the caller's `label` (at most 60 characters) at the top level, and leaves it out only in `last`. Either way,
  Nixi never reads `label` into a notification, log or event.
- **Concurrency.** ai-mirror writes the file atomically, and a record leaves `watching` only once. Nixi's
  once-per-`id` record must hold when two readers run (two cards, or the card and a restarted one) and across
  restarts. Its own state file is written atomically with mode `0600`.
- **Ordinary path only.** The notification goes through the existing notification path with a Nixi app name, as
  `nixi-job` does, so the companion's takeover, give-back and quiet rules apply unchanged. The bridge writes
  nothing into ai-mirror's directory except through `ai-mirror watch cancel`.
- **Tests stay sandboxed.** They run with `nixi_env` and a temporary `XDG_RUNTIME_DIR`. They never touch the live
  `ai-mirror/watch.json`, the real HOME or a real ai-mirror server, and never drive the desktop.

## Open questions

1. **Who reads `watch.json`?** A watch dies with its conversation, but ending a conversation writes `cancelled`
   after the bridge may already be gone.
   - (a) The bridge, while the conversation runs. This is the smallest option, but nothing reads the final
     `cancelled`.
   - (b) The card (QML `FileView`, as ai-mirror's overlay does). It lives as long as the shell, across
     conversations.
   - (c) A small user service beside `nixi-watch`.
   - (d) The companion (#225).
   Recommended: (b) for reading and notifying, with the once-per-`id` record on disk. The bridge stays out of it.
2. **Whose watches does Nixi notify for?** The file does not say which agent started a watch. Recommended:
   notify for every watch, as the issue says, because the owner wants to hear about any watch on their desktop.
   The alternative is to notify only for `id`s that Nixi's own session saw returned from `start`.
3. **Which results notify?** Recommended: `confirmed`, `not_confirmed` (time-out), `observation_denied` and
   `unavailable`. A `cancelled` result stays silent, because the owner or the end of a conversation caused it.
4. **Should a conversation that is about to end warn about a running watch?** Ending the conversation cancels the
   watch. Recommended: the card says so once when it closes with a watch it started, and ends the watch anyway.
   Keeping ai-mirror alive past the conversation would bypass its lifetime.
5. **Where is the cancel?** Recommended: a Cancel button in the card while a watch runs, running the pinned
   `ai-mirror watch cancel`, plus the kill switch as today. A notification action is the alternative, but it
   depends on #225's takeover.

**Decided** (2026-12-23, under the owner's pre-approval, which takes the recommendations): 1. the card reads `watch.json` and keeps the once-per-id record on disk; 2. notify for watches any agent starts; 3. every result notifies except `cancelled`; 4. when a conversation ends and the watch running at that moment ends `cancelled` within a few seconds, send one notice that its conversation closed. The notice comes just after the close, with no tracking of which conversation started the watch; 5. a cancel button in the card runs the pinned `ai-mirror watch cancel`, plus the kill switch.

**Amended** 2026-12-23, after the diff review (Codex r1 F5): O2's one exception also covers a record that cannot be written between a successful send and the write. Earlier **amended** 2026-12-23, after the spec review (Codex, findings F3 and F4): O2 now promises one notification for every ended record observed, and states the limit for watches that end between reads. Decided item 4 is now a notice sent just after the conversation closes. Amended again 2026-12-23, after the plan review (Codex, F2): O2 names the one crash window that can repeat a notification. Amended a third time, 2026-12-23, after plan review round 2 (Codex, R2-F6): O2 covers notifying results first observed after tracking starts, with up to 3 send attempts.
