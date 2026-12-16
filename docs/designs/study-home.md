# Study section: the modular home and the Library

Status: design, written 2026-12-04 from the user's request ("make a modular home pages with link to generated modules and have a list page that list all entryes like blog posts home should be componentized like have a carosell a higlight part a list of new and a list of hot user can start components") and their answers of the same day, with the home and library mocks (not kept in the repository; `mocks.js`, the entry shape and renderers) as the specification for look and behaviour. Anything that is not one of their answers is marked **proposed**. Built in the `study-home` worktree the same day (see "Built differently"); not merged, migration 0036 not applied to the real database.

Their answers:

| Question | Answer |
|---|---|
| "start components" | **star**: every entry has a star toggle; starred entries stay on the home in a **Starred** component. Entries keep their one-click Start/Continue. The mock's per-component "start this" buttons ("Play all 5 new", "Start the top 3", "Play starred", "Pick up the playlist") are **not** built. |
| Which components | All eight: **Highlight, Continue and up next (carousel), New, Hot, Starred, By kind, Readiness by application, Last 14 days** (a ninth, Topics, was added in review: "Built differently" 30). The hero (date, headline, interview line, Start with 5/12/30) stays first and is not a component. |
| What is an entry | Every piece is its own entry, and so is each topic page. |
| Today's home | The modular home **replaces** it. |

Standing rules kept from ST2 to ST6 ("Built differently" of each): chips written by the app from data, never invented text; AI callers' answers not recorded; `attendedOnly` for the user's own choices; the one typed refusal list; ports injected so `packages/study` imports no other feature package; the read-only SQL role kept out of every study table; one broken stored page never takes down another read; no layout shift; browser first, very responsive.

## 1. Entries

An **entry** is something on the study section the user can open. Entries are **computed at read time from the snapshot** (`loadSnapshot`) plus the page revisions (section 2). Nothing is stored for an entry itself; only stars (section 4) and the home layout (section 5) are stored.

### 1.1 What is an entry

| Source | Entry kind (`kind`) | Library group (`group`) | `subtype` | Id |
|---|---|---|---|---|
| A topic with a page | `topic` | `topic` | null | `<slug>` |
| A `Deck` block | `cards` | `cards` | null (`count`: its live cards) | `<slug>/<blockKey>` |
| A `Check` of kind choice, numeric, order | `check` | `check` | the check kind | `<slug>/<blockKey>` |
| A `Check` of kind sql, manifest, shell | `exercise` | `exercise` | the check kind | `<slug>/<blockKey>` |
| A `Drill` | `drill` | `drill` | null | `<slug>/<blockKey>` |
| A `Diagram` | `diagram` | `diagram` | null | `<slug>/<blockKey>` |
| A `Clip` | `clip` | `video` | null | `<slug>/<blockKey>` |
| A `Playlist` | `playlist` | `video` | its mode (`stops`, `per-clip`, `plain`); `count`: its clips | `<slug>/<blockKey>` |
| A `Reading` | `reading` | `reading` | null | `<slug>/<blockKey>` |
| A company war room with at least one linked open application in the snapshot | `warroom` | `prep` | null | `company/<companyId>` |
| A night-before sheet: an open application with an interview set | `sheet` | `prep` | null | `sheet/<submissionId>` |

`Summary` and `Sources` blocks are not entries. The story bank and the CV questions are **not** entries: the By kind component links to their pages (`#study/stories`, `#study/probes`) as two plain links. That keeps the Library about what the update writes, and stories and probes already have their own lists.

