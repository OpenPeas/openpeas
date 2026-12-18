# Image for the push relay. Written like services/account/Dockerfile:
# multi-stage, the runtime image carries only code, migrations and production dependencies, runs as the non-root node user, and pins the base image version and digest.
# Build: docker build -t couchship/push-relay:local services/push-relay
# Start: run the migration once with `node scripts/migrate.ts`, then start `node src/server.ts` (see README.md section 4 for configuration; production needs the APNs .p8).
FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime
RUN apk add --no-cache tini=0.19.0-r3
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
ENV NODE_ENV=production
USER node
EXPOSE 8090
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.ts"]
