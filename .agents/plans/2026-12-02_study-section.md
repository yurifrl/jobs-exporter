---
title: Study section (agent-written study pages, cards, checked exercises)
date: 2026-12-02
description: A Study section that an agent fills from a locked catalog of blocks, so that one click starts a session on what the roles the user applies to demand. Covers moving the app's AI-written UI to json-render, the block catalog, the study data and operations, the update skill and its rules for sources, and the order of building.
tags: [study, json-render, generative-ui, mcp, skill, spaced-repetition, interview-prep]
---

# Study section (ST-plan)

Status: approved on 2026-12-02 to build from, starting with ST0. Nothing is built yet. Decisions are numbered **L1, L2, ...**; the ones the user answered on 2026-12-02 are marked agreed, the rest are proposed. Phases are **ST0 to ST7**. The mocks (not kept in the repository) were the reference for how every screen and block looks and behaves, at every width.

## The idea

- A study page is a list of **blocks** from a locked catalog. An agent sends data for the blocks through MCP; it never sends HTML. The design lives in the blocks, so the agent cannot break it.
- **Minimum effort.** The home screen has one button. It starts a session of 5, 12 or 30 minutes made of what matters most now. The user never chooses what to study.
- **Pinpoint.** What is studied comes from the roles in the user's tracker, their gaps and their next interview. Every block shows why it is there, and the reason must point at real evidence.
- **Verifiable.** An exercise is only published if a machine can check its answer, and the reference answer has passed that check.
- **Browser first, very responsive** (2026-12-02). It is a web page for any browser at any width, phone included. Blocks lay themselves out by the width of their own column.

## Where we start (from the code, 2026-12-02)

- **Nothing named study, card or quiz exists.** The nearest thing is the `company-brief` agent (interview preparation notes).
- **AI-written UI today is A2UI 0.9 in the chat only**, marked proposed in D71: `apps/api/src/ui.ts` (the `render_ui` tool, 109 lines), `apps/web/src/A2ui.tsx` (78 lines), the basic catalog, no custom components. It also touches `apps/web/src/Chat.tsx`, the instructions in `apps/api/src/chat.ts`, and the tests `ui.test.ts`, `chat.test.ts` and `router/router.test.ts`. Packages `@a2ui/react` 0.15.0 (web), `@a2ui/web_core` 0.15.0 (web and API), `@a2ui/agent` 0.1.0 (API).
- **There is no browser test harness.** `apps/web` has one unit test. Screens are checked with `agent-browser` screenshots.
- **Operations** are defined once in `packages/contract` and reach the API, MCP, chat and CLI. `attendedOnly` is the only thing that hides one from MCP and chat.
- **The web app** is plain CSS with tokens (`apps/web/src/styles.css` lines 1 to 42), hash routing (`route.ts`), tabs in `App.tsx`. No Tailwind, no component library. React 19.3.1 and Zod 4.6.7.
- **Agents** (`agents/*.yaml`, `packages/agents`) can call only the app's operations. They have no web access. No agent runs on a schedule today.
- **Migrations:** the latest is 0029. Other worktrees also take numbers, so the study migrations are numbered at merge time.
- **Demand data has gaps.** Some submissions have no linked posting (roles entered by hand, with Greenhouse links; the postings are stored but match no filter), and the skill statistics count only stored, classified postings. `submissions.readForm` returns a form's fields, not the job description, so it cannot fill the gap (see L17).
- **The tracker held only `saved` submissions when this was written**, and a stage has no "kind of round" (`STAGES` is saved, applied, screening, interviewing, offer, rejected, withdrawn), so stage weighting and urgency could not be tested on real data then; the checks use a seeded interview.
- **The `company-brief` agent already writes interview notes** into a submission's note from the posting, the company, the stages, mail and calendar, and `packages/companies` holds the company record.
- **Calendar and mail are off** unless `CALENDAR_ENABLED` and `MAIL_ENABLED` are set, and stay off in a deployed app.
- **A later multi-user version** would put an owner on every per-user row. All study tables are per user. In such a version the MCP endpoint would need a login.

