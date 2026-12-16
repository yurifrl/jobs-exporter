# Job data: research notes

Everything found on 2026-11-19 about where job data can come from and which existing projects cover it. Saved so the later build (see `PLAN.md`) does not have to redo it.

Two things came out of this work:

- **Now:** `docs/legacy/job-searching-skill/scripts/sync.py`, a small stopgap fetcher that fills a local dataset from ready-made datasets. See "The fetcher" below.
- **The app:** `PLAN.md` next to this file is the single plan for it. Not started. The app replaces the fetcher.

## The goal behind both

The user wants a dataset of roles to analyse: which of the many roles their skills fit are the most available and best paid, and how to tune the CV for them. A single job title may not be the best target. So the dataset must cover many role families, not one.

## Hard rules

- No scraping with a browser, and no scraping from the user's own IP address. Downloading a published dataset file is fine. Calling Bright Data is fine.
- LinkedIn: Bright Data by default. The user's own browser or the dev browser-agent only when they say so. Never the LinkedIn MCP.
- The user would rather fetch their own data than rely on someone's dataset. They set that aside for the "now" fetcher only.

## Sources tested

Tested with plain requests on 2026-11-19. "Direct" means a request from this machine to the job site, which the rule above forbids for regular use; these were one-off probes.

| Source | How | Result |
| --- | --- | --- |
| Greenhouse board API | `boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true` (direct) | Works, no login. All jobs of one company with descriptions. Through Bright Data's page scraper it failed with "Customer is not active". |
| Greenhouse posting page | `job-boards.greenhouse.io/<company>/jobs/<id>` through Bright Data's page scraper | Works. One posting (Wikimedia, Senior SRE) returned full text, including the list of countries it hires in. Tested once, 2026-11-19. |
| Greenhouse cross-company search | `my.greenhouse.io/jobs/search` | Needs a login. Bright Data's browser was sent to the sign-in page. |
| Ashby | `api.ashbyhq.com/posting-api/job-board/<slug>` (direct) | Works. Has `isRemote`, `workplaceType`, address. |
| Lever | `api.lever.co/v0/postings/<slug>?mode=json` (direct) | API answers; a real board was not tested (wrong test slug). |
| Himalayas | `himalayas.app/jobs/api` (direct) | Works. 117,859 jobs, cursor paging, `locationRestrictions`, `timezoneRestrictions`, salary. |
| RemoteOK | `remoteok.com/api` (direct) | Works. About 100 newest. Asks for a link back. |
| Remotive | `remotive.com/api/remote-jobs` (direct) | Works. `candidate_required_location`, salary as text. |
| We Work Remotely | RSS per category (direct) | Works. `<region>` field. |
| Jobicy | `jobicy.com/api/v2/remote-jobs` (direct) | Works. `jobGeo`, level, salary. Asks for credit. |
| Working Nomads | `workingnomads.com/api/exposed_jobs/` (direct) | Works. Small. |
| Arbeitnow | `arbeitnow.com/api/job-board-api` (direct) | Works, mostly German onsite jobs. |
| Wellfound | HTML (direct) | Cloudflare Turnstile. No public API. |
| LinkedIn | Bright Data dataset `gd_lpfll7v5hcqtkxl6l`, method `discover_by_keyword` | Works through the MCP. About 60 s per run. `location` and `remote` inputs are loose: "Worldwide" + "Remote" returned onsite offices; "Brazil" + "Remote" returned Brazil roles. Fields: `job_title`, `company_name`, `job_location`, `job_summary`, `job_description_formatted`, `job_seniority_level`, `job_employment_type`, `job_posted_date`. |
| Indeed | Bright Data dataset `gd_l4dx9j9sscpvs7no2`, method `discover_by_keyword` | Works through the MCP but slow: 10 records took almost 8 minutes. Inputs: `country`, `domain`, `keyword_search`, `location`. |
| Google `site:` search | Bright Data search | Works but poor: favors big companies, slow to index. Bing ignores `site:`. |
| Common Crawl index | `index.commoncrawl.org` | 504 timeouts on every try that day. |

## The hosted dataset (stapply)

