# Job exporter: plan

One app for the whole job search: find fresh job postings from many places, store them locally where both a person and an AI can search them, and apply from one page with a profile that pre-fills each form.

This is the plan for job search. Applying (the profile, the apply page, CV and cover letters, the tracker, email and the calendar) moved on 2026-11-22 to its own plan with its own versions, `SUBMISSION-MANAGER.md` next to this file.

This plan It merges the first job-exporter design with the decisions from the brainstorm of 2026-11-21. Background (sources tested, projects reviewed, field names per source) is in `RESEARCH.md` next to this file.

Status: plan only. Nothing here is built. A stopgap fetcher exists today, `docs/legacy/job-searching-skill/scripts/sync.py` (Python, DuckDB); it is not v1 and the app replaces it.

Decisions are numbered **D1, D2, ...** so they can be referred to. Items marked *proposed* are suggestions that have not been agreed.

## What it is for

The user wants to see which of the many roles their skills fit are the most available and best paid, tune their CV for them, and then apply with less repeated typing. A single job title may not be the best target, so nothing is tied to one role.

## Rules

- **No LinkedIn access from this machine or this IP address.** LinkedIn is reached only through an outside provider that fetches on its own infrastructure: Bright Data or Apify. This covers every agent tool: browsers, browser automation, the dev Chrome, the LinkedIn MCP and plain HTTP requests. There is no exception for "light" or "one-off" use. **One exception (2026-11-22):** for a submission the user started, an agent may open that job's LinkedIn apply page in the browser to read which fields it asks for. It never fills or submits there; the user applies themself. One page at a time, never in a batch, never for search or scraping. (Narrowed by the user the same day.) Everything else in this rule stands.
- **Other job sites may be fetched from this machine.** Public job boards and ATS APIs (Himalayas, Remotive, RemoteOK, We Work Remotely, Jobicy, Greenhouse, ...) are fetched directly by the app, no proxy needed. Only fetch what is needed, respect each site's rate limits, and keep the LinkedIn rule above absolute. (Changed by the user on 2026-11-21, D57.)
- The app enforces this in code, not only by convention: all outbound requests go through one module (`packages/sources/src/http.ts`). `providerFetch` sends only to provider hosts; `feedFetch` sends GETs only to listed feed hosts and refuses every LinkedIn host.
- The app drafts; the user approves. Nothing is submitted or sent on their behalf outside the workflows built to do this (the submission manager's submit and send steps), and each of those starts with their confirmation. (Changed by the user on 2026-11-22.)
- Secrets (provider tokens, Google access) come from the environment, never from a file in the vault.

## Versions

- **D18.** The app is built in small versions, each usable on its own.
- **D19.** v1 is job search: pass a role, find job offers, save them locally.

| Version | Usable result | Decisions it covers |
| --- | --- | --- |
| v1 | Saved searches that fetch fresh postings from plugins into a local database. An admin page with a filterable list and an AI chat. Same operations through MCP, API and CLI. | D1, D2, D19 to D56 |

The former v2 to v5 and "Later" rows (profile, apply page, CV and cover letters, tracker, email, calendar: D3 to D17) are no longer versions of this plan. They belong to the submission manager, which has its own ladder in `SUBMISSION-MANAGER.md`.

### v1 decisions (2026-11-21)

Agreed by the user after an independent review of the v1 concept. The review reports were deleted on 2026-11-21; the decisions are recorded here and in `docs/designs/exporter-v1.md`.

- **D27.** A search is saved: a name, one title, a location and a remote option. It runs on demand or on a schedule. (Amends D19. Alternative titles per search are not in v1.)
- **D28.** The maximum posting age and the schedule are configurable. The default age is 5 days. (Amends D21.)
- **D29.** Two kinds of plugin. A **search** plugin takes a query and runs live (LinkedIn). A **feed** plugin syncs everything on the schedule into the local database, and searching it is a local query (Greenhouse, remote job boards).
- **D30.** The Greenhouse route is chosen by trying three and picking by result: a list of companies fetched through a proxy, an Apify actor, and the published ats-scrapers dataset.
- **D31.** Cost limits: a record cap per search, plus a monthly ceiling that pauses the schedule when reached.
- **D32.** The AI, through the chat and through MCP, may start paid searches freely within those limits. No click is required.
- **D33.** The admin page has an AI chat built on the Vercel AI SDK. Its tools come from the same operation definitions. (Amends D2, D23 and D24.)
- **D34.** v1 removes four kinds of repeat: the same posting seen again in a later run; the same posting returned by two searches; the same LinkedIn posting fetched through two providers; and the same job listed on two sources, such as LinkedIn and Greenhouse.
- **D35.** The test for "v1 works": for one query sorted by most recent, the user copies the first 25 job links from LinkedIn in their own browser. The app passes if it holds at least 70% of them. They can search all sources or only LinkedIn from the admin, and ask the AI to analyse what was fetched.
- **D36.** Order of work: build the skeleton first and test providers along the way.
- **D37.** Not in v1: profile, apply page, CV and cover letters, tracker, email, calendar, Brazil or country eligibility, and breaking descriptions into requirements.

Proposed by the reviewers and confirmed on 2026-11-21:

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
- **D59.** Compose runs Temporal's dev server (`temporalio/temporal:1.5.1`, SQLite, built-in UI) instead of a full Temporal server on Postgres; there is no `docker/` folder, only the root `compose.yaml`; the read-only role is created by the migration (`packages/store/src/migrate.ts`). The dev server's UI cannot be made read-only. (Asked by the user. Added 2026-11-21.)
- *Proposed (after D57):* the five feed plugins are named for how they are read, not for the proxy: `himalayas.api`, `remotive.api`, `remoteok.api`, `weworkremotely.rss`, `jobicy.api` (they were `*.proxy`). A `plugins` row left under an old name is marked not loaded at start. Feed plugins declare `enforcesRecordLimit: "free"`, a new value meaning nothing is billed, so a feed sync is neither refused nor counted by the monthly ceiling. Their requests are still bounded by `maxRequests`, a 60-second timeout and a 25 MB answer cap.
- *Proposed (feed sync, M4):* `feeds.sync` stays `costly` (it fetches) but carries `billsRecords: false` in its contract metadata, so the API's budget gate does not refuse it, even with no ceiling set. Its run is `kind: feed_sync`, no search, holding a cap of 0, and is admitted through the same admit step, which refuses a second sync of a plugin while one is unfinished. The workflow ID is the run ID, as for search runs. The sync activity runs once with no automatic retry, so `maxRequests` bounds the requests of one sync. A feed error part way keeps and links what was stored, and ends the run `failed`, so the next sync asks again from the last `ok` sync. At the end of a sync, every posting the sync received, not only the new ones, is checked against every enabled search (writing a link is safe to repeat). The design's rule that a plugin not declaring `yes` runs only from the page or the CLI is enforced in the worker; `free` counts as `yes`. `FEED_MAX_AGE_DAYS` is read by the worker only. Feed schedules (`FEED_SYNC_INTERVAL_HOURS`) wait for M6, and exact-link merging for M5, as the design's file list says.
- **D60 (proposed, not agreed).** Review findings D1, B4, B6, S1, S2, D3 and A2 (`review-m2-m4`), as built on 2026-11-21:
  - One stored record never fails a run: `storeRecords` strips U+0000 and lone surrogates from the payload and the posting (Postgres refuses both), nulls `payMin`/`payMax` when either is above the int4 maximum (a parsing mistake, not a salary), and catches each record's transaction; a refused record is kept as an origin with no posting and counted invalid.
  - `runs.abandon` (write, page and CLI only) marks a stuck `running` run `unknown`, so its search can run again; the run keeps counting at its cap. `finishRun` lets an `unknown` run take a final `ok`/`failed` outcome that carries a provider run ID, so a workflow that was still alive (after an abandon or a start that timed out) records its real counts.
  - The `attendedOnly` meta flag marks operations only a person may call (`searches.delete`, `runs.abandon`). They are left out of the chat and MCP tool lists and refused from them by the effect gate.
  - The Vite dev proxy refuses a request whose `Sec-Fetch-Site` is cross-site or whose Origin is not the dev server's own (403), before it strips those headers.
  - `APP_TIMEZONE` must be `UTC` or an IANA region name (no raw offsets, no `Etc/…`); the API also checks it against `pg_timezone_names` at startup.
  - The Biome ban on `fetch` and HTTP client libraries also covers `scripts/` and `apps/api/`.
- **D61 (proposed, not agreed).** M1/M2 findings: Bright Data's LinkedIn jobs API, checked live on 2026-11-22 through `linkedin.brightdata` (runs 5, 14, 15, 16, each capped at 50, plus one 25-record test of discovery by URL). Fixtures: `fixtures/linkedin.brightdata/2026-11-22T02-48-13Z.json` (search "teste"), `…02-53-32Z.json` (Site Reliability Engineer, Brazil, remote), `…02-54-03Z.json` (Platform Engineer, Worldwide, remote).
  - **Endpoints and parameters, as built, all worked first time.** `POST https://api.brightdata.com/datasets/v3/trigger?dataset_id=gd_lpfll7v5hcqtkxl6l&type=discover_new&discover_by=keyword&include_errors=true&limit_multiple_results=<cap>`, body `{"input":[{"location","keyword","time_range","remote"}],"limit_per_input":<cap>}`; answer `{"snapshot_id":"sd_…"}`. `GET /progress/<id>` went `running` to `ready` in about 90 s. `GET /snapshot/<id>?format=json` gave one JSON array, no redirect, and can be downloaded again (that is how the fixtures were recorded: `record-fixture.ts --snapshot <id>`, no new trigger). Optional input fields may be left out; `location` is required and "Worldwide" is accepted.
  - **Record limit: enforced.** Every run delivered exactly the cap (50, 50, 50, 50; 25 for 25), never more; billing is per delivered record. `enforcesRecordLimit` is now `"yes"`, so a schedule may run it. Not yet compared with the account's usage page.
  - **Date filter.** `time_range: "Past week"` holds: no posting older than "6 days ago" came back. "Past 24 hours" is still inferred from LinkedIn's labels. `job_posted_date` is usually Bright Data's own count back from the scrape time ("5 days ago" turned into a time to the millisecond), so it moves on every fetch; `normalize` marks such dates `relative` and treats `job_posted_date` and `job_poster` as volatile for the content hash (before that, 37 of 50 refetched postings got a new origin row).
  - **Remote filter: not usable.** `remote: "Remote"` is accepted but most results are on-site or hybrid, in any country; a LinkedIn search URL with `f_WT=2` through `discover_by=url` is no stricter (same Sydney, Toronto, Seattle postings). The records have no workplace field. Workplace is read from the location and then the title ("(Hybrid)", "- Remote Work"): 10 remote and 5 hybrid of 150, the rest `unknown`. Remote roles open to Brazil therefore come from the feeds and from searches located in Brazil, not from a LinkedIn remote flag.
  - **Job ID.** `job_posting_id` is a string of digits on every record (e.g. "4471414957"); the posting's identity is `linkedin` + that ID, so a posting found by two searches is stored once (run 14 found the same 50 as run 5: 0 new postings). The Apify plugin should use the same ID.
  - **Apply link.** `apply_link` was null on all 150 records, Easy Apply (`is_easy_apply`) or not; discovery does not deliver it. `applyUrl` stays null and the LinkedIn `url` is the way in.
  - **Pay.** Rare: 4 of 50 (US and Canada). `job_base_pay_range` "$92,500.00/yr - $209,500.00/yr" plus `base_salary` `{min_amount, max_amount, currency: "$" | "CA$", payment_period: "yr"}`; the currency is a symbol, mapped to ISO by the plugin.
  - **Price.** Not measured from the API; the runs cost 50 records each at Bright Data's per-record rate for this dataset.
- **D62 (proposed, not agreed).** Milestone 5 as built on 2026-11-21 (second provider, Wellfound, repeats). No Apify account exists yet, so nothing has called Apify.
  - **Apify provider** (`packages/sources/src/providers/apify.ts`): `POST /v2/acts/<actor>/runs?maxItems=<cap>` with the actor input as the body, `GET /v2/actor-runs/<id>` to poll (SUCCEEDED and TIMED-OUT are ready, FAILED and ABORTED failed), and `GET /v2/datasets/<defaultDatasetId>/items?format=json&clean=true` in pages of 1,000. Token in `Authorization: Bearer`, never in the URL. `api.apify.com` is on the provider allow-list.
  - **Not runnable without `APIFY_TOKEN`.** A loader may list variables it cannot load without (`needsEnv`); `linkedin.apify` and `wellfound.apify` then appear in `plugins` with the load error "APIFY_TOKEN not set: …", so the page shows them as not runnable. Setting the token (add it to the 1Password item and `.env.op`) and restarting the worker loads them.
  - **`linkedin.apify`** uses the actor `curious_coder/linkedin-jobs-scraper`, the most used LinkedIn jobs actor in the Apify Store (about 183,000 users, rating 4.5; priced per result, from $1 per 1,000). Input: one LinkedIn search URL built from the search (`keywords`, `location` or "Worldwide", `f_TPR=r<seconds>` for the age, `f_WT=2` for remote, `sortBy=DD`), `limitPerSource=<cap>`, `scrapeCompany=false`. The URL is only handed to Apify; nothing here opens it. Output read: `id` (else the number in `link`), `link`, `applyUrl`, `title`, `companyName`, `location`, `workplaceTypes`/`workRemoteAllowed`, `postedAtTimestamp`/`postedAt`, `salaryInfo`, `descriptionHtml`/`descriptionText`. The source posting ID is the LinkedIn job ID, as in `linkedin.brightdata` (D61), so the same job through both providers is one posting with an origin per provider. Unlike Bright Data discovery, this actor documents an external `applyUrl`, which is what exact-link merging needs.
  - **`wellfound.apify`** uses `blackfalcondata/wellfound-scraper`, the most used Wellfound actor (about 2,800 users, rating 5.0; $0.003 per job plus $0.005 per run). Input: `query` (title), `remote`, `maxAgeMinutes`, `maxResults=<cap>`; the free-text location is not sent (the actor wants Wellfound location slugs). Output read: `id`, `detailUrl`, `title`, `companyName`, `locationNames`, `remote`, `wfhFlexible`, `postedAt`, `compensation`, `salaryMin`/`salaryMax`/`salaryCurrency` (assumed yearly), `description`. Source `wellfound`, source posting ID the Wellfound job ID.
  - **Both declare `enforcesRecordLimit: "unknown"`**: both actors are priced per event, Apify's `maxItems` caps billing only for pay-per-result actors, and the actors' own limits cap the items collected; no page says the two together cap the bill. They run from the page and the CLI only until a real run is checked against the usage page. Both were tested only over synthetic records shaped after the actors' READMEs (`test-fixtures/*.apify.synthetic.json`).
  - **Exact-link merging** (`packages/postings/src/merge.ts`, rule 5): a posting is or points at an ATS job when its own key (Greenhouse `<board>:<id>`, Lever or Ashby UUID) or its page or apply link reads as `greenhouse.io/<board>/jobs/<id>`, `boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>`, `greenhouse.io/embed/job_app?for=<board>&token=<id>`, `?gh_jid=<id>`, `jobs(.eu).lever.co/<company>/<uuid>`, `jobs.ashbyhq.com/<company>/<uuid>` or `?ashby_jid=<uuid>`, also one level inside a parameter that holds a whole URL. Postings that share a system and job ID have their jobs merged into the oldest; emptied jobs are deleted. The identity string is `ats:<system>:<board or _>:<id>`. `storeRecords` merges at the end of every store step (search runs and feed syncs), so the order of arrival does not matter; the merge is batched (a few queries per step; only postings from other sources with an ATS-looking link can join two jobs), and a merge failure is logged and never fails the step. `bun scripts/link-rate.ts --merge` is the backfill for rows stored earlier (safe to repeat).
  - **Link rate** (`bun scripts/link-rate.ts [--json] [--merge]`): on 2026-11-22, 118 LinkedIn postings stored, all through Bright Data: 0 with an apply link (D61: discovery delivers none), so 0% point at an ATS job. The backfill checked 20,647 postings (8,069 Greenhouse, 2,677 Ashby, 346 Lever, the rest feeds) and merged 0 jobs: no stored posting from another source links to an ATS job yet. The number that decides D51's confirmation page has to be measured on `linkedin.apify` data once the account exists. If Apify's apply links also turn out empty, exact-link merging only joins feed postings (Himalayas, RemoteOK and the like) whose links point at an ATS.
  - **The postings list shows each job's posting count** (`jobPostings` on `postings.list`, a correlated count), and a posting's page names the other sources of its job ("Same job on: …").
- **D63 (proposed, not agreed).** M6 schedules, as built on 2026-11-22:
  - **One Temporal Schedule per scheduled search** (`exporter-search-<id>`, all its sources; not one per search and plugin as the design says) **and one per feed plugin** (`exporter-feed-<plugin>`, every `FEED_SYNC_INTERVAL_HOURS`, default 24, epoch-aligned). A disabled search gets none. Cron runs in `APP_TIMEZONE`. Overlap SKIP, catch-up window one minute (missed runs skipped).
  - **How a Schedule reaches the admit step.** Every Schedule starts `scheduledRunWorkflow`, whose one activity POSTs to the API (`/api/searches/{id}/run` or `/api/feeds/{plugin}/sync`; worker env `API_URL`, default `http://127.0.0.1:4400`) with `x-exporter-started-by: schedule`. So scheduled runs take exactly the page's path (unattended rule, budget, one unfinished run per search and plugin), and refusals are recorded as `refused` rows. The API now takes `schedule` from that header (besides `page`): safe because it only narrows what may run. A 4xx is the workflow's result; a 5xx is not retried; no answer is retried for about ten minutes.
  - **Reconcile.** `apps/api/src/schedules.ts` compares the wanted Schedules (from `searches` and `plugins`) with Temporal's `exporter-*` Schedules: creates missing ones, replaces changed ones (delete and create, since the memo holding the fingerprint cannot be updated), deletes orphans; other Schedules are left alone. It runs at API start, after any search create, update or delete, and every 10 minutes, so a change made while Temporal was down is written once it is back.
  - **Cron is checked** in the contract (`cronProblem`: 5 fields, or `@daily`-style macros) on create and update, with the problem in the message, e.g. `Invalid schedule: "25" is not a valid hour (0 to 23)`.
  - **`schedules.list`** (read) lists the Schedules with Temporal's next fire time. The Searches page shows "next ..." per search and a feed-sync line; its form has presets (none, daily 08:00, every 12 hours, weekly Monday 08:00) plus raw cron.
  - **LinkedIn on a schedule:** allowed, since D61 found Bright Data enforces the record limit (`enforcesRecordLimit: "yes"`). A plugin that is neither `yes` nor `free` is still refused on a schedule, visible as a `refused` row started by `schedule` on the Runs page.
  - Not done: the compose file does not set `API_URL` for the worker, and the API's Host check would refuse `api:4400`; both are needed before scheduled runs work under `docker compose up`.

- **D64 (proposed, not agreed).** Eligibility fields on every posting, worked out when stored (`packages/postings/src/derive.ts`, `readers/eligibility.ts`), built on 2026-11-22:
  - `remote_scope` (`worldwide`, `americas`, `latam`, `brazil-ok`, `us-only`, `eu-only`, `other`, `unknown`), `requires_degree` (`yes`, `no`, `unknown`) and `pay_yearly_usd`, columns on `postings` (migration `0004_derived_fields.sql`), readable by the read-only role.
  - **The user's rule:** a role is closed to Brazil only when the posting says so plainly. A job board's location field ("USA", "Europe Only", "Canada, USA", a US city) counts as plain, because on remote boards it is the hiring region; free text counts only for strong phrases ("US only", "must reside in the United States", "must be authorized to work in the US", "right to work in the UK"). Text that opens a role ("open to candidates in Brazil", "hiring across LATAM") decides only when the location says nothing or worldwide; company boilerplate ("teammates across Brazil") is ignored. Nothing said is `unknown`, which the "open to Brazil" filter keeps (with `worldwide`, `americas`, `latam`, `brazil-ok`). A non-remote posting outside Brazil is `other` (or `eu-only`, `us-only`).
  - `requires_degree`: `no` when a degree is optional or experience can replace it ("or equivalent experience", "preferred", "not required"), `yes` when the text asks for one (bachelor's/master's degree, "BS in Computer Science"), else `unknown`. The "no degree required" filter drops `yes` only.
  - **Backfill:** the API recomputes the three fields for every stored posting at start (in the background, only changed rows written), so a changed reader applies to old rows after a restart. On 2026-11-22 the first run updated 1,433 of 1,442 postings.
  - `postings.list` filters: `openToBrazil` (yes/no), `remoteScope`, `degree` (`not-required`/`required`; replaced by the classifier's `degree` in D70), `hasPay`, `minPayUsd`, `sort` (`posted`/`pay`). They are strings, not booleans, because GET inputs are query strings. The web Postings page has "Open to Brazil" on by default, "No degree required", "Has pay", min pay and sort, and shows USD pay as the second column.
- **D65 (proposed, not agreed).** `pay_yearly_usd` is the middle of the stated yearly range (or the one end stated) converted with a small fixed rate table (`packages/postings/src/readers/usd.ts`, approximate USD per unit, November 2026; 27 currencies). Figures under 5,000 or over 1,500,000 USD a year are treated as misreads and stored as null. Good enough to rank roles; not live rates.
- **D66 (proposed, not agreed).** M7, built on 2026-11-22:
  - `stats.bySearch` (per search and per source: jobs, postings, `atLeast` when any run of that search on that source hit its cap, pay coverage, median USD and pay per currency with median/min/max) plus `all`, the same over every stored posting, since most postings come from feeds not linked to a search.
  - `stats.payByTitle` and `stats.topSkills` (added beyond the design) take the `postings.list` filters. Titles are grouped by `normalizeTitle` (seniority, contract and team words removed, SRE spelled out); skills are a fixed list of about 80 keywords (`SKILLS` in `apps/api/src/router/stats.ts`). Figures are computed in the API from plain rows, since medians cannot be summed per group.
  - `sql.query` (POST `/api/sql`) runs on `DATABASE_READONLY_URL` in a read-only transaction with `statement_timeout` 5 s, wrapped as `select * from (...) limit 1001` to return at most 1,000 rows and say when it cut. A statement that is not one SELECT/WITH, or names a writing or session keyword outside strings and comments, is refused with 400 before Postgres sees it; the role's grants remain the boundary. Without `DATABASE_READONLY_URL` it answers 503.
  - The chat's system prompt states the user's goal (the best-paying remote roles they can take) and tells the model to read their circumstances (country, degree, experience) from the profile and the CV rather than assume them, and how to use the tools. `GET /chat/status` says whether `ANTHROPIC_API_KEY` and `CHAT_MODEL` are set; the page shows one line naming them when not. Only those two variables are read, and only when the chat is used.
  - An **Insights** tab in the page shows pay by title and top skills for the same filters as Postings (shared through the URL hash).
  - The skill `.agents/skills/job-search/SKILL.md` is written: how an agent uses the CLI, MCP and API for sync, search, filter, analyse and CV proposals.
- **D67 (proposed, not agreed).** Milestone 4 with real data, built on 2026-11-22:
  - **First sync window.** A feed plugin with no `ok` sync yet asks `FEED_FIRST_SYNC_DAYS` back, 30 by default (worker variable). Later syncs keep the existing rule: the last `ok` sync minus a day, never past `FEED_MAX_AGE_DAYS` (5). The first live syncs (runs 9, 10, 12, 13, 19) were cut short by the plugin bugs below. They were marked `failed`, with that reason, so the re-sync counted as a first sync. Their postings are kept.
  - **Himalayas** syncs only the jobs open to Brazil (`/jobs/api/search?country=BR&sort=recent`, which includes worldwide jobs): about 5,900 of 120,000. Unfiltered, the feed adds a job every minute or so, mostly closed to Brazil. Page 1 opens with up to ten featured jobs of any age. The old stop rule ended at the first old job and kept 4 postings; the sync now skips old jobs and stops at the first page with nothing new. About 30 requests in a minute were answered 429, so pages are 2.5 s apart, and `feedGet` now waits out a 429 (its `Retry-After`, else 30 s) up to three times, for every feed. Timezone restrictions are numbers in real data and are now written as "UTC-3".
  - **Remotive's** free API returns only the 16 newest jobs, whatever is asked; the full list is a paid API (starting at $5k a month). With a 5-day window it kept 1; a first sync keeps about 15. Nothing more can be had for free.
  - **Jobicy** gets about 200 jobs a day, so ten pages of 100 cut a 5-day sync at 1,000. The limit is now 30 pages.
  - **We Work Remotely's** all-jobs feed has only the 10 newest jobs of each category. All ten category feeds are now read (11 requests). The flag emoji is dropped from `country`.
  - **Pay from the description** (`payInText` in `packages/sources/src/feeds.ts`). When a board gives no structured pay, a range stated in the description is read: it needs a currency, a pay word in the 200 characters before it, and yearly amounts from 10,000 to 2,000,000. Used by We Work Remotely, RemoteOK, Jobicy, Remotive, Greenhouse, Lever and Ashby. On real answers it found pay in 58 of 100 We Work Remotely jobs and 112 of 246 GitLab Greenhouse jobs.
  - **Greenhouse, Lever and Ashby** are fetched directly from their public job-board APIs (D57): `greenhouse.api`, `lever.api` and `ashby.api`. Each reads a list of company boards kept next to it (`*.api.boards.ts`). The lists were found on 2026-11-22 by trying about 800 remote-friendly tech company names against all three APIs; each kept board answered with at least one job: 211 Greenhouse, 31 Lever, 124 Ashby. That is one request per board, 0.5 s apart, one board at a time. A board that fails is skipped; the sync fails only when more than half the boards fail. Greenhouse keeps a job published or updated since `since`; Lever and Ashby keep one published since then. A job on these boards is often not remote, so the workplace is read from the board's own label (Lever, Ashby) or the location text (Greenhouse), not assumed remote. The posting ID is `<token>:<id>` for Greenhouse and the job's UUID for Lever and Ashby.
  - **Linking at sync time follows the search's sources.** A feed sync now links its postings only to enabled searches whose `sources` name the plugin's source or are empty, the same rule as `searches.run`. Before, it linked to every enabled search, including LinkedIn-only ones.
  - The feed-sync activity's time limit is 50 minutes (Himalayas up to 320 pages; Greenhouse 211 boards).
- **D68 (proposed, not agreed).** Pay clean-up, 2026-11-22, after Insights showed $550,000 medians:
  - **Causes found in live data.** Pesos read as dollars: the Ashby summary "MX$826K - MX$1M" beat the structured `MXN` code, and Greenhouse prose such as "$912,000 - $1,254,000 MXN annually" lost its trailing code (also SGD, PLN, CAD). Airbnb's "Mexico/Brazil Monthly Pay Range" heading was ignored, so monthly pay was stored as yearly. Himalayas marks some monthly salaries "annual" (a Senior DevOps Engineer at 5,000 to 7,000 USD "annual"). Some sources state ranges that are real as written but not usable: Himalayas "$600,000 - $2,000,000" (a reposted micro1 role), an Ashby Mexico City tier of "$1,167,000 - $1,400,000" marked USD, "$50 - $500K".
  - **Fixes.** A structured currency code wins over a symbol in the summary; `MX$`, `S$`, `HK$`, `NZ$` and `₹` are read, and any code in the rate table after a range wins over `$`. The period named in the line or heading just before a prose range applies (tried first, dropped if implausible); prose bounds are 10,000 to 2,000,000 USD after conversion. Himalayas "annual" under 10,000 in USD, EUR, GBP, CAD, AUD or CHF is read as monthly. `yearlyUsd` gives null at 1,000,000 or more (was 1,500,000) and for a range whose top is over 4 times its bottom (D65 amended).
  - **Recompute.** `bun scripts/renormalize-pay.ts` reads pay again from each posting's newest raw record with the current plugins, then runs `backfillDerived`. Run once on the live database: 295 postings got new pay; the highest yearly USD is now 675,000 (Anthropic's real $500,000 to $850,000).
  - **Insights.** `stats.payByTitle` leaves out title groups with fewer than `minWithPay` postings stating pay (default 5) and, per group, values above Tukey's upper outer fence (three interquartile ranges above the third quartile, at least half the median); low values are kept, as low local salaries are real; the count left out is returned as `outliers`.
  - **Plugin errors.** A successful run now clears the plugin's `lastError` (feed syncs and searches).
- **D69 (proposed, not agreed).** Postings and Insights show what the searches matched, 2026-11-22, after the user saw account and accounting managers there. Feeds sync whole boards (D29), and the pages showed the whole database (28,830 postings).
  - **Scope.** `postings.list`, `stats.payByTitle` and `stats.topSkills` take `scope`: `searches` (default) keeps postings linked to at least one enabled search; `all` keeps every stored posting. `searchId` overrides it. `stats.bySearch` adds a `matched` group next to `all`. The page has a "My searches / Everything" toggle (hash `scope=all`), shared by Postings and Insights.
  - **Linking on save.** Creating a search, or changing its title, sources, remote, location, maximum age or enabled, links the stored postings of every feed source it covers at once (a `local_link` run per source, no fetch), and removes local links (from a `feed_sync` or `local_link` run) that its rules no longer give. Links from provider runs (LinkedIn, Wellfound) are never removed.
  - **Title rule (rule 4).** Still every word, whole, in any order. Added: small words of the search ("of", "and", ...) are not required; a plural role noun counts as its singular; SRE, SWE, Sr/Snr, Jr, Mgr, VP, ML, AI, QA, frontend/backend/fullstack/devops count as what they stand for. Only an abbreviation in the posting itself is spelled out ("Site Reliability Engineering" gives "SRE", not "Engineer").
  - **Posting detail.** `postings.get` returns `matchedSearches`: each search, and whether the link came from a provider run or a local title match, with the run.
  - **Live.** Search 6 ("Engineer", every source, made by an agent as a test) deleted with its 3,328 links. All enabled searches linked again: links 3,511 to 183, linked postings 3,486 to 158 (all from LinkedIn and Wellfound runs). Only "Head of SRE" covers feeds, and no feed posting from its 5 days says Head and SRE.
- **D70 (proposed, not agreed).** A posting classifier that codifies the job-searching skill's per-role report as filterable attributes, built on 2026-11-22 on branch `classifier` and merged into the main tree the same day (numbered D68, then D69, while `main` took those numbers). The user's answers before building: rules first, then Jev; a new package that relies on the contract and takes postings as a format it ingests; degree as strict/soft/none/unknown.
  - **Package `@exporter/classify`** (`packages/classify`). It takes a `ClassifyInput` (title, company, location text, workplace, the D64 remote scope, description) and gives a `Classification`; it never reads the postings table. The worker reads postings and hands them over. Attributes: `workplace`, `remoteScope` (from the input; Jev fills `unknown`), `degree` (`strict`, `soft`, `none`, `unknown`), `hiringModel` (`employee`, `contractor`, `eor`, `unknown`), `seniority` (title), `roleFamily` (title: `sre`, `platform`, `ai-infra`, ...), `yearsMin`, `tzMin`/`tzMax` (UTC offsets), `skills` (canonical names from a word list leaning on SRE, platform and AI infrastructure), and the `brazil` verdict (`yes`, `no`, `unverified`) with a one-line reason. Each attribute keeps the sentence it came from (`evidence`, cut to 240 characters) and its producer (`rules` or `jev`).
  - **Two tiers.** Rules (regular expressions, free, repeatable) run on every posting. **Jev** (TypeSafe AI's classification model, reached through **OpenRouter** with `OPENROUTER_API_KEY`: OpenRouter serves TypeSafe's System One API, so the TypeSafe SDK `@typesafe-ai/sdk` 0.7.0 is pointed at `https://openrouter.ai/api`; model pinned `typesafe/jev-1.14`) is asked only about the attributes the rules left unknown, one request per posting, with each question a choice list plus "not stated". An answer counts only at confidence 0.6 or more; an answer that would drop a role (a region that leaves Brazil out, a strict degree) needs 0.85, per the skill's lenient rule. Jev cannot quote a sentence, so its evidence is its choice and confidence. Jev runs only when the worker has `OPENROUTER_API_KEY`; without it rows are saved with `needs_jev` and the next sweep with a key asks Jev about them. After three Jev failures in a row a batch stops asking and keeps the rules' answers. Jev's listed price is $0.042 per million input tokens (output free), so classifying thousands of postings costs well under a cent.
  - **The `brazil` verdict** compares the facts with the user's location (the app's first target is a user based in Brazil, so Brazil is fixed in `brazilVerdict` until the profile holds it, v2): `yes` when the scope is worldwide, americas, latam or names Brazil; `no` when on-site or hybrid outside Brazil, or the scope is US-only, Europe-only or other; `unverified` otherwise, with a hint when contractor or employer-of-record wording usually allows Brazil.
  - **Table `posting_classifications`** (migration 0005; the key to `postings.id`, `ON DELETE CASCADE`, is hand-written in 0006), one row per posting, replaced on each classification, with `version` (`CLASSIFIER_VERSION`, bumped when a rule or question changes), `needs_jev`, `jev_model`. The read-only role reads every column.
  - **When it runs, and on what (2026-11-22).** Only postings linked to an enabled saved search (D69's `scope=searches`) are classified; feeds store whole job boards, mostly unrelated roles, and Jev costs per request. A search run and a feed sync classify those of their postings a search matched, as a step after linking; saving a search (create, or a change to what it matches) and `searches.run` on a feed source link stored postings in the API and then start the sweep. The sweep `classifyWorkflow` (fixed ID `exporter-classify`, one at a time, batches of 200) takes matched postings never classified, classified by an older version, or left for Jev while a key is set; `all` redoes every matched posting. `postings.classify` starts it (`jobs postings classify [--all]`). The Classifier tab and `classifier.status` count matched postings, with the stored total beside them. History: a first sweep over all 28,855 stored postings was stopped at the user's request after 1,440 (about $0.13 of Jev); those rows stay in the table but are left out of the status.
  - **Jev on Bun.** The TypeSafe SDK 0.7.0 reads every response by taking a reader on the body and releasing it, which Bun counts as using the body ("Body already used"; 8 of 10 requests failed in the first real run). `createJev` reads each response once and hands the SDK a copy it can read again (`rereadable` in `packages/classify/src/jev.ts`); `apps/worker/src/jev.test.ts` runs on Bun and fails without it. Measured on 20 real postings: 20 of 20 answered, about 0.45 s and $0.00009 per posting.
  - **Filters** on `postings.list` and the stats: `brazil` (`yes`, `no`, `unverified`, `open` = not `no`), `degree` (one level, or `not-strict`: not a strict requirement; this is the "no degree required" filter), and of these an unclassified posting matches only `brazil=open` and `degree=not-strict`; `hiringModel`, `seniority`, `roleFamily`, `skills` (comma-separated, all required), `maxYears` (asks at most N or does not say), `nearBrazilTime` (`yes`: time zones within 3 hours of GMT-3, or not stated). `postings.list` and `postings.get` return each posting's `classification`. The page has the filters, a Role column (role, seniority, Brazil, degree, hiring, skills) and the classifier's table on a posting.
  - **Overlap, decided on 2026-11-22.** D64's `remote_scope` stays, as an input to the classifier. **The classifier's degree replaces D64's**: the `requires_degree` column, `readDegree` and the `degree=not-required/required` filter are gone (migration 0007 drops the column); `degree` now takes the classifier's levels or `not-strict`, and the page's "No degree required" sends `degree=not-strict`. **`stats.topSkills` counts the classifier's skills** (`posting_classifications.skills`), so the app has one skill list: the stats word list was merged into the classifier's (106 skills, canonical names such as `kubernetes`, usable in the `skills` filter), `CLASSIFIER_VERSION` went to 2 so a sweep reclassifies stored postings, and the answer gives `unclassified`, the matching postings left out. On Insights a skill links to its postings. At the merge, D69's `skill` filter (one skill, a name `stats.topSkills` returns) was kept but now reads the classifier's skills too, and its separate regex list (`apps/api/src/router/skills.ts`) was removed, so the names are the classifier's (`kubernetes`, `go`, `ci-cd`, ...).
  - **Key:** `OPENROUTER_API_KEY` (in `.env.op`; Compose passes it to the worker). No TypeSafe key or account. Called for real on 2026-11-22 (see "Jev on Bun").
  - **Classifier page** (built 2026-11-22, the user asked for a page to see progress, what it created, troubleshoot and analyse): a Classifier tab and `classifier.status` (read). It shows the sweep from Temporal (state, times, and its totals: a workflow query `progress` while it runs, the result once done, the failure when it failed; whether the worker had a Jev key), coverage tiles (classified, not classified, stale, waiting for Jev, with Jev, last 24 hours), every attribute's values with counts and how many came from Jev, how many postings state years, time zones and skills, Jev's accepted answers per attribute with mean confidence and the models used, and per role family how many postings fit (Brazil not ruled out, no strict degree) with their median pay. Buttons start the sweep (pending, or all). Every count links to Postings with the matching filter; for that the Postings filters gained the classifier's Brazil verdict, exact degree level, remote scope and `classifierState` (`unclassified`, `stale`, `waiting-jev`, `jev`, `rules-only`). It refreshes every 3 seconds while a sweep runs. Checked on 3,000 synthetic postings in a separate Temporal: rules only, the sweep took under a second, a poll caught it `running` at 2,200, and the drill-down counts matched.

- **D71 (proposed, not agreed).** The chat answers with UI as well as text, through A2UI (a2ui.org, Google's agent-to-UI protocol), built on 2026-11-22 on branch `classifier` and merged with D70. The user asked for A2UI, with ADK as the client only if A2UI had no TypeScript SDK; it has one, so there is no ADK.
  - **Agent side** (`apps/api/src/ui.ts`): a `render_ui` chat tool whose argument is a program in A2UI Express, the compact format of the A2UI agent SDK (`@a2ui/agent` 0.1.0). The API compiles it with the SDK into protocol v0.9 messages and checks them against the v0.9 basic catalog (the JSON document published in `@a2ui/web_core` 0.15.0). A failure is a tool error with the SDK's message ("Component 'Nope' is not defined in the catalog"), so the model fixes it and calls again. The system prompt adds when to use UI (more than three postings, comparisons), the `open_posting` button convention, and the SDK's own description of Express and the catalog (about 20,000 characters).
  - **Page side** (`apps/web/src/A2ui.tsx`): the chat draws a `render_ui` result with `@a2ui/react` 0.15.0 (`A2uiSurface`) and the basic catalog, one `MessageProcessor` per answer. A button's event is sent as the next user message, `UI action "<name>": <context JSON>`; the model acts on it (for `open_posting`, `postings_get`).
  - Checked in a browser with a mock model: a `render_ui` call drew cards with pay and Open buttons, and a click sent `UI action "open_posting": {"id":1}` back. Not yet tried with the real model.
  - Not done: the bundle grows to about 990 kB (A2UI and its catalog); no code splitting yet.
  - **Replaced (2026-12-02).** L1 of the study plan (`.agents/plans/2026-12-02_study-section.md`, agreed) replaces the A2UI part of D71 with json-render. ST1 built it on branch `st1-chat-json-render`, not merged: `render_ui` now takes a json-render document checked by `packages/blocks`, the page draws it in `apps/web/src/Blocks.tsx`, and the three `@a2ui` packages are gone. The tool's name, the `open_posting` convention and the `UI action "<name>": <context JSON>` message are unchanged. The text above is what was built on 2026-11-22.
- **D72 (agreed on 2026-11-22; built the same day on branch `sources`, not merged, migrations 0008 to 0011 not applied to the real database).** Sources page, raw layer and global filters. Replaces saved searches, the Searches page, standalone feed syncs and D69's "My searches / Everything" switch. The page was first drawn as a mock (not kept in the repository); the review that produced the fixes below is `docs/designs/sources-design-review.md`. The mock predates the review; where they differ, this decision wins.
  - **Raw layer.** Everything fetched from any source is one raw row per (source, source posting ID): today's `postings` table, renamed `raw_postings`. Only fetching and matching read it. No page, API operation, CLI command, MCP tool, chat tool or SQL query returns a raw row that is not a posting.
  - **Postings are a view.** `postings` becomes a plain SQL view (not materialized): the raw rows at least one enabled filter links to, one row per posting, with `filter_ids`. Pages, Insights, the chat and the read-only role read the view. `scope=all` and the "Everything" switch are removed. The read-only role loses `posting_origins` and the link table and gets filtered views of classifications and jobs.
  - **Filters.** "Search" is renamed "filter" everywhere (database, API, CLI, MCP). A global filter has: title, workplace (default remote only), max age in days (default 1), cap (default 250, at most 500), schedule (cron, optional) and enabled. No identifier; duplicates are allowed. It applies to every source that is on. An off filter stops fetching and its postings are hidden, not unlinked.
  - **Sources.** One page, Sources, lists the global filters and one card per source. Sources come from the plugins in code; a new one starts off (those running today stay on). A source has no filters of its own. Each plugin declares its custom fields as a Zod schema, served as JSON Schema; the page renders the form from it. LinkedIn: locations. Greenhouse, Lever, Ashby: companies, a setting of the source (which boards it downloads), not per filter. Full-list sources have none.
  - **Overrides.** Inside a source the global filters are listed collapsed. For one filter on one source the user can set the source's custom fields and the cap (no 500 limit on an override; cap only on sources that bill per record), as an override or as another search of the same filter on that source (runs and `since` are keyed by filter, source and custom set). An override can apply to every global filter on the source; it carries no title.
  - **Fetching.** A source that takes a title (LinkedIn, Wellfound) is asked once per enabled filter and custom set, on the filter's schedule or by "Fetch now". With no titled filter it does not run and its card says so. Workplace is sent to it as its remote field. Changing a filter's title or a source's custom fields resets `since` for that fetch. A full-list source re-reads its whole list on its own schedule and updates `last_seen_at` for every job still listed. A paid source cannot be switched on without a monthly ceiling; its card shows used and ceiling. Plugins whose record limit is `unknown` run by hand only, as today.
  - **Matching.** One rule set for every source: title words (link.ts) and workplace. Max age only limits what paid sources are asked for. A LinkedIn result always becomes a posting of the filter that fetched it, marked "loose match" when the title rule fails; the run reports the count. "Accept everything" on a full-list source is a filter of that source with an empty title; the classifier skips postings only such a filter matched.
  - **Removing.** Deleting a filter removes its links and schedules; raw rows stay. "Remove postings" records a dismissed mark per filter and row, and matching skips dismissed pairs. One-off fetches can be deleted by hand.
  - **TTL.** One setting for the page, default 7 days: a raw row is deleted that long after it was last seen. Never deleted: a row flagged keep, or with a submission or a draft of one (the submission manager keeps its own copy of the description). Deleting keeps a marker (source, source posting ID, posting ID, classification), so a row that returns reuses its ID and is not shown as new. On the day this ships every existing row gets `last_seen_at` set to that day.
  - **As built, where it differs from the text above.**
    - Expiry is in place, not a delete plus a marker: the raw row stays with `expired_at` set, its description emptied, its payloads and links removed, its classification and dismissals kept. A row that returns clears `expired_at`, keeps its ID and is not counted as new.
    - A row expires only when it is past the TTL, not kept, its source is on, and a later successful fetch of that source did not see it. A source that is off or failing loses nothing.
    - Himalayas and Jobicy are paged newest first and cannot be re-read whole; each sync re-reads the last TTL days, so a job there older than the TTL expires while still open. Greenhouse, Lever, Ashby, Remotive, RemoteOK and We Work Remotely are re-read whole.
    - Monthly ceiling: only switching a paid source on needs one. A paid source that was already on keeps running with none set, as decided on 2026-11-21 (the user declined to revisit it on 2026-11-22).
    - The monthly ceiling is now a setting on the Sources page (Config), stored in the database (`run_budget`, migration 0020, edited with `budget.update`, a person only), replacing `MONTHLY_RECORD_CEILING`, which is no longer read.
    - Workplace also drops paid results: a LinkedIn result labelled on-site or hybrid is not linked by a remote filter. Only the title rule gives a loose link.
    - A filter's old `sources` restriction is dropped with no replacement; its old location became a LinkedIn custom set.
    - After a fetch the classifier takes only postings that need it or whose payload changed, so whole-list re-reads do not resend every job to Jev.
    - The submission and draft exception to expiry is an extension point (`notInASubmission` in `packages/postings/src/retention.ts`), empty until the submission manager is merged.
    - **Merged with SM1 (2026-11-22).** The submission exception to expiry is now wired: `packages/postings` takes `canExpire` and the API passes `notInASubmission` (a row any submission points at never expires, whatever its state, and is not counted in `counts.expiring`), and `postings.get` still reads such a row by its ID. SM1's migrations 0008 and 0009 keep their numbers, so D72's migrations are 0010 to 0013 (not 0008 to 0011 as written above); 0010 also renames the key from `submissions` to `raw_postings`.
    - Not exercised in a browser: Fetch now and Run (they start workflows), the next-run display (needs Temporal), saving the retention setting, light mode. On the final tree `bun run typecheck` and `bun run test` pass, and `bun run lint` shows only the error already in `packages/classify/src/jev.ts`.
  - **Build order (each slice passes the three checks; code is written by subagents on a cheaper model, in `.worktrees/sources`).** (1) Rename and view: `raw_postings`, the `postings` view, read-only grants, `scope` removed. (2) Filters: rename, new fields, enabled, dismissed marks, one match rule, loose match. (3) Source settings and overrides: plugin schemas, the tables, runs keyed by custom set, `since` reset, ceiling rule. (4) Full-list re-read, `last_seen_at`, TTL sweep, keep flag, markers. (5) API, CLI and MCP surface. (6) The Sources page; the Searches page removed.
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

Freshness, roughly: live searches (Bright Data, Apify) are freshest, public feeds next, the stapply snapshot is about a day old and suits backfill. The user prefers fetching their own data over relying on someone's dataset, so stapply is one plugin among others, not the foundation.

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

Not designed here: profile overrides, per-application answers, generated documents with versions, applications and their stages, linked email threads and events. They belong to the submission manager (`SUBMISSION-MANAGER.md`).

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
4. **The job stores facts; fit is computed against a profile.** The database records what the posting says: countries allowed, whether the restriction is explicit, a degree listed as `required` or `preferred`, time zones accepted. The candidate profile (country, time zone, degree, skills) lives in the profile (submission manager; before that, in `settings`). A view, `jobs_for_me`, compares the two with the lenient rule from the earlier skill (`docs/legacy/job-searching-skill/SKILL.md`): a job is excluded only when a location restriction is explicit and leaves Brazil out, or a degree is `required` with no "or equivalent" wording. Vague or missing location stays in. Time zone only ranks. Every verdict shows the sentence behind it. A different profile gives a different view of the same data.
5. **Identity for dedupe.** If any URL of a posting points at a Greenhouse, Lever or Ashby job, the identity is `ats:<system>:<slug>:<job id>`. That is exact and it links a LinkedIn or Himalayas listing to the company's own posting. Otherwise the identity is a hash of company key and title key.
6. **When plugins disagree, trust by tier.** ATS over job board over scraper. The company's own posting wins on title, location and description. Pay and posted date fill in from whichever source has them.
7. **Versioned.** `normalizer_version` and `extractor_version` are stored per job. `renormalize` re-runs the rows whose version is old, from the dump.

Requirement extraction uses both. Rules (phrase tables and patterns, kept in a config file) run on every job: they are free, repeatable and good at location, degree, years and known skills. A language-model enricher then runs, as a Temporal activity, on jobs that matched a role, and fills in the free-form requirements. Each requirement row records which of the two produced it.

## Profile, apply page, documents, tracker, email and calendar

Moved to `SUBMISSION-MANAGER.md` on 2026-11-22 with their text unchanged: D3 to D17. Do not build them from this plan.

## Open

- The v1 milestones above are proposals.
- Which Apify actors to use once the account exists, and which proxy fetches public APIs.
- Which remote job boards are in v1.
- How to match the same job across sources (D34) without wrongly merging the same title in different cities.

## Risks

- **Cost.** Bright Data and Apify bill per record or per run. Plugins carry a record cap, and a billed run shows its cap before it starts.
- **Provider APIs unverified.** Bright Data's REST calls were checked live on 2026-11-22 (D61); any Apify actor must still be checked first.
- **AI can spend money (D32).** Posting descriptions are outside text the AI reads, and it holds tools that start paid searches. The cap and the monthly ceiling (D31) are the only limits, so both must be enforced before a run is triggered.
- **Matching jobs across sources (D34)** needs fuzzy matching on company and title, which can merge different jobs.
- **Setup weight.** Five or six containers before the app runs, where the first design had one process and one SQLite file.
- **Terms.** RemoteOK and Jobicy ask for attribution. Personal use with links kept is fine; the data should not be republished.
- **Licenses.** Ideas are taken from other projects, not code. Feashliaa's company lists are CC BY-NC 4.0; rishilahoti's code is MIT with Commons Clause; Hust is AGPL-3.0.
- **Where data lives.** The app and its plan live in this repository (the repository root). Database files stay git-ignored.
