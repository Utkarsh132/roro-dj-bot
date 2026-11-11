# Roro production image.
#
# Multi-stage keeps build-only configuration out of runtime. The runtime carries
# built pages, public assets/content, dependencies and the TypeScript sources
# required by the worker, plus ffmpeg. No private local state or secrets belong
# in either the build context or the shipped image.
#
# ffmpeg is a hard requirement, not an optimisation — the audio pipeline shells
# out to it for preview generation and waveform extraction. An image without it
# boots fine and then fails every upload, which is the worst way to find out.

# --- Dependencies ----------------------------------------------------------
FROM node:24-slim AS deps
WORKDIR /app

# openssl is needed by Prisma's query engine.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
# `npm install` rather than `npm ci`.
#
# sharp ships prebuilt native binaries as platform-specific optional
# dependencies, and a lockfile generated on macOS cannot record the linux-x64
# set this image needs — `npm ci` then refuses the install as out of sync. The
# lockfile is still copied in and still pins every resolvable version; npm only
# adds the platform binaries it could not have known about.
RUN npm install --include=dev --no-audit --no-fund

# The maintained website-auth client has its own React/Vite dependency graph.
# Do not pull in the standalone development app or its separate login screen.
COPY integrations/dj-bot/package.json integrations/dj-bot/package-lock.json ./integrations/dj-bot/
RUN npm ci --prefix integrations/dj-bot --include=dev --no-audit --no-fund


# --- Build -----------------------------------------------------------------
FROM node:24-slim AS build
WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/integrations/dj-bot/node_modules ./integrations/dj-bot/node_modules
COPY . .

# The Prisma client is generated into src/generated and is gitignored, so it
# must be produced here rather than copied in.
#
# prisma.config.ts resolves DATABASE_URL eagerly, but `generate` only reads the
# schema — it never opens a connection. A placeholder satisfies the config
# loader without baking a real credential into a layer. The runtime stage takes
# the actual URL from the environment.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"
RUN npx prisma generate

# Use the saved self-hosted font snapshot; no running preview or production
# website is consulted during the off-server build.
RUN node scripts/build-dj-integration.mjs --saved-font-snapshot --self-contained

# NEXT_PHASE tells the env validator this is a build, not a running server, so
# the production-only payment and email policy checks do not block compilation.
ENV NEXT_PHASE=phase-production-build
ENV NEXT_TELEMETRY_DISABLED=1

# V8 defaults its old-space to a fraction of visible RAM, and on a 2 GB host
# that ceiling lands below what type-checking this project needs — the build
# dies with "Ineffective mark-compacts near heap limit" even when swap is free.
# Build this image off-server with sufficient memory. This build-only setting
# does not establish a safe runtime budget on the small website host.
ENV NODE_OPTIONS=--max-old-space-size=3072

# Next collects page data by importing server modules, which constructs the
# validated env. AUTH_SECRET is structurally required, so compilation needs
# *a* value. This one is build-scope only: build and runtime are separate
# stages, so nothing here reaches the shipped image. If the real secret is
# missing at runtime the server refuses to start, which is the behaviour we
# want — a placeholder that silently became the production signing key would
# be far worse than a failed boot.
ENV AUTH_SECRET="build-stage-placeholder-not-used-at-runtime-0000"
RUN npm run build


# --- Runtime ---------------------------------------------------------------
FROM node:24-slim AS runtime
WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

# Run unprivileged. The node image ships a `node` user for exactly this.
#
# .storage is created here, owned by node, specifically so a named volume
# mounted over it inherits that ownership. Docker seeds an empty volume from
# the image directory it covers; if the directory does not exist in the image
# the volume is created root-owned, and an unprivileged process then fails
# every write. Only used when STORAGE_DRIVER=local — with s3 it stays empty.
RUN mkdir -p /app/.storage /app/.mail \
 && chown -R node:node /app
USER node

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
# Articles are loaded at runtime from content/blog; omitting these files makes
# a valid image silently expose an empty blog on a cold request.
COPY --from=build --chown=node:node /app/content ./content
# The whole of src, not just the generated client.
#
# The worker (`npx tsx src/lib/queue/worker.ts`) is executed from this image
# with a different command, and tsx compiles from source at start-up — so it
# needs the actual TypeScript, plus the tsconfig that maps the `@/*` alias its
# imports are written in. Shipping only src/generated left the image able to
# serve pages but unable to start a worker, which silently disables every
# queued job: email delivery and notification fan-out both live there, so
# verification and password-reset mail would queue forever and never send.
COPY --from=build --chown=node:node /app/src ./src
COPY --from=build --chown=node:node /app/tsconfig.json ./tsconfig.json
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/prisma.config.ts ./prisma.config.ts
COPY --from=build --chown=node:node /app/next.config.ts ./next.config.ts

EXPOSE 3000

# The worker runs from this same image with a different command, so both stay
# on exactly the version that was built and tested together.
CMD ["npm", "run", "start"]
