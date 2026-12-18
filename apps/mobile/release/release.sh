#!/usr/bin/env bash
# Build the phone release packages with one command. Usage (from anywhere in the repo):
#   apps/mobile/release/release.sh ios|android|all [--upload]
# The version number comes only from apps/mobile/version.json (version → e.g. 1.0.0, build → +1 on every upload).
# Output goes to apps/mobile/build/release/ (not in git). Certificates and keys are read from environment variables; the script contains no keys:
#   iOS signing (manual): the keychain has the company's Apple Distribution certificate, and Xcode has the two provisioning profiles "CouchShip App Store" and "CouchShip Live Activity App Store" installed
#     (download from developer.apple.com › Profiles, put them in ~/Library/Developer/Xcode/UserData/Provisioning Profiles/) → produces a signed .ipa
#     Without the profiles, or with COUCHSHIP_UNSIGNED=1 → produces only an unsigned .xcarchive (contents can be checked, but it cannot be uploaded)
#   iOS upload to TestFlight: --upload needs an App Store Connect API key: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH (.p8).
#     Without that key (only the account holder can request it), use xcrun altool with an app-specific password to upload the .ipa
#   On a computer with neither of the above: COUCHSHIP_SIGN=xcode → Xcode signs automatically with the signed-in developer account (cloud-managed distribution certificate) and uploads with it
#   XCODE_JOBS: how many files to compile at once; if unset Xcode decides
#   Android signing: COUCHSHIP_KEYSTORE_PROPERTIES or ~/.config/couchship/keystore.properties (see android/app/build.gradle)
#     If absent → produces an unsigned AAB
#   Android upload to the Play internal testing track: PLAY_SERVICE_ACCOUNT_JSON (path to the JSON key of a service account that has the "Release" permission in Play Console)
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"   # apps/mobile
OUT="$HERE/build/release"
WHAT="${1:-}"
UPLOAD=0
[ "${2:-}" = "--upload" ] && UPLOAD=1
case "$WHAT" in ios|android|all) ;; *) echo "Usage: $0 ios|android|all [--upload]" >&2; exit 2 ;; esac

VERSION=$(node -p "require('$HERE/version.json').version")
BUILD=$(node -p "require('$HERE/version.json').build")
mkdir -p "$OUT"
echo "CouchShip ${VERSION}（build ${BUILD}）"

