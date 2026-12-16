# Submission Manager

* **Date:** 2026-11-22

## Overview

The submission manager is a feature of the exporter app for one user. It turns a job the user wants into a **submission**: one record per job application that holds the fields the employer's form asks for, with values filled from their own stored data. Around it sit a company record with its people, CV versions, a history of stages, and later the email threads. The aim is the way a sales team works a pipeline: apply faster, and arrive at each interview prepared.

What the user said must ship first: a submission page and a company page, with MCP tools good enough that their own Claude Code session creates the submission, adapts the CV and fills the fields. They open the page and copies and pastes into the employer's form. Later versions read the form and submit it after their click, then add agent jobs.

Words used here:

- **Submission**: one job application and everything recorded about it.
- **Posting / job**: what the app already stores from job search. A job groups postings that are the same role.
- **Application system**: the software an employer's form runs on (Greenhouse, Lever, Ashby, Workday, LinkedIn Easy Apply). The plan calls this a "provider"; the code already uses "provider" for who fetches postings (Bright Data, Apify), so the two need different names.
- **Personal data store**: The user's own answers (the plan calls it the "profile"; "profile" also means a company profile and a LinkedIn profile, so this brief avoids it).
- **Answer bank**: answers given on earlier forms, kept with where they came from, reused only after the user reviewed them.
- **Substrate ("ax")**: The user's Kubernetes service that runs an agent as an isolated task.

The decisions already agreed are S1 to S20 in `.agents/plans/SUBMISSION-MANAGER.md`.

## Analysis

Seven independent reviewers read the plan and the code on 2026-11-22. Their findings, merged:

### 1. The human click is not enforced by the code (raised by 5 of 7)

The rule "nothing is submitted without the user's click" has no technical backing today.

- The API marks some operations `attendedOnly` and refuses them from MCP and chat (`apps/api/src/router/base.ts:50`).
- The caller says who it is in a request header, and a call with no header counts as `cli`, which counts as a person (`apps/api/src/startedBy.ts:15-18`, `packages/runs/src/attended.ts:9`).
- Claude Code has a shell. It can run the `jobs` CLI or `curl` and pass as a person. If it drives the same browser that shows the admin page, it can also press the button.
- Not a problem for a first version that submits nothing. It must be settled before any version that submits.

### 2. A browser, mail and the substrate are all banned by a rule that is enforced today

- A test and lint rules forbid WebSocket, child processes, Puppeteer, Playwright and raw `fetch` in every package, the worker and the API, outside one HTTP helper (`packages/sources/src/access-rule.test.ts:32-54`, `biome.json:115`, `:211`).
- That helper only allows listed hosts. Company career pages cannot be listed in advance.
- The LinkedIn rule is enforced only by a host check in that helper (`packages/sources/src/http.ts:50`). A browser never passes through it, so the new exception ("this submission's page, one at a time") would be enforced by words alone.
- Mail through `gws` is a child process, so it hits the same ban.

### 3. The agent that reads a form holds everything worth stealing

An agent that reads an untrusted page, holds pay, work-authorization and diversity answers, and drives a browser combines hostile input, secrets and actions. The only defence today is one sentence in the chat prompt (`apps/api/src/chat.ts:40`), which Claude Code through MCP never sees.

Options the reviewers offered:

- **Split by role.** A reader sees the page and returns only typed fields. A mapper sees field labels as data plus the personal data, with no browser. A filler types approved values with no model.
- **Read back before the click.** Compare what is in the page with the approved values; any difference blocks the submit.
- **Never let an agent tick a consent or attestation box.**
- Keep page text, evidence and personal data out of the tables the AI's SQL tool can read.

### 4. Only Greenhouse gives a form's questions; nobody accepts a submission

Checked against the vendors' docs on 2026-11-22:

| System | Questions readable without the employer's key | Submission without the employer's key |
| --- | --- | --- |
| Greenhouse | Yes (`?questions=true`) | No |
| Ashby | No | No |
| Lever | No | No |

So every submit is a browser action, and "find the fields" has one API shortcut. Two reviewers concluded that a contract with one file per application system is premature: there is one real submit and one shortcut. The existing plugin contract also does not fit: every plugin must turn a record into a posting, and the loader and the `plugins` table accept only `search` and `feed` (`packages/sources/src/contract.ts:75-97`, `packages/sources/src/index.ts:123`).

Useful existing code: `merge.ts` already reads the application system and job ID out of a URL (`atsJobOf`, `ATS_SYSTEMS`). `applyUrl` on a posting is not reliable: it is empty on every stored LinkedIn record and on several feeds, and is the posting's own URL on Greenhouse, Lever and Ashby.

### 5. Four places hold "an answer about the user", under two opposite rules

- YAML defaults plus database overrides (D8, D9).
- A proposed per-application override (D10), which is the same thing as a submission's field value (S2).
- The answer bank (S18).
- Generated essays with versions (D7, D12), which look like reviewed answer-bank entries.

