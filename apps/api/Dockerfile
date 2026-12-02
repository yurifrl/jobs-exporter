# The API, on Bun. Build context: the repository root.
#   docker build -f apps/api/Dockerfile .
# Also the image of the one-shot `migrate` service (see compose.yaml).

# Stage 1: build the web page (apps/web) to static files. Needs dev
# dependencies (Vite), so it installs everything; none of it reaches the
# final image except apps/web/dist. The output is static, so it runs on the
# build platform and is not emulated for other target platforms.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.4-debian AS web
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/agents/package.json packages/agents/
COPY packages/apply/package.json packages/apply/
COPY packages/blocks/package.json packages/blocks/
COPY packages/classify/package.json packages/classify/
COPY packages/companies/package.json packages/companies/
COPY packages/contract/package.json packages/contract/
COPY packages/cv/package.json packages/cv/
COPY packages/filters/package.json packages/filters/
COPY packages/forms/package.json packages/forms/
COPY packages/mail/package.json packages/mail/
COPY packages/postings/package.json packages/postings/
COPY packages/profile/package.json packages/profile/
COPY packages/runs/package.json packages/runs/
COPY packages/sources/package.json packages/sources/
COPY packages/store/package.json packages/store/
COPY packages/study/package.json packages/study/
COPY packages/submissions/package.json packages/submissions/
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN bun run --filter @exporter/web build

# Stage 2: the API, which also serves the page built above.
FROM oven/bun:1.4.4-debian
WORKDIR /app
ENV NODE_ENV=production
# Manifests first, so the install layer is reused until a dependency changes.
# Every workspace's package.json must be here for the lockfile to match.
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/agents/package.json packages/agents/
COPY packages/apply/package.json packages/apply/
COPY packages/blocks/package.json packages/blocks/
COPY packages/classify/package.json packages/classify/
COPY packages/companies/package.json packages/companies/
COPY packages/contract/package.json packages/contract/
COPY packages/cv/package.json packages/cv/
COPY packages/filters/package.json packages/filters/
COPY packages/forms/package.json packages/forms/
COPY packages/mail/package.json packages/mail/
COPY packages/postings/package.json packages/postings/
COPY packages/profile/package.json packages/profile/
COPY packages/runs/package.json packages/runs/
COPY packages/sources/package.json packages/sources/
COPY packages/store/package.json packages/store/
COPY packages/study/package.json packages/study/
COPY packages/submissions/package.json packages/submissions/
RUN bun install --frozen-lockfile --production

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
# The agent files (SM6): `agents.list` reads them, from ../../../agents
# relative to apps/api/src.
COPY agents agents
# Where static.ts looks by default: ../../web/dist from apps/api/src.
COPY --from=web /app/apps/web/dist apps/web/dist

# The screenshots of attempts (SM4): a volume mounted here starts owned by bun.
RUN mkdir -p /data/evidence && chown bun:bun /data/evidence

USER bun
WORKDIR /app/apps/api
# A container must listen on every interface to be reachable through its
# published port. Compose publishes that port on 127.0.0.1 only. Outside a
# container the API's own default is 127.0.0.1.
ENV API_HOST=0.0.0.0
EXPOSE 4400
CMD ["bun", "src/server.ts"]
