---
status: approved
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
  - nix/package.nix
  - bridge/companion-attachment.js
  - bridge/companion-attachment.test.js
  - nixoarchy-snowflake:app/aside.py
  - nixoarchy-snowflake:app/window.py
  - nixoarchy-snowflake:app/static/index.html
  - nixoarchy-snowflake:tests/test_aside.py
  - nixoarchy-snowflake:tests/character_fit.mjs
  - nixoarchy-snowflake:tests/test_character_fit.py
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
   pattern in `Conversation.qml` (near the existing bridge Process). Tie
   its running state to the floating panel's visibility. Add the helper
   to the package's required-file list in `nix/package.nix`. Node's standard
   library keeps the protocol and fake-socket test independent of Qt.
   In `nixoarchy-snowflake:app/window.py` add a versioned Unix socket in
   `XDG_RUNTIME_DIR` alongside the current window socket. Use its existing
   private permissions convention (same-user access, mode 0600, no /tmp
   fallback). Keep the legacy command socket unchanged.
   Exchange bounded newline-delimited JSON with one live owner. The UI
   sends output name and parent/card rectangles in monitor-local logical
   pixels. The companion reports face width, height above the attachment
   point, and the top-border gap in the same units. Report the attachment
   as active only after the window accepts the geometry. Bind ownership to
   the connection and discard queued callbacks from a dead or superseded
   owner. Exit the helper and close its socket on stdin EOF from Quickshell
   and on explicit release. The companion releases ownership on socket EOF.
   An old version, short timeout,
   invalid frame, or unavailable endpoint must be a normal fallback.
   Deps: none.
   Check: `node --test bridge/companion-attachment.test.js` uses a fake local
   socket to verify frames, bad sizes, bounded input, missing/legacy
   endpoint, stdin EOF with a live socket, disconnect and reconnect.
   Companion tests verify old-owner
   callbacks cannot move a newer session.

2. **Live placement and restore.** Extend `app/aside.py` and
   `app/window.py` near `aside_on`, `aside_off`, and `_remap`.
   Read the visible character bounds and face attachment point from
   `app/static/index.html` from unanimated character geometry transformed
   into window coordinates. Use the underside of the teeth at rest for Skull
   and lower face bounds for other characters. Leave room for the small jaw
   movement inside the overlap and keep reaction animation out of layout.
   Map CSS measurements through the current page zoom once. Reject geometry
   that cannot fit the companion and usable card on the same output.
   Reuse temporary placement and restacking, retaining the original home
   across geometry updates and any transition from legacy aside placement.
   If the compositor event starts a legacy move first, adopt its original
   home, cancel the old glide, and invalidate its pending callback before
   accepting attachment. Resume legacy handling when attachment ends.
   Suspend legacy moves while attachment owns placement, avoid resaving the
   home during resize, and leave existing behavior available as fallback.
   Keep the overlapping area outside the companion's input region and keep
   the QML focus. Restore once on release, pin, close, disconnect, hide or
   incompatible mode. Compensate for `wide_shift` and `top_shift` as
   companion panels resize the window. Recheck on skin, zoom and output
   changes, and fail
   closed to separate placement if measurements are missing.
   Deps: 1.
   Check: companion `tests/test_aside.py` and `tests/test_window_room.py`
   cover fit and scale, matching and mismatched output, preserve-home
   behavior (including persisted position), repeated updates, legacy
   openlayer arriving first with a glide underway, panel expansion, close
   before a move completes, and stale cleanup. Extend the existing
   `tests/test_character_fit.py` and `tests/character_fit.mjs` harness to
   check the Skull rest point, another skin, and zoom mapping. Capture a
   pre-change failure for center placement and return.

3. **Conversation frame.** In `Conversation.qml`, update the floating
   `PanelWindow` and `BorderSurface` around lines 1206–1280.
   On attachment, fix the card's top for the current output and face size.
   Use the existing optical center at negotiation, clamped to the face's
   required headroom and to room for a usable card below. If those bounds
   cross, keep separate placement. The answer grows down from this fixed
   point and the height cap is the space below it. Recompute the fixed top
   on output or face-size changes only. Keep the transcript scrollable and
   existing side margins. Publish only changed geometry once per layout
   frame. After placement is accepted, interrupt just the
   centered top border for the reported face width. Clear the gap and
   geometry reservation when attachment ends. The same controls and
   keyboard paths work in floating, pinned, and no-companion users.
   Deps: 1, 2.
   Check: `nix flake check --print-build-logs` for syntax and packaging.
   Step 4 verifies the rendered frame, stationary seam and focus behavior.

4. **Disposable desktop VM.** Build both committed feature worktrees with
   `nix build path:<worktree>#default`. Use the `nixarchy-desktop` template
   with `nixarchy vm create` and `nixarchy vm run --detach`. Stage the built
   Nixi plugin as the guest's Nixi plugin, and launch the companion from its
   matching store path. Use the existing ai-mirror skill's `mirror-vm`
   runner to drive the guest. When a combined Home Manager integration
   build is needed, build from an isolated nixos_config worktree with
   `--override-input nixi path:<nixi-worktree> --override-input nixi-companion path:<companion-worktree> --no-write-lock-file`;
   the fleet pins live in nixos_config's flake.lock. Capture Skull with a short answer and a scrolling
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

