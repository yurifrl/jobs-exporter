# Firecrawl Local (https://github.com/firecrawl/firecrawl, apps/local) in a
# container. Upstream publishes no image, so this builds the crate from
# crates.io at a pinned version. Needs the seccomp profile next to this file;
# see README.md.

FROM rust:1-bookworm AS build
ARG FIRECRAWL_LOCAL_VERSION=0.1.1
# The builder VM can have as little as 2 CPUs and 2 GB RAM, so keep the compile
# small: one job, no LTO, many codegen units, no debug info, opt-level 1, lld as the linker.
RUN apt-get update \
 && apt-get install -y --no-install-recommends lld \
 && rm -rf /var/lib/apt/lists/*
ENV CARGO_BUILD_JOBS=1 \
    CARGO_PROFILE_RELEASE_LTO=off \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
    CARGO_PROFILE_RELEASE_DEBUG=0 \
    CARGO_PROFILE_RELEASE_OPT_LEVEL=1 \
    RUSTFLAGS="-C link-arg=-fuse-ld=lld"
RUN cargo install firecrawl-local --version ${FIRECRAWL_LOCAL_VERSION} --locked --root /out

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium fonts-liberation fonts-dejavu-core curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 firecrawl
COPY --from=build /out/bin/firecrawl-local /usr/local/bin/firecrawl-local

USER firecrawl
ENV FIRECRAWL_CLOUD=off \
    FIRECRAWL_CHROME_PATH=/usr/bin/chromium \
    FIRECRAWL_LOCAL_HOME=/home/firecrawl/.firecrawl-local
EXPOSE 3002
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD curl -fsS http://127.0.0.1:3002/health || exit 1
CMD ["firecrawl-local", "serve", "--host", "0.0.0.0", "--port", "3002"]
