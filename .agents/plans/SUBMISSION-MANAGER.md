# Submission manager: plan

A feature of the exporter app with its own plan and its own version numbers. It takes over everything about applying that used to sit in `PLAN.md`: the profile, the apply page, CV and cover-letter versions, the tracker, email and the calendar. `PLAN.md` keeps job search (its v1) and points here for the rest.

Status: brainstorm in progress (started 2026-11-22). Nothing here is built except SM1 (merged and migrated) and SM2 (built in a worktree, not merged; see "SM1 built on 2026-11-22" and "SM2 built on 2026-11-22"). The architecture is not decided: every architectural decision goes through Yuri before it is written down as agreed.

Decisions made here are numbered **S1, S2, ...**, so they cannot collide with `D` numbers in `PLAN.md` or on the `classifier` branch. (The `S` prefix itself is a proposal.) Decisions moved from `PLAN.md` keep their `D` numbers.

## What it is for

A conversion workflow for job applications, borrowed from how sales teams work a pipeline. The tool is Yuri's second brain for his submissions: it makes applying faster and leaves him better prepared for each interview.

## Rules

The rules in `PLAN.md` and `AGENTS.md` apply. Two matter most here:

- The app drafts; Yuri approves. Nothing is submitted or sent on his behalf outside the workflows built to do this, and each of those starts with his confirmation. (Changed by Yuri on 2026-11-22.)
- No LinkedIn access from this machine or this IP address, with one exception Yuri made on 2026-11-22: for a submission he started, an agent may open that job's LinkedIn apply page in the browser to read which fields it asks for. It never fills or submits there; Yuri applies himself (S23). One page at a time, never in a batch (S4), never for search or scraping.

## Agreed by Yuri on 2026-11-22

- **S1.** The submission manager is its own feature with its own versions, separate from the job-search ladder.
- **S2.** A submission is the core entity. A job fills it in at the start. One submission belongs to one job application. It holds a dynamic form: the fields that application asks for, with values. Yuri or an AI can edit fields and add new ones.
- **S3.** Every operation on a submission is available through the API, MCP and the chat's tools. An AI talking to Yuri may create and edit submissions directly, without Temporal.
- **S4.** Submitting takes one click by Yuri after he sees the filled values. Approving a batch is allowed, set per provider. LinkedIn does not allow a batch.
- **S5.** Finding a form's fields belongs to the provider plugin. When the provider has an API, the plugin uses it and no AI is involved. When it does not, the plugin answers "this needs a browser", and a browser agent reads the form. A form behind a login or a captcha goes to the browser path, and the agent asks Yuri to log in or solve the captcha. The browser is the fallback, not the default. The plugin also holds the submit.
- **S6.** A provider is one file that implements a contract. It imports only a root-level package and receives what it needs as arguments. (The search plugins already work this way: `packages/sources/src/contract.ts`.)
- **S7.** How a submission is applied is a mode set per provider: a button that does the whole submit; a link only, for providers like LinkedIn; or a copy-and-paste page that shows the values for Yuri to paste himself.
- **S8.** The browser is set by a URL in the config, using the same mechanism as `agent-browser`. Local first; running it on the substrate comes later.
- **S9.** What ships first: a submission page and a company profile page, with MCP tools good enough that Yuri's own Claude Code can create a submission, adapt the CV and fill the fields, so he opens the page and copies and pastes. A new field is one request to the AI.
- **S10.** A company profile holds what the company does and its people (recruiter, CTO, likely colleagues). A person is plain CRUD: a link to their LinkedIn profile and a custom message. Nothing is sent automatically.
- **S11.** Email uses Yuri's Gmail address for now; whether the `contact@` alias can send is not confirmed. Mail access will grow past read-only (amends D16).
- **S12.** In the first version both the web page's chat and Claude Code through MCP may drive the browser.
- **S13.** Agent jobs come in a later version: an agent declared in one file, agents calling agents, run on the ax substrate, behind a feature switch. With the switch off the submission CRUD still works, and the main agent does the same tasks from the same single definition.
- **S14.** Features can be turned on and off in a config.

- **S15.** A submission has two separate state fields: the apply action (for example pending, in progress, submitted, failed) and the pipeline stage (for example saved, applied, screening, interviewing, offer, rejected, withdrawn). Agreed by Yuri on 2026-11-22; the exact values are not agreed. The copy-and-paste mode never runs the apply action: Yuri moves the stage himself.
- **S16.** Stage history is kept as rows: one row per stage entered, with its date and optionally an outcome and a note. The current stage is the newest row. An interview row can carry the interviewer (a person from the company profile), the format and prep notes. The dates feed the conversion view, time in stage and replies per CV version.
- **S17.** Form fields are typed: each has a type, a required flag and a link to the profile field it is filled from. No untyped blobs.
- **S18.** An answer bank records where each answer came from. An answer is reused only after Yuri has reviewed it.
- **S19.** A CV is an entity of its own. The database is the only source of truth.
  - **The pool.** One big list of CV items (experiences, bullets, skills, projects, summaries), editable in the web page. Many items will never appear in any one CV.
  - **Named versions.** A CV version has a name and is made by picking items from the pool. It holds copies: changing an item in the pool later does not change a version already made. A version made for a submission is linked to it, and the outcome of each submission is kept per version.
  - **YAML.** A typed YAML model that the data can be written to and read from. Importing a YAML file creates a new CV version; export writes one, so the same file feeds Yuri's site. The first imports are `/Users/yuri/Obsidian/.submodules/yurifrl.github.io/_data/cv.yml` and `_data/cv_archive.yml` in the same folder; the model's fields start from those files. (This corrects the path in D5, which no longer exists.)
  - **Rendering.** The app renders a CV version to a static HTML page and exports it. The target is `yurifrl.dev/cv` as it looks today. The site's Jekyll template is ported, not run; a little drift from the site is acceptable.
  - **Templates** live in a folder of their own. There can be many; the first comes from the site repo above (the CV page is `pages/resume/index.html`, reading `site.data.cv`).
