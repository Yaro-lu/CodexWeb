FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS chat
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY *.ts *.js ./
COPY public ./public
COPY tests/*.test.ts ./tests/
RUN bun test tests && bun run build
CMD ["bun","run","server.ts"]

FROM node:24-bookworm-slim AS gateway
WORKDIR /app
COPY gateway/ ./
COPY public/embed.css ./base.css
COPY mobile/ /mobile/
COPY --from=chat /app/public/embed.bundle.js /mobile/chat.js
CMD ["node","/app/server.mjs"]
