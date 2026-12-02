# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS bun-bin
COPY --from=oven/bun:1-slim /usr/local/bin/bun /usr/local/bin/bun

FROM bun-bin AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM deps AS builder
COPY tsconfig.json vite.config.ts index.html server.ts ./
COPY frontend ./frontend
COPY backend ./backend
RUN bun run build

FROM bun-bin AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM node:22-bookworm-slim AS runner
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates fonts-dejavu-core gosu \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json server.ts ./
COPY backend/src ./backend/src
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN test -s /usr/local/bin/docker-entrypoint.sh \
  && sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
  && chmod 755 /usr/local/bin/docker-entrypoint.sh \
  && mkdir -p /data/documents /data/backups \
  && chown -R node:node /app /data

EXPOSE 3000

ENTRYPOINT ["/bin/sh", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.ts"]
