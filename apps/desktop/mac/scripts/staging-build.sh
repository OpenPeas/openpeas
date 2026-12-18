#!/usr/bin/env bash
# Builds a Mac test package that talks to staging, for two people to test the clone chat, handing off tasks and the unified ID on their own Macs:
#   apps/desktop/mac/scripts/staging-build.sh <version>      # use 1.0.9xx (reserved for staging test builds, apart from release versions)
# Like the phone's apps/mobile/release/staging-build.sh: product code is not changed; before building, the spots below are swapped temporarily and restored with git checkout afterwards
# (so these files must be clean). Each spot must be swapped exactly once; if one does not match, stop and do not build.
#
# Coexists with the release OpenPeas (installing does not overwrite it and does not touch its pairing or data):
#   - bundle id com.couchship.mac.staging, app name "OpenPeas Staging.app", shown as "OpenPeas Staging" in the UI (with a localized Chinese name):
#     it can sit in Applications next to CouchShip.app (the first-launch "move to Applications" only moves by its own file name); preferences, login item and system permissions are all separate.
#   - data directory ~/Library/Application Support/OpenPeas-staging (release uses .../CouchShip); the lock, socket, database and logs all live inside it.
#   - keychain entries use the service name OpenPeas-staging (release uses CouchShip), so device identity, contact keys and send counters are separate.
#   - no plugin install and no change to ~/.claude: the core config has no plugin_market (there is no installer; "Install" in first-time setup just moves on one step).
#     The task windows it opens carry --plugin-dir <the plugin bundled in the app> and --settings turning off the installed couchship@couchship-local,
#     so the window has only this build's plugin and talks to the staging core (the core passes COUCHSHIP_DATA_DIR);
#     Claude Code windows the user opens by hand still connect to the release build only.
#   - auto-update is off: SUFeedURL points at a staging address that does not exist, no automatic checks, AppUpdater.start() returns at once.
#   - official server and registry = https://api-staging.couchship.com (Pairing.swift officialServer, service.rs DEFAULT_SERVER).
# Not swapped: website links (openpeas.com/u/...) still point at the production site, so "add a person by link" does not work on staging; use the ID field or scan a code.
#
# Signing and notarization follow release.sh: company Developer ID (scripts/sign-app.sh --release); with NOTARY_PROFILE set, the app and dmg are notarized and stapled,
# otherwise it is only signed (on another Mac, the first launch needs a right-click "Open"). The core is built for both chip types (the partner's Mac can be either).
# Output: $RELEASE_DIR (default ~/Library/Developer/CouchShipRelease-staging)/<version>/OpenPeas-Staging-<version>.dmg
set -euo pipefail
V="${1:?usage: staging-build.sh <version, e.g. 1.0.901>}"
case "$V" in 1.0.9[0-9][0-9]) ;; *) echo "A staging test build uses version 1.0.9xx (apart from release versions); got $V" >&2; exit 2 ;; esac
HERE="$(cd "$(dirname "$0")/.." && pwd)"   # apps/desktop/mac
ROOT="$(cd "$HERE/../../.." && pwd)"
STAGING=https://api-staging.couchship.com
OUT="${RELEASE_DIR:-$HOME/Library/Developer/CouchShipRelease-staging}"
DD="${CS_DD_STAGING:-$HOME/Library/Developer/CouchShipDD-staging}"
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:$PATH"

FILES=(
  apps/desktop/mac/project.yml
  apps/desktop/mac/CouchShip/Info.plist   # xcodegen rewrites it from project.yml
  apps/desktop/mac/CouchShip/Pairing.swift
  apps/desktop/mac/CouchShip/CoreClient.swift
  apps/desktop/mac/CouchShip/Updater.swift
  apps/desktop/mac/CouchShip/en.lproj/InfoPlist.strings
  apps/desktop/mac/CouchShip/zh-Hans.lproj/InfoPlist.strings
  apps/desktop/mac/CouchShip/ja.lproj/InfoPlist.strings
  apps/desktop/mac/CouchShip/ko.lproj/InfoPlist.strings
  apps/desktop/mac/CouchShip/fr.lproj/InfoPlist.strings
  apps/desktop/mac/CouchShip/es.lproj/InfoPlist.strings
  crates/core/src/pairing/service.rs
  crates/core/src/daemon.rs
  crates/core/src/people.rs
  crates/core/src/hookcmd.rs
  crates/core/src/engine.rs
  plugin/hooks/register.tsx
)
cd "$ROOT"
git diff --quiet -- "${FILES[@]}" || { echo "These files have uncommitted changes; commit or set them aside first:" >&2; git diff --name-only -- "${FILES[@]}" >&2; exit 1; }
restore() { git -C "$ROOT" checkout -- "${FILES[@]}"; }
trap restore EXIT