## Decisions

| | Decision | State |
|---|---|---|
| L1 | AI-written UI in the whole app is json-render (Vercel Labs, Apache-2.0). The chat moves to it and the three A2UI packages are removed. This replaces the A2UI part of D71. | agreed 2026-12-02 |
| L2 | The periodic update is a skill in this repo, run by Claude Code, writing through MCP. It moves into the app later only if it proves itself. | agreed 2026-12-02 |
| L3 | The first version has every block: summary, sources and "why" chips; cards; clips; playlists (stops, questions per clip, plain); checks of kind choice, numeric, order, PromQL, SQL, manifest and shell; incident drills; explain aloud; company war room and story bank. They are built in the order of the phases below, and the section is usable at the end of each phase. | agreed 2026-12-02, the `diagram` block (in ST4) and the order of the phases included |
| L4 | Anecdotal interview reports (Reddit, GitHub question lists, Glassdoor, Blind) may be read to choose topics only. They are never the source of a fact and are always shown as unverified. A site that blocks automated reading is left alone. | agreed 2026-12-02 |
| L5 | Browser first and very responsive, as in the mocks: fluid sizes, container queries per block, actions pinned in thumb reach on a phone, no layout shift on answer or flip. | agreed 2026-12-02 |
| L6 | A one-day spike (ST0) checks json-render in this app before anything depends on it. If it fails its checks, L1 comes back to the user. | proposed |
| L7 | Layout: `packages/blocks` holds the catalog (block definitions as Zod, and the pure checkers of L11; no React, no database); `packages/study` holds pages, cards, reviews, attempts and their tables, and imports `blocks`. The React components for the blocks live in `apps/web`. This adds two import edges that do not exist today: `contract → blocks` (so `study.putPage` has a typed input) and `web → blocks` (for the component types). `packages/study/src/tables.ts` is added to `packages/store/drizzle.config.ts`, and foreign keys to `submissions` and `cv_items` go in a hand-written migration, as 0001 does. To be recorded in `AGENTS.md` as proposed. | proposed |
| L8 | Cards and progress are stored apart from pages. A page refers to cards by ID. The agent can rewrite a page without touching review history, and a card that has reviews is never edited in place: a changed card is a new card that retires the old one. | proposed |
| L9 | Card scheduling is FSRS through `ts-fsrs` (MIT), the 5.x line (synchronous, no dependencies). | proposed |
| L10 | `study.putPage` runs every check's reference answer through its checker on the server and refuses the page if one fails. The gate is in the operation, not in the agent's instructions. | proposed |
| L11 | The checkers for choice, numeric and order are pure functions in `packages/blocks`, written once. The browser uses them for instant feedback; the API uses the same ones in `study.putPage` (L10) and in `study.answer`, which is what records the result. PromQL, SQL, manifest and shell checks are run only by the API, against small fixed datasets (ST5). | proposed |
| L12 | Video is the YouTube player with start and end seconds. The skill reads transcripts with `yt-dlp` (subtitles only, no video download), run in a container through a Taskfile task, and refuses a clip that has no transcript. It is a new kind of outside fetch from this machine, to be recorded in `AGENTS.md`. | agreed 2026-12-02 (subtitles only) |
| L13 | The skill reads web pages through a new read-only operation `pages.read`, which calls Firecrawl through the API and reuses the client in `packages/forms`. So the skill works the same against the local app and the deployed one, and the repo's browser rule holds. Web search is used only to find addresses. `pages.read` refuses LinkedIn addresses, and the skill never opens a submission's form address that is on LinkedIn. | proposed |
| L14 | The update starts by hand (`/study-update`). A schedule on this machine is added once three runs in a row needed no correction. A scheduled run fetches no job data: it reads stored postings only. | proposed |
| L17 | The four roles with no linked posting get one. The user agreed on 2026-12-02 to fetch the `c6bank` board, and checking showed no fetch is needed: the Greenhouse source already reads every board, `c6bank` included, daily. The four are stored but match no enabled filter (their titles are in Portuguese), so they are not in the `postings` view, and `submissions.update` cannot set a posting on an existing submission. The fix is a small app change in ST3: `submissions.update` accepts a posting, found by the submission's form address among the stored postings of that source, matched by a filter or not. Demand is then read from `postings.get` only. | agreed 2026-12-02 (the aim); the app change is proposed |
| L20 | All content is in English: cards, exercises, spoken answers and stories. | agreed 2026-12-02 |
| L18 | The skill talks to whichever exporter MCP endpoint Claude Code is connected to: the local app today, a deployed one, with its login. Calendar and mail are optional inputs: when they are off the run goes on without them and says so in its report, as `company-brief` does. | proposed |
| L19 | In the chat a study block appears only by reference to a stored page, card or check (`studyRef`), never written inline, so chat-drawn content cannot bypass the evidence and checker rules. | proposed |
| L15 | Explain aloud: speech is turned into text in the browser by a local Whisper model, never sent to a speech service, and scored against the block's rubric by the app's model. It is built last and needs `ANTHROPIC_API_KEY`. | proposed |
| L16 | Study operations are open to MCP and chat except deleting a page or a card and resetting progress, which are `attendedOnly`. Nothing in this section sends anything outside the app, so there is no approval step. | proposed |

