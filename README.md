# exporter

One app for the job search: fetch fresh postings from many places into a local Postgres database, filter and analyse them (pay, open to Brazil, degree required or not, skills), and ask an AI about them. The same operations are offered over an HTTP API, a CLI (`jobs`), an MCP endpoint, an AI chat and a web page. The design is `docs/designs/exporter-v1.md`; the plan and decisions are `.agents/plans/PLAN.md`.

Status: milestones M1 to M7 are built. Verified live on this machine: LinkedIn runs through Bright Data, every feed below synced, the page's tabs, schedules created in Temporal. Not yet done: the Apify plugins (no `APIFY_TOKEN` yet), the chat against a real model (no `ANTHROPIC_API_KEY` yet), and `docker compose up` end to end on this machine.

## Run it locally

Needs Bun 1.4.4, the Task runner, Docker (for Postgres and Temporal) and, for secrets, the 1Password CLI.

```sh
bun install
task setup       # writes .env from 1Password (git-ignored); run it when secrets change
task db:up       # Postgres, and apply migrations
task run:deps    # Temporal, Firecrawl Local and Playwright too; detached, waits until healthy
bun run build    # build the web page (apps/web/dist), served by the API
task dev         # API and worker, detached, reading .env
```

Then open http://127.0.0.1:4400/.

`task dev` starts the API and the worker in their own sessions, so they keep running after the terminal closes. Logs and PIDs are in `.tmp/dev/`. Also: `task dev:restart` (the worker drains first; a feed sync in progress resumes on the new worker), `task dev:stop`, `task dev:status`.

`task run` starts every dependency and then runs the API and the worker on this machine with bun, in the foreground with their logs on the terminal (`task run:deps` starts only the dependencies; `task down` stops them). `compose.app.yaml` can run the app in Compose too, by hand. The Compose side has not run end to end on this machine, where `docker` wraps Apple's container tool.

## The page

