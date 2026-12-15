# The substrate host (sandbox chats), on Bun. Build context: the repository root.
#   docker build -f apps/substrate/Dockerfile .
#
# A Temporal worker with activities only (queue `exporter-substrate`) that
# drives the `ax` CLI. `ax ssh` starts `kubectl port-forward` to the cluster's
# router, so the image holds both. The in-sandbox program (exporter-agent.py)
# is read here and copied into the sandbox, where it runs: no Python here.
# Debian-based, not Alpine, because Temporal's native module
# (@temporalio/core-bridge) has no musl build.

# Stage 1: the ax CLI, built from upstream source at a pinned tag and commit.
# Go cross-compiles, so it runs on the build platform for every target.
FROM --platform=$BUILDPLATFORM golang:1.27.1-bookworm AS ax
ARG TARGETOS
ARG TARGETARCH
ARG AX_TAG=v0.4.0-rc.1
ARG AX_COMMIT=2701b10b459e6fe69ae3e4e0a1422641f349e229
WORKDIR /src
RUN git clone --quiet --depth 1 --branch "${AX_TAG}" https://github.com/google/ax.git . \
	&& test "$(git rev-parse HEAD)" = "${AX_COMMIT}"
# go.sum pins every dependency; the module proxy's checksum database checks them.
RUN CGO_ENABLED=0 GOOS="${TARGETOS}" GOARCH="${TARGETARCH}" go build -trimpath \
	-ldflags="-s -w -X github.com/google/ax/internal/version.Version=${AX_TAG}" \
	-o /out/ax ./cmd/ax

# Stage 2: kubectl, the release ax itself pins (internal/install/executil/tools.go),
# checked against the digests published at dl.k8s.io and copied into ax's source.
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS kubectl
ARG TARGETARCH
ARG KUBECTL_VERSION=v1.36.0
ARG KUBECTL_SHA256_AMD64=123d8c8844f46b1244c547fffb3c17180c0c26dac9890589fe7e67763298748e
ARG KUBECTL_SHA256_ARM64=9f9d9c44a7b5264515ac9da5991584e2395bd50662e651132337e7b4d0c56f8f
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl >/dev/null \
	&& rm -rf /var/lib/apt/lists/*
RUN case "${TARGETARCH}" in \
		amd64) sum="${KUBECTL_SHA256_AMD64}" ;; \
		arm64) sum="${KUBECTL_SHA256_ARM64}" ;; \
		*) echo "no kubectl digest for ${TARGETARCH}" >&2; exit 1 ;; \
	esac \
	&& curl -fsSLo /kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl" \
	&& echo "${sum}  /kubectl" | sha256sum -c - \
	&& chmod 0755 /kubectl

# Stage 3: the host.
FROM oven/bun:1.4.4-debian
ENV NODE_ENV=production
WORKDIR /app

# Every workspace's package.json must be here for the lockfile to match.
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/substrate/package.json apps/substrate/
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

COPY --from=ax /out/ax /usr/local/bin/ax
COPY --from=kubectl /kubectl /usr/local/bin/kubectl

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/substrate apps/substrate
# The agent files: subagents read them, from ../../../agents relative to
# apps/substrate/src.
COPY agents agents

USER bun
WORKDIR /app/apps/substrate
CMD ["bun", "src/main.ts"]
