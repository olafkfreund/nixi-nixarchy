---
status: approved
issue: 239
author: olafkfreund
---

# Intent: Show when a pinned Nixi conversation needs input

## Problem

A pinned Nixi conversation can wait for permission while the user works in
another window. The user sees the request only when they return to that
conversation. Nixi already signals when a pinned turn finishes, so the work that
needs the user's input can be easier to miss than the work that is already done.

## Proposed outcome

- See that a pinned Nixi conversation needs input and tell it apart from a
  finished turn.
- Reach the exact conversation and its current request within two actions from
  the desktop affordance, even when two pinned conversations are waiting.
- Keep attention quiet while the user is elsewhere. Bring the conversation to
  the foreground when the user chooses to open it.
- Remove pending attention when the request is answered or cancelled, or when
  the conversation closes. A later request should become visible in its own right.

## Affected users and systems

People using pinned Nixi conversations on Nixarchy or Omarchy, the Nixi overlay
and pinned windows, and the desktop's existing attention surfaces.

## Constraints

- The decision stays in the permission card that owns the request, using its
  current choices and confirmation rules.
- Keep command text, request payloads, and sensitive file paths out of passive
  desktop attention.
- Preserve the active window and avoid duplicate alerts for one pending request.
  Respect the desktop's quiet settings.
- This issue covers Nixi-owned pinned conversations. The companion, Herdr,
  and Agent MCP have separate session lifecycles. Their routing is follow-up
  work, alongside the companion workflow tracked in
  [nixoarchy-snowflake#161](https://github.com/olafkfreund/nixoarchy-snowflake/issues/161).

## Open questions

None for intent approval. The choice of desktop affordance and the way it shows
pending state belong in the spec.