The CV says "the database is the only source of truth" (S19). The personal data store says the YAML file is the base and is never rewritten (D9). CV items (experience, skills) also overlap the personal data store's experience and education modules. The first version cannot be built until this is one model.

A related gap: S17 says each form field links to the personal-data field it is filled from, but how that link is made (by hand, by rules, by a model) is still open, and so is whether the value is copied at fill time or stays linked.

### 6. The first version is too big and not yet buildable (raised by 3 of 7)

The user asked for a submission page, a company page and good MCP tools. The proposed SM1 also carries the full typed personal data store (12 base types, money with variants, five proposed types, layered overrides), the CV pool with versions, YAML and rendering, the answer bank and stage rows.

Open points that would otherwise be decided by whoever writes the code:

- How a typed field value looks in the API schema. MCP requires every input to be an object, and the CLI and page forms accept only simple values (`apps/api/src/mcp.ts:36-40`, `apps/cli/src/main.ts:135-167`).
- How a submission points at a posting. Merging jobs deletes job rows (`packages/postings/src/merge.ts:323`), so a plain link can end up pointing at nothing. Whether a submission can exist with no posting (a referral) is not stated.
- There is no company table; a posting's company is text.
- Which packages hold what. The candidates all need each other, and packages here never import each other.
- Which new tables the AI's SQL tool may read. A test fails until every new column is listed or excluded (`packages/store/src/migrate.ts:24`).
- Forms ask for a resume file. The plan renders HTML only; a PDF and a place for file bytes are not mentioned.
- What "done" means for the first version and how the copy-and-paste page is tested.

### 7. Limits in the existing chat and tools

- The web chat stops after 8 tool steps (`apps/api/src/chat.ts:22`). Filling 20 fields one call at a time will not fit, so a "set many fields" operation is needed.
- The CLI times out at 30 seconds and MCP replies once. Anything that waits for a login or a captcha has to be a Temporal workflow, using the existing "insert a row, start a workflow, return the ID" pattern.
- The API container mounts no host folders, so a YAML import must receive text, not a path.
- The budget gate counts billed records, not model tokens. A browser loop with a screenshot per step has no ceiling.
- No feature-switch mechanism exists. What exists is per-plugin environment variables and operations that answer "not configured". The list of operations is fixed at build time, so a switch cannot hide one without a contract change.
- Operations are labelled read, write or costly. Submit and send are none of these.

### 8. The agent-job layer is not justified yet (raised by 2 of 7)

- Claude Code skills and subagents are already one-file agents that can call agents, and Temporal is already the durable runner.
- "Switch off and the main agent does the same work from the same definition" means two ways of running to keep correct and test, with different isolation, credentials, timeouts and cost accounting.
- One reviewer offered a way to keep the idea honest: the agent file is data plus a pure function (prompt, allowed tools, sub-agent names, output shape) that receives its tools as arguments, and one executor runs it both in-process and on the substrate.
- No reviewer could verify what the substrate adds beyond Temporal; the plan does not describe it.

### Contradictions in the plan as recorded

- S9 and S12 say the first version drives a browser; the proposed SM1 has none.
- S5 calls the browser the fallback; every submit needs it.
- S7 gives LinkedIn "link only"; the rule's new exception lets the agent read and fill the page.
- Stage rows are needed by the copy-and-paste mode in SM1 but listed under SM3.
- The answer bank (S18), CV rendering (S19), evidence (S20) and feature switches (S14) are in no version. Evidence only exists once something submits.
- D5 still prints a CV path that no longer exists.

### Ideas from other tools (research of 2026-11-22)

Agreed by the user and already in the plan: two state fields, stage history as rows, typed fields, an answer bank with review, CV versions with outcomes, evidence after a submit. Also seen and not yet discussed: a check before drafting that stops when a visa, pay or degree answer would get an automatic rejection (career-ops); "your move / waiting on them" per submission and a funnel from source to outcome (job-application-tracker); follow-up counters with a daily digest (Hust).

### Ideal Final Result

The smallest system that gives the value: a submission with typed fields and a record of where each value came from; a CV version that cannot change after it is used; the form's fields obtained from the user's own browser, a pasted form or the Greenhouse API; the fill and the click done in the user's own session with an approval bound to the exact values. AI prepares; it cannot approve. Email, pipeline views and agents add to that core without changing it.

## Goals vs. Non-Goals

* **In-Scope Goals:**
  * A submission as its own entity with a typed, editable form, usable through the API, MCP and chat.
  * A copy-and-paste page that shows every value ready to paste.
  * Company and people records (link and custom message; plain CRUD).
  * CV versions tied to submissions, with YAML import and export and an HTML render.
  * Stage history with dates, to feed conversion and time-in-stage views.
  * Later: reading a form's fields, submitting after a click, email threads and drafts, calendar, agent jobs.
* **Out-of-Scope Non-Goals:**
  * Submitting or sending anything without the user's confirmation.
  * Solving captchas by a paid service, or creating accounts on employer sites without the user.
  * Opening LinkedIn for search or scraping, or more than one LinkedIn apply page at a time.
  * Sending messages to people; a person record only stores a draft.
  * Feature parity with Hust (*proposed non-goal; the user has not ruled on it*).
  * More than one user.

