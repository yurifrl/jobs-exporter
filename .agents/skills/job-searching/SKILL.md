---
name: job-searching
description: This skill should be used when the context is job search — searching LinkedIn, Greenhouse or Indeed for roles, finding job postings, comparing roles, matching openings against Yuri's CV and profile, building or querying the local dataset of roles, analysing which roles are most available or best paid, or tuning the CV for a role. Bundles a sync script that fills a local dataset from ready-made job datasets and Bright Data. Defaults to remote roles, filters out roles Yuri is ineligible for, and self-improves when Yuri shares new facts about himself or the roles he wants.
---

# Job Searching

Find, collect and compare job postings, and use them to decide which roles to target and how to tune the CV.

## Two ways to work

Pick by what Yuri asks:

| Yuri wants | Use |
| --- | --- |
| A look at what is open right now, a specific posting, a quick comparison | **Live search** with the Bright Data MCP (sections "Sources" and "LinkedIn rule") |
| The market picture: which roles are most available or best paid, what they require, how to tune the CV | **The local dataset** (section "Dataset workflow") |

Never contact a job site directly from this machine, with or without a browser, for bulk work. Use published datasets and Bright Data. The dev Chrome is for light one-off reads only.

## Defaults

- **Filter**: remote roles. Be lenient on location: keep a role unless the posting very explicitly excludes Brazil (see Eligibility filtering).
- **Target role**: see Profile > Roles wanted.
- **CV**: `~/Workdir/Yuri/yurifrl.github.io/_data/cv.yml` (repo `yurifrl/yurifrl.github.io`, separate repo). Read it when comparing roles, judging fit, or tailoring anything. The repo also has `.agents/skills/resume-*` for tailoring and ATS work, and `pages/resume`.

## What to report for every role

Always state, per role:

1. **Remote?** Fully remote, hybrid, or onsite.
2. **Worldwide?** Open to any country, or restricted to listed countries/regions/time zones.
3. **Brazil-eligible?** Yuri lives in Brazil. Say yes, no, or unverified, and why (explicit country list, "US only", employer-of-record or contractor wording, time-zone requirement, work-authorization or relocation wording).
4. **Education requirement.** Yuri has no formal degree (see Profile). Note any degree requirement and whether it is strict ("Bachelor's required") or soft ("or equivalent experience").

## Search countries and time zone

- Do not pass a country or location filter to a search unless the tool requires one. The goal is companies from anywhere that hire remote.
- If a filter is required, use Brazil, US, Canada and UK.
- Time zone is a nice-to-have, not a filter: favor roles within about +3/-3 hours of Yuri's time zone (Brazil, GMT-3). Use it only to rank or compare roles, never to exclude one.

## Eligibility filtering

Be lenient. Exclude a role only when the posting is very explicit that other countries are not allowed, for example "US only", "must reside in Canada", "EU residents only", "must be authorized to work in the US" with no remote-contractor option. Remote roles stay for Brazil unless one of those explicit statements is present.

Do NOT exclude for:

- A vague or missing location ("Remote", "Remote - Americas", "Remote - LATAM", a US HQ with no residency rule).
- A time-zone preference or overlap-hours expectation.
- Employer-of-record or contractor wording, which usually allows Brazil.
- A soft or "or equivalent experience" degree clause.

Drop only: roles that are not remote (hybrid/onsite outside Brazil), roles with an explicit country/region restriction that excludes Brazil, and roles with a strict degree requirement and no experience-equivalent clause.

Keep roles that are unverified, but mark them **unverified** and say what to check. List dropped roles in a short "Filtered out" section with the one-line reason, so the user can overrule a filter. Never silently drop.

## Profile

Facts about Yuri used for fit and filtering. This section is the source of truth and grows over time (see Self-improvement).

- **Location**: Brazil.
- **Education**: no formal degree. Experience-based.
- **Seniority**: Staff Site Reliability Engineer, about 15 years of experience.
- **Core skills**: Kubernetes (AWS EKS), GitOps (ArgoCD, Helm, Crossplane), Terraform, Go, Python (used regularly in production), Elixir, Rust, TypeScript, AI agent infrastructure, cost optimization, load testing and capacity planning, incident response.
- **Staff scope**: built Flutter Brazil's SLO and incident-response practice; hosts a weekly incident-learning session and a monthly platform forum with developers (features built from it); led the Watch Tower portal and event war rooms; led SRE work on Deloitte NIST/LGPD assessments using Wiz.
- **Notable**: open-source author of Tennon (Kubernetes-native control plane for MCP servers). Cut cluster cost 37% at Flutter Brazil through a 9.7x traffic peak.
- Full detail lives in the CV file above. Re-read it rather than trusting this summary when they might differ.

### Roles wanted

- Staff / Senior SRE
- Platform engineering
- AI agent infrastructure


## Suggesting CV changes (Plannotator Inbox)

