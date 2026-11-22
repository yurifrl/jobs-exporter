# exporter

One app for the job search: fetch fresh postings from many places into a local Postgres database, filter and analyse them (pay, open to Brazil, degree required or not, skills), and ask an AI about them. The same operations are offered over an HTTP API, a CLI (`jobs`), an MCP endpoint, an AI chat and a web page. The design is `docs/designs/exporter-v1.md`; the plan and decisions are `.agents/plans/PLAN.md`.

Status: milestones M1 to M7 are built. Verified live on this machine: LinkedIn runs through Bright Data, every feed below synced, the page's tabs, schedules created in Temporal. Not yet done: the Apify plugins (no `APIFY_TOKEN` yet), the chat against a real model (no `ANTHROPIC_API_KEY` yet), and `docker compose up` end to end on this machine.

## Run it locally

Needs Bun 1.4.4, the Task runner, Docker (for Postgres and Temporal) and, for secrets, the 1Password CLI.

```sh
bun install
task envs:op     # writes .env from 1Password (git-ignored)
task db:up       # Postgres, and apply migrations
task temporal    # Temporal dev server on 127.0.0.1:7233, UI on 8233
bun run build    # build the web page (apps/web/dist), served by the API
task dev         # API and worker, detached, reading .env
```

Then open http://127.0.0.1:4400/.

`task dev` starts the API and the worker in their own sessions, so they keep running after the terminal closes. Logs and PIDs are in `.tmp/dev/`. Also: `task dev:restart` (the worker drains first; a feed sync in progress resumes on the new worker), `task dev:stop`, `task dev:status`.

The whole stack in Compose instead: `task up` (and `task down`). It has not run end to end on this machine, where `docker` wraps Apple's container tool.

## The page

| Tab | What it does |
| --- | --- |
| Sources | The global filters (title, workplace remote or any, max age, cap, schedule, on/off): Fetch now, Edit, Remove postings, Delete, and the days a raw row may go unseen before it expires, with Sweep now. Below, one card per source: switch it on or off, see what it accepts, its raw, postings and expiring counts, why it cannot run, and (feeds) its last fetch, settings and "accept everything". Open a source's global filters to override its locations (LinkedIn) or cap for one filter, add another search of the same filter, or set values for every filter on that source. Old `#filters` and `#searches` links open this tab. |
| Runs | Run history with counts and cap hits; unfinished runs refresh. The plugins table shows each source, its last success or error, and "Sync now" for feeds. |
| Postings | Stored postings with filters: text, source, filter, workplace, posted since, open to Brazil, remote scope, degree, has pay, kept only, minimum yearly USD; sort by date or pay. A posting opens its detail: description, pay, apply link, and other postings of the same job. |
| Submissions | Job applications. A list by current stage; make one from a title and company, or from a posting's page. A submission opens its detail: the employer's form fields with a value each, a mark for who wrote each value (AI or Yuri), copy buttons, "Copy all", CV text, a note, the stage buttons with the history, the stored posting it came from and its company record. |
| Companies | Company records and the people at each: role, LinkedIn link and a draft message. A company's page lists its submissions. Nothing is sent from here. |
| Insights | For the same filters: pay by normalised title (count, coverage, median and 75th percentile in yearly USD) and the most mentioned skills. |
| Tools | Every operation as a form, and the AI chat (needs `ANTHROPIC_API_KEY`). |

## Sources

| Plugin | What | How |
| --- | --- | --- |
| `linkedin.brightdata` | LinkedIn, per filter | Bright Data, capped per run (`BRIGHTDATA_API_TOKEN`). LinkedIn is never fetched from this machine. |
| `linkedin.apify`, `wellfound.apify` | LinkedIn, Wellfound | Apify. Built, not loaded until `APIFY_TOKEN` is set. |
| `himalayas.api`, `remotive.api`, `remoteok.api`, `weworkremotely.rss`, `jobicy.api` | Remote job boards | Public feeds, synced as a whole; filters link what matches. |
| `greenhouse.api`, `lever.api`, `ashby.api` | Company career boards (211, 31 and 124 boards) | Public job-board APIs, one request per board. |

A source is **off** until it is turned on (`jobs sources update --name remotive --enabled`); an off source is never fetched, scheduled or linked to filters, and the sources that ran before migration 0012 are on. A source that bills provider records (LinkedIn, Wellfound) needs `MONTHLY_RECORD_CEILING` and a person (page or CLI) to turn it on. LinkedIn takes `locations` per filter (`jobs sources putSets --source linkedin --filter-id 3 --sets '[{"custom":{"locations":["Brazil","Portugal"]}}]'`, several in one provider run); Greenhouse, Lever and Ashby take `companies` (`--settings '{"companies":["gitlab"]}'`); a feed source can accept everything (`--accept-all`).

Feeds of a source that is on sync every `FEED_SYNC_INTERVAL_HOURS` (24), spread over the interval. A sync cut short by a restart resumes from its last board or page.

## CLI

```sh
bun apps/cli/src/main.ts --help
bun apps/cli/src/main.ts postings list --open-to-brazil yes --degree not-strict --min-pay-usd 80000 --sort pay
bun apps/cli/src/main.ts feeds sync --plugin remotive.api
bun apps/cli/src/main.ts filters create --title "Site Reliability Engineer" --workplace remote
bun apps/cli/src/main.ts filters list
bun apps/cli/src/main.ts sources list
```

Agents: see `.agents/skills/job-search/SKILL.md`.

## Environment variables

Secrets come from 1Password: `.env.op` holds `op://` references only, and `task envs:op` writes `.env`. Never put a secret in a tracked file, and never print `.env`.

| Variable | Read by | Notes |
| --- | --- | --- |
| `DATABASE_URL`, `DATABASE_READONLY_URL` | api, worker, `migrate` | Host addresses (127.0.0.1:5432) in `.env`; Compose builds its own. |
| `POSTGRES_PASSWORD`, `EXPORTER_READONLY_PASSWORD` | Compose, `migrate` | Letters, digits, `-` and `_` only. |
| `TEMPORAL_ADDRESS` | api, worker | `task dev` defaults to `127.0.0.1:7233`. |
| `API_PORT`, `API_HOST` | api | Default `4400`, `127.0.0.1`. |
| `API_URL` | worker | Where scheduled runs call the API. Default `http://127.0.0.1:4400`; Compose sets `http://api:4400`. |
| `BRIGHTDATA_API_TOKEN` | worker | LinkedIn through Bright Data. |
| `APIFY_TOKEN` | worker | Loads `linkedin.apify` and `wellfound.apify`. Not set yet. |
| `ANTHROPIC_API_KEY`, `CHAT_MODEL` | api | The chat. Not set yet; everything else works without them. |
| `DEFAULT_CAP`, `DEFAULT_MAX_AGE_DAYS` | api | Defaults of a new filter (250, 1). The cap is at most 500. |
| `MONTHLY_RECORD_CEILING` | api | Optional. Unset means no monthly limit, and a source that bills provider records cannot be turned on. |
| `LINKEDIN_PRIMARY` | api | Which LinkedIn plugin a filter uses. Default `linkedin.brightdata`. |
| `APP_TIMEZONE` | api | Zone for schedules and the month. |
| `FEED_SYNC_INTERVAL_HOURS` | api | Feed schedule interval, 1 to 720. Default 24. |
| `EXPORTER_API_URL` | cli | Default `http://127.0.0.1:4400`. |

## Checks

```sh
bun run typecheck
bun run lint
bun run test     # database tests need TEST_DATABASE_URL (a throwaway Postgres)
```

No test calls a provider, a job site or a model.