Ids are stable: a block key is its ID across revisions (`blockKey` in `packages/blocks`), a slug never changes, company and submission IDs are row IDs. **Proposed, accepted risk:** a topic slugged `company` or `sheet` with an all-digit block key would collide with a prep id; prep entries are built last and a duplicate id is dropped (the topic's piece wins). No such topic exists.

A topic whose stored page fails `checkPage` has its topic page entry (it opens and shows the problem, as today) and no piece entries (`orderedBlocks` reads it as no blocks). A topic with no page has no entry.

War rooms come from the snapshot's submissions (those named by demand, interviews and debriefs, `loadSnapshot`): a company whose linked applications are none of those has no war room entry, and nothing to study there either. **Proposed.** The company's name is its applications' `companyName`.

### 1.2 Fields

| Field | Value |
|---|---|
| `id`, `kind`, `group`, `subtype`, `count` | section 1.1 |
| `title` | The block's own `title`; a check's or exercise's `prompt`; a deck's `title`, else "<n> cards on <topic title>" (**proposed**); a topic page's topic title; a war room "<company> war room"; a sheet "<company>: the night before" |
| `summary` | One line from the block's own text, never generated: deck → its first card's front; check/exercise → its `explain`; drill → `alert.summary`; diagram → its first `steps` line, else the node labels joined with " → "; clip → `takeaway`; playlist → the first clip's `takeaway` (stops: the clip's); reading → `note`, else the first 240 characters of `passage`; topic page → the first line of its first `Summary` block, else null; war room → "N open applications: <titles>"; sheet → "<kind> round on <date>" with `covers` when set. Cut at 240 characters with an ellipsis, whitespace collapsed |
| `topic` | `{ slug, title }`; for a war room or sheet, the topic of its applications with the highest score, or null |
| `why` | The chip the app already writes for the block (`chipFor(block.props.why, evidenceOf(...))`); a topic page's: its first piece's; a sheet's and war room's: the interview chip (`interviewText`) when an interview is set, else null |
| `addedAt`, `changedAt`, `day`, `addedDay` | Section 2. `day` is the local day (`YYYY-MM-DD`, app time zone) of `changedAt`, `addedDay` of `addedAt` |
| `minutes` | Whole minutes, at least 1, from the session's own estimates: deck `cards × MINUTES.card`; check `MINUTES[kind]`; drill `drillMinutes`; clip `clipMinutes`; playlist the sum of `playlistMinutes` over its parts; reading `readingMinutes`; diagram 2 (**proposed**); topic page the sum of its pieces; war room `MOCK_MINUTES` (20); sheet 4 (**proposed**) |
| `state`, `due`, `progress` | Section 3 |
| `score` | The topic's score (`scoreTopics`); a war room's or sheet's: the highest score of its applications' topics; 0 when none |
| `starred` | Its id is in `study_stars` |
| `start` | Section 1.3 |

### 1.3 Where Start goes

The server returns a typed `start`, and the web turns it into a hash (**proposed**: the server knows no URLs):

| Kind | `start` | Hash |
|---|---|---|
| topic | `{ to: "topic", topic }` | `#study/topic/<slug>` |
| drill | `{ to: "drill", topic, block }` | `#study/drill/<slug>?block=<key>` (the existing drill screen) |
| every other piece | `{ to: "block", topic, block }` | `#study/topic/<slug>?block=<key>`: the topic page scrolls to the block and focuses it |
| warroom | `{ to: "company", companyId }` | `#study/company/<id>` |
| sheet | `{ to: "sheet", submissionId }` | `#study/sheet/<id>` |

The session player has no scope by block (`nextSession` scopes by company or submission only), and adding one would change the session's contract; the topic page already draws and records every block kind. So a piece opens on its topic page at the block (**proposed**). The button reads **Start** (not tried, new, due), **Continue** (in progress) or **Again** (done), as the mock.

## 2. Added and changed dates, from revisions

`study_page_revisions` holds every version of every page with `written_at`. For one page, walk its revisions by version:

- a block key not present in the previous revision is **added** at that revision (`addedAt = changedAt = written_at`); a key that left and came back counts as added again;
- a key present before whose block is not `sameJson` to the previous one is **changed** (`changedAt = written_at`);
- a key unchanged keeps both dates, however many times the page around it is rewritten.

Blocks are read with `blocksEachShaped`, not `orderedBlocks`, so an old revision that fails a rule added later still dates its blocks. The topic page entry's `addedAt` is its first revision's `written_at` and its `changedAt` the newest revision's.