Never edit the CV file directly to tailor it for a role. To suggest a change, send it through the Plannotator Inbox: call the `plannotator_inbox` tool with `action: "send_message"`, put each proposed change in its own `:::question` block (with a `Recommended:` line, the role it targets and why), and attach the CV file with `attachments`. Keep working, then apply only what Yuri approves when the reply arrives (or read it with `read_thread`). Run `plannotator inbox --help` for the exact syntax.

## Self-improvement

This skill improves itself. Whenever Yuri shares something new during a job-search conversation, update this file in the same turn:

- Facts about him.
- Roles, industries, seniority, companies or stacks he wants or rejects go in **Roles wanted** or **Dealbreakers and preferences**.
- A new eligibility rule or filtering lesson (a posting pattern that meant "not Brazil-friendly", a better query, a source that works) goes in **Eligibility filtering** or **Gotchas**.
- A correction to anything above replaces the old line instead of adding a contradicting one.

Rules:

- Edit this source file (`.agents/skills/job-searching/SKILL.md` in the Obsidian repo (`~/Obsidian`)), never a cache copy.
- Save only what Yuri said or what the CV states. Do not infer or invent profile facts.
- Keep entries short and current. Merge duplicates and drop stale items.
- Tell Yuri in one line what was added, then continue the task.
- Commit and push the change following the Obsidian repo instructions (`AGENTS.md`).

## Sources

- Google is a poor discovery source: slow to index, and it favors big companies, so startups and small companies are missing. Do not rely on it.
- Greenhouse has no search across companies. Each company has its own board (`job-boards.greenhouse.io/<company>`). Discover companies from other sources (job aggregators, startup lists, remote job boards, company career pages) and read their boards directly.
- Open question: whether the `boards-api.greenhouse.io` JSON endpoint is usable. Through Bright Data it failed with "Customer is not active". Re-test before relying on it.
- LinkedIn: follow the LinkedIn rule below.
- Indeed: use Bright Data's Indeed job listings scraper (dataset `gd_l4dx9j9sscpvs7no2`, methods `collect_by_url`, `discover_by_keyword`, `discover_by_url`). Check its inputs with `get_scraper_details` first. Each record is billed, so use a small `limit_per_input`. Same eligibility rules apply.


## LinkedIn rule

LinkedIn bans automated accounts, so never risk Yuri's account. Do every LinkedIn interaction like a human, in this order of preference:

1. **Bright Data (default).** Use its LinkedIn tools. This is the preferred way.
2. **Yuri's own browser**, only when Yuri says to use it.
3. **The dev browser-agent**, only when Yuri says to use it.

When Yuri names a method, use exactly that one. Never use the LinkedIn MCP (`mcp-server-linkedin`) or any other tool that acts through Yuri's logged-in LinkedIn session.

## Browser (dev Chrome)

Yuri keeps a dev Chrome open with remote debugging on `127.0.0.1:9222`. This is background, not a requirement: Bright Data and the other sources stay the default.