| Tab | What it does |
| --- | --- |
| Sources | The global filters (title, workplace remote or any, max age, cap, schedule, on/off): Fetch now, Edit, Remove postings, Delete, and the days a raw row may go unseen before it expires, with Sweep now. Below, one card per source: switch it on or off, see what it accepts, its raw, postings and expiring counts, why it cannot run, and (feeds) its last fetch, settings and "accept everything". Open a source's global filters to override its locations (LinkedIn) or cap for one filter, add another search of the same filter, or set values for every filter on that source. Old `#filters` and `#searches` links open this tab. |
| Runs | Run history with counts and cap hits; unfinished runs refresh. The plugins table shows each source, its last success or error, and "Sync now" for feeds. |
| Postings | Stored postings with filters: text, source, filter, workplace, posted since, open to Brazil, remote scope, degree, has pay, kept only, minimum yearly USD; sort by date or pay. A posting opens its detail: description, pay, apply link, and other postings of the same job. |
| Submissions | Job applications. A list by current stage; make one from a title and company, or from a posting's page. A submission opens its detail: the employer's form fields with a value each, a mark for who wrote each value (AI or you), copy buttons, "Copy all", CV text, a note, the stage buttons with the history, the stored posting it came from and its company record. Above the fields, the profile entries that fit empty fields, with "Use" and "Use all"; a field with a value has "Save to profile", and a field filled from the profile shows its key. **Read the form** (beside the form link) lists the fields the page behind the link asks for, ticks the ones the submission lacks and adds them with "Add ticked fields"; nothing is saved until you add (see "Reading a form"). |
| Companies | Company records and the people at each: role, LinkedIn link and a draft message. A company's page lists its submissions. Nothing is sent from here. |
| Profile | Your personal data and saved answers, one entry per fact or answer ("Full name", "Notice period", "Why do you want to work in SRE?"), grouped by section. Each shows its key, value, where it came from and a "not reviewed" mark; an entry an AI wrote stays unreviewed, and fills no field, until you review it ("Review", "Review all"). Add, edit and delete entries; "Export YAML" and "Import YAML". `docs/profile-starter.yaml` lists the usual fields with no values. |
| CV | The page is being rebuilt for SM8 (a library of items and CVs that pick from it); until then it lists the CVs by name. A submission's page attaches a CV: a snapshot of it is kept and its text is written to the CV text. |
| Mail and calendar (on a submission, and the Submissions list) | Off until `MAIL_ENABLED` and `CALENDAR_ENABLED` are set (they need `gws`, below). The Submissions list starts with a **Pipeline** panel (counts per stage, the median days in each, conversion from applied to reply, interview and offer, replies by CV version, and what has waited over 14 days) and, with the calendar on, **Upcoming** (calendar events that name a company or person of a submission in play). A submission's **Mail** panel: "Find mail" (the Gmail search, editable; the app builds one from the company name and the people's addresses), the found threads with "Link", the linked threads (AI-made links are marked; "Read", "Unlink") and drafts (to, cc, subject, text, "Save", "Delete", **Send**, which asks once). A draft an AI wrote is marked. Nothing is sent until you click Send. |
| Agents | The agent files in `agents/` (description, inputs, tools, the agents each may call, and any error that stops one from running), a form to run one, and the recent runs. A run opens its page: inputs, every step in order (the model's text, each operation it called with a short request and result, the runs of agents it called as links), the answer, and "Cancel" while it runs; it refreshes until it ends. A submission's page has "Agents": the agents that take a submission, and the runs made for it. Off until `AGENTS_ENABLED` is set; the files stay readable. |
| Apply through the app (on a submission) | **Apply through the app**: the state, "Preview the filled form", **Submit application** (which asks once: "Send this application to <company>? This cannot be undone.") and the attempts with their outcome, reason, final address, the two screenshots and the page's text. It is also the approval screen, `#submission/<id>/apply`: when an AI has asked you to review, it is at the top with "An AI asked you to review this". With `SUBMIT_DRIVER` off, or a LinkedIn link, it says why and points to **Copy all**. |
| Insights | For the same filters: pay by normalised title (count, coverage, median and 75th percentile in yearly USD) and the most mentioned skills. |
| Tools | Every operation as a form, and the AI chat (needs `ANTHROPIC_API_KEY`). |

### Profile operations

`profile.list`, `profile.get`, `profile.set` (up to 200 entries by key), `profile.delete`, `profile.review` (the page and the CLI only; not an MCP or chat tool), `profile.exportYaml` and `profile.importYaml`, and `submissions.suggestions`. `submissions.setFields` takes `fromProfile: "<key>"` on a field to copy a reviewed entry's value. All are API routes, MCP tools (`profile_list`, ...), chat tools and CLI commands (`jobs profile list`); `profile set` and `submissions setFields` take lists of objects, which flags cannot carry, so the CLI cannot run them. An entry written from the page or the CLI is reviewed at once; one written through MCP or the chat is not, and an AI cannot replace a reviewed entry without `overwrite`. The profile tables are not readable through `sql.query`.

### CV operations

`cv.listItems` (the library of items; `notInVersionId` lists those a CV does not pick, `tag` those with a tag), `cv.listTags` (every tag in use with its count), `cv.setItems` (up to 200 items; an AI creates items and changes the text only of items it wrote itself, never yours; `tags` replaces an item's free tags, up to 10, which either caller may set), `cv.duplicateItem` (an exact copy under the id of the original plus `-v2` (`-v3` when taken), placed directly above it, an experience or project without its bullets; with `inVersionId` that CV also picks the copy above the original, which stays picked), `cv.deleteItem` (refused while a CV picks it), `cv.listVersions`, `cv.getVersion` (`snapshot` returns what was sent), `cv.createVersion` (pick library items, or fork a CV with `fromVersionId`), `cv.updateVersion` (name, submission, brief, template `site` or `classic`, section settings), `cv.deleteVersion` (what was sent stays as a snapshot), `cv.setPicks` (add, remove and order a CV's picks; by an AI the changes are marked and the CV needs your approval), `cv.review` (you settle the marks and approve; page and CLI only, like `mail.send`), `cv.exportYaml`, `cv.exportToFile` (writes the CV's YAML onto a file path saved on the CV, keeping that file's formatting; `write: "no"` saves the path after the same checks without writing the file; page and CLI only), `cv.importYaml`, `cv.html` (takes `template`), `cv.text`, and `submissions.attachCv` (stores a snapshot of the CV and writes its text to the submission; a CV that needs approval can be attached, but the submission is not sent through the app until you approve the CV and, if your review changed it, attach it again (S67); `versionId: null` detaches and leaves the text). All are API routes, MCP tools (`cv_listVersions`, ...), chat tools and CLI commands (`jobs cv listVersions`); lists are `--items '<json>'` or `--items-file <path>` (and the same for `--add`, `--remove`, `--order`, `--decisions`). The deletes carry `destructiveHint` in MCP. The CV tables are not readable through `sql.query`. The page `cv.html` returns is one standalone HTML file (no outside file); PDF is the browser's print button on it.

There is one file format for the CV: the one of the site's `_data/cv.yml`. Besides what the site's template reads, a file may have `summaries` (more summaries beside `content`, each `{title?, content, id?}`), `highlights` (`{title, content, id?}`), a `note` on a project or an experience, and a bullet written as `{text, note, id?, tags?}` instead of plain text, and, with ids, `tags` on any entry (the plain export has none); the template ignores all of these. Import a file with the CLI (the API must be running; `--text` takes the file's text):

```sh
jobs cv importYaml --name "General" --text "$(cat _data/cv.yml)"
jobs cv importYaml --target version --version-id 3 --text "$(cat _data/cv_more.yml)"
```

The first adds the CV's pieces to the library and makes the CV `General` that picks them in the file's order (`--target library` adds to the library only). The second picks into an existing CV what it lacks, nothing unpicked; a piece whose `id` exists with other text is skipped, with its bullets, and listed in the answer's `conflicts`; the rest of the file imports. Importing the same file again adds nothing. `jobs cv exportYaml --id <cv>` writes a CV back; with `--with-ids yes` it also writes each entry's id, the summaries after the first, highlights and notes, so the file reads back as the same entries. `jobs cv exportToFile --id <cv> --path /abs/path/cv.yml` saves the path on the CV and writes the file there (onto it, when it is already a CV file); later `jobs cv exportToFile --id <cv>` writes to the saved path. On the CV preview page, "Download YAML" asks where to save the file.

### Mail, calendar and pipeline operations

`submissions.pipeline`, `mail.search`, `mail.link`, `mail.unlink`, `mail.listThreads`, `mail.readThread`, `mail.setDraft`, `mail.listDrafts`, `mail.deleteDraft`, `mail.send`, `mail.resolveDraft` and `calendar.upcoming`. All are API routes and CLI commands (`jobs mail search --id 4`); all but `mail.search`, `mail.link`, `mail.send` and `mail.resolveDraft` are chat and MCP tools (`mail_listThreads`, ...). Mail and calendar go through the Google Workspace CLI `gws` on this machine, which must be logged in (`gws auth login`); nothing watches the mailbox, a search runs when someone asks for one submission. Choices that keep an AI on a short lead: `mail.search` and `mail.link` are page and CLI only, so an AI cannot search your mailbox or link a thread (you link the threads on the submission's page), `mail.readThread` takes a link's ID and not a Gmail thread ID, so only linked threads can be read, and `mail.send` is page and CLI only, as `profile.review` is; an AI writes drafts and hands you the page. A draft you wrote is changed by an AI only with `overwrite`, and an AI cannot delete it. A send runs in three steps (the draft becomes `sending`, then `gws` sends, then it is `sent`): after a timeout or an answer the app cannot trust the draft stays `sending` and the page asks you to look in Gmail and press "It was sent" or "It was not sent" (`mail.resolveDraft`). Message bodies are not stored; a link keeps the subject, the people, the date and Gmail's snippet. The mail tables are not readable through `sql.query`. A person's email address (`companies.addPerson`, `updatePerson`) is what the default search uses.

### Reading a form (SM4, reading half)

`submissions.readForm` (`POST /submissions/{id}/form/read`, `jobs submissions readForm --id 4`, the MCP and chat tool `submissions_readForm`) reads the application form behind a submission's form link, or a `url` you give, and answers with the fields it asks for: label, type, required, hint, options, and `exists` (the submission already has a field with that label). It saves nothing; add the fields with `submissions.setFields` (the page does it with "Add ticked fields"). One page per call. The reader is chosen by the link, first match wins:

| Reader | Links | How |
| --- | --- | --- |
| `linkedin` | `linkedin.com`, its subdomains, `lnkd.in` | Never fetches. Answers "link only": open the page yourself. |
| `greenhouse` | `boards.greenhouse.io` and `job-boards.greenhouse.io` job links, the `embed/job_app` form, a Greenhouse link with `gh_jid` | Greenhouse's public job API with `?questions=true`. No browser, no AI, no Firecrawl. |
| `html` | any other page | Firecrawl Local loads the page (JavaScript included) and answers with its HTML; the form controls are read from it. A login, a captcha or an applicant system's iframe gives no fields and a note that says so. |

Firecrawl Local cannot click or type, so only a form that is on the page when it loads can be read. The `html` reader needs `FIRECRAWL_URL`; without it the operation answers "Firecrawl is not configured" and the Greenhouse reader still works. With Compose the API gets `FIRECRAWL_URL=http://firecrawl:3002` and the `firecrawl` service's default token (`task run:deps` starts it). With `task dev`, start the service with `task run:deps` and set `FIRECRAWL_URL=http://127.0.0.1:3002` and `FIRECRAWL_TOKEN=exporter-local` (the service's default token, or your `FIRECRAWL_LOCAL_TOKEN`). The agent `form-reader` reads the form, adds the missing fields, and calls `field-filler`.

### Submitting through a browser (SM4, submitting half)

After you review a submission's values and click **Submit application** on its page, the app opens the employer's form in a browser, fills it from the submission's fields, presses the form's submit button and keeps the evidence. Nothing else can start it: `submissions.preview`, `submissions.submit` and `submissions.attemptImage` are `attendedOnly` (the page and the CLI only, like `mail.send`), so they are not chat or MCP tools and an agent file cannot name them. An AI asks with `submissions_requestApproval`, which sets the state to `awaiting_approval` and returns the link of the approval screen (`#submission/<id>/apply`); a later change to any value takes the submission out of that state. Your click carries the `fingerprint` of the values the page showed (a SHA-256 of the form link, every field's ID, label, type and value, and the attached CV revision), and the app refuses with "the values changed since you reviewed them" when it differs.

It is **off** by default. Turn it on with `SUBMIT_DRIVER` (API and worker):

| `SUBMIT_DRIVER` | The browser |
| --- | --- |
| `off` (default) | No Submit button. The copy-and-paste page (**Copy all**) is the way to apply. |
| `playwright` | A Playwright browser in its own container (`task run:deps` starts it; it runs `playwright run-server --unsafe` from Playwright's image in Compose). Set `PLAYWRIGHT_WS_URL` to its address: `ws://127.0.0.1:3000/` with `task dev`; Compose fixes `ws://playwright:3000/`. The image and `playwright-core` (in `bun.lock`) must be the same version, now 1.65.1. |
| `firecrawl` | The same step through Firecrawl's `actions`. Written and off: Firecrawl Local cannot click or type, so it answers "this Firecrawl cannot click or type" without calling it. It runs only when `FIRECRAWL_ACTIONS=1` says the service can. Needs `FIRECRAWL_URL`. |

The three settings: `SUBMIT_DRIVER`, `PLAYWRIGHT_WS_URL` and `EVIDENCE_DIR`.

What a run does: the worker loads the form in the browser and works out a fill plan from the page's HTML, the submission's fields and the labels (the same label rules as the form reader). It stops before the click, with the list of what is missing, when a required control has no value, when the form has no or more than one submit button, when a file named in a field is not on this machine, or when the page shows a login form or a captcha. A value that fits no control is listed and the form is still sent without it. A file control matched to a field with no file location, whose label looks like a résumé or CV, gets the attached CV version printed to a PDF in the same browser. After the click it waits up to 30 seconds for the form to go; visible errors on the page, or an HTTP error, make the attempt `failed` with the page's own words. It never opens LinkedIn: the browser is started with Chromium's `--host-resolver-rules` so no LinkedIn name resolves, redirects included (the server must be `--unsafe` for that, and the driver refuses to work with one that ignores it).

Evidence (S20), kept for every attempt: the final address, the page's text (at most 20,000 characters, in `submission_attempts.page_text`) and two PNG screenshots, the filled form before the click and the page after. The screenshots are files in `EVIDENCE_DIR` (default `.tmp/evidence` at the repository root, `/data/evidence` in Compose, a volume shared by the API and the worker), named `<submission id>/<attempt id>-before.png` and `-after.png`, mode 600; the database keeps their names. The table is not readable through `sql.query`. Only the page can load a screenshot (`submissions.attemptImage`), because it shows personal data. A `submitted` result adds the stage `applied` (set by `user`, the note "submitted by the app") unless the newest stage is already `applied` or later. A `failed` submission can be previewed and submitted again; if a failure says the form may have been sent, check before trying again.

### Agents

An agent is one YAML file in `agents/`, named like its file (`field-filler.yaml`): its instructions, the operations it may call and the other agents it may call. A run executes the file on the app's own Temporal worker (the workflow `agentRun`) and keeps a record: what it was asked, each step, and its answer. It has no power of its own: it calls the same operations as the chat, over HTTP, as the caller `agent`, so everything the chat cannot do an agent cannot do. What it writes is marked as AI's, it cannot overwrite what you typed, the profile entries it adds wait for your review, and it cannot send or submit (`mail.send` is not a tool it can have; nor are `mail.search` and `mail.link`). Limits: at most 8 tool calls run per model reply, at most 10 child runs in a whole tree, at most 3 top-level runs running at once (`agents.run` then answers `TOO_MANY_REQUESTS`), and a ceiling on the tokens one run uses, `AGENT_MAX_TOKENS` on the worker (default 400000). This is the default runtime (`AGENTS_RUNTIME=local`); with `AGENTS_RUNTIME=substrate` agents run in ax sandboxes instead (below).

```yaml
name: field-filler            # must equal the file name: lower case letters, digits, dashes
description: Fill a submission's fields from the personal data store
inputs:                       # types: text, number, yes_no; required defaults to false
  submissionId: { type: number, description: The submission to fill, required: true }
model: default                # the chat's model (CHAT_MODEL), or a model ID
maxSteps: 12                  # model calls, 1 to 40, default 12
tools:                        # operations of the contract; not attended-only ones, not agents.*
  - submissions.get
  - submissions.setFields
agents:                       # other agent files it may call, each as the tool agent_<name>
  - answer-writer
instructions: |
  You fill the fields of one job application ...
```

The first message to the model is the inputs as `name: value` lines; the run's answer is the model's last text. An input named `submissionId` (a number) ties the run to a submission. A file that does not validate (bad YAML, an unknown or attended-only tool, an agent that is not there, a call cycle) is listed with its error and cannot run. Limits: agents may call agents three levels deep, no agent may reach itself, a tool result over 20,000 characters goes back to the model cut, and a run that is still asking for tools at `maxSteps` ends failed. Six are shipped: `field-filler`, `answer-writer`, `cv-tailor`, `company-brief`, `follow-up-writer` and `form-reader`.

Operations: `agents.list`, `agents.get`, `agents.run`, `agents.getRun`, `agents.listRuns` and `agents.cancelRun`, as API routes, chat tools, MCP tools (`agents_run`, ...) and CLI commands (`jobs agents run --name field-filler --inputs '[{"name":"submissionId","value":"12"}]'`). With `AGENTS_ENABLED` unset `agents.run` answers `PRECONDITION_FAILED` and `agents.list` and `agents.get` still work, so the chat or Claude Code can read an agent and do the same task itself from its instructions. A run needs `ANTHROPIC_API_KEY` and `CHAT_MODEL` in the worker's environment; the worker reaches the API at `API_URL`. The three agent tables are not readable through `sql.query`.

### Agents in sandboxes (the substrate)

With `AGENTS_RUNTIME=substrate` an agent runs as a **chat** in its own ax sandbox on the home cluster instead of on the worker (design `docs/designs/substrate-agents.md`, S68 to S77, proposed). The harness in the sandbox is Claude Code or omp; it reaches the app only through an MCP server in the sandbox, whose calls the **substrate host** (`apps/substrate`) checks against the agent file and sends to the API as the caller `agent`. The Agents tab becomes a chat window: start a chat from an agent file or a blank one (page and CLI only), watch it think and call tools, queue messages, Stop, Retry, Pause, Continue and Delete. An agent may start other agents (`agents_start` and friends), each a chat under its parent.

Agent files gain `harness` (`claude-code` or `omp`), `shell` (default false: only the MCP tools), `maxTurnMinutes` (1 to 240, default 30), `schedule` and `webhook`:

```yaml
schedule:                 # a chat on a cron expression, read in APP_TIMEZONE
  cron: "0 8 * * 1-5"
  message: Prepare notes for today's interviews.
  inputs: { submissionId: 12 }
webhook: true             # POST /hooks/agents/<name> starts a chat
```

A schedule is a Temporal Schedule `exporter-agent-<name>` (reconciled with the others) that asks the API to start the chat as `schedule`; it skips a run while the last one is still working. The webhook is `POST /hooks/agents/<name>` with `Authorization: Bearer <AGENT_WEBHOOK_TOKEN>` and `{"text": "...", "inputs": {...}}`; it answers `202 {chatId, url}`, `401`, `404` (off, unknown agent or no `webhook: true`), `429` (30 calls an hour per agent, or no room) or `503` (the substrate is off or out of reach). The API listens on 127.0.0.1, so only programs on this machine can call it. A scheduled or webhook chat ends on its own after 30 idle minutes (its sandbox deleted, the transcript kept); the chat list's "Unattended" filter shows them, unread until opened.

Running it, on the Mac that has `ax` and the kube context:

```sh
# in .env, besides the usual
AGENTS_ENABLED=1
AGENTS_RUNTIME=substrate
AX_SERVER=http://ax.example.com:18080   # optional; ax's control calls skip its kubectl tunnel
CHAT_MODEL=claude-haiku-5-5             # the model of an agent file with model: default
task dev                                # starts the substrate host too (log .tmp/dev/substrate.log)
```

The page's substrate line says whether chats can start (off, host down, cluster out of reach, or "N of 3 sandboxes in use"). Cluster checks run by hand against a stack on a throwaway database, with the host started with `SUBSTRATE_TASK_PREFIX=exporter-test-`: `task substrate:smoke -- basic | stream | stop | restart | pause | room | omp | agent-file | subagents | webhook` (`agent-file` and `webhook` need the API and host started with `AGENTS_DIR=apps/substrate/test/agents`; `webhook` needs `AGENT_WEBHOOK_TOKEN` set for the API and the script). Each deletes the chats and tasks it made.

## Sources

| Plugin | What | How |
| --- | --- | --- |
| `linkedin.brightdata` | LinkedIn, per filter | Bright Data, capped per run (`BRIGHTDATA_API_TOKEN`). LinkedIn is never fetched from this machine. |
| `linkedin.apify`, `wellfound.apify` | LinkedIn, Wellfound | Apify. Built, not loaded until `APIFY_TOKEN` is set. |
| `himalayas.api`, `remotive.api`, `remoteok.api`, `weworkremotely.rss`, `jobicy.api` | Remote job boards | Public feeds, synced as a whole; filters link what matches. |
| `greenhouse.api`, `lever.api`, `ashby.api` | Company career boards (211, 31 and 124 boards) | Public job-board APIs, one request per board. |

A source is **off** until it is turned on (`jobs sources update --name remotive --enabled`); an off source is never fetched, scheduled or linked to filters, and the sources that ran before migration 0012 are on. A source that bills provider records (LinkedIn, Wellfound) needs a monthly record limit (a setting under Config on the Sources page, `jobs budget update --ceiling 2000`, stored in the database) and a person (page or CLI) to turn it on. LinkedIn takes `locations` per filter (`jobs sources putSets --source linkedin --filter-id 3 --sets '[{"custom":{"locations":["Brazil","Portugal"]}}]'`, several in one provider run); Greenhouse, Lever and Ashby take `companies` (`--settings '{"companies":["gitlab"]}'`); a feed source can accept everything (`--accept-all`).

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

Secrets come from 1Password: `.env.op` holds `op://` references only, and `task setup` writes `.env`. Never put a secret in a tracked file, and never print `.env`.

If you have more than one 1Password account, set `OP_ACCOUNT` (its sign-in address) and `task setup` passes it to `op inject --account`.

| Variable | Read by | Notes |
| --- | --- | --- |
| `DATABASE_URL`, `DATABASE_READONLY_URL` | api, worker, substrate (`DATABASE_URL`), `migrate` | Host addresses (127.0.0.1:5432) in `.env`; Compose builds its own. |
| `POSTGRES_PASSWORD`, `EXPORTER_READONLY_PASSWORD` | Compose, `migrate` | Letters, digits, `-` and `_` only. |
| `TEMPORAL_ADDRESS` | api, worker, substrate | `task dev` defaults to `127.0.0.1:7233`. |
| `API_PORT`, `API_HOST` | api | Default `4400`, `127.0.0.1`. |
| `API_URL` | worker | Where scheduled runs and agent runs call the API. Default `http://127.0.0.1:4400`; Compose sets `http://api:4400`. |
| `BRIGHTDATA_API_TOKEN` | worker | LinkedIn through Bright Data. |
| `APIFY_TOKEN` | worker | Loads `linkedin.apify` and `wellfound.apify`. Not set yet. |
| `ANTHROPIC_API_KEY`, `CHAT_MODEL` | api, worker | The chat (api) and agent runs (worker; Compose passes both). Not set yet; everything else works without them. |
| `DEFAULT_CAP`, `DEFAULT_MAX_AGE_DAYS` | api | Defaults of a new filter (250, 1). The cap is at most 500. |
| `LINKEDIN_PRIMARY` | api | Which LinkedIn plugin a filter uses. Default `linkedin.brightdata`. |
| `APP_TIMEZONE` | api | Zone for schedules and the month. |
| `ALLOWED_HOSTS` | api | Optional. Comma list of public hostnames (no port means the default port) accepted as `Host` and `Origin` (http and https) besides loopback, for example `exporter.example.com` behind a gateway that ends TLS. |
| `AGENT_MAX_TOKENS` | worker, substrate | The most tokens (input and output, every model call) one agent run, or one turn of a sandbox chat, may use before it fails. Default `400000`. |
| `AGENTS_ENABLED` | api | `1` or `true` lets `agents.run` start runs. Off by default (a run spends model tokens and writes through the API); reading the agent files works either way. |
| `AGENTS_DIR` | api, worker, substrate | The folder of agent files. Default `agents/` at the repository root; the Dockerfiles copy it to `/app/agents`. |
| `MAIL_ENABLED`, `CALENDAR_ENABLED` | api | `1` or `true` turns on the `mail.*` operations and `calendar.upcoming`. Off by default and off in Compose (the containers have no `gws`). |
| `FIRECRAWL_URL`, `FIRECRAWL_TOKEN` | api | Where Firecrawl Local is (only loopback, `localhost` and `firecrawl` hosts are accepted) and its bearer token. Unset: the `html` form reader answers "Firecrawl is not configured". Compose sets both for the `firecrawl` service. |
| `SUBMIT_DRIVER` | api, worker | `off` (default), `playwright` or `firecrawl`: the browser of the submit step. `playwright` needs `PLAYWRIGHT_WS_URL`, `firecrawl` needs `FIRECRAWL_URL`; a missing one stops the process at start. |
| `PLAYWRIGHT_WS_URL` | api, worker | The address of the Playwright container's server, `ws://127.0.0.1:3000/` or `ws://playwright:3000/` (only this machine and the `playwright` service are accepted). |
| `EVIDENCE_DIR` | api, worker | Where the screenshots of attempts are kept. Default `.tmp/evidence` at the repository root; Compose uses a shared volume at `/data/evidence`. |
| `APP_URL` | api | The address the approval link starts with. Default `http://127.0.0.1:<API_PORT>`. |
| `FIRECRAWL_ACTIONS` | worker | `1` says the Firecrawl service can click and type, so the `firecrawl` driver may run. Default off (Firecrawl Local cannot). |
| `GWS_PATH` | api | The Google Workspace CLI binary. Default `gws`. |
| `FEED_SYNC_INTERVAL_HOURS` | api | Feed schedule interval, 1 to 720. Default 24. |
| `EXPORTER_API_URL` | cli | Default `http://127.0.0.1:4400`. |
| `AGENTS_RUNTIME` | api | `local` (default: agent runs on the worker) or `substrate` (sandbox chats on ax; `task dev` then starts the substrate host). |
| `SUBSTRATE_MAX_SANDBOXES` | api, substrate | Chats holding a sandbox at once, 1 to 20. Default 3. |
| `AGENT_WEBHOOK_TOKEN` | api | Optional, at least 32 characters, from 1Password. The bearer token of `POST /hooks/agents/<name>`; unset, webhooks are off. |
| `AX_SERVER` | substrate | Optional. The ax server every `ax` call names with `--server` (`http://ax.example.com:18080` in the tailnet); unset, ax reaches the cluster through its own kubectl tunnel. `ax ssh` opens its own port-forward either way. |
| `AX_PATH`, `AX_CONTEXT` | substrate | The `ax` program (default `ax`) and the kube context (default `admin@talos-default`; `none` names no context, so ax and its kubectl use the pod's service account, as in the cluster). |
| `SUBSTRATE_TASK_PREFIX`, `SUBSTRATE_TASK_MEMORY`, `SUBSTRATE_IMAGE` | substrate | A chat's task is `<prefix><chat id>` (default `exporter-chat-`; smoke checks use `exporter-test-`), its memory (default `2Gi`) and the image (pinned by digest). `SUBSTRATE_GATEWAY` may only be `claude-code`. |

## Checks

```sh
bun run typecheck
bun run lint
bun run test     # database tests need TEST_DATABASE_URL (a throwaway Postgres)
```

No test calls a provider, a job site or a model.

## Known limits

- **One user.** The app has no login and holds one person's profile, CV and applications.
- **Brazil is built into the job filters.** The classifier decides whether a role is open to someone in Brazil, and the filters are named for it (`openToBrazil`, `--brazil`, `--near-brazil-time`). For a user elsewhere these verdicts do not apply; making the country a setting is not built.

## License

[CC BY-NC-SA 4.0](LICENSE) (Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International). You may use, change and share this project for non-commercial purposes, with credit, and anything you build from it must be shared under the same license. Commercial use is not allowed. Because of that restriction this is a source-available project, not open source as the Open Source Initiative defines it.

## References

Projects and sites looked at for ideas. Not dependencies.

### Job aggregators and scrapers

- [Job Board Aggregator](https://github.com/Riley-Dorrington/job-board-aggregator) ([live page](https://riley-dorrington.github.io/job-board-aggregator/)): aggregates postings from several job boards into one static page.
- [ever-jobs](https://github.com/ever-co/ever-jobs): open source job scraper and aggregator from Ever.
- [ats-scrapers](https://github.com/kalil0321/ats-scrapers): scrapers for applicant tracking system boards.
- [greenhouse-job-scraper](https://github.com/d-alleyne/greenhouse-job-scraper): scrapes Greenhouse job boards.
- [Best open source job scrapers](https://scrapfly.io/blog/posts/best-open-source-job-scrapers) (Scrapfly): survey of open source job scrapers.

### Job search and application tools

- [Hust](https://hust.so/) ([jobs](https://app.hust.so/jobs), [inbox](https://app.hust.so/inbox)): job search and application tracker with an inbox. Open source part: [ever-hust](https://github.com/ever-co/ever-hust).
- [Stapply](https://www.stapply.ai/): job search and apply service.
- [WhatRunsIndia jobs](https://jobs.whatrunsindia.com/?remote=true): remote jobs board, as an example of a filtered board.

### CV

- [FlowCV](https://flowcv.com/): online CV builder.

### Providers

- [Apify integrations settings](https://console.apify.com/settings/integrations): where the Apify token and integrations are set (`APIFY_TOKEN`).