## Amendments from the ST2 design (2026-12-02)

The design `docs/designs/study-st2.md` found places where the plan could not be built as written. These replace the matching lines above; the user agreed to them on 2026-12-02 ("sounds good, implement").

| | Amendment |
|---|---|
| L21 | **Interview dates live on the study side.** The tracker refuses a stage date in the future and the calendar is off, so "the nearest interview" had no data. A table `study_interviews` (one upcoming interview per submission) and the operation `study.setInterview` hold it; the skill fills it from the calendar when that is on. The kind of round (ST6) goes on the same row. |
| L22 | **The agent sends no chip text.** `why` is `{ kind, ref }`; the app writes "in 7 of 11 postings" or "mastery 45%" from the data the reference resolves to, so the numbers are always true. |
| L23 | **Cards are created with `study.addCards`; a deck block holds only card IDs.** A card is never edited: a change is a new card and `study.retireCard` with `replacedBy`. This sharpens L8. |
| L24 | **A "run" is a calendar day per AI caller.** At most 20 new cards (refused in `study.addCards`) and 3 new pages (refused in `study.putPage`) per day; the page and the CLI are not capped. |
| L25 | **The `sources` block carries no `topic` or `why`**; it is the citations themselves. |
| L26 | **Mastery is computed when read**, from cards and attempts, not stored on `study_topics`. |
| L27 | **No `contract → blocks` edge** (changes L7): the contract types the document loosely and the handler runs the check. The new edges are `study → blocks` and `apps/api → study`. |
| L28 | **A session leaves room for the interview topic:** due cards take at most 60% of the time when there is other material. Choice checks have exactly one right answer. The topic map is the ranked list at every width in ST2; the scatter comes later. |

## Amendments from the first run and the video investigation (2026-12-03)

