# exporter

One app for the whole job search: find fresh job postings from many places, store them locally where a person and an AI can both search them, and apply from one page with a profile that pre-fills each form.

v1 is job search only: saved searches fetch postings through job-data providers into a local Postgres database, and the same operations are offered over an HTTP API, a CLI (`jobs`), an MCP endpoint and an AI chat. The design is `docs/designs/exporter-v1.md`.

Status: milestone 1 (M1), the skeleton, is built and reviewed. It has one operation, `ping`, which goes from the API through a Temporal workflow on the worker and back. The first provider fixture has not been recorded. The full `docker compose up` has not been verified on this machine (see below).

## Layout

| Path | What it is |
| --- | --- |
| `.agents/plans/PLAN.md` | The plan: numbered decisions, versions, architecture, data model |
| `.agents/plans/RESEARCH.md` | Background: sources tested, projects reviewed, field names per source |
| `.agents/skills/job-search/SKILL.md` | The skill for agents: using the app through the CLI, MCP and API to find, filter and analyse roles |
| `apps/api` | The API on Bun: HTTP under `/api`, `/chat`, `/mcp` |
| `apps/worker` | The Temporal worker on Bun |
| `apps/cli` | The `jobs` command |
| `packages/contract` | Every operation's name, input, output and effect; shared workflow names |
| `packages/sources` | The plugin contract, the outbound HTTP helper, the `linkedin.brightdata` plugin |
| `packages/store` | Database connections and migrations (no tables yet) |
| `packages/searches`, `packages/postings`, `packages/runs` | Empty until milestone 2 |
| `scripts/record-fixture.ts` | Records one capped, billed provider call as a fixture |
| `compose.yaml` | The whole stack in Docker Compose |
| `fixtures/` | Recorded provider payloads; git-ignored except its README |
| `docs/` | The design, library notes, and legacy reference material |
| `AGENTS.md` | Instructions for coding agents working here |

## What it needs

* Bun 1.4.4, to install dependencies and run everything: the API, the worker, the CLI and `scripts/`.
* Node 26.13.1 (`.nvmrc`), for the package tests, which run on Vitest, and as the worker's fallback (`node src/worker.ts`; needed only to see a stuck workflow's stack trace). Bun and Node run the TypeScript sources directly; there is no build step.
* A Docker engine with Compose, for the full stack.
* For running outside containers: the Temporal CLI, for its development server.

Install dependencies:

```sh
bun install
```

## Environment variables

Secrets come from 1Password. `.env.op` (tracked) holds `op://` references only. `task envs:op` runs `op inject` on it and writes `.env`, which is git-ignored; it needs the Task runner and the 1Password CLI. Bun reads `.env` from the current folder, and Compose reads it for `${...}` values, so run commands from the repository root. Never put a secret value in a tracked file, and never print `.env`. In M1 `.env.op` lists `BRIGHTDATA_API_TOKEN` only; set the other variables in the shell or add references for them.

| Variable | Read by | When |
| --- | --- | --- |
| `POSTGRES_PASSWORD`, `EXPORTER_READONLY_PASSWORD` | Compose | Required for `docker compose up`. Use letters, digits, `-` and `_` only: they are placed inside connection addresses. |
| `TEMPORAL_ADDRESS` | api, worker | Required. Compose sets it to `temporal:7233`. |
| `API_PORT`, `API_HOST` | api | Optional. Defaults `4400` and `127.0.0.1`; the API image sets `API_HOST=0.0.0.0`. |
| `ANTHROPIC_API_KEY`, `CHAT_MODEL` | api | Only when `/chat` is called. The API starts and answers `ping` without them. |
| `DATABASE_URL`, `DATABASE_READONLY_URL` | `migrate` | Compose builds them from the two passwords; `.env.op` has host addresses (127.0.0.1:5432) for `bun run migrate`. `migrate` creates the read-only role from `DATABASE_READONLY_URL`. The API and worker do not read them until milestone 2. |
| `EXPORTER_API_URL` | cli | Optional. Default `http://127.0.0.1:4400`. |
| `BRIGHTDATA_API_TOKEN` | `scripts/record-fixture.ts` | Only for recording a fixture. The worker does not get it until milestone 2. |

## Checks

```sh
bun run typecheck   # every workspace, and tsc -p scripts
bun run lint        # Biome
bun run test        # Vitest on Node (packages) and on Bun (worker), bun test (api, cli, scripts)
```

No test calls a provider or a model. The worker's test starts a local Temporal test server, which Temporal's testing package downloads on first use.

## Running the pieces outside containers

This is the path that has been verified (2026-11-21): a local Temporal development server, the worker on Node and the API on Bun answered `ping` over HTTP, from the CLI and over MCP. The worker has since moved to Bun (D58); on Bun it was checked against a Temporal test server. Use three terminals.

```sh
# 1. Temporal, listening on 127.0.0.1:7233
temporal server start-dev

# 2. The worker
TEMPORAL_ADDRESS=127.0.0.1:7233 bun apps/worker/src/worker.ts

# 3. The API, on http://127.0.0.1:4400
TEMPORAL_ADDRESS=127.0.0.1:7233 bun apps/api/src/server.ts
```

Then:

```sh
curl http://127.0.0.1:4400/api/ping
bun apps/cli/src/main.ts ping
```

The chat route has been tested only with the AI SDK's mock model, never against a real model.

## Running the whole stack with Compose

```sh
task envs:op   # writes .env, which Compose reads
task up
```

This is how the stack is meant to start: Postgres and Temporal's dev server (SQLite, with the `default` namespace and its UI); the one-shot `migrate`; then the API and the worker. `task up` does `mkdir -p .tmp/temporal` (the dev server's data) and `docker compose up -d --build`; `task down` stops it. For Postgres alone: `task db:up` (start it, wait for it, apply migrations), `task db:down` (stop it), `task db:wipe` (remove it and its data). Every published port binds to 127.0.0.1: the API on 4400, Postgres on 5432, Temporal on 7233, Temporal's UI on 8233 (write actions not disabled: the dev server has no switch for it).

**Not verified on this machine.** Here `docker` is a wrapper over Apple's container tool, which does not resolve service names, does not expand `${VAR:?}` inside values, and ignores `depends_on` conditions. The full `docker compose up` has not run end to end. Use the steps above instead, or a standard Docker engine.

## `jobs ping`

`jobs` is `apps/cli/src/main.ts`. It has one command per operation in the contract; in M1 that is `ping`.

```sh
bun apps/cli/src/main.ts ping
bun apps/cli/src/main.ts ping --json
bun apps/cli/src/main.ts --help
```

`ping` prints the reply and what produced it, for example `worker (bun 1.4.4) on task queue exporter`. It fails with 503 when Temporal or the worker does not answer (the whole call has a 10-second deadline), and with 502 when the worker gives a wrong-shaped answer. The CLI exits 0 on success, 1 when the API failed or could not be reached, and 2 on bad usage.

## Recording the first fixture

A recording is a billed call to Bright Data. It is made only when Yuri asks; building or changing the tool is not a request to record.

Get the token first, from the repository root:

```sh
task envs:op   # writes .env with BRIGHTDATA_API_TOKEN from 1Password
```

Then follow `fixtures/README.md`. The script runs on Bun from the repository root (`bun scripts/record-fixture.ts ...`), so it reads the token from `.env`.