ios() {
  cd "$HERE/ios"
  [ -d Pods ] || pod install
  # The patches applied to React Native (ios/patch_rn.rb: crash prevention, pinyin underline) used to be applied only at pod install. Pods are borrowed, and when not reinstalled the patches were missed:
  # 1.0.0 (32) lost the pinyin underline that way, and the fix was gone again. Now every release build applies them again (already-patched files are not patched twice),
  # then checks once more; if even one is missing, no package is built.
  local rn
  rn="$(dirname "$(cd "$HERE" && node -p "require.resolve('react-native/package.json')")")"
  ruby -r ./patch_rn.rb -e 'patch_rn_async_native_errors(ARGV[0]); patch_rn_ime_underline(ARGV[0])' "$rn"
  local f
  for f in ReactCommon/react/nativemodule/core/platform/ios/ReactCommon/RCTTurboModule.mm:CSKeepAsyncNativeError \
    Libraries/Text/TextInput/Multiline/RCTUITextView.mm:CSWithoutInvisibleTextAttributes \
    Libraries/Text/TextInput/Singleline/RCTUITextField.mm:CSWithoutInvisibleTextAttributes \
    React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm:CSWithoutInvisibleTextAttributes \
    ReactCommon/react/renderer/textlayoutmanager/platform/ios/react/renderer/textlayoutmanager/RCTAttributedTextUtils.mm:CSWithoutInvisibleTextAttributes; do
    grep -q "${f#*:}" "$rn/${f%%:*}" || { echo "React Native patch was not applied: $rn/${f%%:*} (see ios/patch_rn.rb); not building a package" >&2; exit 1; }
  done
  local archive="$OUT/CouchShip-$VERSION-$BUILD.xcarchive"
  rm -rf "$archive"
  local common=(-workspace CouchShip.xcworkspace -scheme CouchShip -configuration Release
    -destination 'generic/platform=iOS' -archivePath "$archive" -derivedDataPath "$HERE/build/DerivedData"
    MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD"
    SOURCEMAP_FILE="$OUT/CouchShip-$VERSION-$BUILD.jsbundle.map") # the line numbers in "About › Error log" are mapped back to the source through it; keep it together with the install package
  [ -n "${XCODE_JOBS:-}" ] && common+=(-jobs "$XCODE_JOBS")
  local auth=()
  if [ $UPLOAD = 1 ] && [ "${COUCHSHIP_SIGN:-}" != xcode ]; then
    [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ] && [ -n "${ASC_KEY_PATH:-}" ] || {
      echo "To upload iOS, first set ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH" >&2; exit 1; }
    auth=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
  fi
  if [ "${COUCHSHIP_SIGN:-}" = xcode ]; then
    # On a computer without the private key of the company's distribution certificate and the API key: let Xcode sign automatically with the developer account signed in under "Settings › Accounts",
    # using the distribution certificate managed in Apple's cloud, without creating a certificate locally or changing the provisioning profiles in the console; the upload uses this account too (no ASC_KEY_*).
    local xs=(-allowProvisioningUpdates CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="Apple Development"
      PROVISIONING_PROFILE_SPECIFIER= DEVELOPMENT_TEAM=G5KT4WLLSM)
    xcodebuild archive "${common[@]}" "${xs[@]}"
    local plist="$OUT/ExportOptions.plist"
    /usr/libexec/PlistBuddy -c "Print" "$HERE/release/ExportOptions.plist" >/dev/null
    sed "s/__DESTINATION__/$([ $UPLOAD = 1 ] && echo upload || echo export)/" "$HERE/release/ExportOptions.plist" > "$plist"
    /usr/libexec/PlistBuddy -c "Set :signingStyle automatic" -c "Delete :signingCertificate" -c "Delete :provisioningProfiles" "$plist"
    rm -rf "$OUT/ipa"
    xcodebuild -exportArchive -allowProvisioningUpdates -archivePath "$archive" -exportOptionsPlist "$plist" -exportPath "$OUT/ipa"
    echo "iOS (Xcode automatic signing): $([ $UPLOAD = 1 ] && echo 'uploaded to App Store Connect, find it in TestFlight once processed' || echo "$OUT/ipa")"
  elif [ -z "${COUCHSHIP_UNSIGNED:-}" ] && has_profiles; then
    xcodebuild archive "${common[@]}"
    local plist="$OUT/ExportOptions.plist"
    sed "s/__DESTINATION__/$([ $UPLOAD = 1 ] && echo upload || echo export)/" "$HERE/release/ExportOptions.plist" > "$plist"
    rm -rf "$OUT/ipa"
    # with destination=upload, exportArchive uploads the package straight to App Store Connect (into TestFlight); otherwise it produces the .ipa in $OUT/ipa
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$plist" -exportPath "$OUT/ipa" ${auth[@]+"${auth[@]}"}
    echo "iOS: $([ $UPLOAD = 1 ] && echo 'uploaded to App Store Connect, find it in TestFlight once processed' || echo "$OUT/ipa")"
  else
    [ $UPLOAD = 1 ] && { echo "To upload iOS, first install the certificate and the two provisioning profiles (see the top of this file)" >&2; exit 1; }
    xcodebuild archive "${common[@]}" CODE_SIGNING_ALLOWED=NO
    echo "iOS: unsigned archive ${archive} (to sign, see the top of this file)"
  fi
}

# Whether both provisioning profiles are installed (profiles are signed, but the names inside are plain text)
has_profiles() {
  local dir="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles" name
  for name in 'CouchShip App Store' 'CouchShip Live Activity App Store'; do
    grep -aqrF "<string>$name</string>" "$dir" 2>/dev/null || return 1
  done
}

android() {
  cd "$HERE/android"
  ./gradlew --max-workers=4 bundleRelease
  local aab="$OUT/CouchShip-$VERSION-$BUILD.aab"
  cp app/build/outputs/bundle/release/app-release.aab "$aab"
  node "$HERE/release/check-aab.ts" "$aab"
  if [ $UPLOAD = 1 ]; then
    [ -n "${PLAY_SERVICE_ACCOUNT_JSON:-}" ] || { echo "To upload Android, first set PLAY_SERVICE_ACCOUNT_JSON" >&2; exit 1; }
    node "$HERE/release/play-upload.ts" "$aab" internal
  fi
  echo "Android: $aab"
}

case "$WHAT" in
  ios) ios ;;
  android) android ;;
  all) ios; android ;;
esac