| | Amendment | State |
|---|---|---|
| L29 | **Video comes from FOSDEM, not YouTube** (changes L12). YouTube refused subtitle fetches from this machine as a bot, and offers no sanctioned way to read what is said in someone else's video; ways around its bot check are not to be tried. FOSDEM publishes each talk as a plain video file with, since 2025, a timestamped subtitle file beside it, says the subtitles may be used for automated analysis, and licenses the video CC BY 2.0 BE (attribution shown). Clips and playlists use FOSDEM's files, played by the browser itself from one second to another, with the subtitle file as the transcript. The subtitles are machine-made: a fact on a card or in a check still needs a primary source, and a question about what is said is fact-checked against the subtitle text. Reading FOSDEM's subtitle files is an allowed outside fetch, to be recorded in `AGENTS.md`. Built as L33 and L34. | agreed 2026-12-03 |
| L30 | **InfoQ talks are reading, not video.** InfoQ publishes full transcripts of its talks with no timestamps and no player that can start and stop at a second. A new `reading` block holds a short passage of a talk's transcript in the speaker's words, with attribution and a link to watch; checks can be written from it. Passages are short quotes with a link back, never a whole talk (InfoQ's terms allow a summary and a link, not reposting a presentation in full). | agreed 2026-12-03 |
| L31 | **A submission with only a LinkedIn address but a stored posting counts**: its stored description is read; the LinkedIn address is never opened. | agreed 2026-12-03 |
| L32 | **Drills:** they branch; at most one per session and none in a 5-minute session; a drill finished below full marks returns after 2 days, an aced one after 30; cards listed only by a drill are held back until it has been finished once. Diagrams are drawn by the app in two orientations. | proposed, adopted (design `docs/designs/study-st4.md`); told to 2026-12-03 |
| L33 | **A clip is a span of a FOSDEM talk from 2025 or later.** Its source is the talk page, and the block adds the room and the speakers; the app derives the media addresses and the attribution. YouTube is removed from the catalog and the player. No HEAD on save | proposed, adopted for building (design docs/designs/study-st4-video.md) |
| L34 | **`study.transcript`** reads a talk's `.vtt` from `video.fosdem.org` through its own access rule, returns cues in a window, and checks with HEAD that the video files exist. yt-dlp and its tasks are removed | proposed, adopted for building (design docs/designs/study-st4-video.md) |
| L35 | **Talk transcripts are `curated` only** (FOSDEM talk pages, `infoq.com/presentations/`), so a card or a standalone check never cites one | proposed, adopted for building (design docs/designs/study-st4-video.md) |
| L36 | **Playlists play FOSDEM files in a plain `<video>`.** Every mode needs subtitles. Caps: 360 s per item, `stops` up to 900 s with a stop at least every 360 s, 2,700 s per playlist. Subtitles come through our API | proposed, adopted for building (design docs/designs/study-st4-video.md) |
| L37 | **A reading** quotes 200 to 1,200 characters, has 1 to 3 comprehension checks, and is limited to at most 2 per source per page, 2,000 characters per source per page, 3,000 across pages, and 3 per page. Its checks do not count toward mastery | proposed, adopted for building (design docs/designs/study-st4-video.md) |
| L38 | **Where each exercise kind is checked.** `manifest` and `shell` are pure, graded in `packages/blocks` like choice, numeric and order: by the page for instant feedback and by the API for the record. Only `sql` (and `promql`, later) run on the server. "Run" (`study.runExercise`) shows the user their own rows as often as they like and is never graded or recorded; only Check counts. The expected result is shown only after the answer is recorded (hidden in the UI, readable in the page's data: one user studying for themself, as a choice check's right option) | proposed, adopted for building (design docs/designs/study-st5.md) |
| L39 | **The engines.** SQL runs in PGlite (Postgres in WASM, in memory) in a child process of the API (amended in the ST5 review: a worker thread busy in WASM could not be stopped under Bun), never in the app's database: a fresh database per query, read only, as a role that can only read the dataset, one statement, a hard 4 s deadline that kills the engine process, result, message and memory caps, a bounded queue, 60 queries a minute for the user and 30 for AI callers (who hold at most half the queue). PromQL waits for its own spike (Prometheus's engine in WASM, or `promtool` as a subprocess); until then PromQL questions are `choice` checks whose options are queries (agreed 2026-12-03) | proposed, adopted for building (SQL; PromQL after its spike) |
| L40 | **An engine-backed check states its expected result and its reference query, and 1 to 3 pitfalls.** At save time the reference must give the expected result within 1 s, and each pitfall must run and must not give it, so the dataset can tell a right answer from the wrong ones | proposed, adopted for building |
| L41 | **Hands-on checks in sessions:** `sql`, `manifest` and `shell` (and `promql` later) share one place per 12 minutes of session (none in 5 minutes, one in 12, two in 30), placed after videos and readings and before the quick checks; each counts as one check toward mastery | proposed, adopted for building |