**Cache (proposed):** the dates of a page depend only on its revisions, which never change once written, so they are computed once per `(pageId, version)` and kept in a process-local map held by the router (`BlockDates` cache, passed to the package function, at most one entry per page). A read loads revisions only for pages whose cached version differs from the current one: in steady state no revision is read at all. A server restart recomputes. Nothing new is stored.

War room dates: `addedAt` the earliest and `changedAt` the newest of its applications' interview `created_at`/`updated_at`, debrief `created_at` and the `demand_set_at` of the topics in their demand (each topic's `created_at` when unset). Sheet: the interview row's `created_at` and `updated_at`.

**The latest update day** is the newest `day` of any entry (null with no entries). It replaces the mock's "update run 06:10": the app does not record update runs, so the day header says "4 December · 5 added, 1 changed", with no time (**proposed**).

## 3. State

| Kind | `notTried` | `inProgress` | `due` (`due`: count) | `done` |
|---|---|---|---|---|
| cards | every live card of the deck is new | some new, some reviewed, none due | any card due by the end of today (`dueCards`), with the count | all reviewed, none due |
| check, exercise | no latest attempt | the latest is wrong | | the latest is right |
| drill | no run by the user | last run below full marks, not yet due again | `drillDue` and run before | full marks, not due |
| clip | not watched | | | watched (or skipped) |
| playlist | no part done | some parts done (`progress`: "2 of 4") | | `playlistState` has no current part |
| reading | no check answered | some answered | | all answered |
| diagram | always (it records nothing); the web shows no badge for it | | | |
| topic | none of its pieces tried | some tried (`progress`: "3 of 14 pieces") | any of its decks due (sum of counts) | every piece done (diagrams aside) |
| warroom | no debrief recorded for its applications | a debrief recorded | | |
| sheet | always | | | |

**`new`** replaces `notTried` when the entry's `day` is the latest update day: added or changed by the newest update and not tried yet. Opening a page is not recorded, so "not opened" is read as "not tried" (**proposed**). The order for the Due sort and Up next is due, inProgress, new, notTried, done.

## 4. Stars

- Table `study_stars (entry_id text primary key, created_at timestamptz not null default now())`.
- `study.star { entryId, starred }` → `{ entryId, starred }`. **Write, `attendedOnly`**: starring is the user's own choice, so MCP and chat do not list it and an AI caller is refused `attended_only` (`router/base.ts`).
- Starring an id that is not a current entry is refused NOT_FOUND (`StudyNotFound`). Unstarring always succeeds (idempotent).
- A star whose entry vanished (a block removed, a page deleted) is ignored by every read, and **cleaned up lazily**: each `study.star` deletes the stars whose ids are no longer entries, in the same call (reads stay free of side effects).

## 5. The home layout

- Component ids, in the mock's order: `highlight`, `upNext`, `new`, `hot`, `starred`, `byKind`, `readiness`, `history`.
- Layout: `{ components: { id, on, pinned }[] }`, in display order. Pinned components come first (in their relative order), then the rest.
- Table `study_home_layout (id smallint primary key check (id = 1), layout jsonb not null, updated_at timestamptz not null default now())`: one row, so the phone and the laptop agree.
- `study.setHomeLayout { components }` → the saved layout. **Write, `attendedOnly`.** Normalised before it is saved: unknown ids dropped, duplicates dropped (the first wins), missing ids appended in default order (on, not pinned), pinned moved to the top. The same normalisation applies when it is read, so a stored layout from an older list of ids still reads.
- With no row, the default: the eight in order, all on, none pinned.

## 6. Operations

