# Job exporter: plan

One app for the whole job search: find fresh job postings from many places, store them locally where both a person and an AI can search them, and apply from one page with a profile that pre-fills each form.

This is the single plan. It merges the first job-exporter design with the decisions from the brainstorm of 2026-11-21. Background (sources tested, projects reviewed, field names per source) is in `RESEARCH.md` next to this file.

Status: plan only. Nothing here is built. A stopgap fetcher exists today, `docs/legacy/job-searching-skill/scripts/sync.py` (Python, DuckDB); it is not v1 and the app replaces it.

Decisions are numbered **D1, D2, ...** so they can be referred to. Items marked *proposed* are suggestions that have not been agreed.

## What it is for

Yuri wants to see which of the many roles his skills fit are the most available and best paid, tune his CV for them, and then apply with less repeated typing. SRE is the current title but may not be the best target, so nothing is tied to one role.

## Rules

- **No LinkedIn access from this machine or this IP address.** LinkedIn is reached only through an outside provider that fetches on its own infrastructure: Bright Data or Apify. This covers every agent tool: browsers, browser automation, the dev Chrome, the LinkedIn MCP and plain HTTP requests. There is no exception for "light" or "one-off" use.
- **Other job sites may be fetched from this machine.** Public job boards and ATS APIs (Himalayas, Remotive, RemoteOK, We Work Remotely, Jobicy, Greenhouse, ...) are fetched directly by the app, no proxy needed. Only fetch what is needed, respect each site's rate limits, and keep the LinkedIn rule above absolute. (Changed by Yuri on 2026-11-21, D57.)
- The app enforces this in code, not only by convention: all outbound requests go through one module (`packages/sources/src/http.ts`). `providerFetch` sends only to provider hosts; `feedFetch` sends GETs only to listed feed hosts and refuses every LinkedIn host.
- The app drafts; Yuri approves. Nothing is submitted or sent on his behalf without an explicit step by him.
- Secrets (provider tokens, Google access) come from the environment, never from a file in the vault.

## Versions

- **D18.** The app is built in small versions, each usable on its own.
- **D19.** v1 is job search: pass a role, find job offers, save them locally.

The ladder after v1 is *proposed*; a milestone session will settle each version's exact scope.

| Version | Usable result | Decisions it covers |
| --- | --- | --- |
| v1 | Saved searches that fetch fresh postings from plugins into a local database. An admin page with a filterable list and an AI chat. Same operations through MCP, API and CLI. | D1, D2, D19 to D56 |
| v2 | Profile: a YAML of modules with defaults, editable in an admin page as overrides. | D3, D8 to D15 |
| v3 | Apply page: the posting beside the form's fields as modules, pre-filled from the profile. | D6 |
| v4 | CV adapter and cover-letter generator, with a Generate button and version history. | D5, D7 |
| v5 | Application tracker. | D4 |
| Later | Email threads attached to applications, and a calendar. | D16, D17 |

### v1 decisions (2026-11-21)

Agreed by Yuri after an independent review of the v1 concept. The review reports were deleted on 2026-11-21; the decisions are recorded here and in `docs/designs/exporter-v1.md`.

- **D27.** A search is saved: a name, one title, a location and a remote option. It runs on demand or on a schedule. (Amends D19. Alternative titles per search are not in v1.)
- **D28.** The maximum posting age and the schedule are configurable. The default age is 5 days. (Amends D21.)
- **D29.** Two kinds of plugin. A **search** plugin takes a query and runs live (LinkedIn). A **feed** plugin syncs everything on the schedule into the local database, and searching it is a local query (Greenhouse, remote job boards).
- **D30.** The Greenhouse route is chosen by trying three and picking by result: a list of companies fetched through a proxy, an Apify actor, and the published ats-scrapers dataset.
- **D31.** Cost limits: a record cap per search, plus a monthly ceiling that pauses the schedule when reached.
- **D32.** The AI, through the chat and through MCP, may start paid searches freely within those limits. No click is required.
- **D33.** The admin page has an AI chat built on the Vercel AI SDK. Its tools come from the same operation definitions. (Amends D2, D23 and D24.)
- **D34.** v1 removes four kinds of repeat: the same posting seen again in a later run; the same posting returned by two searches; the same LinkedIn posting fetched through two providers; and the same job listed on two sources, such as LinkedIn and Greenhouse.
- **D35.** The test for "v1 works": for one query sorted by most recent, Yuri copies the first 25 job links from LinkedIn in his own browser. The app passes if it holds at least 70% of them. He can search all sources or only LinkedIn from the admin, and ask the AI to analyse what was fetched.
- **D36.** Order of work: build the skeleton first and test providers along the way.
- **D37.** Not in v1: profile, apply page, CV and cover letters, tracker, email, calendar, Brazil or country eligibility, and breaking descriptions into requirements.

