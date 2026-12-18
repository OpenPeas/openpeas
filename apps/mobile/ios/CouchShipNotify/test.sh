#!/bin/bash
# Unit-test the notification extension on the computer (no app build, no simulator, a few seconds): the rules use the same table as the phone's copy, and the envelopes are sealed on the spot with the app's own code.
set -euo pipefail
cd "$(dirname "$0")"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
node test/envelopes.ts "$out/envelopes.json"
xcrun swiftc -o "$out/notify-test" NotificationService.swift test/main.swift
"$out/notify-test" ../../../../docs/protocol/notify-cases.zh-CN.json "$out/envelopes.json"
