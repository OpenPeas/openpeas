# Self-hosting the OpenPeas server

OpenPeas's server is open source (AGPL-3.0), and you can run it on your own machine with Docker Compose: accounts, pairing, the encrypted relay, file parts and the admin console all live on your server. This guide takes you from an empty machine to phones and Macs connected to it.

The phone app and the Mac app are the same ones everyone downloads. They work with our server out of the box, and with yours once you enter its address. Nothing in your setup needs an account with us.

> [!NOTE]
> Your code never reaches any OpenPeas server, ours or yours: it stays on the Mac. The server carries end-to-end encrypted messages it can't open, plus accounts and devices. The one thing it can read is the optional web chat with a clone, which is off until you turn it on (section 3.5). See [security-model.md](security-model.md).

On this page:

1. [What you need](#1-what-you-need)
2. [Get the images or the code](#2-get-the-images-or-the-code)
3. [Configure](#3-configure)
4. [Start it](#4-start-it)
5. [HTTPS certificates](#5-https-certificates)
6. [Create the first admin](#6-create-the-first-admin)
7. [Push notifications](#7-push-notifications)
8. [Bring your team on](#8-bring-your-team-on)
9. [Backups and restore](#9-backups-and-restore)
10. [Upgrade](#10-upgrade)
11. [Monitoring and alerts](#11-monitoring-and-alerts)
12. [Troubleshooting](#12-troubleshooting)
13. [Hardening](#13-hardening)
14. [Uninstall](#14-uninstall)
15. [License and trademarks](#15-license-and-trademarks)

## 1. What you need

- **A Linux machine with Docker Engine and the Compose plugin** (Compose 2.24 or later). 2 CPU cores and 2 GB of memory are plenty for a team; the database and relay are small. A home server or a NAS works if it runs Docker and can be reached over HTTPS.
- **A domain name** pointing at that machine, for example `couchship.example.com`. Phones and Macs connect to `https://` that domain.
- **Ports 80 and 443** open to the internet (or to your VPN, if only your team should reach it). Port 80 is only used to get certificates.
- **An SMTP server** that can send mail from your domain, for sign-up and password-reset codes. Any provider works: Amazon SES, Postmark, your company mail server.
- Optional: **S3 or an S3-compatible store** (MinIO, Cloudflare R2, Backblaze B2) for backups and for files sent from phones. Without it, both stay in Docker volumes on the machine.

You don't need an Apple or Google developer account. Push notifications go through our free push relay (section 7).

## 2. Get the images or the code

Clone the repository. The deployment files are in `deploy/`:

```sh
git clone https://github.com/OpenPeas/openpeas.git
cd openpeas/deploy
```

| File | What it is |
|---|---|
| `compose.yaml` | The whole server: account service (with the admin console), PostgreSQL with pgBackRest, Mosquitto, and Caddy as the HTTPS front door. Optional Prometheus and Alertmanager |
| `.env.example` | The settings you fill in, copied to `.env` |
| `postgres/`, `broker/` | The PostgreSQL and Mosquitto images, built on your machine |
| `backup/restore.sh` | Point-in-time restore |
| `monitoring/` | Alert rules and an Alertmanager template |

The account service image is published on GitHub Container Registry for every release:

```
ghcr.io/couchship/couchship-account:<version>
```

By default Compose builds it from `services/account` on your machine. To use the published image instead, set `COUCHSHIP_ACCOUNT_IMAGE` in `.env` (section 3) and start with `--no-build`. Always pin a version tag, never `latest`, so upgrades happen when you choose (section 10).

## 3. Configure

```sh
cp .env.example .env
```

Fill in the four required things, then anything optional you want:

```sh
# Required
COUCHSHIP_DOMAIN=couchship.example.com
COUCHSHIP_TLS=you@example.com          # Caddy uses this email to get a Let's Encrypt certificate
SMTP_HOST=smtp.example.com
SMTP_USER=no-reply@example.com
SMTP_PASSWORD=                          # or leave empty and use a secret file (section 3.3)
SMTP_FROM=no-reply@example.com
```

`.env` is read by Compose and by the account service. Settings come in two groups.

### 3.1 Compose settings (`COUCHSHIP_…`)

| Setting | Default | What it does |
|---|---|---|
| `COUCHSHIP_DOMAIN` | `localhost` | The public domain. Phones and Macs use `https://COUCHSHIP_DOMAIN`; the relay is `wss://COUCHSHIP_DOMAIN/mqtt` |
| `COUCHSHIP_TLS` | `internal` | An email address: Caddy gets a Let's Encrypt certificate. `internal`: Caddy's own certificate, for local tests only; phones won't trust it |
| `COUCHSHIP_HTTP_PORT`, `COUCHSHIP_HTTPS_PORT` | `80`, `443` | Host ports |
| `COUCHSHIP_ACCOUNT_IMAGE`, `COUCHSHIP_POSTGRES_IMAGE`, `COUCHSHIP_BROKER_IMAGE` | Built locally | Use published images |
| `COUCHSHIP_EDGE_SUBNET`, `COUCHSHIP_EDGE_IP_RANGE`, `COUCHSHIP_PROXY_IP` | `172.29.240.0/24`, `172.29.240.128/25`, `172.29.240.10` | The internal network of the HTTPS proxy. Change all three together only if they clash with another network on the machine |
| `COUCHSHIP_BACKUP_REPO_TYPE` and `COUCHSHIP_BACKUP_S3_…` | `posix` (a local volume) | Where backups go (section 9) |
| `COUCHSHIP_BACKUP_RETENTION_DAYS` | `13` | How far back you can restore. Deleted data leaves the backups within 14 days |

Settings from earlier releases that start with `PP_` still work for one more release; when both are set, `COUCHSHIP_` wins.

### 3.2 Account service settings

These are the ones a self-hosted server usually touches. Every setting is checked at startup: a wrong value stops the service with a message that names the setting, never its value.

| Setting | Default | What it does |
|---|---|---|
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Required | Sending sign-up and reset codes. Set all four or none |
| `SMTP_SECURITY`, `SMTP_PORT` | `starttls`, 587 | `tls` uses port 465. There is no plain-text option; certificates are always checked |
| `SMTP_CA_FILE` | System roots | A PEM root certificate for a mail server with a private CA |
| `SERVER_NAME` | `CouchShip` | The name phones and Macs show for your server |
| `LOGIN_METHODS` | `email` | Add `apple`, `google` only with your own Apple and Google client IDs (`APPLE_CLIENT_IDS`, `GOOGLE_CLIENT_IDS`) |
| `ADMIN_ENABLED` | `1` in `compose.yaml` | Serves the admin console at `/admin` |
| `ADMIN_ORIGIN` | `https://` + the request's host | Set it when the admin console has its own domain, for example `https://admin.example.com` |
| `PUSH_RELAY_URL` | `https://push.couchship.com` in `compose.yaml` | The push relay (section 7). The server's relay key is created on first start |
| `LIVE_ACTIVITY_PLAIN` | `true` | `false`: the iPhone Lock Screen and Dynamic Island show only counts, never task names or the start of commands, for every phone on your server |
| `BLOB_STORE` | `local` | Where encrypted file parts sent from phones wait for the Mac: `local` (the `blobs` volume) or `s3` |
| `BLOB_S3_BUCKET`, `BLOB_S3_REGION`, `BLOB_S3_ENDPOINT`, `BLOB_S3_PATH_STYLE` | None | With `BLOB_STORE=s3`. Leave `BLOB_S3_ENDPOINT` empty for AWS; set it for MinIO and other S3-compatible stores (usually with `BLOB_S3_PATH_STYLE=true`). Credentials come from `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or the machine's role |
| `BLOB_ACCOUNT_QUOTA_MB` | `1024` | How much an account can have waiting at once. Each file is at most 100 MB, and parts are deleted once the Mac has them, 24 hours at the latest |
| `VOICE_PROVIDER` | Voice off | `soniox`, or `openai` for any OpenAI-compatible speech-to-text API (your own Whisper server, for example). See section 3.4 |
| `PRIVACY_URL`, `TERMS_URL` | openpeas.com's | Your own privacy policy and terms; the apps link to them |
| `DOWNLOAD_IOS`, `DOWNLOAD_ANDROID`, `DOWNLOAD_MAC` | Not shown | Download links your server hands to the apps |
| `REPORT_MAIL_TO` | none | Where reports go when someone reports a message, a person or a page. **Set it to an address you read.** Without it, the server warns at startup and keeps reports only in its database; they're mailed once you set it |
| `TERMS_CURRENT_VERSION` | `2` | The version of the terms people agree to before they use contacts. Raise it by one when you change your own terms, and everyone is asked again |
| `LOG_RETENTION_DAYS` | `30` | How long request logs (with IP addresses) are kept |
| `RELAY_OFFLINE_TTL_SEC` | `604800` (7 days) | How long messages wait for a device that's offline; 7 days at most |
| `RELAY_QUEUE_MAX_MESSAGES`, `RELAY_QUEUE_MAX_BYTES` | `200`, 1 MB | Per device, while it's offline |

The complete list, with every limit and every startup check, is in `services/account/src/config.ts`, which reads every setting; `deploy/.env.example` lists the ones a self-hosted server usually sets. Compose already sets `HOST`, `PORT`, `METRICS_HOST`, `METRICS_PORT`, `BROKER_URL`, `RELAY_PUBLIC_URL`, `TRUSTED_PROXIES`, `BLOB_DIR`, `VISITOR_FILES_DIR`, `LOG_DIR` and `BACKUP_STATUS_FILE`; don't override them in `.env`.

### 3.3 Secrets

You don't write any passwords or keys yourself. On first start, `secrets-init` creates them at random and puts each one in a volume that only the service using it can read:

| Secret | Used for |
|---|---|
| `data_key` | Encrypts email addresses and other sensitive fields in the database |
| `pgbackrest_cipher_pass` | Encrypts every backup |
| `relay_key` | Your server's identity at the push relay |
| Database and Mosquitto passwords | Internal connections |

To keep the SMTP password out of `.env`, leave `SMTP_PASSWORD=` empty and write it into the account service's secret volume:

```sh
printf '%s' '<smtp password>' | docker run --rm -i -v couchship_secrets-account:/s alpine:3.24 \
  sh -c 'cat > /s/smtp_password && chown 1000:1000 /s/smtp_password && chmod 0400 /s/smtp_password'
```

> [!IMPORTANT]
> **Copy `data_key` and `pgbackrest_cipher_pass` somewhere off the machine right after the first start.** Without them, the email addresses in the database and every backup are unreadable.
>
> ```sh
> docker run --rm -v couchship_secrets-account:/s:ro alpine:3.24 cat /s/data_key
> docker run --rm -v couchship_secrets-postgres:/s:ro alpine:3.24 cat /s/pgbackrest_cipher_pass
> ```

### 3.4 Voice input (optional)

The microphone in the phone's message box sends a recording to your server, which hands it to a speech-to-text service and returns the text. Recordings stay in memory only and are never written to disk or logs. With no `VOICE_PROVIDER`, the microphone doesn't appear.

```sh
VOICE_PROVIDER=soniox
SONIOX_API_KEY=<your key>
# SONIOX_API_URL=https://api.eu.soniox.com   # keep audio in the EU

# or any OpenAI-compatible endpoint, including one you run yourself
VOICE_PROVIDER=openai
VOICE_API_URL=https://whisper.internal.example.com/v1
VOICE_MODEL=whisper-1
```

The first time someone uses voice, the app names the service from `VOICE_PROVIDER_NAME`, so set it to what your users should see.

### 3.5 Contacts and clones

**Contacts and handing tasks over need no setup.** Messages and files between people are encrypted on their devices, like everything else, and wait on your server until they're picked up. Everyone has to be on the same server: people on yours can't add people on ours.

**Web chat with a clone is off by default.** With it, someone on your server can pick a public address, and anyone with the link can write to them from a browser. These chats are not end-to-end encrypted. Your server stores them encrypted, but it holds the key, so whoever runs the server could read them. Tell your users before you turn it on.

It takes three keys that only your server has. Create them once:

```sh
for k in web_chat_vault_key web_box_key web_sign_key; do
  openssl rand -base64 32 | tr -d '\n' | docker run --rm -i -v couchship_secrets-account:/s alpine:3.24 \
    sh -c "cat > /s/$k && chown 1000:1000 /s/$k && chmod 0400 /s/$k"
done
```

Then add two lines to `.env` and run `docker compose up -d`:

```sh
WEB_ORIGIN=https://couchship.example.com   # where the chat pages are: your server's own address
CLONE_AUTO_REPLY=false                     # a clone drafts, and its owner sends. Don't leave this line out
```

| Setting | What it does |
|---|---|
| `WEB_CHAT_VAULT_KEY`, `WEB_BOX_KEY`, `WEB_SIGN_KEY` | The three keys, if you'd rather set them in `.env` than in the files above. Set all three or none, each one different. The first encrypts the chats and the files in them; the other two seal and sign what the server passes to the owner's devices for a visitor |
| `WEB_ORIGIN` | The address of the chat pages, with `https://` and no path. With the keys set and this missing, the service doesn't start |
| `WEB_EDGE_KEY` | Only if you put a CDN in front of the chat pages: a secret of 32 to 128 letters and digits that the CDN sends with each request, so limits count the visitor's address and not the CDN's |
| `WEB_APPLE_CLIENT_ID`, `WEB_GOOGLE_CLIENT_ID` | Your own Apple and Google client IDs for signing in on the chat page. Without them, visitors sign in with email |
| `PEOPLE_LIMIT_…`, `WEB_FILES_MIN_FREE_MB` | How much people and visitors can send a day, and how much free disk space the server keeps. The defaults are fine for a team |

> [!IMPORTANT]
> **Copy the three keys off the machine, and never change them.** Without the first, every web chat is unreadable for good. With a new second or third one, the owners' devices stop trusting what the server passes on until they've checked in again.

- **The address to share is on your own domain:** `https://couchship.example.com/u/<name>`. The link, card and QR code the Mac app makes are for openpeas.com, so don't use them with your own server.
- **Pages a clone makes stay off** on a self-hosted server: `CLONE_BUILD` is `off` unless you change it, and nothing is made while `CLONE_AUTO_REPLY` is `false`. They would also need a second domain that has nothing to do with your server's (`MADE_PAGES_ORIGIN`) and a folder on a volume of its own (`MADE_PAGES_DIR`); `services/account/src/web/config.ts` reads those settings.
- **Files from web chats** live in the `visitor-files` volume for up to 30 days. They aren't part of the database backups.

## 4. Start it

```sh
docker compose up -d
docker compose ps
```

The first start builds the images (a few minutes), creates the secrets, sets up the database and gets a certificate. When every service shows `healthy`, open `https://couchship.example.com/admin` in a browser: you should see the admin sign-in page.

Starting with nothing configured is safe too: the account service refuses to start and says what's missing (`docker compose logs account`), while the database and relay come up. That's by design.

**Only Caddy has open ports** (80 and 443). The account service, PostgreSQL, Mosquitto and the metrics port are reachable only inside the Compose network. Devices come in over HTTPS and WSS only.

## 5. HTTPS certificates

Caddy, included in `compose.yaml`, gets and renews a Let's Encrypt certificate for `COUCHSHIP_DOMAIN` by itself. You don't put anything in front of it. It needs:

- `COUCHSHIP_TLS` set to an email address;
- the domain's DNS pointing at the machine;
- ports 80 and 443 reachable from the internet while the certificate is issued and renewed.

If the server is only on a private network, Let's Encrypt can't reach it. Then either use DNS-based issuance by building Caddy with your DNS provider's module, or put your own load balancer in front, set `COUCHSHIP_HTTPS_PORT` to an internal port, and make sure the load balancer passes WebSocket upgrades on `/mqtt`.

Phones and Macs refuse anything but a valid HTTPS certificate. `COUCHSHIP_TLS=internal` is only for trying the server on your own machine.

## 6. Create the first admin

Admins sign in to the console at `/admin`. Create the first one on the server:

```sh
docker compose exec account couchship-admin create alice
```

You're asked for the password twice; it never goes on the command line. At the first sign-in, the console asks the admin to set up two-step verification with an authenticator app and shows recovery codes once.

Other commands: `couchship-admin list`, `couchship-admin reset-password <name>` (signs that admin out everywhere and clears two-step verification), `couchship-admin remove <name>`.

What admins can do in the console: find accounts, disable and re-enable them, delete them, remove devices, change device limits, export an account's data, take down a page a clone made, turn off a clone's public address. The dashboard shows sign-ups and computers online, new pairings, active accounts and notifications per day, and the push relay's status. Admins can't read anyone's messages, and can't approve anything on a user's behalf. Every admin action is logged, and the log can't be edited.

## 7. Push notifications

Apple and Google only accept notifications from the app's publisher, so every OpenPeas server, ours and yours, sends them through the OpenPeas push relay at `https://push.couchship.com`. `compose.yaml` points there already.

- **It works on first start.** Your server registers itself with its relay key the first time it sends a notification. There's nothing to apply for.
- **10,000 notifications a day per server, free.** That's far more than a team needs: a notification only goes out when someone is needed and isn't at the computer. Live Activity updates count toward it.
- **What the relay sees**: a random device ID, the push token, and for a normal notification only its type (one of nine codes) and, for contacts, a number the phone uses to fetch the message. The relay turns the type into a fixed sentence, such as "Something needs you" or "You have a new message", so your server can't put anything else in a notification. Live Activity updates also carry the task name and the start of the command, unless you set `LIVE_ACTIVITY_PLAIN=false`. The relay keeps nothing of the content; it stores device IDs and tokens only.
- **Your server's relay ID** is in the startup log and on the admin console's dashboard, with today's count. If you ever need to contact us about the relay, send that ID, never the key.
- Unusual traffic (far over the daily amount, or a burst of new tokens) is slowed down automatically while we take a look. The account service logs it, and the admin dashboard shows it, when your server is slowed down or near the daily amount.

## 8. Bring your team on

The admin console's **Invite members** page has a ready-to-send note with your server's address. It says what each person does:

1. **Install three things**: OpenPeas on the phone (App Store or Google Play), OpenPeas on the Mac (from [openpeas.com/download](https://openpeas.com/download)), and Claude Code.
2. **On the Mac**: in OpenPeas's setup, choose **Use my own server** and enter `https://couchship.example.com`. The Mac shows the server's name when it connects.
3. **On the phone**: on the sign-in page, tap **Use My Own Server** and scan the code the Mac shows. The phone picks up the server address from the code. Sign up or sign in on your server, and the Mac is connected too.

To go back to our server: on the phone, sign out and tap **Back to Official Server**; on the Mac, switch server in Settings. Accounts don't move between servers; each server has its own.

## 9. Backups and restore

PostgreSQL is backed up continuously by pgBackRest, encrypted with AES-256:

- WAL is archived at least every 5 minutes, so you lose at most a few minutes of data.
- A full backup is taken every 19 hours.
- **You can restore to any moment in the last 13 days. Deleted data, such as a deleted account, is gone from every backup within 14 days.** Those two numbers are deliberate: keeping more would keep deleted data longer.

By default backups live in a volume on the same machine, which doesn't survive the machine dying. Send them to S3 or an S3-compatible store:

```sh
COUCHSHIP_BACKUP_REPO_TYPE=s3
COUCHSHIP_BACKUP_S3_BUCKET=couchship-backups
COUCHSHIP_BACKUP_S3_REGION=us-east-1
COUCHSHIP_BACKUP_S3_ENDPOINT=s3.us-east-1.amazonaws.com   # or your MinIO host
COUCHSHIP_BACKUP_S3_URI_STYLE=host                         # path for MinIO
```

Put the access key in the `couchship_secrets-postgres` volume as `s3_key` and `s3_key_secret`. Don't turn on bucket versioning: old versions would keep deleted data past 14 days.

Check and restore:

```sh
docker compose exec postgres pp-backup-info.sh            # backups, earliest and latest restore points
sh backup/restore.sh '2026-11-20 10:00:00+00'             # restore to this moment (always with a time zone)
sh backup/restore.sh latest                               # restore to the newest point, e.g. on a new disk
```

`restore.sh` checks the target first and changes nothing if it's out of range. Then it stops the account service and Caddy, restores, and starts everything again. Anything written after the target time is lost.

Practice a restore every few months on a spare machine. A backup you've never restored isn't a backup.

Also keep: `data_key`, `pgbackrest_cipher_pass` and `relay_key` (section 3.3), the three web chat keys if you made them (section 3.5), and your `.env`.

## 10. Upgrade

Read the release notes first; any manual step is listed there.

```sh
cd openpeas
git fetch --tags && git checkout v1.1.0      # or set COUCHSHIP_ACCOUNT_IMAGE to the new tag
cd deploy
docker compose pull                          # published images
docker compose up -d --build                 # rebuilds local images, runs database migrations, restarts
docker compose ps
```

- Database migrations run by themselves at startup and only move forward. Before a big upgrade, note the time: if something goes wrong, go back to the previous version and `sh backup/restore.sh '<that time>'`.
- Phones and Macs keep working through the restart; they reconnect on their own.
- Your server tells the apps the minimum app version it accepts. Older apps show a page asking the user to update. Each release's notes say which app versions it works with.
- Settings renamed in a release keep their old names for one more release.

## 11. Monitoring and alerts

The account service exposes Prometheus metrics and a health check on an internal port that isn't reachable from outside. To run Prometheus and Alertmanager next to it:

```sh
cp monitoring/alertmanager.example.yml monitoring/alertmanager.yml   # who gets alerts, and how
mkdir -p monitoring/secrets && printf '%s' '<smtp password>' > monitoring/secrets/smtp_password
docker compose --profile monitoring up -d
```

The rules in `monitoring/alerts.yml` cover: a service down, no database or relay connection, errors over 5%, slow requests, sudden jumps in rate-limit hits or failed sign-ins, half the computers going offline, and backups that stopped (no full backup in 22 hours, or no cleanup in 3 hours). Backup alerts need action the same day: if backups stop, deleted data stays longer than 14 days.

Metric labels never contain emails, tokens, device IDs, IP addresses or content.

All services restart by themselves if they crash (`restart: unless-stopped`), and devices reconnect on their own. Make sure Docker starts at boot.

## 12. Troubleshooting

| What you see | What to check |
|---|---|
| `account` keeps restarting | `docker compose logs account`: it names the missing or wrong setting, usually SMTP |
| Every request gets "HTTPS only" (400) | You put another proxy in front without passing the right headers, or changed `TRUSTED_PROXIES`. Leave it as Compose sets it |
| No certificate | DNS doesn't point at the machine yet, or port 80 is blocked. `docker compose logs caddy` |
| The Mac says it can't reach the server | Open `https://your-domain/v1/server-config` in a browser on that Mac. It should show your server's name |
| The phone connects but messages don't move | WebSocket blocked on the way: `/mqtt` must pass WebSocket upgrades through every proxy and firewall |
| No sign-up emails | SMTP settings, and the spam folder. Your domain needs SPF and DKIM for the sending address |
| Opening `/u/<name>` shows "not found" | The three web chat keys aren't set, or nobody on your server picked that name (section 3.5). `docker compose logs account` names a key that's missing or malformed |
| No push notifications | The startup log and the admin dashboard show the relay ID and today's count. Check that the server can reach `https://push.couchship.com` |
| Port 80 or 443 already in use | Set `COUCHSHIP_HTTP_PORT` and `COUCHSHIP_HTTPS_PORT`, and put the other service elsewhere; phones need 443 or an explicit port in the address |
| Restore refuses the time | It needs a time zone, can't be in the future, and can't be earlier than the oldest backup (`pp-backup-info.sh`) |

Account service logs are files in the `account-logs` volume:

```sh
docker compose exec account sh -c 'tail -f /app/var/log/account-*.log'
```

Still stuck? Ask in [Discussions](https://github.com/OpenPeas/openpeas/discussions). Never post your `.env`, keys or logs with IP addresses.

## 13. Hardening

The defaults are already the safe ones. On top of them:

- **Open only 80 and 443.** Allow SSH from your own addresses only. If only your team uses the server, put it behind your VPN.
- **Keep it current.** Watch the repository's releases and upgrade within a week for security fixes. Keep the host's OS and Docker up to date.
- **Back up off the machine** (section 9), including the keys from section 3.3.
- **Give the admin console its own domain** (`ADMIN_ORIGIN`) and limit who can reach `/admin`, for example with an IP allow list on your firewall. Every admin uses two-step verification.
- **Turn off Live Activity text** with `LIVE_ACTIVITY_PLAIN=false` if task names mustn't leave your server.
- **Leave web chat off** (section 3.5) if nothing readable may sit on your server.
- **Turn off voice input**, or point it at your own speech-to-text server, if recordings mustn't leave your network.
- **Only use your own SMTP account** for this server, with SPF, DKIM and DMARC set up.
- **Keep the logs short.** `LOG_RETENTION_DAYS` defaults to 30. Request logs have IP addresses; if you keep them longer, say so in your own privacy notice.
- Report security issues privately, as described in [SECURITY.md](../SECURITY.md).

## 14. Uninstall

Before you shut the server down for good, tell your team to delete their accounts or switch back to our server (section 8). Then:

```sh
cd openpeas/deploy
docker compose --profile monitoring down -v     # stops everything and deletes all volumes: data, backups in volumes, keys
```

`-v` deletes the database, the local backups and the secrets. There's no undo. Backups you sent to S3 stay in your bucket until you delete them. On the push relay, your server's device IDs and tokens stop being used and are cleared when the apps register somewhere else.

## 15. License and trademarks

- **The server is AGPL-3.0** (`services/LICENSE`). You can run it, change it and use it at work for free. If you change it and let other people use your changed version over a network, you must offer those users the source code of your version, for example with a link in your server's admin console or website. Running it unchanged for your own team needs nothing extra.
- **The phone app, the Mac app and the Claude Code plugin are Apache-2.0** (`LICENSE`).
- **The OpenPeas name and icon are trademarks.** Running your own OpenPeas server and saying so is fine. If you build and publish your own version of the apps, give it a different name and icon.

OpenPeas is independent and not made by Anthropic. Claude and Claude Code are trademarks of Anthropic.

---

Questions about this guide and mistakes you find in it are welcome as issues. Also see the website's [self-hosting guide](https://openpeas.com/guides/self-host-server) and [reference](https://openpeas.com/docs/self-hosting-reference).

Last updated: 2026-12-12
