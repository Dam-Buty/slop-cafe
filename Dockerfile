# slop-cafe: one Node process (Hono HTTP server + Discord bot).
# Multi-stage: compile TypeScript with the full toolchain, then ship only dist/ and the
# production node_modules on a slim Node image. Data (SQLite files, game builds) lives in the
# /app/data volume, never in the image. See docs/DEPLOY.md.

ARG NODE_VERSION=24

# --- Native toolchain ---------------------------------------------------------------------------
# better-sqlite3 is a native module. Its install script downloads a prebuilt binary matching the
# image (glibc, Node ABI, CPU); the compilers are a fallback when no prebuilt binary exists.
# Both install stages share this base, so the binary is built for the runtime image's Node.
FROM node:${NODE_VERSION}-slim AS toolchain
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# --- Build: all dependencies, compile src/ to dist/ ----------------------------------------------
FROM toolchain AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# --- Production dependencies only (no TypeScript, vitest, biome, esbuild) -----------------------
FROM toolchain AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# --- Runtime -----------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
# dist/ holds the compiled JS and the SQL migrations (copied by scripts/copy-assets.mjs), applied
# automatically at startup.
COPY --chown=node:node --from=build /app/dist ./dist
# A named volume mounted on /app/data inherits this ownership when it is first created.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
# Liveness probe on /health. The slim image has no curl: use Node's fetch.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# node directly (not npm start) so SIGTERM reaches the app, which closes the bot and the databases.
CMD ["node", "dist/index.js"]
