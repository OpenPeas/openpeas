#!/bin/sh
# One command for a Mac release:
#   apps/desktop/mac/scripts/release.sh <version> [--upload]
# → Release build (app, core for Apple and Intel chips, plugin, all at <version>), signed, the dmg
# people download, the zip Sparkle updates with, and appcast.xml listing the zips with their EdDSA
# signatures. Output: $RELEASE_DIR (default ~/Library/Developer/CouchShipRelease), one folder for
# every version so the appcast keeps the older entries.
#
# Signing: scripts/sign-app.sh: SIGN_ID when set ("-" for ad hoc), otherwise the company's Developer ID,
# ad hoc on a Mac without it. Notarizing: NOTARY_PROFILE (an `xcrun notarytool store-credentials`
# profile); skipped when not set.
# Update signatures: Sparkle's EdDSA key in the login keychain, account "couchship" (never in the
# repo; generate_keys --account couchship -x <file> exports it for a backup). Sparkle's tools:
# SPARKLE_BIN (default ~/Library/Developer/Sparkle-2.10.1/bin).
# Feed: FEED_PREFIX is where the zips are downloaded from (default the website's downloads/).
# --upload: copies the dmg, the zip and appcast.xml to the website's S3 downloads/ and invalidates
# CloudFront (BUCKET, DIST_ID, AWS_ACCOUNT: environment or ~/.config/couchship/release.env; aws CLI logged in).
# Not run without --upload.
# Every installed CouchShip checks that feed (Info.plist SUFeedURL), so --upload first checks, before
# building, everything a public update needs, and stops on the first thing missing (2026-12-08):
# the Sparkle key in this keychain must be the one whose public half is SUPublicEDKey (otherwise every
# installed app refuses the update), the Developer ID, NOTARY_PROFILE, the website's AWS account; after
# the build the core must run on Apple and Intel chips. Builds without --upload (the local swaps,
# scripts/swap_couchship.sh) go to zips/ and never into the public feed; public releases are kept in
# feed/ and only they are listed in the appcast that is uploaded.
set -eu
V="${1:?usage: release.sh <version> [--upload]}"
UPLOAD="${2:-}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
OUT="${RELEASE_DIR:-$HOME/Library/Developer/CouchShipRelease}"
DD="${CS_DD_RELEASE:-$HOME/Library/Developer/CouchShipDD-release}"
SPARKLE_BIN="${SPARKLE_BIN:-$HOME/Library/Developer/Sparkle-2.10.1/bin}"
FEED_PREFIX="${FEED_PREFIX:-https://couchship.com/downloads/}"
# Where --upload publishes. No defaults in the repository: BUCKET, DIST_ID and AWS_ACCOUNT come from the
# environment or from ~/.config/couchship/release.env (KEY=value lines, kept on the release machine only).
RELEASE_ENV="${RELEASE_ENV:-$HOME/.config/couchship/release.env}"
# A value given in the environment wins over the file's.
ENV_BUCKET="${BUCKET:-}"; ENV_DIST_ID="${DIST_ID:-}"; ENV_AWS_ACCOUNT="${AWS_ACCOUNT:-}"
# shellcheck disable=SC1090
[ -f "$RELEASE_ENV" ] && . "$RELEASE_ENV"
BUCKET="${ENV_BUCKET:-${BUCKET:-}}"
DIST_ID="${ENV_DIST_ID:-${DIST_ID:-}}"
AWS_ACCOUNT="${ENV_AWS_ACCOUNT:-${AWS_ACCOUNT:-}}"
export PATH="$HOME/.cargo/bin:$PATH"
mkdir -p "$OUT/zips"

# The public half of the update key the apps carry (project.yml), and the one in this keychain.
WANT_KEY="$(sed -n 's/^ *SUPublicEDKey: *\([A-Za-z0-9+\/=]*\).*/\1/p' "$HERE/project.yml")"
# Empty when there is none (generate_keys -p only reads; it prints its error on stdout and exits 1).
have_key() { k="$("$SPARKLE_BIN/generate_keys" --account couchship -p 2>/dev/null)" && printf '%s' "$k" | tail -1 | tr -d '[:space:]'; return 0; }

