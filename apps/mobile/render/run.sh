#!/bin/bash
# Draws every phone page once in the phone engine (Hermes), with made-up data. Uses only one or two cores, about half a minute; exits with 1 if any error was not caught.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
npx metro build "${1:-render/main.tsx}" --config render/metro.config.js --platform ios --dev true --minify false --out "$OUT/app.js" >"$OUT/metro.log" 2>&1 || { tail -30 "$OUT/metro.log"; exit 1; }
../../node_modules/react-native/sdks/hermesc/osx-bin/hermes -w "$OUT/app.js" >"$OUT/out.log" 2>&1 || true
cat "$OUT/out.log"
grep -q '^RENDER OK' "$OUT/out.log"