Proposed by the reviewers and confirmed by Yuri on 2026-11-21:

- **D38.** A posting is stored once, keyed by the source and the source's own posting ID. A job groups the postings that are the same job (D34), so a wrong match can be undone without losing data.
- **D39.** Provider filters are treated as hints. Age, location and remote are filtered locally after every fetch.
- **D40.** A scheduled run fetches only postings since the last successful run, plus a margin. The full age window applies to a first run.
- **D41.** v1 labels each posting remote, hybrid, on-site or unknown, and reads pay into a yearly range when given. AI answers about pay state how many postings had pay.
- **D42.** Each run records whether it hit the cap, the provider's run ID, records billed, an estimated cost, and counts of postings fetched, kept and dropped.
- **D43.** A paid fetch is three steps: trigger, poll, download. The trigger is never retried automatically, missed schedules are skipped, and the download writes to Postgres instead of passing data through Temporal.
- **D44.** A long search is three operations: start, status and list. The page shows stored matches at once and adds new ones as runs finish.
- **D45.** The Temporal worker runs on Node in its own container (see "Processes"). (Replaced by D58.)

Decided during the design draft and its review (2026-11-21). The v1 design is `docs/designs/exporter-v1.md`; where it and the sections below differ, the design is current.

- **D46.** Operations are oRPC procedures, using oRPC's own packages for the HTTP API, the chat tools and the MCP tools. (Replaces the "our own small registry" proposal under D24.)
- **D47.** The admin page is React with Vite, built to static files and served by the API.
- **D48.** The in-page chat uses Vercel AI SDK tools made from the procedures; MCP is for outside agents. Both come from the same definitions.
- **D49.** The command-line tool is a thin client of the HTTP API.
- **D50.** Drizzle, with its migration tool, talks to Postgres.
- **D51.** The same job on two sources is merged in v1 only when one posting links to the other. The share of postings with such a link is measured before a confirmation page for other possible repeats is built. (Amends D34.)
- **D52.** v1 syncs five remote job boards: Himalayas, Remotive, RemoteOK, We Work Remotely and Jobicy.
- **D53.** The monthly ceiling is counted in billed records and read from the environment. No operation, page or tool can change it. (Refines D31; closes the gap D32 left, where the AI could raise its own limit.)
- **D54.** One capped Bright Data fetch is part of milestone 1, beside the skeleton. (Amends D36.)
- **D55.** Both LinkedIn providers, Bright Data and Apify, are in v1. One is the primary; the other runs when named.
- **D56.** Wellfound is a v1 source, as a search plugin `wellfound.apify` (an Apify actor), built in milestone 5 with the Apify provider. Wellfound has no public API and its pages sit behind a bot check, so it cannot be fetched through the proxy. The actor is chosen when the Apify account exists. (Added 2026-11-21.)
- **D57.** Only LinkedIn is restricted: it is reached only through Bright Data or Apify (D55). The other sources (the five job boards of D52, Greenhouse) are fetched directly from this machine, with no proxy. Wellfound stays on Apify (D56) because of its bot check. (Supersedes the proxy route of D22, D30 and the old access rule. Added 2026-11-21.)
- **D59 (proposed, not agreed).** A costly API call counts as attended (`page` or `cli`) only with a per-start token. The API makes a random token at start, puts it in the served `index.html` as a meta tag and in a 0600 file the CLI reads; the page and the CLI send it in a header. A costly call without it counts as unattended, so a plugin without an enforced record limit is refused. Today any local process that POSTs to `/api` without an Origin is recorded as `cli`. Residual risk: a program that can read local files can read the token. (From review finding B2. Added 2026-11-21.)
- **D58.** The Temporal worker runs on Bun (`bun src/worker.ts`) in its own container, on `oven/bun:1.4.4-debian`. Node is the fallback: packages and the worker use no Bun-only features, so `node src/worker.ts` still works. Stack traces of a stuck workflow (the Temporal UI's stack-trace query) and source-mapped workflow stacks need Node. (Replaces D45. Added 2026-11-21.)
- **D59.** Compose runs Temporal's dev server (`temporalio/temporal:1.5.1`, SQLite, built-in UI) instead of a full Temporal server on Postgres; there is no `docker/` folder, only the root `compose.yaml`; the read-only role is created by the migration (`packages/store/src/migrate.ts`). The dev server's UI cannot be made read-only. (Asked by Yuri. Added 2026-11-21.)
- *Proposed (after D57):* the five feed plugins are named for how they are read, not for the proxy: `himalayas.api`, `remotive.api`, `remoteok.api`, `weworkremotely.rss`, `jobicy.api` (they were `*.proxy`). A `plugins` row left under an old name is marked not loaded at start. Feed plugins declare `enforcesRecordLimit: "free"`, a new value meaning nothing is billed, so a feed sync is neither refused nor counted by the monthly ceiling. Their requests are still bounded by `maxRequests`, a 60-second timeout and a 25 MB answer cap.
- *Proposed (feed sync, M4):* `feeds.sync` stays `costly` (it fetches) but carries `billsRecords: false` in its contract metadata, so the API's budget gate does not refuse it, even with no ceiling set. Its run is `kind: feed_sync`, no search, holding a cap of 0, and is admitted through the same admit step, which refuses a second sync of a plugin while one is unfinished. The workflow ID is the run ID, as for search runs. The sync activity runs once with no automatic retry, so `maxRequests` bounds the requests of one sync. A feed error part way keeps and links what was stored, and ends the run `failed`, so the next sync asks again from the last `ok` sync. At the end of a sync, every posting the sync received, not only the new ones, is checked against every enabled search (writing a link is safe to repeat). The design's rule that a plugin not declaring `yes` runs only from the page or the CLI is enforced in the worker; `free` counts as `yes`. `FEED_MAX_AGE_DAYS` is read by the worker only. Feed schedules (`FEED_SYNC_INTERVAL_HOURS`) wait for M6, and exact-link merging for M5, as the design's file list says.
- **D60 (proposed, not agreed).** Review findings D1, B4, B6, S1, S2, D3 and A2 (`review-m2-m4`), as built on 2026-11-21:
  - One stored record never fails a run: `storeRecords` strips U+0000 and lone surrogates from the payload and the posting (Postgres refuses both), nulls `payMin`/`payMax` when either is above the int4 maximum (a parsing mistake, not a salary), and catches each record's transaction; a refused record is kept as an origin with no posting and counted invalid.
  - `runs.abandon` (write, page and CLI only) marks a stuck `running` run `unknown`, so its search can run again; the run keeps counting at its cap. `finishRun` lets an `unknown` run take a final `ok`/`failed` outcome that carries a provider run ID, so a workflow that was still alive (after an abandon or a start that timed out) records its real counts.
  - The `attendedOnly` meta flag marks operations only a person may call (`searches.delete`, `runs.abandon`). They are left out of the chat and MCP tool lists and refused from them by the effect gate.
  - The Vite dev proxy refuses a request whose `Sec-Fetch-Site` is cross-site or whose Origin is not the dev server's own (403), before it strips those headers.
  - `APP_TIMEZONE` must be `UTC` or an IANA region name (no raw offsets, no `Etc/…`); the API also checks it against `pg_timezone_names` at startup.
  - The Biome ban on `fetch` and HTTP client libraries also covers `scripts/` and `apps/api/`.

### v1 milestones (superseded: see the milestones in `docs/designs/exporter-v1.md`)

1. **Skeleton.** Docker Compose with Postgres and Temporal. One operation defined once and reachable through API, CLI, MCP and a chat tool. *Check: `jobs ping` works from all four.*
2. **LinkedIn end to end.** `linkedin.brightdata`: save a search, run it, store postings. This is also the first test of Bright Data's own API (record limit, date filter, price, LinkedIn job IDs). *Check: the run respects the cap, a second run adds nothing twice, and killing the worker mid-run does not bill twice.*
3. **Admin list.** Start a search for all sources or one, see run status, filter the list. *Check: D35's LinkedIn comparison reaches 70%, or the gap is measured and explained.*
4. **Feed sources.** One remote job board, then Greenhouse by the route chosen in D30, synced on the schedule. *Check: searching "all sources" returns postings from each.*
5. **Repeats.** The four cases in D34. *Check: one LinkedIn posting fetched through two providers is stored once; a job on LinkedIn and Greenhouse shows as one job with two postings.*
6. **Schedule and limits.** Per-search schedule, cap and the monthly ceiling. *Check: reaching the ceiling pauses scheduled runs.*
7. **AI.** The chat in the page and MCP for outside agents, with a read-only SQL tool. *Check: "which of my searches has more postings or pays better" is answered with counts that say when a cap was hit and how many postings had pay.*

## Sources, providers and plugins

- **D20.** Sources are plugins: one file each. New ones are added the same way.
- **D21.** Freshness is a core goal: always the newest postings, as fresh as possible. Each plugin declares how fresh and how costly it is.
- **D22.** Two layers. A **source** is where jobs live (LinkedIn, Greenhouse, ...). A **provider** is how they are fetched (Bright Data, Apify, the stapply snapshot, a public API or feed through a proxy). One source can have several providers, each its own plugin.

Words used in this plan:

- **Source**: a place jobs live.
- **Provider**: a way to fetch.
- **Plugin**: code for one source through one provider, named `source.provider` (for example `linkedin.brightdata`, `linkedin.apify`, `greenhouse.stapply`).
- **Role**: what to look for. A name plus every title it goes by.
- **Run**: one execution of one plugin for one role, as a Temporal workflow.

### A plugin is one dropped file (*proposed* shape)

```ts
// plugins/linkedin.brightdata.ts
export default definePlugin({
  source: "linkedin",
  provider: "brightdata",
  freshness: "live",            // live | hours | daily
  cost: "per-record",           // free | per-record | per-run
  kind: "search",               // search = takes a keyword; feed = returns everything
  config: z.object({ datasetId: z.string(), limitPerSearch: z.number().default(10) }),

  // Step 1: get raw postings for one role title. No cleaning here.
  async *fetch(ctx, query) { /* trigger, wait, download; yield { externalId, url, payload } */ },

  // Step 2: map one raw payload to the common shape. Pure function, no network.
  normalize(raw) { return { title: raw.payload.job_title, company: raw.payload.company_name /* ... */ }; },
});
```

Every file in `plugins/` is loaded at start. A file that fails to load is reported and skipped; the others still run. Providers share small helpers (`brightdata`: trigger, poll, download; `apify`: run actor, read dataset).

### What exists

✓ tested, ○ seen to exist but not run, ? believed to exist and not checked, ✗ does not work. As of 2026-11-21.

| Source | Bright Data | Apify | stapply snapshot | Public API or feed (via proxy) |
| --- | --- | --- | --- | --- |
| LinkedIn | ✓ dataset | ? actors | – | – |
| Indeed | ✓ dataset (slow) | ? actors | – | – |
| Glassdoor | ○ dataset | ? actors | – | – |
| Greenhouse | ✓ page scrape, ✗ board API | ○ actors | ✓ | ✓ board API |
| Lever | – | ○ multi-ATS actors | ✓ | ○ postings API |
| Ashby | – | ○ multi-ATS actors | ✓ | ✓ posting API |
| Workable | – | ○ multi-ATS actors | ✓ | ○ hourly XML feed |
| Workday, SmartRecruiters | – | ? | ✓ | ? |
| Wellfound | – | ○ many actors | ✓ (about 5k rows) | ✗ bot check |
| Y Combinator | – | ? | ✓ | ? |
| Gupy (Brazil) | – | ? | ✓ | ? |
| Himalayas | – | ○ actor | – | ✓ API |
| RemoteOK | – | ? | ✓ | ✓ API |
| Remotive, Jobicy, Working Nomads | – | ? | – | ✓ APIs |
| We Work Remotely | – | ? | ✓ | ✓ RSS |
| Hacker News "Who is hiring" | – | ? | – | ✓ Algolia API |
| Google search | ✓ search engine | ? | – | – |
| Built In, Welcome to the Jungle | – | ? | ✓ | ? |

Freshness, roughly: live searches (Bright Data, Apify) are freshest, public feeds next, the stapply snapshot is about a day old and suits backfill. Yuri prefers fetching his own data over relying on someone's dataset, so stapply is one plugin among others, not the foundation.

### Roles

**Not in v1.** In v1 a saved search has one title (D27). Roles as groups of alternative titles are a later addition:

A role is not one title. It is a named group of alternative titles, any number of them:

```yaml
roles:
  - id: sre
    titles: ["site reliability engineer", "sre", "production engineer", "reliability engineer", "engenheiro de confiabilidade"]
    exclude: ["manager", "intern"]
  - id: platform
    titles: ["platform engineer", "infrastructure engineer", "devops engineer", "cloud engineer"]
  - id: ai-infra
    titles: ["ai infrastructure", "ml platform", "agent platform"]

criteria:
  workplace: [remote]
  seniority: [senior, staff, principal]
  posted_within_days: 5
  search_countries: [BR, US, CA, GB]     # used only by sources that force a country
```

- **Search plugins** run once per title in each enabled role, within the plugin's record cap. Criteria are passed where the provider supports them.
- **Feed plugins** return everything, and the roles decide which jobs are kept in full. A job that matches no role is stored as a one-line stub, so adding a role later can find it without a new download.
- Each kept job is linked to the roles it matched. Changing roles re-matches stored jobs.

## Architecture

- **D23.** v1 has a frontend and a backend, with an MCP server, an HTTP API and a CLI.
- **D24.** Each operation is defined once. The MCP tool, the CLI command and the API route are generated from that one definition, so there is no duplicated code.
- **D25.** TypeScript on Bun: one language for frontend and backend, a first-class MCP SDK, and Zod for D24. A Python scraper can still join later as a plugin run in a subprocess.
- **D26.** Default runtime is a Docker Compose stack with Temporal and Postgres. Searches are always asynchronous (trigger, wait, poll), so Temporal runs them as durable workflows.
- **D1.** Jobs are saved to a local database (Postgres, per D26).
- **D2.** AI can search it through an MCP server and through plain SQL: a read-only SQL tool plus a few named tools ("search roles", "get job").

### One definition, every interface (D24, D33)

*Proposed:* our own small registry. Each operation is a name, a Zod input schema and a handler:

```ts
export const listJobs = defineOp({
  name: "jobs.list",
  description: "List stored jobs, newest first",
  input: z.object({ role: z.string().optional(), text: z.string().optional(), limit: z.number().default(50) }),
  handler: (input, ctx) => ctx.db.jobs.list(input),
});
```

Thin adapters read the registry: one registers MCP tools, one builds CLI commands (`jobs list --search sre`), one mounts HTTP routes, and one exposes the same operations as chat tools. Reviewers suggested simpler wiring worth checking first: the chat as a client of the app's own MCP server, the CLI as a client of the HTTP API, and the frontend importing types directly instead of a generated client. Alternatives looked at: tRPC with `trpc-to-openapi` and `trpc-cli` (an MCP adapter is uncertain), OpenAPI-first with Hono and generated MCP and CLI, and oRPC. Their current maturity was not checked.

### Processes

| Process | Runs on | Does |
| --- | --- | --- |
| API, MCP server, CLI | Bun | The operations registry and its three adapters |
| Frontend | Bun | The pages |
| Temporal worker | Bun, own container (Node is the fallback, D58) | Runs search workflows and their activities (plugins) |
| Temporal server | container | Durable workflows, timers, retries |
| Postgres | container | App data, and Temporal's own store |

Why the worker is on Bun (D58): a spike on Bun 1.4.4 with `@temporalio/*` 1.25.0 ran workflows, activities and the test environment. Two things are lost on Bun: the stack-trace query for a stuck workflow and source-mapped workflow stacks; to debug a stuck workflow, run the worker on Node. Background, from when the worker was on Node (D45): the official Temporal TypeScript SDK added only *experimental* Bun support for workers in 1.15.0 (February 2026). The latest worker package (1.26.0) still lists Node as its only engine, "Full Bun Support" is an open request (temporalio/sdk-typescript#2273), and workers built with `bun build --compile` do not work (temporalio/sdk-typescript#2627). The Temporal client works from Bun.

### A search, step by step

One workflow per role and plugin. Each step is an activity, so a crash resumes where it stopped.

1. **Fetch**: the plugin yields raw postings. A Bright Data or Apify run is triggered, then the workflow sleeps and polls; nothing is held while it waits.
2. **Dump**: each raw payload is saved as it arrived, with a hash. Unchanged postings only get their last-seen time updated.
3. **Normalize**: the plugin maps the payload to the common shape, and the job is matched against roles.
4. **Enrich** (later, not v1 per D37): shared extractors break the description into requirements and metadata, each with the sentence it came from. v1 does only the remote label and pay reading from D41.
5. **Dedupe**: the same job from several plugins becomes one job with several origins.
6. **Store**: upsert. Jobs not seen for a while are marked closed.

Fetching and normalizing are separate on purpose: because the dump is kept, a better normalizer can be re-run over old data with no new requests and no new cost.

Temporal provides what the earlier design built by hand: retries with backoff, per-plugin concurrency limits (task queues), schedules for daily refreshes, and a view of what is running.

## Data model (v1)

Postgres. *Proposed*; names may change. This model was drawn before the v1 decisions and is larger than v1 needs. Not v1 (D37): the `requirements` table; the columns `countries_allowed`, `restriction_explicit`, `location_evidence`, `tz_min`, `tz_max`, `remote_scope`, `liveness`, `is_stub` and `extractor_version`; and `job_state`. Missing for v1: a saved-searches table (D27), the link from a posting to the search that found it, the posting key from D38, and the run fields from D42. The v1 design document carries the trimmed model.

```sql
-- Per-plugin settings (a plugin is one source through one provider)
CREATE TABLE plugin_configs (
  plugin_id     TEXT PRIMARY KEY,       -- "linkedin.brightdata", "greenhouse.stapply"
  config_json   JSONB NOT NULL,
  enabled       BOOLEAN NOT NULL DEFAULT true,
  record_limit  INTEGER                 -- cost cap per run for billed providers
);

CREATE TABLE runs (
  id BIGSERIAL PRIMARY KEY, plugin_id TEXT NOT NULL, role_id TEXT,
  workflow_id TEXT,                     -- the Temporal workflow that ran it
  started_at TIMESTAMPTZ NOT NULL, finished_at TIMESTAMPTZ,
  status TEXT NOT NULL,                 -- running | ok | partial | failed
  fetched INTEGER, new INTEGER, changed INTEGER, unchanged INTEGER, errors INTEGER,
  error_text TEXT
);

-- The dump: exactly what the source returned. Append-only.
CREATE TABLE raw_postings (
  id BIGSERIAL PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  run_id BIGINT NOT NULL REFERENCES runs(id),
  external_id TEXT NOT NULL,            -- the source's own id
  url TEXT,
  content_type TEXT NOT NULL,           -- json | html | xml
  payload TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL, last_seen_at TIMESTAMPTZ NOT NULL,
  UNIQUE (plugin_id, external_id, content_hash)   -- a changed posting is a new row
);

-- What to look for. Any number of roles, each with alternative titles.
CREATE TABLE roles (
  id TEXT PRIMARY KEY,                  -- "sre", "platform"
  name TEXT NOT NULL,
  titles_json JSONB NOT NULL,            -- alternative names, any language
  exclude_json JSONB,                    -- words that disqualify a title
  enabled BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE settings (                 -- criteria and the candidate profile, as JSON
  key TEXT PRIMARY KEY, value_json JSONB NOT NULL
);

CREATE TABLE companies (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,   -- "Grafana Labs" -> "grafanalabs"
  website TEXT, ats TEXT, ats_slug TEXT
);

-- The normalized job: one row per real role, whatever number of places list it.
CREATE TABLE jobs (
  id BIGSERIAL PRIMARY KEY,
  identity TEXT NOT NULL UNIQUE,        -- "ats:greenhouse:wikimedia:8397050" or a company+title hash
  company_id BIGINT NOT NULL REFERENCES companies(id),
  title TEXT NOT NULL, title_key TEXT NOT NULL,
  seniority TEXT,                       -- junior | mid | senior | staff | principal | manager
  employment_type TEXT,                 -- full_time | contract | part_time
  description_text TEXT,
  apply_url TEXT, canonical_url TEXT,

  -- location, structured
  workplace TEXT NOT NULL DEFAULT 'unknown',     -- remote | hybrid | onsite | unknown
  location_raw TEXT,                              -- as the source wrote it
  remote_scope TEXT NOT NULL DEFAULT 'unknown',  -- worldwide | countries | region | unknown
  countries_allowed JSONB,                        --  ["BR","US"] (ISO codes)
  restriction_explicit BOOLEAN NOT NULL DEFAULT false, -- true only for "US only", "must reside in"
  location_evidence TEXT,                         -- the sentence that decided it
  tz_min REAL, tz_max REAL,                       -- UTC offsets the role accepts
  is_stub BOOLEAN NOT NULL DEFAULT false,         -- true = matched no role, kept as title + link only

  -- pay, always converted to a yearly range
  salary_min INTEGER, salary_max INTEGER, salary_currency TEXT, salary_raw TEXT,

  posted_at TIMESTAMPTZ, posted_precision TEXT, posted_basis TEXT,   -- exact|day|month ; source|derived
  liveness TEXT, liveness_checked_at TIMESTAMPTZ,                    -- active | expired | uncertain
  provenance_json JSONB,                                       -- which source gave each field
  first_seen_at TIMESTAMPTZ NOT NULL, last_seen_at TIMESTAMPTZ NOT NULL, closed_at TIMESTAMPTZ,
  normalizer_version INTEGER NOT NULL, extractor_version INTEGER NOT NULL
);

-- Which roles a job matched, and on which title.
CREATE TABLE job_roles (
  job_id BIGINT NOT NULL REFERENCES jobs(id),
  role_id TEXT NOT NULL REFERENCES roles(id),
  matched_title TEXT NOT NULL,
  PRIMARY KEY (job_id, role_id)
);

-- The job broken into requirements, one row each.
CREATE TABLE requirements (
  id BIGSERIAL PRIMARY KEY,
  job_id BIGINT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL,        -- skill | experience | education | language | location | work_auth | certification | other
  name TEXT NOT NULL,        -- "kubernetes", "bachelor", "english", "US residency"
  level TEXT NOT NULL,       -- required | preferred | mentioned
  value TEXT,                -- "6+ years", "or equivalent experience", "fluent"
  evidence TEXT NOT NULL,    -- the sentence it came from
  extracted_by TEXT NOT NULL -- rules | llm
);

-- Which raw postings back which job (many to one).
CREATE TABLE job_sources (
  job_id BIGINT NOT NULL REFERENCES jobs(id),
  raw_posting_id BIGINT NOT NULL REFERENCES raw_postings(id),
  plugin_id TEXT NOT NULL,
  url TEXT,
  PRIMARY KEY (job_id, raw_posting_id)
);

-- Triage per job. Separate so re-normalizing never overwrites it.
CREATE TABLE job_state (
  job_id BIGINT PRIMARY KEY REFERENCES jobs(id),
  status TEXT NOT NULL DEFAULT 'new',   -- new | shortlisted | hidden | applied
  note TEXT, fit_score REAL, updated_at TIMESTAMPTZ NOT NULL
);

-- Full-text search: a generated tsvector column on jobs (title, description) with a GIN index.
```

Added in later versions, not designed yet: profile overrides (v2), per-application answers (v3), generated documents with versions (v4), applications and their stages (v5), linked email threads and events (later).

## How outputs get normalized

Every source names the same things differently:

| Field | Greenhouse | Ashby | Himalayas | RemoteOK | Remotive | WWR (RSS) | LinkedIn (Bright Data) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Title | `title` | `title` | `title` | `position` | `title` | `<title>` after "Company: " | `job_title` |
| Company | `company_name` | board slug | `companyName` | `company` | `company_name` | `<title>` before ":" | `company_name` |
| Location | `location.name`, `offices` | `location`, `secondaryLocations`, `isRemote`, `workplaceType` | `locationRestrictions[]`, `timezoneRestrictions[]` | `location` | `candidate_required_location` | `<region>` | `job_location` |
| Posted | `first_published` (ISO) | `publishedAt` (ISO) | `pubDate` (epoch) | `epoch` | `publication_date` | `<pubDate>` (RFC 822) | `job_posted_date` |
| Pay | none | none | `minSalary`, `maxSalary`, `currency`, `salaryPeriod` | `salary_min`, `salary_max` | `salary` text ("$170k - $200k") | none | `job_base_pay_range` |
| Description | `content` (HTML, entity-escaped) | `descriptionHtml`, `descriptionPlain` | `description` (HTML) | `description` (HTML) | `description` (HTML) | `<description>` | `job_description_formatted` |

Rules:

1. **One common shape, checked.** A plugin's `normalize()` must return the `NormalizedJob` type. A Zod schema checks it at run time. A field the source does not give is `null`. Nothing is guessed in a plugin.
2. **Plugins only map; shared helpers do the parsing.** A plugin says "the location text is in this field". `normalize/location.ts` turns "USA only", "Anywhere in the World", "Remote - LATAM" or `["United States"]` into `workplace`, `remote_scope`, `countries_allowed` and `restriction_explicit`. One parser, so a fix helps every source. Same for dates (epoch, ISO, RFC 822 to ISO UTC), pay (numbers or text to a yearly min/max and currency) and descriptions (decode entities, strip HTML to text).
3. **Structured data beats text.** When a source gives structure (Himalayas restrictions, Ashby `isRemote`), use it. Fall back to reading the description only when it does not.
4. **The job stores facts; fit is computed against a profile.** The database records what the posting says: countries allowed, whether the restriction is explicit, a degree listed as `required` or `preferred`, time zones accepted. The candidate profile (country Brazil, GMT-3, no formal degree, skills) lives in the profile (v2; before that, in `settings`). A view, `jobs_for_me`, compares the two with the lenient rule from the earlier skill (`docs/legacy/job-searching-skill/SKILL.md`): a job is excluded only when a location restriction is explicit and leaves Brazil out, or a degree is `required` with no "or equivalent" wording. Vague or missing location stays in. Time zone only ranks. Every verdict shows the sentence behind it. A different profile gives a different view of the same data.
5. **Identity for dedupe.** If any URL of a posting points at a Greenhouse, Lever or Ashby job, the identity is `ats:<system>:<slug>:<job id>`. That is exact and it links a LinkedIn or Himalayas listing to the company's own posting. Otherwise the identity is a hash of company key and title key.
6. **When plugins disagree, trust by tier.** ATS over job board over scraper. The company's own posting wins on title, location and description. Pay and posted date fill in from whichever source has them.
7. **Versioned.** `normalizer_version` and `extractor_version` are stored per job. `renormalize` re-runs the rows whose version is old, from the dump.

Requirement extraction uses both. Rules (phrase tables and patterns, kept in a config file) run on every job: they are free, repeatable and good at location, degree, years and known skills. A language-model enricher then runs, as a Temporal activity, on jobs that matched a role, and fills in the free-form requirements. Each requirement row records which of the two produced it.

## Profile (v2)

- **D3.** A profile store holds Yuri's data, split into modules, because each application form asks for a different mix.
- **D8.** A YAML file declares every module and its default values. The admin page renders an edit form from it.
- **D9.** Values edited in the interface are stored as overrides on top of the YAML defaults. The app never rewrites the YAML file.
- **D10.** *Proposed:* a third layer, a one-off change for a single application, on top of the admin override.
- **D11.** *Proposed naming:* `profile:` with sections and fields as maps keyed by name, so an override can point at `identity.preferredName`. Names are not final.

### Field types

- **D12.** Base types: `text`, `longtext`, `email`, `url`, `phone`, `number`, `boolean`, `choice`, `multichoice`, `date`, `file`, `generated`.
- **D13.** `money` holds a range (minimum and target) with a currency, a period (month or year) and an employment model (CLT, B2B, contractor, full-time).
- **D14.** A field can hold several variants, each tagged with when it applies (region, currency, model). The page picks the variant that fits the form.
- **D15.** *Proposed extra types:* `level` (English A1 to C2, mapped to each form's scale), `years` (per skill, mapped to each form's buckets), `skillset` (a checklist of tools), `country`, `consent` (a legal box confirmed per job).

```yaml
# profile.yaml
profile:
  identity:
    label: Identity
    fields:
      fullName:      { type: text,  default: Yuri ... }
      preferredName: { type: text,  default: Yuri }
      email:         { type: email, default: ... }
  pay:
    label: Compensation
    fields:
      expected:
        type: money
        variants:
          - when: { region: EU, model: b2b }
            currency: EUR
            period: month
            min: 7000
            target: 8500
          - when: { region: US, model: contractor }
            currency: USD
            period: year
            min: 120000
            target: 150000
          - when: { region: BR, model: clt }
            currency: BRL
            period: month
            min: 30000
            target: 38000
  essays:
    fields:
      whyUs: { type: generated, prompt: prompts/why-us.md, versions: true }
```

The money figures above are placeholders, not Yuri's numbers.

### Modules found in real forms

From 14 application forms read on 2026-11-20 (raw data: `docs/legacy/job-searching-skill/data/application-forms-2026-11-20.jsonl`, git-ignored):

1. Identity: name, preferred name, email, phone with country code, pronouns.
2. Location: country, city, based in Brazil or LATAM, on-site availability.
3. Links: LinkedIn (almost always required), GitHub, portfolio, a live personal project.
4. Documents: resume file, cover letter.
5. Work authorization: right to work, sponsorship now or later, sanctioned-country check.
6. Pay: EUR monthly B2B, USD monthly, BRL under CLT (current and expected base, bonus, total), R$ as a plain number.
7. Employment model: CLT, B2B contract, full-time, part-time.
8. Availability: notice period, upcoming vacations.
9. Languages: English level on several scales, Portuguese, Spanish.
10. Experience: years per skill (SRE, AWS, Node.js, backend, Python 1 to 5), tools checklist, current company and benefits.
11. Education: school, degree, discipline, years. Only VTEX required it.
12. Compliance and consent: relatives at the company or in public office, conflicts of interest, data-processing consent, rules on AI in interviews.
13. Diversity, optional: gender, race, disability, veteran status.
14. Essays, generated: why this company, AI-tools usage, a product owned end to end, LLM agents, AWS cost work, mentoring.
15. Source: how you heard about the job.

## Apply page, documents and tracker (v3 to v5)

- **D6.** One page per job: the posting on one side, and on the other the form's fields as modules, pre-filled when the profile has an answer. The goal is to apply directly from that page.
- **D5.** A CV adapter tailors the CV per job, and a cover-letter generator writes letters per job. The CV source is `~/Workdir/Yuri/yurifrl.github.io/_data/cv.yml`.
- **D7.** Modules that need writing (CV, cover letter, essay answers) are generated by an LLM, with a Generate button and a history of versions.
- **D4.** An application tracker is built on top of the job database.

## Later

- **D16.** Email: connect Yuri's Gmail through the Google Workspace CLI (`gws`), watch for messages, and have the AI attach each relevant thread to its application in the tracker. Read-only on mail.
- **D17.** Schedule: a calendar view of interviews and deadlines, also through `gws` (Google Calendar).

## Open

- Milestones for v2 onward. The ladder and the v1 milestones above are proposals.
- Which Apify actors to use once the account exists, and which proxy fetches public APIs.
- Which remote job boards are in v1.
- How to match the same job across sources (D34) without wrongly merging the same title in different cities.
- Final names for `profile`, sections and fields.
- How a form's fields get mapped to profile modules: by hand per form, by rules, or by an LLM.
- How "apply directly from the page" submits: Lever forms showed a captcha, and the browser rule limits automation.
- Whether feature parity with Hust (hust.so) is a goal. An analysis was started and paused; its roadmap lists fit scoring, a ghost-job radar, funnel analytics, follow-up reminders, interview prep, negotiation and outreach drafts.

## Risks

- **Cost.** Bright Data and Apify bill per record or per run. Plugins carry a record cap, and a billed run shows its cap before it starts.
- **Provider APIs unverified.** Bright Data was tested only through its MCP; its REST calls and any Apify actor must be checked first.
- **AI can spend money (D32).** Posting descriptions are outside text the AI reads, and it holds tools that start paid searches. The cap and the monthly ceiling (D31) are the only limits, so both must be enforced before a run is triggered.
- **Matching jobs across sources (D34)** needs fuzzy matching on company and title, which can merge different jobs.
- **Setup weight.** Five or six containers before the app runs, where the first design had one process and one SQLite file.
- **Terms.** RemoteOK and Jobicy ask for attribution. Personal use with links kept is fine; the data should not be republished.
- **Licenses.** Ideas are taken from other projects, not code. Feashliaa's company lists are CC BY-NC 4.0; rishilahoti's code is MIT with Commons Clause; Hust is AGPL-3.0.
- **Where data lives.** The app and its plan live in this repository (`~/Workdir/Yuri/exporter`), outside the Obsidian vault. Database files stay git-ignored.