- The release review found that the centered placement could clip the companion's own controls. The companion now separates while its menu, input, or Now Playing panel is open and renegotiates when they close.
- The Skull's tie anchor was lowered three SVG units to preserve the existing clearance through the full swing. The existing fit test still enforces the same clearance range.

## Evidence

- 1: `node --test bridge/companion-attachment.test.js` → 3 passed, including bounded frames, missing companion and stdin EOF.
- 1 red: `node --test bridge/companion-attachment.test.js` → failed before the helper existed.
- 2: `python3 -m unittest discover -s tests -p test_aside.py` → 8 passed.
- 2: `python3 -m unittest discover -s tests -p test_window_token.py` → 9 passed, including startup before attachment.
- 2: `python3 -m unittest discover -s tests -p test_window_room.py` → 50 passed, including legacy glide cancellation, stale replies and restoring the position.
- 2: `python3 -m unittest discover -s tests -p test_character_fit.py -k attachment` → passed for Skull, Robot and scale changes.
- 2 red: `python3 -m unittest discover -s tests -p test_aside.py` → new tests failed before the centered placement function existed.
- 3: `nix flake check --print-build-logs` → all native Nixi checks passed on x86_64-linux.
- 4: `nix build path:<worktree>#default` → both application packages built.
- 4: `nixarchy vm run --detach nixi-attachment-241` → the disposable desktop showed the Skull and Robot attached. In four frames the Skull card's top stayed at y=270 through streaming, text zoom and keyboard scrolling. The Robot's full artwork remained visible with the 1.25× output alongside a 1× output.
- 4: `hyprctl -j layers` → the VM companion returned to the original coordinates after pinning and after a Quickshell crash. After a companion crash, the conversation layer and its fixture answer remained visible. Reopening after restart attached again.
- 4: `python3 -m unittest discover -s tests -p test_character_fit.py` → 9 of 10 passed in the broad run. The Skull meeting-tie clearance reported 0.96 units where it expects at least 1; the attachment-specific case passed.
- 4: `python3 -m unittest discover -s tests -p test_character_fit.py -k test_skull` → the clean baseline at `25b1bc5` passed once. On the feature branch, the isolated run passed rest and bounce but missed the clearance threshold during halo and rain. The cause is unverified.
- 4: Companion implementation [PR #170](https://github.com/olafkfreund/nixoarchy-snowflake/pull/170).

## Review triage

- claude-plan r1: 11 findings
- claude-plan r1 F1 [blocker] The moving optical center would pull the frame away from the face while streaming => fixed (Step 3 fixes the top for each output and face size)
- claude-plan r1 F2 The animated jaw is an unstable measurement => fixed (Step 2 measures at rest and allows jaw motion inside the overlap)
- claude-plan r1 F3 Companion panels can shift the face within the surface => fixed (Step 2 compensates for window offsets and checks panel expansion)
- claude-plan r1 F4 A legacy glide can begin before attachment negotiation => fixed (Step 2 adopts its home and cancels it with regression coverage)
- claude-plan r1 F5 Quickshell exit could leave the Node helper and owner alive => fixed (Step 1 ties the helper to panel visibility and tests stdin EOF)
- claude-plan r1 F6 No automated face geometry check => fixed (Step 2 extends the browser character tests)
- claude-plan r1 F7 The desktop harness and paired build were unspecified => fixed (Step 4 names the template, worktree builds, runner and pin overrides)
- claude-plan r1 F8 The flake check gives limited QML behavior coverage => fixed (Steps 3 and 4 identify syntax and actual desktop checks)
- claude-plan r1 F9 The package has no presence check for the helper => fixed (Step 1 extends the required-file list)
- claude-plan r1 F10 Quickshell Socket could replace Node and the permissions contract was implicit => fixed (Step 1 states same-user access and why the existing Node path is used)
- claude-plan r1 F11 Confirm reviewer routing => rejected: the Codex-led team policy selects Claude for the plan and a different provider from the implementer for diff review

- claude-diff r1: not obtained (timed_out)

- claude-diff r2: 6 findings
- claude-diff r2 F1 [blocker] The branch failed Skull tie clearance and the cause was unverified => fixed (the rotating knot needs three extra SVG units of clearance, covered by the existing tie fit test)
- claude-diff r2 F2 [blocker] The diff review was missing from the plan => fixed (this Claude review of the updated bases is recorded here)
- claude-diff r2 F3 The body clip can obscure the companion menu and Now Playing controls => fixed (those surfaces suspend attachment, with a browser regression check)
- claude-diff r2 F4 The transport tests miss server-initiated disconnect and reopen => fixed (bridge/companion-attachment.test.js)
- claude-diff r2 F5 One silent local client could retain the listener => rejected: the socket is private to the user and the UI helper times out to the separate layout; no change to the single-client contract
- claude-diff r2 F6 A pending lease can freeze the old output's zoom cap => fixed (freeze only while attached, with a window-room regression check)
