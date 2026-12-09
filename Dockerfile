# syntax=docker/dockerfile:1

# ---- Toolchain: Node 24 + pnpm. Also the image behind `docker compose run dev`. ----
FROM node:24-alpine AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV COREPACK_HOME=/usr/local/share/corepack
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@11.15.1 --activate \
  && mkdir -p /pnpm/store /app && chown -R node:node /pnpm /app
WORKDIR /app

# ---- Build stage: install workspace deps, typecheck, build the spectator client ----
FROM base AS build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/client/package.json apps/client/package.json
COPY apps/bots/package.json apps/bots/package.json
RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps
RUN pnpm -r typecheck && pnpm --filter @yahtzee/client build

# ---- Runtime stage: server + SQLite persistence + built client ----
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
ENV PORT=8080
ENV DB_PATH=/data/yahtzee.sqlite
WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/tsconfig.base.json ./tsconfig.base.json
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/bots ./apps/bots
COPY --from=build /app/apps/client/dist ./apps/client/dist

RUN mkdir -p /data && chown node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=8s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["./apps/server/node_modules/.bin/tsx", "apps/server/src/index.ts"]