# One swap each: (file, original, replacement). The original must appear in the file exactly once, otherwise stop.
python3 -I - "$ROOT" "$STAGING" <<'PY'
import sys, pathlib
root, staging = pathlib.Path(sys.argv[1]), sys.argv[2]
DIR = "Library/Application Support/OpenPeas-staging"
KC = "OpenPeas-staging"
swaps = [
  # Official server and registry
  ("apps/desktop/mac/CouchShip/Pairing.swift",
   'static let officialServer = "https://api.couchship.com"',
   f'static let officialServer = "{staging}"'),
  ("crates/core/src/pairing/service.rs",
   'pub const DEFAULT_SERVER: &str = "https://api.couchship.com";',
   f'pub const DEFAULT_SERVER: &str = "{staging}";'),
  # Data directory
  ("apps/desktop/mac/CouchShip/Pairing.swift",
   'appendingPathComponent("Library/Application Support/CouchShip")',
   f'appendingPathComponent("{DIR}")'),
  ("apps/desktop/mac/CouchShip/CoreClient.swift",
   'return home + "/Library/Application Support/CouchShip/run/ui.sock"',
   f'return home + "/{DIR}/run/ui.sock"'),
  ("crates/core/src/daemon.rs",
   'Ok(PathBuf::from(home).join("Library/Application Support/CouchShip"))',
   f'Ok(PathBuf::from(home).join("{DIR}"))'),
  ("crates/core/src/hookcmd.rs",
   '.join("Library/Application Support/CouchShip")',
   f'.join("{DIR}")'),
  ("plugin/hooks/register.tsx",
   "?? `${home}/Library/Application Support/CouchShip`",
   "?? `${home}/" + DIR + "`"),
  # What the release and staging builds run themselves (daily suggestions) do not count as tasks a person opened
  ("crates/core/src/engine.rs",
   '|| cwd.contains("/Library/Application Support/CouchShip/")',
   f'|| cwd.contains("/Library/Application Support/CouchShip/") || cwd.contains("/{DIR}/")'),
  # Keychain
  ("crates/core/src/daemon.rs",
   'None | Some("keychain") => Box::new(crate::pairing::store::Keychain::new(\n            "CouchShip",',
   f'None | Some("keychain") => Box::new(crate::pairing::store::Keychain::new(\n            "{KC}",'),
  ("crates/core/src/daemon.rs",
   '_ => Box::new(crate::pairing::store::Keychain::new(\n            "CouchShip",',
   f'_ => Box::new(crate::pairing::store::Keychain::new(\n            "{KC}",'),
  ("crates/core/src/people.rs",
   'KeychainSecrets::new("CouchShip", "people-keys")',
   f'KeychainSecrets::new("{KC}", "people-keys")'),
  ("crates/core/src/people.rs",
   'KeychainSeqVault::new("CouchShip", "people-seq")',
   f'KeychainSeqVault::new("{KC}", "people-seq")'),
  # No plugin install and no change to ~/.claude; task windows use only the plugin bundled in the app. The config is rewritten on every launch (the plugin path follows where the app is).
  ("apps/desktop/mac/CouchShip/Pairing.swift",
   '"plugin_market": market.path,',
   '"claude_args": ["--plugin-dir", market.appendingPathComponent("couchship").path, '
   '"--settings", "{\\"enabledPlugins\\":{\\"couchship@couchship-local\\":false}}"],'),
  ("apps/desktop/mac/CouchShip/Pairing.swift",
   'if !fm.fileExists(atPath: cfg.path) {\n            let market',
   'if true {\n            let market'),
  # Turn auto-update off
  ("apps/desktop/mac/CouchShip/Updater.swift",
   'func start() {\n',
   'func start() {\n        if true { return } // staging test build: no update checks, no auto-update\n'),
  ("apps/desktop/mac/project.yml",
   'SUFeedURL: https://couchship.com/downloads/appcast.xml',
   f'SUFeedURL: {staging}/no-mac-updates/appcast.xml'),
  ("apps/desktop/mac/project.yml",
   'SUEnableAutomaticChecks: true',
   'SUEnableAutomaticChecks: false'),
  # bundle id and name
  ("apps/desktop/mac/project.yml",
   'PRODUCT_BUNDLE_IDENTIFIER: com.couchship.mac\n',
   'PRODUCT_BUNDLE_IDENTIFIER: com.couchship.mac.staging\n'),
  ("apps/desktop/mac/project.yml",
   'CFBundleDisplayName: CouchShip\n',
   'CFBundleDisplayName: OpenPeas 预发\n'),  # zh-ok: zh-Hans app/volume name
]
for lang in ["en", "zh-Hans", "ja", "ko", "fr", "es"]:
    name = "OpenPeas 预发" if lang == "zh-Hans" else "OpenPeas Staging"  # zh-ok: zh-Hans app/volume name
    f = f"apps/desktop/mac/CouchShip/{lang}.lproj/InfoPlist.strings"
    swaps.append((f, '"CFBundleDisplayName" = "OpenPeas";', f'"CFBundleDisplayName" = "{name}";'))
    swaps.append((f, '"CFBundleName" = "OpenPeas";', f'"CFBundleName" = "{name}";'))