- **S20.** After a submit the app keeps evidence: the final URL, the page text and a screenshot.

## Agreed by Yuri on 2026-11-22, after the review

- **S21.** The first version is the small one: submissions with typed fields and stage history, companies and people, one CV document per submission, and the copy-and-paste page. The personal data store comes second and the CV pool third. No browser code inside the app in the first version: Claude Code uses its own browser tool and writes what it finds through MCP. (Settles S9 against S12.)
- **S22.** Yuri's personal data lives in the database only, with YAML import and export, the same rule as the CV (S19). This replaces D8 and D9 (YAML defaults with database overrides) and makes D10 unnecessary: the per-application layer is the submission's own field value.
- **S23.** LinkedIn: an agent may open the apply page to read its fields only. The app shows the link and the pre-filled values; Yuri applies himself. (Settles S7 against the rule's exception.)
- **S24.** A submission can exist with no stored job (a referral, a job Yuri found himself). Every submission keeps its own copy of the title, company and form link, because merging jobs deletes rows.
- **S25.** The AI's free SQL tool cannot read the new tables. The AI reads submissions and personal data only through named operations.

- **S26.** A named CV version (amends S19; built in SM3).
  - It stores which pool items were picked, Yuri's edits to them as overrides, and any items added only to this version.
  - Editing the pool does not change it. **Update** pulls the pool's current text for the picked items and applies the overrides again, like a rebase, and the result is saved as a new revision of that named version; earlier revisions are kept. Where an item was edited and the pool's text also changed, the edit wins and the page shows that the original changed underneath.
  - A version used in a submission is also kept as a frozen snapshot of exactly what was sent.
- **S27.** Approving a submit (for the version that submits; nothing in SM1).
  - The submit operation exists for the web page only. It is hidden from MCP and chat with the flag the app already has (`attendedOnly`).
  - The AI gets a "request approval" tool. It marks the submission as waiting for Yuri and returns the link to its approval screen, which the AI hands to him. He reviews the values there and clicks.
  - The approval is tied to the values he saw. If any field changes after he approves, it must be approved again.
  - Accepted risk: a program on this machine could still call the API directly. Yuri accepts this; it is stated in `AGENTS.md`.
- **S28.** Field types in SM1: text, long text, choice, multiple choice, yes/no, date, link, file, and money (amount, currency, period). The other types in D12 to D15 wait.
- **S29.** A field's value is copied when it is filled, with a note of where it came from. Changing the stored personal data later does not change a submission.
- **S30.** No CV model in SM1. The CV on a submission is plain text. No file rendering and no PDF in SM1.
- **S31.** Pipeline stages: saved, applied, screening, interviewing, offer, rejected, withdrawn. The AI may move a submission between stages when Yuri asks it to.
- **S32.** SM1 is two packages, `submissions` (submissions, fields, stage history) and `companies` (companies and people), linked by plain IDs. *This is a change to the workspace layout, agreed by Yuri for SM1.*

## Agreed by Yuri on 2026-11-22, while the SM1 design was drafted

- **S33.** One call prints a submission as plain text: every field with its value, ready for Yuri to fill a form himself or to hand to Claude. This is the end result SM1 exists for, alongside the copy-and-paste page.
- **S34.** A `file` field in SM1 holds a reference only: the file's name and a note of where it is on Yuri's machine. The app stores no file bytes in SM1.
- **S35.** A company record keeps a normalised name (lower case, without suffixes such as "Inc."), unique. A posting's page finds the company record by the posting's company text.
- **S36.** The apply action column exists in SM1 with one value, "not started". Its other values come with the version that submits.

- **S37.** Field values are not stored as JSON. A field row is one question on a form: its submission, label, named type, required flag and position. A value row belongs to a field and holds one plain value in a column that matches its kind (text, number, date, yes/no), with a name for the part. A simple field has one value row; money has three (amount, currency, period); multiple choice has one per chosen option. The options a choice field offers are rows in their own table.
- **S38.** The web page gets no automated tests and no manual checklist in SM1, like the rest of the page today. The operations behind it are tested through the API.

- **S39.** An AI may delete a submission, a stage row, a company and a person through MCP and chat. S3 stays as written: every operation is available there except submit and send. Yuri chose this over page-only deletes, knowing a delete cannot be undone.

- **S40.** An AI does not overwrite a value Yuri typed. When it sends the form again, a field whose value Yuri wrote is skipped and reported back; the AI can replace it only by saying so explicitly for that field.

- **S41.** All browser interaction goes through Firecrawl Local (`https://www.firecrawl.dev/changelog/firecrawl-local`, repository `https://github.com/firecrawl/firecrawl`), run as a Docker container. It is the only allowed way to touch a browser, in every version. This replaces S8 (a browser set by a URL in the config, in the manner of `agent-browser`).
  - Checked on 2026-11-22: the announcement describes scrape, crawl and map, and says it works with the Firecrawl MCP and SDKs. It does not mention clicking, typing or filling a form, a logged-in session, or a person taking over for a login or a captcha, and gives no image name, command or port. Reading a form's fields fits what it describes. Filling and submitting a form (SM4) is not confirmed to be possible with it and must be checked against the repository before SM4 is designed.

- **S42.** Firecrawl Local runs inside a Docker container (Yuri, 2026-11-22: "Local running in docker"). Upstream ships it as a program with no image, so the repository builds its own image: the Local program plus Chromium, with the fallback to Firecrawl Cloud turned off. Checked against the repository the same day: Local reads a page and returns its content; it has no clicking, typing or logged-in session ("Local scrapes ... ignore browser `actions`"). What SM4 does about submitting is asked and not yet answered.
- **S43.** Email (SM5): the app sends a message after Yuri clicks Send on its page. The send operation is page-only (`attendedOnly`), like submit in S27; an AI writes drafts and hands him the link.
- **S44.** Agent jobs (SM6) run inside the app first: one file per agent, run by the app's own worker (Temporal), and an agent may call another agent. ax comes later. Found the same day: ax runs only on the home cluster, a task cannot call a task, tools come only from the image, and a result is read only as files of a running task.

- **S45.** Submitting (SM4) uses a second browser tool, because Firecrawl Local cannot click or type (Yuri, 2026-11-22: "Use a second tool but make it configurable, leave the infra to allow Firecrawl later, you might as well do the Firecrawl implementation and leave it disabled"). The tool is chosen by a setting. The second tool is Playwright in its own Docker container (the author's pick, so the browser stays in a container). A Firecrawl driver is written too and left off. This amends S41: reading a page stays with Firecrawl Local; filling and submitting goes only through the submit step, started by Yuri's click on the page (S27).
- **S46.** The CV tab becomes a page that looks like the CV (SM7, design `docs/designs/submission-manager-sm7.md`). Yuri picked it from four mocks on 2026-11-23: the version page shows Claude's changes in place for him to accept or reject (mock C), with a list of versions and the history of one version (mock D). He asked for all of it to be planned.
- **S47.** Every CV entry has a stored, readable id such as `tech-lead-sre-team`, which Yuri can rename. Claude names the existing entries and Yuri corrects them (Yuri, 2026-11-23).
- **S48.** Proposed: a CV revision belongs to one author, Yuri or Claude (any AI caller). When the other one starts to edit, the app first copies the newest revision into a new one. This adds to SM3's rule that only Update and an edit of a frozen revision make a revision.
- **S49.** (Yuri, 2026-11-23) a change Claude makes to a CV version is applied and marked pending, with its reason. Only Yuri accepts or rejects (`cv.review` is `attendedOnly`, like submit in S27). A version with pending changes cannot be attached to a submission. This replaces SM3's choice of no protection against an AI inside the CV.
- **S50.** (Yuri, 2026-11-23) the pool page shows every entry, archived ones faded, with a button to hide them. A version page shows the version's entries, and a switch also shows, faded, the pool entries that are not in it.
- **S51.** (Yuri, 2026-11-23) "New version for a job" on the page runs the `cv-tailor` agent, so it needs `AGENTS_ENABLED` and a model key. With agents off, Yuri asks Claude Code or the chat, and the review works the same.
- **S52.** (Yuri, 2026-11-23) the version page shows the job with one brief written by the agent. Links from each line of the posting to the entry that answers it are left out.
- **S53.** (Yuri, 2026-11-23) Claude may change the text of an existing pool entry. The pool records who last wrote each entry's content. A version that takes text Claude wrote through "Update from pool" shows it as a change to review, and Yuri accepting it marks the pool entry as read.
- **S54.** (Yuri, 2026-11-23) CV versions are forked and merged. "Duplicate" becomes "Fork". A merge brings one version's changes into another, both ways (pull from the parent, merge into another), and they land as changes to review.
- **S55.** (Yuri, 2026-11-23) The YAML import has a target: a new version with no parent, an existing version (one new revision, additive), or the pool only; and an option to add new pool entries as archived. That importing into a version adds and changes but never removes is the author's choice.
- **S56.** (Yuri, 2026-11-23) "Archived" is a setting of each entry inside each CV: the entry stays in the CV, shows faded on the page, and is left out of what is generated and sent. A fork copies it and can change it. A CV can bring in the rest of the pool as archived, so the base CV holds every entry. This replaces the version-page part of S50.
- **S57.** (Yuri, 2026-11-23) A CV item is a singleton: one text, the same in every CV. A new wording is a new item whose id ends in `-v2`. This replaces a CV's own copy and edits of a text (SM3), S53 and S56.
- **S58.** (Yuri, 2026-11-23) A CV is the list of library items it picks, in order. "Fork" copies it. History of a CV, "Update from pool", merging (S54) and the archived setting are removed.
- **S59.** (Yuri, 2026-11-23) The editor is in the app's own design and is separate from the rendered CV. Templates only render; there are two, `site` and `classic` (the layout of a PDF Yuri gave).
- **S60.** The author's choice: attaching a CV to a submission stores a snapshot of the texts, so what was sent stays exact when an item is edited later.
- **S61.** The author's choice, keeping S49's intent: Claude may add items, make a new version of an item, fork and change picks, but not change an existing item's text. A CV Claude changed needs Yuri's approval before it can be attached, and the picks Claude added or removed are marked until then. (The approval part is superseded by S67.)
- **S62.** (Yuri, 2026-11-26) A submission has one cover letter: one text, no library, no versions, no forks. It is stored as columns on the submission (no new package) and edited on its own screen at `#submission/<id>/cover`.
- **S63.** (Yuri, 2026-11-26) The letter is part of the approval: it is in the fingerprint, editing it drops an approval already asked for, and the approval screen shows it read-only.
- **S64.** (Yuri, 2026-11-26) The letter is injected into the form like a value: a text field whose label names a cover letter gets the text, a file field gets a PDF printed from the same HTML the page prints. A field with its own value is never overwritten.
- **S65.** (Yuri, 2026-11-26) The agent writes the letter with `submissions.setCoverLetter` (MCP and chat), and a shipped agent file does it: `cover-letter`, which `field-filler` calls when the form asks for one and the submission has none.
- **S66.** (Yuri, 2026-11-30, agreed from two questions): the letter is a tab of the submission page (`#submission/<id>/cover`) and counts as a field like the CV: a field whose label names a cover letter shows "from the cover letter", and `field-filler` sends it to `cover-letter`, not `answer-writer`.
- **S67.** (Yuri, 2026-12-01) CV approval gates sending, not attaching (changed by Yuri on 2026-12-01). `submissions.attachCv` attaches a CV that needs approval or has marks, for any caller, as it renders (Claude's proposal), and marks the snapshot `unreviewed` (a column on `cv_revisions`, migration 0028; snapshots taken before are not marked). The marks and `needs_approval` stay as Yuri's review. An `unreviewed` snapshot is not sent through the app unless the CV still exists, no longer needs approval and has no marks, and renders exactly what the snapshot holds (items, order, texts, template, section settings; compared by content, not time, and stricter than the render: the same library items and readable ids, including items the template does not render); otherwise the CV is attached again. Any other snapshot is sent as it is (S60). An AI changing the text of an item marks every CV that picks it as needing approval. The copy-and-paste page is not gated. Supersedes S61's approval before attaching.
- **S68 (proposed; built 2026-12-14 on branch `substrate-chat`).** Agents run as chats in ax sandboxes: one chat is one ax task and one Temporal workflow; the harness is `claude-code` or `omp`, fixed when the chat is created (pi is out: it does not speak MCP). Verified on the cluster for both harnesses.
- **S69 (proposed, layout; built).** A new app, `apps/substrate` (the substrate host), drives the `ax` CLI as a Temporal worker of activities only, on the queue `exporter-substrate`; in it only `src/ax.ts` may start a process, and only `ax`. The chat workflow lives in `apps/worker`. Built since: the optional setting `AX_SERVER` (every `ax` call names the ax server with `--server`).
- **S70 (proposed; built).** `AGENTS_RUNTIME` picks where agents run: `local` (default, SM6's loop on the worker) or `substrate`. The cluster deployment keeps `local`.
- **S71 (proposed; built).** Chats get their own four tables (migrations 0037 and 0038, not applied to the real database); `agent_runs` stays the record of the local runtime.
- **S72 (proposed; built).** Agent files gain `harness`, `shell`, `maxTurnMinutes`, `schedule` and `webhook`; `tools` and `agents` mean the same on both runtimes.
- **S73 (proposed; built, verified on the cluster).** App operations and subagents reach a sandboxed agent only as MCP tools of `exporter-agent mcp`, over the spool and `ax ssh`, checked by the host.
- **S74 (proposed; built).** Retry: the host retries on its own only when the turn produced no output; otherwise Yuri retries (`agents.chats.retry` is `attendedOnly`).
- **S75 (proposed; built, the schedule and the webhook verified on the cluster, the idle end offline).** Schedules and webhooks start chats, only under `substrate`; a webhook is authenticated with one bearer token (`AGENT_WEBHOOK_TOKEN`); such chats end on their own when idle.
- **S76 (proposed; built).** Limits: 3 live sandboxes (`SUBSTRATE_MAX_SANDBOXES`), 3 levels, 10 agents under one top-level chat, `maxTurnMinutes` per turn, `AGENT_MAX_TOKENS` per turn. The level 3 refusal and the cap of 3 sandboxes verified on the cluster.
- **S77 (proposed; built).** LinkedIn: the host runs sandboxes only with the Gateway `claude-code` and refuses to bring one up if that Gateway allows a LinkedIn host (checked at start and hourly); the app never creates or changes a Gateway.

On 2026-11-22 Yuri reviewed four more questions from the design review and said they were not his to decide. They were settled by the design's author and are listed in the design under "Choices made by following the existing code": one flat value shape in the API, choice options in their own table, the company record linked automatically on create and shown with a way to unlink, and delete tools marked destructive for MCP clients.

The SM1 design is `docs/designs/submission-manager-sm1.md`. It was reviewed on 2026-11-22; the result is `docs/designs/reviews/submission-manager-sm1/consolidated_review_report.md`.

## SM1 built on 2026-11-22

SM1 was built in the git worktree `.worktrees/submission-manager`, on the branch `submission-manager`; it is merged into main and migrated. It follows `docs/designs/submission-manager-sm1.md`.

- Two packages: `packages/submissions` and `packages/companies` (S32).
- Migrations 0008 and 0009. The seven new tables are left out of the read-only SQL role, so the AI's free SQL tool cannot read them (S25).
- 18 operations: 10 `submissions.*` and 8 `companies.*`, through the API, MCP, chat and CLI. Deletes are open to MCP and chat and carry `destructiveHint` in MCP (S39). No operation submits or sends (S27).
- Four views in the page: Submissions, a submission's detail, Companies and a company's detail. A posting's page lists its submissions, has a button to make one, and links the company record.

## SM2 built on 2026-11-22

SM2 is built in the same worktree and branch, `.worktrees/submission-manager` (`submission-manager`). It is not merged, and it has not run against the real database. It follows `docs/designs/submission-manager-sm2.md`.

- One package: `packages/profile` (S22, S18). Personal data and the answer bank are one table of entries, each with a key (`section.name`), a type, a value, who wrote it (`yuri` or `ai`) and whether Yuri has reviewed it.
- Migrations (renumbered 0014 and 0015 in the merge with main's Sources work, with SM3 and SM5 in the same two files; first numbered 0010 and 0011): the two profile tables, `submission_fields.profile_key` (S17), and the key from an entry to the submission it was saved from. Both tables and the new column are left out of the read-only SQL role (S25).
- 8 operations: 7 `profile.*` and `submissions.suggestions`, through the API, MCP, chat and CLI. `profile.review` is `attendedOnly`; `profile.delete` is open to MCP and chat with `destructiveHint` (S39). `submissions.setFields` takes `fromProfile` to copy a reviewed entry's value into a field (S29). An entry written through MCP or chat is unreviewed, and only reviewed entries fill fields.
- The Profile tab (entries by section, review, edit, YAML export and import) and, in a submission's detail, suggestions with "Use" and "Use all", "Save to profile", and the key shown on a field filled from the profile. `docs/profile-starter.yaml` holds the fifteen modules of real forms as empty entries.

## SM3 built on 2026-11-22

SM3 is built in the same worktree and branch, `.worktrees/submission-manager` (`submission-manager`). It is not merged, it has not run against the real database, and Yuri's real `cv.yml` and `cv_archive.yml` are not imported yet (the CLI does it; see README.md). It follows `docs/designs/submission-manager-sm3.md`.

- One package: `packages/cv` (S19, S26). One pool of CV items of seven kinds; named versions made of revisions; each revision item keeps the pool's text (`base_*`) and Yuri's edits (`override_*`). An edit changes the newest revision in place, unless it is frozen: then it is copied first. "Update from pool" (`cv.refreshVersion`) makes a new revision.
- Migrations (renumbered 0014 and 0015 in the merge, see SM2; first numbered 0012 and 0013): the four tables and `submissions.cv_revision_id`, then the two keys between packages. All four tables and the column are left out of the read-only SQL role (S25).
- 16 operations: 15 `cv.*` and `submissions.attachCv`, through the API, MCP, chat and CLI. The deletes are open to MCP and chat with `destructiveHint` (S39). Attaching freezes the newest revision and writes its plain text to `submissions.cv_text` (S30).
- YAML in the shape of `_data/cv.yml` (a version) and `_data/cv_archive.yml` (the pool only), idempotent for the pool; the renders are one standalone HTML page (`packages/cv/src/templates/site.ts`, ported by hand from the site) and plain text.
- The CV tab (Pool, Versions, a version's page with preview and downloads) and, in a submission's detail, "Attach a CV version".

## SM5 built on 2026-11-22

SM5 is built in the same worktree and branch, `.worktrees/submission-manager` (`submission-manager`), **before SM4**: nothing in it depends on SM4's submit part, which waits for a decision. It is not merged, it has not run against the real database, and it has never run against a real mailbox: the three real read-only `gws` calls made while building it (one Gmail thread list, two Calendar lists) all failed, and the one whose message was read answered 403 (the OAuth client's Google project refuses this caller), so the Gmail and Calendar JSON shapes are Google's documented ones and are unconfirmed on this machine. It follows `docs/designs/submission-manager-sm5.md` (S43).

- One package: `packages/mail`. It imports no other package: Gmail and Calendar functions that take the `gws` runner as an argument (so tests pass a fake), and the tables for linked threads and drafts. The one function that starts `gws` (`runGws`) is in `apps/api/src/gws.ts`, because the access rule's test allows no child process in a package.
- Migrations (in 0014 and 0015 after the merge; first numbered 0014 and 0015): `submission_threads`, `mail_drafts`, `company_people.email`, then the two keys to `submissions` (cascade). The tables and the column are left out of the read-only SQL role (S25).
- 11 operations: `submissions.pipeline`, 9 `mail.*` and `calendar.upcoming`, through the API, chat and CLI; MCP gets all but `mail.send`, `mail.search`, `mail.link` and `mail.resolveDraft`, which are `attendedOnly` (S43; search and link were made so after review: an AI could steer the default search through the company name or a person's address). An AI cannot search the mailbox or link a thread, reads only linked threads (`mail.readThread` takes a link's ID; Yuri links them on the page), and cannot change a draft Yuri wrote without `overwrite`, or delete one (S40).
- `MAIL_ENABLED`, `CALENDAR_ENABLED` and `GWS_PATH` (S14): both switches are off by default and off in Compose. With a switch off its operations answer `PRECONDITION_FAILED` and the page hides the panels.
- The page: a Pipeline panel and an Upcoming panel on the Submissions view, a Mail panel on a submission, an email field on a person.

SM4's reading half and later: see below (SM5 above was built first).

## SM6 built on 2026-11-22

SM6 is built in the same worktree and branch, `.worktrees/submission-manager` (`submission-manager`), after SM5 and still before SM4. It is not merged, it has not run against the real database, and no real model was called: the tests use the AI SDK's mock model and a fake API. It follows `docs/designs/submission-manager-sm6.md` (S13, S14, S44); ax is not used.

- One package: `packages/agents` (`@exporter/agents`). It imports no other package: the reading and checking of agent files (`definition.ts`; the caller passes the operations that exist), the three tables and their store, and the pure loop decisions (`loop.ts`, also exported as `@exporter/agents/loop` so the workflow's sandbox can import it).
- Migrations 0016 (`agent_runs`, `agent_run_inputs`, `agent_run_steps`) and 0017 (the key from `agent_runs.submission_id` to `submissions`, set null on delete). All columns of the three tables are left out of the read-only SQL role (S25).
- The worker: the workflow `agentRun` and the activities `agentStart`, `agentModelStep`, `agentCallOperation`, `agentStartChild`, `agentRecordStep` and `agentFinish`. Operations are called over HTTP through `appFetch` (the one function allowed to reach the app's own API) with the caller `agent`; a called agent is a child workflow.
- `startedBy` has a new value, `agent`, an AI caller like `chat` and `mcp` (`AI_CALLERS` in the contract): refused by `attendedOnly`, origin `ai`, S40 and S18 held, no free mail search.
- 6 operations: `agents.list`, `get`, `run`, `getRun`, `listRuns`, `cancelRun`, through the API, MCP, chat and CLI. `AGENTS_ENABLED` (S14) is off by default; off, `agents.run` answers `PRECONDITION_FAILED` and `list` and `get` still work.
- Five agent files in `agents/`: `field-filler`, `answer-writer`, `cv-tailor`, `company-brief`, `follow-up-writer`; a test loads the real folder against the real contract.
- The page: an Agents tab (the files, a run form, recent runs), a run's page that refreshes while it runs, and "Agents" on a submission.
- Chosen where the design was silent or could not be followed: `company-brief` saves its notes in the submission's note (`submissions.update`), keeping Yuri's text, because no operation changes the note of an existing stage row; `agents.run` is refused for the caller `agent` too, so an agent starts another only through its agents list.

## SM4, reading half, built on 2026-11-22

The reading half of SM4 is built in the same worktree and branch, `.worktrees/submission-manager` (`submission-manager`), after SM6. It is not merged and it has not run against a real Firecrawl Local: the service was not running, so the tests use a fake `http`, and no job page, Greenhouse API or LinkedIn address was requested. It follows `docs/designs/submission-manager-sm4.md` (S5, S6, S7, S23, S41, S42). The submitting half is built after it (next section).

- One package: `packages/forms` (`@exporter/forms`), with the one new dependency `node-html-parser`. It imports no other `@exporter/*` package and makes no connection: each reader gets an `http` function. Three readers, one file each: `greenhouse.ts` (the public job API with `?questions=true`), `html.ts` (Firecrawl Local's `/v2/scrape` with `rawHtml`, then the form controls) and `linkedin.ts` (link only, never fetches).
- The allowed place for the connection: `packages/sources/src/http.ts` has a fourth function, `firecrawlFetch` (Firecrawl's own hosts only, the one route `/v2/scrape`, POST only, and a page that is not LinkedIn, the app or Firecrawl itself). The Greenhouse call goes through the existing `feedFetch`. The API hands both to the router (`apps/api/src/forms.ts`), so tests pass a fake. The access-rule test was extended for the fourth function, not loosened.
- One operation: `submissions.readForm` (`POST /submissions/{id}/form/read`, effect read), open to the page, CLI, MCP, chat and agents. It saves nothing; `exists` marks a field the submission already has. No database table and no migration.
- `FIRECRAWL_URL` and `FIRECRAWL_TOKEN` in the API's settings; unset, the `html` reader answers `PRECONDITION_FAILED` "Firecrawl is not configured" and Greenhouse still works. Compose sets both for the `api` service.
- The agent file `agents/form-reader.yaml` (reads the form, adds the missing fields, calls `field-filler`); the page's "Read the form" with "Add ticked fields"; the MCP and chat prompts say to use `submissions_readForm` and never a browser tool.

## SM4, submitting half, built on 2026-11-22

The submitting half of SM4 is built in the same worktree and branch, `.worktrees/submission-manager` (`submission-manager`), after the reading half. It is not merged and it has not run against the real database or against any real employer's form. The driver was run against a real browser (Chromium, started by `playwright-core`'s `run-server --unsafe` on this machine, not in the container: the pull of Playwright's image timed out after 15 minutes) and a form the tests serve themselves; no real page, job board or LinkedIn address was opened. It follows `docs/designs/submission-manager-sm4-submit.md` (S4, S7, S15, S20, S27, S36, S41, S42, S45).

- One package: `packages/apply` (`@exporter/apply`). It imports no other `@exporter/*` package and duplicates the small form-parsing rules of `packages/forms`. `plan.ts` (pure: the fill plan from the page's HTML, the fields and the files), `driver.ts` (the contract), `playwright.ts`, `firecrawl.ts`, `evidence.ts` (screenshots on disk, a second export `@exporter/apply/evidence` so the API does not load `playwright-core`).
- The access rule: `playwright.ts` is the one file besides `packages/sources/src/http.ts` that connects, through `playwright-core` to `PLAYWRIGHT_WS_URL`, whose host must be this machine or the `playwright` service. The first part of `access-rule.test.ts` still scans it with no exemption; a new part checks the one `chromium.connect` call, that the library is imported nowhere else, that `biome.json` allows the import for that file only, and that the driver has no other way to make a request. The browser blocks LinkedIn by its own resolver (`--host-resolver-rules`), because a request route does not see a redirect hop (tried), and the driver refuses a server that did not take the argument.
- Migration 0018: `submission_attempts` (one running at a time, by a partial unique index) and the new values of `submissions.apply_action`. The table is wholly in the read-only exclusion list.
- Operations: `submissions.requestApproval` (open to AI callers), `submissions.preview`, `submissions.submit`, `submissions.attemptImage` (the last three `attendedOnly`, tested refused for `mcp`, `chat`, `agent` and `schedule`, hidden from the MCP tool list, and refused in an agent file) and `submissions.listAttempts`. `submissions.get` carries `fingerprint` and `canSubmit`.
- The workflow `applyRun` on the worker: plan (retried, it only reads), then the driver once (never retried), then the row. A required control with no value, a missing file, a login, a captcha or no single submit button stops a submit before the click.
- The page: the Apply panel of a submission, and `#submission/<id>/apply` as the approval screen. Settings `SUBMIT_DRIVER`, `PLAYWRIGHT_WS_URL`, `EVIDENCE_DIR`; Compose has a `playwright` service and `task run:deps` starts it.
- `AGENTS.md`'s browser rule now says reading goes through Firecrawl Local and filling goes through the submit step only (S45).

## SM7 built on 2026-11-23

SM7 is built on branch `cv-page` (worktree `.worktrees/cv-page`), merged into `main` by fast-forward and migrated on the real database the same day (migrations 0021 to 0023; a dump was taken before each). It follows `docs/designs/submission-manager-sm7.md` (S46 to S56).

- `packages/cv`: readable ids (`slug`), entry keys, who made a version and wrote a revision, the rule that a new revision starts when the other author edits, Claude's changes as pending entries with a reason and a review base per entry, `cv.review` (`attendedOnly`), `cv.compare`, `cv.restoreRevision`, `cv.merge` (table `cv_merges`), `cv.addRestOfPool`, who last wrote a pool entry's text (`content_by`), archived per entry of a CV, and YAML import into a new version, an existing version or the pool only.
- `submissions.attachCv` refuses a version with pending changes or whose newest revision Claude wrote.
- The page: `apps/web/src/pages/cv/` replaces `Cv.tsx` and `CvVersionDetail.tsx`.
- The 113 entries of the real pool were given readable ids.
- Two independent reviews (steps 1 to 4, and merge) found defects in the first design and build; their fixes are in, and the design was corrected.
- Not run: `cv-tailor` from the page with a real model (agents are off), a merge and a YAML import by an AI caller in a browser. The page has no automated tests (S38).
- The CLI takes list inputs as `--items '<json>'` or `--items-file <path>`.

## Sandbox chats built on 2026-12-14

Built on the branch `substrate-chat` (worktree `.worktrees/substrate-chat`), slices 1 to 9 of `docs/designs/substrate-agents.md` (S68 to S77, all proposed: Yuri has not confirmed them). Not merged; migrations 0037 and 0038 are not applied to the real database.

- Verified on the cluster (throwaway stack: its own Postgres, Temporal and API, tasks `exporter-test-*`, made-up data only, model `claude-haiku-5-5`): one chat end to end, the stream, Stop, a host restart mid-turn, Pause and Continue, no room, omp (thinking, fork, Stop, Pause, Continue and recall), agent files calling app operations as `agent` (a field marked AI; `shell: false` with no built-in tool), subagents (the child's answer, a watcher killed mid-request, the level 3 refusal, delete cascading), the webhook, and a Temporal schedule firing a chat.
- Verified offline only: the idle end of a scheduled or webhook chat, the webhook's rate limit and each of its refusals, continue-as-new and the turn deadline (the token ceiling was seen on the cluster in slice 4's browser pass).
- Not run: the real API and database, the shipped agent files in `agents/` in a sandbox, a webhook from outside this machine.
- Bugs the cluster found and fixed: omp names MCP tools in lower case; the agent-file check read the wrong field.

## Review of 2026-11-22

Seven reviewers read this plan and the code. Their merged findings, the alternatives rejected and 22 open decisions are in `concepts_brief.md` at the repository root. S21 and S23 settled two contradictions it found. Still open: which version holds the answer bank, CV rendering, evidence and feature switches.

## Versions

SM1 to SM3 follow S21 (agreed). SM5 was built before SM4 (S43). SM4 is built in two halves (reading, then submitting, S45). SM6 was built after SM5 (S44).

| Version | Usable result |
| --- | --- |
| SM1 | Submissions with typed fields, the origin of each value and stage history. Companies and people. The CV as plain text on the submission (S30). The copy-and-paste page. A "set many fields" operation. All through API, MCP and chat. |
| SM2 | Personal data store (S22) and the answer bank (S18). Values are copied into submissions (S29). |
| SM3 | CV pool, named versions with overrides and Update, YAML import and export, HTML render (S19, S26). |
| SM4 | Built on 2026-11-22 in two halves. Reading: Greenhouse by API, any other public page through Firecrawl Local, LinkedIn link only (`submissions.readForm`). Submitting after Yuri's click (S4, S20, S27, S45): a browser driver chosen by `SUBMIT_DRIVER` (Playwright in its own container, or Firecrawl, written and off), the fill plan, attempts with evidence (final address, page text, two screenshots), approval tied to the values by a fingerprint, `submissions.requestApproval` for an AI to hand Yuri the decision. Found on 2026-11-22: only Greenhouse gives a form's questions without the employer's key; Ashby and Lever do not, and none of the three accepts a submission without that key, so every submit is a browser action. |
| SM5 | Email threads and drafts, pipeline view, calendar, through `gws` (S43). Built before SM4. |
| SM6 | Agent jobs: one file per agent, chained, run by the app's own worker, behind a switch (S44). Built on 2026-11-22; ax comes later. |
| SM7 | Built on 2026-11-23: the CV as a page with readable ids, review of Claude's changes, the versions list and history, YAML import targets, fork and merge, archived per CV (S46 to S56; S48 is the author's choice). |
| SM8 | Built on 2026-11-23, merged into `main` and migrated on the real database (migration 0024, a dump taken first): the CV as a library of singleton items and forks, an editor in the app's design, two templates (S57 to S61). Replaces most of SM7. Design `docs/designs/submission-manager-sm8.md`. The migration was rehearsed on a copy of the real data; the generated HTML of the real CV is identical before and after. Not run: `cv-tailor` with a real model, and Claude changing a CV through MCP against the live app. |
| SM9 | Built on 2026-11-30 on branch `cover-letter`, merged into `main` and migrated on the real database (migration 0027, a dump taken first): the cover letter as one text on the submission, its own screen at `#submission/<id>/cover` with a live editor, preview, PDF and text downloads, in the approval fingerprint, injected into a form's text box or file field, and a shipped `cover-letter` agent (S62 to S65); the letter counts as a field and has its own tab (S66). Build plan `.agents/plans/2026-11-30_cover-letter-sm9.md`. Design `docs/designs/submission-manager-sm9.md`. |
| Sandbox chats | Built on 2026-12-14 on branch `substrate-chat`, not merged: agents as chats in ax sandboxes (Claude Code or omp), the substrate host `apps/substrate`, app operations as MCP tools checked by the host, subagents, schedules and webhooks, the Agents tab as a chat window (S68 to S77, proposed). Design `docs/designs/substrate-agents.md`. |

## Moved from PLAN.md on 2026-11-22

The text is as it was in `PLAN.md`, except where a note in brackets says an `S` decision amends it. These are inputs to the design, not a second design.

### Profile

- **D3.** A profile store holds Yuri's data, split into modules, because each application form asks for a different mix.
- **D8.** A YAML file declares every module and its default values. The admin page renders an edit form from it.
- **D9.** Values edited in the interface are stored as overrides on top of the YAML defaults. The app never rewrites the YAML file.
- **D10.** *Proposed:* a third layer, a one-off change for a single application, on top of the admin override.
- **D11.** *Proposed naming:* `profile:` with sections and fields as maps keyed by name, so an override can point at `identity.preferredName`. Names are not final.

#### Field types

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

#### Modules found in real forms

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

### Apply page, documents and tracker

- **D6.** One page per job: the posting on one side, and on the other the form's fields as modules, pre-filled when the profile has an answer. The goal is to apply directly from that page.
- **D5.** A CV adapter tailors the CV per job, and a cover-letter generator writes letters per job. The CV source is `~/Workdir/Yuri/yurifrl.github.io/_data/cv.yml`. (That path no longer exists; S19 gives the current one.)
- **D7.** Modules that need writing (CV, cover letter, essay answers) are generated by an LLM, with a Generate button and a history of versions.
- **D4.** An application tracker is built on top of the job database.

### Email and calendar

- **D16.** Email: connect Yuri's Gmail through the Google Workspace CLI (`gws`), watch for messages, and have the AI attach each relevant thread to its application in the tracker. Read-only on mail. (Amended by S11: mail access will grow past read-only.)
- **D17.** Schedule: a calendar view of interviews and deadlines, also through `gws` (Google Calendar).

### Open items that came with them

- Final names for `profile`, sections and fields.
- How a form's fields get mapped to profile modules: by hand per form, by rules, or by an LLM.
- How "apply directly from the page" submits: Lever forms showed a captcha, and the browser rule limits automation. (S5 and S7 answer part of this.)
- Whether feature parity with Hust (hust.so) is a goal. An analysis was started and paused; its roadmap lists fit scoring, a ghost-job radar, funnel analytics, follow-up reminders, interview prep, negotiation and outreach drafts.
- The database tables for these were never designed: profile overrides, per-application answers, generated documents with versions, applications and their stages, linked email threads and events.
