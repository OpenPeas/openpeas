#!/bin/bash
# Every test the Mac client's blocks must pass before merging:
# cargo test, the strings check, the Swift unit tests, the plugin's node tests,
# `claude plugin test plugin`. Any failure (a build failure included) makes the script fail;
# the summary lines are printed after each step. CS_DD picks the Xcode build folder.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
CARGO_BIN="$(dirname "$(command -v cargo 2>/dev/null || echo "$HOME/.cargo/bin/cargo")")"
export PATH="$CARGO_BIN:$HOME/.cargo/bin:/opt/homebrew/opt/node@26/bin:$PATH"
LOG="$(mktemp -d)"
trap 'rm -rf "$LOG"' EXIT
cd "$ROOT"
fail() { echo "FAILED: $1 (log below)"; tail -40 "$2"; exit 1; }

echo "== cargo fmt, clippy (as CI)"
cargo fmt --all --check >"$LOG/fmt" 2>&1 || fail "cargo fmt --check (run cargo fmt --all)" "$LOG/fmt"
cargo clippy --all-targets -- -D warnings >"$LOG/clippy" 2>&1 || fail "cargo clippy" "$LOG/clippy"

echo "== cargo test"
cargo test --workspace >"$LOG/cargo" 2>&1 || fail "cargo test" "$LOG/cargo"
awk '/^test result/ {p+=$4; f+=$6} END {print "  passed", p, "failed", f}' "$LOG/cargo"

echo "== couchship-apart"
sh apps/desktop/mac/scripts/test-apart.sh || { echo "FAILED: couchship-apart"; exit 1; }

echo "== strings"
python3 apps/desktop/mac/strings/build.py >/dev/null
python3 apps/desktop/mac/strings/build.py --check
# The page a picture Claude drew is shown in (packages/drawing): the phone's and the Mac's copies are the built ones.
python3 packages/drawing/build.py --check

echo "== swift"
cd apps/desktop/mac
xcodegen -q >"$LOG/xcodegen" 2>&1 || fail "xcodegen" "$LOG/xcodegen"
xcodebuild -project CouchShip.xcodeproj -scheme CouchShip -destination 'platform=macOS' \
  -derivedDataPath "${CS_DD:-$HOME/Library/Developer/CouchShipDD}" -testLanguage zh-Hans test >"$LOG/swift" 2>&1 || fail "swift tests" "$LOG/swift"
grep -E "Executed [0-9]+ tests.*seconds$" "$LOG/swift" | tail -1
# The run above did the layout sweep (LayoutSweepTests) in Simplified Chinese, and that is all a
# change needs. The other languages take about 4 minutes each: only when asked for, CS_ALL_LANGS=1.
if [ "${CS_ALL_LANGS:-}" = "1" ]; then
  for lang in en ja ko fr es; do
    xcodebuild -project CouchShip.xcodeproj -scheme CouchShip -destination 'platform=macOS' \
      -derivedDataPath "${CS_DD:-$HOME/Library/Developer/CouchShipDD}" -only-testing:CouchShipTests/LayoutSweepTests \
      -testLanguage "$lang" test-without-building >"$LOG/sweep" 2>&1 || fail "layout sweep ($lang)" "$LOG/sweep"
    echo "  layout sweep $lang: passed"
  done
fi
cd "$ROOT"

echo "== node"
node --test plugin/src/*.nodetest.ts >"$LOG/node" 2>&1 || fail "node tests" "$LOG/node"
grep -E "^ℹ (pass|fail)" "$LOG/node"

echo "== claude plugin test"
claude plugin test plugin >"$LOG/plugin" 2>&1 || fail "claude plugin test" "$LOG/plugin"
grep -E "^ *[0-9]+ (pass|fail)" "$LOG/plugin"
echo "== all passed"
