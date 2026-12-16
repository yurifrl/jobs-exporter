# Study section, phase ST2: the study core

Status: design, written 2026-12-02 from the approved plan `.agents/plans/2026-12-02_study-section.md` (decisions L1 to L20) and the study mocks (not kept in the repository). Not built. It builds on ST1, which is merged into main at `57ccabf`: `packages/blocks`, `apps/web/src/Blocks.tsx` and `apps/api/src/ui.ts`. (The status paragraph in `AGENTS.md` still says ST1 is in a worktree; slice 1 corrects it.) Anything that is not a plan decision is marked **proposed**. Acceptance is ST2's row in "Phases". Where the plan cannot be built as written, "Problems with the plan" gives the smallest change.

## Problems with the plan

1. **The tracker has no interview date.** `submissions.addStage` refuses a date after today (`AddStageInput.date`, "not after today"), and the calendar stays off until a later multi-user version. So "the nearest interview" and "a seeded interview three days away" have no data behind them. **Smallest change (proposed):** add one more study table, `study_interviews` (one upcoming interview per submission, optionally tied to a stage row), and one operation, `study.setInterview`. In ST3 the skill can copy dates into it from `calendar.upcoming` when the calendar is on. ST6's "kind of round" can go on the same row later.
2. **The card cap cannot live in `study.putPage`.** This design creates cards with `study.addCards` (see "Deck and cards"), so the cap of 20 new cards per run is enforced there. The cap of 3 new pages stays in `putPage`. The API has no notion of a "run", so a run becomes **a calendar day per AI caller** (see "Caps"). The rule list changes from "a run adds more than its cap of new cards" to "`study.addCards` refuses when an AI caller's cards for the day would pass 20".
3. **The `sources` block has no `topic` or `why`.** The plan says every block carries both, but the citations block has no evidence of its own; in the mock its `ref` is `"page"`, which is not in the grammar. **Proposed:** `Sources` is the one block without them.
4. **No `why.label` from the agent.** The mock's `why` objects carry a `label` such as "in 9 of 11 postings". An agent-written number is exactly the evidence the gates exist to stop. **Proposed:** `why` is `{ kind, ref }`, and the app writes the chip text from the data the reference resolves to.
5. **Mastery is not stored on `study_topics`.** The plan's table holds "its mastery". **Proposed:** mastery is computed when it is read, from cards and attempts (a few hundred rows), so it cannot go stale.
6. **The `contract → blocks` edge of L7 is not needed** (recommendation and reasons under "Operations"). L7 and the `AGENTS.md` layout paragraph should say "not needed; the handler runs the check".
7. **Found on main, not ST2's own:** `apps/api/Dockerfile` and `apps/worker/Dockerfile` copy each package's `package.json` by name, and `packages/blocks` (from ST1) is missing from both lists. Slice 1 adds `packages/blocks` and `packages/study` to both.

## Layout

| Where | What | New edge |
|---|---|---|
| `packages/blocks/src/page.ts` | The study page catalog (`Page` plus five blocks), `pageShape` and `checkPage` | none |
| `packages/blocks/src/answers.ts` | The pure checkers for choice, numeric and order, `referenceAnswer`, `shuffledOrder` (L11) | none |
| `packages/blocks/src/refs.ts` | The `why.ref` grammar: regexes, `parseRef`, the `WhyRef` type | none |
| `packages/blocks/src/patch.ts` | `applyPagePatch`: the RFC 6902 subset used by `study.patchPage` | none |
| `packages/blocks/src/rules.ts` | `pageWritingRules()` beside the existing `writingRules()` | none |
| `packages/study/` (new) | Tables, data gates, FSRS, mastery, score, session, home | `study → blocks` |
| `packages/contract/src/study.ts` (new, proposed) | The study schemas, imported by `index.ts` (the same pattern as `coverLetter.ts`) | none |
| `apps/api/src/router/study.ts` | The handlers; they pass the tracker's data in to `study` | `apps/api → study` |
| `apps/web/src/pages/study/` | The screens | (`web → blocks` exists already) |

`packages/study` never imports `submissions`. The handler gives it a `Tracker` port (below), the same way `profile.ts` reads `submissions` in the router.

## 1. Blocks

### A study page document

- The root element has key `"page"` and type `Page`, with props `{ topic: <slug>, title: 1–120 chars }`. Its `children` list the blocks in order: 1 to 24 of them.
- Each block is an element whose **key is its ID** (ST0 finding). A key matches `^[a-z0-9]+(-[a-z0-9]+)*$` and is at most 64 characters. Keys must stay the same across revisions, because attempts and flags point at `(page, key)`.
- The tree is flat. A block has no `children` and no `on`. A page has at most one `Summary` and at most one `Sources`.
- **No general components are allowed inside a study page (proposed).** `Heading`, `Text` and the rest would carry prose that bypasses the evidence and source rules. A page is only study blocks.
- **Component type names are PascalCase (proposed)**, matching ST1: `Page`, `Summary`, `Sources`, `Deck`, `Check`, `Clip`. This document still calls them summary, sources, deck, check and clip in prose.
- **A separate catalog (proposed).** `pageCatalog = defineCatalog(documentSchema, { components: {...}, actions: {} })`. It reuses ST1's `documentSchema`, so a chat document can never hold a study block and a page can never hold a chat component. L19's `studyRef` is the only bridge, and it comes later.
- **Every block's `topic` equals the page's topic in ST2 (proposed).** ST6's company pages relax this.

### Common part

```ts
const slug = z.string().min(3).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const id = z.number().int().positive();           // a row ID (source, card)
const why = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("demand"),    ref: z.string().regex(DEMAND_REF) }),
  z.strictObject({ kind: z.literal("source"),    ref: z.string().regex(SOURCE_REF) }),
  z.strictObject({ kind: z.literal("weakness"),  ref: z.string().regex(MASTERY_REF) }),
  z.strictObject({ kind: z.literal("interview"), ref: z.string().regex(INTERVIEW_REF) }),
]);
const common = { topic: slug, why };
```

Because each `kind` is tied to its own regex, the strict layer refuses a kind that does not match its ref, and the JSON Schema shows the pairing to the agent.

### `why.ref` grammar (`refs.ts`)

| kind | ref | Regex |
|---|---|---|
| demand | `topic:<slug>/demand` | `^topic:([a-z0-9]+(?:-[a-z0-9]+)*)/demand$` |
| source | `source:<study_sources.id>` | `^source:([1-9][0-9]{0,9})$` |
| weakness | `topic:<slug>/mastery` | `^topic:([a-z0-9]+(?:-[a-z0-9]+)*)/mastery$` |
| interview | `submission:<submissions.id>/stage:<submission_stages.id>` | `^submission:([1-9][0-9]{0,9})/stage:([1-9][0-9]{0,9})$` |

```ts
export type WhyRef =
  | { kind: "demand"; topic: string }
  | { kind: "source"; source: number }
  | { kind: "weakness"; topic: string }
  | { kind: "interview"; submission: number; stage: number };
export function parseRef(ref: string): WhyRef | null;
```

Rule layer in `blocks`: the topic named in a demand or weakness ref must equal the block's `topic` (`ref_topic_mismatch`).

### The five blocks

| Type | Props (besides `topic` and `why` where marked) | Limits and rules |
|---|---|---|
| `Summary` | common; `title?` (1–120; shown as "What an interviewer wants to hear" when left out); `lines` | `lines`: 1–3 strings of 1–300 chars |
| `Sources` | `items: id[]` only, no `topic` or `why` (Problem 3) | 1–40 items, all different (`duplicate_item`) |
| `Deck` | common; `title?` (1–120); `cards: id[]` (`study_cards` IDs) | 1–50 cards, all different (`duplicate_item`) |
| `Check` | common; `prompt` (1–500); `source: id`; `explain` (1–1000); `kind` and per kind below | — |
| `Clip` | common; `title` (1–120); `source: id`; `start`, `end` (whole seconds, 0–86 400); `takeaway` (1–240, one sentence) | `end > start` (`clip_bad_range`); `end - start ≤ 360` (`clip_too_long`) |

