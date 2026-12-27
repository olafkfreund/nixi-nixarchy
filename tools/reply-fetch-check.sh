#!/usr/bin/env bash
# Draws replies that try to call out in real Qt, off screen, and fails when a
# request reaches a listener on 127.0.0.1 (#279). Opens nothing on the desktop.
# Needs python3, Qt's `qml`, and its plugins with qtsvg: `nix flake check` runs it.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
listener=
trap '[ -z "$listener" ] || kill "$listener" 2>/dev/null || true; rm -rf "$work"' EXIT
mkdir -m 700 "$work/home" "$work/run"

PYTHONDONTWRITEBYTECODE=1 python3 "$here/fixtures/reply-fetch/reply_fetch.py" "$work" "${1:-$here/../TextFormat.js}" &
listener=$!
for _ in $(seq 100); do [ -e "$work/ready" ] && break; sleep 0.1; done
[ -e "$work/ready" ] || { echo "the listener did not start"; exit 1; }

# The session's own display and theme stay out of it.
draw() {
  : > "$work/hits"
  env -u WAYLAND_DISPLAY -u DISPLAY -u QT_QPA_PLATFORMTHEME -u QT_STYLE_OVERRIDE \
    HOME="$work/home" XDG_RUNTIME_DIR="$work/run" QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software \
    QT_FORCE_STDERR_LOGGING=1 timeout 120 qml "$work/$1.qml" > "$work/$1.log" 2>&1 \
    || { echo "$1: qml failed"; cat "$work/$1.log"; exit 1; }
  sleep 0.5
}
fail() { echo "FAIL $1"; cat "$work/hits" "$work/$2.log" | cut -c1-300 | head -40; exit 1; }

draw control
[ "$(sort -u "$work/hits" | wc -l)" -eq 3 ] || fail "the control must fetch, or no result here means anything" control
draw replies
[ ! -s "$work/hits" ] || fail "a reply made a request" replies
grep -E 'DRAWN ([0-9]+) of \1$' "$work/replies.log" || fail "not every reply was drawn" replies
draw picture
[ ! -s "$work/hits" ] || fail "a picture made a request" picture
grep 'PICTURES true$' "$work/picture.log" || fail "the bridge's own pictures were not drawn" picture
PYTHONDONTWRITEBYTECODE=1 python3 "$here/fixtures/reply-fetch/reply_fetch.py" --check-pictures "$work" || fail "the reply did not draw the bridge's own pictures" picture
draw time
grep 'TIME ' "$work/time.log" || fail "nothing was timed" time
! grep -q 'TIME BAD' "$work/time.log" || fail "layout time grows with the square of the reply" time
echo "no reply made a request"
