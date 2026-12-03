---
status: approved
issue: 239
spec: spec/2026-12-03-239-pinned-conversation-attention.md
coders:
  2: codex # QML reactive models and native window activation need focused integration work.
  3: codex # Exercise real QML components against controlled permission events.
tiers:
  1: "light — one title binding using existing QML state"
  2: "standard — local bar interaction with live window ownership and stale-row checks"
  3: "standard — compositor regression coverage and documented reproduction"
reviewers:
  - agy (plan) # Check the shell APIs, stale-row handling, and the verification path.
  - claude (diff) # Review the finished Codex implementation against the approved plan.
files:
  - plan/2026-12-03-239-pinned-conversation-attention.md
  - Conversation.qml
  - button/BarWidget.qml
  - tools/test_pinned_attention.qml
  - docs/testing.md
dependencies: []
---

# Plan: Show when a pinned Nixi conversation needs input

A pinned conversation waiting for a permission reply exposes the generated
“Nixi #N · Needs you” window title. The existing bar widget quietly counts live
waiting conversations. One click opens a lone request. With several pending,
the bar opens an Omarchy popout with one row per conversation. The owning card
keeps all approval behavior. Normal Nixi launches and native completion
attention retain their current paths. The change uses live compositor state,
with no notification, on-disk queue, polling, service, or new dependency.

## Steps

1. **Expose pending state on the pinned window.** At `Conversation.qml:50–59`
   and `:2011–2015`, bind the pinned title to the existing generated name and
   current permission ID. When the last request clears, recover the generated
   title immediately. Queued requests keep one window marker until the last
   clears. Leave the overlay, `requestCompletionAttention()`, and permission
   lifecycle handlers on their existing code paths. Check via the step 3
   harness by injecting a permission line, advancing the queue, and clearing
   it. This marker contains no harness-supplied data.
2. **Add bar discovery and navigation.** In `button/BarWidget.qml:10–35`,
   derive entries from `Hyprland.toplevels.values`. Read the reactive title on
   the Wayland handle and verify the compositor PID against
   `Quickshell.processId` as well as the fixed pending title format. Bind
   the button's themed count, tooltip and accessible label to the entries.
   With zero, use the current toggle. With one, open its current window.
   With several, use the existing `qs.Ui.KeyboardPanel` popout anchored to
   the button. Support mouse selection, Up/Down, Enter, Escape and outside
   dismissal. Track the selected toplevel by identity across model updates.
   If the selected row disappears, clear selection until the user picks
   again. Close an empty list. Close the popout for an explicit successful
   selection. Immediately before activation revalidate the same live
   toplevel, its PID and title. Use its live handle or a validated compositor
   address with the existing Dock focus pattern. A stale selection must
   never fall back to a different conversation or the ordinary toggle.
   Check via step 3. Preserve the separate bar and overlay plugin packages
   and the existing clone-aware toggle.
3. **Verify the live transition and document it.** Add
   `tools/test_pinned_attention.qml` as a development-only Quickshell
   harness. Follow `docs/reviews/2026-09-04-native-attention.md`: start an
   isolated shell using Omarchy's QML imports, create two pinned
   `Conversation.qml` instances and the actual bar widget, inject controlled
   bridge lines through `handleAgentLine()`, and observe the resulting count,
   window titles, and compositor focus. Use an isolated Hyprland session on
   the packaged shell to exercise the acceptance checks below. Keep the
   harness outside both plugin install paths. Document invocation and the
   keyboard/mouse and native-completion checks in `docs/testing.md` near the
   permission checklist. Use the existing bridge tests and package checks
   for permission and installation regression coverage. Before the fix or
   with the title binding temporarily disabled in the isolated harness, show
   the pending-title/count check fail for the old behavior.

## Tests

- In the harness, a pending permission in either pinned window updates its
  title and contributes one count. Focus stays where it was. A second request
  queued in the same conversation contributes no additional row. Advancing
  to it keeps the marker. The final answer, cancel, close, unpin, and bridge
  exit clear it through their existing paths.
- Two pinned windows waiting at once give two identifiable rows. Click or
  keyboard-open the second and verify the compositor's active window address.
  With one waiting window, the first click reaches it directly. Escape and
  outside dismissal never activate a conversation. An already-focused pinned
  window and an unpinned conversation produce no popup or focus request.
