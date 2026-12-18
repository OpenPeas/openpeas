# deploy

Everything you need to run your own OpenPeas server with Docker Compose: the account service with the admin console, PostgreSQL with encrypted point-in-time backups (pgBackRest), the Mosquitto relay, and Caddy for HTTPS.

The step-by-step guide is [docs/self-hosting.md](../docs/self-hosting.md), including how to turn on the web chat for clones (section 3.5; it's off until you create its keys). In short:

```sh
cp .env.example .env        # your domain, an email for the certificate, your SMTP server
docker compose up -d
docker compose exec account couchship-admin create <name>
```

| Path | What it is |
|---|---|
| `compose.yaml` | The whole server. Only Caddy opens ports (80, 443) |
| `.env.example` | The settings you fill in |
| `postgres/` | PostgreSQL 16 with pgBackRest: continuous encrypted backups, restore to any moment in the last 13 days |
| `broker/` | Mosquitto with a small plugin that keeps internal accounts off the public WebSocket port |
| `backup/restore.sh` | Point-in-time restore |
| `monitoring/` | Prometheus scrape config, alert rules and an Alertmanager template (`docker compose --profile monitoring up -d`) |
| `test/` | Runs the whole server test suite against this Compose setup: `sh deploy/test/run.sh` (needs only Docker) |

Every image is pinned to a version and digest. Secrets are generated on first start and never stored in the repository.
