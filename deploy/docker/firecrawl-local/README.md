# Firecrawl Local in Docker

[Firecrawl Local](https://github.com/firecrawl/firecrawl/tree/main/apps/local) is a single Rust program (`firecrawl-local`, crate on crates.io) that answers the Firecrawl v2 API on port 3002 and reads web pages from this machine. Upstream publishes no Docker image, so `build.sh` compiles the crate at a pinned version (`FIRECRAWL_LOCAL_VERSION`, default 0.1.1) in a run container and the `Dockerfile` copies the binary into a Debian image with Chromium. This is the browser tool AGENTS.md allows (S41).

## Start

```sh
task run:deps           # runs build.sh if bin/bin/firecrawl-local is missing, then starts the dependencies (firecrawl included), detached
curl -H 'Authorization: Bearer exporter-local' http://127.0.0.1:3002/health
curl -s http://127.0.0.1:3002/v2/scrape -H 'content-type: application/json' \
  -H 'Authorization: Bearer exporter-local' \
  -d '{"url":"https://example.com","formats":["rawHtml"]}'
```

The port is published on `127.0.0.1` only.

### Token

`serve` listening on a non-loopback address (inside the container it must, to be reachable) requires a token. `compose.yaml` sets `FIRECRAWL_LOCAL_TOKEN` to `${FIRECRAWL_LOCAL_TOKEN:-exporter-local}`: a fixed, non-secret default. That is acceptable only because the port is published on `127.0.0.1`, so only programs on this machine can reach it; the token is not protection against them. Send it as `Authorization: Bearer <token>`. To use another value, set `FIRECRAWL_LOCAL_TOKEN` in the environment before `docker compose up`. Do not publish the port on another address with the default token.

## Safety settings

- `FIRECRAWL_CLOUD=off` is baked into the image and set in `compose.yaml`. By default Firecrawl Local hands blocked pages and search to Firecrawl Cloud; here nothing leaves this machine except the page fetches themselves.
- Chrome keeps its sandbox on. That needs user namespaces, which Docker's default seccomp profile blocks, so the container runs with `seccomp.json`. Never use `seccomp=unconfined`.
- The program runs as a non-root user (uid 10001, no capabilities). The container starts as root for one job only: `entrypoint.sh` writes the LinkedIn lines (below) into `/etc/hosts` and then `exec`s the program through `setpriv --reuid=10001 --regid=10001 --init-groups`, so Chromium's sandbox, the capabilities and the user are what they were before.
- `serve` refuses localhost and private addresses unless started with `--allow-private`; this setup does not pass it.

### seccomp.json

Playwright's published profile plus the syscalls Docker's default profile has gained since (`openat2`, `close_range`, `faccessat2`, `pidfd_open` and 26 more) and `clone3`. Without the first group runc's own init segfaults under the profile (libpathrs opening procfs); without `clone3` glibc gets EPERM instead of ENOSYS and cannot start threads. Playwright's profile is Docker's default plus `clone`, `setns` and `unshare`. JSON has no comments, so the provenance is here:

- Source: https://raw.githubusercontent.com/microsoft/playwright/main/utils/docker/seccomp_profile.json (fetched 2026-11-22)
- Licence: Apache-2.0 (Microsoft Playwright, https://github.com/microsoft/playwright/blob/main/LICENSE)
- Recommended by Firecrawl Local's README, section "Running in Docker".

## What it can and cannot do

It reads pages: a plain fetch, or headless Chromium for pages that need JavaScript, returned as markdown, `html`, `rawHtml` or links. It also maps and crawls. It does not click, type, press keys or log in: browser `actions` are ignored (unknown request fields are accepted and dropped), and there are no sessions or profiles. `json` and `summary` formats and search are Cloud-only features and are off.

## LinkedIn

Do not open LinkedIn with it. AGENTS.md: LinkedIn is reached only through Bright Data or Apify. The one exception is reading the apply page of a submission the user started, one page at a time, never filled or submitted.

Firecrawl follows redirects by itself, so a link that is not LinkedIn's can end on LinkedIn. Three layers stop that:

1. The app refuses a LinkedIn address, an IP address, `localhost` and a name with no dot before it calls Firecrawl (`firecrawlFetch`), and reads `data.metadata.url` (where Firecrawl ended; `sourceURL` is where it was asked to go) from every answer: a page that ended on LinkedIn is thrown away unread.
2. The container cannot resolve LinkedIn's names: `compose.yaml` gives the service `extra_hosts` that map `linkedin.com`, `www.linkedin.com`, `lnkd.in`, `www.lnkd.in`, `br.linkedin.com`, `mobile.linkedin.com` and `touch.www.linkedin.com` to `0.0.0.0`.
3. Apple's `container` runtime on this Mac ignores `extra_hosts` (checked on 2026-11-22: `/etc/hosts` of the started container had only `localhost` and its own name). So `entrypoint.sh` adds the same seven lines at start, when they are missing, and the container refuses to start if it cannot write the file. Read `docker compose exec firecrawl cat /etc/hosts` to check; a test (`scripts/firecrawl-hosts.test.ts`) keeps `compose.yaml` and `entrypoint.sh` listing the same names.

What is not covered: only these seven names. Any other name that leads to LinkedIn (`de.linkedin.com`, `uk.linkedin.com`, any other country or product subdomain, `linkedin-ei.com`-style domains, other short-link services that redirect to it, an IP address of LinkedIn) still resolves inside the container, so a redirect to one is stopped only by layer 1, after Firecrawl has already made the request; the page is then discarded, but the connection happened. A wildcard cannot be put in `/etc/hosts`. Closing this fully needs a resolver or an egress proxy that denies `*.linkedin.com`, which is not built.

## Build

```sh
deploy/docker/firecrawl-local/build.sh
```

The crate does not compile in the 2 CPU / 2 GB builder VM that `docker build` uses on this Mac (`docker` is a shim over Apple's `container`, and the builder is recreated at that size; three attempts died there). So `build.sh` compiles outside the image build: `docker run --rm --memory 8g --cpus 6 -v bin:/out rust:1-bookworm cargo install firecrawl-local --locked --root /out`, after checking inside the container that it really got the memory (aborts if under 6 GB). The binary is `bin/bin/firecrawl-local` (Linux arm64, git-ignored, never committed); delete it to force a recompile. Then `docker compose build firecrawl` only runs the `Dockerfile`: apt installs and a `COPY`. The build and runtime images are both Debian bookworm, so the glibc matches. Set `FIRECRAWL_BUILD_MEMORY` and `FIRECRAWL_BUILD_CPUS` to change the limits.

## Status (2026-11-22)

Built and run on this machine (Apple `container`). Verified:

- Compile in the run container (8 GB): finished; image `exporter-firecrawl` about 313 MB. `/health` answers (it needs the token too, so the HEALTHCHECK sends it; the image health check itself is not exercised by this runtime).
- `POST /v2/scrape` of https://example.com (markdown, rawHtml) returns content.
- JavaScript-rendered form: with `waitFor` the page is loaded in headless Chromium (`metadata.engine: "local-browser"`) and `rawHtml` contains the DOM after JavaScript (labels, input names, select options, `required`). `html` and `markdown` do NOT contain the JavaScript-inserted fields: read the form from `rawHtml` only. Without `waitFor` a plain fetch is used (`local-fetch`), with no JavaScript run.
- Chromium keeps its sandbox: it is started without `--no-sandbox`, and the renderers run in their own user namespace under Chromium's own seccomp filter.
- `actions` in the request are accepted and ignored (same output, `success: true`).
- No call to Firecrawl Cloud: the log says "Firecrawl cloud is off", and nothing else is logged.
- Redirects: a 302 is followed (by the plain fetch and by the browser); the final address is `data.metadata.url`, and the requested one is `data.metadata.sourceURL`.
- Without `--allow-private`, `127.0.0.1`, `localhost.`, `0.0.0.0`, `127.0.0.2` and a LAN address are all refused by policy (HTTP 403, `BLOCKED_TARGET`) before any connection. With `--allow-private` a closed port gives HTTP 502 `FETCH_FAILED`. A 404 page comes back `success: true` with `metadata.statusCode: 404`.
- A container reaches the Mac at its network gateway (for example 192.168.64.1; read it from `/proc/net/route`). There is no `host.docker.internal` alias in `/etc/hosts`.

- Other containers: the server only answers a `Host` it knows, so the image starts it with `--allowed-host firecrawl` (verified with `Host: firecrawl:3002` against the container's IP: 200; without it, 403 `HOST_NOT_ALLOWED`). A one-off `docker run --network exporter-default` container could not resolve the name `firecrawl` (no DNS entry), so name resolution from the `api` container is NOT verified.

- `extra_hosts` (2026-11-22): ignored by this runtime, as above; after the entrypoint was added, `/etc/hosts` in the container lists the seven names at `0.0.0.0` and the program runs as uid 10001 with no capabilities. The scrape of a page was not re-run after this change, so Chromium's sandbox under the new entrypoint is unchanged by construction (same user and capabilities) but not re-tested.

Not verified: **this runtime ignores `security_opt: seccomp=`** (`docker run` prints "flags not supported by Apple Containerization runtime (ignored): --security-opt"; the container shows `Seccomp: 0`). Each container is its own VM, so `seccomp.json` has no effect here and Chromium's sandbox works without it; the profile would matter on a real Docker engine, which is untested. Also untested: a redirect from a public site to a private address, and the HEALTHCHECK under a real Docker engine.