When a task needs a browser (a logged-in page, a search page that scraping can't reach, something Yuri asks to see on screen):

- Prefer this dev Chrome over launching a new browser. Check its open tabs first with `curl -s http://127.0.0.1:9222/json/list`.
- Reuse an existing tab when one already fits (same site or search) instead of opening a duplicate. Navigate it or read it.
- Use tab groups if they help organize several related tabs (for example one group per source or per search), and only when there are enough tabs to need it.
- Respect the LinkedIn rule above: only drive LinkedIn in the browser when Yuri says to.
- **Never run heavy or bulk automation in this browser** (loops over many pages, scraping whole result lists, rapid repeated clicks or navigation, high-volume requests). It holds Yuri's logged-in sessions, and automated behavior can get an account flagged, struck or banned. Use it only for light, one-off tasks: read a page, open a tab, look at one result. Act at human pace, with pauses between actions. Do bulk collection through Bright Data instead.

## Dataset workflow

The skill bundles a fetcher. All paths are relative to this skill folder.

| File | What it is |
| --- | --- |
| `scripts/sync.py` | The fetcher. Self-contained: run it directly, `uv` installs what it needs. |
| `sync.toml` | Its config: roles and sources. Change this, not the script. |
| `data/jobs.duckdb` | The dataset. Git-ignored. Created by the first sync. |
| `~/Obsidian/.agents/plans/job-exporter/RESEARCH.md` | Sources tested, projects reviewed, field names per source. Read before adding a source. |
| `~/Obsidian/.agents/plans/job-exporter/PLAN.md` | Design for a larger system later. Not built. |

### Step 1: check what exists

```
scripts/sync.py status
```

It shows counts per source and per role and when each source was last seen. If there is no dataset yet, or it is old, tell Yuri and ask before fetching.

### Step 2: set the roles with Yuri

A role is a name plus every title it goes by, in `sync.toml`:

```toml
[roles.sre]
titles = ["site reliability", "sre", "production engineer", "engenheiro de confiabilidade"]
exclude = ["manager", "intern"]     # optional
```

- A title matches as a whole phrase, case-insensitive. Start an entry with `re:` to write a regular expression.
- A job can match several roles. Roles are independent, so add a new one for a different kind of job instead of stretching an existing one.
- The goal is breadth: Yuri wants to compare the many roles his skills fit, not only SRE. When he names a role or a title, add it. When a query shows a title that clearly belongs to a role and is missing, propose adding it.
- `enabled = false` on a role or a source switches it off without deleting it.

### Step 3: sync, only when Yuri asks

```
scripts/sync.py sync --dry-run            # what would be read; fetches no job rows, spends nothing
scripts/sync.py sync                      # fetch every enabled source
scripts/sync.py sync --source stapply     # one source
scripts/sync.py sync --limit 50           # cap rows per source, for a trial
```

- **Do not run a sync unless Yuri asks for data.** Building, changing or explaining the tool is not a request to fetch.
- Always run `--dry-run` first and report it. For Bright Data it prints the most records a run can bill.
- Re-running is safe: nothing is added twice and each job keeps its first-seen date.
- Changing roles needs a new sync, because only rows that match a role are stored.

Sources, set in `sync.toml`:

- `stapply`: the hosted dataset from the ats-scrapers project, one file per system. On by default for Greenhouse, Lever, Ashby, Workable, Wellfound, Y Combinator and Gupy. Free. About a day old.
- `file`: any Parquet, CSV or JSON file, local or URL, with a `[sources.NAME.map]` table that maps the common columns to the file's own.
- `brightdata`: a Bright Data dataset run. LinkedIn is configured and **off** because it bills per record. Turn it on only when Yuri says so. This path has never been run: the API calls and the token variable name (`token_env`) need checking on first use.

The script refuses to contact job sites directly (LinkedIn, Greenhouse, Lever, Ashby, Indeed, Wellfound and others). Do not work around that.

### Step 4: query

```
scripts/sync.py query "SELECT ..."          # tab-separated
scripts/sync.py query "SELECT ..." --json
```

Read-only DuckDB SQL. Table `jobs`, one row per posting per source:

`source, url, title, company, location, country_iso, is_remote, salary_min, salary_max, salary_currency, salary_period, employment_type, department, description, posted_at, apply_url, raw, roles, first_seen, last_seen`

`roles` is a list, so use `unnest(roles)` to count per role. `raw` is the posting as the source gave it. Table `sync_runs` has the run history.

Starting points:

```sql
-- how many open roles per role family, recent only
SELECT role, count(*) AS jobs, count(DISTINCT company) AS companies
FROM (SELECT unnest(roles) AS role, company, posted_at FROM jobs)
WHERE try_cast(posted_at AS TIMESTAMPTZ) > now() - INTERVAL 60 DAY
GROUP BY 1 ORDER BY 2 DESC;

-- pay per role, where pay is given (check currency and period before comparing)
SELECT role, salary_currency, salary_period, count(*) AS n,
       median(salary_min) AS med_min, median(salary_max) AS med_max
FROM (SELECT unnest(roles) AS role, * FROM jobs)
WHERE salary_max IS NOT NULL GROUP BY 1,2,3 HAVING count(*) >= 20 ORDER BY med_max DESC;

-- how often a skill is asked for in one role
SELECT count(*) FILTER (WHERE description ILIKE '%kubernetes%') * 100.0 / count(*) AS pct
FROM jobs WHERE list_contains(roles, 'sre');
```

### Step 5: read the data honestly

Known limits, to state whenever they affect an answer:

- **The remote flag is unreliable.** `is_remote` was empty for Greenhouse rows. Work out remote from `location` and `description`.
- **Stale rows are mixed in.** Posting dates go back years. Filter by `posted_at` and say which window was used.
- **Pay is sparse and uneven.** Many postings give none, and those that do skew to places with pay-transparency laws (mostly the US). Never sum or compare across currencies or periods without converting. Report how many rows a pay figure rests on.
- **The same job can appear twice**, once per source. Count distinct `company` and `title` when it matters.
- **Coverage is what the sources crawled**, which is company job boards. LinkedIn and Indeed are missing unless the Bright Data source was run.
- **Role matching is by title only.** A title can be wrong or broad. Sample titles for a role before trusting its counts.
- The dataset stores what postings say. Remote and Brazil eligibility, degree requirements and fit still follow "What to report for every role" and "Eligibility filtering" above, read from the description.

### Step 6: use it for the CV

The point of the dataset is to choose which roles to target and to tune the CV for them. Compare what the well-paid, plentiful roles ask for against the CV (path in "Defaults"), and name the gaps and the strengths. Suggest CV changes through the Plannotator Inbox, never by editing the CV directly (section "Suggesting CV changes").

### Extending the fetcher

- A new dataset file: add a `file` source with a column map. No code.
- A new kind of source: add a loader function in `scripts/sync.py` next to `load_file` and `load_brightdata`, and a `type` for it in `expand_sources`. Keep the rule: published datasets or Bright Data only, no direct requests to job sites.
- Record what was learned in `~/Obsidian/.agents/plans/job-exporter/RESEARCH.md`.
