#!/bin/sh
# Builds the tuning app once (a heavy job: one on the machine at a time). After that tune.py run takes changes in by itself.
set -eu
cd "$(dirname "$0")/.."
python3 Tune/tune.py prep
cd .tune
xcodebuild -project CouchShipTune.xcodeproj -scheme CouchShipTune -configuration Debug -destination 'platform=macOS' -derivedDataPath dd -jobs 5 build > build.log 2>&1 || { grep -E "error:" build.log | sort -u | head -30; exit 1; }
echo built
