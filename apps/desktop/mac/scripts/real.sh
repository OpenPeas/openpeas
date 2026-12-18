#!/bin/sh
# Real core + real terminal window + the Mac app. Runs window.ts steps and,
# as each marker file appears, presses the app's buttons through Accessibility (no mouse):
#   real.sh <steps> <app args…> -- <marker>=<press args> …
# e.g. real.sh 25 -CouchShipOpenMain -- b2-1=允许 b2-2=English  # zh-ok: Chinese button title
set -u
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/node@26/bin:$PATH"
STEPS="$1"; shift
APPARGS=""
while [ $# -gt 0 ] && [ "$1" != "--" ]; do APPARGS="$APPARGS $1"; shift; done
[ $# -gt 0 ] && shift
APP="${CS_DD:-$HOME/Library/Developer/CouchShipDD}/Build/Products/Debug/CouchShip.app/Contents/MacOS/CouchShip"
# window.ts's folder and ports; set PP_SCN_DIR / PP_SCN_TCP to run beside another copy.
DIR="${PP_SCN_DIR:-/tmp/pp-c8}"
export PP_SCN_DIR="$DIR"
# One GUI user at a time (shots.py takes the same lock); window.ts also uses fixed /tmp/pp-c8 and ports.
# The lock holds the owner's pid; only the owner removes it (a killed run must not free someone
# else's lock). A lock whose owner is gone is taken over.
# Gives up after 30 minutes instead of waiting forever.
waited=0
until mkdir /tmp/cs-gui.lock 2>/dev/null; do
  o=$(cat /tmp/cs-gui.lock/pid 2>/dev/null || true)
  if [ -n "$o" ] && ! kill -0 "$o" 2>/dev/null; then rm -rf /tmp/cs-gui.lock; continue; fi
  [ "$waited" -ge 1800 ] && { echo "GUI lock held by pid $o for 30 min; giving up"; exit 2; }
  sleep 2; waited=$((waited + 2))
done
echo $$ > /tmp/cs-gui.lock/pid
trap '[ "$(cat /tmp/cs-gui.lock/pid 2>/dev/null)" = "$$" ] && rm -rf /tmp/cs-gui.lock' EXIT
PRESS="$HOME/Library/Developer/press"
LOG=/tmp/cs-real-$$.log   # one per run: parallel runs must not overwrite each other's
rm -f "$DIR"/b*-*
cd "$ROOT"
node crates/core/scenarios/window.ts "$STEPS" > "$LOG" 2>&1 &
NODE=$!
for i in $(seq 1 120); do [ -S "$DIR/run/ui.sock" ] && break; sleep 1; done
sleep 2
# shellcheck disable=SC2086
COUCHSHIP_DATA_DIR="$DIR" "$APP" -AppleLanguages "(zh-Hans)" $APPARGS > /dev/null 2>&1 &
APPPID=$!
for pair in "$@"; do
  marker="${pair%%=*}"; what="${pair#*=}"
  for i in $(seq 1 240); do [ -s "$DIR/$marker" ] && break; sleep 1; done
  sleep 2
  # Steps joined with "+": "shot" only screenshots, "type:<words with _ for spaces>" types into the
  # text box, anything else presses the button with that title.
  for part in $(echo "$what" | tr '+' ' '); do
    case "$part" in
      shot) ;;
      type:*) "$PRESS" --type "$(echo "${part#type:}" | tr '_' ' ')" ;;
      *) "$PRESS" "$part" ;;
    esac
    sleep 1
  done
  ID=$("$HOME/Library/Developer/winid" CouchShip | head -1 | cut -d' ' -f1)
  [ -n "$ID" ] && screencapture -x -o -l "$ID" "/tmp/cs-real-$marker.png"
done
# The run's result is window.ts's exit code, not grep's.
wait $NODE
CODE=$?
kill $APPPID 2>/dev/null
grep -E "^(B[0-9]|ALL)" "$LOG" || true
echo "log: $LOG"
exit $CODE