## Amendments from the ST5 to ST7 designs (2026-12-03)

The user asked for ST5, ST6 and ST7 on 2026-12-03 and answered their questions the same day.

| | Amendment | State |
|---|---|---|
| L38 to L41 | ST5 (design `docs/designs/study-st5.md`): manifest and shell checks are graded in `packages/blocks` like the simple kinds; SQL runs on PGlite in a child process of the API (a worker thread could not be stopped under Bun), off in the cluster (`SQL_EXERCISES=off` in the chart: the engine needs about 3Gi); an SQL exercise states its expected result, a reference query and one to three wrong queries, all run before it is accepted; Run is ungraded, only Check counts; one hands-on exercise per 12 minutes of session. | proposed, adopted for building; told to the user |
| L42 | **PromQL:** "pick the right query" choice checks now; real PromQL exercises only if a one-day test of running Prometheus's own engine inside the app passes. | agreed 2026-12-03 |
| L43 | **Acme Bank:** the company record is renamed "Acme Bank" and the Acme Bank applications are linked to it (done 2026-12-03). | agreed 2026-12-03 |
| L44 | **Debrief:** recording one also moves the application to "interviewing" on that day, by a checkbox ticked by default. Only the page and CLI write a debrief. | agreed 2026-12-03 |
| L45 | **Stories:** Claude may draft a story for review (at most 5 a day); a draft is never used until the user reviews it. | agreed 2026-12-03 |
| L46 | **No speech model** (replaces L15). 2026-12-03: "forget this speech model thing, don't do this". ST7 is not built: no in-browser speech-to-text, no model download, no model scoring of spoken answers. The design `docs/designs/study-st7.md` is kept for reference only. | agreed 2026-12-03 |
| L47 | ST6 (design `docs/designs/study-st6.md`): the war room is computed from real data only (no predicted rounds, no reported questions from Glassdoor and the like); stories live in `profile_stories`; CV questions are "probes" answered and self-graded; the night-before sheet is the last part. | proposed, adopted for building; told to the user |

## Part 1: the tech

### json-render (L1, L6)

ST0 ran on 2026-12-02 and passed its eight conditions on `@json-render/core` and `@json-render/react` 0.23.2 (Apache-2.0, released 2026-11-19), pinned exactly. The spike is the branch `spike/st0-json-render` in `.worktrees/st0-json-render` (commits `d9fb9d7`, `513de44`); ST1 starts from its `packages/blocks`. What it established:

- **It fits the app.** Core depends only on Zod and resolves to the app's Zod 4.6.7; the React package resolves to the app's React 19.3.1. No Tailwind, no Next.js, no Vercel AI SDK. The web bundle grew by 23 KB gzipped. The server check passes under Bun and under Node.
- **The stored document is a flat map, not a list:** `{ root, elements }`. The root `page` element's `children` array holds the order of the blocks; each block is an element whose key is its ID. The agent addresses a block as `/elements/<blockId>/...`. An item inside a block (a card in a deck) is addressed by its position, so a patch first tests the item's ID.
- **Saving never trusts the library's validation.** `catalog.validate()` drops `on`, `watch` and `state` without saying so, and with more than one component in the catalog it does not check a block's fields against its type at all. Our check is three layers: the library's, our own strict Zod schema of the saved shape built from the same block definitions, and the library's structural check (`validateSpec`). It returns the input, never the library's parsed copy.
- **Patches are applied to a copy and checked again.** `applySpecPatch` (RFC 6902) changes the object in place, creates a missing path on `replace`, and ignores an out-of-range index. `deepMergeSpec` replaces whole arrays. The tests pin each of these.
- **The prompt and the JSON Schema come from our side.** The library's generated prompt (13 KB) is a generic streaming UI-builder prompt that teaches features a study page refuses; its JSON Schema carries no fields per block. `study.catalog` returns our own writing rules and `z.toJSONSchema` of our stored-page schema.
- **Typed all the way.** A block's React component gets its props typed from the Zod definition, and an action handler its parameters.
- **Interaction.** A typed answer lives in json-render state so that an action can carry it to the app; the verdict comes from the shared pure checker (L11); card flips are plain React state.
- **What json-render adds, said plainly.** For study pages alone a hand-written renderer of about 60 lines over the same Zod definitions would do the same job. What the library adds is for the chat: a general component model, streamed partial documents, state and conditional expressions, repeat, and action wiring. That is the reason to keep one format for both (L1).
- **Not checked:** conditional visibility in the browser, the `@json-render/shadcn` and MCP packages, the export with a real model.