if [ "$UPLOAD" = "--upload" ]; then
  echo "== preflight for a public release"
  [ -x "$SPARKLE_BIN/generate_appcast" ] || { echo "Sparkle's tools are not in $SPARKLE_BIN"; exit 1; }
  [ "$(have_key)" = "$WANT_KEY" ] || { echo "the update key in this keychain (account couchship) is missing or is not the one SUPublicEDKey names; installed apps would refuse this update (checklist 1.5)"; exit 1; }
  security find-identity -v -p codesigning | grep -q "Developer ID Application" || { echo "no Developer ID Application certificate in this keychain (checklist 1.1)"; exit 1; }
  [ -n "${NOTARY_PROFILE:-}" ] || { echo "NOTARY_PROFILE is not set (checklist 1.2)"; exit 1; }
  xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null || { echo "notary profile $NOTARY_PROFILE does not work (checklist 1.2)"; exit 1; }
  [ -n "$BUCKET" ] && [ -n "$DIST_ID" ] && [ -n "$AWS_ACCOUNT" ] || { echo "BUCKET, DIST_ID and AWS_ACCOUNT are not set (environment or $RELEASE_ENV)"; exit 1; }
  [ "$(aws sts get-caller-identity --query Account --output text)" = "$AWS_ACCOUNT" ] || { echo "aws is not logged in to the website's account $AWS_ACCOUNT"; exit 1; }
  [ "${SIGN_ID:-}" != "-" ] || { echo "SIGN_ID=- (ad hoc) cannot be published"; exit 1; }
  [ "${COUCHSHIP_CORE_NATIVE:-}" != "1" ] || { echo "COUCHSHIP_CORE_NATIVE=1 builds the core for Apple chips only; a public release needs Intel too"; exit 1; }
  echo "preflight ok"
fi

echo "== build $V"
cd "$HERE"
xcodegen -q >/dev/null
xcodebuild -project CouchShip.xcodeproj -scheme CouchShip -configuration Release -destination 'generic/platform=macOS' \
  -derivedDataPath "$DD" MARKETING_VERSION="$V" CURRENT_PROJECT_VERSION="$V" build 2>&1 \
  | grep -E "error:|\*\* BUILD" || true
APP="$DD/Build/Products/Release/CouchShip.app"
[ -d "$APP" ] || { echo "no app built"; exit 1; }
STAGE="$OUT/$V"
rm -rf "$STAGE" && mkdir -p "$STAGE"
ditto "$APP" "$STAGE/CouchShip.app"
A="$STAGE/CouchShip.app"
# Every piece the same version.
[ "$(defaults read "$A/Contents/Info.plist" CFBundleShortVersionString)" = "$V" ] || { echo "app version wrong"; exit 1; }
grep -q "\"version\": \"$V\"" "$A/Contents/Resources/plugin/couchship/.claude-plugin/plugin.json" || { echo "plugin version wrong"; exit 1; }
lipo -archs "$A/Contents/MacOS/couchship-core"
# The helper (2026-12-07; sessions.mjs 2026-12-08, the tasks from before CouchShip): Node for Apple
# chips and both scripts, or the release has none.
[ "$(lipo -archs "$A/Contents/Resources/helper/node" 2>/dev/null)" = "arm64" ] && [ -f "$A/Contents/Resources/helper/models.mjs" ] \
  && [ -f "$A/Contents/Resources/helper/sessions.mjs" ] \
  || { echo "model helper missing"; exit 1; }

echo "== sign"
"$HERE/scripts/sign-app.sh" "$A" --release
# The identity the app got, for the dmg below ("-" when it was signed ad hoc).
SIGN_ID="$(codesign -dvv "$A" 2>&1 | sed -n 's/^Authority=\(Developer ID Application: .*\)/\1/p')"
if [ -z "$SIGN_ID" ]; then
  SIGN_ID="-"
fi
codesign --verify --deep --strict "$A" && echo "signature ok"

# The app itself gets notarized and stapled first, so the copy people drag out of the dmg (and the one
# Sparkle unpacks) opens without a network check; only then are the zip and the dmg made from it.
ZIP="$OUT/zips/CouchShip-$V.zip"
rm -f "$ZIP"
if [ -n "${NOTARY_PROFILE:-}" ]; then
  echo "== notarize the app"
  ditto -c -k --keepParent "$A" "$ZIP"
  xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_PROFILE" --wait | tee "$STAGE/notary-app.txt"
  grep -q "status: Accepted" "$STAGE/notary-app.txt" || { echo "app notarization not accepted"; exit 1; }
  xcrun stapler staple "$A"
  rm -f "$ZIP"
else
  echo "== notarize: skipped (no NOTARY_PROFILE; needs the Apple developer account)"
fi

echo "== zip and dmg"
ditto -c -k --keepParent "$A" "$ZIP"
DMG="$STAGE/CouchShip-$V.dmg"
SRC="$STAGE/dmg"
mkdir -p "$SRC" && ditto "$A" "$SRC/CouchShip.app" && ln -sf /Applications "$SRC/Applications"
hdiutil create -quiet -volname "OpenPeas" -srcfolder "$SRC" -ov -format UDZO "$DMG"
rm -rf "$SRC"
if [ "$SIGN_ID" != "-" ]; then codesign --force --timestamp --sign "$SIGN_ID" "$DMG"; fi

