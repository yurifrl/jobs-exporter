# AGENTS

Guidance for coding agents working in this repository.

## What this is

The exporter app: job search, a local jobs database that AI can query, a profile, an apply page and an application tracker. Read `.agents/plans/PLAN.md` before doing anything; it is the plan for job search. Applying (profile, apply page, CV versions, tracker, email) is the submission manager, planned in `.agents/plans/SUBMISSION-MANAGER.md` with its own versions. SM1 (first version) is built and merged, and SM2 (personal data and the answer bank), SM3 (the CV), SM5 (pipeline, email, calendar), SM6 (agent jobs) and SM4 (reading and submitting) are built on the `submission-manager` branch (see Status); the rest is not built. Background is in `.agents/plans/RESEARCH.md`.

Status: milestones M1 to M7 are built: the API, the worker, the `jobs` CLI, the MCP endpoint and chat, the web page (Searches, Runs, Postings, Insights, Tools), schedules, and the plugins `linkedin.brightdata`, `himalayas.api`, `remotive.api`, `remoteok.api`, `weworkremotely.rss`, `jobicy.api`, `greenhouse.api`, `lever.api`, `ashby.api`, `linkedin.apify` and `wellfound.apify`. Verified live on this machine (outside Compose, `task dev` or the same by hand): LinkedIn runs through Bright Data, every feed synced, a feed sync resuming after a worker restart, Temporal schedules, and the page. Pending: `APIFY_TOKEN` (the two Apify plugins are built but not loaded), `ANTHROPIC_API_KEY` (the chat is tested only with a mock model), and `docker compose up` end to end on this machine. Run it locally with `task dev` (see README.md). The design is `docs/designs/exporter-v1.md`. SM1 (submissions with typed fields and stage history, companies and people, the copy-and-paste page) is built, merged into main and migrated, with its design in `docs/designs/submission-manager-sm1.md`: the packages `packages/submissions` and `packages/companies`, migrations 0008 and 0009, the operations `submissions.*` and `companies.*` through the API, MCP, chat and CLI, and the Submissions and Companies views of the page. SM2 (design `docs/designs/submission-manager-sm2.md`) is built in the `submission-manager` worktree: `packages/profile` (Yuri's personal data and the answer bank, each entry reviewed or not), migrations 0010 and 0011, the operations `profile.*` and `submissions.suggestions`, `fromProfile` in `submissions.setFields`, YAML export and import, and the Profile tab; it is not merged and has not run against the real database. SM3 (design `docs/designs/submission-manager-sm3.md`) is built in the same worktree: `packages/cv` (a pool of CV items, named versions with edits and frozen revisions, "Update from pool", YAML import and export in the shape of the site's `cv.yml`, the HTML and plain text renders), migrations 0012 and 0013, the operations `cv.*` and `submissions.attachCv`, and the CV tab; it is not merged, has not run against the real database, and the real CV files are not imported yet. SM5 (design `docs/designs/submission-manager-sm5.md`) is built in the same worktree, before SM4: the pipeline view (`submissions.pipeline`), `packages/mail` (Gmail threads linked to a submission, drafts, and Gmail and Calendar through the Google Workspace CLI `gws`, off unless `MAIL_ENABLED` and `CALENDAR_ENABLED` are set), migrations 0014 and 0015, `company_people.email`, the operations `mail.*` and `calendar.upcoming` (`mail.search`, `mail.link`, `mail.send` and `mail.resolveDraft` are page and CLI only), and the Pipeline, Upcoming and Mail panels; it has not run against the real database or a real mailbox. SM6 (design `docs/designs/submission-manager-sm6.md`) is built in the same worktree: agent files in `agents/` (five shipped), `packages/agents`, the workflow `agentRun` on the worker, the operations `agents.*`, the caller `agent` (an AI caller like chat and MCP), migrations 0016 and 0017 and the Agents tab, off unless `AGENTS_ENABLED` is set; it has not run against the real database or a real model. The reading half of SM4 (design `docs/designs/submission-manager-sm4.md`) is built in the same worktree: `packages/forms` (readers for Greenhouse, any other page through Firecrawl Local, and LinkedIn, which is never fetched), the operation `submissions.readForm`, the `form-reader` agent and "Read the form" on the submission page; it has not run against a real Firecrawl Local. The submitting half of SM4 (design `docs/designs/submission-manager-sm4-submit.md`, S45) is built in the same worktree: `packages/apply` (the fill plan, and the drivers: Playwright in its own container, and a Firecrawl one that is written and answers that Firecrawl Local cannot click or type), migration 0018 (`submission_attempts`, and the states `awaiting_approval`, `in_progress`, `submitted` and `failed`), the operations `submissions.requestApproval`, `submissions.preview`, `submissions.submit`, `submissions.listAttempts` and `submissions.attemptImage` (preview, submit and attemptImage are `attendedOnly`), the workflow `applyRun` on the worker, and the Apply panel of the submission page; it is off unless `SUBMIT_DRIVER` is set, was run against a real browser only on a form served by the tests, and has not run against the real database or a real employer's form. SM9 (design `docs/designs/submission-manager-sm9.md`, S62 to S66) is built and merged into main: the cover letter as one text on the submission (migration 0027), the operations `submissions.setCoverLetter`, `submissions.deleteCoverLetter` and `submissions.coverLetterHtml` (open to MCP and chat), the Cover letter tab at `#submission/<id>/cover` with a live editor, preview and text and PDF downloads, the letter in the approval fingerprint, filled into a form's cover-letter text box, paste box or file field at submit, and the `cover-letter` agent that `field-filler` calls; migration 0027 has not run on the real database and the agent has not run with a real model.

## Rules

