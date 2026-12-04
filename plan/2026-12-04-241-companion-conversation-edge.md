---
status: draft
issue: 241
spec: spec/2026-12-04-241-companion-conversation-edge.md
tiers:
  1: "heavy — local IPC and ownership across two window processes"
  2: "heavy — transient placement, compositor stacking, and restoration races"
  3: "standard — conversation layout and focus integration with a VM check"
  4: "standard — compatibility and desktop verification"
reviewers:
  - claude (plan) # Independent check of the geometry, lifecycle, and verification.
  - claude (diff) # Independent check against the approved plan across both repositories.
files:
  - plan/2026-12-04-241-companion-conversation-edge.md
  - Conversation.qml
  - bridge/companion-attachment.js
  - bridge/companion-attachment.test.js
  - nixoarchy-snowflake:app/aside.py
  - nixoarchy-snowflake:app/window.py
  - nixoarchy-snowflake:app/static/index.html
  - nixoarchy-snowflake:tests/test_aside.py
  - nixoarchy-snowflake:tests/test_window_room.py
dependencies: []
---

# Plan: Attach Nixi to the conversation box

Use the selected live companion at the top center of the floating Nixi
conversation. The border breaks under Skull's jaw, or at the lower edge
of the face for other characters. Keep the configured scale and appearance.
Keep the face, transcript, trust badge, prompt, and pin controls readable.
The QML card retains keyboard focus and works with older or absent
companions. The pinned window keeps its own layout. No alignment preference
is needed for this version.

The two implementations land in the Nixi repo and its companion repo, with
linked PRs. The manager owns the sequence because the geometry contract,
the lifecycle, and the layout must be verified together. The scope of this
plan is the feature and its VM validation. Fleet activation is a separate
operation.

## Steps

1. **Local transport and ownership.** Add `bridge/companion-attachment.js`
   as a child of the floating overlay, independent of the agent process.
   Reuse the packaged Node launcher and the separate stdin/stdout
   pattern in `Conversation.qml` (near the existing bridge Process).
   In `nixoarchy-snowflake:app/window.py` add a versioned Unix socket in
   `XDG_RUNTIME_DIR` alongside the current window socket. Use its existing
   private permissions convention. Keep the legacy command socket unchanged.
   Exchange bounded newline-delimited JSON with one live owner. The UI
   sends output name and parent/card rectangles in monitor-local logical
   pixels. The companion reports face width, height above the attachment
   point, and the top-border gap in the same units. Report the attachment
   as active only after the window accepts the geometry. Bind ownership to
   the connection and discard queued callbacks from a dead or superseded
   owner. End on EOF or explicit release. An old version, short timeout,
   invalid frame, or unavailable endpoint must be a normal fallback.
   Deps: none.
   Check: `node --test bridge/companion-attachment.test.js` uses a fake local
   socket to verify frames, bad sizes, bounded input, missing/legacy
   endpoint, disconnect and reconnect. Companion tests verify old-owner
   callbacks cannot move a newer session.

2. **Live placement and restore.** Extend `app/aside.py` and
   `app/window.py` near `aside_on`, `aside_off`, and `_remap`.
   Read the visible character bounds and face attachment point from
   `app/static/index.html` using the live SVG transform. Use the underside
   of the teeth for Skull and lower face bounds for other characters.
   Map CSS measurements through the current page zoom once. Reject geometry
   that cannot fit the companion and usable card on the same output.
   Reuse temporary placement and restacking, retaining the original home
   across geometry updates and any transition from legacy aside placement.
   Suspend legacy moves while attachment owns placement, avoid resaving the
   home during resize, and leave existing behavior available as fallback.
   Keep the overlapping area outside the companion's input region and keep
   the QML focus. Restore once on release, pin, close, disconnect, hide or
   incompatible mode. Recheck on skin, zoom and output changes, and fail
   closed to separate placement if measurements are missing.
   Deps: 1.
   Check: companion `tests/test_aside.py` and `tests/test_window_room.py`
   cover fit and scale, matching and mismatched output, preserve-home
   behavior, repeated updates, close before a move completes and stale
   cleanup. Capture a pre-change failure for center placement and return.

3. **Conversation frame.** In `Conversation.qml`, update the floating
   `PanelWindow` and `BorderSurface` around lines 1206–1280.
   While negotiation succeeds, reserve the face's headroom in the card
   placement and maximum height. Keep the transcript scrollable and the
   existing side margins. Publish resize and screen changes, with one
   update per layout frame and measurement independent of card height
   to avoid feedback. After placement is accepted, interrupt just the
   centered top border for the reported face width. Clear the gap and
   geometry reservation when attachment ends. The same controls and
   keyboard paths work in floating, pinned, and no-companion users.
   Deps: 1, 2.
   Check: `nix flake check --print-build-logs`, plus the short and
   scrolling answer checks in Step 4.

4. **Disposable desktop VM.** Boot the paired builds using the existing
   desktop harness. Capture Skull with a short answer and a scrolling
   answer, then confirm one other character joins at its lower face.
   Exercise streaming, text zoom, rapid close and reopen, prompt focus,
   keyboard scrolling, trust, pinning, abrupt exit of either process,
   restoration, and a compatible restart. Check a small output and mixed
   scale outputs, and compare the existing fallback with either old
   version, the companion absent, or a docked companion. Record the
   exact builds and screenshots in plan evidence before calling the
   visual result verified. Use the user's previously selected disposable
   desktop target for graphical checks.
   Deps: 2, 3.
   Check: observed controls remain accessible and screenshots show
   the seam stays centered with no gap or text overlap.

## Rollback

Restore the previous Nixi and companion package pins together. If only one
side rolls back, the versioned connection is unavailable and the existing
separate placement remains available. Temporary attachment never updates
the companion's saved home.

## Deviations

None.

## Evidence

Pending implementation.

## Review triage

Pending plan review.
