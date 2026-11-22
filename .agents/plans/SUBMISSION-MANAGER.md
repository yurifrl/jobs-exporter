# Submission manager: plan

A feature of the exporter app with its own plan and its own version numbers. It takes over everything about applying that used to sit in `PLAN.md`: the profile, the apply page, CV and cover-letter versions, the tracker, email and the calendar. `PLAN.md` keeps job search (its v1) and points here for the rest.

Status: brainstorm in progress (started 2026-11-22). Nothing here is built. The architecture is not decided: every architectural decision goes through Yuri before it is written down as agreed.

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

Waiting on Yuri's yes (read back to him, not yet agreed): how a CV version relates to the pool (picked items plus overrides, with an update that pulls the pool's latest values and replays the overrides), and how the submit is approved (a page-only operation, with a tool that hands the AI the approval link to give him).

## Review of 2026-11-22

Seven reviewers read this plan and the code. Their merged findings, the alternatives rejected and 22 open decisions are in `concepts_brief.md` at the repository root. S21 and S23 settled two contradictions it found. Still open: which version holds the answer bank, CV rendering, evidence and feature switches.

## Versions

SM1 to SM3 follow S21 (agreed). SM4 onward is proposed.

| Version | Usable result |
| --- | --- |
| SM1 | Submissions with typed fields, the origin of each value and stage history. Companies and people. One CV document per submission. The copy-and-paste page. A "set many fields" operation. All through API, MCP and chat. |
| SM2 | Personal data store (S22) and the answer bank (S18). |
| SM3 | CV pool, named versions, YAML import and export, HTML render (S19). |
| SM4 | *Proposed.* Reading a form's fields (Greenhouse by API, otherwise a browser) and submitting after Yuri's approval; evidence (S20). Found on 2026-11-22: only Greenhouse gives a form's questions without the employer's key; Ashby and Lever do not, and none of the three accepts a submission without that key, so every submit is a browser action. |
| SM5 | *Proposed.* Email threads and drafts, pipeline views, calendar. |
| SM6 | *Proposed.* Agent jobs: one file per agent, chained, on the ax substrate, behind a switch. |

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
