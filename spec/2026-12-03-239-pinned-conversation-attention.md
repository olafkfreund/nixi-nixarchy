---
status: approved
issue: 239
intent: intent/2026-12-03-239-pinned-conversation-attention.md
---

# Spec: Show when a pinned Nixi conversation needs input

## Design

Use the existing Nixi bar button as a quiet indicator of pinned conversations
waiting for input. Show a themed count with an accessible label, such as
“Nixi · 2 conversations need input”. Count conversations, so several queued
requests within a window still produce one entry. With one waiting conversation,
activate it directly. With several, open a compact, keyboard-navigable list
using Omarchy's bar popout. Each row identifies the conversation by its
existing Nixi window name. Escape dismisses the list and selection opens the
chosen window. At zero pending conversations, the button toggles Nixi as it
does today. Existing keyboard and menu launchers still open the guide.

In `Conversation.qml`, the existing permission state drives the title of an
open pinned window. While its current request is pending, the title reads
“Nixi #2 · Needs you”. Advancing to another queued request keeps the label
visible. Clearing the last request restores the ordinary title. An unpinned
conversation has no pending bar entry. People who disable the optional button
can still see the label in normal window navigation.

In `button/BarWidget.qml`, derive the count and rows from live Hyprland
toplevels. Read the reactive title through the Wayland handle and accept only
the Nixi pending title format on a window whose compositor-reported PID is
this Quickshell process. Follow Omarchy's Dock pattern for window activation
using the exact live handle or its compositor address. Revalidate the selected
toplevel and its pending marker immediately before acting. If a selected
window disappeared or resolved, refresh the list and let the user choose
again. Use titles only for the passive pending marker and display name. The
live toplevel is the focus target.

The indicator is passive and stays visible under Do Not Disturb. No sound,
popup notification, or focus request occurs when a permission arrives.
Existing native completion attention continues through the same
`Conversation.qml` path. The bar and window title expose only the generated
conversation name and generic state. The original permission card remains the
sole place that presents the request payload and applies the reply.

Keep the state in the live conversation and compositor. The two existing
plugins stay separately installable. The change needs no agent protocol,
settings migration, notification service, or persistent queue.

## Alternatives rejected

- Native urgency alone is useful for completion. An urgency event does not
  describe the live permission state or reliably withdraw an entry when a
  request clears before the user focuses the window.
- Desktop notifications add an interruption and can leave a visible snapshot
  after withdrawal under the current shell rules. A passive bar count can be
  read at any time and clears with the live state.
- A separate state file, polling process, or all-agent inbox adds another
  lifecycle to reconcile. Both sides of this slice already see the same live
  compositor windows.

## Risks

- Title updates, PID ownership, and explicit activation must work on the
  packaged Omarchy and Nixarchy shell. Verify those assumptions on the pinned
  Quickshell/Hyprland versions. If the live evidence disproves the design,
  revise the spec before changing the integration contract.
- A row can disappear between opening the list and activating it. Preserve row
  identity through updates and recheck the selected window before focusing.
- The new title is visible in desktop window lists. Use only the generated
  name and fixed marker. Keep completion urgency and the overlay's open flag
  independent of the pending state.

## Verification

- Use two real pinned windows driven by controlled ACP events in an isolated
  shell. Verify the count, keyboard and mouse selection, exact focus target,
  and unchanged focus on request arrival. Cover the one-click path and the
  two-action list path.
- Queue two requests in one window, then clear them in order. Check that one
  row remains until the final request clears. Try approve, reject, cancel,
  bridge exit, unpin, and close. Verify a selected stale row cannot activate a
  different conversation, and a same-title window from another process is
  excluded.
- Confirm a focused conversation and an unpinned overlay do not cause
  unsolicited focus or popups. Confirm Do Not Disturb stays quiet, existing
  completion attention still works, and the normal bar launch returns at zero.
- Run the existing bridge tests, package self-check, and plugin validation.
  Record the desktop test evidence, including any runtime checks that could
  not be performed.
