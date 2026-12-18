#!/usr/bin/env bash
# Build a phone test package that connects to staging (for the unified-ID real-device walkthrough). The product code is not changed:
# before compiling, the hard-coded "official server" in a few places of the app is temporarily switched to staging, and switched back right after the build (switching back relies on git checkout, so those files must be clean).
#   apps/mobile/release/staging-build.sh android            # produces a signed APK (install directly, not through a store)
#   apps/mobile/release/staging-build.sh ios [--upload]     # same as release.sh ios: signing needs the two "CouchShip App Store" provisioning profiles, --upload sends it to TestFlight
# What is switched: OFFICIAL_BASE in services/api.ts, OFFICIAL_ID_SERVER in people/store.ts, OFFICIAL_SERVER in people/chatView.ts,
# and HOME_SERVER in people/qr.ts. This way the phone treats staging as the official server: claiming an ID, "I'm still here", the QR code and the destination of a move are all on staging, and nothing touches the production server.
# What is not switched: web links (couchship.com/u/…, /add, /pair) still point to the production website, so "tap a link to add a person" does not work on staging; use entering an ID or scanning in person.
# The version number follows apps/mobile/version.json; before uploading to TestFlight, increase build by one (it must not repeat one already uploaded).
# The Android package is signed with the upload key, which differs from the one the store installs: after installing this package, remove it before installing the store version.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"   # apps/mobile
STAGING=https://api-staging.couchship.com
WHAT=${1:-}
case "$WHAT" in ios | android) ;; *) echo "Usage: $0 ios [--upload] | android" >&2; exit 2 ;; esac
FILES=(src/services/api.ts src/people/store.ts src/people/chatView.ts src/people/qr.ts)
cd "$HERE"
git diff --quiet -- "${FILES[@]}" || { echo "These files have uncommitted changes; commit them or set them aside first: ${FILES[*]}" >&2; exit 1; }
restore() { git -C "$HERE" checkout -- "${FILES[@]}"; }
trap restore EXIT
sed -i '' "s#^export const OFFICIAL_BASE = .*#export const OFFICIAL_BASE = '$STAGING';#" src/services/api.ts
sed -i '' "s#^const OFFICIAL_ID_SERVER = 'https://api.couchship.com';#const OFFICIAL_ID_SERVER = '$STAGING';#" src/people/store.ts
sed -i '' "s#^export const OFFICIAL_SERVER = 'https://api.couchship.com';#export const OFFICIAL_SERVER = '$STAGING';#" src/people/chatView.ts
sed -i '' "s#^export const HOME_SERVER = 'https://api.couchship.com';#export const HOME_SERVER = '$STAGING';#" src/people/qr.ts
# Only continue to the build once all four are switched (stop if the code changed and sed did not match)
n=$(grep -c "$STAGING" "${FILES[@]}" | awk -F: '{s += $2} END {print s}')
[ "$n" -ge 4 ] || { echo "Only $n switched (need 4); the code may have changed, take a look at this script" >&2; exit 1; }
VERSION=$(node -p "require('$HERE/version.json').version")
BUILD=$(node -p "require('$HERE/version.json').build")
OUT="$HERE/build/release"
mkdir -p "$OUT"
echo "Test package connected to staging: ${VERSION} (${BUILD}), official server = $STAGING"
if [ "$WHAT" = android ]; then
  cd "$HERE/android"
  ./gradlew --max-workers=2 assembleRelease
  apk="$OUT/OpenPeas-staging-$VERSION-$BUILD.apk"
  cp app/build/outputs/apk/release/app-release.apk "$apk"
  # The script in the package really is the staging one: it has the staging address and not the production api.couchship.com (Hermes bytecode, each string stored once; do not use grep -q, since exiting early makes unzip report an error)
  b=$(mktemp); unzip -p "$apk" assets/index.android.bundle >"$b"
  s=$(grep -ao "api-staging\.couchship\.com" "$b" | wc -l); p=$(grep -ao "//api\.couchship\.com" "$b" | wc -l); rm -f "$b"
  [ "$s" -ge 1 ] && [ "$p" -eq 0 ] || { echo "The script in the package is not the staging one (staging $s, production $p); do not use it" >&2; exit 1; }
  echo "Android: $apk"
else
  bash "$HERE/release/release.sh" ios "${2:-}"
fi