From the `kalil0321/ats-scrapers` project. Manifest: `https://storage.stapply.ai/jobs/v1/manifest.json`. One Parquet and one CSV file per system, with row counts and checksums. Browsable at `data.stapply.ai` (not tried).

- Size on 2026-11-19: 7,663,818 jobs, 90 systems. Greenhouse 208,967; Workable 109,310; Lever 70,747; Gupy 66,946; Ashby 65,457; Y Combinator 6,296; Wellfound 5,248; We Work Remotely 641.
- Columns: `url, title, company, ats_type, ats_id, location, country_iso, region, language, lat, lon, is_remote, salary_min, salary_max, salary_currency, salary_period, salary_summary, employment_type, department, team, description, posted_at, requisition_id, apply_url, commitment, raw`.
- Tested on the Greenhouse file with DuckDB over HTTP (no full download), 15 seconds: 1,169 roles matching SRE or platform titles, 541 companies, 323 posted in the last 30 days, 1,163 with a full description.
- Weak points: `is_remote` was empty for every matched Greenhouse row, so remote must be read from `location` and `description`. Posting dates go back to 2019, so stale rows are mixed in. Only the Greenhouse file was inspected.
- Sanity check: the Brazil-remote rows included Wellhub, Sezzle, Blip and Wikimedia, which also appeared in LinkedIn results that day.

## Existing projects

