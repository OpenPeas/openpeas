#!/bin/bash
# How long it takes to read what the app stored locally when it opens: bundled the way the release build is, measured in the phone engine (Hermes), with made-up data. About a minute, using only one or two cores.
# Exits with 1 if reading the small first-screen part exceeds the limit in restore.tsx.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
npx metro build render/restore.tsx --config render/metro.config.js --platform ios --dev false --minify false --out "$OUT/app.js" >"$OUT/metro.log" 2>&1 || { tail -30 "$OUT/metro.log"; exit 1; }
../../node_modules/react-native/sdks/hermesc/osx-bin/hermes -O -w "$OUT/app.js" >"$OUT/out.log" 2>&1 || true
cat "$OUT/out.log"
grep -q '^RESTORE OK' "$OUT/out.log"
