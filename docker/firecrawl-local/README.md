# Firecrawl Local in Docker

[Firecrawl Local](https://github.com/firecrawl/firecrawl/tree/main/apps/local) is a single Rust program (`firecrawl-local`, crate on crates.io) that answers the Firecrawl v2 API on port 3002 and reads web pages from this machine. Upstream publishes no Docker image, so `Dockerfile` builds the crate at a pinned version (`FIRECRAWL_LOCAL_VERSION`) and adds Chromium. This is the browser tool AGENTS.md allows (S41).

## Start

```sh
task firecrawl          # or: docker compose up -d --build firecrawl
curl http://127.0.0.1:3002/health
curl -s http://127.0.0.1:3002/v2/scrape -H 'content-type: application/json' \
  -d '{"url":"https://example.com","formats":["rawHtml"]}'
```

The port is published on `127.0.0.1` only.

## Safety settings

- `FIRECRAWL_CLOUD=off` is baked into the image and set in `compose.yaml`. By default Firecrawl Local hands blocked pages and search to Firecrawl Cloud; here nothing leaves this machine except the page fetches themselves.
- Chrome keeps its sandbox on. That needs user namespaces, which Docker's default seccomp profile blocks, so the container runs with `seccomp.json`. Never use `seccomp=unconfined`.
- The container runs as a non-root user.
- `serve` refuses localhost and private addresses unless started with `--allow-private`; this setup does not pass it.

### seccomp.json

Playwright's published profile, unmodified. It is Docker's default profile plus `clone`, `setns` and `unshare`. JSON has no comments, so the provenance is here:

- Source: https://raw.githubusercontent.com/microsoft/playwright/main/utils/docker/seccomp_profile.json (fetched 2026-11-22)
- Licence: Apache-2.0 (Microsoft Playwright, https://github.com/microsoft/playwright/blob/main/LICENSE)
- Recommended by Firecrawl Local's README, section "Running in Docker".

## What it can and cannot do

It reads pages: a plain fetch, or headless Chromium for pages that need JavaScript, returned as markdown, `html`, `rawHtml` or links. It also maps and crawls. It does not click, type, press keys or log in: browser `actions` are ignored (unknown request fields are accepted and dropped), and there are no sessions or profiles. `json` and `summary` formats and search are Cloud-only features and are off.

## LinkedIn

Do not open LinkedIn with it. AGENTS.md: LinkedIn is reached only through Bright Data or Apify. The one exception is reading the apply page of a submission Yuri started, one page at a time, never filled or submitted.
