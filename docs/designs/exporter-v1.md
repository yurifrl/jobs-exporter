# Exporter v1: job search app

*   **Status:** Proposed (revised 2026-11-21 after an independent review)
*   **Date:** 2026-11-21
*   **Implementation status (2026-11-22):** M1 to M7 built and run live outside Compose (see the status lines under Milestones). Pending: `APIFY_TOKEN` (the Apify plugins), `ANTHROPIC_API_KEY` (the chat against a real model), and `docker compose up` end to end on this machine. `docs/notes/m1-library-notes.md` has library notes from M1.

## Overview

Exporter v1 is a job search app for one person, run on their own machine. They save searches (a job title and a remote option; since D72 these are called filters, apply to every source that is on, and a source's custom fields, such as LinkedIn's locations, can differ per filter). The app fetches matching postings from LinkedIn, Wellfound, Greenhouse and five remote job boards, stores them once in a local database, and lets them and AI agents query them.

Each operation is defined once and exposed four ways: an HTTP API, a command-line tool, an MCP server, and the tools of an AI chat. An admin page uses the HTTP API. It shows a filterable list of postings and the chat.

Nothing on their machine contacts LinkedIn. LinkedIn and Wellfound postings come through two **job-data providers**, Bright Data and Apify (paid services that fetch from their own servers; an "actor" is Apify's name for a hosted scraper). Public job-board feeds and Greenhouse are fetched directly from their machine (D57).

This document covers v1 only. Decisions are numbered in `.agents/plans/PLAN.md` (D1 to D57) and cited here by number. Where a decision's content matters, it is stated in the sentence that cites it.

## The Problem

The user wants to know which of the roles their skills fit have the most openings and the highest pay, so they can choose what to aim for. "Site Reliability Engineer" is their current title, but "Platform Engineer" or "Infrastructure Engineer" may be better targets.

Today they cannot answer that:

*   **Postings are spread over many sites.** LinkedIn, company job boards on Greenhouse, and remote job boards each have their own search. Greenhouse has no search across companies.
*   **Searching by hand does not accumulate.** Each search shows a page of results and is then gone. Nothing can be counted, compared across titles, or asked about later.
*   **An AI agent has nothing to query.** It can run a live search for one title, but it cannot compare searches without a stored set of postings.
*   **LinkedIn cannot be automated from their own machine.** LinkedIn bans automated accounts, and the project rule (`AGENTS.md`) forbids any LinkedIn request from their machine or IP address. LinkedIn is fetched through outside providers that bill per record, so cost is a design concern. Public job boards and Greenhouse may be fetched directly (D57).

## Goals

*   **Saved searches (D27).** A search has one title and a remote option. It was given an identifier, a unique label, until D72 renamed searches to filters and dropped it, together with its location and its list of sources (migration 0012: a location became a custom set of LinkedIn): a filter is shown by its title. It runs on demand and on a schedule.
*   **Fresh postings (D28).** A search fetches postings no older than a configurable age, 5 days by default.
*   **Sources, two ways to fetch (D29, D56).** LinkedIn and Wellfound are searched live through a provider. Greenhouse and the remote job boards are synced into the local database and searched locally.
*   **One stored copy (D34, D51).** A posting seen again in a later run, returned by two searches, or fetched through two providers is stored once. One job listed on two sources is merged when one posting links to the other. Pairs with no link stay separate in v1 and are counted twice; how often that happens is measured before anything more is built.
*   **A hard spending limit (D31, D53).** Every search has a record cap. A monthly ceiling, counted in billed records and set on the Sources page (stored in the database, D72), refuses every paid run once reached.
*   **One definition, four interfaces (D24).** HTTP API, command-line tool, MCP server and chat tools.
*   **An admin page (D23, D33).** Create and run searches, see run status, filter stored postings, and chat with an AI about them.
*   **AI access (D2, D32).** An AI agent that can reach the local MCP endpoint, or the in-page chat, can read stored postings and start paid searches. It cannot change the monthly ceiling.
*   **A measurable finish line (D35).** For one query, the app holds at least 18 of the first 25 postings LinkedIn shows (70% of 25 is 17.5, rounded up). The method is in "The LinkedIn comparison test".

## Non-Goals

*   **Later versions (D37):** the profile, the apply page, CV and cover-letter generation, the application tracker, email and calendar.
*   **Judging eligibility:** which countries a role accepts (for example Brazil), time zones, and degree requirements. v1 never drops a posting because of its location text.
*   **Breaking descriptions into requirements.** v1 stores the description as text and does not analyse it.
*   **Checking whether a posting is still open**, triage states such as "shortlisted", and fit scores.
*   **Alternative titles inside one search.** Comparing titles means one search per title.
*   **A page for confirming possible repeats.** Deferred until the link rate is measured (D51).
*   **Indeed and Glassdoor.** Indeed took eight minutes for ten records in the one test made.
*   **More than one user, and login.** The app listens on the local machine only.
*   **Any request from the user's machine or IP address to LinkedIn,** with or without a browser.

## Critical User Journeys (CUJs)

### CUJ 1: Save a search and run it

*   **Given**: the app is running, the Bright Data token is set, and feed postings have been synced.
*   **When**: The user creates a search named "Platform" with the title "Staff Platform Engineer", location "Brazil" and remote set to "only", and runs it for all sources.
*   **Then**: stored feed postings that match appear immediately. A LinkedIn run starts and shows its status. When it finishes, its postings appear in the list. The run shows records billed and whether it hit the cap.

### CUJ 2: Compare the app with LinkedIn

*   **Given**: a saved search has been run for LinkedIn only, with a cap of 50.
*   **When**: within an hour, the user opens LinkedIn themself, runs the same query sorted by most recent for the past week, and copies the first 25 job links.
*   **Then**: `scripts/compare-links.ts` reports at least 18 of the 25 job IDs stored for that search. If fewer, the gap is measured and its cause recorded, and the same test is run through `linkedin.apify`.

### CUJ 3: The schedule stays inside the ceiling

*   **Given**: two saved searches with a daily schedule, and a low monthly ceiling set for the test.
*   **When**: several scheduled runs happen.
*   **Then**: no posting is stored twice. Once the ceiling is reached, every paid run is refused, scheduled or on demand, and the page shows the refusal and the month's usage.

### CUJ 4: Ask the AI to compare searches

*   **Given**: at least two saved searches have stored postings.
*   **When**: The user asks in the chat, or an outside agent asks through MCP, "which of my searches has more postings or pays better?"
*   **Then**: the answer gives a count per search, says "at least N" for a search whose run hit the cap, and gives pay per currency with the number of postings that had pay.

### CUJ 5: One job, listed twice

*   **Given**: a company lists one job on Greenhouse and on LinkedIn, the LinkedIn posting's apply link points at the Greenhouse job, and both have been fetched.
*   **When**: The user opens the job.
*   **Then**: it appears once, with both postings and their links.

## Technical Plan (Architecture)

### Decisions this design rests on

| Topic | Decision |
| --- | --- |
| Language and runtime | TypeScript on Bun (D25), the Temporal worker included (D58). Node is the worker's fallback, needed only for a stuck workflow's stack trace |
| Runtime stack | Docker Compose with Temporal and Postgres (D26) |
| Operation definitions | oRPC procedures, using its own packages for HTTP and chat tools (D46). MCP tools are registered from the same procedures with the official MCP SDK, because `@orpc/mcp` cannot be used with stable oRPC 1.16 |
| Admin page | React with Vite, built to static files and served by the API (D47) |
| Chat tools | Vercel AI SDK tools for the in-page chat; MCP for outside agents; both from the same procedures (D33, D48) |
| Command-line tool | A thin client of the HTTP API (D49) |
| Database layer | Drizzle, with its migration tool (D50) |
| Posting key | Source plus the source's own posting ID; a job groups postings (D38) |
| Filtering | Provider filters are hints; filtering is redone locally (D39) |
| Scheduled runs | Fetch only what is new since the last successful run (D40) |
| Readers | v1 labels remote, hybrid or on-site and reads pay (D41) |
| Run records | Each run records what it cost and kept (D42) |
| Paid fetch | Trigger, poll, download; the trigger is never retried (D43) |
| Long operations | Start, status and list are separate operations (D44) |
| Repeats across sources | Exact links only in v1; measure, then decide (D51) |
| Remote job boards | Himalayas, Remotive, RemoteOK, We Work Remotely, Jobicy (D52) |
| Spending limit | A monthly ceiling in billed records, a setting stored in the database and edited on the Sources page (D53, D72) |
| First provider test | One capped Bright Data fetch in milestone 1 (D54) |
| LinkedIn providers | Bright Data and Apify both in v1 (D55) |
| Wellfound | A search plugin through an Apify actor, in milestone 5 (D56) |

### Components

```text
                    The user's machine (every published port binds to 127.0.0.1)
 ┌───────────────────────────────────────────────────────────────────────────────┐
 │  browser ── admin page (static files)        `jobs` CLI                       │
 │      │                                           │                            │
 │      ▼                                           ▼                            │
 │  ┌───────────────────────────── api (Bun) ──────────────────────────────┐     │
 │  │  Host and Origin check on every route                                │     │
 │  │  oRPC router: every operation implemented once                       │     │
 │  │   ├─ HTTP + OpenAPI       ◄── page, CLI                              │     │
 │  │   ├─ chat route           ◄── page chat ──► model provider           │     │
 │  │   └─ MCP endpoint /mcp    ◄── outside agents                         │     │
 │  └───────┬──────────────────────────────┬───────────────────────────────┘     │
 │          │ read / write                 │ start workflows, read status        │
 │          ▼                              ▼                                     │
 │  ┌── Postgres ──┐              ┌── Temporal server ──┐   Temporal's own page  │
 │  │ exporter db  │              │ schedules, retries  │                        │
 │  │ temporal dbs │◄─────────────│ workflow history    │                        │
 │  └──────▲───────┘              └──────────┬──────────┘                        │
 │         │ write postings                  │ run activities                    │
 │  ┌──────┴────────────── worker (Bun)  ────▼──────────┐                        │
 │  │  workflows: search run, feed sync                 │                        │
 │  │  activities: plugins, store, link                 │                        │
 │  └────────────────────────┬──────────────────────────┘                        │
 └───────────────────────────┼───────────────────────────────────────────────────┘
                             │ to job-data providers, and directly to feeds
                             ▼
       Bright Data · Apify  ──►  LinkedIn, Wellfound     Greenhouse, job boards
```

| Process | Runs on | Does |
| --- | --- | --- |
| `api` | Bun | Serves the operations over HTTP, the chat route, the MCP endpoint and the page's static files. Starts workflows. Calls the model provider for the chat. |
| `worker` | Bun (Node fallback) | Runs Temporal workflows and activities. The only process that calls job-data providers and job-board feeds. |
| `temporal` | container | Durable workflows, timers, retries, schedules. Temporal's dev server (`temporalio/temporal:1.5.1`, `temporal server start-dev`): SQLite in `.tmp/temporal`, the `default` namespace, and its UI on 8233. The UI's write actions are not disabled; the dev server has no switch for it (D59). |
| `postgres` | container | `postgres:18`, database `exporter`. Temporal does not use it (D59). |
| `migrate` | Bun, one-shot | Applies database migrations, creates or updates the read-only role and sets its grants, then exits. `api` and `worker` wait for it. |
| `jobs` (CLI) | Bun, on the host | Sends commands to the API over HTTP. |

### Web page

React and Vite, no router library: the place is the URL hash (`#sources`, `#runs?filter=3`, `#postings`, `#posting/12`, `#insights`, `#classifier`, `#tools`; `#filters` and `#searches` open Sources). Tabs: Sources, Runs, Postings, Insights, Classifier, Tools. The page talks to the API through the contract's typed client only.

**Sources (D72)** is one page, `apps/web/src/pages/Sources.tsx` with its parts in `pages/sources/`. The top box lists the global filters (`filters.*`): title, workplace, max age, cap, schedule, an on/off switch, the postings count, and Fetch now, Edit, Remove postings and Delete (each with its confirmation); an add form; and a collapsed "Config" section with the monthly record limit (`budget.update`, with this month's usage) and the one retention setting with "Sweep now" (`retention.*`). Below it, one card per source from `sources.list`, in the order the API returns them: switch (`sources.update`), what the source accepts, the counts `raw`, `postings` and `expiring`, and, for a source that bills per record, the month's usage and ceiling (`budget.get`). A source that cannot run says why in an alert row. A feed source adds its last sync and Fetch now (`feeds.sync`), its settings and "accept everything". A card's global filters are collapsed to one line; opened, each filter shows the values it will use on that source, a "customized here" tag, its last run, and Run, Edit and Reset. Edit is a form drawn from the plugin's JSON Schema (`SchemaForm`, plus a Cap field on a source that bills per record) with Override (replace the filter's sets on that source, or only the edited set when the filter has several), Add as another search (append a set), or "apply to every global filter on this source" (the source-wide set, `sources.putSets` with a null filter). Every write reads again what it changed without closing what is open, and a refusal or error shows beside its control. The pure part of the schema form (schema to fields, draft, values) is `schemaForm.ts`, tested with `bun test`.

The Postings and Insights filters add "Kept only" (`keep=yes`).

### The access rule

The machine sends no request to LinkedIn (D57). A LinkedIn address appears only as a target handed to a job-data provider. Public job-board feeds and Greenhouse are fetched directly, through the one helper below.

*   **One helper.** `packages/sources/src/http.ts` is the only first-party module in `packages/sources` and `apps/worker` that may open an HTTP connection. It has two functions. `providerFetch` sends to a job-data provider and refuses any host not on the provider allow-list. `feedFetch` sends one GET directly to a job-board feed. It refuses any LinkedIn host (`linkedin.com`, its subdomains, `lnkd.in`), any host not on the feed allow-list, anything but https and anything but GET. It follows no redirect, sends a generic User-Agent, gives up after 60 seconds and reads at most 25 MB. Both use the global `fetch`, on Bun and on Node.
*   **Apify goes through the helper.** The Apify plugin calls Apify's HTTP API with `providerFetch`, not Apify's own client, so there is no library making requests around the helper.
*   **Enforcement (built in M1).** A Biome rule over `packages/**` and `apps/worker/**` bans `fetch`, HTTP-client imports, `child_process`, `worker_threads` and Bun-only APIs outside `http.ts`. It cannot catch `globalThis.fetch(...)` or a computed import. The real enforcement is `packages/sources/src/access-rule.test.ts`, which reads every non-test source file in `packages/*/src` and `apps/worker/src` and fails on any way to reach the network or start a process. The same test checks that no LinkedIn host is on either list, that only Bright Data and Apify hosts are providers, and that `http.ts` imports nothing and calls `fetch` only inside its two functions. `http.test.ts` checks that both functions refuse a host outside their list and every LinkedIn host, that neither follows a redirect, and that `feedFetch` refuses anything but GET and an answer over the size cap.
*   **Connections outside the rule.** The `api` calls the model provider; `api` and `worker` talk to Postgres and Temporal. None of these is LinkedIn or a job board.
*   **The browser.** Descriptions are stored and shown as plain text. HTML is stripped when a posting is normalised, and the page never renders source HTML, so the browser never loads an image or script from a job site.

### One definition, four interfaces

Each operation is one oRPC procedure. Its name, input shape, output shape and **effect** label are declared in `packages/contract`. The API implements the contract; the page and the CLI import only the contract, so neither loads the API's code.

| Effect | Meaning | Used for |
| --- | --- | --- |
| `read` | Returns stored data | List operations have a row limit: 100 by default, 500 at most |
| `write` | Changes stored data | Logged with who started it |
| `costly` | Starts a run that may bill records | Admitted only by the budget check; logged with who started it |

**The effect label is enforced.** A middleware on the whole router (`apps/api/src/router/base.ts`), which HTTP, MCP and chat all pass through, refuses any `costly` procedure unless an injected `admit` function admits it. A procedure labelled neither `read` nor `write` counts as `costly`. In M1 there is no budget, so the default `admit` refuses every costly call ("no spending limit is configured"). Milestone 2 passes the real budget check as `admit`. A test fails if any `write` or `costly` procedure uses GET.

**Every procedure declares an input**, `NoInput` (an empty object) when it takes none, because `@orpc/ai-sdk` refuses a procedure without one and MCP tools need an object shape.

| Interface | Made by | Notes |
| --- | --- | --- |
| HTTP API and OpenAPI file | `@orpc/openapi` | Served under `/api`; the OpenAPI file at `/api/openapi.json`. |
| Typed client for the page and CLI | oRPC's client, from the contract | |
| Chat tools | `@orpc/ai-sdk` | One tool per procedure, passed to the model in the chat route. |
| MCP tools | The official MCP SDK (`@modelcontextprotocol/sdk`) | Served at `/mcp` over HTTP, stateless: a new server and transport per POST, closed when the response is built. GET and DELETE return 405. `@orpc/mcp` exists only on oRPC's 2.0 beta line and cannot be used with the stable 1.16 packages, so the fallback named in review was taken: each contract procedure is registered as a tool by hand (`apps/api/src/mcp.ts`). |
| CLI commands | `apps/cli` | One command per procedure, flags derived from the input shape. |

The MCP tools and the chat tools are both made from one list of implemented procedures, which fails at start if the router lacks a contract procedure.

Every error response from the API has one shape, `{ code, status, message }`, with oRPC's code names (`apps/api/src/errors.ts`), whether oRPC produced it or not.

"Started by" is one of `page`, `cli`, `chat`, `mcp`, `schedule`. It is a log field only and never decides anything. Over HTTP only `page` is read from the request header; anything else, or no header, is recorded as `cli`. The chat route and the MCP endpoint set their own values; scheduled workflows set it in the worker.

The API and the worker share the Temporal task queue, the workflow names and the ping result type through `packages/contract/src/workflows.ts` (`@exporter/contract/workflows`). A worker test starts the ping workflow by the shared name.

### Operations

| Operation | Effect | Input | Output |
| --- | --- | --- | --- |
| `ping` | read | none | a fixed reply and what produced it, after a round trip through the worker. 10-second deadline; 503 when there is no answer, 502 when the worker's answer has the wrong shape |
| `filters.list` | read | none | filters (D72; "saved searches" until migration 0011) |
| `filters.get` | read | filter ID | one filter |
| `filters.create` | write | title (not empty), workplace (`remote`, the default, or `any`), schedule, max age in days (default 1), cap (default 250, at most 500). A filter is global: it applies to every source that is on. Two filters may be identical | the filter |
| `filters.update` | write | filter ID and any of the fields above, and `enabled` | the filter |
| `filters.delete` | write | filter ID | nothing |
| `filters.removePostings` | write | filter ID | how many postings were removed. Records a dismissal for each posting the filter links to, then deletes the links; linking skips dismissed pairs from then on. Only a person (page or CLI) may call it |
| `filters.run` | costly | filter ID; optional source; optional plugin name | run IDs, immediately. Runs the filter on every source that is on (or the one named): one run per custom set on a search source, a local link on a feed source |
| `sources.list` | read | none | each source: on or off, kind, whether it bills per record, plugins, the JSON Schemas of its custom fields and settings, settings, accept-everything, stored, posting and expiring counts, whether it can run now and why not, the source-wide set, and per global filter its fetches (sets resolved) with the last run |
| `sources.update` | write | source name; any of `enabled`, `settings`, `acceptAll` | the source. A source whose primary plugin bills per record cannot be switched on without a monthly ceiling (`budget.update`), and only a person (page or CLI) may switch it on. `settings` replaces the settings, checked against the plugin's schema. `acceptAll` creates or deletes the source's accept-everything filter (feed sources only) |
| `sources.putSets` | write | source name; filter ID (left out: the source-wide set); a list of sets (`custom` values, optional `cap`) | the source. Replaces all sets of that pair; a row whose `custom` did not change keeps its ID and its `changed_at`. A cap needs a source that bills per record and a person (page or CLI) |
| `feeds.sync` | costly | plugin name | run ID, immediately |
| `runs.list` | read | optional filter ID, optional status | runs, newest first |
| `runs.get` | read | run ID | one run with its counts |
| `postings.list` | read | optional filter ID, source, text, remote label, posted since; page | postings without descriptions |
| `postings.get` | read | posting ID | one posting with its description, and the other postings of the same job |
| `postings.keep` | write | posting ID, `keep` true or false | the ID and `keep`. A kept posting never expires; NOT_FOUND unless the ID is a posting in the view. An agent may call it |
| `stats.byFilter` | read | none | per filter: jobs, postings, whether a run hit the cap, pay per currency with the count that had pay |
| `budget.get` | read | none | ceiling (null: no monthly limit), records used this month, records held by unfinished runs, and whether paid runs are being refused |
| `budget.update` | write | `ceiling`, a whole number of 0 or more, or null to remove the limit | what `budget.get` returns. Only a person (page or CLI) may call it |
| `plugins.list` | read | none | each plugin: source, provider, kind, last success, last error, load error |
| `sql.query` | read | one SELECT statement | rows |
| `retention.get` | read | none | the TTL in days (default 7) |
| `retention.update` | write | `ttlDays`, 1 to 365 | the TTL. Only a person (page or CLI) may call it |
| `retention.sweep` | write | none | rows expired now, per source and in total. Only a person (page or CLI) or the daily Schedule `exporter-sweep` may call it |

Only a person (page or CLI) can change the ceiling: `budget.update` is refused for chat, MCP and the schedule. A filter's cap can be changed through `filters.update` (at most 500), by anyone including the AI; the ceiling bounds the total whatever the caps are.

`sql.query` runs under a Postgres role that can read the `exporter` database only, has no rights on Temporal's databases, and has no read right on `postings.description`, and none on the raw tables (`raw_postings`, `posting_origins`, `filter_postings`, `filter_dismissals`, `posting_classifications`, `jobs`): it reads the `postings` view and the views `visible_classifications` and `visible_jobs` (D72). It has a 5-second time limit and returns at most 1,000 rows. Leaving out the description keeps answers small; it is not a security boundary, because `postings.get` gives the model a description on request.

### Plugins

A plugin is one file for one source through one provider, named `source.provider`. Plugins are listed in one file; each is loaded on its own, so one that fails to load is recorded with its error and the others still run. From milestone 2 the worker writes the plugin list and load errors to the `plugins` table at start, which is what `plugins.list` reads. In M1 the list is loaded but not written anywhere.

Every plugin function except `normalize` takes a last argument `ctx`: `{ env, fetch?, now?, settings? }`. Secrets are read from `ctx.env`, which the caller fills from the process environment; tests replace the network with `ctx.fetch` and the clock with `ctx.now`; a feed reads its source's stored settings from `ctx.settings`.

**Search plugins** (LinkedIn) take a search and run live. Each has three functions, run as separate activities:

*   `trigger(search, cap, since, ctx)` starts the provider run and returns the provider's run ID.
*   `poll(providerRunId, ctx)` returns running, ready or failed.
*   `download(providerRunId, ctx)` yields raw records.

A search plugin takes `search = { title, remote, maxAgeDays, custom }`, where `custom` is its own `customFields` parsed. It also has `describeTrigger(search, cap, since, ctx)`, which returns the method, address and body `trigger` would send, without secrets and without making a request. `scripts/record-fixture.ts` prints it before asking for confirmation.

**Feed plugins** (Greenhouse, remote job boards) have one function, `sync(since, maxRequests, ctx)`, which yields raw records and stops at the first posting older than `since` or when it has made `maxRequests` requests.

Both kinds provide `normalize(raw)`, a function with no network access that maps one raw record to the posting shape. It returns the **source's own posting ID**. For LinkedIn, if the provider does not return the job ID as a field, it is taken from the posting's URL. A record with no usable ID is rejected and counted.

Each plugin declares:

*   which search inputs the provider applies itself (title, location, remote, age);
*   whether the provider **enforces the record limit**, meaning it bills no more than the cap: `yes`, `no` or `unknown`. A plugin that is not `yes` may be run from the page or the CLI only, never from the schedule, the chat or MCP;
*   `requiredEnv`, the environment variables it cannot run without;
*   optionally two Zod object schemas (D72): `customFields`, values that can differ per filter on its source (LinkedIn, both providers: `locations`, a list, empty meaning Worldwide; several locations go to the provider in one run, one input or URL each, the cap staying the total), and `settingsFields`, values of the source itself (Greenhouse, Lever and Ashby: `companies`, a list of board tokens, empty meaning every board in the plugin's boards file, anything else refused). The worker writes both as JSON Schema to the `plugins` row at start; the API serves them in `sources.list` and checks values against them with Zod's JSON Schema reader, and the worker checks them again with the Zod schema, failing a run before anything is sent;
*   for feeds, its `maxRequests` per sync.

| Plugin | Kind | State on 2026-11-21 |
| --- | --- | --- |
| `linkedin.brightdata` | search | Primary. Built in M1 from Bright Data's public documentation; its HTTP API has not been called. Bright Data's MCP tool returned LinkedIn postings in the research. Trigger, poll and download are written; `normalize` throws until M2. Declares `enforcesRecordLimit: "unknown"`. The milestone 1 fetch checks the endpoints, the record limit, the job ID and the apply link. |
| `linkedin.apify` | search | Second provider, built in M5 over actor `curious_coder/linkedin-jobs-scraper` (D62). Not called yet: no Apify account; without `APIFY_TOKEN` it is a load error. Same source posting ID as `linkedin.brightdata`. Declares `enforcesRecordLimit: "unknown"`. |
| `wellfound.apify` | search | Through an Apify actor (D56). Wellfound has no public API and its pages are behind a Cloudflare bot check, so it cannot be fetched directly (D57). Built in M5 over actor `blackfalcondata/wellfound-scraper` (D62); not called yet, a load error without `APIFY_TOKEN`; `enforcesRecordLimit: "unknown"`. Also present in the published ats-scrapers dataset (about 5,000 rows in the research), which is a possible backfill. |
| `greenhouse.api` | feed | Built in milestone 4 (D67, proposed): the public Job Board API (`boards-api.greenhouse.io/v1/boards/<token>/jobs?content=true`), fetched directly (D57), over 211 company boards listed in `greenhouse.api.boards.ts`. The other two routes of D30 (an Apify actor, the ats-scrapers dataset) were not needed. |
| `lever.api`, `ashby.api` | feed | Built in milestone 4 (D67, proposed): Lever's postings API (`api.lever.co/v0/postings/<site>?mode=json`, 31 sites) and Ashby's job-board API (`api.ashbyhq.com/posting-api/job-board/<board>?includeCompensation=true`, 124 boards), fetched directly, each over a list kept next to the plugin. |
| `himalayas.api`, `remotive.api`, `remoteok.api`, `weworkremotely.rss`, `jobicy.api` | feed | Free public feeds, fetched directly with `feedFetch` (D57). Each answered a direct request in the research; the plugins have not yet made a real call. We Work Remotely is an RSS feed. They declare `enforcesRecordLimit: "free"` (*proposed*, after D57). Renamed from `*.proxy`; a `plugins` row under an old name is marked not loaded at start. |

**Bright Data, from its documentation (no call made).** Auth is a Bearer token. The plugin triggers with `POST /datasets/v3/trigger` and `type=discover_new&discover_by=keyword`, polls `GET /datasets/v3/progress/{id}`, and downloads `GET /datasets/v3/snapshot/{id}?format=json`; each request has a 60-second timeout. The LinkedIn dataset, `gd_lpfll7v5hcqtkxl6l`, **requires `location`**; the plugin sends `Worldwide` when a search has none. Its documented output includes `job_posting_id`, `url`, `apply_link` and `job_posted_date`. It has **no real date filter**, only a coarse `time_range` input (the only documented value is "Past month"; "Past week" and "Past 24 hours" are inferred). So the age window is enforced locally after download (rule 1 in "Linking postings to searches"), and records older than asked are still billed. The documented price is $1.50 per 1,000 records, pay as you go (September 2026; not checked against a bill). No page says whether the record limit caps billing.

**Two LinkedIn providers.** One is the primary, set by an environment variable; a filter run for LinkedIn uses it. The other runs only when named in `filters.run`. There is no automatic switch on failure in v1, because a failed primary run may already have been billed, and an automatic second run would pay again (*proposed*).

### A search run

`filters.run` creates one run per plugin and returns their IDs. What happens next depends on the plugin's kind.

`filters.run` covers every source that is on, or the one named by `source` or `plugin`; a source that is off is never run. A filter with an empty title (a source's accept-everything filter) is never given to a search plugin.

**For a feed source,** nothing is fetched. The API links stored feed postings to the filter (see "Linking postings to filters") and records a finished run with zero records billed.

**For a search plugin,** the filter's custom sets on that source decide the fetches (`resolveFetches` in `@exporter/filters`): with no row for the filter, one fetch with the source-wide row's values (or the plugin's defaults) and the cap of that row, else the filter's; with N rows, N fetches, each row's values laid over the source-wide ones, each cap the row's, else the source-wide, else the filter's. The API admits one run per fetch (`runs.set_id`) and starts a workflow for each:

```text
filters.run ──► admit (API, one transaction) ──► SearchRunWorkflow(runId)
   admit       refuse if records used + records held + this cap > ceiling;
               refuse if this filter, plugin and set already have an unfinished run;
               otherwise insert the run, holding its cap
   1. trigger     start the provider run, save its run ID      (one attempt, no retry)
   2. poll        the workflow sleeps and polls until ready    (retried; 30-minute deadline)
   3. download    write raw records to Postgres, return counts (retried; safe to repeat)
   4. store       normalise, upsert postings, one job each     (retried)
   5. link        merge exact-link repeats; link to the filter (retried)
   6. finish      write counts, records billed, cap hit        (retried)
```

*   **Admission is the budget check.** It happens in the API, in the same transaction that inserts the run, so two runs started together cannot both pass on a stale total. It applies to the page, the CLI, the chat, MCP and the schedule alike.
*   **A run holds its cap until it finishes.** When it finishes, the held amount is replaced by the records actually billed.
*   **`trigger` runs once.** If it times out or the worker dies after the provider may have accepted it, the run ends as `unknown` and keeps counting at its full cap for the month. The loss is at most one cap of records. Nothing tries to find the lost run at the provider.
*   **Posting records never pass through Temporal.** Activities write to Postgres and return IDs and counts.
*   **A scheduled run asks for postings since the last successful run** of that filter, plugin and set, minus a one-day overlap, and never further back than the filter's maximum age (D40). A first run uses the maximum age. Runs that started before the filter's title last changed (`filters.title_changed_at`) or before the set's values last changed (`filter_source_sets.changed_at`, the later of the set's and the source-wide row's) are not counted: a new title or new values are a new search.
*   **`cap hit`** is recorded when the provider returned as many records as the cap.
*   **A record that fails validation** is kept as a raw record, counted as invalid, and skipped. It does not fail the run.

**Run statuses:** `running`, `ok`, `failed`, `refused` (by the budget check), `unknown` (trigger outcome not known).

**Workflow IDs.** An on-demand run's workflow ID is its run ID. A scheduled run is started by a Temporal Schedule named for the filter (`exporter-filter-<id>`) and plugin. Its workflow first asks the API's admit step for a run, so scheduled runs get a run row the same way.

### Feed sync

`FeedSyncWorkflow(plugin)` runs `sync`, stores raw records, normalises them, merges exact-link repeats, and then links the new postings to every enabled filter.

*   **Schedule.** One interval for all feeds, from the environment, 24 hours by default. The API creates one Temporal Schedule per feed plugin whose source is on. A source that is off is not synced, by schedule or by hand, and its stored postings are not linked; the sync reads the source's `settings` (for example Greenhouse's `companies`) and gives them to the plugin as `ctx.settings`.
*   **Window.** No age variable. The worker asks each feed for postings since now minus the retention TTL (`raw_retention`, 7 days by default; see "Retention"). A feed that reads its whole list ignores it; one that pages newest first stops there, so every job younger than the TTL is seen again on every sync. `FEED_MAX_AGE_DAYS` and `FEED_FIRST_SYNC_DAYS` are gone (D72). A filter with a larger maximum age finds only what is stored.
*   **Cost bound.** Each feed plugin's `maxRequests` per sync. Feed requests are free and are not counted against the monthly ceiling, which counts billed records. If the Greenhouse route chosen in milestone 4 bills per record, its syncs are admitted against the ceiling like a search run.
*   **On demand.** `feeds.sync` starts one sync. It is how feeds run before schedules exist in milestone 6.

### Linking postings to filters

A posting is linked to a filter by a row in `filter_postings`. Linking happens at four moments: at the end of a search run, for that run's postings; at the end of a feed sync, for the new postings against every enabled filter; when `filters.run` is called for a feed source; and when a filter is created or a field the rules read changes (title, workplace, enabled), or a feed source is turned on, for the stored postings of every feed source that is on and that the filter covers, with no fetch (a `local_link` run per source). A global filter covers every source; a source's own filter, that source. On that last moment, local links (made by a feed sync or a `local_link` run) that the rules no longer give are removed; links from a provider run are never removed (*proposed*, D69).

`postings.list`, `postings.get`, `stats.payByTitle`, `stats.topSkills` and `stats.byFilter` read the `postings` view, so they cover only postings linked to at least one enabled filter. There is no option to read the rest of `raw_postings`; the `scope` option of D69 is gone (D72, slice 1).

One rule set for every source (D72, slice 2):

1.  **Workplace.** With workplace set to `remote`, a posting labelled on-site or hybrid is not linked. A posting labelled remote or unknown is linked. With `any`, nothing is dropped.
2.  **Title.** Every word of the filter's title must appear as a whole word in the posting's title, in any order, ignoring case. Small words of the filter's title ("of", "and", "the", ...) are not required, a plural counts as its singular, and a few abbreviations count as what they stand for: SRE and Site Reliability Engineer (or Engineering), SWE and Software Engineer, Sr and Senior, Jr and Junior, VP, ML, AI, QA, Mgr, and the joined spellings of front end, back end, full stack and dev ops (*proposed*, D69). A feed posting that fails the rule is not linked. A posting a search plugin (LinkedIn, Wellfound) returned for the filter is always linked, and when it fails the rule the link is marked `loose` (`filter_postings.loose`); the search run counts them in `runs.loose`, and `postings.get` says which matches are loose. An empty title matches every posting: a source's accept-everything filter (`filters.source` set, empty title; `sources.update` with `acceptAll`, feed sources only) links every raw row of its source, and the classifier skips a posting only such a filter matched (a posting is classified when at least one enabled filter with a title links it).
3.  **Location** is never used to drop a posting. The location text is passed to providers that take one, and shown in the list.
4.  **Age** is not a rule. The filter's maximum age only limits what a paid provider is asked for.

**Dismissals.** `filters.removePostings` records a row in `filter_dismissals` for each posting the filter links to and deletes the links, in one transaction. `writeLinks`, which every linking step uses, skips a (filter, posting) pair that is dismissed, so a later run or sync does not bring the posting back. Deleting a filter takes its links and dismissals with it; the raw rows stay.

Every valid record gets a `raw_postings` row whether or not it is linked, so a later filter can find it without a new fetch.

**A limit to state plainly:** a LinkedIn result that fails the title rule is still linked (loose), so a count from LinkedIn and a count from a feed are not measured the same way. `stats.byFilter` gives counts per source for that reason.

### Schedules

The `filters` table is the source of truth for filter schedules (Schedule IDs `exporter-filter-<id>`; the function deletes every `exporter-*` Schedule it does not want, so the old `exporter-search-<id>` ones went with migration 0011). One function rewrites Temporal Schedules from it. It runs when a filter changes and when the API starts, so a failed update repairs itself. Missed runs are skipped, not caught up, and a run does not start while the last one for the same filter and plugin is unfinished. The daily retention sweep is the one Schedule that is neither a filter nor a feed: `exporter-sweep`, always wanted, which starts the same scheduled-run workflow with `{ kind: "sweep" }`; `schedules.list` shows it with kind `sweep`.

Reaching the ceiling does not pause schedules. They keep firing, and each run is refused by the admit step and recorded as `refused`. Runs are admitted again when the calendar month changes. The month is counted in the time zone set in the environment, `America/Sao_Paulo` by default.
### Retention

One setting, the TTL in days (`raw_retention.ttl_days`, default 7, 1 to 365; `retention.get` reads it, `retention.update` changes it, and only a person on the page or the CLI may). A raw row expires when its source has not listed it for that long. D72 (migration 0013).

*   **Last seen.** `storeRecords` sets `last_seen_at` for every record it is given. A full-list feed yields every job it lists on every sync, so a job that stays open is seen again each time. A repeated unchanged record adds no origin row (the content hash is the same) and only moves `last_seen_at`. Greenhouse, Lever and Ashby (one request per company board, the whole board), Remotive and RemoteOK (one request, the whole answer) and We Work Remotely (one request per category feed, no paging) yield every job listed and ignore `since`. Himalayas (up to 320 pages of 20, newest first, about 13 minutes of requests) and Jobicy (newest first, up to 30 pages) stop at `since`, and the worker passes `now - TTL days`, so everything younger than the TTL is seen again on every sync. The post-sync classifier step classifies only postings that need it or whose payload that run changed, so a re-read of unchanged jobs costs no Jev request.
*   **Expiry in place.** Expiring a row, in one transaction, sets `expired_at`, empties `description`, deletes its `posting_origins` rows and deletes its `filter_postings` links. The row (ID, source, source posting ID, title, company, job, `first_seen_at`), its classification and its `filter_dismissals` stay: this is D72's marker. `expirePostings` is in `@exporter/postings`; the link deletion is in another package, so the caller passes it as a step that runs inside the same transaction (`router/retention.ts` in the API).
*   **Coming back.** When the source lists the job again, `storeRecords` finds the row by (source, source posting ID), refreshes its fields, clears `expired_at`, and does not count it as new; the normal link step links it again to every filter that matches (a pair a filter dismissed stays dismissed). Its classification is still there. The classifier decides staleness by version and by `needs_jev`, not by content, so the sweep does not redo it; the post-sync step does it once, because the payload it receives was deleted when the row expired.
*   **Everything that reads `raw_postings` for linking or merging ignores expired rows:** `linkFeedPostings`, `pruneLocalLinks`, the feed-sync and search-run link steps, `mergeJobsOf` (an expired row still moves with its job when that job is merged away, so no row points at a deleted job), `backfillDerived` and the stored count of `sources.list`.
*   **The sweep** (`retention.sweep`, and once a day at 03:30 in the app's time zone from the Temporal Schedule `exporter-sweep`) expires a row when all of these hold: it is live and `keep` is false; `last_seen_at` is more than the TTL ago; its source is on and has at least one `ok` `search` or `feed_sync` run that started after the row's `last_seen_at` (a later successful fetch did not list it); and it is in no submission or draft of one. So a source that is off, or whose fetches keep failing, loses nothing. `retention.sweep` is a write that only a person (page or CLI) may call; the Schedule's own call (`schedule`) is allowed too, because the scheduled-run workflow is the workflow built for it; chat and MCP are refused. It returns how many rows expired per source.
*   **Submissions.** A raw row that any submission points at (`submissions.posting_id`), whatever the submission's state, a draft included, never expires. `packages/postings` takes the rule as a parameter, `canExpire` (a SQL condition on `raw_postings`), in `expirable`, `expirePostings`, `sweepExpired` and `countPastTtl`; the API passes `notInASubmission` (`apps/api/src/router/retention.ts`), "no row of `submissions` points at it", to the sweep and to the `counts.expiring` count, so one rule covers both. A person's keep flag is a separate thing: a row with a submission is not marked `keep`. `postings.get` still reads such a row by its ID when no enabled filter links it any more (a submission needs its posting; it is the one read of a raw row outside fetching and matching); lists, stats and the AI's SQL read the view only.
*   **Keep.** `raw_postings.keep` (`postings.keep`; an agent may call it; the ID must be a posting in the view) protects one row from the sweep. The posting list takes `keep=yes|no`, `PostingSummary` and the view carry `keep`, and the page marks kept postings and has Keep and Unkeep on the posting page.
*   **Ship day.** Migration 0013 sets `last_seen_at = now()` on every existing row, so nothing can expire in the first TTL window after the upgrade.
*   **`sources.list`** counts per source `expiring`: live, unkept rows already past the TTL by `last_seen_at` (what the next sweep may expire); its `raw` count leaves out expired rows.


### Data model

Drizzle schema in the `exporter` database (*proposed*; names may change). `id` columns are generated integers unless stated.

**`filters`** (named `searches` until migration 0011, D72)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer | primary key |
| `title` | text | the job title; every word must be in a posting's title; empty only for a source's accept-everything filter |
| `title_changed_at` | timestamp with time zone | set on create and when the title changes; `since` ignores runs before it |
| `source` | text | nullable; null for a global filter (every source that is on); else the one source the filter exists on |
| `workplace` | text | `remote` or `any` (was `remote`: `only` or `any`) |
| `schedule` | text | nullable; a cron expression |
| `max_age_days` | integer | default from the environment (1); what a paid provider is asked for |
| `cap` | integer | default from the environment (250), at most 500 (was `record_cap`) |
| `enabled` | boolean | default true |
| `created_at` | timestamp with time zone | |

**`runs`**

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer | primary key; also the workflow ID for on-demand runs |
| `filter_id` | integer | nullable; null for a feed sync |
| `set_id` | integer | nullable; the custom set a search run was made for (`filter_source_sets.id`), no foreign key so a deleted set leaves history alone |
| `plugin` | text | for example `linkedin.brightdata` |
| `kind` | text | `search`, `feed_sync` or `local_link` |
| `started_by` | text | `page`, `cli`, `chat`, `mcp` or `schedule` |
| `status` | text | `running`, `ok`, `failed`, `refused`, `unknown` |
| `provider_run_id` | text | nullable |
| `record_cap` | integer | the cap held while the run is unfinished |
| `records_billed` | integer | nullable until finish |
| `cap_hit` | boolean | |
| `fetched`, `invalid`, `stored`, `linked`, `new_postings`, `loose` | integer | counts; `loose`: linked though the title rule failed |
| `error` | text | nullable |
| `started_at`, `finished_at` | timestamp with time zone | |

**`raw_postings`**: unique on (`source`, `source_posting_id`). One row per posting on one source, whatever fetched it. Only fetching and matching read it (the table was `postings` until migration 0010, D72). A row is never deleted by retention: it expires in place (see "Retention"). **`raw_retention`**: one row (`id` 1), `ttl_days` from 1 to 365, default 7 (migration 0013); read by the sweep, the feed sync and `sources.list`, and readable by the read-only role. `submissions.posting_id` (SM1, `docs/designs/submission-manager-sm1.md`) points at it: the key made in migration 0009 follows the rename, and migration 0010 renames it `submissions_posting_id_raw_postings_id_fk`.

**`postings`** is a plain SQL view over `raw_postings` (migration 0010; not materialized): every raw row that at least one enabled filter links to through `filter_postings`, once, with all the raw columns below plus `filter_ids integer[]`, the IDs of those filters, ascending. Pages, Insights, the chat, MCP and the read-only role read the view. `visible_classifications` and `visible_jobs` are views of `posting_classifications` and `jobs` limited to rows of postings in that view. The SQL is in `migration 0010` and `packages/store/src/views.ts`; a test keeps the two equal. It leaves out expired rows (`expired_at` is not null), so an expired posting is in no list, count, SQL result or classifier sweep, and `visible_classifications` and `visible_jobs` leave it out too.

Columns of `raw_postings` and of the view:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer | primary key |
| `source` | text | `linkedin`, `greenhouse`, `himalayas`, … |
| `source_posting_id` | text | the source's own ID |
| `job_id` | integer | references `jobs`; never null |
| `url` | text | the posting's page |
| `apply_url` | text | nullable; used for exact-link matching |
| `title`, `company` | text | |
| `location_text` | text | nullable; as the source wrote it |
| `workplace` | text | `remote`, `hybrid`, `onsite`, `unknown` |
| `posted_at` | timestamp with time zone | nullable |
| `posted_precision` | text | `exact`, `day` or `relative` |
| `pay_min`, `pay_max` | integer | nullable; yearly |
| `pay_currency`, `pay_text` | text | nullable; `pay_text` is the original wording |
| `description` | text | plain text |
| `first_seen_at`, `last_seen_at` | timestamp with time zone | |
| `keep` | boolean | default false; a kept row never expires (D72, migration 0013) |
| `expired_at` | timestamp with time zone | nullable; set when the row expired (description, payloads and links dropped); null for every row the `postings` view shows (migration 0013) |

**`posting_origins`**: one row per distinct payload received; unique on (`plugin`, `source_posting_id`, `content_hash`)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer | primary key |
| `plugin` | text | |
| `source_posting_id` | text | nullable when the record had no usable ID |
| `content_hash` | text | over the payload without fields the plugin lists as changing on every fetch |
| `posting_id` | integer | nullable; set when the record is normalised |
| `run_id` | integer | the run that first received it |
| `payload` | jsonb | the record as received |
| `fetched_at` | timestamp with time zone | |

**`filter_postings`** (was `search_postings`): primary key (`filter_id`, `posting_id`); also `first_run_id` and `loose`. Many to many: one posting can match several filters, and the run kind of `first_run_id` tells how it matched (a provider run of the filter, or a local title match). **`filter_dismissals`**: primary key (`filter_id`, `posting_id`); also `dismissed_at`. Both keys cascade on delete. A pair here is never linked again.

This is separate from dedupe: dedupe stores one `raw_postings` row for the same posting seen across runs and providers, and a job groups the postings of the same job across sources.

**`jobs`**: `id`, `created_at`. A job is the group of postings that share it.

**`plugins`**: `name` (primary key), `source`, `provider`, `kind`, `load_error`, `last_success_at`, `last_error`, and the JSON Schemas of its `customFields` and `settingsFields` (`custom_fields_schema`, `settings_fields_schema`, nullable). Created, and written by the worker, in milestone 2.

**`sources`** (D72): `name` (primary key; a plugin's `source`), `enabled` (boolean), `settings` (jsonb, the plugin's `settingsFields` values). One row per source of a loaded plugin; the worker adds a missing one with `enabled = false`, and migration 0012 switched on the sources that already had a plugin without a load error. A disabled source is never fetched, scheduled or linked.

**`filter_source_sets`** (D72, `@exporter/filters`): `id`, `source`, `filter_id` (nullable, cascades; null is the source-wide row, at most one per source by a partial unique index), `custom` (jsonb, values of the plugin's `customFields`), `cap` (nullable, no upper limit, only on a source that bills per record), `changed_at` (bumped when `custom` changes). Migration 0012 turned each filter's location into a row for `linkedin` and dropped the restriction in `filters.sources`.

How repeats are handled:

| Repeat | Mechanism |
| --- | --- |
| Same posting in a later run | Upsert on (source, source posting ID); "last seen" changes; an unchanged payload adds no origin row |
| Same posting from two filters | One `raw_postings` row, two `filter_postings` rows |
| Same LinkedIn posting through two providers | One `raw_postings` row; an origin row per provider |
| Same job on two sources | Each new posting gets its own job. If a posting's `apply_url` contains another stored posting's source ID in a known pattern (for Greenhouse: `greenhouse.io/<board>/jobs/<id>` or a `gh_jid` parameter), the two jobs are merged into the older one. No fetch is made to follow a redirect. |

`stats.byFilter` counts jobs. A job on two sources with no link between its postings is counted twice. Milestone 5 measures, on recorded data, what share of LinkedIn postings carry a link that matches. That number decides whether a confirmation page is built later (D51).

### Readers

*   **Date.** Epoch, ISO and RFC 822 dates become one form. A relative age such as "3 hours ago" is turned into a time from the fetch time and marked `relative`.
*   **Workplace.** From structured fields when the source gives them, otherwise from the location text ("remote", "hybrid", "on-site" and their Portuguese forms). Otherwise `unknown`.
*   **Pay.** Numbers, or a range the reader can parse such as "$170k - $200k", become a yearly minimum and maximum with a currency. Hourly and monthly amounts are converted with fixed factors (2,080 hours; 12 months). Anything else leaves the numbers empty and keeps the text. No currency is converted; comparisons are per currency.
*   **Description.** HTML entities are decoded and tags removed.

### Classifier (*proposed*, D70)

`@exporter/classify` turns a stored posting into typed attributes the skill's report needs, so they can be filtered: degree (`strict`, `soft`, `none`), hiring model (`employee`, `contractor`, `eor`), seniority, role family, minimum years, time zones, skills, and a Brazil verdict (`yes`, `no`, `unverified`). Rules run first on every posting; Jev (TypeSafe AI's classification model, through OpenRouter) is asked only about what the rules left unknown, when the worker has `OPENROUTER_API_KEY`, and its answer counts only when confident (more so when it would drop a role). Every value keeps the sentence it came from and what produced it.

The package takes postings in its own input format and never reads the `postings` view; the worker reads postings and saves the result in `posting_classifications`. A search run and a feed sync classify what they stored; the `classifyWorkflow` sweep, started by `postings.classify`, catches the rest (never classified, an older `CLASSIFIER_VERSION`, or left for Jev). The filters (`brazil`, `degree`, `hiringModel`, `seniority`, `roleFamily`, `skills`, `maxYears`, `nearBrazilTime`) are on `postings.list` and the stats. The classifier's degree replaced D64's `requires_degree`, and `stats.topSkills` counts the classifier's skills, so there is one degree reading and one skill list. The Classifier tab (`classifier.status`) shows the sweep's progress from Temporal, coverage, every attribute's values, Jev's answers and fit per role family, each count linking to its postings.

### The spending limit

*   **Unit.** Billed records. A record's price is an optional environment value per plugin, used only to show an amount of money beside the count.
*   **Where it is set.** In the database (`run_budget`, migration 0020), on the Sources page under Config or with `budget.update`; null means no monthly limit. Only a person (page or CLI) may change it; chat, MCP and the schedule are refused. It was the environment variable `MONTHLY_RECORD_CEILING` before D72; that variable is no longer read.
*   **What counts.** For the current month: records billed on finished runs, plus the cap of every unfinished run, plus the cap of every `unknown` run.
*   **What it refuses.** Every run of a plugin that bills per record, whoever started it.
*   **If a provider ignores the cap.** The milestone 1 fetch shows whether Bright Data bills only up to the limit. A plugin that does not is marked as not enforcing the limit and cannot run unattended. Its runs record the records actually billed, which may exceed the cap.
*   **Known limits.** A capped count means "at least N": two searches that both hit the cap cannot be ranked by count. If the ceiling is reached mid-month, later postings in that month are not fetched and are not recovered afterwards.

Default numbers for the cap and the ceiling are set after the milestone 1 fetch shows the price of a record.

### The chat

*   The chat route uses the Vercel AI SDK with the Anthropic provider package (*proposed*). The model name and key come from the environment.
*   Its tools are made from the contract with `@orpc/ai-sdk`.
*   A question may take at most 8 tool-calling steps.
*   **Generative UI (*proposed*, D71; its A2UI part replaced by L1 of the study plan in ST1).** Besides the contract's tools the model has `render_ui`: its input is a json-render document (`{ root, elements }`) built from the general components of `packages/blocks` (Stack, Card, Heading, Text, List, Table, Button, Divider). The API checks it with that package's `check` (`apps/api/src/ui.ts`); a document that fails comes back to the model as a tool error naming each problem, and one that passes is returned unchanged. The system prompt adds when to use UI and the package's writing rules. The page draws the document with `@json-render/react` and the app's own CSS (`apps/web/src/Blocks.tsx`); a button's or a table row's action goes back to the chat as the next user message (`UI action "<name>": <context>`), e.g. `open_posting` with a posting ID. Until ST1 this was A2UI Express compiled by `@a2ui/agent` and drawn with `@a2ui/react`.
*   Posting descriptions are text written by third parties and may contain instructions aimed at the model. List operations and `sql.query` leave them out. They reach the model only through `postings.get`.
*   Tool calls are written to the API's log with their arguments and result size. There is no chat history in v1.
*   Tests use the AI SDK's mock model, so no test calls a model. As of M1 the chat has not been run against a real model.
*   The model key and name are read only when the chat route is called. Without them it answers 503 naming what is missing; the rest of the API runs.

### The LinkedIn comparison test

1.  Create a search and run it for LinkedIn only, with a cap of 50 and the default 5-day age.
2.  Within an hour, the user opens LinkedIn in their own browser, logged in, runs the same title and location with "past week" and "most recent", and copies the first 25 job links into a file. Promoted postings are skipped.
3.  `scripts/compare-links.ts` takes the job ID from each link and reports how many are stored for the search.
4.  At 18 or more, `linkedin.brightdata` stays the primary. Below 18, the missing postings are examined (wrong location, older than the window, not returned at all), the cause is written into the plan, and the same test is run through `linkedin.apify`.

### Local API exposure

There is no login. Every published port binds to 127.0.0.1; outside a container the API itself listens on 127.0.0.1 unless `API_HOST` says otherwise. Every route, including `/mcp`, checks three headers before anything else (`apps/api/src/origin.ts`):

*   `Host` must be `127.0.0.1`, `localhost` or `[::1]` on the API's port. This stops DNS rebinding.
*   `Origin` must be absent (as from the CLI or an MCP client) or the app itself over `http://`.
*   `Sec-Fetch-Site`, when present, must be `same-origin` or `none`. A browser sends no `Origin` on a cross-site GET from a link, an image or a form, but it does send this header. Programs that send no `Sec-Fetch-*` headers pass.

A refused request gets 403. This stops a web page in the browser from calling the API. A local program on the machine can still call it. The allowed hosts come from the API's port; there is no setting for them.

### Repository layout (*proposed*)

`AGENTS.md` asks for packages named by what they offer and grouped by feature, with imports going one way. It also says the mapping onto the workspace is not agreed. M1 built this layout except `apps/web` (milestone 3); `packages/filters` (then `packages/searches`), `packages/postings` and `packages/runs` exist and are empty. For later milestones it is still proposed. `packages/submissions` and `packages/companies` agreed for submission manager's first version (S32 in `.agents/plans/SUBMISSION-MANAGER.md`, design in `docs/designs/submission-manager-sm1.md`) and are built in `submission-manager` worktree. They are linked by plain IDs, not imports.

```text
apps/api            Bun: implements the contract; chat route; MCP endpoint; static files
apps/worker         Bun: Temporal worker, workflows, activities
apps/web            React + Vite admin page
apps/cli            the `jobs` command
packages/contract   every operation's name, input, output and effect
packages/filters    the filters, filter_postings and filter_dismissals tables; linking postings to filters
packages/postings   postings, origins and jobs tables; the posting shape; readers; exact-link merging
packages/runs       the runs table; admission against the ceiling
packages/sources    the plugin contract, the outbound helper, provider helpers, one file per plugin
packages/submissions  the submission manager's submissions, fields, values and stage history; the text form (SM1, S32)
packages/companies    companies and their people (SM1, S32)
packages/store      the database connection and the migrations
compose.yaml
fixtures/           recorded provider payloads
scripts/
```

`packages/store` imports the table definitions from the feature packages to build migrations, and exports the connection. In M1 there are no tables, so it imports none yet. Feature packages take a connection as an argument and never import `store`. Apps import packages; packages never import apps. Packages may not use Bun-only features, because the worker must still run them on Node, its fallback (D58). Biome enforces the last two rules in `packages/**` and `apps/worker/**`.

## Risks

*   **A provider does not behave as assumed.** Bright Data's HTTP API has never been called. Its documentation gives the endpoints, a coarse `time_range` instead of a date filter, and a price; whether the record limit caps billing, and whether the job ID and apply link come back as documented, are unknown. *Mitigation:* one capped fetch in milestone 1, before the data model is built on it. *If it fails:* `linkedin.apify` becomes the primary, or the design changes.
*   **The 70% test fails.** In one test, Bright Data's location and remote inputs returned on-site roles. *Mitigation:* filtering is redone locally, and the test names a second provider to try. *If both fail:* the pass mark or the source changes, by the user's decision.
*   **The AI spends the month's budget.** A posting's text could steer the model into starting searches. *Mitigation:* only a person (page or CLI) can change the ceiling, not chat, MCP or the schedule, and the admit step enforces it in one transaction. *Residual:* a misled AI can use up the month and leave nothing for the schedule.
*   **A paid run is lost.** A trigger whose outcome is unknown is billed but not downloaded. *Mitigation:* it counts at its cap. *Residual:* up to one cap of records per such failure.
*   **A local web page calls the API.** *Mitigation:* the Host and Origin check. *Residual:* a local program can still call it.
*   **Job-site content reaches the browser.** *Mitigation:* descriptions are stored and shown as plain text.
*   **The access rule is broken by new code.** *Mitigation:* one helper, a lint rule, and a test that scans every source file in the packages and the worker. *Residual:* a dependency that contacts LinkedIn would not be caught; none is planned. Code outside the packages and the worker (`apps/api`, `apps/cli`, `scripts/`) is not scanned.
*   **Feed size.** Himalayas lists about 118,000 jobs. *Mitigation:* a sync stops at the window start (now minus the retention TTL) and at `maxRequests`. Whether the feed returns newest first is unverified.
*   **Storage growth.** Raw payloads are kept. *Mitigation:* an unchanged payload is stored once. No size limit is set in v1.
*   **Counts mislead.** Capped runs, cross-source repeats with no link, and different title matching per source all distort "which has more". *Mitigation:* `stats.byFilter` reports counts per source, cap hits as "at least N", and pay coverage.
*   **The MCP package is a beta.** Resolved in M1: `@orpc/mcp` could not be used with stable oRPC, and the named fallback, the official MCP SDK, is what the app uses.
*   **Setup weight.** Five Compose services (one of them one-shot) and two runtimes before the app runs. Accepted with D26. The full stack has not yet been started end to end on this machine, whose `docker` is a wrapper over Apple's container tool that does not resolve service names, does not expand `${VAR:?}` inside values, and ignores `depends_on` conditions.
*   **Provider terms.** RemoteOK and Jobicy ask for attribution; the list shows each posting's source link. The data is for personal use and is not republished. Recorded fixtures are real postings and stay out of the repository.
*   **Data loss.** The stored postings were paid for. Removing the Postgres volume deletes them. No backup is built in v1.

## Alternatives Considered

The record of each choice is its decision number in `.agents/plans/PLAN.md`. Where the author gave a reason it is stated; where they chose between options without one, the cost they accepted is stated instead.

### Alternative A: Keep the stopgap script instead of building an app

*   **Pros**: Exists already: one Python script and a DuckDB file, which pulled about 15,000 postings from a published dataset for one analysis.
*   **Cons**: No live LinkedIn data, no schedule, no page, and nothing for the later versions (profile, apply page, tracker) to build on. It depends on someone else's dataset.
*   **Reason for Rejection**: Rejected by author (D19, D23): v1 must give fresh LinkedIn postings on a schedule and be the base for the later versions. Accepted cost: far more machinery than the question strictly needs.

### Alternative B: One process with SQLite and a home-made queue

*   **Pros**: One process and one file.
*   **Cons**: Retries, timers, schedules and run history written by hand.
*   **Reason for Rejection**: Rejected by author (D26): searches are always asynchronous (trigger, wait, poll), and they want durable workflows. Accepted cost: six containers and two runtimes.

### Alternative C: A job queue inside Postgres instead of Temporal

*   **Pros**: No Temporal containers, no second runtime, and no schedule state held in two places.
*   **Cons**: Run states written by hand; no history page; departs from D26.
*   **Reason for Rejection**: Not chosen: D26 fixes Temporal. Raised in review and not examined further. It remains the fallback if the two-runtime setup proves too heavy.

### Alternative D: Rely on the published ats-scrapers dataset as the main source

*   **Pros**: Free; 90 job systems, one file each.
*   **Cons**: About a day old; its remote flag was empty for every Greenhouse row inspected, and no other file was inspected.
*   **Reason for Rejection**: Rejected by author: they prefer fetching their own data. It stays one of the three Greenhouse routes to try (D30).

### Alternative E: Fork an existing aggregator (ever-jobs)

*   **Pros**: About 160 sources already written in TypeScript.
*   **Cons**: About 1,970 plugin packages on NestJS; a search API, not a stored dataset; its scrapers would run from this machine, which the access rule forbids.
*   **Reason for Rejection**: Rejected by author: far larger than v1 needs, and it breaks the access rule.

### Alternative F: Provider experiments before any building

*   **Pros**: Tests the least proven part first.
*   **Cons**: Delays the skeleton.
*   **Reason for Rejection**: Partly adopted (D36, D54). The skeleton is still built first, but one capped Bright Data fetch is part of milestone 1, because the posting key, the cap and the plugin contract depend on its result.

### Alternative G: A click before the AI starts a paid search

*   **Pros**: No unattended spend.
*   **Cons**: The AI cannot run searches on its own.
*   **Reason for Rejection**: Rejected by author (D32). The exposure is bounded by a ceiling the AI cannot change (D53). Accepted cost: a misled AI can spend the month's budget.

### Alternative H: A confirmation page for possible repeats, in v1

*   **Pros**: Catches repeats that have no link, with no wrong merges.
*   **Cons**: A table, three operations, a page and a matcher, before the link rate is known.
*   **Reason for Rejection**: Deferred by author (D51): build exact-link merging, measure the rate on recorded data, then decide.

### Alternative I: Automatic matching on company, title and location

*   **Pros**: Catches repeats that have no link, with no manual step.
*   **Cons**: Can merge two different openings with the same title in one city.
*   **Reason for Rejection**: Rejected by author: wrong merges corrupt the counts the app exists to give.

### Alternative J: Our own operation registry, or an HTTP-first design with generated MCP and CLI

*   **Pros**: A registry of our own uses only the MCP SDK and the Vercel AI SDK underneath. HTTP-first is the most widely used starting point.
*   **Cons**: A registry means about 300 lines of adapters (an estimate) to write and maintain. HTTP-first needs three generators, none checked.
*   **Reason for Rejection**: Rejected by author (D46): oRPC supplies the HTTP API, the typed client and the chat tools from maintained packages. Accepted cost: its MCP package is a beta, with a named fallback. (M1 took the fallback; see "One definition, four interfaces".)

### Alternative K: The chat as a client of the app's own MCP server

*   **Pros**: One tool surface; using the chat tests what outside agents get.
*   **Cons**: An extra hop; the chat depends on the MCP server.
*   **Reason for Rejection**: Rejected by author (D48): native tools for the app's own chat and MCP for outside agents was presented to them as the more common arrangement. Accepted cost: two generated tool sets that could drift; milestone 1 and milestone 7 check both.

### Alternative L: Other choices made during drafting

*   **Other chat libraries** (Mastra, Google ADK, Claude Agent SDK, Pydantic AI): rejected by author (D33) for the Vercel AI SDK, whose tools take the same Zod shapes as the operations. Mastra brings a second workflow engine; Pydantic AI is Python only.
*   **Next.js, or a hand-written page:** rejected by author (D47) for React with Vite. Next.js adds a second server and a second place to define operations; a hand-written page means writing the chat interface by hand.
*   **A CLI that calls handlers directly:** rejected by author (D49). It needs Postgres and Temporal ports reachable from the host and adds a second way into the data.
*   **Kysely or plain SQL:** rejected by author (D50) for Drizzle with its migration tool.
*   **Fetching feeds live on every search:** rejected by author (D29). Feeds return everything and cannot take a title query.
*   **One remote job board instead of five:** rejected by author (D52). Accepted cost: five plugins and five sets of recorded data.
*   **One LinkedIn provider instead of two:** rejected by author (D55). Accepted cost: a second plugin and provider helper before the first has been shown to fail.
*   **Several titles in one search:** rejected by author (D27). It multiplies paid runs per search.
*   **An egress proxy container to enforce the access rule at the network:** not adopted. It adds a container and does not cover the browser, where the one real leak was found. It can be added later without redesign.

## Open Questions

*   **What the milestone 1 fetch shows:** whether Bright Data's endpoints behave as documented, whether the record limit caps billing, the billed price of a record, whether it returns LinkedIn's job ID and an apply link, what `time_range` values it accepts, and the order of results.
*   **What a capped scheduled run does next.** If the next run starts from this run's time, postings cut off by the cap are never fetched. If it does not, and the provider returns newest first, the same records are billed again. Decided after the fetch shows the result order.
*   **Which Greenhouse route** is used (D30). Chosen in milestone 4. (The job-board feeds need no proxy since D57.)
*   **Which Apify actors** serve `linkedin.apify` and `wellfound.apify`. No Apify account exists yet.
*   **How Temporal's own storage is set up.** Decided (D59): Temporal's dev server (`temporalio/temporal:1.5.1`) with its own SQLite file, as in the user's other projects. It replaced `temporalio/server:1.32.2` on the shared Postgres with its schema, namespace and UI services.
*   **How secrets reach Docker Compose.** The Compose file lists variable names only; `${NAME:?}` stops Compose when a required one is missing. For local runs the values now come from a git-ignored `.env` that `task envs:op` generates with 1Password's `op inject` from the tracked `.env.op`, which holds `op://` references only. Bun reads that `.env` from the current folder, and Compose reads it for interpolation. In M1 `.env.op` lists only `BRIGHTDATA_API_TOKEN`.
*   **Whether the Compose stack starts end to end.** Not yet run on this machine (see Risks).
*   **Default numbers** for the record cap and the monthly ceiling.

## Future Improvements

*   A confirmation page for possible repeats, if the measured link rate is low (D51).
*   Alternative titles per search.
*   Country eligibility and requirement extraction, which later versions need.
*   A check that a posting is still open.
*   More sources: Lever, Ashby, Workable, Indeed.
*   Recovering a paid run whose trigger outcome was unknown, if a provider offers a way to list runs.

## Additional Resources

*   `.agents/plans/PLAN.md`: the numbered decisions and the version ladder.
*   `.agents/plans/RESEARCH.md`: sources tested, projects reviewed, field names per source.
*   `docs/legacy/job-searching-skill/`: the earlier skill and its stopgap fetcher, for reference only.
*   oRPC documentation: <https://orpc.dev/docs/integrations/mcp> and <https://orpc.dev/docs/integrations/ai-sdk>.
*   Temporal TypeScript SDK on Bun: <https://github.com/temporalio/sdk-typescript/issues/2273> and <https://github.com/temporalio/sdk-typescript/issues/2627>.

## Detailed Implementation Plan

Milestone 1 is built: its rows below describe the files as they exist. This plan is detailed for milestones 1 to 3. Milestones 4 to 7 are listed with their files and checks, and get their own detailed plan once the milestone 1 fetch and the milestone 4 choices are recorded in `PLAN.md`, because their contents depend on those results.

Tooling is the author's agent's choice and is *proposed*: Bun workspaces; Biome for lint and format; Vitest on Node for the packages, which must run on Node, and on Bun for the worker; `bun test` for `apps/api`, `apps/cli` and `scripts/`; `postgres` (postgres.js) as the database driver, through Drizzle's adapter for it; Bun for everything, the worker and `scripts/` included, with Node 26.13.1 as the worker's fallback (D58), so there is no build step or bundle; React Router and oRPC's TanStack Query integration for the page; one plain stylesheet. M1 uses all of these except the three for the page; library behaviour as found is in `docs/notes/m1-library-notes.md`.

### Milestones

| # | Milestone | Done when |
| --- | --- | --- |
| M1 | Skeleton and first fetch | `docker compose up` starts every process. The `ping` operation answers over HTTP, from the `jobs` CLI, as an MCP tool and as a chat tool, each time through a workflow on the worker. One capped Bright Data fetch, approved, is recorded as a fixture, and its findings are written into `PLAN.md`. |
| M2 | LinkedIn end to end | A saved search runs through `linkedin.brightdata`, first replayed from the fixture, then live after the user asks for it. The live run bills no more records than its cap, or the plugin is marked as not enforcing the limit. A second run stores nothing twice. A run started while the ceiling is exhausted is refused. Stopping the worker during polling and restarting it finishes the run with one provider run ID. |
| M3 | Admin page | The page creates and runs a search, shows run status and filters the list. The LinkedIn comparison finds at least 18 of 25, or the gap is measured, its cause recorded, and the test repeated through the second provider when it exists. |
| M4 | Feed sources | The Greenhouse route is chosen by trial and recorded. Each of the five remote job boards and Greenhouse syncs through `feeds.sync`. A search run for all sources links postings from each. |
| M5 | Second provider, Wellfound and repeats | `linkedin.apify` runs by name. A saved search run for Wellfound stores postings through `wellfound.apify`. One LinkedIn posting fetched through both providers is stored once. A LinkedIn posting whose apply link points at a stored Greenhouse job shows as one job with two postings. The share of LinkedIn postings with such a link is measured and recorded. |
| M6 | Schedules | Search and feed schedules run. With a low test ceiling, the next scheduled run is refused and the page shows why. Changing a schedule while Temporal is stopped is repaired when the API starts. |
| M7 | AI | In the chat and through MCP, "which of my searches has more postings or pays better" returns counts per search and source, "at least N" for capped runs, and pay per currency with coverage. |

Status per milestone (2026-11-22, live on this machine, outside Compose):

*   **M1:** built. `ping` answers over HTTP, the CLI and MCP; a Bright Data fixture is recorded under `fixtures/`. `docker compose up` not run end to end here (Apple's container tool).
*   **M2:** built and live. LinkedIn runs through `linkedin.brightdata` billed exactly their cap (50 of 50); a repeat run of the same search created no new postings. Bright Data's undocumented in-between status `closing` is read as still running.
*   **M3:** built; every tab checked in a browser. The LinkedIn comparison of D35 is not measured.
*   **M4:** built and live: Himalayas, Remotive, RemoteOK, We Work Remotely, Jobicy, Greenhouse (211 boards), Lever (31) and Ashby (124) synced. A sync cut short by a worker restart resumes from its last heartbeat.
*   **M5:** exact-link merging built; `linkedin.apify` and `wellfound.apify` built but not loaded (no `APIFY_TOKEN`). The link rate is 0% on Bright Data data, which has no apply links (PLAN.md).
*   **M6:** search and feed schedules are created in Temporal; feed schedules are spread over the interval. No monthly ceiling is set (the user's call), so the refusal check is covered by tests only.
*   **M7:** the stats operations and the read-only SQL tool answer over the API and the CLI, and MCP offers the same operations; the chat is tested only with the AI SDK's mock model (no `ANTHROPIC_API_KEY`).

### Environment variables

| Variable | Read by | Needed from | Default |
| --- | --- | --- | --- |
| `POSTGRES_PASSWORD`, `EXPORTER_READONLY_PASSWORD` | Compose, from `.env` or the shell (Postgres, `migrate`) | M1 | none; Compose stops without them. URL-safe characters only, because they go inside connection addresses |
| `DATABASE_URL`, `DATABASE_READONLY_URL` | migrate in M1; api and worker from M2 | M1 | built by Compose from the two passwords; `.env.op` has the host addresses for `bun run migrate`. `migrate` creates the read-only role named in `DATABASE_READONLY_URL` with its password |
| `TEMPORAL_ADDRESS` | api, worker | M1 | none; required. Compose sets `temporal:7233` |
| `API_PORT` | api | M1 | 4400 |
| `API_HOST` | api | M1 | `127.0.0.1`; the API's Dockerfile sets `0.0.0.0` |
| `ANTHROPIC_API_KEY`, `CHAT_MODEL` | api, only when `/chat` is called | M1 (chat check) | none; model name set |
| `BRIGHTDATA_API_TOKEN` | the plugin, through `ctx.env`: `record-fixture` in M1; worker from M2 | M1 | none. Compose does not pass it to the worker in M1 |
| `DEFAULT_RECORD_CAP`, `DEFAULT_MAX_AGE_DAYS` | api | M2 | set after M1; 5 |
| `APP_TIMEZONE` | api | M2 | `America/Sao_Paulo` |
| `LINKEDIN_PRIMARY` | api | M2 | `linkedin.brightdata` |
| `FEED_SYNC_INTERVAL_HOURS` | api | M4 | 24 |
| `APIFY_TOKEN` | worker | M5 | none |
| `OPENROUTER_API_KEY` | worker | D70 (proposed) | none; Jev through OpenRouter for the classifier; without it the classifier uses its rules only |
| `EXPORTER_API_URL` | cli | M1 | `http://127.0.0.1:4400` |

Each process validates only the variables it reads. A missing required variable stops that process with a message naming it. A malformed database address is reported by variable name only, without its value.

### Files for milestones 1 to 3

#### Repository root

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `package.json` | Create | M1 | Bun workspaces for `apps/*` and `packages/*`, with shared versions in a catalog; scripts `typecheck` (every workspace, then `tsc -p scripts`), `lint`, `test` (each workspace's own runner, then `bun test ./scripts`), `migrate`. No `build` script: nothing is built. |
| `.nvmrc` | Create | M1 | The worker's Node version, 26.13.1. |
| `bun.lock` | Create (generated) | M1 | Locked dependency versions, including one Zod major version shared by oRPC, the MCP SDK and the AI SDK. |
| `tsconfig.base.json` | Create | M1 | Shared strict TypeScript settings. |
| `biome.json` | Create | M1 | Lint and format. In `packages/**` and `apps/worker/**` outside `http.ts`: bans `fetch`, HTTP-client imports, `child_process` and `worker_threads`. In the same folders: bans Bun-only APIs and imports of apps. It cannot catch `globalThis.fetch`; `access-rule.test.ts` does. |
| `compose.yaml` | Create | M1 | The only Compose file; there is no `docker/` folder (D59). Services `postgres` (`postgres:18`, `POSTGRES_DB=exporter`, no init script), `temporal` (Temporal's dev server, `temporalio/temporal:1.5.1`, SQLite in the git-ignored `.tmp/temporal`), `migrate` (one-shot, `restart: on-failure:3`), `api`, `worker`, with health checks and start order. Every published port bound to 127.0.0.1. Secrets come from `.env`, which Compose reads. Package scripts `db:up`, `db:down`, `db:wipe`, `up` and `down` call it. Not run end to end on this machine. |
| `.dockerignore` | Create | M1 | Keeps `node_modules`, fixtures and local data out of image builds. |
| `.gitignore` | Modify | M1 | Add build output, `fixtures/`, and local database volumes. |
| `README.md` | Modify | M1 | How to set the variables, start the stack, run `jobs ping`. Replaces "Status: boilerplate only". |
| `AGENTS.md` | Modify | M1 | The layout, built for M1 and proposed beyond it; the check commands; the exception to "use bun": dependencies are installed with Bun and everything runs on Bun, the worker included, with Node as its fallback (D58). |
| `.agents/plans/PLAN.md` | Modify | M1 | Record the milestone 1 findings as numbered decisions, and point the v1 sections at this document. |
| `docs/README.md` | Modify | M1 | Index entries for this design and the library notes. |
| `docs/notes/m1-library-notes.md` | Create | M1 | What the libraries do as used in M1, and the choices made while building it. |
| `scripts/record-fixture.ts` | Create | M1 | Runs on Bun. Makes one capped provider call through the plugin under test and saves the payload under `fixtures/`. `--cap` 1 to 50, required; `--max-age-days` 1 to 30; both checked again where the request is built. Prints the plugin, the request (`describeTrigger`) and the cap, and waits for a typed confirmation; it refuses to run without a terminal, which is friction, not a barrier. Writes a sidecar before triggering, keeps polling through unknown statuses and transient errors until a 30-minute deadline, and `--snapshot <id>` resumes a run without triggering. The only way to call a provider outside a search run or a feed sync. |
| `scripts/record-fixture.test.ts`, `scripts/tsconfig.json` | Create | M1 | The script's tests, run with `bun test` against a fake network behind the real plugin; its TypeScript settings. |
| `scripts/compare-links.ts` | Create | M3 | Reads a file of LinkedIn job links, takes the job ID from each, and reports how many are stored for a given search, and which are missing. |
| `fixtures/README.md` | Create | M1 | States that fixtures are recorded provider payloads of real postings, are not committed, and are recorded only when the user asks. |

#### `packages/contract`

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `packages/contract/package.json` | Create | M1 | Depends on Zod and oRPC's contract package only. Exports `.` and `./workflows`. |
| `packages/contract/tsconfig.json` | Create | M1 | Extends the base. |
| `packages/contract/src/index.ts` | Create | M1 | The contract: `ping` in M1; `searches.*`, `runs.*`, `budget.get` in M2; `postings.*`, `plugins.list` in M3. Each with input (`NoInput` when none), output and effect, as in the Operations table. Also the `read`, `write` and `costly` builders. |
| `packages/contract/src/effect.ts` | Create | M1 | The effect label, the "started by" values and the header name. |
| `packages/contract/src/procedures.ts` | Create | M1 | `listProcedures` (every procedure in a contract, in order) and `effectOf`. The API, the MCP endpoint, the chat and the CLI walk the contract with it. |
| `packages/contract/src/workflows.ts` | Create | M1 | Names shared by the API and the worker: `TASK_QUEUE`, `WORKFLOWS`, `PingWorkflowResult`. Plain values and types only, so workflow files can import it inside Temporal's sandbox. |
| `packages/contract/src/contract.test.ts` | Create | M1 | Every procedure has an effect label; every input converts to a JSON Schema object and every output to JSON Schema; no two procedures share a name. |

#### `packages/store`

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `packages/store/package.json` | Create | M1 | Depends on Drizzle, its migration tool and the Postgres driver; on the three feature packages from M2, when they have tables. |
| `packages/store/tsconfig.json` | Create | M1 | Extends the base. |
| `packages/store/drizzle.config.ts` | Create | M1 | Points the migration tool at the feature packages' tables. Empty `schema` in M1; each table file is added in M2. |
| `packages/store/src/index.ts` | Create | M1 | Opens the read-write connection (`DATABASE_URL`) and the read-only one (`DATABASE_READONLY_URL`). Nothing connects at import. |
| `packages/store/src/env.ts` | Create | M1 | Reads and checks a database address; a bad one is reported by variable name, without the value, which holds a password. |
| `packages/store/src/env.test.ts` | Create | M1 | A malformed or missing address is reported by name, and the password appears nowhere in the error. |
| `packages/store/src/migrate.ts` | Create | M1 | Applies pending migrations; run by the `migrate` service. Then creates or updates the read-only role from `DATABASE_READONLY_URL` (password quoted by the server with `format('%L')`; no inheritance, no create rights, read-only transactions by default; CONNECT on its database taken from PUBLIC and given to the role) (D59), and sets the read-only role's rights to exactly a list of tables and columns (`READONLY_GRANTS`), leaving out `postings.description` and `posting_origins.payload`. The list is empty in M1. |
| `packages/store/src/views.ts` | Create | D72 | The SQL of the `postings`, `visible_classifications` and `visible_jobs` views, for test databases; migration 0010 holds the same SQL. |
| `packages/store/drizzle/**` | Create (generated) | M1–M3 | Migrations with their journal and snapshots. Each is read by whoever generates it before it is applied. M1 has an empty journal and no migrations. |

#### `packages/filters` (was `packages/searches`), `packages/postings`, `packages/runs`

Each has a `package.json`, a `tsconfig.json`, and a `src/index.ts` that exports its public functions and tables. Files that Temporal workflows import are kept free of database and configuration imports.

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `packages/runs/src/tables.ts` | Create | M2 | The `runs` and `plugins` tables. |
| `packages/runs/src/admit.ts` | Create | M2 | The admit step: in one transaction, sum the month's usage, refuse or insert the run. Reads the ceiling from `run_budget` in the same transaction; takes the time zone and connection as arguments. |
| `packages/runs/src/admit.test.ts` | Create | M2 | Cases: under the ceiling; exactly at it; an unfinished run holding its cap; an `unknown` run counting at its cap; a new month; two admissions at once, of which one is refused; a duplicate unfinished run for the same search and plugin; no ceiling set. |
| `packages/filters/src/tables.ts` | Create | M2 | The `filters`, `filter_postings` and `filter_dismissals` tables (`searches` and `search_postings` until D72). |
| `packages/filters/src/link.ts` | Create | M2 | The linking rules (workplace and title since D72), `writeLinks` and `removePostings`. |
| `packages/filters/src/link.test.ts` | Create | M2 | Cases: older than the maximum age; no date; remote `only` with each workplace label; remote `any`; location never dropping; title words in another order; a title word missing. |
| `packages/postings/src/tables.ts` | Create | M2 | The `raw_postings`, `posting_origins` and `jobs` tables, and the `postings` view for typed queries (D72). |
| `packages/postings/src/shape.ts` | Create | M2 | The Zod posting shape every plugin's `normalize` returns. |
| `packages/postings/src/store.ts` | Create | M2 | Writes origins with their content hash; upserts postings; creates one job per new posting. Safe to repeat. |
| `packages/postings/src/store.test.ts` | Create | M2 | Cases: the same record twice adds nothing; a changed payload adds one origin row; a record with no ID is kept as an origin and counted invalid; a new posting gets a job. |
| `packages/postings/src/retention.ts` | Create | D72 | The TTL setting (`raw_retention`), the keep flag, `expirePostings` (expiry in place, one transaction per batch, a caller step in the same transaction), `expirable` (the sweep's rule), `sweepExpired`, `countPastTtl`. |
| `packages/postings/src/retention.test.ts` | Create | D72 | TTL range; keep; the sweep's four conditions one by one; what expiring removes and keeps; a failing step rolls the expiry back; a row that returns keeps its ID and is not new. |
| `packages/postings/src/readers/date.ts` | Create | M2 | The date reader. |
| `packages/postings/src/readers/workplace.ts` | Create | M2 | The workplace reader. |
| `packages/postings/src/readers/pay.ts` | Create | M2 | The pay reader. |
| `packages/postings/src/readers/text.ts` | Create | M2 | Turns HTML into plain text. |
| `packages/postings/src/readers/readers.test.ts` | Create | M2 | Cases, from the recorded fixture and written by hand: an ISO date; an epoch; "3 hours ago"; "Remote", "Hybrid", "São Paulo, Brazil", "Remoto"; "$170k - $200k"; an hourly rate; a monthly amount in BRL; text with no numbers; HTML with entities, a script tag and an image. |

#### `packages/sources`

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `packages/sources/package.json` | Create | M1 | No dependencies in M1: the posting shape is a type parameter of the plugin contract. From M2, Zod and `packages/postings` for the posting shape. |
| `packages/sources/tsconfig.json` | Create | M1 | Extends the base. |
| `packages/sources/src/index.ts` | Create | M1 | The plugin list. Loads each plugin on its own, checks its shape, and returns load errors beside the loaded plugins. |
| `packages/sources/src/index.test.ts`, `src/test-plugins/*` | Create | M1 | The real list loads with no errors; a plugin that throws on load, or has the wrong shape, becomes a load error and the others still load. |
| `packages/sources/src/contract.ts` | Create | M1 | The two plugin kinds, `normalize`, `describeTrigger`, the `ctx` argument, and what each plugin declares (`requiredEnv` included). |
| `packages/sources/src/http.ts` | Create | M1 | `providerFetch` and `feedFetch`, with their allow-lists. `feedFetch` (direct since D57) refuses every LinkedIn host. |
| `packages/sources/src/http.test.ts` | Create | M1 | A provider host is allowed; a job-site host is refused by `providerFetch`; a redirect is not followed; `feedFetch` refuses LinkedIn, a target outside the feed list, anything but GET and an answer over the size cap. |
| `packages/sources/src/access-rule.test.ts` | Create | M1 | The access rule's real enforcement: reads every non-test source file in `packages/*/src` and `apps/worker/src` and fails on `fetch(`, `globalThis.fetch`, network modules, `child_process`, `createRequire` or a computed `import(...)` outside `http.ts`. |
| `packages/sources/src/providers/brightdata.ts` | Create | M1 | Trigger, poll and download against Bright Data's HTTP API, each request with a 60-second timeout and the token removed from errors. Written against its public documentation and corrected by the milestone 1 fetch. |
| `packages/sources/src/providers/brightdata.test.ts` | Create | M1 | Against a fake network: the documented requests, error answers, unknown statuses, the empty snapshot, timeouts, and that the token never appears in an error. |
| `packages/sources/src/linkedin.brightdata.ts` | Create | M1 | The search plugin. M1 has enough to record a fixture; M2 completes `normalize`, including the job ID from the URL. |
| `packages/sources/src/linkedin.brightdata.test.ts` | Create | M1, then M2 | M1: how a search becomes the dataset's input (`location`, `time_range`, `remote`, the cap), and that nothing is sent without the token. M2: `normalize` over every record of the fixture; a record with no ID in field or URL is rejected. |

#### `apps/worker` (Node)

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `apps/worker/package.json` | Create | M1 | `start` is `bun src/worker.ts` (D58); `node src/worker.ts` also works, with Node's type stripping. `test` is `bunx --bun vitest run`. No build step and no bundle. |
| `apps/worker/tsconfig.json` | Create | M1 | Extends the base. |
| `apps/worker/vitest.config.ts` | Create | M1 | Vitest (run on Bun) with separate processes, which Temporal's native part needs, one test file at a time. |
| `apps/worker/Dockerfile` | Create | M1 | Built from the repository root, one stage on `oven/bun:1.4.4-debian` (Debian, because Temporal's native module has no musl build); runs `bun src/worker.ts` as user `bun`. No compile step. |
| `apps/worker/src/config.ts` | Create | M1 | Validates the worker's variables: `TEMPORAL_ADDRESS` only in M1. |
| `apps/worker/src/config.test.ts` | Create | M1 | A missing or empty `TEMPORAL_ADDRESS` is reported by name. |
| `apps/worker/src/worker.ts` | Create | M1, M2 | M1: starts the worker on the shared task queue (`exporter`). M2: writes the plugin list and load errors to the `plugins` table before polling. |
| `apps/worker/src/workflows/index.ts` | Create | M1 | Exports every workflow. Workflow files import only Temporal's workflow package, `@exporter/contract/workflows` and types. |
| `apps/worker/src/workflows/ping.ts` | Create | M1 | `pingWorkflow`: returns `{ reply: "pong", worker }`, where `worker` comes from an activity, showing the API can start work on the worker. |
| `apps/worker/src/workflows/ping.test.ts` | Create | M1 | In Temporal's local test environment: every name in `WORKFLOWS` is registered, and `ping` started by its shared name and task queue returns the expected result on Bun. |
| `apps/worker/src/workflows/searchRun.ts` | Create | M2 | Steps 1 to 6 of a search run. The trigger activity has one attempt; polling sleeps 15 seconds between tries and gives up after 30 minutes; other activities retry three times. |
| `apps/worker/src/activities/index.ts` | Create | M1 | Exports every activity. M1 has one, `describeWorker`, used by `ping`. |
| `apps/worker/src/activities/provider.ts` | Create | M2 | `trigger`, `poll` and `download`. `trigger` saves the provider run ID before returning. `download` writes origins and returns counts. |
| `apps/worker/src/activities/postings.ts` | Create | M2 | Normalise and store; link to the search; finish the run. |
| `apps/worker/src/workflows/searchRun.test.ts` | Create | M2 | In Temporal's test environment: a failed download retried twice stores each record once; a failed trigger is not retried and the run ends `unknown`; polling past the deadline ends `failed`; a provider returning the cap sets `cap_hit`. |

#### `apps/api` (Bun)

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `apps/api/package.json` | Create | M1 | Bun package. |
| `apps/api/tsconfig.json` | Create | M1 | Extends the base. |
| `apps/api/Dockerfile` | Create, then Modify | M1, M3 | M1: the API alone, on `oven/bun:1.4.4-debian`, with `API_HOST=0.0.0.0`; also the image of the `migrate` service. M3: also builds `apps/web` and copies its output. |
| `apps/api/src/config.ts` | Create | M1 | Validates the API's variables: `TEMPORAL_ADDRESS` (required), `API_PORT` and `API_HOST` at start; `ANTHROPIC_API_KEY` and `CHAT_MODEL` only when `/chat` is called. |
| `apps/api/src/app.ts` | Create | M1 | The whole API as one `fetch` function, with its dependencies passed in: the Host and Origin check, the oRPC handlers under `/api`, the OpenAPI file, the chat route, `/mcp`. Tests call it directly. |
| `apps/api/src/server.ts` | Create | M1 | Reads the config and serves the app with `Bun.serve` on `API_HOST:API_PORT` (default `127.0.0.1:4400`); stops gracefully on SIGINT and SIGTERM. Serves static files from M3. |
| `apps/api/src/errors.ts` | Create | M1 | Builds every error response outside oRPC in oRPC's shape, `{ code, status, message }`. |
| `apps/api/src/origin.ts` | Create | M1 | The Host, Origin and `Sec-Fetch-Site` check. |
| `apps/api/src/origin.test.ts` | Create | M1 | No Origin is accepted; the app's own origin is accepted; another origin is refused; a wrong Host is refused; a `Sec-Fetch-Site` of `cross-site` or `same-site` is refused. |
| `apps/api/src/startedBy.ts` | Create | M1 | Reads the request header: only `page` is taken, anything else is `cli`. Chat and MCP set their own values. |
| `apps/api/src/startedBy.test.ts` | Create | M1 | `page` and `cli` are read; `chat`, `mcp`, `schedule` and other values in the header are recorded as `cli`. |
| `apps/api/src/router/base.ts` | Create | M1 | The contract's implementer and the effect gate: a `costly` procedure runs only when the injected `admit` admits it. The M1 default refuses every costly call. |
| `apps/api/src/router/index.ts` | Create | M1 | Implements the contract behind the effect gate; lists every implemented procedure for MCP and chat, failing at start on a gap. |
| `apps/api/src/router/ping.ts` | Create | M1 | Starts the ping workflow and returns its reply: 502 for a wrong-shaped worker answer, 503 for no answer. |
| `apps/api/src/router/searches.ts` | Create | M2 | The `searches.*` operations. `run` calls the admit step and starts workflows. |
| `apps/api/src/router/runs.ts` | Create | M2 | `runs.list`, `runs.get`, `budget.get`. |
| `apps/api/src/router/postings.ts` | Create | M3 | `postings.list` and `postings.get`, `plugins.list`. |
| `apps/api/src/router/retention.ts` | Create | D72 | `retention.get`, `retention.update`, `retention.sweep`: composes the sweep (`@exporter/postings`) with each source's latest successful fetch (`runs`) and the filter links deleted in the same transaction (`filter_postings`). |
| `apps/api/src/router/retention.test.ts` | Create | D72 | TTL read and changed (attended only); the sweep refused for chat and MCP and allowed for the schedule; its four conditions through runs; what an expired posting loses and keeps; one that returns; `postings.keep` and its list filter; `sources.list` counts.expiring. |
| `apps/api/src/temporal.ts` | Create | M1 | The Temporal client. Connects on the first call, so the API starts without Temporal; the whole ping call has a 10-second deadline. Uses the shared names from `@exporter/contract/workflows`. |
| `apps/api/src/temporal.test.ts` | Create | M1 | A ping to a server that never answers fails at its deadline. |
| `apps/api/src/mcp.ts` | Create | M1 | The MCP endpoint: one tool per contract procedure, registered by hand with the official MCP SDK. Stateless; POST only. |
| `apps/api/src/chat.ts` | Create | M1 | The chat route, with tools from the contract and an 8-step limit. |
| `apps/api/src/static.ts` | Create | M3 | Serves the built page. |
| `apps/api/src/router/router.test.ts` | Create | M1–M3 | M1, with a fake Temporal and the AI SDK's mock model: `ping` succeeds, fails with 503 and with 502; every contract procedure is reachable as an HTTP route, in the OpenAPI file, as an MCP tool and as a chat tool; the error shape; the effect gate refuses a costly procedure over HTTP, MCP and chat by default; no `write` or `costly` procedure uses GET; the check covers every route; each MCP request's server is closed. From M2, against a test database: each operation's success and its main failure. |

#### `apps/cli` (Bun)

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `apps/cli/package.json` | Create | M1 | Declares the `jobs` command (`src/main.ts`, run with Bun). Installing it on the host with `bun link` is not yet verified; `bun apps/cli/src/main.ts` works. |
| `apps/cli/tsconfig.json` | Create | M1 | Extends the base. |
| `apps/cli/src/main.ts` | Create | M1 | One command per contract procedure, flags from its input shape, `--json` for raw output and a table otherwise. Sends the "started by" header. 30-second limit per call; exit codes 0, 1 (the API failed or was unreachable) and 2 (bad usage). |
| `apps/cli/src/main.test.ts` | Create | M1 | A numeric flag becomes a number; a missing required flag is reported by name; a stopped API prints the address it could not reach and exits with an error code. |

#### `apps/web` (React with Vite)

| File | Action | M | What and why |
| --- | --- | --- | --- |
| `apps/web/package.json` | Create | M3 | Vite project. |
| `apps/web/tsconfig.json` | Create | M3 | Extends the base. |
| `apps/web/vite.config.ts` | Create | M3 | Builds to static files; in development, forwards `/api` to the API. |
| `apps/web/index.html` | Create | M3 | The page shell. |
| `apps/web/src/main.tsx` | Create | M3 | Entry point and routes. |
| `apps/web/src/client.ts` | Create | M3 | oRPC's typed client from the contract. |
| `apps/web/src/styles.css` | Create | M3 | The one stylesheet. |
| `apps/web/src/pages/Searches.tsx` | Create | M3 | Create, edit and run searches for all sources or one. |
| `apps/web/src/pages/Postings.tsx` | Create | M3 | The filterable list, each row with its source link. |
| `apps/web/src/pages/PostingDetail.tsx` | Create | M3 | One posting as plain text, with pay, links, and the plugin and run that fetched it. |
| `apps/web/src/pages/Runs.tsx` | Create | M3 | Run history with status, counts and cap hits; the month's usage from `budget.get`; plugin status. |
| `apps/web/src/components/RunStatus.tsx` | Create | M3 | Status of unfinished runs, refreshed every 5 seconds from `runs.list`. |

### Files for milestones 4 to 7

Listed so the shape is visible. Their contents are specified in a follow-up plan once the milestone 1 and milestone 4 findings are recorded.

| File | Action | M | What it is |
| --- | --- | --- | --- |
| `packages/sources/src/himalayas.api.ts`, `remotive.api.ts`, `remoteok.api.ts`, `weworkremotely.rss.ts`, `jobicy.api.ts` | Create | M4 | The five feed plugins, each with its test over a recorded fixture. We Work Remotely needs an XML parser and an XML fixture. |
| `packages/sources/src/{greenhouse,lever,ashby}.api.ts` | Create | M4 | The Greenhouse, Lever and Ashby feed plugins, each with its `*.api.boards.ts` list. |
| `apps/worker/src/workflows/feedSync.ts` | Create | M4 | The feed sync workflow. |
| `apps/api/src/router/feeds.ts` | Create | M4 | `feeds.sync`, and the local linking that `filters.run` does for feed sources. |
| `packages/sources/src/providers/apify.ts`, `linkedin.apify.ts` | Create | M5 | Apify's HTTP API through `providerFetch`, and the second LinkedIn plugin. |
| `packages/sources/src/wellfound.apify.ts` | Create | M5 | The Wellfound search plugin, with its test over a recorded fixture. |
| `packages/postings/src/merge.ts` | Create | M5 | Exact-link merging of jobs. |
| `scripts/link-rate.ts` | Create | M5 | Reports the share of stored LinkedIn postings whose apply link matches a known pattern. |
| `apps/api/src/schedules.ts` | Create | M6 | Rewrites Temporal Schedules from the `searches` table and the feed interval, on change and at start. |
| `apps/api/src/router/stats.ts`, `sql.ts` | Create | M7 | `stats.byFilter` and `sql.query`. |
| `apps/web/src/components/Chat.tsx` | Create | M7 | The chat panel. |
| `.agents/skills/job-search/SKILL.md` | Modify | M7 | How an agent uses the MCP tools and the CLI, with the access rule. |
| `packages/classify/` | Create | D70 | The classifier: rules, Jev, `posting_classifications`, `classifyAndSave`. |
| `apps/worker/src/activities/classify.ts`, `workflows/classify.ts` | Create | D70 | Classifying stored postings, and the sweep. |
| `packages/store/drizzle/0005_classifications.sql`, `0006_classification_posting_key.sql` | Create | D70 | The table and its key to `postings`. |

### Verification Plan

*   **Compilation/Build**: `bun install`; `bun run typecheck`, which also runs `tsc --noEmit -p scripts`; `docker compose build` (not yet run on this machine). There is no build script: the API, the worker and scripts run on Bun, all from their TypeScript sources.
*   **Unit Tests**: `bun run test`, which runs Vitest on Node in `packages/*` and on Bun in `apps/worker`, `bun test` in `apps/api` and `apps/cli`, and `bun test ./scripts`. Tests that need provider data read it from `fixtures/`; no test calls a provider or a model. The worker's test starts a local Temporal test server.
*   **Static Analysis & Linting**: `bun run lint` (`biome check .`).
*   **Test Coverage Requirement**: every case listed in the file tables above has a test. No overall percentage is set.
*   **E2E/Integration**: the "done when" column of each milestone, run by hand against the Compose stack. For M1 this has been done only outside containers (see the M1 status under Milestones).
*   **Live fetches**: only through `scripts/record-fixture.ts`, a search run or a feed sync, and only when the user asks.