`Check` per kind (a discriminated union on `kind`):

| kind | Fields | Rules |
|---|---|---|
| `choice` | `options`: 2–6 strings of 1–300 chars; `correct`: whole number 0–5 | Options differ after trim and lower-case (`duplicate_options`). Exactly one correct answer (proposed; no "select all"). `correct` outside the options fails L10 (`reference_fails`) |
| `numeric` | `answer: { value: finite number, tolerance: number ≥ 0, unit?: 1–24 chars }` | Tolerance is absolute. When `value ≠ 0`, tolerance ≤ 10% of `|value|`; when `value = 0`, tolerance ≤ 0.01 (`tolerance_too_wide`, proposed). The unit is fixed by the exercise: the user types only the number |
| `order` | `items`: 3–8 strings of 1–200 chars, **written in the correct order** (proposed; no separate `correct` array) | Items differ (`duplicate_items`). The page shows them shuffled by `shuffledOrder` |

If json-render's `Components<typeof pageCatalog>` typing or `catalog.validate` cannot take a union as a component's props, the implementer splits `Check` into `CheckChoice`, `CheckNumeric` and `CheckOrder` with the same fields. That is the only fallback allowed, and it must be checked in the first commit of slice 1.

### `checkPage` (`page.ts`)

```ts
export type PageProblem = { code: string; path: string; message: string };
export type PageCheckResult = { ok: true; document: PageDocument } | { ok: false; problems: PageProblem[] };
export function checkPage(input: unknown): PageCheckResult;   // never throws, like check()
```

It runs ST1's three layers: the strict `pageShape`, then `pageCatalog.validate`, then the tree walk. ST1's `walk` in `check.ts` is exported and typed over `{ children?: string[] }`. The rule layer then adds:

- the root key is `page` with type `Page` (`root_not_page`);
- only the root has children (`nested_block`);
- at most 24 blocks (`too_many_blocks`);
- at most one `Summary` and one `Sources` (`duplicate_block`);
- `ref_topic_mismatch` and `block_topic_mismatch` (a block's `topic` differs from the `Page`'s);
- the clip, choice, numeric and order rules above;
- **L10:** for every `Check`, `gradeCheck(props, referenceAnswer(props)).correct` must be true (`reference_fails`).

Every message starts with its code, as ST1's walk messages do (`missing_child: ...`). A strict-layer issue on `/elements/<k>/type` becomes `unknown_block`; every other strict issue becomes `invalid_block`.

### Checkers (`answers.ts`, L11)

```ts
export type Answer =
  | { kind: "choice"; choice: number }
  | { kind: "numeric"; text: string }
  | { kind: "order"; order: number[] };      // indices into props.items, in the order the user left them
export type Verdict =
  | { kind: "choice"; correct: boolean; chosen: number; right: number }
  | { kind: "numeric"; correct: boolean; value: number; expected: number; tolerance: number }
  | { kind: "order"; correct: boolean; inPlace: number; misplaced: { position: number; belongsAt: number }[] };
export type Invalid = { invalid: "not_a_number" | "bad_choice" | "not_a_permutation" | "wrong_kind" };

export function gradeCheck(props: CheckProps, answer: Answer): Verdict | Invalid;
export function referenceAnswer(props: CheckProps): Answer;   // choice: correct; numeric: String(value); order: 0..n-1
export function parseNumber(text: string, unit?: string): number | null;
export function shuffledOrder(key: string, n: number): number[];  // deterministic; never the identity for n ≥ 2
```

Edge cases:

- **`parseNumber`:**
  - Trim, then remove spaces and `_`.
  - Remove a trailing unit when it equals `unit` (case-insensitive) and, when `unit` is `%`, a trailing `%`.
  - A string with both `,` and `.` is refused, so thousands separators are refused. A single `,` is read as the decimal point.
  - It must then match `^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$`. Anything else is `null`, which gives `not_a_number`.
- **Numeric tolerance:** correct when `|x - value| ≤ tolerance + 1e-9 × max(1, |value|)`.
- **Choice:** a choice outside `0..options.length-1` is `bad_choice`.
- **Order:** `order` must be a permutation of `0..n-1`, else `not_a_permutation`. The answer is correct only when every item is in place; there is no partial credit in the result. `inPlace` and `misplaced` drive the "2 of 6 out of place / belongs at 4" display in the mock.
- **`shuffledOrder`:** a seeded Fisher–Yates on an FNV-1a hash of `key`. If the result is the identity, it rotates by one. The session and the topic page pass the block key, so the browser and the API agree on the order shown.
- An `Invalid` result is never recorded as an attempt. The API answers 400 `bad_answer`, and the page says "Type a number" or similar.

### Writing rules (`rules.ts`)

`reference()` takes a catalog argument. `pageWritingRules()` prints:

- the page shape and the ref grammar;
- the order of calls: `study.putSources` → `study.setDemand` (creates the topic) → `study.addCards` → `study.putPage`;
- every refusal code with one line each;
- an example page. A test checks that the example passes `checkPage`.

`study.catalog` returns `{ rules: pageWritingRules(), schema: z.toJSONSchema(pageShape) }`.

### Patches (`patch.ts`)

```ts
export type PatchOp = { op: "add" | "remove" | "replace" | "test"; path: string; value?: unknown };
export function applyPagePatch(document: unknown, ops: PatchOp[]):
  { ok: true; document: unknown } | { ok: false; problems: PageProblem[] };
```

This is our own implementation of the subset, about 60 lines, applied to a `structuredClone`. ST0 pinned the library's `applySpecPatch` doing three things we do not want: changing the object in place, creating a missing path on `replace`, and silently ignoring an out-of-range index. Rules:

- Paths start with `/elements/`.
- `replace`, `remove` and `test` need the path to exist (`patch_path_missing`).
- An array `add` takes an index ≤ length, or `-`.
- A failed `test` gives `patch_test_failed`.
- At most 50 ops.

The result then goes through `checkPage` and the study gates in full.

### `studyRef` in the chat (L19): design only, built later

`StudyRef` is a leaf in ST1's chat catalog with props `{ topic: slug, block?: key, card?: id }`: exactly one of `block` or `card`, or neither for the whole page. The web component loads the item with `study.getPage` or `study.listCards` and draws it with the same item components the topic page uses, read-only. A failed lookup draws "This study item no longer exists". **It belongs to ST3** (the skill and chat start pointing at stored items then). ST2's acceptance does not need it, and ST2 does not depend on the chat (plan, ST2 row).

## 2. Data (`packages/study/src/tables.ts`)

Migration numbers: the latest on main is `0029_cv_export_path.sql`, so ST2 takes **`0030_study.sql`** (generated by `drizzle-kit generate`) and **`0031_study_keys.sql`** (hand-written with `--custom`, like `0017_agents_keys.sql`), journal idx 30 and 31. **They are renumbered at merge** if another branch takes those numbers first. `packages/store/drizzle.config.ts` gains `"../study/src/tables.ts"`.

There is no owner column. A later multi-user version would add `user_id` to all nine tables, and these unique keys become per user: `study_topics(slug)`, `study_sources(url)` and `study_interviews(submission_id)`. The others are scoped through their topic or page.

All times are `timestamptz`. `StartedBy` is a text column with a check over `STARTED_BY`.

### `study_topics`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| slug | text not null unique | check: slug pattern, 3–60 characters |
| title | text not null | 1–120 |
| demand | jsonb not null default `'[]'` | `{ submissionId: number; quote: string }[]`, replaced whole by `study.setDemand` |
| demand_set_at | timestamptz | null until the first `setDemand` |
| created_at, updated_at | timestamptz not null default now() | |

### `study_interviews` (Problem 1, proposed)

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| submission_id | integer not null unique | FK in 0031 → `submissions.id` on delete cascade |
| stage_id | integer | FK in 0031 → `submission_stages.id` on delete set null |
| at | timestamptz not null | when the interview is |
| set_by | text not null | `StartedBy` |
| created_at, updated_at | | |

