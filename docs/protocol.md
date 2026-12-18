# OpenPeas protocol

OpenPeas devices talk in sealed JSON envelopes over MQTT, pair through a small HTTPS API, and the Mac's parts talk over two local HTTP sockets. This page describes every layer in enough detail to build a compatible client. Where a message has many optional fields, the table lists the ones that matter and points to the samples and test vectors for the rest.

The protocol has one rule above all: **the computer is the book of record.** The phone shows the computer's ledger and sends requests; the computer decides and replies with an outcome. See [architecture.md](architecture.md#2-one-source-of-truth-for-every-fact).

On this page:

1. [Layers](#1-layers)
2. [Envelope and encryption](#2-envelope-and-encryption)
3. [MQTT topics and delivery](#3-mqtt-topics-and-delivery)
4. [Reliability: acks, retries, expiry](#4-reliability-acks-retries-expiry)
5. [Sync: snapshot and patches](#5-sync-snapshot-and-patches)
6. [Messages](#6-messages)
7. [Files](#7-files)
8. [Daily suggestions](#8-daily-suggestions)
9. [Pairing v3](#9-pairing-v3)
10. [Plugin to core (local)](#10-plugin-to-core-local)
11. [Mac app to core (local)](#11-mac-app-to-core-local)
12. [Test vectors and samples](#12-test-vectors-and-samples)
13. [Versioning](#13-versioning)

## 1. Layers

| Layer | Between | Transport | Spec |
|---|---|---|---|
| Sync messages | Phone ⇄ computer | Sealed envelopes over MQTT 5 (WebSocket, TLS) through the relay | Sections 2 to 8 |
| Account and pairing API | Phone, computer → account service | HTTPS, JSON, device signatures | Section 9 |
| File parts | Phone → account service → computer | HTTPS, sealed parts | Section 7 |
| Between people | Device → mailbox on the account service → the other person's devices | HTTPS, sealed envelopes with a device signature | Not described here yet; see the samples and vectors in section 12 |
| Plugin interface | Plugin → core | HTTP/1.1 over a Unix socket | Section 10 |
| Mac app interface | Mac app → core | HTTP/1.1 over a Unix socket | Section 11 |

Common conventions:

- JSON is UTF-8. Unknown fields are ignored. Unknown message types are acknowledged and answered with `outcome: "unsupported"` (section 6).
- Times inside messages are ISO 8601 strings; envelope times are Unix milliseconds.
- IDs carry a prefix: `d_` device (24 hex), `c_` card, `t_` task, `p_` project, `b_` file (24 hex), `ar_` pairing request (24 hex), `o_` QR offer.
- Binary values (keys, nonces, ciphertext) are standard base64 with padding unless a field says base64url.

## 2. Envelope and encryption

Every sync message is one envelope, sealed for exactly one receiving device.

**Envelope** (what the relay can see):

| Field | Type | Meaning |
|---|---|---|
| `v` | integer | Envelope version, `1` |
| `msg_id` | string | Random UUID v4. Used for acks and de-duplication |
| `from` | string | Sender device ID |
| `to` | string | Receiver device ID (one device per envelope) |
| `sent_at` | integer | Unix ms. For diagnostics only, never for logic |
| `expires_at` | integer | Unix ms. After this, the message is not processed |
| `key_id` | string | Which receiver key was used: first 12 characters of base64url(SHA-256(receiver's X25519 public key)) |
| `nonce` | string | 12 random bytes, base64 |
| `body` | string | AES-256-GCM ciphertext with the 16-byte tag appended, base64 |

**Sealing**, byte for byte:

```
shared  = X25519(own agreement private key, receiver's agreement public key)
key     = HKDF-SHA256(ikm = shared, salt = empty, info = "pocketpane:msg-v1|{from}|{to}", length = 32)
aad     = UTF-8("{v}|{msg_id}|{from}|{to}|{sent_at}|{expires_at}|{key_id}")
body    = AES-256-GCM(key, nonce, plaintext = UTF-8(JSON message), aad)
```

- `from` and `to` follow the direction of this message, so each direction has its own key.
- Reject a peer public key that gives an all-zero shared secret (a low-order point).
- Every envelope field is in the AAD; changing any of them makes decryption fail.

**Plaintext header.** Every message inside the envelope starts with:

| Field | Meaning |
|---|---|
| `type` | Message type, such as `card.answer` |
| `schema` | Version of this type's structure. `1` for everything except `usage` (`2`) |
| `device_id` | The sender |
| `created_at` | ISO time with the sender's offset, for display |

Check your implementation against [`protocol/vectors/envelope-v1.json`](protocol/vectors/envelope-v1.json) (section 12).

## 3. MQTT topics and delivery

Each device reads one inbox, and the topic itself says who sent the message.

| Topic | Who subscribes | Who may publish |
|---|---|---|
| `pp/v1/d/{to}/from/{from}/ctl` | `{to}` only, as `pp/v1/d/{to}/#` | `{from}` only, and only while `{from}` and `{to}` are paired |

- The relay's access rules come from the pairing table. A device can only publish with its own ID as `{from}`, so one device can't pretend to be another. Rules are removed as soon as a pairing ends.
- Each device keeps one persistent MQTT session, so messages wait while it's offline. A device has to connect once to create its session before anything can be queued for it, and should subscribe before it publishes.
- Computer → phone: QoS 1. Phone → computer: QoS 0, with delivery guaranteed by the application acks below (the relay runs with `queue_qos0_messages`). The phone resends unacked messages itself right after reconnecting.
- Every publish carries MQTT 5 message expiry, computed from `expires_at`, so the relay drops stale messages.
- MQTT credentials come from the account service (section 9.5).

## 4. Reliability: acks, retries, expiry

Every message is delivered at least once and processed at most once.

- **Ack.** The receiver answers every message except `msg.ack` and `pc.heartbeat` with `{ "type": "msg.ack", "schema": 1, "ack_of": "<msg_id>" }`, inside an envelope like any other message.
- **Record, then ack.** The computer writes a phone command to its ledger before it acks. The phone shows "Sent to your computer" only after the ack.
- **Retry.** Without an ack, the sender resends the same envelope (same `msg_id`) after 2, 4, 8 seconds and so on, at most 30 seconds apart, until `expires_at`. The phone shows "Not sent" after 5 seconds without an ack, and keeps retrying.
- **De-duplicate.** The receiver processes each `msg_id` once and acks every copy.
- **Expire.** An expired message is neither processed nor acked.

| Message | Default lifetime |
|---|---|
| Answers and messages from the phone | 5 minutes |
| `task.new` | 10 minutes |
| Ledger messages from the computer | 1 hour |
| `msg.ack` | 1 minute |
| `pc.heartbeat` | 30 seconds |

**Heartbeat.** The computer sends `pc.heartbeat` every 10 seconds (QoS 0, no ack). If a phone hears nothing from a computer for 30 seconds, it shows that computer as offline.

## 5. Sync: snapshot and patches

The phone holds a copy of the computer's ledger: one full snapshot, then numbered patches.

**`ledger.snapshot`** (computer → phone):

| Field | Meaning |
|---|---|
| `epoch` | The ledger's identity. Changes when the computer rebuilds its ledger. On a new epoch, the phone drops everything it had, including queued patches from the old epoch |
| `version` | Ledger version. Every change adds one |
| `computer` | `label`, `quota` (`h5`, `d7`: `{ pct, reset_at }` or `null`; `pct` is the percentage **left**, 0 to 100), `today_tokens`, `models` |
| `cards` | Cards waiting for you (below) |
| `tasks` | Tasks (below) |
| `projects` | `[{ id, name, path, git, exists, last_used }]`, for starting new tasks |

**Card** fields: `id`, `kind` (`permission`, `question`, `plan`, `merge`, `release`), `task_id`, `since`, `choices`. By kind:

- `permission`: `title`, `command`, `tool` (`bash`, `edit`, `write`, `web_fetch` or the tool's own name), `file`, `diff` (`[{ op: "+"|"-"|" ", text }]`), `add`, `del`, `url`, `params`. `choices` is `allow`, `deny`, and optionally `allow_always` (only when Claude Code itself suggested a rule) or `allow_edits`.
- `question`: `question`, `options` (`[{ id, label }]`), `multi`, `free_text`. Multi-select and free-text questions are answered on the computer.
- `plan`: `title`, `text` (the full plan). `choices`: `approve`, `reject`.
- `merge`: `branch`, `main_branch`, `commits`, `files`, `committed_at`, `say` (the sentence sent to the window). `choices`: `merge`.
- `release`: `project`, `last_release_at`, `live_version`, `items`, `say`. `choices`: `release`.

A client that doesn't know a card's `kind` shows "Handle this on your computer".

**Task** fields: `id`, `name`, `project`, `branch`, `stage` (`doing`, `committed`, `merged`, `released`, `verified`, `no_change`), `busy`, `window` (`open`, `collapsed`, `closed`, `stopped`), `tier` (`ask`, `auto`, `official`), `last_activity`, and optional `windows`, `main_branch`, `commits`, `uncommitted`, `committed_at`, `merged_at`, `released_at`, `verified_at`, `last_command`, `away_until`, `model`, `model_label`, `effort`. Missing optional fields mean "not known"; the phone leaves that part out.

**`ledger.patch`** (computer → phone): `epoch`, `base_version`, `version`, `ops`.

| `op` | Fields | Effect |
|---|---|---|
| `upsert` | `coll` (`cards`, `tasks`, `projects`), `item` | Insert or replace by `id` |
| `remove` | `coll`, `id`, `reason` | Remove. For cards, `reason` is `answered_on_pc`, `answered_on_phone`, `answered_by_other_phone`, `expired` or `window_gone` |
| `set` | `coll: "computer"`, `item` | Replace the `computer` block |

The phone applies a patch only if `epoch` matches and `base_version` equals its own version. It ignores older patches. On a gap or a new epoch it sends **`ledger.sync.request`** `{ have_version, reason: "connected" | "gap" }` (at most one outstanding), and the computer answers with a snapshot. The phone also asks when it connects.

## 6. Messages

Every request from the phone gets a result message; results point back with `req_msg_id` (or the older names noted below). A computer that doesn't know a request type acks it and replies `{type}.result` with `outcome: "unsupported"`.

| Request (phone → computer) | Fields | Result (computer → phone) | Outcomes |
|---|---|---|---|
| `card.answer` | `card_id`, `choice`, `reason` (required when rejecting a plan) | `card.answer.result` `{ card_id, answer_msg_id, outcome }` | `applied`, `handled_on_pc`, `handled_by_other_phone`, `expired`, `window_gone`, `unsupported` |
| `task.say` | `task_id`, `text`, `resume?`, `input?: "voice"` | `task.say.result` `{ task_id, say_msg_id, outcome, message? }` | `delivered`, `window_stopped`, `window_closed`, `failed` |
| `task.stop` | `task_id` | `task.stop.result` `{ task_id, stop_msg_id, outcome, message? }` | `stopped`, `not_running`, `failed` |
| `task.new` | `project_id`, `text`, `tier`, `worktree`, `plan_first`, `away_hours?` (accepted and ignored: Routine auto has no time limit), `model?`, `effort?`, `input?` | `task.new.result` `{ new_msg_id, outcome, task_id?, message? }` | `started`, `not_trusted`, `failed` |
| `task.fork` | `task_id`, `text` | `task.fork.result` `{ req_msg_id, outcome, task_id? }` | `started`, `failed` |
| `task.tier` | `task_id`, `tier: "ask" | "auto"`, `away_hours?` (accepted and ignored) | `task.tier.result` | `applied`, `official_locked`, `failed` |
| `task.verify` | `task_id`, `undo?` | `task.verify.result` | `applied`, `failed` |
| `task.model` | `task_id`, `model?` (an alias from `computer.models`), `effort?` (`low` to `max`); `null` resets | `task.model.result` `{ req_msg_id, outcome, model, effort }` | `applied`, `unknown_model`, `failed` |
| `task.detail.request` | `task_id` | `task.detail` | — |
| `task.diff.request` | `task_id` | `task.diff` | — |
| `task.file` | see section 7 | `task.file.result` `{ req_msg_id, outcome, path? }` | `saved`, `bad_hash`, `missing_part`, `too_large`, `failed` |
| `log.request` | `{}` | `log` `{ items: [{ at, kind, device, task_id?, task_name?, text?, delivered?, input? }] }` | — |
| `auto.request` | `{}` | `auto.state` | — |
| `auto.switch` | `enabled` | `auto.result` | `applied`, `locked`, `failed` |
| `auto.rule.add` | `project_id`, `kind: "allow" | "deny"`, `pattern` | `auto.result` `{ …, rule? }` | `applied`, `hits_baseline`, `too_broad`, `failed` |
| `auto.rule.revoke` | `rule_id` | `auto.result` | `applied`, `locked`, `failed` |
| `usage.request` | `schema: 2`, `range: "week" | "fortnight" | "month" | "all"` (`fortnight` is 14 days, `all` is since the install), `task_id?` | `usage` | — |

Notes that matter for interop:

- **First answer wins.** Only an open card can be answered. A second answer gets `handled_*` and isn't carried out.
- **`task.say`** with text starting `/` runs as a slash command. `window_stopped` means the window was stopped on the computer and Claude Code won't accept a message until someone types there; offer `task.fork`. `resume: true` asks the computer to continue an exited window with `claude --bg --resume`; without it, an exited window gets `window_closed`.
- **`task.new`** maps `tier` to `claude --bg --permission-mode`: `ask` and `auto` start with `manual` (OpenPeas's own rules handle `auto`), `official` with `auto`, and `plan_first` with `plan`, which can't be combined with `official`.
- **`task.detail`**: `started_at`, `running` (`[{ command, since }]`), `turn_done_at`, `stopped_at`, `changes` (`{ committed, files: [{ path, add, del, new }] }`, names and line counts only), `commands`, `messages` (`[{ who: "you" | "claude", via?: "phone" | "pc", input?, text, at }]`), `earlier` (how many older messages remain). The computer may push a fresh `task.detail` while the page is open.
- **`task.diff`**: `files: [{ path, new, add, del, hidden?, binary?, cut?, hunks: [{ lines: [{ op, text }] }] }]`, `error?` (`no_folder`, `not_git`, `failed`). Secret files have `hidden: true` and no hunks.
- **`auto.state`**: `enabled`, `today: { allowed, denied }`, `rules` (`[{ id, project_id, kind, pattern, added_at }]`), `items` (latest first, up to 300, kept 30 days: `[{ id, at, verdict, task_id, task_name, project, rule_id, rule_label, command, locked }]`). Built-in rules have `rule_id` `base.<name>` and `locked: true`; refusals come only from rules the user added.
- **`usage`** (schema 2): `range`, `task_id`, `since_install`, `has_data`, `prices_version`, `quota`, `total` (`tok: { in, out, cr, cw }`, `usd`, `usd_by_kind`, `usd_no_cache`, `requests`, `subagents`), `official_usd`, `days`, `by_model`, `by_project`, `by_task`, `prices`, `cost_currency`. Amounts are unrounded USD; a model without a price has `priced: false` and `usd: null`.
- **`daily.recap`** (computer → phone, unrequested): `day`, `gap_days`, `stats: { projects, windows, commits, merges?, releases? }`, `items: [{ name, project, done, files?, task_ref? }]`.

Full examples of the core messages are in [`protocol/samples/sync/`](protocol/samples/sync/).

## 7. Files

Files from the phone travel as sealed 1 MB parts through the account service; the file key travels only inside an envelope.

1. The phone makes a random 32-byte file key and a `blob_id` (`b_` + 24 hex), splits the file into 1 MB parts and seals each part:
   `part = nonce (12 random bytes) | AES-256-GCM(file key, nonce, part bytes, aad = "{blob_id}|{index}") | tag (16)`.
2. It uploads each part with a device-signed `PUT /v1/blobs/{blob_id}/{index}` (index 0 to 99).
3. It sends **`task.file`**: `task_id`, `blob_id`, `name`, `size`, `mime`, `parts`, `sha256` (hex of the whole file), `key` (base64 file key), `kind` (`image`, `video`, `file`), `duration_s?`.
4. The computer checks the fields (`parts` must equal `size` in 1 MB parts, an empty file counts as 1), fetches each part with `GET /v1/blobs/{blob_id}/{index}`, opens it, joins the parts, checks length and SHA-256, writes the file into the project's `.phone-inbox/` and replies `task.file.result`. Then it calls `DELETE /v1/blobs/{blob_id}`.

Limits: 100 MB per file. Only devices on the same account can fetch a part. The server deletes parts after 24 hours. Check your implementation against [`protocol/vectors/blob-part-v1.json`](protocol/vectors/blob-part-v1.json).

## 8. Daily suggestions

Daily suggestions are made on the computer by a scheduled task and travel like any other message.

- A scheduled task in the Claude Code desktop app writes a `daily.batch` JSON file into the core's inbox folder (`daily/inbox/` under the OpenPeas data folder). The core validates it against [`protocol/daily-suggestions.schema.json`](protocol/daily-suggestions.schema.json), records it and sends it to each phone over the `ctl` topic.
- The computer owns the "ignore" and "don't suggest again" lists. Phone actions are requests.

| Type | Direction | Key fields |
|---|---|---|
| `daily.batch` | computer → phone | `batch_id`, `revision` (higher wins within a day), `day`, `status` (`ok`, `none`, `skipped`), `valid_until`, `source`, `suggestions` (up to 10), `revisit` (up to 20), `skipped_notes?`, `notice?`, `installed_days?`, `desktop_app?` |
| `daily.action` | phone → computer | `action_id`, `batch_id`, `item_id`, `stable_key`, `action` (`start`, `ignore`, `never`, `snooze`, `unignore`, `unnever`, `stop_reminding`), `start_text?`, `project_key?`, `task?` (same fields as `task.new`) |
| `daily.action.result` | computer → phone | `action_id`, `outcome` (`applied`, `already_applied`, `conflict`, `unknown_item`, `failed`), `detail?` |
| `daily.sync.request` | phone → computer | — |
| `daily.sync.state` | computer → phone | `sync_id`, `part`, `parts` (64 KB each at most), `as_of_revision`, `never`, `ignored_today`, `revisit` |

A suggestion (`suggestions[]`) has `item_id`, `stable_key` (the same every day for the same thing; "don't suggest again" keys on it), `rank`, `title` (≤ 80 characters), `detail?` (≤ 400), `basis` (at least one `{ text, verified }`: a suggestion without a reason isn't sent), `action_kind` (`can_run`, `look_only`, `cannot_help`), `project_key?`, `task_ref?` (`{ branch?, window? }`), `cost_note?`, `requires_human`. The whole plaintext stays under 64 KB.

The schema is the source of truth for these fields; samples live in [`protocol/samples/`](protocol/samples/).

## 9. Pairing v3

Pairing uses an HTTPS API on the account service; private keys and shared secrets never pass through it.

### 9.1 Keys and IDs

Each device has an Ed25519 signing key and an X25519 agreement key (32-byte public keys, standard base64). Device IDs are `d_` + 24 hex characters. A device ID never changes its public keys; a removed device starts over with a new ID and new keys.

### 9.2 The QR code

```
pp1:<base64url(UTF-8 JSON), no padding>
```

| Key | Meaning |
|---|---|
| `v` | Payload version, `1` |
| `s` | Server base URL, `https://…`. If it isn't the server the phone is signed in to, the phone stops |
| `o` | Offer ID. The computer makes a new one every 5 minutes while it's showing the code |
| `d` | Computer device ID |
| `n` | Computer name, for display |
| `sk` | Computer signing public key |
| `ak` | Computer agreement public key |
| `e` | Expiry, Unix seconds |

Anything malformed is rejected without a request. The code holds only public keys. The computer registers each offer with `POST /v1/pc-offers` (no sign-in) and watches it with `GET /v1/pc-offers/{o}?wait=…`; the phone claims it with `POST /v1/pc-offers/{o}/claim`. The scanning phone is paired at once, and its trust in the computer's keys comes from the QR code.

### 9.3 Signed messages

All signatures are Ed25519 over these UTF-8 strings, lines joined by `\n`:

| Purpose | String |
|---|---|
| Device-signed API request | `pp-action-v1`, device ID, nonce, `{METHOD} {path without query}` |
| Relay credentials | `pp-challenge-v1`, device ID, nonce |
| Computer approves a phone | `pp-pcallow-v1`, request ID, computer ID, phone ID, phone signing key, phone agreement key |

A device-signed request gets a nonce from `POST /v1/devices/{id}/challenge` (60 seconds, one use), then sends `X-Device-Id`, `X-Nonce` and `X-Signature` (base64).

### 9.4 New phones and the 6-digit check

A phone that signs in registers with `POST /v1/phones` and joins the account at once. Each computer gets one access request (`ar_…`) for it, with `origin` `phone_join`; other origins are `pc_join` (a new computer offering access to the other phones) and `reopen` (**Allow It to Use This Computer**). The phone sees its state on each computer with `GET /v1/access` (`active`, `waiting`, `waiting_pc_online`, `denied`); the computer sees pending requests with `GET /v1/access-requests?wait=…`.

When the computer's `require_approval` is on, and always for `reopen`, the two sides run the check:

| Step | Who | Call | Value |
|---|---|---|---|
| 1. Commit | Phone | `POST /v1/access-requests/{id}/commit` `{ phone_commit }` | `base64(SHA-256("pp-commit-v1\n{request id}\n{phone sign key}\n{phone agree key}\n{base64(Np)}"))`, `Np` = 16 random bytes |
| 2. Computer nonce | Computer | `POST /v1/access-requests/{id}/pc-nonce` `{ pc_nonce }` | `Nc` = 16 random bytes, base64. Refused before step 1 |
| 3. Reveal | Phone | `POST /v1/access-requests/{id}/reveal` `{ phone_nonce }` | `base64(Np)`. Refused before step 2; the server checks it against the commitment |
| 4. Compute | Both | — | See below |

```
h    = SHA-256("pp-safety-v3\n{request id}\n{phone sign key}\n{phone agree key}\n{pc sign key}\n{pc agree key}\n{base64(Np)}\n{base64(Nc)}")
code = (first 4 bytes of h as big-endian uint32) mod 1000000, zero-padded to 6 digits, shown as "123 456"
```

Each step can be done once per request. The computer verifies the commitment itself before it shows a number. If the person clicks **Allow**, the computer signs `pp-pcallow-v1` and calls `POST /v1/access-requests/{id}/allow` `{ signature }`; **Don't Allow** is `POST /v1/access-requests/{id}/deny`. The phone verifies `pc_signature` from `GET /v1/access` with the computer key on its trust list before it starts syncing.

Check your implementation against [`protocol/vectors/pairing-v3.json`](protocol/vectors/pairing-v3.json).

### 9.5 Relay credentials and server config

- `POST /v1/devices/{id}/token`, signed with `pp-challenge-v1`, returns `{ mqtt_username, mqtt_password, expires_at, refresh_after }`. Credentials last 24 hours.
- `GET /v1/server-config` (no sign-in) returns `api_version`, `name`, `relay_url`, `login_methods`, `downloads`, `live_activity_plain`, `voice` (`{ provider, max_sec }` or `null`), and `privacy_url` and `terms_url` when set. Clients only store the account service address and read everything else from here.

### 9.6 Errors

Errors are `{ "error": { "code", "message", "request_id" } }`. Codes: `invalid_request` (400), `unauthenticated`, `invalid_code`, `invalid_credentials` (401), `forbidden`, `reauth_required` (403), `not_found` (404), `conflict`, `device_revoked`, `device_id_taken`, `session_has_phone`, `already_linked`, `other_account` (409), `expired` (410), `limit_reached` (422, 5 computers or 5 phones per account), `rate_limited` (429, with `Retry-After`), `internal` (500).

## 10. Plugin to core (local)

The plugin in each Claude Code window talks to the core over HTTP/1.1 on a Unix socket, and any failure means "the core isn't there".

- Socket: `~/Library/Application Support/CouchShip/run/plugin.sock` (folder `700`, socket `600`; the core drops peers running as another user). Requests use the host name `couchship`, for example `http://couchship/v1/hello`. `COUCHSHIP_DATA_DIR` moves the data folder, for tests.
- Every request carries `window` (the Claude Code session ID) and `instance` (random, new each time the plugin loads). An unknown `instance` gets `409 hello_first`; the plugin says hello again. After `/clear`, `/resume` or `/branch` in a window, the same process goes on under a new session ID: the plugin sends `session_end` for the old one and says hello with the new one.
- Errors: `400 bad_request`, `404 not_found`, `409 hello_first`, `413 too_large` (bodies over 1 MB), `500 store`. Body `{ "error": "…" }`. Apart from `409`, the plugin treats every error, timeout or unreadable reply as "core not there", and lets Claude Code ask as usual.
- Timeouts on the plugin's side: 2 seconds for normal requests, 20 seconds for long polls, 300 ms for `/v1/check`.

| Endpoint | Body | Reply |
|---|---|---|
| `POST /v1/hello` | `bridge` (1), `plugin_version`, `claude_version`, `surface` (`terminal` or the desktop app), `cwd`, `model`, `permission_mode`, `started_by` (`user`, `bg`) | `{ accept, core_version, newer_plugin, reopen_cards }`, or `accept: false` with `reason` (`plugin_too_old`, `core_too_old`) |
| `POST /v1/events` | `events: [{ seq, at, kind, … }]`, batched every 50 ms or 20 events | — (not awaited). `kind`: `cwd`, `turn_start`, `turn_complete`, `tool_start`, `tool_done`, `text`, `prompt`, `measure`, `usage`, `model`, `session_end` |
| `POST /v1/cards` | `card_id`, `tool`, `input`, `suggestions`, `permission_mode`, `agent` | `{ route: "ask" }` or `{ route: "pass" }` |
| `GET /v1/cards/{id}/decision?wait=20000` | — | `{ state: "waiting" }`, `{ state: "pass" }`, or `{ state: "decided", decision: { behavior: "allow" | "deny", message?, updatedInput?, updatedPermissions? } }` |
| `POST /v1/cards/{id}/settled` | `reason`: `tool_started`, `turn_ended`, `aborted` | The computer answered first; the core removes the card |
| `POST /v1/check` | `tool`, `input`, `permission_mode`, `window_mode` (the window's own mode, which is what its task shows) | `{ verdict: "deny", reason, rule_id }` or `{ verdict: "none" }`. Never an allow |
| `GET /v1/next?wait=20000` | — | `{ cmd: null }` or `{ cmd: { cmd_id, kind: "say" | "stop" | "command" | "reload", … } }` |
| `POST /v1/results` | `cmd_id`, `outcome`, `message?` | — |

- The plugin forwards a prompt only after the user's own hooks and other plugins left it undecided. It accepts only `allow` or `deny`; `updatedPermissions` is filtered to `addRules` (allow, project or session scope) and `setMode` (`acceptEdits`, `default`, `plan`, session scope).
- Each command is handed out at most once, one at a time per window. When a window's turn completes, the core releases that window's `/v1/next` long poll at once.
- `/v1/check` refuses only what a rule the user added refuses. When the core doesn't answer, the plugin leaves Claude Code's own decision as it is. Check rule implementations against [`protocol/vectors/rules-v1.json`](protocol/vectors/rules-v1.json).

## 11. Mac app to core (local)

The Mac app only draws what the core says and sends clicks back; it never changes state itself.

- Socket: `~/Library/Application Support/CouchShip/run/ui.sock`, same protections as the plugin socket. Requests carry `X-CouchShip-Version`; a mismatch with the core gets `409 version_mismatch` and the app shows that it's updating.
- `GET /v1/state?since={version}&wait=25` returns the full state when it changes (or at once without `since`).
- `POST /v1/action` `{ type, … }` returns `{ ok: true }` or `{ ok: false, error }`. The result shows up in the next state.
- `GET /v1/qr` returns the pairing QR code as SVG while pairing.

The state has `version`, `screen`, `setup` (first-run and pairing), `mini` (`cards` with `answer_here` and `sending`, `tasks` with `needs_reopen` and `stuck_min`, `computer`, `daily`), `main` (the open page of the main window and its data), `ask` (a new phone waiting for **Allow**, with the 6-digit check), `settings`, `banners`, `notify` (`[{ id, kind, task_name, card_id }]`, no command text), `badge` and `core_version`. Cards and tasks are the same objects the phone gets. The state carries types and numbers, not sentences; the app owns the wording in each language.

Actions include `answerCard`, `say`, `stop`, `newTask`, `requestDetail`, `requestToday`, `requestUsage`, `requestLog`, `requestAuto`, `autoSwitch`, `autoRuleAdd`, `autoRuleRemove`, `openMain`, `notified`, the pairing and device actions, and the settings actions (`setLaunchAtLogin`, `setNotifications`, `setKeepAwake`, `setPresenceQuiet`, `setDaily`, `setQuotaAlert`, `setRetentionDays`, `clearWorkRecords`, `exportDiagnostics`, `uninstall`, `quit`). Actions from the Mac go through the same code as the phone's messages, so first-answer-wins applies across the Mac, the terminal and every phone.

A full state example is in [`protocol/samples/ui/state.json`](protocol/samples/ui/state.json).

## 12. Test vectors and samples

Fixed vectors and samples are the contract: the Rust core and the phone app both test against the same files, and so should any compatible client.

| File | What it pins down | How to use it |
|---|---|---|
| [`vectors/envelope-v1.json`](protocol/vectors/envelope-v1.json) | Section 2: two test devices (`agree_priv`, `agree_pub`, `key_id`) and sealed envelopes in both directions, with their plaintext | Derive each `key_id` from `agree_pub`, open every `cases[].envelope` with the receiver's private key, parse the result and compare it to `plaintext`. Then flip one envelope field and check that opening fails |
| [`vectors/pairing-v3.json`](protocol/vectors/pairing-v3.json) | Section 9: test keys for a computer and a phone; `signed` messages with their Ed25519 signatures; the `check` values (`phone_commit`, `safety_code`); a QR `payload` and its `pp1:` text | Rebuild each signed string and signature (Ed25519 is deterministic, so they must match exactly); compute the commitment and the 6-digit code from `check`; encode `payload.fields` and compare to `payload.text`, then decode it back |
| [`vectors/blob-part-v1.json`](protocol/vectors/blob-part-v1.json) | Section 7: a two-part file sealed with the file key `00 01 02 … 1f` | Open each `sealed_b64` with `aad = "{blob_id}|{index}"`, compare to `plain_b64`, then check `size` and `sha256` of the joined file |
| [`vectors/rules-v1.json`](protocol/vectors/rules-v1.json) | Section 10 and the auto-approve rules: a sample project, 159 commands with the expected verdict (`allow`, `deny`, `ask`) and the rule that decided, `new_rules` (what adding a user rule returns) and `keys` (how a command maps to "command plus subcommand") | Run every case through your rule engine; every `want` and `rule` must match |
| [`daily-suggestions.schema.json`](protocol/daily-suggestions.schema.json) | Section 8: JSON Schema 2020-12 for every `daily.*` plaintext | Validate your `daily.*` messages against it |
| [`samples/*.json`](protocol/samples/) | Section 8: valid `daily.*` messages | Parse them; `validate_samples.py` checks them |
| [`samples/sync/`](protocol/samples/sync/) | Sections 4 to 6: `ledger.snapshot`, `ledger.patch`, `ledger.sync.request`, `card.answer`, `card.answer.result`, `task.say`, `task.say.result`, `task.stop`, `task.stop.result`, `task.detail.request`, `task.detail`, `pc.heartbeat`, `msg.ack` | A computer must produce messages of the same shape; a phone must read them |
| [`vectors/people-envelope-v1.json`](protocol/vectors/people-envelope-v1.json), [`vectors/people-profile-v1.json`](protocol/vectors/people-profile-v1.json) | Messages, device lists and profiles between people ([architecture.md](architecture.md#11-contacts-handing-tasks-over-and-the-clone)) | Open each envelope and check its signature; compare to the plain text |
| [`samples/people/`](protocol/samples/people/) | Every message between people: chat, the steps of a task, the web chat as the owner's devices see it. `fold/` has lists of steps and the state each must work out to | Run every case in `fold/` through your own rules; the states must match |
| [`samples/ui/state.json`](protocol/samples/ui/state.json) | Section 11: a full Mac app state | A Mac app (or another desktop interface) must draw it |

The vector keys are test keys made from fixed byte patterns. Never use them for anything else.

**Validate the daily-suggestion samples** with the bundled script. It needs Python 3 and `jsonschema`:

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install jsonschema
python docs/protocol/validate_samples.py
```

It checks every `docs/protocol/samples/*.json` against the schema, then makes a set of broken copies (a suggestion with no reason, too many suggestions, a missing field, and so on) and checks that the schema rejects each one. Exit code 0 means everything passed.

## 13. Versioning

Fields are only ever added; changing a meaning needs a new version.

- **Envelope `v`** changes only for an incompatible change.
- **Message `schema`** is per type. New optional fields don't change it. A receiver that gets an unknown `schema` or type acks it and shows "Update OpenPeas"; it never crashes.
- **Plugin interface** version is the `/v1` in the path plus `bridge` in `hello`. Within `/v1`, fields are only added.
- **Account API** paths carry `/v1`. `api_version` in `/v1/server-config` is an integer that only goes up; clients send new fields only to a server whose `api_version` is high enough.
- **Mac app and core** ship in one bundle and always match.

Last updated: 2026-12-12
