# Study section, phase ST6: the company war room, the story bank, questions from your CV, and the debrief

Status: design, written 2026-12-03 from the approved plan `.agents/plans/2026-12-02_study-section.md` (L1 to L37, the ST6 row of "Phases", the two ST6 items of "Still to decide", and the ideas list), the company mock (not kept in the repository), and the ST2, ST3 and ST4 designs with their "Built differently" sections. Nothing is built. Anything that is not a plan decision is marked **proposed**. ST6 keeps every rule the earlier phases settled:

- the locked catalog;
- a `why` that resolves, with chip text written by the app (L22);
- facts only from primary sources;
- one refusal that lists every problem (`data.problems`, at most 100, with `data.more`);
- `PAGE_REFUSALS` as the one typed list of codes;
- an AI caller's grades and answers are answered but not recorded ("Built differently" 16);
- daily caps per AI caller (L24).

Acceptance is ST6's row in "Phases":

- with a seeded submission at stage interviewing, its company page shows its real stages and nothing labelled as sample;
- a debrief's questions raise those topics' scores;
- an unreviewed story is not shown as the user's.

## 1. What exists on main to build on

Checked on `main` at `d7fff5b` and against the live app through MCP on 2026-12-03. **`AGENTS.md` is out of date here.** It says SM2 (profile) and SM3 (CV) are built only on the `submission-manager` branch. In fact both are merged: `18f6c06` (SM2), `53fd5bf` (SM3), then SM7, SM8 and cv-export, with migrations 0014 to 0029 applied. The app's database holds profile entries and the CV library. So nothing in ST6 has to wait for an unmerged package.

