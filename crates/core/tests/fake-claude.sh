#!/bin/sh
# Test stand-in: pretends to be claude. Writes the arguments, working directory and environment it got
# to a file and prints what .fake-mode says. The .fake-mode file in the project directory picks the
# behaviour: ok, noid, fail, hang.
LOG="$PWD/.fake-log"
printf '%s\n' "$@" > "$LOG"
pwd > "$LOG.cwd"
env > "$LOG.env"
MODE=$(cat "$PWD/.fake-mode" 2>/dev/null || echo ok)
case "$MODE" in
  ok) echo "Started background session 6f1d2c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6" ;;
  short) echo "3c723d67" ;;
  noid) echo "started something else" ;;
  fail) echo "error: not logged in" >&2; exit 1 ;;
  hang) sleep 30 ;;
esac