| Operation | Effect | Callers | Input | Output |
|---|---|---|---|---|
| `study.library` (new) | read | all | `kind?` (a group), `topic?` (slug), `starred?`, `new?`, `since?` (`YYYY-MM-DD`, `day >= since`), `q?` (case-insensitive substring of title, summary, topic title, kind label; at most 200 characters), `sort` (`newest` default, `hot`, `due`, `shortest`), `limit` (1 to 100, default 18), `offset` (default 0) | `entries`, `total` (after filters), `all` (before filters), `counts { groups: Record<group, n>, topics: { slug, title, n }[] }` for the **unfiltered** set (the mock keeps the chips fixed), `latestDay`, `latestCounts { added, changed }` |
| `study.star` (new) | write, `attendedOnly` | page, CLI | `{ entryId, starred }` | `{ entryId, starred }` |
| `study.setHomeLayout` (new) | write, `attendedOnly` | page, CLI | `{ components: { id, on, pinned }[] }` (at most 20; id any string up to 40) | `{ components }` |
| `study.home` (changed) | read | all | none | as today, plus `highlight`, `upNext`, `new`, `hot`, `starred`, `byKind`, `layout` |

Sorts, each with ties broken by `id`:

- **newest**: `changedAt` descending;
- **hot**: `score` descending, then state order, then shorter first;
- **due**: state order (due first, larger count first), then score descending;
- **shortest**: `minutes` ascending, then score descending.

Offset paging is enough for a list that is rebuilt on every read (a cursor would need the same ordering anyway); `offset` past the end gives an empty page.

### 6.1 What `study.home` adds

All computed at read time from the snapshot and the clock; the same snapshot and clock give the same answer.

- **`highlight`**: `{ entry, reasons: string[] } | null`. Candidates: entries not done, not topic pages, not prep. When an interview is near (`sessionInterview`, within 14 days), drills and exercises of that interview's topics (`topicOf`) are preferred if any is not done. The pick is the highest score, then not tried before in progress, then id. The reasons are sentences built by the app from real numbers, in this order, each only when true: "<Topic> is asked for by <inPlay> of your <activeCount> applications"; "You have not run this drill" / "You have not tried this exercise" / "You have not tried this yet" / "You left it half done" / "<n> cards are due"; "The <company> interview is <today|tomorrow|in N days>".
- **`upNext`**: up to 8 entries, prep aside: in progress first, then due, then not tried (new included), each group by score descending, then id.
- **`new`**: `{ day, added, changed, entries }`: the entries whose `day` is the latest update day, newest first (at most 8 shown; the counts cover all). `added` counts those whose `addedDay` is that day.
- **`hot`**: up to 5 `{ entry, demand, inPlay, activeCount, mastery, gap, urgency, score }`: entries not done in the hot order, **one per topic** (its first), so five topics show, not five pieces of the top one (**proposed**; the mock shows five topics).
- **`starred`**: every starred entry that exists, newest star first (the web shows the first 4 and "See all N").
- **`byKind`**: per group `{ group, total, new, due, done }`, in the mock's order.
- **`layout`**: the saved (or default) layout.

The previews, readiness, topics, 14-day history, counts and the debrief nudge stay as they are.

## 7. Data and migration

- `packages/study/src/tables.ts` gains `studyStars` and `studyHomeLayout`. **Migration 0036** is generated with drizzle-kit (`bun run generate` in `packages/store`); a second generate gives no diff.
- Both tables go into `READONLY_HIDDEN` (the read-only role gets no grant), with the grant-level test, and into the list of tables in `migrate.test.ts`; a migration test from the 0035 state with rows present (topics, a page with two revisions, an interview, a debrief) checks every row survives and the two new tables start empty.
- The test truncation lists (`packages/study/src/testdb.ts`, `apps/api/src/test-db.ts`) gain both tables.

## 8. Code

