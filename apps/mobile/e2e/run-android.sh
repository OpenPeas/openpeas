#!/bin/bash
# Run e2e/pages/*.yaml on an Android emulator. Start the dev-stack first (PP_API), boot an emulator (AVD=PP_Android or PP_Android_24), and install the APK.
# Uses adb reverse to forward the ports of the account service, the relay, and Metro to the host, so 127.0.0.1 in the code also works inside the emulator.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mobile=$(cd "$here/.." && pwd)
repo=$(cd "$mobile/../.." && pwd)
: "${PP_API:?PP_API is required}" "${PP_OUTBOX:?PP_OUTBOX is required}" "${APK:?APK is required}" "${ANDROID_SERIAL:?ANDROID_SERIAL is required}"
OUT=${OUT:-$TMPDIR/maestro-android}
APP_ID=${APP_ID:-com.contrarian.couchship}
LANG_ARG=${LANG_ARG:-(en)}
mkdir -p "$OUT"
adb -s "$ANDROID_SERIAL" reverse tcp:8081 tcp:${METRO_PORT:-56281} >/dev/null
PORT=${PP_API##*:}; adb -s "$ANDROID_SERIAL" reverse tcp:$PORT tcp:$PORT >/dev/null
WS=${WS_PORT:-56292}; adb -s "$ANDROID_SERIAL" reverse tcp:$WS tcp:$WS >/dev/null
EMAIL="maestro-a-$(date +%s)@example.com"; PASSWORD="maestro-pw-$(date +%s)"
node -e '
const [api, outbox, email, pw] = process.argv.slice(1);
const H = { "content-type": "application/json", "x-forwarded-proto": "https" };
(async () => {
  const s = await (await fetch(api + "/v1/auth/email/start", { method: "POST", headers: H, body: JSON.stringify({ email }) })).json();
  let code; for (let i = 0; i < 50 && !code; i++) { try { code = require("fs").readFileSync(outbox, "utf8").trim().split("\n").filter((l) => l.includes(email)).map((l) => JSON.parse(l).code).at(-1); } catch {} if (!code) await new Promise((r) => setTimeout(r, 100)); }
  const r = await fetch(api + "/v1/auth/email/verify", { method: "POST", headers: H, body: JSON.stringify({ challenge_id: s.challenge_id, code, password: pw }) });
  if (!r.ok) { console.error("failed to create account", r.status, await r.text()); process.exit(1); }
})();' "$PP_API" "$PP_OUTBOX" "$EMAIL" "$PASSWORD"
pass=0; fail=0
for flow in "$@"; do
  rm -f "$mobile/dev-pc-code.local.txt" "$mobile/dev-relay.local.json"
  (cd "$repo" && PP_API=$PP_API node apps/mobile/scripts/dev-pc-offer.ts --name "Maestro's Mac" > "$OUT/$flow.offer.log" 2>&1) & OFFER=$!
  for i in $(seq 1 50); do [ -s "$mobile/dev-pc-code.local.txt" ] && break; sleep 0.2; done
  CODE=$(head -1 "$mobile/dev-pc-code.local.txt")
  ( for i in $(seq 1 300); do [ -s "$mobile/dev-relay.local.json" ] && break; sleep 0.5; done
    cd "$repo" && PP_API=$PP_API node apps/mobile/scripts/dev-fake-pc.ts --seconds 600 ${FAKE_ARGS:-} > "$OUT/$flow.fakepc.log" 2>&1 ) & FAKE=$!
  adb -s "$ANDROID_SERIAL" uninstall "$APP_ID" >/dev/null 2>&1 || true
  adb -s "$ANDROID_SERIAL" install -r "$APK" >/dev/null
  if maestro --device "$ANDROID_SERIAL" test -e APP_ID="$APP_ID" -e LANG_ARG="$LANG_ARG" -e EMAIL="$EMAIL" -e PASSWORD="$PASSWORD" -e CODE="$CODE" \
      --test-output-dir "$OUT/$flow" "$here/pages/$flow.yaml" > "$OUT/$flow.log" 2>&1; then
    echo "PASS $flow"; pass=$((pass+1))
  else
    echo "FAIL $flow（$OUT/$flow.log）"; fail=$((fail+1))
  fi
  kill $FAKE $OFFER 2>/dev/null || true; pkill -f dev-fake-pc.ts 2>/dev/null || true
done
echo "maestro android: $pass passed, $fail failed"
[ $fail -eq 0 ]