| Project | What it is | License | Use |
| --- | --- | --- | --- |
| [kalil0321/ats-scrapers](https://github.com/kalil0321/ats-scrapers) | Python 3.11+, 113 scrapers, async. Also ships company lists (`ats-companies/*.csv`: Greenhouse 7,363, Ashby 4,171, Lever 2,377) and the hosted dataset. On PyPI as `ats-scrapers`. | MIT | Data now. Library is the most complete way to fetch ourselves later. |
| [ever-jobs/ever-jobs](https://github.com/ever-jobs/ever-jobs) | TypeScript on NestJS. About 1,970 plugin packages, 20,730 files, about 160 sources. REST, GraphQL, CLI, MCP. Stores: memory, SQLite (Drizzle), Postgres (Prisma). | MIT | Too big to fork. Read for designs. |
| [ever-hust/ever-hust](https://github.com/ever-hust/ever-hust) | The product on top of ever-jobs: chat, fit verdicts, tailoring, tracking. Next.js, Supabase, Stripe, Trigger.dev. Hosted at hust.so with paid tiers. | AGPL-3.0 | Ideas only. Do not copy code. |
| [Feashliaa/job-board-aggregator](https://github.com/Feashliaa/job-board-aggregator) | Python scraper and static site. Company lists for 9 systems (Greenhouse 8,333, Lever 4,368, Ashby 3,161), built from Common Crawl. | Code MIT, lists CC BY-NC 4.0 | Worker counts and tricks. Lists are personal-use only. |
| [rishilahoti/ashby-job-scraper](https://github.com/rishilahoti/ashby-job-scraper) | Node.js pipeline: discovery, fetch, normalize adapters, rules engine, diff, scheduler. | MIT + Commons Clause | Closest in size. Ideas. |
| [chrisdothtml/job-scraper](https://github.com/chrisdothtml/job-scraper) | TypeScript, runs on Bun, no dependencies, HTTP only. Greenhouse, Ashby, Workday, Lever, SmartRecruiters, Rippling, Workable. Resolves a company name or URL to its board. First release October 2026, 1 star. On npm as `@chrisdothtml/job-scraper`. | MIT | Best TypeScript fetch library found. Not run. |
| [absolutejs/job-sources](https://github.com/absolutejs/job-sources) | TypeScript adapters for Greenhouse, Lever, Ashby. Reports complete, partial or failed. Caller owns scheduling and storage. | BSL-1.1 | Good design reference. Not run. |
| [python-jobspy](https://pypi.org/project/python-jobspy/) | Python. LinkedIn, Indeed, Glassdoor and others, from your own IP. | (not checked) | Breaks the IP rule. Fallback only. |
| [d-alleyne/greenhouse-job-scraper](https://github.com/d-alleyne/greenhouse-job-scraper) | Apify actor reading Greenhouse through its API. | MIT | Not inspected. |
| [jasonku09/grill-with-ui](https://github.com/jasonku09/grill-with-ui) | One Node script and one HTML page, no dependencies, no build. State changed through small patches. | (see repo) | The style for our web page. |

Apify has many Wellfound actors (for example `nice_dev/wellfound-jobs-scraper`, `romy/wellfound-all-in-one-api`) and multi-source actors. None was tested. The user plans to open an Apify account.

## Ideas worth taking, by project

- **ever-jobs:** which source gave each field (`FieldWithProvenance`); how precise a posted date is and whether it was derived from "3 hours ago" (`DatePostedPrecision`, `DatePostedBasis`); a liveness check that returns active, expired or uncertain with a reason code; a circuit breaker per host; near-duplicate detection with MinHash; its LinkedIn plugin uses the public guest search endpoint (`/jobs-guest/jobs/api/seeMoreJobPostings/search`); its Wellfound plugin reads `__NEXT_DATA__` through a browser pool.
- **Feashliaa:** worker counts per system (50 Workday, 30 Greenhouse and Lever, 5 Ashby); Workable publishes one hourly XML feed with every customer's jobs, so no company list is needed; a recruiter-agency flag.
- **rishilahoti:** classification in a rules file (niches as term lists, weighted boosts); change detection per run (new, changed, removed); about 150 lines of Common Crawl discovery.
- **ever-hust:** jobs stored once with a separate per-user table; an explainable fit verdict that can say "don't bother"; a ghost-job radar (on their roadmap); gap analysis across many jobs.

## How the sources name things

| Field | Greenhouse | Ashby | Himalayas | RemoteOK | Remotive | LinkedIn (Bright Data) | stapply |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Title | `title` | `title` | `title` | `position` | `title` | `job_title` | `title` |
| Company | `company_name` | board slug | `companyName` | `company` | `company_name` | `company_name` | `company` |
| Location | `location.name` | `location`, `isRemote`, `workplaceType` | `locationRestrictions[]` | `location` | `candidate_required_location` | `job_location` | `location`, `country_iso` |
| Posted | `first_published` | `publishedAt` | `pubDate` (epoch) | `epoch` | `publication_date` | `job_posted_date` | `posted_at` |
| Pay | none | none | `minSalary`, `maxSalary`, `currency` | `salary_min`, `salary_max` | `salary` (text) | `job_base_pay_range` | `salary_min`, `salary_max`, `salary_currency`, `salary_period` |
| Description | `content` (escaped HTML) | `descriptionHtml`, `descriptionPlain` | `description` | `description` | `description` | `job_description_formatted` | `description` |

## The fetcher (built now)

`docs/legacy/job-searching-skill/scripts/sync.py` with config `sync.toml` in the same skill folder. Python run through `uv`, storage in DuckDB at `data/jobs.duckdb` in the skill folder (git-ignored).

- Roles are config: a name plus alternative titles, with optional excluded words. A job can match several roles.
- Three source types: `stapply` (the hosted dataset, chosen systems), `file` (any Parquet, CSV or JSON, local or URL, with a column map), `brightdata` (a dataset run, billed, off by default).
- Only rows whose title matches a role are read into the database. Re-running adds nothing twice and keeps the first-seen date.
- It refuses to contact job sites directly (a host block list), which enforces the IP rule.
- Tested on a made-up CSV: role matching, exclusion, duplicate handling, re-run, the host block. A dry run against the real config read the seven file headers. When this was written no real sync had been run. A later session ran one on 2026-11-19: `docs/legacy/job-searching-skill/data/jobs.duckdb` (about 150 MB) and an analysis of about 15,000 postings came from it. The Bright Data path has never been run; its three API calls were written from memory.

It does not yet: break descriptions into requirements, decide remote or Brazil eligibility, merge the same job across sources, or check that a posting is still open. Those belong to the app (`PLAN.md`).

## Open questions when this was written (see `PLAN.md` for the current list)

- Whether to build on `@chrisdothtml/job-scraper`, the `ats-scrapers` Python library, or our own connectors. Fetching ourselves from this machine conflicts with the IP rule, so it would need a proxy (Bright Data) in front.
- How stale and how complete the stapply data is beyond the Greenhouse file.
- Which Apify actor, if any, is worth paying for Wellfound.
- Bright Data's REST API details and the name of the token variable.
