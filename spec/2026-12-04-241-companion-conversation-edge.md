---
status: approved
issue: 241
intent: intent/2026-12-04-241-companion-conversation-edge.md
---

# Spec: Attach Nixi to the conversation box

## Design

Use the live companion as the attachment on the floating conversation overlay.
Center it on the card's top edge. With Skull selected, bring the edge up to
the underside of the teeth and interrupt it across the jaw so the box looks
like it opens from Nixi's mouth. Other characters keep their selected skin
and use the lower edge of their face as the attachment point. Keep the
question, trust badge, transcript and prompt clear of the overlap.

The conversation owns its geometry in `Conversation.qml`. With an attachment
available, reserve enough room for the visible face above the card while
keeping the transcript scrollable. Use the current screen and the card's
top edge in monitor-local logical coordinates so font zoom, streaming
answers, and output scaling use the same reference. Recompute when the
card or output changes. Place the face over the frame and keep its
attachment clear of clickable regions. The floating card still owns
keyboard focus.

Extend the companion's existing temporary placement and restoration in
`app/window.py` and `app/aside.py` in nixoarchy-snowflake. Pass the card's
current bounds and the companion's visible attachment size over local
runtime IPC. Scope that exchange to the lifetime of the floating overlay
so closing, pinning or losing the UI clears the attachment. The attachment
does not persist a position or change the selected character, its scale, or
the default place it returns to. Use the existing input-region and
restacking logic so the companion stays visible over the veil without
taking focus from the prompt.

Attempt the attachment only when the floating overlay and visible companion
can share an output and the face and conversation controls both fit. Keep
the existing separate placement when the companion is unavailable, already
in an incompatible state such as a docked notch, or the display cannot
fit the attachment. Older versions on either side continue to work as
separate surfaces. The pinned conversation uses its own window layout.

## Alternatives rejected

- Render a second mascot in QML. It could follow the card precisely, but
  would have to reproduce the active character, size, theme and animation.
- Infer the card bounds from the compositor's layer list. The QML layer
  covers the output, so its bounds do not describe the visible answer box.
- Add left and right settings now. The approved first version is centered.
  A future alignment setting can use the same shared geometry.

## Risks

The GTK companion and the QML card are separate surfaces. If they disagree
on output units, stacking, or when the attachment ends, the seam can drift
or the companion can stay in the wrong place. Check mixed-scale outputs,
rapid open and close, and the transition to a pinned window. The card must
remain interactive if the companion exits or the connection is interrupted.

## Verification

- Run the Nixi flake checks and the companion window and placement tests.
- In a disposable desktop VM, verify Skull touches the frame under the
  teeth and another selected character also joins cleanly. Capture a short
  and a scrolling answer, including on a small output and an output with
  a different scale.
- Check that streaming, zoom, and reopen keep the attachment in place.
  Verify keyboard focus, prompt input, scrolling, trust and pin controls,
  and restoration on close, pin, and abrupt exit.
- Open the card without a compatible companion and verify normal keyboard
  input and layout.
