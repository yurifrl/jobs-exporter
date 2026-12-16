# Submission manager: what was asked, what was built, what was not

Written 2026-11-23. The plan with every numbered decision (S1 to S45) is `.agents/plans/SUBMISSION-MANAGER.md`. Each version's design is in `docs/designs/submission-manager-sm*.md`.

"Built" below means: the code is merged into `main`, and typecheck, lint and the automated tests pass. It does not mean it was tried by hand. What was never tried for real is listed under "Not proven" at the end.

## What you asked for

From your first message and your answers since.

| # | Request | Where it landed |
| --- | --- | --- |
| 1 | A tool that manages job applications like a sales pipeline; a "second brain and buddy" that makes applying faster and leaves you better prepared for interviews | All versions |
| 2 | A **submission** as the core entity: one job application, with a dynamic typed form filled from your data; you or an AI can edit and add fields | SM1 |
| 3 | Never do anything automatically; always suggest and ask for your confirmation | Every version: page-only operations, review flags, no overwrite of what you typed |
| 4 | Available through MCP, the API and the web page | Every operation, plus the chat and the CLI |
| 5 | A company profile with its people (recruiter, CTO, likely colleagues), each with a LinkedIn link and a custom message; nothing sent automatically | SM1 |
| 6 | Copy-and-paste mode: "basically a form filler"; one call that prints the fields and values as text | SM1 |
| 7 | Values stored in a values table, not as JSON | SM1 |
| 8 | A dynamic database of your personal information, with a human in the loop for additions | SM2 |
| 9 | An answer bank: answers reused only after you reviewed them | SM2 |
| 10 | The CV as its own entity: a pool, named versions with your edits, Update like a rebase, a frozen copy per submission, YAML import and export, HTML that looks like `yurifrl.dev/cv`, templates in a folder | SM3 |
| 11 | A job that adapts the CV for a posting | SM6 (`cv-tailor`) |
| 12 | Provider plugins: one file per provider, finds a form's fields, API first, browser as fallback | SM4 reading |
| 13 | A form behind a login or captcha: the agent asks you to log in or solve it | Not built (see "Not built") |
| 14 | Submit with one click after you see the values; approval on the page only; the AI asks for approval and gives you the link; approval tied to the values you saw | SM4 submitting |
| 15 | Batch approval, configurable per provider; never for LinkedIn | Not built |
| 16 | LinkedIn: show the link only; an agent may read one apply page's fields, never fill or submit | SM4: LinkedIn is never opened (stricter than you allowed) |
| 17 | All browser work through Firecrawl Local, in a Docker container | Container built and running |
| 18 | Since Firecrawl Local cannot click or type: a second, configurable tool for submitting, with a Firecrawl version written and left off | SM4 submitting |
| 19 | Email: find the mail for a submission, drafts, and the app sends after your click | SM5 |
| 20 | Pipeline views (conversion, time in stage, replies per CV version) and a calendar | SM5 |
| 21 | Agent jobs: one file per agent, agents calling agents, behind a switch; with the switch off the main agent does the same task from the same file | SM6 |
| 22 | Agents running on your ax substrate, sandboxed | Not built: you chose "inside the app first, ax later" (S44) |
| 23 | Features that can be turned on and off in a config | Switches for mail, calendar, agents, submitting, form reading |
| 24 | Evidence kept after a submit: final address, page text, screenshot | SM4 submitting |
| 25 | Architectural decisions go through you | S1 to S45 in the plan; implementation details were decided by the designs' author and recorded in each design |
| 26 | Work in a worktree under `.worktrees` | Done on the branch `submission-manager`, merged into `main` |

## Version by version

### SM1: submissions, companies, copy and paste

- **Features:** submissions with typed fields (text, long text, choice, multiple choice, yes/no, date, link, file, money); who wrote each value; stage history (saved, applied, screening, interviewing, offer, rejected, withdrawn); companies and their people; the CV as plain text on the submission; the copy-and-paste page and `submissions.text`; "set many fields" in one call; an AI does not overwrite a value you typed unless it says so for that field.
- **Done:** all of it. 18 operations through the API, MCP, chat and CLI. Four pages.
- **Not done:** nothing planned for SM1 is missing.

