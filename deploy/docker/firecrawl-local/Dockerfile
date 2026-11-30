# Firecrawl Local (https://github.com/firecrawl/firecrawl, apps/local) in a
# container. Upstream publishes no image. The binary is compiled by build.sh in
# a separate run container (the builder VM is too small to compile it) and
# copied in here from bin/bin/firecrawl-local; the build context needs it.
# The base is Debian bookworm, the same release as build.sh's rust:1-bookworm,
# so the glibc matches. Needs the seccomp profile next to this file; see README.md.
# The container starts as root and entrypoint.sh drops to an unprivileged user.

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium fonts-liberation fonts-dejavu-core curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 firecrawl
COPY bin/bin/firecrawl-local /usr/local/bin/firecrawl-local
# Starts as root only to resolve the names of LinkedIn to 0.0.0.0 in /etc/hosts,
# then runs the program as the user `firecrawl` (uid 10001); see entrypoint.sh.
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

ENV HOME=/home/firecrawl \
    FIRECRAWL_CLOUD=off \
    FIRECRAWL_CHROME_PATH=/usr/bin/chromium \
    FIRECRAWL_LOCAL_HOME=/home/firecrawl/.firecrawl-local
EXPOSE 3002
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD curl -fsS -H "Authorization: Bearer $FIRECRAWL_LOCAL_TOKEN" http://127.0.0.1:3002/health || exit 1
# --allowed-host: the API container calls it as http://firecrawl:3002.
CMD ["firecrawl-local", "serve", "--host", "0.0.0.0", "--port", "3002", "--allowed-host", "firecrawl"]
