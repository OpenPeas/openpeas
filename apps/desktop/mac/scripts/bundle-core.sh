#!/bin/sh
# Puts the core and the plugin into the app:
#   Contents/MacOS/couchship-core, Contents/Resources/plugin/ (a marketplace folder: the plugin and
#   its .claude-plugin/marketplace.json, install.rs write_market's layout).
# Release: the core for Apple and Intel chips, merged with lipo (macOS 14 on both, architecture
# 2). Debug: the cargo debug build of this Mac's chip. Skip with COUCHSHIP_SKIP_CORE=1 (and in previews).
set -eu
[ "${COUCHSHIP_SKIP_CORE:-}" = "1" ] && exit 0
# Xcode's live previews (CouchShip/Previews.swift) draw the windows only; no core needed.
[ "${ENABLE_PREVIEWS:-NO}" = "YES" ] && exit 0
ROOT="$(cd "${PROJECT_DIR}/../../.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"
# Newer Xcode builds its previews as an ordinary Debug build (ENABLE_PREVIEWS stays NO), so a Mac
# without Rust, opening the project only to look at the previews, would fail here: a Debug build
# without cargo goes on without the core. A Release build still needs it.
if [ "${CONFIGURATION}" != "Release" ] && ! command -v cargo >/dev/null 2>&1; then
  echo "warning: cargo not found; this Debug build has no core (fine for Xcode previews)"
  exit 0
fi
export MACOSX_DEPLOYMENT_TARGET=14.0
APP="${TARGET_BUILD_DIR}/${WRAPPER_NAME}"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cd "$ROOT"
# One version for the app, the core and the plugin: the core reads
# COUCHSHIP_VERSION at build time (ui.rs VERSION, engine CORE_VERSION); the plugin copy is stamped.
VERSION="${MARKETING_VERSION:-0.0.0}"
export COUCHSHIP_VERSION="$VERSION"
if [ "${CONFIGURATION}" = "Release" ] && [ "${COUCHSHIP_CORE_NATIVE:-}" = "1" ]; then
  # A Release build for this Mac only: optimized
  # like the one shipped, one chip instead of two, so the swap takes minutes less.
  cargo build -j 2 --release -p pocketpane-core
  cp target/release/couchship-core "$APP/Contents/MacOS/couchship-core"
elif [ "${CONFIGURATION}" = "Release" ]; then
  cargo build -j 2 --release -p pocketpane-core --target aarch64-apple-darwin
  cargo build -j 2 --release -p pocketpane-core --target x86_64-apple-darwin
  lipo -create target/aarch64-apple-darwin/release/couchship-core target/x86_64-apple-darwin/release/couchship-core \
    -output "$APP/Contents/MacOS/couchship-core"
else
  cargo build -j 2 -p pocketpane-core
  cp target/debug/couchship-core "$APP/Contents/MacOS/couchship-core"
fi
# The video frames tool, built as its own target.
if [ -x "${BUILT_PRODUCTS_DIR}/couchship-media" ]; then
  cp "${BUILT_PRODUCTS_DIR}/couchship-media" "$APP/Contents/MacOS/couchship-media"
  codesign --force --sign - "$APP/Contents/MacOS/couchship-media" >/dev/null 2>&1 || true
fi
# Starts Claude Code in its own name. Without it macOS asks for Claude Code's reading as CouchShip:
# a Release build must have it.
if [ -x "${BUILT_PRODUCTS_DIR}/couchship-apart" ]; then
  cp "${BUILT_PRODUCTS_DIR}/couchship-apart" "$APP/Contents/MacOS/couchship-apart"
  codesign --force --sign - "$APP/Contents/MacOS/couchship-apart" >/dev/null 2>&1 || true
elif [ "${CONFIGURATION}" = "Release" ]; then
  echo "error: couchship-apart was not built"; exit 1
fi
# The daily suggestions prompt the core runs.
cp crates/core/prompts/daily-suggestions.md "$APP/Contents/Resources/daily-suggestions.md"
# The helper that reads the models the person's own Claude Code offers (the app
# carries Node, Apple chips only; claude_models.rs) and, since 2026-12-08, the tasks from before
# CouchShip and their conversations (sessions.mjs, claude_sessions.rs). Without it the price file's
# models are used and no earlier task comes in, so a Debug build goes on without one; a Release
# build must have it. Skip with COUCHSHIP_SKIP_HELPER=1.
if [ "${COUCHSHIP_SKIP_HELPER:-}" != "1" ]; then
  if ! sh apps/desktop/helper/build.sh "$APP/Contents/Resources/helper"; then
    [ "${CONFIGURATION}" = "Release" ] && { echo "error: the model helper was not built"; exit 1; }
    echo "warning: the model helper was not built; the price file's models are used"
    rm -rf "$APP/Contents/Resources/helper"
  fi
fi
MARKET="$APP/Contents/Resources/plugin"
rm -rf "$MARKET"
mkdir -p "$MARKET/.claude-plugin"
rsync -a --exclude node_modules --exclude '*.test.ts' --exclude '*.nodetest.ts' plugin/ "$MARKET/couchship/"
sed -i '' "s/\"version\": *\"[^\"]*\"/\"version\": \"$VERSION\"/" "$MARKET/couchship/.claude-plugin/plugin.json"
# The version the plugin says in its hello is the same: the core tells a window to reload when
# the app's plugin is newer than the one it runs. Left at the source's fixed '0.1.0', a 0.0.x build
# never had a window reload and any build over 0.1.0 had every window reload, its newest plugin too
# (the windows open before the swap kept the old plugin).
sed -i '' "s/^const VERSION = '[^']*'/const VERSION = '$VERSION'/" "$MARKET/couchship/hooks/register.tsx"
grep -q "^const VERSION = '$VERSION'" "$MARKET/couchship/hooks/register.tsx" || { echo "error: plugin version not stamped"; exit 1; }
cat > "$MARKET/.claude-plugin/marketplace.json" <<JSON
{"name":"couchship-local","owner":{"name":"CouchShip"},"plugins":[{"name":"couchship","source":"./couchship","description":"Lets the CouchShip desktop app see this window and pass your answers back."}]}
JSON
codesign --force --sign - "$APP/Contents/MacOS/couchship-core" >/dev/null 2>&1 || true