### SM2: personal data and the answer bank

- **Features:** one store of your facts and answers, each entry typed and keyed (`identity.full_name`, `answers.why_sre`); an entry written by an AI stays unreviewed until you review it on the page; only reviewed entries fill fields; an AI cannot replace a reviewed entry without saying so; YAML export and import; suggestions for a submission's empty fields by key or exact label; "Use" and "Use all"; "Save to profile" from a field; a starter YAML with the fifteen modules found in real forms.
- **Done:** all of it. Profile tab.
- **Not done:** variants of one field per region (D14); pay per region is separate entries. Matching smarter than exact label is left to the AI. Your data is not entered: the store is empty.

### SM3: the CV

- **Features:** the pool; named versions with overrides and items that exist only in one version; Update from pool as a new revision, with a mark where the pool changed under your edit; copy of a version; a frozen revision when attached to a submission; YAML in the shape of your site's `cv.yml`, and import of `cv_archive.yml` into the pool; HTML render ported from your site's template; plain-text render.
- **Done:** all of it. CV tab (Pool, Versions, version detail) and "Attach a CV version" on a submission.
- **Not done:** only one template exists. PDF is the browser's print. Highlights are stored in the pool but not rendered or exported. Your real `cv.yml` and `cv_archive.yml` are not imported: the pool is empty.
- **Known behaviour:** exporting a version with edited bullets and importing that file adds each edited bullet to the pool as a new item.

### SM4, reading: read a form's fields

- **Features:** "Read the form" on a submission proposes the fields; you tick and add them. Three readers, one file each: Greenhouse through its public questions API; any other public page through Firecrawl Local; LinkedIn answers "link only" and is never fetched. Local addresses and LinkedIn are refused before a read and again after any redirect.
- **Done:** all of it, plus the `form-reader` agent.
- **Not done:** Ashby and Lever have no reader of their own (they publish no questions without the employer's key); they go through the generic page reader. A form behind a login or a captcha returns no fields. Nobody takes over the browser to log in.

### SM4, submitting

- **Features:** an Apply panel on the submission: Preview (fills the form and stops before the button), Submit application (one confirmation), and the attempts with outcome, final address, page text and two screenshots. Page-only; an AI can only call "request approval" and hand you the link. The click carries a fingerprint of the values you saw and is refused if anything changed. Nothing is submitted unless every required question is filled. A login page or captcha fails the run. The résumé PDF is printed from the attached CV version. Two drivers behind `SUBMIT_DRIVER`: `playwright` and `firecrawl` (written, off, refuses on Firecrawl Local).
- **Done:** all of it, off by default.
- **Not done:** batch approval. Per-provider apply modes as a setting (LinkedIn is hard-coded as link only). The Playwright container was never started: its image pull timed out on this Mac.

### SM5: pipeline, email, calendar

- **Features:** Pipeline panel (count per stage, conversion, median days in stage, replies per CV version, stale submissions). Mail panel on a submission: find mail, link threads, read a linked thread, drafts, Send after your confirmation. Upcoming calendar events matched to active submissions. Through the Google Workspace CLI `gws`.
- **Done:** all of it. After the review: only you can search the mailbox and link threads; an AI reads only threads you linked, writes drafts, and cannot delete a draft you wrote or send anything.
- **Not done:** nothing watches the mailbox; mail is searched when you ask. Message bodies are not stored. The calendar is read-only.
- **Blocked:** `gws` on this machine is logged in through a company Google project that refuses Gmail and Calendar calls, so mail and calendar have never run for real. They are switched off.

### SM6: agent jobs

- **Features:** one YAML file per agent in `agents/` (instructions, inputs, the operations it may call, the agents it may call); runs on the app's own Temporal worker; each run records inputs, steps and answer; agents call agents up to three levels; an agent counts as an AI caller everywhere; caps on steps, tool calls per step, child runs, runs at once and tokens; Agents tab and "Run an agent" on a submission; switch `AGENTS_ENABLED`, and with it off the chat or Claude Code can read an agent's file and do the task itself.
- **Done:** all of it. Six agents: `field-filler`, `answer-writer`, `cv-tailor`, `company-brief`, `follow-up-writer`, `form-reader`.
- **Not done:** running on ax (below). `company-brief` writes into the submission's note, not the stage row, because no operation edits an existing stage row.

### Firecrawl Local container

- **Done:** `docker/firecrawl-local/` builds and runs it on `127.0.0.1:3002`, with the fallback to Firecrawl Cloud off. Tested for real: it reads a form that a page draws with JavaScript; it ignores clicking and typing; it refuses local addresses; no call to Firecrawl Cloud.
- **Limits on this Mac:** `docker` here is a shim over Apple's container runtime. Image builds get 2 GB, so `build.sh` compiles in an ordinary container first. The runtime ignores the extra sandbox profile (Chromium's own sandbox stays on) and `extra_hosts`, so the container blocks seven LinkedIn hostnames itself at start; other LinkedIn hostnames are not in that list.

