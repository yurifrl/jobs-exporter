# Library notes from milestone 1

What the installed libraries really do, and how milestone 1 (M1) uses them. First written on 2026-11-21 from throwaway code, then corrected after the M1 review and fixes. Where this differs from `docs/designs/exporter-v1.md`, this file is right. The code is the final word.

## Versions

zod 4.6.7 · `@orpc/*` 1.16.2 (contract, server, client, openapi, openapi-client, zod, ai-sdk) · `ai` 7.0.173 · `@ai-sdk/anthropic` 4.0.105 · `@modelcontextprotocol/sdk` 1.32.2 · `@temporalio/*` 1.25.0 · drizzle-orm 0.45.4 · drizzle-kit 0.31.11 · postgres 4.1.1 · vitest 5.1.0 · Biome 2.6.7 · TypeScript 7.0.2 · Node 26.13.1 · Bun 1.4.4.

Shared versions are pinned once in the root `package.json` under `workspaces.catalog` and referenced as `"catalog:"`. Bun uses its isolated linker: a workspace sees only what its own `package.json` declares.

## Runtimes and checks

* Everything runs on Bun, the Temporal worker included (`bun src/worker.ts`, D58; it was on Node under D45). A spike on Bun 1.4.4 with `@temporalio/*` 1.25.0 found two losses: the `__stack_trace` and `__enhanced_stack_trace` queries answer "Workflow stack traces are not enabled on this worker" (Bun has no `v8.promiseHooks.createHook`), and workflow stacks are not source-mapped. Node 26.13.1 is the fallback (`node src/worker.ts`, with Node's own type stripping); use it to see a stuck workflow's stack. On Bun, `process.versions.node` reports Bun's Node compatibility version, so `describeWorker` reads `process.versions.bun` first. `scripts/` runs on Bun: `bun scripts/record-fixture.ts`. There is no build step and no bundle anywhere; the root `build` script was removed. Dependencies are installed with Bun.
* Checks: `bun run typecheck` (every workspace, then `tsc --noEmit -p scripts`), `bun run lint` (`biome check .`), `bun run test` (every workspace's own runner, then the scripts' tests with `bun test`).
* Test runners: Vitest on Node for `packages/*`, Vitest on Bun (`bunx --bun vitest run`) for `apps/worker`; `bun test` for `apps/api`, `apps/cli` and `scripts/`. The worker's Vitest config uses `pool: "forks"` and no file parallelism, because Temporal's native module cannot be shared between worker threads.

## TypeScript settings that constrain code

* Relative imports carry the `.ts` extension.
* No enums, namespaces or constructor parameter properties (`erasableSyntaxOnly`); Node's type stripping, which runs the worker on the Node fallback, needs this too.
* Type-only imports use `import type` (`verbatimModuleSyntax`).
* Packages are named `@exporter/<folder>` and export `./src/index.ts`.

## Contract (`@exporter/contract`)

* Start every procedure from `read`, `write` or `costly` (these carry the effect label), then `.route({ method, path, summary }).input(...).output(...)`.
* **Every procedure declares an input**, `NoInput` (`z.object({})`) when it has none. `@orpc/ai-sdk` refuses to make a chat tool from a procedure without one, and an MCP tool needs an object shape. `contract.test.ts` checks that every input converts to a JSON Schema object.
* **A `write` or `costly` procedure must not use GET.** A test in `apps/api/src/router/router.test.ts` fails if one does.
* Metadata: `procedure["~orpc"].meta.effect`. Schemas: `["~orpc"].inputSchema`, `.outputSchema`. `route.summary` becomes a tool's description and the CLI's help line.
* Exports: `contract`, `NoInput`, `PingOutput`, `read`, `write`, `costly`, `EFFECTS`, `STARTED_BY`, `STARTED_BY_HEADER` (`x-exporter-started-by`), `isEffect`, `isStartedBy`, `listProcedures(router)`, `effectOf(procedure)` (from `src/procedures.ts`), and the workflow names below.

## Names shared by the API and the worker

`packages/contract/src/workflows.ts`, importable on its own as `@exporter/contract/workflows`:

* `TASK_QUEUE = "exporter"`.
* `WORKFLOWS = { ping: "pingWorkflow" }`: workflow type names, which are the workflow function names in the worker.
* `PingWorkflowResult = { reply: "pong"; worker: string }`, where `worker` describes the runtime, for example `bun 1.4.4` (or `node 26.13.1` on the Node fallback).

The module holds plain values and types only, so the worker's workflow files can import it inside Temporal's sandbox. The API starts workflows by these names; the worker registers them. `apps/worker/src/workflows/ping.test.ts` checks that every name in `WORKFLOWS` is exported by the workflows file, and starts `ping` by its shared name, without importing the function.

## Implementing the contract (`@orpc/server`)

`apps/api/src/router/base.ts`:

```ts
export const os = implement(contract).$context<ApiContext>(); // ApiContext = { startedBy }
```

`apps/api/src/router/index.ts` builds the router behind the effect gate:

```ts
os.use(effectGate(deps.admit ?? admitNothing)).router({ ping: ping(deps.runPing) });
```

* **The effect gate.** A middleware on the whole router, so HTTP, MCP and chat all pass through it. A procedure not labelled `read` or `write` counts as `costly` and runs only when the injected `admit({ path, context })` returns `{ ok: true }`. The M1 default, `admitNothing`, refuses everything with "no spending limit is configured" (403 `FORBIDDEN`). Milestone 2 passes the real budget check as `admit`.
* `listImplemented(router)` returns every contract procedure with its handler and its tool name (dots become `_`). It throws at start if the router lacks one. The MCP endpoint and the chat tools are both made from this list.
* Direct call in tests: `call(router.ping, {}, { context: { startedBy: "cli" } })`.

## Who started an operation

`startedBy` is a log field only and must never decide anything. Over HTTP only `page` is taken from the `x-exporter-started-by` header; any other value, or no header, is recorded as `cli`. The chat route sets `chat` and the MCP endpoint sets `mcp` themselves; `schedule` is for the worker from milestone 6.

## The API's routes and errors

`apps/api/src/app.ts` is the whole API as one `fetch` function; `server.ts` only reads the config and gives it to `Bun.serve` (`idleTimeout: 120`, 5 s grace on SIGINT and SIGTERM).

| Route | What |
| --- | --- |
| `GET /api/openapi.json` | The OpenAPI file, generated from the contract |
| `/api/...` | One route per procedure, by `OpenAPIHandler` from `@orpc/openapi/fetch` with `prefix: "/api"` (`GET /api/ping`) |
| `POST /chat` | The chat |
| `POST /mcp` | The MCP endpoint |

* **One error shape** for every response, oRPC's own or not: `{ code, status, message }`, with oRPC's code names. `apps/api/src/errors.ts` builds it for the Host and Origin refusal (403 `FORBIDDEN`), unknown routes (404 `NOT_FOUND`), a wrong method (405 `METHOD_NOT_SUPPORTED`), a bad chat body (400 `BAD_REQUEST`), an unconfigured chat (503 `SERVICE_UNAVAILABLE`) and crashes (500 `INTERNAL_SERVER_ERROR`). The CLI reads every failure through this shape.
* **The Host and Origin check** (`origin.ts`) runs first on every route. `Host` must be `127.0.0.1`, `localhost` or `[::1]` on the API's port. `Origin` must be absent or `http://` plus one of those. `Sec-Fetch-Site`, when present, must be `same-origin` or `none`; this catches a cross-site GET from a link, image or form, which carries no `Origin`. Programs that send no `Sec-Fetch-*` headers (curl, the CLI, MCP clients) pass. The allowed hosts come from the port; there is no `API_ALLOWED_HOSTS` variable.
* OpenAPI file: `new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] }).generate(contract, { info, servers: [{ url: "/api" }] })`, with `OpenAPIGenerator` from `@orpc/openapi` and the converter from `@orpc/zod/zod4`.

## Ping

* The API's Temporal client (`apps/api/src/temporal.ts`) connects on the first ping, not at start, so the API starts without Temporal. A failed connection is dropped and retried on the next call.
* The whole call, connection included, has a 10-second deadline (`PING_DEADLINE_MS`); the workflow also has a 10-second execution timeout. `client.withAbortSignal` cancels the gRPC calls at the deadline.
* A worker answer of the wrong shape is 502 `BAD_GATEWAY`. No answer (Temporal unreachable, no worker, the deadline) is 503 `SERVICE_UNAVAILABLE`.
* The worker's `pingWorkflow` returns `{ reply: "pong", worker }`; `worker` comes from the activity `describeWorker`, which shows the activity ran on the worker. The API answers `{ reply, via }`, with `via` like `worker (bun 1.4.4) on task queue exporter`.

## Typed client (the CLI, later the page)

```ts
import { createORPCClient } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
const link = new OpenAPILink(contract, { url: `${base}/api`, headers: { "x-exporter-started-by": "cli" },
  customErrorResponseBodyDecoder: /* reads { code, status, message } into ORPCError */ });
const client = createORPCClient(link);
```

* `OpenAPILink` is in `@orpc/openapi-client`, not `@orpc/openapi`.
* The CLI walks the contract with `listProcedures` and makes one command per procedure (`searches.run` becomes `jobs searches run`), with flags from the input's JSON Schema. Each call has a 30-second limit, the body included. Exit codes: 0 done, 1 the API failed or was unreachable, 2 bad usage. Base address from `EXPORTER_API_URL`, default `http://127.0.0.1:4400`.

## Chat tools (`@orpc/ai-sdk`, AI SDK 7)

* `createTool(implementation, { context: { startedBy: "chat" }, path })` returns an AI SDK `Tool`. `path` names the procedure to its middleware, as over HTTP, so the effect gate sees it.
* `streamText` with `stopWhen: isStepCount(8)`; the answer is the SDK's UI message stream (`toUIMessageStreamResponse`). The body is `{ messages: UIMessage[] }`, checked with `validateUIMessages`. No chat history.
* Each tool call is logged as one JSON line: `{ event: "chat.tool_call", tool, arguments, ok, resultSize, error?, ms }`.
* `ANTHROPIC_API_KEY` and `CHAT_MODEL` are read only when `/chat` is called; without them `/chat` answers 503 naming the missing variables.
* Mock model: `MockLanguageModelV4` from `ai/test`, with `doStream` returning a `ReadableStream` of parts (`stream-start`, `tool-call` or `text-*`, `finish` with `finishReason: { unified, raw }` and `usage: { inputTokens: { total, noCache, cacheRead, cacheWrite }, outputTokens: { total, text, reasoning } }`). See `router.test.ts`.
* The chat path is tested only with the mock model. No real model has been called.

## MCP over HTTP

`@orpc/mcp` exists only on oRPC's 2.0 beta line and cannot be used with the stable 1.16 packages. The tools are registered by hand with the official SDK in `apps/api/src/mcp.ts`, from `listImplemented(router)`:

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
server.registerTool(toolName, {
  description: route.summary ?? name, inputSchema, // must be a z.ZodObject
  ...(outputSchema instanceof z.ZodObject ? { outputSchema } : {}),
  annotations: { readOnlyHint: effectOf(procedure) === "read" },
}, async (input) => {
  const output = await call(implementation, input, { context: { startedBy: "mcp" }, path });
  return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
});
```

* Stateless: a new server and transport per request (`sessionIdGenerator: undefined`, `enableJsonResponse: true`), closed in a `finally` once the response is built (`server.close()` closes the transport too).
* Only POST. GET and DELETE on `/mcp` mean nothing without sessions and return 405, as in the SDK's stateless example.
* A thrown error becomes an MCP tool error with its message.
* Test client: `Client` from `@modelcontextprotocol/sdk/client/index.js` with `StreamableHTTPClientTransport` from `.../client/streamableHttp.js`, given a `fetch` that calls the app directly.

## Drizzle with postgres.js (`@exporter/store`)

* `connect(url)`, `openReadWrite(env?)` (`DATABASE_URL`) and `openReadOnly(env?)` (`DATABASE_READONLY_URL`) each return `{ db, close }`. Nothing connects at import.
* A malformed address throws a `ConfigError` that names the variable and holds no part of the value and no cause, because `new URL()` puts the whole address, password included, in its error.
* `migrate` (`bun src/migrate.ts`, the Compose service of the same name) reads `DATABASE_URL` and `DATABASE_READONLY_URL`, applies migrations, creates or updates the read-only role (name and password from `DATABASE_READONLY_URL`, the password quoted by the server with `format('%L')`), then sets its rights to exactly `READONLY_GRANTS`. M1 has no tables: `READONLY_GRANTS` is empty, `drizzle.config.ts` has `schema: []`, and `drizzle/` holds an empty journal.
* Feature packages type their connection argument as `PostgresJsDatabase` from `drizzle-orm/postgres-js` and never import `@exporter/store`.
* Adding a table: put it in the feature package's `src/tables.ts`, add that file to `schema` in `drizzle.config.ts`, and add the table to `READONLY_GRANTS` in `packages/store/src/migrate.ts` (table to readable columns).

## Temporal

* Worker: `Worker.create({ connection: await NativeConnection.connect({ address }), taskQueue: TASK_QUEUE, workflowsPath: fileURLToPath(new URL("./workflows/index.ts", import.meta.url)), activities })`. It reads only `TEMPORAL_ADDRESS` in M1.
* Temporal's runtime handles SIGINT and SIGTERM: it stops polling, lets running tasks finish, then `worker.run()` resolves.
* Tests: `TestWorkflowEnvironment.createLocal()` from `@temporalio/testing`, then `worker.runUntil(env.client.workflow.execute(...))`. It downloads a Temporal binary on first use.

## Plugins and the provider (`@exporter/sources`)

* Plugin contract (`src/contract.ts`): every plugin declares `name` (`source.provider`), `source`, `provider`, `kind`, `appliesInputs`, `enforcesRecordLimit` (`yes`, `no` or `unknown`), `requiredEnv` and `normalize(raw)`. A search plugin also has `describeTrigger` (what `trigger` would send, without secrets, making no request), `trigger`, `poll` and `download`; a feed plugin has `maxRequests` and `sync`. Every function except `normalize` takes a last `ctx` argument: `{ env, fetch?, now? }`. Secrets are read from `ctx.env`; tests replace the network with `ctx.fetch`.
* `loadPlugins()` loads each plugin on its own and returns load errors beside the loaded plugins. Writing them to a `plugins` table is milestone 2.
* `linkedin.brightdata` builds its request and can trigger, poll and download. `normalize` throws until milestone 2, when it is written from the recorded fixture.

### Bright Data, from its public docs only

No call has been made. Everything here comes from Bright Data's documentation as read on 2026-11-21, and is cited in comments in `packages/sources/src/providers/brightdata.ts` and `linkedin.brightdata.ts`. The first recording checks it.

* Auth: `Authorization: Bearer <token>`, token from `BRIGHTDATA_API_TOKEN`.
* Trigger: `POST https://api.brightdata.com/datasets/v3/trigger?dataset_id=...&type=discover_new&discover_by=keyword&include_errors=true&limit_multiple_results=<cap>`, body `{ input: [...], limit_per_input: <cap> }`. Answer: `{ snapshot_id }`.
* Poll: `GET /datasets/v3/progress/{id}`; status `starting`, `running`, `ready`, `failed` or `canceled`. Any other status is an error from `poll`.
* Download: `GET /datasets/v3/snapshot/{id}?format=json`, one JSON array. 202 or 409 means not ready; a 400 "Snapshot is empty" yields nothing.
* Every request has a 60-second timeout, the body included. The token is removed from every error message.
* LinkedIn dataset `gd_lpfll7v5hcqtkxl6l`, discover by keyword. `location` is **required**; the plugin sends `Worldwide` when a search has none. Output fields listed in the docs include `job_posting_id`, `url`, `apply_link` and `job_posted_date`.
* There is no real date filter, only a coarse `time_range` input. The only documented value is "Past month"; "Past week" and "Past 24 hours" are inferred from LinkedIn's own labels. Over 30 days nothing is sent. Records older than the search's age window are dropped locally after download, and they are still billed.
* Price: reported during M1 as $1.50 per 1,000 records, pay as you go (September 2026). This is not recorded in the code; check it before setting the cap and ceiling defaults.
* Whether the record limit caps billing is not stated on any page read, so the plugin declares `enforcesRecordLimit: "unknown"`. A plugin that is not `yes` must not run unattended.

## The access rule in code

No code in the packages or the worker may reach the network except through `packages/sources/src/http.ts`.

* `providerFetch` sends only to `PROVIDER_HOSTS` (`api.brightdata.com`), over https, on the default port, with no credentials in the address, and never follows a redirect.
* `feedFetch` (replaced `proxiedFetch` with D57) sends one GET directly to a host on `FEED_HOSTS`, over https, and refuses every LinkedIn host (`linkedin.com`, its subdomains, `lnkd.in`). It follows no redirect, sends a generic User-Agent, times out after 60 seconds and reads at most 25 MB.
* A Biome rule over `packages/**` and `apps/worker/**` bans `fetch`, HTTP clients, `child_process`, `worker_threads` and Bun-only APIs outside `http.ts`. It cannot catch `globalThis.fetch(...)` or a computed import.
* `packages/sources/src/access-rule.test.ts` is the real enforcement: it reads every non-test source file in `packages/*/src` and `apps/worker/src` and fails on `fetch(`, `globalThis.fetch`, `globalThis[`, network modules, `child_process`, `createRequire`, `undici`, `WebSocket` and computed `import(...)`.

## Recording a fixture

`bun scripts/record-fixture.ts`. Instructions are in `fixtures/README.md`; run it only when Yuri asks.

* `--cap` 1 to 50, required, no default. `--max-age-days` 1 to 30. Both are checked again where the request is built.
* It refuses to run without a terminal and waits for the typed word `record`. That is friction, not a barrier; the cap is the real limit.
* It writes the sidecar (`<timestamp>.meta.json`, status `triggering`) before the billed call, and saves the trigger's answer in it.
* While polling (every 10 s, 30-minute deadline) it keeps asking through unknown statuses, network errors and server errors; only `failed` or `canceled` ends the run, and a refusal such as 401 or 404 stops polling.
* `--snapshot <id>` polls and downloads an existing run without triggering.

## Environment variables in M1

| Variable | Read by |
| --- | --- |
| `TEMPORAL_ADDRESS` | api (required), worker (required) |
| `API_PORT`, `API_HOST` | api; defaults 4400 and `127.0.0.1`, and the API Dockerfile sets `API_HOST=0.0.0.0` |
| `ANTHROPIC_API_KEY`, `CHAT_MODEL` | api, only when `/chat` is called |
| `DATABASE_URL`, `DATABASE_READONLY_URL` | `migrate` |
| `EXPORTER_API_URL` | cli |
| `BRIGHTDATA_API_TOKEN` | the plugin, through `ctx.env`; only `scripts/record-fixture.ts` calls it in M1 |
| `POSTGRES_PASSWORD`, `EXPORTER_READONLY_PASSWORD` | Compose, from `.env` or the shell |

In M1 Compose does not pass the database addresses to the API or the worker, nor the Bright Data token to the worker. Milestone 2 adds them.

Secrets come from 1Password: the tracked `.env.op` holds `op://` references only (in M1, `BRIGHTDATA_API_TOKEN`), and `task envs:op` (`op inject`) writes the git-ignored `.env`. Bun loads `.env` from the current folder, so commands run from the repository root see it; Compose reads it for `${...}` values. Never print `.env`.

## Compose

* One file, `compose.yaml`; no `docker/` folder (D59). Services: `postgres`, `temporal`, `migrate` (one-shot, `restart: on-failure:3`), `api`, `worker`.
* `postgres:18` with `POSTGRES_DB=exporter` and no init script. `migrate` creates the role `exporter_readonly`, takes CONNECT on `exporter` from PUBLIC and gives it to the role, with read-only transactions by default. Unlike the old init script, it does not revoke CONNECT on the server's other databases.
* `temporal` is Temporal's dev server, `temporalio/temporal:1.5.1` (`temporal server start-dev --db-filename /data/temporal.db --namespace default`), as in Yuri's other projects. SQLite lives in the bind mount `.tmp/temporal` (git-ignored; the image runs as uid 1000, so a root-owned named volume would not do); `task up` creates it. Its UI is on 8233 and its write actions are not disabled: the dev server has no switch for it. The health check runs `temporal operator cluster health` inside the container.
* Scripts: `db:up` (`docker compose up -d --wait postgres && bun run migrate`), `db:down`, `db:wipe` (removes the container and the volume `exporter-postgres-data`), `up`, `down`. Every published port binds to 127.0.0.1.
* **The full `docker compose up` has not run end to end.** This machine's `docker` is the "mocker" wrapper over Apple's container tool, which does not resolve service names, does not expand `${VAR:?}` inside values, and ignores `depends_on` conditions. Outside containers, a local Temporal dev server, the worker on Node and the API on Bun answered `ping` over HTTP, the CLI and MCP (2026-11-21).
