#!/bin/sh
# couchship-apart does what Apart/main.c says: the program it starts answers for itself, also for a
# child that outlives it (Claude Code's background service), and is the same process all along.
# Reads no protected folder, so macOS asks nothing.
set -eu
HERE="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
cc -Wall -Wextra -Werror -o "$T/couchship-apart" "$HERE/Apart/main.c"
cat > "$T/who.c" <<'C'
#include <stdio.h>
#include <unistd.h>
pid_t responsibility_get_pid_responsible_for_pid(pid_t);
int main(void) { printf("%d %d\n", getpid(), responsibility_get_pid_responsible_for_pid(getpid())); return 0; }
C
cc -o "$T/who" "$T/who.c"
fail() { echo "  $1" >&2; exit 1; }
itself() { [ -n "$1" ] && [ "${1% *}" = "${1#* }" ]; }
# Without it: whoever this script runs under. The check means something only if that is somebody else.
itself "$("$T/who")" && fail "a program started plainly already answers for itself here: nothing to compare with"
itself "$("$T/couchship-apart" "$T/who")" || fail "the program does not answer for itself"
"$T/couchship-apart" /bin/sh -c "(sleep 1; '$T/who' > '$T/later') & exit 0"
sleep 2
itself "$(cat "$T/later")" || fail "a child that outlived it does not"
# Same process, folder, words and exit code.
cd /usr
"$T/couchship-apart" /bin/sh -c 'echo "$$ $PWD $1"; exit 7' x 'a  b' > "$T/out" & pid=$!
code=0; wait $pid || code=$?
[ "$code" = 7 ] && [ "$(cat "$T/out")" = "$pid /usr a  b" ] || fail "not the same process: $code, $(cat "$T/out")"
code=0; "$T/couchship-apart" /nowhere/claude 2>/dev/null || code=$?
[ "$code" = 127 ] || fail "a missing program exits $code"
echo "  passed"