| Where | What |
|---|---|
| `packages/study/src/entries.ts` (new) | `buildEntries(snapshot, dates, stars)`, `blockDates(db, pages, cache)`, the state, minutes, summary and start rules; `library(entries, input)`; `homeParts(snapshot, entries)` |
| `packages/study/src/layout.ts` (new) | `HOME_COMPONENTS`, `normalizeLayout`, `getLayout`, `setLayout`; `star`, `listStars` |
| `packages/study/src/home.ts` | `home()` gains the parts (or the router merges them; whichever keeps `home()` pure) |
| `packages/contract/src/study.ts`, `index.ts` | the schemas and the three operations |
| `apps/api/src/router/study.ts` | handlers; the `BlockDates` cache lives in the router's closure |
| `apps/web/src/pages/study/StudyHome.tsx` | the hero as today, then the components from the layout |
| `apps/web/src/pages/study/home/*.tsx` (new) | one file per component, the shared `Module` frame, `EntryRow`, `EntryCard`, `StarButton`, `EditHome` |
| `apps/web/src/pages/study/StudyLibrary.tsx` (new) | `#study/library` |
| `apps/web/src/pages/study/StudyTopic.tsx`, `StudyBlocks.tsx` | the `?block=` anchor and the star beside each piece and in the header |

## 9. Web

- `#study` is the modular home: the hero as today, then the components in the saved order, hidden ones left out, with the mock's frame (title, one-line reason, pin button, menu: Pin to top / Move up / Move down / Hide from home). Each component lays itself out by its own width (container queries). "Edit home" opens the mock's sheet: a switch per component and Move up / Move down buttons (keyboard and touch; no drag). Every change is saved through `study.setHomeLayout`, optimistic, rolled back with a notice on failure.
- The carousel: CSS scroll-snap, arrow buttons on wide screens, swipe on touch, "1–3 of 7", no autoplay, keyboard accessible (arrows on the focused rail, buttons).
- `#study/library?kind=drill&topic=…&starred=1&new=1&since=…&q=…&sort=hot`: the filters live in the hash query, so links work and Back restores them. List or grid is remembered in `localStorage` (`study-library-view`). In the Newest sort, day headers: "Today · 4 December", "Yesterday · 3 December", then "2 December", each with "N added, M changed". "Load more" asks for the next page. Empty result: "Nothing matches" and "Clear search and filters".
- One `EntryRow` and one `EntryCard`, shared by the home and the Library. The star toggle (`aria-pressed`, fixed size, optimistic, rolled back on failure) is on every entry, beside every piece of a topic page, and in the topic page's header.
- Responsive as the rest of the section: designed at 360, 390, 768, 1024, 1280 and 1600; 44 px targets; no hover-only affordance; transitions at most 150 ms and none under `prefers-reduced-motion`; light and dark; no layout shift on star, filter, sort or carousel move.
- Empty states: no entries at all (a new install: "Nothing here yet. The study update writes topic pages; they show up here."), nothing new on the latest day, nothing starred, no interview (the Highlight takes the highest score), everything done.

## 10. The skill

One line in `.agents/skills/study-update/SKILL.md`: the home and the Library are computed from pages, so the report can link `#study/library?new=1`. Nothing else changes for the agent.

## Built differently

Server side:

1. `packages/study` does not import the contract, so `entries.ts` and `layout.ts` repeat `ENTRY_GROUPS` and `HOME_COMPONENTS`; `apps/api/src/study-lists.test.ts` keeps them equal to the contract's. Entries carry `Date` timestamps and a `starredAt` (for the Starred order); the router turns the dates into ISO strings and strips `starredAt`.
2. The `BlockDates` cache is a `DatesCache` (`Map<pageId, { version, dates }>`) in the study router's closure; `blockDates` also drops entries of pages that no longer exist. A page's revisions are reloaded whole when its version moves.
3. War room and sheet dates need no extra query: the snapshot's interview, debrief and topic rows already carry `createdAt`, `updatedAt` and `demandSetAt`, and the tracker port now gives each application's `createdAt` and the `enteredAt` of each stage row. A war room spans its open applications' creation and stage dates, their interviews, debriefs and demand; it is never dated by the clock (it always has an application). The first build dated a war room with none of the other rows "now", which happened as soon as the only debrief belonged to a rejected application, and took over New (review fix, see 24).
4. War rooms and sheets are built only for applications not rejected or withdrawn. A war room's and a sheet's chip is the interview chip of its own next interview (the soonest not past, else the latest), however far away; the Highlight's interview preference and reason still use the near interview (`sessionInterview`, 14 days).
5. A playlist in `stops` mode has `count` 1 (one clip) and `progress` "n of <stops>".
6. A check whose latest attempt has no verdict (`correct` null) reads as not tried.
7. `q` also matches the check or exercise kind and the playlist mode (`subtype`), besides title, summary, topic title and kind label. `counts.topics` is ordered by count descending, then slug.
8. `study.star` deletes only its own row on unstar and never cleans up others: the first build deleted, on every accepted call, the stars of entries missing at that moment, so a page that failed its check for a while lost its pieces' stars for good. A star whose entry is missing is ignored by reads and comes back with its entry (review fix). At most 2,000 stars are kept: a new star beyond that is refused `star_cap` (a new code in the one refusal list, `PAGE_REFUSALS`); re-starring and unstarring always work. Re-starring keeps the first `created_at`.
9. `normalizeLayout` also reads a missing `on` as on and a missing `pinned` as not pinned, and anything that is not `{ components: [...] }` as the default.
10. `scripts/study-seed.ts --home` stars two entries and saves a layout with `hot` pinned and `history` off, through the CLI against the `--api` URL. The CLI needed nothing: it builds a command per contract procedure.

