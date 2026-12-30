---
status: approved
issue: 291
intent: intent/2026-12-30-291-remote-control.md
---

# Spec: Nixi's Claude sessions stay out of Remote Control

## Design

**The connection (O1).** `bridge/bridge.js` starts every Claude conversation in one place, the `newSession` call, and
already passes a `settings` block there with the model and the permission rules. That block gets one more line:
`remoteControlAtStartup: false`. Claude ranks these settings above the person's own file, so the file stays as it is
and everything else in it still applies. The card, its restart button and the companion all start the same bridge, so
one line covers them. The line is inside the Claude-only part, so Codex and OpenCode get nothing new.

**The status (O2).** In `Conversation.qml`, the branch for a `text` event sets "Replying…" only while `waiting` is
true. `waiting` is the card's own mark for an open question: sending a question sets it, steering keeps it, and the
end of a question, an error or a lost session clears it. The text is still handed to `appendReply`, which already
drops it when there is no open answer.

**No option to allow Remote Control.** Settled with the intent. It first needs an answer to how the trust levels treat
a turn from another device.

## Alternatives rejected

- **Stop reading the person's settings** (`settingSources` without `"user"`): it would also drop everything else they
  configured for Claude.
- **Recognise the announcement by its wording and drop it**: it breaks when the wording changes, and the conversation
  would still be connected.
- **Only fix the status**: the card would look right while the conversation could still be continued elsewhere.

## Risks

- Someone who continues Nixi conversations from another device can no longer do so. The release notes say it.
- Settings that an administrator manages rank above what Nixi passes. If those turn Remote Control on, this change
  does not turn it off.
- A later Claude Code could rename the setting. The regression test shows what Nixi sends, not what Claude does with
  it. The live comparison covers only the versions it ran with.
- O1 covers the connection at startup. It does not cover someone turning Remote Control on inside a running
  conversation, if Nixi lets that command through. The plan checks this and records the answer.

## Verification

- O1: a live comparison on one machine with the same versions and the person's setting on, sending nothing.
  - The bridge from `master` must report the connection and send the announcement. If it does not, the comparison
    proves nothing.
  - The changed bridge must reach `ready` and do neither.
- O2: a test runs the card's real `text` branch. With no open question an existing status stays exactly as it was. With
  an open question the text is added and the status is "Replying…".
- O3: `bridge/brief.test.js` checks the setting that reaches Claude for Mechanic, Guide and Light mode, and
  `bridge/settings-model.test.js` holds the test for O2. Each fails once with its fix removed.
- The full bridge tests and `tools/test_nixi.py` pass.
