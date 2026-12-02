# The Temporal worker, on Bun. Build context: the repository root.
#   docker build -f apps/worker/Dockerfile .
#
# Bun runs the TypeScript sources directly, so there is no compile step. The
# image is Debian-based, not Alpine, because Temporal's native module
# (@temporalio/core-bridge) has no musl build.

FROM oven/bun:1.4.4-debian
ENV NODE_ENV=production
WORKDIR /app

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
COPY apps/worker apps/worker
# The agent files (SM6): the worker reads them when a run starts, from
# ../../../agents relative to apps/worker/src.
COPY agents agents

# The screenshots of attempts (SM4): a volume mounted here starts owned by bun.
RUN mkdir -p /data/evidence && chown bun:bun /data/evidence

USER bun
WORKDIR /app/apps/worker
CMD ["bun", "src/worker.ts"]