## Alternatives Weighed

- **A browser agent as the default way to read a form.** Rejected by author: the API is used where it exists and the browser is the fallback.
- **One status column per submission.** Rejected by author: a failed form run would overwrite the pipeline stage.
- **Questions and answers as untyped blobs** (as Hust does). Rejected by author: fields are typed and linked.
- **Running Jekyll in a container to render the CV.** Rejected by author: the template is ported and some drift is accepted. A reviewer proposes running the same Liquid template with a JavaScript Liquid engine instead of a hand port; open.
- **The site's YAML as the CV's source of truth.** Rejected by author: the database is the only source; YAML is import and export.
- **Automatic submit with captcha solving and account creation** (as AIHawk and ApplyPilot do). Rejected by author's rule; the research also shows low reliability.
- **Adding an "apply" kind to the existing plugin union.** Rejected by the design reviewer: every plugin must produce postings, and the loader and `plugins` table assume it.
- **Relying on `attendedOnly` for the click.** Rejected by two reviewers: the caller's identity is a header any local program sets.
- **Reusing the `runs` table for submit attempts.** Rejected by the codebase reviewer: its record cap and billing columns are required and meaningless here.
- **Making every submission operation a Temporal workflow.** Rejected by the codebase reviewer: it breaks S3, and CRUD needs no workflow.
- **Storing submissions on the posting row.** Rejected by the zoom-out reviewer: a submission can exist without a posting, and needs history.
- **A form-fill browser extension or a Notion/Airtable tracker instead of building.** Rejected by the zoom-out reviewer: neither can be driven through the app's MCP and chat or link to the stored personal data.

## Key Decisions & Staging for Next Steps

All of these were decided on 2026-11-22. They are S1 to S32 in `.agents/plans/SUBMISSION-MANAGER.md`; the ones that shape the design are below.

### The entity

- A submission is one job application with a typed, editable form. It can exist with no stored job and keeps its own copy of title, company and form link.
- Two state fields: the apply action and the pipeline stage. Stage history is kept as rows with dates.
- Stages: saved, applied, screening, interviewing, offer, rejected, withdrawn. The AI may move a submission when asked.
- A field's value is copied when filled, with a note of where it came from.
- Every operation is available through the API, MCP and chat, except submit and send.

### The first version (SM1)

- Submissions with typed fields and stage history; companies and people; the CV as plain text on the submission; the copy-and-paste page; a "set many fields" operation.
- Field types: text, long text, choice, multiple choice, yes/no, date, link, file, money (amount, currency, period).
- Two packages, `submissions` and `companies`, linked by plain IDs.
- No browser code inside the app. Claude Code uses its own browser tool and writes results through MCP.
- The AI's free SQL tool cannot read the new tables.
- No CV model, no rendering, no PDF.

### Later versions

- **SM2:** personal data store in the database only, with YAML import and export; the answer bank with review before reuse.
- **SM3:** CV pool; named versions that store picked items plus overrides; Update pulls the pool's latest text, applies the overrides again and saves a new revision; a frozen snapshot of what each submission sent; YAML import and export; HTML render.
- **SM4 (proposed):** reading a form's fields (Greenhouse by API, otherwise a browser) and submitting; evidence kept after a submit.
- **SM5 (proposed):** email threads and drafts, pipeline views, calendar.
- **SM6 (proposed):** agent jobs.

### Rules

- **Approving a submit:** the submit operation exists for the web page only and is hidden from MCP and chat. The AI calls "request approval" and hands the user the link. The approval is tied to the values they saw and is void if any field changes. Accepted risk: a local program could call the API directly.
- **LinkedIn:** an agent may open a submission's apply page to read its fields only, one page at a time. The user applies themself.

### Still open for the first version (design-level, for the design document)

- The table shapes and keys, and how a typed value looks in the API schema.
- The list of MCP operations per entity, including the bulk ones.
- Where file bytes live for the `file` field type.
- What "done" means for SM1 and how the copy-and-paste page is tested.
- How a company record relates to the company text on a posting.

### Still open for later versions

Each is the user's to make before its version starts.

- **SM2:** how a form field is matched to a stored answer (by hand, by rules, by a model); which answers are never reused without review (pay, diversity, legal attestations).
- **SM3:** hand-port the site's CV template, or run the same Liquid template with a JavaScript Liquid engine.
- **SM4:** who drives the browser (Claude Code's own tool, one browser function in the app, or a contract per application system); where browser code lives given the access rule; how the agent is split between reading a page and holding personal data; a new operation label for outward actions; a ceiling on model spend per browser run.
- **SM5:** where mail code lives given the ban on child processes; which Gmail permissions.
- **SM6:** keep the substrate and a one-file agent format, run in-process only, or use Claude Code skills and subagents with Temporal; the form of a feature switch; whether docs and a one-command local start are their own version.