- Close or resolve a highlighted conversation before Enter. Verify another
  window is not activated until deliberately selected. A same-title toplevel
  owned by a different process is excluded. Run during Do Not Disturb to
  confirm the bar entry remains discoverable without sound or notification.
- At zero, verify the existing Nixi bar toggle. With the optional widget
  disabled, check the window marker in normal desktop navigation. Verify that
  an unfocused completion still reaches the compositor through native urgency.
- Run `npm ci --prefix bridge`, `node --test bridge/*.test.js`,
  `python3 tools/test_nixi.py`, the staged-copy plugin validation commands
  in `docs/testing.md` for both manifests, and `git diff --check`. Record
  the exact desktop scope, command outputs, and any checks unavailable in
  the isolated session.

## Post-merge

Use the normal Nixi package and plugin release workflow after CI and diff
review. Confirm the running desktop sees the deployed bar behavior before
widening scope to the companion, Herdr, or Agent MCP.

## Rollback

Revert the feature commit and restore the previously deployed Nixi package
through the normal release workflow. The change has no persistent state or
migration to undo.

## Deviations

Step 2 initially focused the window without restoring Omarchy's minimized
workspace. The review follow-up follows the Dock's restore and raise behavior
so the selected request becomes visible. The original permission paths remain
the authority for decisions.

## Evidence

- 1: `python3 tools/test_nixi.py` → all checks passed with the pinned title binding.
- 2 red: `quickshell -p <isolated probe>` → twice, a freshly pinned window's compositor PID was missing and the bar count was zero. With a forced snapshot refresh, the count was one but Wayland activation left the other window focused.
- 2: `quickshell -p <isolated probe>` → on Hyprland 0.57.0 and Quickshell 0.3.2, the new pinned window acquired the shell PID without an explicit test refresh. Pressing the button changed the active window from the test bar window to the pending Nixi conversation.
- 2: `omarchy plugin validate button` → passed.
- 2: Agent MCP reported the standard run and heavy retry succeeded. Manager acceptance failed on the first diff and passed on the retry.
- 3 red: `quickshell -p <isolated harness>` with the title marker removed in the staged test copy → expected failure at the pending-title and count check.
- 3: `quickshell -p <isolated harness>` → passed on Hyprland 0.57.0 and Quickshell 0.3.2 with packaged Omarchy imports, including duplicate queue requests, foreign PID exclusion, exact focus, stale selection, accept and deny, cancel, bridge exit, unpin, close, normal toggle, and native completion urgency.
- 3: `wtype -s 100 -k Down -s 550 -k Return -s 100` and `wtype -s 100 -k Escape -s 100` → selected the exact second row and dismissed the test popout without activating a conversation on Escape.
- 3: `node --test bridge/*.test.js` → 291 passed; `python3 tools/test_nixi.py`, staged plugin validation for both manifests, and `nix flake check` on x86_64-linux passed.
- 3: `quickshell -p <isolated harness>` after review → a minimized request returned from `special:minimized` to the active workspace on selection, and a request arriving in the focused conversation left focus and urgency unchanged.
- 3: Mouse row activation was observed in the isolated shell. Synthetic outside-click delivery was inconsistent. The installed shell's outside-click, Do Not Disturb, and widget-disabled window navigation checks remain in the manual checklist.

## Review triage

- agy-plan r1: not obtained (timed_out)

The manager checked the installed Quickshell PID and reactive title bindings,
the Omarchy KeyboardPanel and Dock activation patterns, and baseline validation
for both plugin manifests. Live compositor behavior remains an implementation
acceptance check.

- claude-diff r1: 5 findings
- claude-diff r1 F1 A minimized conversation can receive focus while still hidden => fixed (explicit Dock-style restore; regression passed in isolated Hyprland)
- claude-diff r1 F2 Outside-click and Do Not Disturb checks remain => pending installed-shell verification in the draft PR. The manager ran the isolated harness and confirmed Escape and stale selection behavior.
- claude-diff r1 F3 An already-focused conversation lacked an arrival check => fixed (isolated harness confirmed stable focus with no popup or native urgency)
- claude-diff r1 F4 Each monitor can request a native refresh on window open => rejected: no measured regression, and the shared native state needs a refresh on window mapping
- claude-diff r1 F5 List delegates recreate after model changes => rejected: selection stays attached to the live toplevel, and there is no evidence that occasional hover reset affects navigation

The manager observed the passing isolated harness and the failing negative
control and reran the package checks. The Claude review did not run the
compositor tests.
