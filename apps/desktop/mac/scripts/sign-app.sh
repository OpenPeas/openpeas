#!/bin/sh
# Sign a built CouchShip.app, inside out (Sparkle's helpers, the media tool, the core, then the app).
#   apps/desktop/mac/scripts/sign-app.sh <CouchShip.app> [--release]
#
# Why every local build is signed with the Developer ID too (2026-12-02): macOS remembers an "Allow"
# (for example "CouchShip would like to access files on a removable volume", the repo being on an
# external disk) by the app's signature. An ad hoc signature is a fingerprint of that one build, so
# every swapped-in build asked again. With the Developer ID, macOS knows it is the same app from the
# same team and asks once.
#
# Identity: SIGN_ID when set ("-" means ad hoc on purpose); otherwise the company's Developer ID.
# A machine without that identity in its keychain gets ad hoc, with a note, and works as before.
# --release: hardened runtime and a secure timestamp, as notarizing needs (release.sh). Without it
# neither is added, so a local build behaves as it did and signing needs no network.
set -eu
A="${1:?usage: sign-app.sh <CouchShip.app> [--release]}"
MODE="${2:-}"
ENT="$(cd "$(dirname "$0")" && pwd)/CouchShip.entitlements"
# The helper's Node (2026-12-07; it also runs sessions.mjs, 2026-12-08): JIT under the hardened
# runtime, nothing else. Its two scripts are resources, sealed with the app.
NODE_ENT="$(cd "$(dirname "$0")" && pwd)/node.entitlements"
DEFAULT_ID="Developer ID Application: Contrarian Algorithms LLC (G5KT4WLLSM)"
ID="${SIGN_ID:-$DEFAULT_ID}"

adhoc() { codesign --force --deep --sign - "$A"; echo "signed ad hoc: $A"; }

if [ "$ID" = "-" ]; then adhoc; exit 0; fi

if [ "$MODE" = "--release" ]; then set -- --options runtime --timestamp; else set -- --timestamp=none; fi
sign() { codesign --force "$@" --sign "$ID" "$TARGET"; }
signed_all() {
  IFS='
'
  for TARGET in $(find "$A/Contents/Frameworks" \( -name "*.xpc" -o -name "Autoupdate" -o -name "Updater.app" \) 2>/dev/null) \
    "$A/Contents/Frameworks/Sparkle.framework" "$A/Contents/Resources/helper/node" \
    "$A/Contents/MacOS/couchship-media" "$A/Contents/MacOS/couchship-apart" "$A/Contents/MacOS/couchship-core" "$A"; do
    [ -e "$TARGET" ] || continue
    # Only the app itself asks Terminal and iTerm2 for a tab (TheirTerminal.swift): a notarized app is
    # not even allowed to ask without it.
    if [ "$TARGET" = "$A/Contents/Resources/helper/node" ]; then
      sign "$@" --entitlements "$NODE_ENT" 2>/dev/null || return 1
    elif [ "$TARGET" = "$A" ]; then
      sign "$@" --entitlements "$ENT" 2>/dev/null || return 1
    else
      sign "$@" 2>/dev/null || return 1
    fi
  done
}
if signed_all "$@"; then
  echo "signed with $ID: $A"
elif [ -z "${SIGN_ID:-}" ]; then
  echo "no \"$ID\" on this Mac; signing ad hoc (macOS will ask for its permissions again after each new build)"
  adhoc
else
  echo "signing with $ID failed" >&2
  exit 1
fi
