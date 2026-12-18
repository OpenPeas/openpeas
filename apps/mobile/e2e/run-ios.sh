#!/bin/bash
# Run e2e/pages/*.yaml on an iOS simulator. Start the dev-stack first (PP_API).
# Usage: PP_API=http://127.0.0.1:56290 PP_OUTBOX=…/email-outbox.jsonl SIM=iphone APP=<CouchShip.app> sh apps/mobile/e2e/run-ios.sh pane tasks …
# What it does: create a test account -> the simulated computer produces a code (dev-pc-offer.ts, the server in the code is PP_API) -> clear the app data before each flow, then run it ->
# after the code is scanned, start the simulated computer (dev-fake-pc.ts). Results and screenshots go in the OUT directory.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mobile=$(cd "$here/.." && pwd)
repo=$(cd "$mobile/../.." && pwd)
: "${PP_API:?PP_API is required}" "${PP_OUTBOX:?PP_OUTBOX is required}" "${APP:?APP is required (the built CouchShip.app)}"
SIM=${SIM:-iphone}
OUT=${OUT:-$TMPDIR/maestro-$SIM}
APP_ID=${APP_ID:-com.contrarian.couchship}
LANG_ARG=${LANG_ARG:-(en)}
mkdir -p "$OUT"
udid=$(python3 "$repo/scripts/sim_pool.py" acquire "$SIM" | tail -1 | grep -oE '[0-9A-F-]{36}' | head -1)
trap 'python3 "$repo/scripts/sim_pool.py" release "$SIM" >/dev/null 2>&1 || true; [ -n "${FAKE:-}" ] && kill $FAKE 2>/dev/null; [ -n "${OFFER:-}" ] && kill $OFFER 2>/dev/null; true' EXIT
EMAIL="maestro-$(date +%s)@example.com"; PASSWORD="maestro-pw-$(date +%s)"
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
  # One new computer per flow: produce a code, wait for the phone to scan, start the simulated computer after the scan
  rm -f "$mobile/dev-pc-code.local.txt" "$mobile/dev-relay.local.json"
  (cd "$repo" && PP_API=$PP_API node apps/mobile/scripts/dev-pc-offer.ts --name "Maestro's Mac" > "$OUT/$flow.offer.log" 2>&1) & OFFER=$!
  for i in $(seq 1 50); do [ -s "$mobile/dev-pc-code.local.txt" ] && break; sleep 0.2; done
  CODE=$(head -1 "$mobile/dev-pc-code.local.txt")
  ( for i in $(seq 1 300); do [ -s "$mobile/dev-relay.local.json" ] && break; sleep 0.5; done
    cd "$repo" && PP_API=$PP_API node apps/mobile/scripts/dev-fake-pc.ts --seconds 600 ${FAKE_ARGS:-} > "$OUT/$flow.fakepc.log" 2>&1 ) & FAKE=$!
  xcrun simctl uninstall "$udid" "$APP_ID" >/dev/null 2>&1 || true
  python3 "$repo/scripts/sim_pool.py" install --metro "${METRO_PORT:-56281}" "$SIM" "$APP" >/dev/null
  if maestro --device "$udid" test -e APP_ID="$APP_ID" -e LANG_ARG="$LANG_ARG" -e EMAIL="$EMAIL" -e PASSWORD="$PASSWORD" -e CODE="$CODE" \
      --test-output-dir "$OUT/$flow" "$here/pages/$flow.yaml" > "$OUT/$flow.log" 2>&1; then
    echo "PASS $flow"; pass=$((pass+1))
  else
    echo "FAIL $flow（$OUT/$flow.log）"; fail=$((fail+1))
  fi
  kill $FAKE $OFFER 2>/dev/null || true; pkill -f dev-fake-pc.ts 2>/dev/null || true; FAKE=; OFFER=
done
echo "maestro ios $SIM: $pass passed, $fail failed"
[ $fail -eq 0 ]
