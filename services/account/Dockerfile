# Image for the account service (BE-61): self-hosted and official hosting use the same one, differing only in configuration (environment variables, secret files).
# Multi-stage: deps installs production dependencies only; the runtime image carries just the code, migrations and those dependencies, and runs as the non-root node user. Base image versions are pinned.
# Build (from the repository root): docker build -f services/account/Dockerfile -t couchship/account:local . (or docker compose build in deploy/).
# Start: tini is PID 1 (forwards signals, reaps zombies); container-entry.sh reads passwords from secret files, then starts node src/server.ts.
FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps
WORKDIR /app
COPY services/account/package.json services/account/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime
RUN apk add --no-cache tini=0.19.0-r3
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY services/account/package.json ./
COPY services/account/src ./src
COPY services/account/scripts ./scripts
COPY services/account/migrations ./migrations
# Admin console web pages (apps/admin/public): the build context is the repository root (the root .dockerignore lets only these through)
COPY apps/admin/public ./admin-web
# couchship-admin command (create, reset, delete, list admins): goes through the same entry point as the service to read secrets and assemble DATABASE_URL
RUN printf '#!/bin/sh\nexec sh /app/scripts/container-entry.sh node /app/src/admin/cli.ts "$@"\n' > /usr/local/bin/couchship-admin && chmod 0755 /usr/local/bin/couchship-admin
# File chunks sent by the phone go in /app/var/blobs (mounted as a volume by compose). Create it and hand it to the node user first; a newly mounted volume keeps that owner.
# Web visitor files go in /app/var/visitor-files (encrypted, kept separate from the above, and also mounted as a volume, or a redeploy would lose them).
# Logs are written per day under /app/var/log (mounted as a volume by compose, LOG_DIR) and whole files are deleted on expiry.
RUN mkdir -p /app/var/blobs /app/var/visitor-files /app/var/outbox /app/var/log && chown -R node:node /app/var
ENV NODE_ENV=production BLOB_DIR=/app/var/blobs VISITOR_FILES_DIR=/app/var/visitor-files ADMIN_WEB_DIR=/app/admin-web
USER node
EXPOSE 8080 9464
# Health check hits /healthz on the internal port (healthy only when both database and broker are reachable, BE-65).
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.METRICS_PORT||9464)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--", "sh", "/app/scripts/container-entry.sh"]
CMD ["node", "src/server.ts"]