### `study_sources`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| url | text not null unique | normalized: lower-case host, no fragment, no `utm_*`, no trailing `/`; check `^https?://` |
| title | text not null | 1–200 |
| tier | text not null | check in (`primary`, `curated`, `anecdotal`) |
| read_at | timestamptz | when the skill last read it |
| created_at, updated_at | | |

### `study_pages`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| topic_id | integer not null unique → study_topics on delete cascade | one page per topic in ST2; ST6 relaxes this |
| document | jsonb not null | the checked `{ root, elements }`, stored exactly as sent |
| version | integer not null | starts at 1, +1 on every write |
| written_by | text not null | `StartedBy` of the last write |
| created_by | text not null | `StartedBy` of the first write (the page cap counts this) |
| created_at, updated_at | | |

### `study_page_revisions`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| page_id | integer not null → study_pages on delete cascade | |
| version | integer not null | unique (page_id, version) |
| document | jsonb not null | **every** version, the current one included, so "what changed" compares n−1 with n |
| written_by | text not null | |
| written_at | timestamptz not null | |
| note | text | for example "card 12 replaced by 31" on a server-made revision |

### `study_cards`: the FSRS state for `ts-fsrs` 5.x

Pin `ts-fsrs` at **`5.4.2`** exactly: the newest 5.x, MIT, `engines.node >=20`, no dependencies. The 6.x line has an async scheduler and is outside L9.

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| topic_id | integer not null → study_topics on delete cascade | |
| source_id | integer not null → study_sources on delete restrict | must be tier `primary` when created |
| front | text not null | 1–500 |
| back | text not null | 1–1500 |
| front_key | text not null | lower-case, whitespace collapsed; for duplicates |
| due | timestamptz not null | `Card.due` |
| stability | double precision not null | `Card.stability` |
| difficulty | double precision not null | `Card.difficulty` |
| elapsed_days | integer not null | `Card.elapsed_days` (deprecated in 5.x, kept so the card round-trips) |
| scheduled_days | integer not null | `Card.scheduled_days` |
| learning_steps | integer not null | `Card.learning_steps` |
| reps | integer not null | `Card.reps` |
| lapses | integer not null | `Card.lapses` |
| state | smallint not null | `State`: 0 New, 1 Learning, 2 Review, 3 Relearning; check 0–3 |
| last_review | timestamptz | `Card.last_review` |
| retired_at | timestamptz | set once; never cleared |
| replaced_by | integer → study_cards on delete set null | |
| created_by | text not null | `StartedBy` (the card cap counts this) |
| created_at | timestamptz not null | |

Indexes:

- unique `(topic_id, front_key) where retired_at is null`
- `(due) where retired_at is null`
- `(topic_id)`

A new card's state comes from `createEmptyCard(now)`.

Scheduler (proposed): `fsrs(generatorParameters({ enable_fuzz: false }))`, with the other parameters at their defaults (`request_retention` 0.9, short-term steps on). Fuzz is off so that the tests and the interval previews are exact.

### `study_reviews`

These are `ReviewLog` fields as `f.next()` returns them.

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| card_id | integer not null → study_cards on delete cascade | |
| rating | smallint not null | 1–4 (`Rating` Again, Hard, Good, Easy) |
| state, due, stability, difficulty, elapsed_days, last_elapsed_days, scheduled_days, learning_steps | as in `ReviewLog` | |
| reviewed_at | timestamptz not null | `ReviewLog.review` |
| session_id | uuid | |
| duration_ms | integer | 0–300 000 |
| started_by | text not null | |

Indexes: `(card_id, reviewed_at)`, and unique `(session_id, card_id) where session_id is not null`. The unique key makes a repeated grade idempotent.

### `study_attempts`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| page_id | integer not null → study_pages on delete cascade | |
| page_version | integer not null | the version the answer was graded against |
| block_key | text not null | |
| topic_id | integer not null → study_topics on delete cascade | |
| kind | text not null | check in (`choice`, `numeric`, `order`, `clip`) |
| answer | jsonb not null | the `Answer`, or `{ watched: boolean }` for a clip |
| correct | boolean | null for a clip |
| detail | jsonb | the `Verdict` |
| session_id | uuid | |
| duration_ms | integer | 0–300 000 |
| started_by | text not null | |
| answered_at | timestamptz not null | |

Indexes: `(page_id, block_key, answered_at)`, `(topic_id)`, and unique `(session_id, page_id, block_key) where session_id is not null`.

### `study_flags`

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| card_id | integer → study_cards on delete cascade | |
| page_id | integer → study_pages on delete cascade | |
| block_key | text | |
| note | text | up to 500 |
| started_by | text not null | |
| created_at | timestamptz not null | |
| resolved_at | timestamptz | |
| resolution | text | check in (`card_retired`, `block_changed`, `block_removed`) |

Check: either `card_id` is set, or both `page_id` and `block_key` are set, never both forms. Flags resolve themselves (proposed):

- retiring or deleting a card resolves its open flags (`card_retired`);
- a `putPage` or `patchPage` that changes a flagged block's JSON resolves its flags (`block_changed`), and one that removes the block resolves them as `block_removed`.

### Left for later

`study_datasets` (ST4) and `study_debriefs` (ST6).

### `0031_study_keys.sql`

Two cross-package foreign keys: `study_interviews.submission_id` and `study_interviews.stage_id`. Demand lives in jsonb and carries no key: a deleted submission's ID is skipped when scoring.

### `packages/store/src/migrate.ts`

All nine tables go into `READONLY_EXCLUDED` with every column, and the doc comment is updated to say so. They are per user, the same reason as the CV and profile tables. Without this, `migrate.test.ts` fails.

### Deck and cards (L8): `addCards` first, the page refers by ID

**Decision: cards are created with `study.addCards`, and a `Deck` block holds only card IDs.** Reasons:

- **There is one shape.** The document the agent reads back is the document it wrote. If the server split cards out of the block, the stored deck (IDs) and the sent deck (content) would differ, and patches would target a shape the agent never wrote.
- **L8 holds by construction.** A page has no card content, so rewriting a page cannot edit a card.
- **There is no edit path to guard.** A card is never edited at all, with or without reviews. A change is `study.retireCard({ id, replacedBy })` after `addCards`.
- **The cost is one more call per run**, with IDs the agent already gets back from `addCards`.

`retireCard` with `replacedBy` puts the new ID in place of the old one in every deck that lists it: one new revision per page, `written_by` set to the caller, `note` "card 12 replaced by 31". Without `replacedBy`, it removes the ID; a deck left empty is removed from its page. `replacedBy` must be a live card in the same topic.

## 3. The gates (L10)

All refusals from `putPage` and `patchPage` have one shape: one error carrying every problem found, so the agent can fix everything in one more call.

```ts
throw new ORPCError("BAD_REQUEST", {
  message: `Refused "study.putPage": ${n} problems. Fix these and send the page again:\n${lines}`, // first 20, then "and N more"
  data: { reason: "page_refused", problems: PageProblem[] },   // all of them
});
```

The page keeps its last good version. A version mismatch is the one exception:

```ts
new ORPCError("CONFLICT", { message: 'Refused "study.putPage": version_conflict: the page is at version 7, not 6', data: { reason: "version_conflict", version: 7 } })
```

`study.addCards` and `study.putSources` use the same shape with `reason: "cards_refused"` and `reason: "sources_refused"`. A batch is all or nothing.

### Structure (in `packages/blocks`, `checkPage`)