| Area | On main | Real data today | Operations ST6 can use |
|---|---|---|---|
| Companies and people (`packages/companies`) | yes (SM1) | **One record, `acme`**. **No submission had `companyId` set when this was written** | `companies.get/list/create/update`, `addPerson/updatePerson/deletePerson`; `listPeople`, `companyNameKey` |
| Submissions and stages (`packages/submissions`) | yes | The tracker held only `saved` submissions when this was written; some had no `postingId` | `submissions.get/list` (filter `companyId`), `update` (takes `companyId`, `postingId`, `note`), `addStage` (**date not after today**), `deleteStage` |
| Profile (`packages/profile`) | yes (SM2) | 45 entries, reviewed and not | `profile.list/get/set/delete`, `profile.review` (`attendedOnly`). AI callers write `origin: ai`, unreviewed, and cannot overwrite a reviewed entry without `overwrite` (`protectReviewed`) |
| CV (`packages/cv`) | yes (SM3, SM7, SM8) | 7 experiences (one is the parking item `declined-drafts`), 76 bullets (many are rewordings through `versionOf`), several versions including one named for Acme Bank | `cv.listItems` (with `usedIn`, `contentBy`, tags), `cv.getVersion`, snapshots of what was sent (`submissions.cvRevisionId`) |
| `company-brief` agent (`agents/company-brief.yaml`) | yes (SM6) | never run on real data; agents are off unless `AGENTS_ENABLED` | writes the section `== Company brief (agent) ==` into `submissions.note`, with "Questions to expect" and "Questions to ask them" |
| Study (`packages/study`) | yes, ST2 to ST4 (migration 0032 is the latest) | no interview row (calendar and mail off) | `study.setInterview` (one row per submission: `at`, `stageId`), `setDemand`, `nextSession(minutes)`, `home` (readiness), `progress`, scoring (`score.ts`), the `Tracker` port |
| Study web | `#study`, `#study/topic/<slug>`, `#study/session`, `#study/drill/...` | | `apps/web/src/pages/study/*`, `study.css` (`st-` prefix) |
| Company and submission pages | `#companies`, `#company/<id>` (`Company.tsx`, which lists the company's submissions), `#submission/<id>` (`SubmissionDetail.tsx`: Stages panel, `CompanyPicker`) | | |

So ST6 can build on everything it needs. It can do all of the work, but the war room has nothing to show until the Acme Bank submissions are linked to a company record (Problem 1).

## 2. The company page (war room)

**Route (proposed):** `#study/company/<companyId>`. Under the existing route grammar that is `part: "company"` and `sub: "<id>"`, as for the topic page. It lives in the Study tab, so it can start sessions and reuse `study.css`. It is keyed by the company record, because people and the description live there.

**Data:** a new read operation, `study.company { companyId }`. Its handler is `apps/api/src/router/study-company.ts`. The router fetches the company, its people, its submissions (by `companyId`), their stages and notes. `packages/study` then computes the study parts for those submission IDs (`companyView(snapshot, submissionIds)` in `packages/study/src/company.ts`). Nothing on the page is computed in the browser, and nothing is stored as a page document.

| Section | Shows | Source | Empty state (today's data) |
|---|---|---|---|
| Header | Company name, description; "N applications: <titles>" | `companies`, `submissions` where `company_id = id` | "No application is linked to this company yet." It then lists the unlinked submissions whose `companyNameKey(companyName)` equals the company's `name_key`, with a "Link" button each (the page calls `submissions.update { id, companyId }`), and the hint "or link one from its submission page". For `acme` that list is empty: see Problem 1 |
| Where you are (per application; a selector when there are several, defaulting to the one with the nearest interview, then the most advanced stage) | The real stage rows (stage, date, outcome, note, person); then each debrief (round kind, date, counts of nailed / shaky / blanked); then the upcoming interview (date, kind of round, "what they said it covers"). **No predicted future stages** | `submission_stages`, `study_debriefs`, `study_interviews` | Only "Saved · 24 Nov". Then "No interview scheduled", with a small form (date and time, kind, covers) that calls `study.setInterview` |
| Asked in your interviews (in place of the mock's "Reported questions", section 3) | Each debrief question with round, date, outcome and topic chip | `study_debrief_questions` | "Nothing recorded yet. After an interview, record what they asked." with the debrief button |
| Shared across these roles | Topics ranked by how many of the company's open applications list them in their demand, "k / n", with the dots and each role's quote (opens on click). A topic tagged in a debrief here shows "asked" | `study_topics.demand` restricted to the company's submissions; debrief tags | "No topic recorded for these roles yet. The study update reads their postings." It also names the applications with no posting (ids 8 and 11 today) |
| Readiness per role | Mean mastery of each application's demanded topics (`readiness` in `home.ts`), the weakest topic, and the number of blanked debrief topics | snapshot | "Not started" (null mastery counts as 0) |
| What to study next | The 12-minute preview of a session scoped to the company (counts of cards, checks, drills, stories, probes), "Study for <company>, 12 minutes", and "Mock interview, 20 minutes" with a round-kind picker | `nextSession { minutes, companyId }` | Start is disabled when the preview is empty: "Nothing to study for these roles yet." |
| Your stories for the next round | The stories picked for the interview (`study_interview_stories`), else the app's fallback ranking (section 5); only reviewed stories | `profile_stories` through the `StoryBank` port | "No reviewed story yet. Write one in the story bank." with a link |
| Company brief | The `== Company brief (agent) ==` section of each application's note, as plain text, labelled "Written by the company-brief agent, saved in the note of <title>" | `submissions.note` | "No brief yet." plus a "Write the brief" button that runs the agent (`agents.run`), disabled with "Agents are off" when `AGENTS_ENABLED` is unset |
| People | Name, role, email, LinkedIn as a plain link (never fetched), notes | `company_people` | "No people recorded." with a link to `#company/<id>` |

Kind of round: L21 says it goes on `study_interviews`.

- **`kind`** (proposed): text, nullable, one of `recruiter_screen`, `technical`, `system_design`, `coding`, `behavioural` (this covers culture), `hiring_manager`, `other`.
- **`covers`** (proposed): text, nullable, 1 to 500 characters: "what they said it covers".
- **`study.setInterview`** gains `kind?` and `covers?`. It stays open to AI callers. The skill sets them only from a calendar event or a recruiter's mail (section 10). The page shows "set by the study update" when `set_by` is an AI caller.

## 3. Reported interview questions

**Recommendation: leave them out of ST6 (proposed).** The mock's own rows are placeholders ("None of these are known Acme Bank questions").

- **L4 allows anecdotal reports only to choose topics, always labelled unverified.** A per-company list of "questions they ask", even with a flag on it, reads as a fact about the company. A wrong one would send the user to study the wrong thing the night before.
- **There is nothing to read under the rules.** Glassdoor and Blind block automated reading, so L4 says leave them alone. Reddit now blocks most automated reading too. GitHub question lists are generic and not about a company. LinkedIn is never opened. For Acme Bank, the honest number of readable sources is close to zero.
- **The skill may already use anecdotal reports to choose topics.** It registers them as tier `anecdotal` in `study_sources`, and `putSources` forces the tier for known hosts. It does not need a new table.

What replaces the mock's section: **"Asked in your interviews"**, from the user's own debriefs (section 4). They are their own first-hand reports, so they are not unverified.

If the user still wants reported questions later, the smallest version is `study_reported_questions (company_id, source_id → study_sources tier anecdotal, text ≤ 300, reported_on date, created_by)`. The skill would write it only with a quote it checked by script against the saved `pages_read` text. The page would show each row under "Reported online · unverified", with the source link and date, never mixed with debrief questions, and never as a reason (`why`) for anything. Open question 2.

## 4. The debrief

**Where the button lives:**

- the submission page's Stages panel: "What did they ask?", shown when the current stage is `screening`, `interviewing` or `offer`, or when an interview row's `at` has passed;
- each application on the war room, and the round card of a past interview;
- the study home: "How did the <company> <kind> round go?", shown when an interview row's `at` is in the past and there is no debrief since then.

All of them open `#study/debrief/<submissionId>`.

**The form (one screen, phone first):**

- Round: the kind (prefilled from the interview row) and the date it was held (prefilled with the interview date, or today; **not after today**).
- Questions: one textarea, one question per line, which the page splits into rows; or "Add question" rows. Each row has:
  - its text;
  - a topic: the app's suggestion (`study.suggestTopics`) is preselected, and the user can change it, pick another or leave it untagged;
  - how it went: nailed, shaky or blanked (three large toggles; no default, so each must be set).
- A note (optional, up to 2,000 characters): "anything else".
- A checkbox, on by default when the current stage comes before the one the round implies: "Also mark the application as interviewing on <date>". A recruiter screen implies `screening`; every other kind implies `interviewing`. Open question 3.
- "Save debrief". After saving, the page offers "Is there a next round?" with the interview form.

**Topic suggestion (proposed):** `study.suggestTopics { text }` is a read in `packages/study/src/suggest.ts`. It is a pure word-overlap score between the question and each topic's slug words, title and demand quotes, with stop words removed. It returns up to 3 slugs with the matched words. It calls no AI, so "the app's suggestion" stays mechanical and explainable.

**Storage (proposed):**

`study_debriefs`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| submission_id | integer not null | foreign key in 0034 to `submissions.id`, on delete cascade |
| stage_id | integer | foreign key in 0034 to `submission_stages.id`, on delete set null; the stage row the debrief added, or the one picked |
| kind | text not null | check in `ROUND_KINDS` |
| held_on | date not null | not after today in `settings.timeZone` (checked in code) |
| note | text | up to 2,000 |
| created_by | text not null | `page` or `cli` only (check constraint) |
| created_at, updated_at | timestamptz | |

`study_debrief_questions`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| debrief_id | integer not null → `study_debriefs`, on delete cascade | |
| position | smallint not null | unique (debrief_id, position) |
| text | text not null | 1 to 500 |
| topic_id | integer → `study_topics`, on delete set null | null means untagged |
| tagged_by | text | `StartedBy` of whoever set the tag |
| outcome | text not null | check in (`nailed`, `shaky`, `blanked`) |

**Who may write:** it is the user's own data.

- `study.debrief`, `study.updateDebrief` and `study.deleteDebrief` are `attendedOnly`.
- `study.listDebriefs` is open to MCP, chat and agents.
- One exception (proposed): `study.tagQuestion { questionId, topic }` is open to AI callers, **only for an untagged question** (otherwise `already_tagged`). It never changes the text or the outcome. A tag is a classification, not the user's words. This lets the skill tag what the suggester missed.

**What a debrief changes mechanically (proposed; all in `score.ts` and `session.ts`, read from the snapshot, nothing stored apart from the debrief):**

1. **Demand.** A topic tagged in a debrief of submission S counts as demand from S even if `setDemand` never listed S. Its raw demand gains `ASKED_WEIGHT = 3` for S while S is open. It also gains `SAME_COMPANY_WEIGHT = 1.5` for each other open submission of the same company: those are "this company's remaining rounds" and its other roles. "Similar roles" at other companies get nothing extra: the app has no honest measure of similarity, and their own postings already carry their demand.
2. **Gap.** A topic marked blanked (or shaky) in a debrief, and **not studied since** (`lastStudiedAt < held_on`), has gap at least 0.8 (shaky: 0.5): `gap = max(floor, (1 − mastery) × cvFactor)`. Once the user studies it, the normal gap applies. Mastery itself stays computed from cards and checks only (L26).
3. **A new evidence kind for `why`:** kind `debrief`, ref `debrief:<id>/topic:<slug>`. The regex is `^debrief:([1-9][0-9]{0,9})/topic:(<slug>)$` in `packages/blocks/src/refs.ts`. `ref_topic_mismatch` applies. It resolves when the debrief exists and has a question tagged with that topic; otherwise the codes are the existing `ref_unresolved` and `ref_topic_mismatch`. Chip text, written by the app: "asked in your Acme Bank technical round on 4 Dec · blanked". A session item of a topic tagged in a debrief of a scoped or interview submission gets this chip too (as the interview chip works today).
4. **Order.** In a session for the interview's submission or company, debrief topics come first: blanked, then shaky, then the others by mastery ascending.
5. **The skill** reads `study.listDebriefs { submissionId?, companyId? }`. A debrief outranks a posting as demand evidence, as a recruiter's mail does today.
6. **The interview row.** Saving a debrief whose date is on or after the date of the submission's interview row, when that row's `at` is in the past, deletes the row. The round is over; the "next round?" prompt sets a new one.

## 5. The story bank

**Where it lives (proposed): `packages/profile`, in its own table**, as the plan proposes. Profile is merged and already holds the user's own data under a reviewed flag, and other agents (cover letter, answer writer) can read it there. A STAR story does not fit `profile_entries`: an entry's value is one form-field value, with no four parts, competencies or CV link. So `profile_stories` sits beside it with the same rules.

`profile_stories`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| title | text not null | 1 to 120 |
| situation | text not null | 1 to 800 |
| task | text not null | 1 to 500 |
| action | text not null | 1 to 1,500 |
| result | text not null | 1 to 800 |
| competencies | text[] not null | 1 to 4, distinct, from `COMPETENCIES` |
| cv_item_id | integer | foreign key in 0034 to `cv_items.id`, on delete set null |
| origin | text not null | `user` or `ai` (profile's `ORIGINS`) |
| origin_note | text | required for `ai`: where the words came from, 1 to 300 |
| reviewed_at | timestamptz | null until the user reviews it |
| created_at, updated_at | | |

**Competencies (proposed, fixed):** `ownership`, `leadership`, `conflict`, `failure`, `ambiguity`, `influence`, `delivery`, `mentoring`, `prioritization`, `customer-focus`. They cover the common behavioural rubrics. "Technical depth" is left out on purpose: technical rounds are practised with checks and drills.

**Who may write:**

| Caller | Create | Edit | Delete | Review |
|---|---|---|---|---|
| Page, CLI | yes; written as `origin: user`, reviewed at once (as `profile.set` does for the user) | any story; the result is theirs and reviewed | any | `profile.reviewStory` (`attendedOnly`) |
| AI callers | **a draft only**: `origin: ai`, `reviewed_at` null, `origin_note` required; at most **5 drafts a day** and **20 unreviewed drafts in all** (`draft_cap`) | only its own unreviewed drafts (`story_not_draft` for anything else; **no `overwrite`**, stricter than profile entries) | only unreviewed AI drafts (`story_not_draft`) | never |

**Never shown as theirs until reviewed:**

- `profile.listStories` returns `reviewed: boolean`.
- The story bank page lists unreviewed AI drafts in a separate section, "Drafts from Claude · not yours until you review them", with the `origin_note`.
- Picks (`study.pickStories`, refused with `story_unreviewed`), sessions, the mock, the war room and the night-before sheet use **reviewed stories only**.
- When the user edits a draft, it becomes their and reviewed.

**The `stories` "block" (proposed, Problem 4):** this is **not a page-catalog block in ST6**. Study pages are one per topic, and a behavioural round does not belong to a topic. The plan's "the agent picks, it never writes them" becomes:

- `study_interview_stories (interview_id → study_interviews on delete cascade, story_id → profile_stories on delete cascade (in 0034), position)`, unique on (interview_id, story_id), at most 3 per interview;
- `study.pickStories { submissionId, storyIds: id[] (0–3) }` (write, open). It needs an interview row (`interview_unknown`), and every ID must name a reviewed story (`story_unknown`, `story_unreviewed`);
- the app draws them with one component (`StoryCard`) on the war room, the night-before sheet and in sessions.

**Fallback ranking when nothing is picked** (deterministic, proposed):

1. stories sharing a word with `covers`;
2. stories that cover a competency not yet covered by the ones already chosen;
3. stories not practised for the longest time;
4. by ID.

**Practice:** a story is a session item, "Tell it in two minutes":

- a 2:00 timer that counts down and does not stop them;
- then the four STAR parts appear as a checklist;
- The user ticks what they said, then grades the telling nailed, shaky or blanked;
- the grade is suggested from the ticks (4 ticked: nailed; 2 or 3: shaky; fewer: blanked) and they can change it.

The spoken, model-scored version is ST7. It is recorded in `study_practice` (section 8). An AI caller's practice is answered and not recorded.

**The `StoryBank` port** (proposed, in `packages/study/src/ports.ts`): `stories(ids)` and `reviewed()` return `{ id, title, situation, task, action, result, competencies, cvItemId, reviewed }`. The handler implements it on `packages/profile`, as `trackerOn` does for submissions. So `study` never imports `profile`.

## 6. Questions from the CV ("your CV will be attacked here")

**Decision (proposed): a new kind, a probe. Not cards and not a page block.**

- A card needs a primary source, and their CV is not a source of technical fact. A probe asks about **their own claim**, and only they can answer it.
- Probes are tied to CV items, not topics, so they live in their own table, outside pages.
- A probe's checklist lists **what a strong answer contains**, never facts about the user. Good: "Say how you measured 37%: before and after, over what period". Bad: "The cost was $40k a month". This is a writing rule for the skill, checked by its fresh-agent step. The app cannot check it.
- A technical sub-question ("how does a canary analysis decide to roll back?") is a fact with a primary source. It goes on a card or check of a topic, not into a probe.

`study_probes`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| cv_item_id | integer not null | foreign key in 0034 to `cv_items.id`, on delete cascade |
| item_text | text not null | the item's title and text when written, used to detect a changed line |
| question | text not null | 1 to 300 |
| points | jsonb not null | 2 to 5 strings of 1 to 160 characters |
| created_by | text not null | `StartedBy` |
| retired_at | timestamptz | |
| created_at | timestamptz | |

**Gates for `study.addProbes { probes: { cvItemId, question, points }[] (1–15) }`** (write, open; reason `probes_refused`; all or nothing; through the `CvLibrary` port):

| Code | When |
|---|---|
| `cv_item_unknown` | no such item |
| `cv_item_kind` | not a `bullet`, `experience`, `project`, `highlight` or `summary` |
| `cv_item_not_yours` | `contentBy` is `claude`: not their claim until they accept it |
| `cv_item_unused` | no CV version picks it, so it is a parked rewording or a declined draft |
| `probe_item_full` | the item would have more than 5 live probes |
| `duplicate_probe` | same question (lower case, spaces collapsed) as a live probe of that item, or twice in the batch |
| `probe_cap` | an AI caller's 16th probe of the day |

**Stale:** when the item's current title and text differ from `item_text`, the probe is shown as "the CV line changed since this was written", left out of sessions, and listed by `study.listProbes { stale: "yes" }` for the skill to rewrite (add a new probe, then `study.retireProbe`).

**Practice:** a session item, "Answer as you would in the interview". It shows the CV line and the question, then "Show what a strong answer covers" (the points as a checklist). The user ticks them and grades nailed, shaky or blanked, recorded in `study_practice`.

**The CV in the gap term** (the plan's "no evidence in the CV"; proposed). The skill records, per topic, the CV items that show it, through `study.setDemand`: `topics[].cv?: { cvItemId, quote }[]` (0 to 10, replaced whole, stored in `study_topics.cv_evidence jsonb`).

- Gate: the item exists and is their (`contentBy: user`), and the quote is an exact substring of its current text after whitespace is collapsed (`cv_quote_mismatch`).
- At read time it counts only while that still holds.
- `cvFactor = 0.8` when at least one entry resolves, otherwise 1, in `gap = (1 − mastery) × cvFactor`, before the debrief floor of section 4.
- The topic lists show "on your CV" with the item's title. It is a small weight on purpose: a claim on the CV is also exactly what the interviewer will dig into, and probes cover that.

## 7. Mock interview (20 minutes) and the night-before sheet

**The mock is a preset of `nextSession`, with no new engine (proposed).**

`study.nextSession` gains `companyId?`, `submissionId?`, `round?` (a `ROUND_KINDS` value) and `preset?: "mock"`. A `submissionId` implies its company.

- **Scope:** the topics in the demand of the scoped submissions, plus topics tagged in their debriefs. Due cards are only those of scoped topics; others stay due. The interview is the scoped submission's own, or the company's nearest.
- **Mock:** `minutes` defaults to 20, there are **no flash cards**, and the mix comes from the round kind (the given `round`, else the interview row's `kind`, else `other`):

| Round kind | Mix (proposed, filled greedily in this order) |
|---|---|
| `technical`, `system_design` | checks of the 3 weakest scoped topics (debrief-blanked first; wrong, then untried); one drill when one of those topics has one and 12 or more minutes remain; 2 probes; then more checks |
| `coding` | checks of scoped topics (ST5's SQL and shell kinds when built). The end screen says "Coding practice is not in the app yet." |
| `behavioural`, `hiring_manager` | 4 stories (picked first, then the fallback ranking); 3 probes |
| `recruiter_screen` | 2 stories; 4 probes, most recent experience first |
| `other` | 2 stories; 2 probes; checks for the rest |

- **New `SessionItem` kinds:** `{ kind: "story", story, why, last }` and `{ kind: "probe", probe, cvItem: { slug, title, text }, why, last }`. Minutes: story 3, probe 2.
- **Practice schedule:** a story or probe is offered when it has never been practised, or when its last outcome was blanked at least 2 days ago, shaky at least 5 days ago, or nailed at least 21 days ago (proposed, like the drill retry rule).
- **Ordinary (unscoped) sessions** of 12 minutes or more with an interview within 7 days add one story or probe per 12 minutes: a story for `behavioural`, `hiring_manager` and `recruiter_screen`, otherwise a probe. This keeps the one button useful.
- **The mock's "answered aloud, scored on a rubric"** is ST7. In ST6 every item is self-graded, and the CTA text on the war room says so.

**The night-before sheet: in ST6, as the last web slice, and cuttable (recommended, proposed).** It reuses the `study.company` data with no new operation. Route `#study/sheet/<submissionId>`, print CSS, one A4 page. It holds:

- the round (company, title, kind, date and time, "covers");
- the 3 weakest topics for this interview, each with its page's `Summary` lines (real, sourced content);
- the 3 stories (picks, else the fallback), with their STAR parts condensed to one line each, in their own words;
- the CV lines with probes they blanked or was shaky on;
- debrief questions from earlier rounds;
- "Questions to ask them", copied from the brief's section of that name and labelled as the agent's, or left out when there is no brief.

## 8. Data, operations, gates, migration

**Migrations:** the latest on main is `0032_study_st4.sql`, and no other branch or worktree adds one (checked). ST6 takes:

- **`0033_study_st6.sql`**, generated: the new tables `study_debriefs`, `study_debrief_questions`, `study_interview_stories`, `study_probes`, `study_practice` and `profile_stories`; on `study_interviews`, the columns `kind` and `covers`; on `study_topics`, `cv_evidence jsonb not null default '[]'`;
- **`0034_study_st6_keys.sql`**, hand-written: the cross-package foreign keys (debriefs → submissions and submission_stages; interview_stories.story_id → profile_stories; probes.cv_item_id → cv_items; profile_stories.cv_item_id → cv_items; practice.story_id → profile_stories).

They are renumbered at merge if ST5 takes 33 first. The rehearsal is as in ST2: dump, restore into a copy, migrate the copy, check it, then the real database. Merging is the go-ahead.

`study_practice`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| story_id | integer | foreign key in 0034 to `profile_stories`, on delete cascade |
| probe_id | integer → `study_probes`, on delete cascade | |
| | | check: exactly one of `story_id` and `probe_id` |
| outcome | text not null | `nailed`, `shaky` or `blanked` |
| covered | smallint[] not null | indices of the points ticked (STAR is 0 to 3) |
| session_id | uuid | unique (session_id, story_id, probe_id), so a retry records nothing |
| duration_ms | integer | 0 to 1,800,000 |
| started_by | text not null | `page` or `cli` only |
| practiced_at | timestamptz not null | |

**Multi-user:** these tables are born without an owner column, like every study table; a later multi-user version would add one to them; `study_interview_stories (interview_id, story_id)` stays unique per interview.

**Read-only role:** `READONLY_EXCLUDED` in `packages/store/src/migrate.ts` gains every column of the six new tables, and `study_interviews.kind`, `study_interviews.covers` and `study_topics.cv_evidence`. `migrate.test.ts` lists them and the 0034 keys.

**Operations** (in `packages/contract/src/study.ts`, and a new `stories` part of the `profile` group):

| Operation | Effect | Who | Input → output |
|---|---|---|---|
| `study.setInterview` (changed) | write | open | + `kind?`, `covers?` (null clears) |
| `study.company` | read | open | `{ companyId }` → section 2 |
| `study.debrief` | write | **attendedOnly** | `{ submissionId, heldOn, kind, stageId?, advanceStage?, note?, questions (1–20): { text, topic?, outcome } }` → `{ debrief, stage? }`. `advanceStage` adds the stage row in the same transaction |
| `study.updateDebrief` | write | **attendedOnly** | `{ id, ...same }`, replacing it whole |
| `study.deleteDebrief` | write | **attendedOnly** | `ById` |
| `study.listDebriefs` | read | open | `{ submissionId?, companyId? }` → debriefs with questions, topic slugs, kind, date |
| `study.tagQuestion` | write | open (AI: untagged only) | `{ questionId, topic }` |
| `study.suggestTopics` | read | open | `{ text }` (1–500) → `{ topics: { slug, title, matched: string[] }[] }` (at most 3) |
| `study.pickStories` | write | open | `{ submissionId, storyIds (0–3) }` |
| `study.addProbes` | write | open, AI cap 15 a day | section 6 |
| `study.listProbes` | read | open | `{ cvItemId?, stale?: yes\|no\|all }` |
| `study.retireProbe` | write | open | `{ id }` |
| `study.practice` | write | open; AI not recorded | `{ storyId? \| probeId?, outcome, covered, session?, durationMs? }` → `{ recorded, practiceId \| null }` (one object with a check, as `study.flag` does) |
| `study.nextSession` (changed) | read | open | + `companyId?`, `submissionId?`, `round?`, `preset?` |
| `study.setDemand` (changed) | write | open | + `topics[].cv?` |
| `profile.listStories` | read | open | `{ reviewed?: yes\|no }` → stories with `reviewed`, `origin`, `originNote` |
| `profile.setStory` | write | open, with the AI rules of section 5 | `{ id?, title, situation, task, action, result, competencies, cvItemId?, originNote? }` |
| `profile.deleteStory` | write | open (AI: own drafts only) | `ById` |
| `profile.reviewStory` | write | **attendedOnly** | `{ ids (1–50) }` |

**Refusal codes**, added to `PAGE_REFUSALS`; each reason carries every problem:

| Reason | Codes |
|---|---|
| `debrief_refused` | `submission_unknown`, `stage_unknown`, `date_in_future`, `topic_unknown`, `duplicate_question` |
| `interview_refused` | `interview_unknown`, `story_unknown`, `story_unreviewed`, `duplicate_item` |
| `probes_refused` | the codes in section 6 |
| `demand_refused` | + `cv_item_unknown`, `cv_item_not_yours`, `cv_quote_mismatch` |
| `question_refused` | `already_tagged`, `topic_unknown` |
| `story_refused` | `story_unknown`, `story_not_draft`, `draft_cap`, `cv_item_unknown`, `origin_note_required`, `duplicate_competency` |

The profile package throws its own `StoryRefusal` with the same `{ code, path, message }` shape, mapped by the router, because profile does not import `blocks`.

**Size caps:** as in the tables above. `study.company` returns at most 50 submissions and 200 debrief questions. Request bodies stay under the existing 2 MB cap for `/api/study/`.

**Ports** (proposed, `packages/study/src/ports.ts`):

- `Tracker.submissions` returns `companyId`, and gains `ofCompany(companyId)`;
- `StoryBank` (section 5);
- `CvLibrary.items(ids): { id, kind, title, text, contentBy, picked }[]`.

All are implemented in `apps/api/src/router/study.ts`. No new package and no new import edge: `apps/api` already imports `profile`, `cv`, `companies` and `submissions`.

## 9. Web

| Route | File (`apps/web/src/pages/study/`) | What |
|---|---|---|
| `#study/company/<id>` | `StudyCompany.tsx` | the war room |
| `#study/debrief/<submissionId>` | `StudyDebrief.tsx` | the debrief form |
| `#study/stories` | `StudyStories.tsx` | the story bank: list with a competency filter, the editor, "Drafts from Claude" |
| `#study/probes` | `StudyProbes.tsx` | "Your CV will be attacked here": each experience with its bullets and their probes, stale marks, "Practise these" (a session scoped to probes) |
| `#study/sheet/<submissionId>` | `StudySheet.tsx` | the night-before sheet, print CSS |
| (shared) | `practice.tsx` | `StoryCard`, `StoryItem` and `ProbeItem` (timer, checklist, three grades), used by the session and the pages |
| changed | `StudySession.tsx`, `session.ts` (`keyAction` for story and probe: Space reveals, 1–4 tick a point, N, S and B grade), `StudyHome.tsx` (interview card shows the kind and links to the war room; the "How did it go?" nudge), `study.css` |

Outside `study/`:

- `App.tsx` and `route.ts` add the new `part`s.
- `Companies.tsx`: a "War room" link per company with at least one linked application.
- `Company.tsx`: a "War room" button in the header.
- `SubmissionDetail.tsx`: a "War room" link beside the company picker when `companyId` is set; "What did they ask?" in the Stages panel; a "Next interview" form (date and time, kind, covers) that calls `study.setInterview`. ST2's open question 2 promised this.

**Layouts, following the mock:**

| Width | War room |
|---|---|
| 1280 | Header; the "Where you are" timeline as horizontal `stage-col`s (real rows, then debriefs, then the upcoming round); `.two` with "Shared across these roles" on the left and "Asked in your interviews" on the right; stories as a 2-column grid; brief and people as `.two`; the CTA band with the two Start buttons and the round-kind picker |
| 768 | The same, but `.two` stacks; the timeline stays horizontal and scrolls inside its own box when there are more than 4 columns; stories in one column |
| 390 | One column; the timeline becomes a vertical list; the topic dots hide and "k / n" stays; the CTA sits in `.st-dock` (sticky, in thumb reach); the debrief form's outcome toggles are full-width 3-segment controls with 44 px targets |

**No "sample" flag or sample text anywhere**: every element comes from data, or shows its empty state (section 2). The mock's `.sample-flag` style is not brought over.

## 10. The skill

`.agents/skills/study-update/` gains a file `interview.md`, and `SKILL.md` gains:

- **Step 1:** `study_listDebriefs`, interview rows with `kind` and `covers` (from `study_listTopics` and `study_home`), `profile_listStories`, `study_listProbes { stale: "yes" }`. This replaces "There is no debrief operation yet (ST6)".
- **Step 2:**
  - debrief questions outrank postings;
  - tag untagged debrief questions with `study_tagQuestion` (existing slugs first; create a topic with `setDemand` only when one is needed, with the question as the quote, since it is the user's own report);
  - record CV evidence in `setDemand` `cv`, with quotes copied from `cv_listItems` text;
  - set `kind` and `covers` only from a calendar event or a recruiter's mail, quoting it in the report.
- **A new step (probes):** for each active submission's attached CV (or the default version), write probes for its picked bullets that have none. Most recent experience first, at most 15 a day. Follow the rules in section 6. The fresh agent gets each probe and the CV line, and is asked "Does any point state a fact about the user rather than what a good answer covers? Is any question really a technical fact?" A yes means it is rewritten or dropped. Stale probes are rewritten.
- **A new step (stories):** for each interview within 14 days, `study_pickStories` from **reviewed** stories, chosen by `covers`, the round kind and the posting's language about values, and explained in the report.
- **Limits:**
  - never write a story's content except as a draft (`profile_setStory`), and only from the user's own words in this conversation or a debrief note, with `originNote` naming where (at most 5 a day; the app refuses more);
  - never invent a story, a question asked, an outcome, a round kind or a date;
  - never call `study.debrief`, `updateDebrief`, `deleteDebrief` or `profile.reviewStory` (MCP does not offer them);
  - never treat an anecdotal report as a question asked.
- **Report:** debriefs read, questions tagged, probes written and dropped, stories picked, CV evidence recorded, and drafts waiting for review.
- **`company-brief` (proposed, small):** add `study.listDebriefs` to its tools, and an "Asked in earlier rounds" section to its instructions.

## 11. Slices

**Slice 1: interviews, debriefs and scoring (server).**

Files:
- `packages/blocks/src/refs.ts` (the `debrief` kind), `page.ts` (`why` union), `rules.ts` (codes, writing rule);
- `packages/study/src/tables.ts`, `ports.ts`, `debriefs.ts`, `suggest.ts`, `demand.ts` (kind and covers), `evidence.ts` (debrief resolution and chip), `snapshot.ts`, `score.ts` (asked weights, gap floor), `session.ts` (debrief order);
- `packages/store` 0033 and 0034 (debrief parts first, or all tables at once), `migrate.ts`;
- the contract, the router, `contract.test.ts`, `test-db.ts`;
- `AGENTS.md` (the stale SM2 and SM3 status; the ST6 status).

Tests:
- **a debrief's questions raise those topics' scores.** Seed S1 at `interviewing` (stage rows added by `addStage`) and S2 at `saved` with higher raw demand on topic D. Topic B is in S2's demand only; A is in S1's. A debrief on S1 tags B blanked and A nailed. Then B's demand share and score rise, and B's gap is at least 0.8 until a review after `held_on`. A's score does not fall;
- `date_in_future`, `stage_unknown`, `submission_unknown`;
- `advanceStage` adds an `interviewing` row dated `heldOn`;
- `study.debrief`, `updateDebrief` and `deleteDebrief` are refused from MCP and chat (`attended_only`); `listDebriefs` is open;
- `tagQuestion`: `already_tagged` for an AI caller;
- the `debrief:` ref resolves, mismatches and goes stale after delete;
- `suggestTopics` is deterministic.

**Slice 2: stories and probes (server).**

Files: `packages/profile/src/tables.ts`, `stories.ts` (+ tests), `index.ts`; `packages/study/src/probes.ts`, `practice.ts`; the `pickStories` and CV-evidence gates; the router ports; the contract.

Tests:
- **an unreviewed story is not shown as the user's.** An MCP `profile.setStory` creates `origin: ai`, `reviewed: false`; `pickStories` refuses it with `story_unreviewed`; `nextSession` with `preset: "mock", round: "behavioural"` leaves it out; `study.company` lists no unreviewed story; after `profile.reviewStory` from the page it is picked;
- `story_not_draft` when AI edits or deletes the user's story; `draft_cap`;
- every probe code, including `cv_item_unused` for a `versionOf` rewording no version picks;
- staleness after `cv.setItems` changes the text;
- `cv_quote_mismatch`; `cvFactor`;
- AI practice not recorded; a practice retry is idempotent.

**Slice 3: the war room and scoped sessions (server).**

Files: `packages/study/src/company.ts`, `session.ts` (scope, mock mixes, story and probe items, schedule), `home.ts` (nudge); `apps/api/src/router/study-company.ts` (brief extraction, assembly).

Tests:
- **with a seeded submission at `interviewing`, `study.company` returns exactly its `submission_stages` rows**, its interview with kind and covers, its debriefs, and people from `company_people`; no field is filled when the data is missing;
- an unlinked company returns empty lists, and `candidates` lists the submissions with the same name key;
- brief extraction (present, absent, two sections);
- the mock mix for each round kind; scoped due cards; the same snapshot gives the same items.

**Slice 4: web.** The files of section 9; `apps/web/src/study.test.tsx` additions:
- the war room for a seeded company renders its stage rows and **no element containing "sample"**;
- the debrief form refuses Save until every question has an outcome;
- a draft story renders only under "Drafts from Claude";
- `parseHash` for the new routes;
- `session.ts` `keyAction` for story and probe.

`scripts/study-seed.ts` seeds a company with two linked submissions (one at `interviewing` through `addStage`), an interview in 3 days of kind `technical` with `covers`, a debrief, two reviewed stories, one AI draft and probes.

**Slice 5: the sheet and the skill.** `StudySheet.tsx` with print CSS; `.agents/skills/study-update/SKILL.md`, `interview.md`, `writing.md` (probe rules, with good and bad examples); `agents/company-brief.yaml`.

**By hand in the browser** (`agent-browser` at 390, 768 and 1280, on a throwaway database with the seed):
- the war room of the seeded company: real stages, round card, ranked topics with quotes, "asked" marks, stories, brief, people;
- the empty war room of a company with no linked application;
- the debrief from the submission page at 390: three questions, one untagged, saved; the topic page and home then show the debrief chip, and the company's scoped session starts with the blanked topic;
- a 20-minute mock for `behavioural` and for `technical`, run to the end screen;
- the story bank: write a story, review a draft;
- the probes page with a stale probe;
- the sheet printed to PDF fits one page;
- the plan's scripted checks: no sideways scroll, and no layout shift on reveal or grade.

## 12. Problems with the plan

1. **Applications are not linked to companies.** No submission had a `companyId` when this was written. The only company record is `acme`, whose name key does not match "Acme Bank". The war room, keyed by company, would be empty for the Acme Bank roles. **Smallest fix:** rename the record to "Acme Bank" (`companies.update`) and link them with "Link" on the empty war room (open question 1). Linking new submissions automatically by name key on `submissions.create` is a later change.
2. **`AGENTS.md` says SM2 and SM3 are unmerged; they are merged and migrated.** Slice 1 corrects the status line, so later designs do not plan around a missing package.
3. **"One page per topic or per company" (plan, `study_pages`) is not needed.** The war room is computed from data (section 2), so ST2's note "ST6 relaxes `topic_id` unique" is dropped. A company page written by an agent would be a second place for content without evidence.
4. **The `stories` block is not a page block in ST6.** Stories are picked per interview (`study_interview_stories`) and drawn by the app. A behavioural round has no topic page to hold a block. The catalog row in the plan should read "stories picked for an interview (`study.pickStories`)".
5. **Stories do not fit profile entries.** An entry's value is one form-field value. They go in `profile_stories`, in the same package and under the same reviewed rules, with stricter AI rules (no `overwrite`; AI may touch only its own drafts).
6. **Reported questions conflict with L4 in practice**, and the sites that would have them block automated reading. They are left out (section 3).
7. **The mock shows predicted later stages** ("a common pattern, not confirmed") and a mock interview "answered aloud, scored on a rubric". The first is invented data. The second is ST7. ST6 shows only real stages and self-grades.
8. **"The debrief per submission and stage"** (plan, `study_debriefs`): today no interview stage row exists, and a stage date cannot be in the future. A debrief may add the stage row itself, dated the day of the round (`advanceStage`). Its `stage_id` is optional.
9. **The CV gap term has no mapping from topic to CV.** The skill records it as evidence with a quote that the app checks against the item's current text (section 6). It is not inferred by the app.
10. **`Tracker` has no company**, so scoping needs `companyId` in `TrackedSubmission` and `ofCompany` (section 8).

## Open questions for the user

1. **The Acme Bank war room needs its applications linked to one company record.** Should the record `acme` be renamed "Acme Bank" and all its applications linked? Recommended: yes. One rename and a click per application on the war room, and later applications link from their page.
2. **Questions other people say Acme Bank asked (Glassdoor and the like):** show them at all? Recommended: no, not in ST6. Those sites block automated reading, and a rumoured question shown the night before can send you the wrong way. The war room shows what you were actually asked, from your debriefs.
3. **After a debrief, should the application also move to "interviewing" on that day?** Recommended: yes, a checkbox ticked by default, so the stage history keeps up without a second step.
4. **May Claude draft a story for you to review**, from your CV lines or a debrief note, marked as a draft and never used until you review it? Recommended: yes, at most 5 drafts a day. Only you can write or approve the final words.
5. **The night-before sheet (one printable page per interview: weak topics, three stories, questions to ask them):** in this phase? Recommended: yes, as the last part, dropped if the rest runs long. It reuses the war room's data.

## Built differently (slices 1 to 3, server side, and the text of slice 5; 2026-12-04)

Built in the `study-st6` worktree: interviews with `kind` and `covers`, debriefs and their effect on scoring (slice 1); the story bank, picks, probes, practice and CV evidence (slice 2); `study.company`, scoped and mock sessions and the home's debrief nudge (slice 3); `.agents/skills/study-update/interview.md`, the SKILL.md and writing.md changes and `agents/company-brief.yaml` (slice 5's text). Not built: the web of slice 4 and the night-before sheet (a later task; `study.company` already returns what they need). The owner's answers L43 to L47 are taken. Where the build left the design, it took the smallest sound choice:

1. **Migrations are 0034 (generated) and 0035 (hand-written keys)**, because ST5 took 0033. `migrate.test.ts` lists the six new tables and six keys and has a test from the 0033 state with rows present (submissions and stages, topics, a page, a card, an interview, profile entries, a CV with a version and a pick): every row survives, `cv_evidence` is `[]`, `kind` and `covers` are null, and the checks and keys hold. Every new table and column is in `READONLY_EXCLUDED`.
2. **Practice is idempotent through two partial unique indexes**, `(session_id, story_id)` and `(session_id, probe_id)` where both are set, not one `unique (session_id, story_id, probe_id)`: a null is distinct in a unique key, so the single key would never match a retry.
3. **The asked weight** (section 4, point 1): a debrief's tag counts its submission in the topic's demand (its stage weight, and in `inPlay`) and adds `ASKED_WEIGHT` 3 while it is open; each other open submission of the same company adds `SAME_COMPANY_WEIGHT` 1.5 once, however many debriefs there are. A closed submission adds nothing. A submission with no company record has no company to share.
4. **"Studied since" a debrief** (the gap floor) is a review or answer at or after the earlier of the moment the debrief was recorded and the start of the day after the round. The design's `lastStudiedAt < held_on` compares an instant with a day; studying the morning before the round must not lift the floor, and studying right after recording it must.
5. **CV evidence holds** when the quote (whitespace collapsed) is in the item's title or its text: an experience's role is in its title. It is checked at write time (`cv_item_unknown`, `cv_item_not_yours`, `cv_quote_mismatch`) and again at read time. `setDemand` with `cv` left out keeps what is stored.
6. **"Picked by a version"** (`cv_item_unused`) counts a pick that is not marked `added` (Claude's proposal the user has not settled).
7. **`advanceStage`** (narrowed by the review fixes, point 3 of the last section) adds the implied stage (screening for a recruiter screen, interviewing for any other round) only when the current stage comes before it; otherwise nothing is added and `stage` is null. The row is added by `Tracker.addStage` inside the debrief's transaction (a savepoint of `addStage`'s own transaction), so the submission row is locked first, then the study rows. A row dated before the submission's newest row does not become its current stage (the tracker orders by date).
8. **Mock mixes:** a mock takes the stories and probes the practice schedule offers first, then the others (a mock with everything practised recently would otherwise be empty); ordinary sessions take only those the schedule offers. The first step of a technical or system design mock takes at most two checks per weak topic, so the drill and the probes still fit in 20 minutes. A story or probe item's `why` is the session interview's chip.
9. **Ordinary sessions** with an interview within 7 days set the time of one story or probe per 12 minutes aside first and play them last. Stories for a behavioural, hiring manager or recruiter screen round; probes for any other kind and when the kind is unknown.
10. **A scoped session** (`companyId` or `submissionId`) takes only its topics and its topics' due cards, debrief topics first (blanked, shaky, then the rest by mastery). A company with no application gives an empty session (and an empty preview), never the unscoped one; an unknown `submissionId` is NOT_FOUND. `study.nextSession`'s `minutes` lost its contract default: the router gives 12, or 20 for a mock.
11. **Refusals:** one new code, `point_unknown` (a practice tick that is not a point), under the new reason `practice_refused`; `already_retired` also covers a probe, and `duplicate_item` a story picked twice. The other reasons are the design's (`debrief_refused`, `question_refused`, `probes_refused`, `interview_refused`, `demand_refused`) and `story_refused` for the story bank. `StoryRefusal` in `packages/profile` uses codes of `PAGE_REFUSALS`, and the refusal test now scans `packages/profile/src/stories.ts` too.
12. **The story bank:** reviewing a draft keeps its `origin: ai` (where the words came from) and makes it usable; the user editing a draft makes it `origin: user` and reviewed. An AI caller's edit of its own draft keeps the earlier `originNote` when none is sent. The day cap counts AI drafts created since the local day started (later reviewed or not; counted from a log since the review fixes, point 1 of the last section); the "20 waiting" cap counts unreviewed AI drafts. A missing story on delete is NOT_FOUND. The story bank's operations take the app's time zone (`profileRouter` gained `timeZone`).
13. **`StoryBank` returns whole stories** (origin, note, review and dates too), because a session's story item carries the same `StoryView` as `profile.listStories`. A snapshot loads only `reviewed()`, so a draft can never reach a session, a mock, the war room or the sheet.
14. **`study.company` returns more than section 2's table**, all from data: per application `postingId`, `weakTopics` (its 3 weakest topics with their pages' Summary lines) and `brief.questionsToAsk`, and `shakyProbes`, for the night-before sheet; `focus`, `totalApplications` and `noPosting` (the applications with no stored posting) for the empty states. Whether agents are on is read from `agents.list` (`enabled`), not repeated here. The brief is the last `== Company brief (agent) ==` section of the note, up to the next `== ` heading; "Questions to ask them" runs to the next of the agent's section labels.
15. **Smaller additions to existing outputs:** `TopicView.cvEvidence`; `TopicSummary.asked` (the worst outcome in any debrief) and `cvFactor`; `Preview.stories` and `probes`; `StudyHome.debriefDue`; `StudySession.scope`, `preset` and `round`; `InterviewView.kind` and `covers`. `setInterview`'s `kind` and `covers` left out keep what is stored; null clears them. A question tagged when the debrief is saved has `tagged_by` the page or the CLI.
16. **The debrief chip** of a round of kind `other` reads "asked in your Acme Bank round on 4 Dec · blanked" (no kind word).
17. **Superseded by slice 4** (the next section): the session player plays story and probe items and the debrief chip has its own style. Kept for history: **The web (only so it type-checks, builds and passes):** the session player leaves story and probe items out (`playable` in `session.ts`, as ST4 did before its screens), and the debrief chip takes the interview chip's style until slice 4 gives it one.

## Built differently (slice 4 and the sheet, the web; 2026-12-04)

1. **The timeline merges stage rows and debriefs by date**, then the interview row last (a debrief is placed at the end of its day). The design's order "rows, then debriefs" would put a recruiter screen's debrief after a later interviewing row.
2. **The submission page reads the interview from the war room** (`study.company`), so it shows the current interview only when the submission is linked to a company record; there is no read of one submission's interview. The "Next interview" form works either way.
3. **"Practise these" on the probes page** plays the experience's fresh probes one after another on the page (`study.practice` with no session), because `nextSession` has no probes-only scope. The story bank's "Practise" works the same way for one story.
4. **The topic page shows no debrief chip of its own**: its chips come from the page's `why` refs, which the skill writes. The debrief chip shows on session items (server chips) and the home's topic list shows "asked in a debrief · <outcome>" from `TopicSummary.asked`.
5. **A probe's grade is suggested like a story's**, generalised: every point ticked is nailed, half or more (rounded up) is shaky, fewer is blanked. Both items get a two-minute timer.
6. **On a phone the war room's two Start buttons and the round picker are fixed to the bottom of the screen** (not sticky: a sticky dock at the end of the page would never pin).
7. **The seed** removes a new submission's own "saved" row after adding backdated stages, and sends its one AI draft straight to the throwaway API with `x-exporter-started-by: agent`, since the CLI speaks only as itself.

## Built differently (review fixes; 2026-12-04)

Fixes from the review of the `study-st6` branch, each with its test:

1. **The AI's 5-drafts-a-day cap counts creations**, not the drafts still there: `profile_story_drafts` (one row per AI draft created, purged by the next AI draft once older than the day start) is added to 0034 in place, since 0034 and 0035 are not applied anywhere real, and is hidden from the read-only role (the grant-level test now covers `profile_stories` and `profile_story_drafts`). An AI caller deleting its drafts, or the user editing one into their, frees nothing that day. The 20-waiting cap still counts unreviewed drafts, so deleting frees it (the day cap still holds). The probe cap already counted every probe an AI caller added that day, retired or not; a test confirms it.
2. **The story editor is keyed by the story it edits** (`new` or its ID): switching resets the form and Save uses the ID it was opened with.
3. **`advanceStage` adds nothing when any stage row, current or backdated, is at or past the implied stage** (`needsStage` over `TrackedSubmission.stages`, the stage of every row). On the debrief form the checkbox is unticked, disabled and explained ("the application already has a later stage") when the round's date would place the row before the application's newest stage row (a past day is dated 12:00 UTC by the tracker).
4. **CV evidence quotes at least 15 characters and 3 words** (the contract), from an item a CV version picks (`cv_item_unused` under `demand_refused`, checked at write time only).
5. **Editing a debrief updates its questions in place by position**: surviving positions keep their IDs, a tag keeps who set it while its topic is unchanged, and only removed tail questions are deleted.
6. **A scoped session with no submission (a company with no application) is empty, the mock included.**
7. **`submissionId` scopes to that one submission**, not its company as section 7 said: the war room's per-application buttons want the narrower scope. "Study for <company>" sends `companyId`; the per-application mock sends `submissionId`.
8. **The mock's round** defaults to the interview's kind, else "No round set" (sent as `other`), and resets when another application is chosen.
9. **Links to stored addresses** go through `ExternalLink` (http and https only, `noopener noreferrer`); in the ST6 pages that is the people's LinkedIn link, the only stored address they render.
10. **The night-before sheet caps each list** (6 debrief questions, blanked first then newest; 4 probes; 3 summary lines per topic; 3 stories; 6 questions to ask) with "and N more in the war room" on screen only, and clamps long lines to two in print.
11. **The debrief form** takes today and the date's `max` from `study.home`'s `today` (the app's day), keeps what is typed in `localStorage` (keyed by submission, and by debrief when editing) until it is saved, and edits and deletes a debrief: "Edit" on each debrief of the war room's timeline opens `#study/debrief/<submissionId>?edit=<id>` filled in (the stage checkbox starts unticked), Save calls `study.updateDebrief` with the ID it was opened with, and "Delete this debrief" asks first.
12. **Honest empty values:** `study.company` gives `stage: null` for an application with no stage row and the war room shows "No stage recorded"; readiness shows "Not started" only when mastery is null and "0%" for a real zero.
13. **"Show the checklist" moves focus to the checklist** (its list, `tabIndex -1`, not its first tick, so Enter still saves the grade).
14. **A brief's "Questions to ask them" stops at "Asked in earlier rounds"**, now one of the agent's section labels.