### The catalog (L7)

`packages/blocks` defines each block once: its name, its typed fields, a description for the model. From that one definition come the server check, the prompt for the chat and the skill, and the types of the React component.

| Block | What it shows | Phase |
|---|---|---|
| `summary` | Up to three lines: what an interviewer wants to hear | ST2 |
| `sources` | The citations of a page; every "why" of kind source must resolve here | ST2 |
| `deck` | Cards that join the review queue | ST2 |
| `check` | A question with a machine-checked answer; kinds `choice`, `numeric`, `order` | ST2 |
| `clip` | A segment of a video, by start and end second | ST2 |
| `playlist` | Clips in order; modes `stops` (questions at marked seconds), `per-clip`, `plain` | ST4 |
| `drill` | A branching scenario: panels, decisions with consequences, a rubric, cards added at the end | ST4 |
| `diagram` | Nodes and edges that the page lays out; no free SVG from the agent | ST4 |
| `check` kinds `sql`, `promql`, `manifest`, `shell` | Checked by the API | ST5 |
| `stories` | The user's stories picked for an interview; the agent picks, it never writes them | ST6 |
| `aloud` | A prompt answered by voice, scored against a rubric | ST7 |

Every block carries `id`, `topic` and `why`. `why.kind` is one of `demand`, `source`, `weakness`, `interview`; `why.ref` points at the evidence by real ID: `topic:<slug>/demand`, `source:<id>` on the page, `topic:<slug>/mastery`, or `submission:<id>/stage:<stage row id>`. The mocks use made-up slugs such as `acme-sre`; the real grammar is this one. The structure is checked in `packages/blocks`; whether a reference resolves is checked in `packages/study`, which has the data. A block whose reference does not resolve is refused. Anything outside the catalog is refused and the page keeps its last good version.

The chat's general components (text, table, list, button and the like, replacing the A2UI basic catalog) are in the same catalog, with one `studyRef` block that shows a stored study item (L19).

### Data (`packages/study`, L8, L9)

| Table | Holds |
|---|---|
| `study_topics` | A topic (slug, title), its demand record (which submissions ask for it, with the quote that shows it) and its mastery |
| `study_pages` | One page per topic or per company: the json-render document (`{ root, elements }`), its version, who wrote it and when |
| `study_page_revisions` | Earlier versions, for "see what changed" and for going back |
| `study_cards` | A card: front, back, source, topic, the FSRS state, retired or not |
| `study_reviews` | Every grade given to a card |
| `study_attempts` | Every answer to a check, a drill or an aloud block, with the result |
| `study_sources` | A source: address, title, tier (primary, curated, anecdotal), when it was last read |
| `study_flags` | "Bad card" and "bad exercise" marks from the user, for the next update to act on |
| `study_datasets` | A small fixed dataset that a drill panel or a server check runs against (series, a SQL schema with rows, a table of shell commands and outputs) |
| `study_debriefs` | What the user reports after an interview: the questions asked, per submission and stage |

All per user; they are born without an owner column, and a later multi-user version would add one.

The score of a topic (demand × gap × urgency) is computed in `packages/study`, from the topic's demand record, its mastery and the date of the nearest interview. The skill writes the demand; it does not compute the score.

### Operations (L10, L16)