bad = 0
for f, old, new in swaps:
    p = root / f
    t = p.read_text()
    n = t.count(old)
    if n != 1:
        print(f"does not match ({n} times): {f}: {old!r}", file=sys.stderr); bad += 1; continue
    p.write_text(t.replace(old, new))
if bad:
    print(f"{bad} swaps did not apply; the code may have changed, take a look at this script", file=sys.stderr); sys.exit(1)
print(f"swapped {len(swaps)} spots")
PY
# After all swaps, these files must no longer contain the production server
if grep -n "api\.couchship\.com" apps/desktop/mac/CouchShip/Pairing.swift crates/core/src/pairing/service.rs | grep -v "^\S*:[0-9]*: *//"; then
  echo "The production server address is still there" >&2; exit 1
fi

echo "== Building $V (official server = $STAGING)"
cd "$HERE"
xcodegen -q >/dev/null
xcodebuild -project CouchShip.xcodeproj -scheme CouchShip -configuration Release -destination 'generic/platform=macOS' \
  -derivedDataPath "$DD" MARKETING_VERSION="$V" CURRENT_PROJECT_VERSION="$V" build 2>&1 \
  | grep -E "error:|\*\* BUILD" || true
BUILT="$DD/Build/Products/Release/CouchShip.app"
[ -d "$BUILT" ] || { echo "Build failed" >&2; exit 1; }
# Restore right after building (below only the built app is used)
restore; trap - EXIT
STAGE="$OUT/$V"
rm -rf "$STAGE" && mkdir -p "$STAGE"
A="$STAGE/OpenPeas Staging.app"
ditto "$BUILT" "$A"