| Code | When |
|---|---|
| `unknown_block` | an element type outside the page catalog (the plan's "outside the catalog") |
| `invalid_block` | any other field that breaks a block's schema, including a `why` whose kind and ref do not match |
| `root_not_found`, `missing_child`, `orphaned_element`, `shared_element` | from ST1's walk |
| `root_not_page`, `nested_block`, `too_many_blocks`, `duplicate_block` | page rules |
| `block_topic_mismatch`, `ref_topic_mismatch` | topic rules |
| `clip_bad_range`, `clip_too_long` | the clip rules (the plan's six minutes) |
| `duplicate_options`, `duplicate_items`, `duplicate_item`, `tolerance_too_wide` | check and list rules |
| `reference_fails` | L10: a reference answer is not correct under its own checker |

### Data (in `packages/study`, `gatePage(db, tracker, document, { topic, startedBy, now })`)

| Code | When |
|---|---|
| `topic_mismatch` | the `Page` props `topic` differs from the route's `{topic}` |
| `ref_unresolved` | a `why.ref` does not resolve (rules below) |
| `source_unknown` | an ID in `Sources.items`, `Check.source` or `Clip.source` is not in `study_sources` |
| `source_not_on_page` | a check's, clip's or card's source, or a `source:<id>` ref, is not listed in the page's `Sources` block |
| `source_tier` | a `Check.source` is not `primary`, or a `Clip.source` is `anecdotal` (the plan's "wrong tier backs a fact") |
| `clip_not_youtube` | a clip source's URL is not a YouTube video address (`youtube.com/watch?v=`, `youtu.be/`, `youtube.com/embed/`, `youtube-nocookie.com/embed/`; video ID `[A-Za-z0-9_-]{11}`) |
| `card_unknown`, `card_retired`, `card_topic_mismatch` | a deck's card |
| `page_cap` | a new page by an AI caller when that caller kind has already created 3 pages today |

How each `why.ref` resolves:

- **demand:** the topic has at least one demand entry whose submission still exists and is not at `rejected` or `withdrawn`.
- **source:** the source exists and is listed in this page's `Sources` block.
- **weakness:** the topic's mastery is known (not null) and below 0.7 (proposed). A weakness claim with no evidence, or about a strong topic, is refused.
- **interview:** the submission exists and the stage row belongs to it.

What is checked mechanically in ST2 and what is left to the skill:

- **Mechanical:**
  - card sources are `primary` (checked in `addCards`) and check sources are `primary`;
  - clip sources are not anecdotal;
  - every source used on a page is cited in its `Sources` block;
  - in `putSources`: a LinkedIn host is refused (`linkedin_refused`), and a known anecdotal host can only be tier `anecdotal` (`tier_not_allowed`). The hosts are `reddit.com`, `glassdoor.*`, `teamblind.com`, `blind.com`, plus any subdomain; the list lives in `packages/study/src/sources.ts`;
  - a source that live cards use cannot have its tier changed (`source_in_use`).
- **Left to the skill (ST3):** whether a URL marked primary really is official, whether the fact is on the page, the fresh-agent fact check, that a clip has a transcript (L12), and that summary lines are sourced. A summary has no source field in ST2.

### `addCards` refusals

| Code | When |
|---|---|
| `unknown_topic` | the topic does not exist |
| `source_unknown`, `source_tier` | the source is unknown or not primary |
| `duplicate_card` | the same `front_key` exists among the topic's live cards or within the batch |
| `card_cap` | below |

### Caps: what a "run" is to the API (proposed)

There is no run ID. **An AI caller (`chat`, `mcp`, `agent`) may create at most 20 cards and 3 new pages per calendar day** in `settings.timeZone`. The count is rows with `created_by` in `AI_CALLERS` and `created_at` today. The page and the CLI have no cap.

This is honest: the skill runs at most once a day (L14), it cannot reset the count, and it needs no new concept. A second run on the same day is refused and says so in its report.

## 4. Scoring and the session

All of this is pure functions in `packages/study/src/score.ts` and `session.ts`, over a snapshot that `loadSnapshot(db, tracker, now)` builds. The tests call the pure functions with literal snapshots.

```ts
export type Tracker = {
  /** Current stage (newest entered_at, then highest id), title and company of these submissions; unknown IDs are left out. */
  submissions(ids: number[]): Promise<{ id: number; title: string; companyName: string; stage: Stage; stageIds: number[] }[]>;
};
```

`apps/api/src/router/study.ts` implements `Tracker` with a query on `submissions` and `submission_stages`.

### Mastery (in [0, 1], or null)

- **Denominator:** the topic's live cards plus the `Check` blocks on its page.
- **Numerator:** each reviewed card adds `f.get_retrievability(card, now, false)`; a New card adds 0. Each check whose latest attempt is correct adds 1.
- **Null** when no card of the topic has been reviewed and no check has an attempt (there is no evidence).
- Clips do not count.

The CV term ("no evidence in the CV") waits for ST3/ST6.

### Score = demand × gap × urgency (range 0 to 3)

| Term | Range | Formula | When data is missing |
|---|---|---|---|
| demand | 0–1 | `raw / max(raw over all topics)`, where `raw = Σ weight(current stage)` over the topic's demand entries | If no topic has any demand entry (before the skill or a seeded `setDemand`), demand = 1 for every topic. Otherwise a topic with no entries has 0 |
| gap | 0–1 | `1 − mastery` | mastery null → gap 1 (unknown counts as not known) |
| urgency | 1–3 | `d` = days from now to the nearest future `study_interviews.at` of a submission in the topic's demand; `d ≤ 14` → `1 + 2 × (1 − d/14)` | no such interview → 1 |

Stage weights (proposed): interviewing 3, offer 3, screening 2, applied 1.5, saved 1, rejected 0, withdrawn 0.

Ties are broken by gap (higher first), then slug.

The "in N of M postings" chip:

- N = the topic's demand submissions with weight > 0;
- M = submissions not rejected or withdrawn.

### `nextSession(minutes, snapshot)`: deterministic

The session is **not stored**: the same snapshot and clock always give the same items.

Time estimates (proposed, chosen to reproduce the mock's 5, 12 and 30 minutes):

| Item | Minutes |
|---|---|
| card (due or new) | 0.5 |
| check, choice | 1 |
| check, numeric | 1.5 |
| check, order | 1.5 |
| clip | (end − start)/60 + 0.5 |

Algorithm (`minutes` is a whole number from 1 to 60; the page offers 5, 12 and 30):

1. **Due cards:** live cards with `state ≠ New` and `due ≤ end of today` in `timeZone`, sorted by `due`, then `id`.
2. **Topic order:**
   - Let **I** be the nearest interview with `now ≤ at ≤ now + 14 days` (ties: earlier `at`, then lower submission ID).
   - If I exists, the first topics are those in I's submission's demand that have a page, by mastery ascending (null counts as 0), then score descending, then slug. The first of these is "the interview's weakest topic".
   - Then every other topic with a page, by score descending, then slug.
3. **Card budget:** if step 4 would find any item, due cards may use at most 60% of `minutes` (proposed; see question 1). Otherwise they may use all of it. Take due cards in order while they fit. `moreDue` = the count left behind.
4. **Topic material:** for each topic in order, while at least 0.5 minutes remain, go through its page's blocks in page order:
   - New cards from its decks, in deck order, skipping cards already in the session. At most 5 new cards per session, and at most `10 − (cards introduced today)` per day (proposed).
   - At most one clip per whole 12 minutes in the session (`floor(minutes/12)`, so none in 5 minutes), whose block has no `watched: true` attempt.
   - Checks last: those whose latest attempt was wrong first, then those never tried. A check answered correctly in the last 7 days is skipped. Page order within each group.
   - An item that does not fit is skipped and the next one is tried (greedy, in order).
5. **Output** (sketch):

```ts
{ minutes, plannedMinutes, moreDue, interview: InterviewView | null,
  topics: { slug, title, mastery }[],
  items: SessionItem[] }
```

The `topics` in the output are those in the session, with their mastery at the start, for the end screen. A `SessionItem` is one of:

- `{ kind: "card", card: CardView, why: Chip[], next: { again, hard, good, easy } }`. The `next` values are ISO due dates from `f.repeat(card, now)`.
- `{ kind: "check", topic, pageVersion, block, props: CheckProps, source: SourceView, why: Chip[], lastCorrect: boolean | null }`.
- `{ kind: "clip", topic, pageVersion, block, props: ClipProps, videoId, source: SourceView, why: Chip[] }`.

A `Chip` is `{ kind, text }`, with text written by the app (Problem 4):

- demand: "in 7 of 11 of your postings";
- weakness: "your mastery 45%";
- interview: "Acme Bank SRE interview in 3 days", or "Acme Bank · interviewing" when no date is set;
- source: "source: <title>".

### Progress through a reload (proposed)

- The page makes a session ID (`crypto.randomUUID()`) and keeps `{ id, minutes, startedAt, items, index, results }` in `localStorage` under `exporter.study.session`. `results` holds each item's verdict or grade.
- Every grade and answer is sent at once with `session` and `durationMs`.
- On load, a stored session younger than 6 hours with `index < items.length` resumes. The home screen then shows "Continue session (item 5 of 14)".
- A repeated grade or answer for the same session and item hits the unique index and returns the stored result. So a reload between the server's reply and the local save never records twice.
- Re-showing cards: a card graded Again is shown once more at the end of the session if its new `due` has passed by then. The player appends it on the client.

## 5. Operations

**`contract → blocks`: not added (recommended).**

- The contract types the page loosely: `PageDocumentInput = z.looseObject({ root: z.string(), elements: z.record(z.string(), z.unknown()) })`. `looseObject` matters: a plain `z.object` would silently drop unknown top-level keys before the check sees them.
- The handler runs `checkPage`, so every refusal reaches the agent in one shape, in our words. A strict schema at the oRPC layer would refuse half the problems as oRPC validation issues, and the rest later as ours (`ui.ts` takes the same approach).
- The agent gets the full schema from `study.catalog`.
- Output documents are typed loosely too. The web app types them by passing them through `checkPage` from `@exporter/blocks`; a stored page always passes.

All operations go into `packages/contract/src/study.ts` and `contract.study`. MCP, chat and the CLI pick them up from the contract unchanged. Each slice adds its own operations together with their handlers, because a contract procedure without a handler fails the typecheck. `contract.test.ts`'s list of every operation is updated.

Routes, in two tables by slice. Every operation is open to MCP and chat (L16) except the three marked attended only.

Slice 1:

| Operation | Effect | Route | Input | Output |
|---|---|---|---|---|
| `study.catalog` | read | GET `/study/catalog` | `{}` | `{ rules: string, schema: object }` |
| `study.listSources` | read | GET `/study/sources` | `{ tier? }` | `{ sources: SourceView[] }` |
| `study.putSources` | write | POST `/study/sources` | `{ sources: { url, title, tier, readAt? }[] }` (1–50; upsert by normalized URL) | `{ sources: SourceView[] }` (with IDs) |
| `study.setDemand` | write | POST `/study/demand` | `{ topics: { slug, title, demand: { submissionId, quote (1–300) }[] (0–50) }[] }` (1–50; creates missing topics; replaces each listed topic's demand; unknown submission → `submission_unknown`) | `{ topics: TopicView[] }` |
| `study.setInterview` (proposed) | write | POST `/study/interviews` | `{ submissionId, stageId?, at: ISO datetime \| null }` (null clears) | `{ interview: InterviewView \| null }` |
| `study.listCards` (proposed) | read | GET `/study/cards` | `{ topic?, retired?: "yes" \| "no" \| "all" (default no) }` | `{ cards: CardView[] }` |
| `study.addCards` | write | POST `/study/cards` | `{ cards: { topic, front, back, source }[] }` (1–20) | `{ cards: CardView[] }` |
| `study.retireCard` | write | POST `/study/cards/{id}/retire` | `{ id, replacedBy? }` | `{ card: CardView, pagesChanged: string[] }` |
| `study.deleteCard` | write, **attendedOnly** | DELETE `/study/cards/{id}` | `ById` | `NoOutput` (removed from decks with a revision; its reviews go with it) |
| `study.getPage` | read | GET `/study/topics/{topic}/page` | `{ topic, version? }` | `StudyPage` |
| `study.putPage` | write | PUT `/study/topics/{topic}/page` | `{ topic, document, expectedVersion?: int \| null }` (null: must be new) | `StudyPage` |
| `study.patchPage` | write | PATCH `/study/topics/{topic}/page` | `{ topic, ops: PatchOp[] (1–50), expectedVersion? }` | `StudyPage` |
| `study.deletePage` | write, **attendedOnly** | DELETE `/study/topics/{topic}/page` | `{ topic }` | `NoOutput` (revisions, attempts and block flags go with it) |

Slice 2:

| Operation | Effect | Route | Input | Output |
|---|---|---|---|---|
| `study.listTopics` | read | GET `/study/topics` | `{}` | `{ topics: TopicView[] }` (demand count, N of M, mastery, score, page version, live/new/due card counts, nearest interview) |
| `study.progress` | read | GET `/study/progress` | `{ topic? }` | `{ topics: { slug, mastery, cards: { live, new, due, lapses }, failedChecks: { block, prompt, lastAt }[], lastStudiedAt }[] }` |
| `study.nextSession` | read | GET `/study/session` | `{ minutes: coerce int 1–60, default 12 }` | the session above |
| `study.grade` | write | POST `/study/cards/{id}/grade` | `{ id, rating: "again" \| "hard" \| "good" \| "easy", session?: uuid, durationMs? }` | `{ card: CardView, review: { id, reviewedAt } }` (`card_retired` refused) |
| `study.answer` | write | POST `/study/topics/{topic}/page/blocks/{block}/answers` | `{ topic, block, answer: Answer \| { kind: "clip", watched: boolean }, version?, session?, durationMs? }` (graded against `version` when given, from its revision) | `{ verdict: Verdict \| null, attemptId }` (`bad_answer` → 400) |
| `study.flag` | write | POST `/study/flags` | `{ cardId, note? } \| { topic, block, note? }` | `{ flag: FlagView }` |
| `study.listFlags` | read | GET `/study/flags` | `{ open?: "yes" \| "no" \| "all" (default yes) }` | `{ flags: FlagView[] }` |
| `study.home` | read | GET `/study/home` | `{}` | `Home` (below) |
| `study.resetProgress` | write, **attendedOnly** | POST `/study/progress/reset` | `{ topic? }` | `{ cards: number, reviews: number, attempts: number }` (deletes reviews and attempts; cards go back to `createEmptyCard(now)`) |

`StudyPage` is `{ topic: TopicView, version, writtenBy, updatedAt, document, cards: Record<id, CardView>, sources: Record<id, SourceView>, why: Record<blockKey, Chip>, lastAttempts: Record<blockKey, { correct: boolean | null, at }>, changed: string[] }`. `changed` lists the block keys added or changed since the previous version.

`Home` is `{ today, interview, previews: { 5|12|30: { cards, clips, checks, minutes } }, readiness: { submissionId, title, companyName, readiness, weakest, interviewAt }[], topics: TopicView[], minutesByDay: { day, minutes }[14], counts: { topics, pages, cards, due } }`.

- `readiness` is the mean mastery of the submission's demanded topics, with null counted as 0.
- `minutesByDay` sums `duration_ms` from reviews and attempts per local day.

Deferred: `study.putDataset` (ST4), `study.listDebriefs` and `study.debrief` (ST6), `pages.read` (ST3), `studyRef` (ST3).

Writes record `written_by`, `created_by` or `started_by` from `context.startedBy`. `nextSession` and `home` are reads with no side effects.

## 6. Web

### Routes

`route.ts`:

- `VIEWS` gains `"study"`.
- `Route` gains `part: string | null`: the raw second segment. Today a non-numeric second segment is lost, because `id` is null and `sub` takes the third.

| Hash | Screen |
|---|---|
| `#study` | home |
| `#study/topic/<slug>` | topic page (`part === "topic"`, `sub` = slug) |
| `#study/session?minutes=12` | session player |

`App.tsx`:

- adds the tab `{ view: "study", label: "Study" }` after CV;
- renders the three screens;
- **leaves out `<header className="top">` on `#study/session`**: the player is full-screen as in the mock, and Esc or ✕ returns to `#study`.

### Files (`apps/web/src/pages/study/`)

| File | Holds |
|---|---|
| `StudyHome.tsx` | the home screen |
| `StudyTopic.tsx` | the topic page: header, chips, "Updated by … , version N; changed blocks marked", the drawn page |
| `StudyBlocks.tsx` | `defineRegistry(pageCatalog, { components, actions: {} })` inside `JSONUIProvider` and `Renderer`, as `Blocks.tsx` does for the chat. Page data (cards, sources, chips, last attempts, the answer handler) comes through a React context, because a json-render component sees only its props |
| `items.tsx` | `CardFace`, `ChoiceItem`, `NumericItem`, `OrderItem`, `ClipItem`, `WhyChips`, `FlagButton`, shared by the topic page and the player |
| `StudySession.tsx` | the player: progress segments, one item at a time, keyboard, swipe, end screen |
| `session.ts` | pure: the `localStorage` store, the reducer (`advance`, `record`, `resume`), `keyAction(item, state, key)`, `formatInterval` |
| `study.css` | imported by the three screens, as `CvPage.tsx` imports `cv.css` |

`Blocks.tsx` does not change. The reuse is its pattern (registry, provider, renderer) plus the shared item components.

### CSS plan

Bring rules over from `mocks.css` into `study.css`. **Every class gets the `st-` prefix**: the mock's `.stack`, `.btn` and `.bar` collide with `styles.css`, the same reason cv uses `cvx-`. The new tokens (`--faint`, `--hair`, `--accent-soft`, `--accent-ink`, `--good-soft`, `--bad-soft`, `--warn-soft`, `--track`, `--shadow`, `--radius`, `--radius-s`, `--mono`, `--pad-x`, `--gap-l`, `--tap`, `--dock-pad`, `--fast`) are declared on `.st-root` with their dark variants, so `styles.css` is untouched.

- **Brought over:**
  - buttons, keys and chips (mocks.css 176–245);
  - bars (246–251);
  - home: hero, segmented control, ready list, ranked map, days (252–346);
  - the session player and the phone layout (347–406);
  - the clip frame (407–432);
  - the flash card and grades (433–481);
  - choices and explanation (482–517);
  - the `ol.order` list from the exercises section;
  - the topic page blocks, block labels, summary lines, deck minis and sources (648–683 and 728–731);
  - every `@container` and `@media (hover…)` / `(pointer: coarse)` rule within those ranges.
- **Not brought over:** the top bar, diagram, drill, playlist, the exercises gallery (PromQL, SQL, YAML, terminal), aloud and recorder, company, stories, and the topic-map scatter (question 3).
- **Container queries:** `.st-item`, `.st-block` and the home sections set `container-type: inline-size`.
- **Phone (`max-width: 640px`):** the player is full height with content from the top, and the actions sit in `.st-dock`, `position: sticky; bottom: 0`, padded by `--dock-pad` (safe area). The grades form a 2×2 grid. Keyboard hints are hidden under `hover: none`.
- **No layout shift:**
  - the explanation box is laid out before an answer with `visibility: hidden`;
  - Check and Continue share one grid cell;
  - the card's answer area keeps its height before the flip;
  - the clip frame is `aspect-ratio: 16/9`.

  The plan's scripted no-shift check covers all four.

### Keyboard and touch

A single `keydown` handler sits on the player. It ignores events from `input`, `textarea` and `contenteditable` targets, and events with ⌘ or Ctrl held.

| Item | Keys | Touch |
|---|---|---|
| card | Space flips; 1–4 grade after the flip | tap flips; after the flip, swipe left past 70 px = Again, right = Good (pointer type not mouse) |
| choice | A–F or 1–6 answer; Enter continues | tap |
| numeric | type into `<input inputMode="decimal">` (16 px on touch, so iOS does not zoom); Enter checks, then continues | — |
| order | Tab to a row; Space picks it up or drops it; ↑ / ↓ move a picked row; Enter checks, then continues | drag by the grip (pointer events) |
| clip | Enter = "I watched it"; S = skip | buttons |
| any | Esc ends the session (progress kept) | ✕ |

Every card and check has a "Flag" ghost button that opens a small note field and calls `study.flag`.

### State

- **Server data** is loaded with `useLoad` (`components/ui.tsx`).
- **The session** lives in `session.ts` and `localStorage`, as described above. The chosen length is remembered under `exporter.study.minutes` (default 12).
- **Topic page answers** call `study.answer` with no session; the verdict shows inline. Answers are not kept on the client beyond `lastAttempts` from `getPage`.
- **Instant feedback** comes from `gradeCheck` in `@exporter/blocks`. The server's verdict from the same function is what gets recorded. A mismatch can only come from tampering, and the page then shows the server's verdict.

### Clip

- An `iframe` with `src` `https://www.youtube-nocookie.com/embed/<videoId>?start=<start>&end=<end>&rel=0&playsinline=1`.
- No `autoplay` parameter, so the user presses play.
- Attributes: `loading="lazy"`, `title` set to the clip title, `allow="encrypted-media; picture-in-picture; fullscreen"`, and `referrerPolicy="strict-origin-when-cross-origin"`. YouTube embeds fail without a referrer, so it must not be `no-referrer`.
- The span "4:10, from 12:32 to 16:42", the source title and the takeaway are shown under it.
- **"I watched it"** records `study.answer({ kind: "clip", watched: true })`, the user's word, since ST2 does not load the IFrame API. **Skip** records `watched: false`. Only `watched: true` keeps the clip out of later sessions.
- The topic page plays the clip and records nothing.

### Home screen

Full state, as the mock:

- date and heading;
- the interview countdown, "4 topics left" counting the interview's topics with mastery below 0.7;
- Start with 5, 12 and 30 minutes, each length's contents from `previews`, and the hint line;
- readiness by application;
- the topic map as the ranked list (every topic links to `#study/topic/<slug>`);
- the last 14 days.

Empty states (proposed wording):

| State | What shows |
|---|---|
| No topic or page at all | Heading "Nothing to study yet." Text: "Topic pages are written by the study update, or through MCP (`study.putPage`)." Start is disabled. The other sections are hidden |
| Pages, but nothing due and nothing new | Start is disabled with "All caught up. Next card due <weekday time>." If unpractised checks exist, Start stays on and the contents line names them |
| No demand recorded | The hint line reads "No demand recorded yet: topics are ordered by your mastery alone." Readiness shows "No application is linked to a topic yet." The topic list shows mastery without "N of M" |
| No interview date | No countdown. The hint line reads "Picked by demand across your M applications." plus "Set an interview date on the Tools tab (`study.setInterview`)." |
| No study yet | Mastery shows "not started". The 14 days show zeros, with today labelled |
| A session in progress | "Continue session (item k of n)" replaces Start, with "Start over" beside it |

## 7. Slices

### Slice 1: blocks, data, authoring operations (no UI; unblocks ST3)

Files:

- `packages/blocks/src/{page,answers,refs,patch}.ts` with tests; `rules.ts` (`pageWritingRules`, `reference(catalog)`); `check.ts` (export `walk`); `index.ts`.
- `packages/study/` new: `package.json` (`@exporter/blocks`, `drizzle-orm`, `ts-fsrs` 5.4.2; vitest), `tsconfig.json`, and in `src/`:
  - `tables.ts`, `testdb.ts`, `fixtures.ts` (two topics, sources of each tier, 12 cards, a check of each kind, a clip);
  - `sources.ts`, `demand.ts` (`setDemand`, `setInterview`), `cards.ts` (`addCards`, `retireCard`, `deleteCard`, `listCards`), `fsrs.ts` (scheduler, row ↔ `Card`), `mastery.ts`, `evidence.ts` (ref resolution through `Tracker`), `pages.ts` (`gatePage`, `putPage`, `patchPage`, `getPage`, `deletePage`, revisions, flag auto-resolve, caps);
  - tests beside each.
- `packages/store/`: `drizzle.config.ts`, `drizzle/0030_study.sql`, `0031_study_keys.sql`, `meta/_journal.json`, `src/migrate.ts` (`READONLY_EXCLUDED`), `package.json` (`@exporter/study` if `migrate.ts` needs it; otherwise none).
- `packages/contract/src/study.ts`, `index.ts`, `contract.test.ts`.
- `apps/api/src/router/study.ts` with `study.test.ts`, `router/index.ts`, `test-db.ts` (`TABLES` gains the study tables), `package.json`.
- `apps/api/Dockerfile`, `apps/worker/Dockerfile` (Problem 7).
- `AGENTS.md`: layout paragraph (`packages/study`, edges `study → blocks` and `api → study`, `contract → blocks` not needed) and the status line.

Pass when the three checks pass, the slice-1 tests below pass with `TEST_DATABASE_URL`, and `drizzle-kit generate` run again produces no diff.

### Slice 2: studying (no UI)

Files:

- `packages/study/src/{score,session,home,progress,flags,attempts}.ts` with tests, plus `grade` in `cards.ts`;
- `packages/contract/src/study.ts` (the slice-2 operations);
- `apps/api/src/router/study.ts` with tests.

Pass when the three checks pass and the slice-2 tests below pass, including the plan's `nextSession(12)` scenario and the FSRS one.

### Slice 3: web

Files:

- `apps/web/src/route.ts`, `App.tsx`;
- `pages/study/*` as listed;
- `apps/web/src/study.test.tsx` (happy-dom) and `pages/study/session.test.ts`;
- `scripts/study-seed.ts`: loads `fixtures.ts` through the API with the started-by header `cli`, takes `--api <url>` and refuses to run without it.

Pass when the three checks pass, and **by hand** a 12-minute session runs end to end at 1280 and 390 px on a throwaway database. The plan's standing phase checks also apply: `agent-browser` shots at 390, 768 and 1280 of home, topic and session; a scripted check that no page scrolls sideways; and that answering or flipping moves no element.

## 8. Tests

### Slice 1

`packages/blocks` (vitest and `bun test`, as today):

- `checkPage` accepts the example and the fixture page and returns the input itself.
- One test per structure code: `unknown_block`, `invalid_block` (a kind/ref mismatch), `root_not_page`, `nested_block`, `too_many_blocks`, `duplicate_block`, `block_topic_mismatch`, `ref_topic_mismatch`, `clip_bad_range`, `clip_too_long` (361 s refused, 360 accepted), `duplicate_options`, `duplicate_items`, `duplicate_item`, `tolerance_too_wide`, `reference_fails` (choice `correct: 4` with four options).
- `parseRef`: each kind parses; malformed refs give null.
- `gradeCheck`:
  - a choice right and wrong; `bad_choice`;
  - numeric exactly at the tolerance edge, just outside it, `"14,4"`, `"14.4 min"` with unit `min`, `"1,000.5"` → `not_a_number`, `"1e3"`;
  - order all in place, two swapped (misplaced positions and `belongsAt`), `not_a_permutation`.
- `shuffledOrder` is deterministic and never the identity.
- `applyPagePatch`: replacing a missing path refused, index out of range refused, `test` failure, an applied patch leaves the other blocks byte-identical, the input is not changed.
- `pageWritingRules` names every code and the example passes.

`packages/study` (Postgres via `testdb.ts`):

- `putSources` upserts by normalized URL, refuses LinkedIn, forces anecdotal hosts, `source_in_use`.
- `addCards`: `unknown_topic`, `source_unknown`, `source_tier`, `duplicate_card`, `card_cap` (the 21st AI card of the day refused, a page caller not capped, a new day resets).
- `retireCard` with `replacedBy` swaps the ID in decks with a new revision; without it, removes the ID and drops an emptied deck.
- `putPage`: **one test per data code** (`topic_mismatch`, each of the four `ref_unresolved` kinds, `source_unknown`, `source_not_on_page`, `source_tier` for a check and for a clip, `clip_not_youtube`, `card_unknown`, `card_retired`, `card_topic_mismatch`, `page_cap`); `version_conflict`; and it accepts the right fixture page (version 1, revision stored).
- `patchPage` goes through the same gates. A refused page keeps the last good version.
- Flags auto-resolve.
- Mastery: null with no evidence, the formula on a seeded set.

`apps/api` router (`bun test`): one refusal comes back as 400 with `data.reason: "page_refused"` and all problems; `deletePage` and `deleteCard` refused from `mcp` and `chat` (`attended_only`); MCP lists the open study tools.

### Slice 2

- **Grading moves the due date as `ts-fsrs` says:** for each rating, starting from a new card and from a Review card, the stored card and review equal `fsrs(generatorParameters({ enable_fuzz: false })).next(card, now, rating)`. A repeat with the same session ID records nothing new.
- **The plan's scenario:**
  - demand seeded through `setDemand`: topics A, B and C demanded by submission S1 at `interviewing`; topic D by S2 at `saved` with a higher raw demand;
  - an interview for S1 at now + 3 days;
  - mastery B 0.30, C 0.60, A null;
  - three cards of C due yesterday.

  `nextSession(12)` returns the three due cards first, then A's items (A is weakest: null counts as 0): new cards, then a clip, then checks. D comes only after S1's topics. With no interview, the order is by score.
- Score: demand normalization, the all-ones fallback, urgency at d = 0, 3, 14 and 15, stage weights.
- Session limits: the 60% card cap applies only when other material exists; `floor(minutes/12)` clips; the new-card caps; skip-and-continue fitting; the same snapshot gives the same items.
- `answer` records an attempt graded against the given version; `bad_answer` records nothing.
- `home` with an empty database returns zero counts and no interview.
- `resetProgress` is attended only and resets FSRS state.

### Slice 3

Web (`bun test` with happy-dom, the setup in `Blocks.test.tsx`):

- The fixture page draws a summary (three lines), a deck (a mini card flips on click), a choice (a click marks right or wrong and calls the answer handler with `{ kind: "choice", choice }`), a numeric check (`"14,4"` → correct) and an order check (shown shuffled).
- The explanation element exists before the answer.
- A clip renders a `youtube-nocookie.com/embed/<id>?start=…&end=…` iframe with no `autoplay`.
- `parseHash("#study/topic/k8s-networking")` gives `part: "topic"` and `sub: "k8s-networking"`.
- `session.ts`: resume from storage, expiry after 6 hours, `keyAction` for each item kind, the Again re-show.

The plan's by-hand browser checks are listed in slice 3.

## 9. The real database

- Nothing in ST2 development touches the real database. Tests use `TEST_DATABASE_URL`. The hand check uses a throwaway Postgres migrated with `DATABASE_URL=<throwaway> bun run migrate` and seeded by `scripts/study-seed.ts`.
- **Do not run `task dev`, `task up` or `task db:up` with the real `.env` on the branch:** they apply migrations.
- Migrating is new tables only, with no data change. It is reversed by dropping the nine tables and the two journal rows.
- Steps, as SM9 did on 2026-11-30:
  1. `pg_dump` the real database to a safe location.
  2. Restore the dump into a copy and run `bun run migrate` against the copy.
  3. Check the copy: the tables exist, the read-only role cannot read them (`READONLY_EXCLUDED`), and the existing data and `migrate.test.ts`-style checks are intact.
  4. Smoke `study.home` and `study.catalog` against the copy.
  5. Only then migrate the real database.
- **It needs the user's go-ahead.** Because the next `task dev` on main applies pending migrations, **merging ST2 into main is itself the go-ahead**. Merge right before the rehearsed migration, and renumber 0030 and 0031 at that moment if needed.

## 10. Open questions for the user

1. **When many cards are due, should a session still make room for the interview topic?** Recommended: yes. Due cards take at most 60% of the time when there is other material; the rest stay due and the end screen says how many.
2. **Where do you enter an interview date in ST2?** Recommended: through the agent or the Tools tab (`study.setInterview`) for now, with a date field on the submission page in ST6, when debriefs land there too.
3. **The topic map as a scatter plot on wide screens.** Recommended: the ranked list at every width in ST2, with the scatter later. The ranked list shows the same data and needs no label layout.
4. **Choice checks with exactly one right answer** (no "select all that apply"). Recommended: yes, as in the mocks.
5. **Chip texts ("in 7 of 11 postings", "mastery 45%") written by the app from the data, not by the agent.** Recommended: yes, so the numbers are always true.

## Not in ST2

- `studyRef` and any chat change (ST3);
- `pages.read`, the skill and linking postings (ST3);
- playlists, drills, diagrams and datasets (ST4);
- server-run checks (ST5);
- the war room, stories, debriefs and the CV gap term (ST6);
- explain aloud (ST7);
- the topic-map scatter;
- YouTube IFrame API watch tracking.

## Built differently

Slices 1 and 2 were built on the `study-st2` branch. Where the build left the design, it took the smallest sound choice, listed here.

1. **`Tracker` has a second method, `countActive()`.** The M of "N of M" counts every submission that is not rejected or withdrawn, which `submissions(ids)` cannot give. The router implements it with one query on `submissions` and their newest stage. A submission with no stage row counts as `saved`.
2. **`study.listTopics` and `study.home` return `TopicSummary`, not `TopicView`.** `TopicView` (from `setDemand`, and `StudyPage.topic`) is the topic row plus `pageVersion`. `TopicSummary` adds the statistics: `demandCount`, `inPlay` (N), `activeCount` (M), `mastery`, `score`, `demandShare`, `gap`, `urgency`, card counts and `nearestInterview`. The demand term is `demandShare` because `demand` already names the list of entries.
3. **`study.flag` takes one object** `{ cardId?, topic?, block?, note? }` with a check that it names a card or a block, never both. A union of two objects has no `type: object` in its JSON Schema, and MCP and the CLI need one.
4. **Codes the design did not list:** `invalid_url` (a source URL that is not http or https), `duplicate_item` also for a URL or a topic slug listed twice in one batch, `stage_unknown` (`setInterview` with a stage of another submission; an unknown submission is `submission_unknown`, as in `setDemand`, both under the reason `interview_refused`), `patch_invalid` (a patch path outside `/elements/`, a path naming `__proto__`, `constructor` or `prototype`, or more than 50 ops), and the reasons `demand_refused` and `interview_refused`. All are in `PAGE_REFUSALS`, which `pageWritingRules()` prints. `bad_answer` carries the `Invalid` code (`not_a_number`, `bad_choice`, `not_a_permutation`, `wrong_kind`) as its one problem.
5. **A `source:<id>` ref** to a source that does not exist is `ref_unresolved`; to one that exists but is not in the page's `Sources` block it is `source_not_on_page`. Never both.
6. **Structure and data problems come in one refusal.** The data gates run whenever the strict shape holds, even when a page rule (a clip's range, say) failed. A page write runs in one transaction behind an advisory lock, so the version check and the page cap see each other.
7. **`retireCard` with `replacedBy` adds the new card's source to the `Sources` block** when it is not listed, so the server-made version still passes the gates (`source_not_on_page`). A replacement already in the deck just removes the old card.
8. **The daily caps count all AI callers together:** rows with `created_by` in `AI_CALLERS` and `created_at` today, as "Caps" says. The gate table's "that caller kind" was read as the same count.
9. **Checks answered right more than 7 days ago** form a third group in a session, after the wrong and the untried ones. The design names only the first two groups but skips only checks answered right in the last 7 days.
10. **A session item's `why`** is its block's chip, plus the interview's chip when the topic is in the interview's demand and the block's own chip is not one. A card's chips are those of the first deck that lists it; a due card in no deck has none.
11. **The CLI:** the list inputs (`sources`, `topics`, `cards`, `ops`), the page `document` and the `answer` are JSON flags (`flag: "json"`), as `cv.setItems` does.
12. **`ts-fsrs` 5.4.2** matched the design: `Card` and `ReviewLog` have exactly the fields of the tables (`elapsed_days` and `last_elapsed_days` are marked deprecated), `generatorParameters({ enable_fuzz: false })`, `get_retrievability(card, now, false)`, `repeat(card, now)` indexed by `Rating`. Nothing differed. Cards introduced today are counted as cards whose first review falls today, not from `ReviewLog.state`.
13. **Order items** are compared after trim and lower case for `duplicate_items`, as choice options are. `lnkd.in` is treated as LinkedIn too.
14. **`migrate.test.ts`** lists the nine new tables and checks the two foreign keys of `0031_study_keys.sql`.

The review fixes (after slice 3) changed these:

15. **Grades are idempotent per `(session_id, card_id, pass)`.** `study_reviews.pass` is 0 for a card's first showing in a session and 1 for its re-show after Again; the page sends `session` and `pass` with every grade. A retry repeats the pass and records nothing new; the re-show is a new pass and is recorded. Before, the unique key `(session_id, card_id)` swallowed the re-show, and the page sent it without a session. `study.grade` also returns `next`, the due date of each grade for the card as graded, which the player shows under the re-shown card. Migration 0030 was regenerated in place (nothing had applied it).
16. **AI callers' grades and answers are not recorded.** `study.grade` and `study.answer` stay open to MCP, chat and agents, but only the page and the CLI (`ATTENDED`, mirrored from `@exporter/runs`) write reviews and attempts. An AI caller gets the verdict (or the card and its `next` previews) with `recorded: false`, `review: null` or `attemptId: null`; the card does not move. So mastery, `weakness` refs, the score, cards introduced today, the 14-day minutes and FSRS state stand only on the user's own study, and an agent cannot make the evidence it then cites.
17. **A stored page that no longer passes `checkPage` is read, not trusted.** Every write gates the JSON round trip of the document (the copy the jsonb column holds), and a patch path never names `__proto__`, `constructor` or `prototype` (nor is a block key `constructor` or `prototype`). A page that still fails later (an older rule, a hand edit) reads as no blocks: it adds nothing to a session, `study.listTopics` and `study.home` flag it in `pageProblems`, and `study.getPage` returns its document with `problems` (and no cards, chips or attempts) instead of a 500.
18. **A stored page cannot silently stop passing.** `source_in_use` also refuses a tier change that a stored page's check (needs primary) or clip (needs not anecdotal) would fail; `retireCard`'s server-made page version runs the gates too and is refused as `retire_breaks_page` when it would add a problem (a 41st source), while problems the page already had do not block it.
19. **Closed applications and stale refs make no chips.** An interview of a submission at `rejected` or `withdrawn` orders no session, adds no urgency, makes no chip and no home countdown. A chip whose ref no longer resolves is left out (`StudyPage.why` has no entry for that block; a session item has no chip for it): never "in 0 of 11 postings", never a weakness at 70% or more.
20. **The 60% due-card cap applies only when topic material would fill the rest.** The material step runs alone first on the other 40% with every cap (new cards per session and per day, clips per 12 minutes, what fits); if it picks nothing, due cards may use the whole session.
21. **Retiring and deleting cards lock the page, then the card rows in ID order.** A second retire of a retired card, also in a race, is refused as `already_retired`; a card never replaces itself; `retireCard(1→2)` then `retireCard(2→1)` is refused (`card_retired`).
22. **Limits on page writes.** A document has at most 200 elements (`limits.elements`), keys of at most 64 characters; a patch op's path at most 512 characters and its value at most 64,000 characters of JSON (ops stay at 50, the design's number). A refusal's `data.problems` holds at most 100, with `data.more` counting the rest. Request bodies under `/api/study/` are capped at 2 MB (413 `PAYLOAD_TOO_LARGE`); the other routes, CV and YAML imports among them, keep Bun's limit. MCP and chat calls go through `/mcp` and the chat route, so for them the schema caps are the limit.
23. **Small things.** A grade with the clock behind the card's last review is graded at the last review. A day whose local midnight is skipped by DST starts at the jump (`startOfDay("2018-11-04", "America/Sao_Paulo")` is 03:00Z). `study.home` gives `nextDueAt`, and `study.getPage` each clip's `videoId` by block key, so the page no longer reads cards or parses YouTube addresses itself. `version_conflict` names the version that was sent. `PAGE_REFUSALS` is the one typed list of codes (`RefusalCode`): `problem()` takes nothing else, and a test reads both packages for codes thrown any other way; it added `too_deep`, `already_retired`, `retire_breaks_page` and the answer codes `wrong_kind`, `bad_choice`, `not_a_number`, `not_a_permutation`.