For the agent (and the page): `study.listTopics`, `study.getPage`, `study.putPage` (a whole page), `study.patchPage` (part of a page), `study.addCards`, `study.retireCard`, `study.putSources`, `study.putDataset`, `study.setDemand`, `study.listFlags`, `study.listDebriefs`, `study.progress` (mastery, lapses, failed checks, so the agent knows the gaps), `study.catalog` (the block definitions and writing rules), and `pages.read` (L13).

For the page: `study.nextSession` (builds a session of a given length), `study.grade`, `study.answer`, `study.flag`, `study.debrief`, `study.home`.

Reused, not new: the CV through `cv.listItems` and `cv.getVersion` (for the gap term and for questions drawn from the user's own CV), the company record and the `company-brief` note for the war room, stories as `profile` entries under profile's existing reviewed flag and AI-caller rules.

`attendedOnly`: `study.deletePage`, `study.deleteCard`, `study.resetProgress`.

`study.putPage` and `study.patchPage` refuse a page when a block is outside the catalog, a "why" does not resolve, a source of the wrong tier backs a fact, a check's reference answer fails its own checker, a clip is longer than six minutes, or a run adds more than its cap of new cards.

### The session (the one click)

`study.nextSession(minutes)` fills the time in this order: cards due today; then the weakest topic of the nearest interview, or, with no interview near, the topic with the highest score (demand × gap); one clip at most per 12 minutes; exercises last. The end screen says what moved. The page is the mock `session.html`: one item at a time, keyboard on a desktop, thumb on a phone.

## Part 2: the update skill

`.agents/skills/study-update/SKILL.md`, with its rules for sources and for writing each block in files beside it.

### What a run does

1. **Read the state:** submissions and their stages, `study.progress`, `study.listFlags`, `study.listDebriefs`, and, when they are on, upcoming interviews (`calendar.upcoming`) and linked mail threads (L18).
2. **Find the demand.** For each submission, read what the role asks for from its stored posting (`postings.get`); a submission with no posting is listed in the report as "no posting, not counted" (L17 closes that gap for the four there are today). Record per topic which submissions ask for it, with the quote, through `study.setDemand`. A recruiter's email or a debrief that says what an interview covers outranks everything else.
3. **Read the scores** the app computes from that demand: demand (submissions that ask for it, weighted by stage: interviewing over applied over saved) × gap (no evidence in the CV, failed checks, forgotten cards) × urgency (days to the nearest interview).
4. **Pick the work for this run:** the top topics that lack a page or whose page is stale, and every flag.
5. **Gather sources** for each, by tier (below).
6. **Write the blocks** and send them. The operations refuse what breaks a rule; the skill fixes and resends, and drops a block it cannot fix.
7. **Have a fresh agent check** every fact on every new card and check against the cited source text, and drop what it cannot confirm.
8. **Report** in the Inbox: topics touched, cards added, what was dropped and why.

### Where to look (L4, L13)

1. **Primary.** Official docs (Kubernetes, Prometheus, Postgres, Google Cloud), the Google SRE books, the company's own engineering blog and open-source repos, talks by its engineers. Facts on cards and answers to checks come only from here.
2. **Curated practice.** Recorded conference talks (KubeCon, SREcon), hands-on sites (SadServers, Killercoda, pgexercises, PromLabs). Used for clips and for the shape of exercises.
3. **Anecdotal.** Reddit, GitHub question lists, Glassdoor, Blind. Used only to choose topics, shown as unverified, never opened if the site blocks automated reading.

LinkedIn is never opened, a submission's LinkedIn form address included. The skill does not fetch job postings; it reads the ones already stored.

### Rules for good content

- A card holds one fact, in the user's words where they have them, with its source, and is checked against the deck for duplicates.
- A clip is six minutes or less, cut by reading the transcript, and has one sentence saying what to take from it.
- A check is published only with a reference answer that passed its checker (L10).
- A run adds at most 20 new cards and 3 new pages, so the queue never floods.
- The user's grades, skips and flags decide what the next run rewrites.

## Phases

| Phase | What | Done when |
|---|---|---|
| ST0 | Spike json-render in a throwaway worktree: one custom block with typed fields, checked on the server, stored, patched, drawn in the web app with the app's CSS, at phone width. | It fails, and L1 goes back to the user, if any of these is false: the server check runs under Bun and under Node (the worker's fallback); the dropped-fields problem of `catalog.validate` is reproduced and our own check catches what it drops; a patch changes one block and leaves the rest byte-identical; no Tailwind is pulled in; the web bundle grows by less than 150 KB gzipped. Each claim under "json-render" is then confirmed or corrected in this plan |
| ST1 (built 2026-12-02 on branch `st1-chat-json-render`, not merged) | `packages/blocks` with the general components and the React renderer in `apps/web`; the chat moves to it: `render_ui`, `Chat.tsx`, the chat instructions and the three test files rewritten, the A2UI packages removed from the API and the web app. | Server tests: an invalid document comes back to the model as a tool error, a valid one is returned unchanged, a button action reaches the model as a message. A screenshot of a chat answer with a table at 390 and 1280 px. No `@a2ui` import or dependency is left |
| ST2 | Study core: tables, operations, the scoring, the blocks `summary`, `sources`, `deck`, `check` (choice, numeric, order) and `clip`, a topic page, the session player, the home screen. Needs only the package and the renderer from ST1, not the chat move. | Tests: `study.putPage` refuses a page for each rule, one test per rule, and accepts a right one; with seeded demand and a seeded interview three days away, `study.nextSession(12)` returns due cards first and the interview's weakest topic next; grading a card moves its due date as `ts-fsrs` says. By hand in the browser: a 12-minute session runs end to end at 1280 and at 390 px |
| ST3 (built 2026-12-03 on branch `study-st3`, not merged; the run by hand is still to do) | The update skill, `pages.read`, and linking a stored posting to an existing submission (L17). Can start once ST2's operations exist. | A run by hand writes pages for the three topics with the highest demand in the real tracker; a planted wrong fact is dropped by the fresh-agent check; a submission with no posting is named in the report; the Inbox report lists what was dropped and why |
| ST4 | Playlists, drills, diagrams and `study_datasets`. | Tests: the three playlist modes, and a three-decision drill whose debrief adds its cards and scores against its rubric. Screenshots match the mocks' layouts at the three widths |
| ST5 | Checks run by the API: SQL, PromQL, manifest, shell. | Tests per kind: a right answer passes, a wrong one fails, and `study.putPage` refuses one whose reference answer fails |
| ST6 | Company war room (from the company record, the stages and the `company-brief` note), story bank, questions drawn from the user's own CV, the one-click debrief after an interview. | With a seeded submission at stage interviewing: its company page shows its real stages and nothing labelled as sample; a debrief's questions raise those topics' scores; an unreviewed story is not shown as the user's |
| ST7 | Explain aloud. | A spoken answer is turned into text with no network request, and scored against the rubric |

ST4, ST5, ST6 and ST7 do not depend on each other.

Every phase ends with `bun run typecheck`, `bun run lint` and `bun run test` passing, a fresh session's review, and `agent-browser` screenshots at 390, 768 and 1280 px, with a scripted check that no page scrolls sideways and that answering or flipping changes no element's position.

## Still to decide before the phase that needs them

- **ST5: how each server check runs.** Settled by L38 to L41 (design `docs/designs/study-st5.md`): SQL on PGlite in a worker thread inside the API; manifest and shell pure in `packages/blocks`; PromQL after its own spike, written as `choice` checks until then.
- **ST6: where the story bank lives.** Proposed: in `packages/profile`, as entries tied to CV items, since it is the user's own data and other agents (cover letter, answer writer) can use it.
- **ST6: the kind of interview round.** The tracker has stages, not kinds of round (technical, culture, system design). Proposed: the debrief and the skill record it on the study side, per submission and stage; until then urgency uses only the date.

## Ideas kept for later, not in this plan

An audio session for a walk; a night-before sheet per interview; readiness moving postings up in the search; a rejection marking which topics were in play; broken-cluster labs.