echo "== Checking the package"
P="$A/Contents/Info.plist"
[ "$(defaults read "$P" CFBundleIdentifier)" = "com.couchship.mac.staging" ] || { echo "Wrong bundle id" >&2; exit 1; }
[ "$(defaults read "$P" CFBundleShortVersionString)" = "$V" ] || { echo "Wrong version" >&2; exit 1; }
[ "$(defaults read "$P" SUEnableAutomaticChecks)" = "0" ] || { echo "Auto-update is not off" >&2; exit 1; }
[[ "$(defaults read "$P" SUFeedURL)" == *api-staging* ]] || { echo "Update address was not swapped" >&2; exit 1; }
[ "$(lipo -archs "$A/Contents/MacOS/couchship-core")" = "x86_64 arm64" ] || { echo "The core does not have both chip types" >&2; exit 1; }
for bin in "$A/Contents/MacOS/couchship-core" "$A/Contents/MacOS/CouchShip"; do
  s=$(strings -a "$bin" | grep -c "api-staging\.couchship\.com" || true)
  p=$(strings -a "$bin" | grep -c "api\.couchship\.com" || true)
  [ "$s" -ge 1 ] && [ "$p" -eq 0 ] || { echo "$(basename "$bin"): staging $s, production $p, do not use" >&2; exit 1; }
  d=$(strings -a "$bin" | grep -c "OpenPeas-staging" || true)   # not grep -q: it exits early and pipefail would count that as a failure
  [ "$d" -ge 1 ] || { echo "$(basename "$bin") has no staging data directory" >&2; exit 1; }
  echo "  $(basename "$bin"): staging address $s times, production address 0 times"
done
# The whole package (plugin and helper scripts included) must have no production server
if grep -rlI "api\.couchship\.com" "$A" 2>/dev/null | grep .; then echo "The package still has the production server address" >&2; exit 1; fi
grep -q "OpenPeas-staging" "$A/Contents/Resources/plugin/couchship/hooks/register.tsx" || { echo "The plugin data directory was not swapped" >&2; exit 1; }
grep -q "\"version\": \"$V\"" "$A/Contents/Resources/plugin/couchship/.claude-plugin/plugin.json" || { echo "Wrong plugin version" >&2; exit 1; }

echo "== Signing"
"$HERE/scripts/sign-app.sh" "$A" --release
SIGN_ID="$(codesign -dvv "$A" 2>&1 | sed -n 's/^Authority=\(Developer ID Application: .*\)/\1/p')"
[ -n "$SIGN_ID" ] || { echo "Not signed with a Developer ID (another Mac cannot open it)" >&2; exit 1; }
codesign --verify --deep --strict "$A" && echo "Signature OK"

if [ -n "${NOTARY_PROFILE:-}" ]; then
  echo "== Notarizing the app"
  Z="$STAGE/notary.zip"
  ditto -c -k --keepParent "$A" "$Z"
  xcrun notarytool submit "$Z" --keychain-profile "$NOTARY_PROFILE" --wait | tee "$STAGE/notary-app.txt"
  grep -q "status: Accepted" "$STAGE/notary-app.txt" || { echo "App notarization failed" >&2; exit 1; }
  xcrun stapler staple "$A"
  rm -f "$Z"
else
  echo "== Notarization: skipped (NOTARY_PROFILE not set)"
fi

echo "== dmg"
DMG="$STAGE/OpenPeas-Staging-$V.dmg"
SRC="$STAGE/dmg"
mkdir -p "$SRC" && ditto "$A" "$SRC/OpenPeas Staging.app" && ln -sf /Applications "$SRC/Applications"
hdiutil create -quiet -volname "OpenPeas 预发 $V" -srcfolder "$SRC" -ov -format UDZO "$DMG"  # zh-ok: zh-Hans app/volume name
rm -rf "$SRC"
codesign --force --timestamp --sign "$SIGN_ID" "$DMG"
if [ -n "${NOTARY_PROFILE:-}" ]; then
  echo "== Notarizing the dmg"
  xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait | tee "$STAGE/notary-dmg.txt"
  grep -q "status: Accepted" "$STAGE/notary-dmg.txt" || { echo "dmg notarization failed" >&2; exit 1; }
  xcrun stapler staple "$DMG"
  xcrun stapler validate "$A" && xcrun stapler validate "$DMG"
  [[ "$(spctl -a -vv -t install "$DMG" 2>&1)" == *"Notarized Developer ID"* ]] || { echo "dmg is not seen as notarized" >&2; exit 1; }
fi
shasum -a 256 "$DMG" | tee "$DMG.sha256"
du -h "$DMG"
echo "== Done: $DMG"
