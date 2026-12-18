# OpenPeas push relay

License: AGPL-3.0-only ([LICENSE](LICENSE)).

Apple and Google only deliver notifications signed with the app publisher's keys, so no OpenPeas server can talk to APNs or FCM on its own. Every account service, ours and every self-hosted one, hands its notifications to this relay, which sends them with OpenPeas's keys. The official relay runs at `https://push.couchship.com`; each server gets 10,000 notifications a day for free, from the moment it registers.

## What the relay stores, and what it never sees

| Stored | Never stored |
|---|---|
| Each registered server: its ID, Ed25519 public key, status, daily count | The server's name, address or owner |
| Each phone: the server ID plus a **random device ID** (derived by the account service with its own key, so the relay can't tell which account or person it is), platform, APNs environment, push token | Accounts, emails, device names, anything about the computers |
| Live Activity tokens, by the same random device ID | Notification content: a normal notification arrives as one of nine type codes and the relay turns it into a fixed sentence; Live Activity content is forwarded in memory and never written to the database or logs |

Logs record the endpoint, status code, server ID and counts only, never tokens, device IDs, content or signatures. Tokens are deleted when the account service says a device left (unpaired, removed, account deleted) or when Apple reports a token dead.

## How a server talks to it

- **Identity.** A server's ID is `s_` plus the first 24 hex characters of SHA-256 of its 32-byte Ed25519 public key. The key is created when the server is first set up and never leaves it.
- **Every request is signed.** Headers `X-PP-Server`, `X-PP-Timestamp` (ms), `X-PP-Nonce` (16 random bytes, base64url) and `X-PP-Signature` (Ed25519, base64) over six lines joined with `\n`: `pp-relay-v1`, server ID, timestamp, nonce, `METHOD /path`, and the lowercase hex SHA-256 of the raw body. Timestamps more than 5 minutes off and reused nonces are refused. All failures are a plain 401.
- **HTTPS only**, JSON bodies up to 16 KB, unknown fields refused.

| Endpoint | What it does |
|---|---|
| `GET /v1/health` | Liveness, unsigned |
| `POST /v1/servers` | Registers the calling server (idempotent); the answer says its daily amount |
| `PUT /v1/devices/{rid}` | Registers or updates a phone's push token |
| `PUT /v1/devices/{rid}/live-activity/{slot}` | Registers a phone's Live Activity token (`start` or `update`) |
| `DELETE /v1/devices/{rid}` | Forgets a phone and all its tokens; `DELETE /v1/devices/{rid}/push` forgets only the normal push token |
| `POST /v1/push` | Sends one normal notification: `rid` and `kind` (`need_you`, `result`, `reminder`, `login_notice`, `quota_low`, and for contacts `people_msg`, `contact_request`, `people_decide`, `people_event`), optionally a count. The contacts ones can carry a message number and a scrambled task number, so the phone knows what to fetch; never who wrote or what |
| `POST /v1/live-activity` | Starts, updates or ends a Live Activity |

Unusual traffic, far over the daily amount or a burst of new tokens, is slowed down automatically and reported to the operator.

## Running it

You don't need to run a relay to self-host OpenPeas: point your server at the official one (the default in `deploy/compose.yaml`). This code is here so you can see exactly what the relay does, and so a fork of the apps with its own publisher keys can run its own.

```sh
npm ci
export DATABASE_URL=postgres://... APNS_KEY_FILE=... APNS_KEY_ID=... APNS_TEAM_ID=... APNS_TOPIC=com.example.app
node scripts/migrate.ts && node src/server.ts
sh scripts/selfcheck.sh   # type check and every test, against a local PostgreSQL
```

Settings are read from the environment and checked at startup (`src/config.ts`); a production start without APNs keys is refused.