- **No LinkedIn access from this machine or this IP address.** LinkedIn is reached only through an outside provider that fetches on its own infrastructure: Bright Data or Apify. This covers every agent tool: browsers, browser automation, the dev Chrome, the LinkedIn MCP and plain HTTP requests. There is no exception for "light" or "one-off" use. **One exception (Yuri, 2026-11-22):** for a submission Yuri started, an agent may open that job's LinkedIn apply page in the browser to read which fields it asks for. It never fills or submits there; Yuri applies himself. One page at a time, never in a batch, never for search or scraping. (Narrowed by Yuri the same day.) Everything else in this rule stands.
- **Other job sites may be fetched from this machine.** Public job boards and ATS APIs (Himalayas, Remotive, RemoteOK, We Work Remotely, Jobicy, Greenhouse, ...) are fetched directly by the app, no proxy needed. Only fetch what is needed, respect each site's rate limits, and keep the LinkedIn rule above absolute. (Changed by Yuri on 2026-11-21, D57.)
- The app drafts; Yuri approves. Never submit an application or send a message on his behalf outside the workflows built to do this (the submission manager's submit and send steps, each started by Yuri's confirmation on the web page). Those operations are hidden from MCP and chat; an agent asks for approval and hands Yuri the page link. An agent must never call them another way, such as the CLI or a direct API request: the API cannot tell a local program from Yuri, and he accepted that risk on the condition that agents follow this rule. (Changed by Yuri on 2026-11-22.)
- **Browser work.** Reading a page goes through Firecrawl Local (`https://github.com/firecrawl/firecrawl`), run as a Docker container on this machine. Filling and submitting a form goes through the submission manager's submit step only (a Playwright container or Firecrawl, set by `SUBMIT_DRIVER`), started by Yuri's click on the page. No agent drives a browser any other way. The LinkedIn rule above still applies to it. (Changed by Yuri on 2026-11-22, S45.)
- Do not fetch job data unless asked. Building or changing the tool is not a request to fetch.
- Secrets come from 1Password: `.env.op` holds `op://` references only; `task setup` writes the git-ignored `.env`. Never put a secret value in a tracked file, and never print `.env`.
- Use `bun`, not npm. Dependencies are installed with Bun, and everything runs on Bun, the Temporal worker (`apps/worker`, `bun src/worker.ts`) included (D58). Node is the worker's fallback, so packages and the worker use no Bun-only features; run the worker on Node (`node src/worker.ts`) only to get a stuck workflow's stack trace. There is no build step.

## Checks

Run all three before handing work back:

- `bun run typecheck`: TypeScript in every workspace, and `tsc -p scripts`.
- `bun run lint`: Biome.
- `bun run test`: Vitest on Node in `packages/*`, Vitest on Bun in `apps/worker`, and `bun test` in `apps/api`, `apps/cli` and `scripts/`.

## Conventions

- Plans live in `.agents/plans/`. Skills live in `.agents/skills/<name>/SKILL.md`.
- Decisions in the plan are numbered (D1, D2, ...). Refer to them by number, and mark anything not agreed as proposed.
- `docs/legacy/` is reference material, not code to extend.

## Architecture

Follow package-oriented design and locality of behavior.

- **Package-oriented design** (Bill Kennedy, Ardan Labs; [Design Philosophy On Packaging](https://www.ardanlabs.com/blog/2017/02/design-philosophy-on-packaging.html), [gotraining notes](https://github.com/ardanlabs/gotraining/tree/master/topics/go/design/packaging)). Packages provide, they don't contain: name one by what it offers (`jobs`, `profile`, `tracker`), not by a kind of thing (`utils`, `models`, `types`). Each package is usable on its own and has a small public surface. Imports go one way; two packages never import each other. Keep the entry point thin and wire packages together there.
- **Locality of behavior** ([overview](https://dev.to/ralphcone/new-hot-trend-locality-of-behavior-1g9k)). A unit's behavior should be clear from reading that unit. Group by feature, not by layer. Keep a feature's types, logic and tests next to each other. Don't add indirection (base classes, DI containers, shared helpers) just to avoid repeating a few lines. Duplicate a little before you abstract.
- Not agreed: how this maps onto the workspace layout. The layout in the design ("Repository layout") is built for M1: `apps/api`, `apps/worker`, `apps/cli` and `packages/{contract,sources,store,searches,postings,runs}` exist, the last three empty. SM1 adds `packages/submissions` and `packages/companies`, agreed by Yuri for SM1 (S32); SM2 adds `packages/profile`; SM3 adds `packages/cv`; SM5 adds `packages/mail`; SM6 adds `packages/agents`; SM4's reading half adds `packages/forms` and its submitting half `packages/apply`. For later milestones the layout is still proposed. Mark any change to it as proposed in the plan before building on it.

## Code quality skills

Installed in `.agents/skills/` (locked in `skills-lock.json`). Use them when writing or reviewing code. Package-oriented design and locality of behavior take precedence: if a skill's advice (extracting helpers, splitting small functions, DRY) conflicts with them, follow them.

- `typescript-best-practices`, `typescript-advanced-types`: TypeScript style and type design.
- `codebase-design`, `software-design-philosophy`: module boundaries, deep modules, complexity.
- `tdd`: test-first workflow.

# Plannotator
Use Plannotator inbox

# Claude

Use the expensive models to plan and the cheaper ones to write code.

- **On Fable: do not write code.** Plan, review and coordinate, and hand every implementation task to a subagent on a cheaper, more efficient model (Sonnet or Haiku).
- **On Opus: the same, but less strict.** You may implement small changes yourself. Anything larger goes to a cheaper subagent, and planning stays your main job.