if [ -n "${NOTARY_PROFILE:-}" ]; then
  echo "== notarize the dmg"
  xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait | tee "$STAGE/notary-dmg.txt"
  grep -q "status: Accepted" "$STAGE/notary-dmg.txt" || { echo "dmg notarization not accepted"; exit 1; }
  xcrun stapler staple "$DMG"
fi

if [ "$UPLOAD" != "--upload" ]; then
  # A local build (swap_couchship.sh): an appcast only when this Mac has the update key, for a local test feed.
  if [ -n "$(have_key)" ]; then
    echo "== appcast (local, zips/)"
    "$SPARKLE_BIN/generate_appcast" --account couchship --download-url-prefix "$FEED_PREFIX" -o "$OUT/appcast.xml" "$OUT/zips"
  else
    echo "== appcast: skipped (no update key on this Mac; not needed for a local build)"
  fi
  echo "== done: $DMG"
  exit 0
fi

echo "== check the public build"
[ "$SIGN_ID" != "-" ] || { echo "the app is not signed with a Developer ID"; exit 1; }
[ "$(lipo -archs "$A/Contents/MacOS/couchship-core")" = "x86_64 arm64" ] || { echo "the core is not built for both chips"; exit 1; }
xcrun stapler validate "$A" && xcrun stapler validate "$DMG"
spctl -a -vv -t install "$DMG" 2>&1 | grep -q "Notarized Developer ID" || { echo "the dmg is not accepted as notarized"; exit 1; }

echo "== appcast (public, feed/)"
FEED="$OUT/feed"
mkdir -p "$FEED"
# Older public releases stay listed: on a Mac that has not published before, start from the live appcast.
if [ ! -f "$FEED/appcast.xml" ]; then
  code="$(curl -s -o "$FEED/appcast.xml" -w '%{http_code}' "${FEED_PREFIX}appcast.xml" || true)"
  [ "$code" = "200" ] || rm -f "$FEED/appcast.xml"
fi
cp "$ZIP" "$FEED/"
"$SPARKLE_BIN/generate_appcast" --account couchship --download-url-prefix "$FEED_PREFIX" -o "$FEED/appcast.xml" "$FEED"
grep -q "<sparkle:shortVersionString>$V</sparkle:shortVersionString>" "$FEED/appcast.xml" || { echo "appcast has no $V"; exit 1; }
grep -c "<item>" "$FEED/appcast.xml" | xargs echo "items:"

echo "== upload"
aws s3 cp "$DMG" "s3://$BUCKET/downloads/CouchShip-$V.dmg"
# The zip and the deltas generate_appcast made (the appcast points at both), before the appcast itself.
aws s3 sync "$FEED" "s3://$BUCKET/downloads/" --exclude appcast.xml --exclude '.*'
aws s3 cp "$DMG" "s3://$BUCKET/downloads/CouchShip.dmg" --cache-control max-age=300
# Both names: the website links to OpenPeas.dmg; CouchShip.dmg stays for the links already out there.
aws s3 cp "$DMG" "s3://$BUCKET/downloads/OpenPeas.dmg" --cache-control max-age=300
aws s3 cp "$FEED/appcast.xml" "s3://$BUCKET/downloads/appcast.xml" --content-type application/xml --cache-control max-age=300
aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths "/downloads/appcast.xml" "/downloads/CouchShip.dmg" "/downloads/OpenPeas.dmg" >/dev/null

echo "== check online"
sleep 20
for u in appcast.xml "CouchShip-$V.zip" CouchShip.dmg OpenPeas.dmg; do
  code="$(curl -s -o /dev/null -w '%{http_code}' -I "${FEED_PREFIX}$u")"
  echo "  $code ${FEED_PREFIX}$u"
  [ "$code" = "200" ] || { echo "not reachable (CloudFront function v7 live? tools/cloudfront/README.md)"; exit 1; }
done
curl -s "${FEED_PREFIX}appcast.xml" | grep -q "<sparkle:shortVersionString>$V<" || echo "  appcast online does not list $V yet (cache, a few minutes)"
echo "== done: $DMG, online at ${FEED_PREFIX}OpenPeas.dmg"
# A reminder, never a failure: is the public repository behind this release? (docs/github.md section 10)
[ -f "$ROOT/scripts/public_repo_status.py" ] && python3 -I "$ROOT/scripts/public_repo_status.py" || true
