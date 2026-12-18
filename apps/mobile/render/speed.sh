#!/bin/bash
# How long a tap takes to respond: bundled the way the release build is, measures how long each step takes in the phone engine (Hermes), and exits with 1 if over the limit in speed.tsx. About half a minute.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
npx metro build render/speed.tsx --config render/metro.config.js --platform ios --dev false --minify false --out "$OUT/app.js" >"$OUT/metro.log" 2>&1 || { tail -30 "$OUT/metro.log"; exit 1; }
../../node_modules/react-native/sdks/hermesc/osx-bin/hermes -O -w "$OUT/app.js" >"$OUT/out.log" 2>&1 || true
cat "$OUT/out.log"
grep -q '^SPEED OK' "$OUT/out.log"