Web side:

11. "Today" for the "added today / changed yesterday" labels and day headers: the home uses `study.home`'s `today`, and `study.library` now returns `today` too (both in the app's time zone), taken from each answer, so the Library's "Today" and "Yesterday" agree with the app and move on past midnight. The first build used the browser's date, read once at mount (review fix).
12. The Library's day headers count "N added, M changed" over the entries loaded so far (added: `addedDay` is the header's day), so a day split across "Load more" pages shows its full counts only once both pages are in. The server's `latestCounts` is not used there.
13. Stars live in a small per-page store (`home/stars.tsx`: overrides by entry id over the server's `starred`). An entry starred elsewhere on the home joins the Starred component at the top; the topic page seeds its stars from one `study.library({ topic, starred: "yes", limit: 100 })` call, and a failed call leaves them off. The store also sends the `study.star` calls, one at a time per entry id, each with the newest choice (clicks while one is in flight show at once and are sent together after it), so the same entry shown in several components never sends racing calls; when the newest call fails, the star goes back to the last value the server saved, with a notice. The first build guarded each button on its own, so two components could race (review fix). The topic page's header star has no `EntryView`, so starring it there never adds to a Starred list (none is on that page).
14. Move up / Move down: the component menu moves among the visible components (a hidden one is skipped); the Edit home sheet moves among all of them. Neither moves a component across the pinned/unpinned boundary (pin it instead). After every change the web puts pinned components first, as the server's normalisation does, and sends the whole list. Saves go through one queue: one `study.setHomeLayout` at a time, each with the newest layout (changes made while one is in flight are sent together after it); when the newest save fails the layout goes back to the last one the server confirmed, so a failed earlier save never undoes a later change. The first build sent every change at once and rolled each back to the layout before it (review fix).
15. "See all new" links to `#study/library?since=<latest day>` (the day's entries, tried or not) rather than `?new=1`; Up next's footer link is "Everything due and in progress" → `?sort=due`.
16. The Library keeps the previous results on screen (dimmed, `aria-busy`) while a new filter loads, instead of a spinner; the search box writes `q` with `history.replaceState` after 250 ms, filter clicks push a hash entry, so Back walks the filters. "Load more" is disabled while any load is in flight, asks with the filters the shown results came for (kept with them), and drops a page that came for other filters; an answer that is not the newest call's is dropped (review fix: Load more during a filter change appended a page of the new filters to the old results).
17. Shared filter labels and the hash pair (`parseLibraryQuery`, `buildLibraryHash`, `GROUP_LABEL`) live in `apps/web/src/pages/study/libraryQuery.ts`, used by the Library and the home's links. `parseLibraryQuery` checks `topic` and `since` with the contract's own `StudyLibraryInput` schemas and drops bad values, and cuts `q` at 200 characters (the search box has `maxLength` 200), so a bad link opens the Library without that filter instead of an error (review fix).

Review and browser checks (coordinator, on the throwaway stack):

18. **Up next takes at most two entries of one topic per group first** (`UP_NEXT_PER_TOPIC`), then the topic's other entries at the end of their group: with the design's plain score order, one topic's pieces filled all eight cards of the carousel.
19. **`study.setHomeLayout`'s `components` is a JSON flag** (`.meta({ flag: "json" })`), so `jobs study setHomeLayout --components '[...]'` works and the seed's `--home` can save a layout; the CLI test had listed it as unsupported.
20. **The Library groups by day only results that came in the newest sort** (the loaded page carries its sort, and a day group's key includes its first entry): switching from Shortest back to Newest drew the old results grouped by day, with duplicate group keys, and left 30 rows for 19 entries.
21. **By kind says "all done" only when every entry of the group is done**; otherwise "N done" or nothing. The carousel reads "1 of 8" when one card is in view.
22. **The Library's chip rows use `.st-lib-chips`**, not `.st-chips`, which the story bank already styles (blue pressed chips, 36 px high).
23. **Every target the checks found under 44 px is 44 px**: the carousel arrows, the segmented buttons (the hero's 5/12/30 included) and the Edit home sheet's Show all and Done.

Second review (fixes on the throwaway stack, 2026-12-04):

24. **The latest update day comes from topic pages and pieces only.** War rooms and sheets are not written by the update run, so they never move it: an interview time edited today no longer hides yesterday's new pieces. A war room or sheet is still `new` when its own day is that day.
25. **Nothing that leads to nothing to do is recommended.** Diagrams (they record nothing), decks with no live cards, entries switched off on this server (26) and topic pages whose pieces are all of those are left out of Highlight, Up next and Hot; they stay in the Library and New. Such pieces do not count toward their topic page's progress or done. The Library and the home's rows say "No cards" or "Switched off on this server" quietly instead of Start (no badge for them).
26. **Entries carry `off`**: an `sql` exercise while SQL exercises are off on this server (`engines.sql` missing). `buildEntries` takes the router's `available`.
27. **`buildEntries` takes about 7 ms for 1,550 entries** (64 pages of 23 pieces, the review's synthetic snapshot; measured on Bun on this machine) instead of about 125 ms: `day.ts` keeps one `Intl.DateTimeFormat` per time zone instead of building one per call. `entries-perf.test.ts` bounds the best of three warm runs at 60 ms.
28. **A night-before sheet is an entry only until a day after its interview** (24 hours after its start); a war room keeps the chip of its latest interview.
29. **Count sentences agree in number**: "in 1 of 1 application" (Hot, Topics), "1 of 1 piece", "1 card on <topic>" (an untitled one-card deck).
30. **A ninth component, Topics** (id `topics`, on by default, after Hot), brings back the old home's ranked topic list, which the first build dropped: every topic with its mastery bar and percentage (or "not started"), the "Study these · high demand, low mastery" group first ("lowest mastery" when no topic has demand), "in X of N applications", "no page yet" and no link for a topic without a page, its due cards, and "asked in a debrief · <outcome>". It reads the home's existing `topics`; the mastery bar is shared with Readiness (`home/mastery.tsx`). `normalizeLayout` places a missing id right after the one before it in the default order when that one is in the stored layout, else at the end, so a layout saved with the first eight gains Topics after Hot, switched on. Migration 0036 needed no change (the layout is checked in code).
31. **Focus moves on when something disappears.** "Hide from home" focuses the next visible component's heading (headings are `tabIndex=-1`), else the one before, else Edit home; unstarring a row in Starred focuses the next row's star, else the one before, else Starred's heading. Left on the page, a following Enter would have started a session (the hero's Enter acts only when nothing has focus).
32. CSS left from the old home that nothing uses (`.st-home-grid`, `.st-days-section`) is removed; `.st-ranked` and the readiness rows stay for Topics.