## Not built

- **Agents on the ax substrate.** Nothing in the app talks to ax. Found: ax runs only on the home cluster; a task cannot call a task; a task gets tools only from its image; the only secret it injects is a Gemini key; outbound network is denied by default; a result is read only as files of a running task. Sending your personal data to the cluster is undecided.
- **Taking over the browser** for a login or a captcha.
- **Batch approval** of several submissions.
- **Per-provider apply modes** as configuration.
- **Field variants** per region (D14) and the extra field types (D12, D15: level, years, skillset, country, consent).
- **Generate buttons** with version history for cover letters and essays (D7); the `answer-writer` agent covers drafting one answer.
- **Bright Data lookup** of a company's people; people are entered by hand.
- **The `contact@` alias** for sending; mail uses the Gmail account `gws` is logged in to.
- **Parity with Hust** (fit scoring, ghost-job radar, reminders, negotiation): never a goal you confirmed.

## Not proven

- No page of SM2 to SM6 has been opened in a browser. They are type-checked and built only.
- No real employer form has been read, previewed or submitted.
- No agent has run against a real model.
- No mail has been read, drafted or sent, and no calendar event read.
- The submit step's 13 browser tests passed against a local Chromium in the build agent's run; they are skipped in the normal test run, and the Playwright container is untested.
- The Firecrawl container was not scraped again after its LinkedIn block was added.
- `docker compose up` of the whole app with the new services has not been run.

What was tried for real: 55 checks over the running app's API and MCP endpoint (profile, filling, CV versions and freezing, pipeline, the switches, the SQL tool's refusals); 54 passed, the one failure is the "known behaviour" under SM3.

## Incident

On 2026-11-22, while the submit step was being built, a test script ran a browser without the LinkedIn block. One DNS lookup and one connection attempt to `www.linkedin.com` left this machine and timed out. No web request was sent. The driver now refuses a browser without the block.

## To turn things on

All in `.env`.

| Feature | Setting |
| --- | --- |
| Form reading for any public site | `FIRECRAWL_URL=http://127.0.0.1:3002`, `FIRECRAWL_TOKEN=exporter-local`, and `task firecrawl` |
| Agent runs | `AGENTS_ENABLED=1` (the model key is already configured) |
| Mail and calendar | `MAIL_ENABLED`, `CALENDAR_ENABLED`, after logging `gws` in with a personal Google project |
| Submitting | `SUBMIT_DRIVER=playwright`, `PLAYWRIGHT_WS_URL`, and a running Playwright server |

## Waiting on you

- Import `cv.yml` and `cv_archive.yml` into the CV pool, or not.
- Whether importing an exported CV should add edited bullets to the pool.
- Enter or import your personal data (start from `docs/profile-starter.yaml`).
- Whether and when agents should run on ax, and with what data.
