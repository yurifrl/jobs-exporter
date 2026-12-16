# Submission manager, seventh version (SM7): the CV page

Status: design, written 2026-11-23, corrected the same day after a review of build steps 1 to 4 (the review base per entry, restore as an exact copy, the attach rule). Being built in `.worktrees/cv-page`. Builds on SM3 (the CV) and SM6 (agent jobs). Decisions: S46, S47 and S49 to S53 are agreed (2026-11-23); S48 is proposed. All are in `.agents/plans/SUBMISSION-MANAGER.md`.

The user picked the layout from four mocks on 2026-11-23: mock C (review what Claude changed for a role) and mock D (the versions list and the history of one version). The mocks hold their real CV, so they are not committed.

## Why

The CV tab built in SM3 is a long form: a table of pool items and a table of version items. It cannot be read as a CV, and it does not show what Claude changed when it tailors a version. The user needs to ask Claude for a version for one job, read it as a CV, and accept or reject each change.

## What it adds

1. **Readable ids.** Every CV entry has a stored id such as `tech-lead-sre-team`. The user can rename it. (S47)
2. **The CV as a page.** The pool and every version are shown as a page that looks like the finished CV. Each entry is edited in place. Hovering an entry shows a card with its id, its state and its actions.
3. **Review.** A change Claude makes to a version waits for the user. The page marks it in place (reworded, added, removed, moved) with Claude's reason, and the user accepts or rejects it.
4. **Versions list.** One screen lists every version: which version it was made from, who made it, the job it is for, and its state.
5. **History.** A version's revisions are a timeline. Any two revisions can be compared on the page, and an old one can be restored as a new revision.
6. **"New version for a job"** on the versions list, which runs the `cv-tailor` agent.

"Entry" in this document is one item of a revision (`cv_revision_items`), or one item of the pool when the page shows the pool.

## Choices made by the design's author

The user agreed to S49 to S52 on 2026-11-23. The others are the author's.

- **A revision belongs to one author (S48).** Today an edit changes the newest revision in place, and only "Update from pool" and an edit of a frozen revision make a new one. SM7 adds one rule: when the other author starts to edit, the app first copies the newest revision into a new one. The authors are `user` and `claude` (any AI caller: chat, MCP, agent). So Claude's proposal stays as its own revision, and the user's review of it is the next one. No "save" button is needed.
- **Claude's changes are applied and marked pending (S49).** The version shows Claude's text at once, so the user reviews the CV as it would be sent. A pending entry does not store its old text: it remembers the revision it was changed from (its "review base"), and the text before the change is read from there. Rejecting copies it back. The base is kept per entry, so a change Claude makes after the user reviewed or edited an entry is compared with the user's text, not with an older one.
- **An AI cannot accept or reject (S49).** `cv.review` is `attendedOnly`, like submit and send: the page and the CLI only.
- **A version with pending changes cannot be attached to a submission (S49).** (Superseded by S67: approval now gates sending, not attaching; see `submission-manager-sm8.md`.) `submissions.attachCv` refuses and says how many changes wait. "Accept all" is one click. It also refuses when Claude wrote the newest revision, even with nothing marked (a version Claude made by picking entries or importing a file has no marks): the user approves it on the page first, which makes their revision.
- **Claude's pool text is reviewed when it reaches a version (S53).** Claude may change a pool entry's text. The pool records who last wrote each entry's content (`cv_items.content_by`). When "Update from pool" brings text Claude wrote into a version and the entry's text changes because of it, the entry becomes a pending change with the reason "Claude changed this pool entry." Rejecting keeps the old text as an edit of that version. Accepting marks the pool entry as read by the user, so other versions are not marked for the same text. On the pool page such an entry is tagged "written by Claude, not read yet", with "Mark as read" (the user only). The user adding such an entry to a version themself is not marked.
- **Claude does not change a version's section titles or the skills cut-off.** Those changes have no entry to mark, so only the user makes them.
- **Entries are matched across revisions and versions by an entry key**, a number given to an entry when it first enters a version and copied unchanged into every later copy. This is what makes any two revisions of one family comparable, including entries that exist only in a version and have no pool item.
- **What "archived" means on the page (S50).** The pool page shows every pool entry, archived ones faded, with a "Hide archived" button. A version page shows the version's entries; a switch "Show the rest of the pool" also shows, faded and in their place, the pool entries that are not in this version, so one can be added from its card. Archived ones are fainter and follow "Hide archived". Mock C showed archived entries inside a version without saying where they came from; this is the reading the design takes.
- **"New version for a job" runs the `cv-tailor` agent (S51).** It needs `AGENTS_ENABLED` and a model key, and neither has run against a real model yet. When agents are off, the dialog says so and shows the sentence to give Claude Code or the chat instead; both reach the same operations, so the review works the same.
- **The job panel shows a brief, not linked requirement lines (S52).** Mock C linked each line of the posting to the entry that answers it. The build stores one text written by the agent on the version (what the posting asks for, and the gaps), and each change carries its own reason. Links from a requirement to an entry are left out.
- **The page draws the CV itself.** It does not embed the HTML render, because every entry must take a hover and an edit. The site template's CSS is copied into the web app's styles, scoped to the sheet. The web app imports only `@exporter/contract`, and a copy of one stylesheet is cheaper than a new dependency between them.
- **Word differences are computed in the page**, with the `diff` package (jsdiff) as a new dependency of `apps/web`. The API returns both texts.

## Data

One migration in `packages/store` (the next free number; 0021 today). All columns are added to SM3's tables; no table is new.

| Table | Column | Meaning |
| --- | --- | --- |
| `cv_items` | `slug` text, not null, unique | The readable id. Lower case letters, digits and single hyphens, 3 to 60 characters. |
| | `content_by` text, not null | `user` or `claude`: who last wrote the entry's content. |
| `cv_versions` | `from_version_id` | The version this one was copied from. Set to null when that version is deleted. |
| | `from_revision_id` | The revision that was copied. Set to null with its version. |
| | `created_by` text, not null | `user` or `claude`. |
| | `brief` text | What the posting asks for and the gaps, written by the agent. |
| `cv_revisions` | `author` text, not null | `user` or `claude`. |
| | `review_base_revision_id` | For a revision Claude made by copying one: the revision copied. May point into another version. |
| `cv_revision_items` | `entry_key` integer, not null | The same number in every copy of this entry. |
| | `slug` text | The id of an entry that has no pool item. An entry with a pool item shows the pool's id. Unique inside a revision. |
| | `review` text | `pending`, or null. |
| | `review_base_revision_id` | Set when the entry first becomes pending: the revision Claude's revision was copied from. Kept through every copy while the entry is pending. Set to null when that revision is deleted. |
| | `reason` text | Claude's one line on why, set with the change. |
| | `removed` boolean, not null, default false | Claude proposes to remove this entry. Only with `review = 'pending'`. |

Backfill for the rows that exist: `slug` is `<kind>-<id>`; `created_by` and `author` are `user`; `entry_key` is the row's own id for the oldest revision of a version, and in later revisions the key of the row with the same `item_id` in the revision before (the row's own id when there is none).

A new entry's key comes from a sequence. A copy (a new revision, a new version made from another, a restore) keeps the key.

A new pool entry with no id given gets one made from its title or the first words of its text, with `-2`, `-3` added on a clash.

A removed entry is left out of every output: `toCv`, the HTML and text renders, the YAML export and the frozen snapshot's render.

## Behaviour

### Who is the author

The caller decides it. A request from the page or the CLI is `user`. A request from chat, MCP or an agent (`AI_CALLERS` in the contract) is `claude`. The API already knows the caller (S40).

### Editing a version

`cv.setVersionItems`, `cv.removeVersionItem` and `cv.updateVersion` (section titles) work on the newest revision. Before the edit:

1. If the newest revision is frozen, copy it into a new revision (as today).
2. Else if its author is not the caller's author, copy it into a new revision with the caller as author (S48). The copy keeps each entry's `review`, `reason`, `removed` and review base, so pending changes stay pending.
3. Else edit in place.

When step 1 or 2 makes a revision for `claude`, the revision records the one it was copied from. An entry Claude then changes for the first time takes that as its review base; an entry that was already pending keeps its own.

A version made by `createVersion` with `fromVersionId` records `from_version_id` and `from_revision_id`. Entries that were pending in the source stay pending with their own base, whoever copies. When the caller is `claude`, the first revision records the revision copied.

`cv.updateVersion` from `claude` may change the name, the submission link and the brief. It is refused for section titles and the skills cut-off.

### Claude's edit

On a `claude` revision, an edit also marks the entry:

- Changing content or position sets `review = 'pending'` and stores `reason` when one is sent.
- Adding an entry (a pool item, or one that exists only here) does the same.
- Removing an entry keeps the row and sets `removed = true` and `review = 'pending'`. An entry that is pending and is not in its review base (Claude added it) is deleted outright.
- Adding back an entry that is pending removal clears `removed` and keeps it pending.
- An entry that ends up equal to its review base (content, position and parent) is no longer pending.
- A bullet's parent removed: the bullets are marked removed with it.

`reason` is a new optional field of one entry in `cv.setVersionItems` and of `cv.removeVersionItem`. The `cv-tailor` instructions require it.

### The user's edit

The user changing the content of a pending entry accepts it with their text: `review`, `reason` and `removed` are cleared. A change of position alone, or a value sent unchanged, leaves the mark. The user removing an entry deletes the row, as today.

### Review (`cv.review`, attended only)

Input: the version, and either a list of `{ entry, decision }` with `accept` or `reject`, or `all: "accept"`. It follows the editing rule above, so the first decision on Claude's revision makes the user's revision.

- **Accept**: clear `review` and `reason`. A removed entry is deleted.
- **Reject**: put the entry back as it is in its review base, found by `entry_key`: overrides, position and parent. An entry that is not in its base (Claude added it) is deleted; this is refused when the user added bullets under it. A removed entry has `removed` cleared. When the base revision is gone (its version was deleted), reject is refused and the user accepts or edits instead.

`all: "accept"` on a revision Claude wrote with nothing pending is the approval that attaching needs: it makes the user's revision, a plain copy.

### What kind of change

Computed, not stored, by comparing an entry with the one of the same key in the other revision:

| Change | When |
| --- | --- |
| `added` | No entry with this key in the other revision. |
| `removed` | `removed` is set, or (in a comparison of two revisions) the key is only in the other one. |
| `reworded` | An effective content field differs. |
| `moved` | Content is equal; the entry's place among its siblings differs. Skills are compared by their order after weight. |
| `fromPool` | Only in a comparison: the base text differs and there is no override on that field. |
| `editKept` | Only in a comparison: `base_changed` is set in the newer revision. |

### Comparing (`cv.compare`)

Input: a version and revision to show, and what to compare with: another revision of it, or another version (its newest revision unless one is given). Output: the shown revision's entries in CV order, each with its change and the other side's values, plus the entries that are only in the other side, placed after the sibling they followed there. Entries are matched by `entry_key`, and what is left on both sides by the pool item.

The Review tab is the same output: the newest revision compared with its review base, limited to pending entries for the count.

### Restoring (`cv.restoreRevision`)

Copies a given revision into a new newest revision, with the note "restored from revision 3" and the caller as author. It is an exact copy: pending marks, reasons and removed entries come with it, so a restore never accepts anything. A frozen revision is restored the same way; the page calls it "Copy to a new revision".

### Update from pool

`cv.refreshVersion` is unchanged, except that the new revision records its author and keeps pending marks.

### Ids

`cv.setItems` takes `slug` on a pool item (rename). `cv.setVersionItems` takes `slug` on an entry that has no pool item. Wherever an operation takes a pool item's id or an entry's id, it also accepts the readable id, so Claude and the user can say `tech-lead-sre-team` in chat. A rename is refused when the id is taken. Ids are one set: a pool entry and an entry that exists only in a version cannot share one, an id of digits only is refused, and `entry-<number>` is kept for entries that lost their pool entry. Inside one `cv.setVersionItems` call, an entry added earlier in the call can be named later in it. An `id` in an imported file that is already taken is ignored and a new one is made.

`cv.exportYaml` gets an option `withIds` (off by default, so the file still feeds the site unchanged) that writes an `id` key on each entry. `cv.importYaml` reads `id` when present and uses it for a new pool entry.

After the migration, Claude names the 113 entries of the real pool through `cv.setItems`, and the user corrects them on the pool page (S47). An entry still named `<kind>-<id>` shows its id in grey.

## Operations

| Operation | Change |
| --- | --- |
| `cv.listItems` | Each item has `slug` and `usedIn`: how many versions have it in their newest revision. |
| `cv.setItems` | `slug`. |
| `cv.listVersions` | Each version adds: `fromVersionId`, `fromVersionName`, `fromRevisionNumber`, `createdBy`, `revisionCount`, `pending` (count), `sentRevisionNumber` (the newest frozen one), `poolNewer` (entries whose pool text differs from the base), and `changes` (counts of reworded, added, removed and moved against the version it was made from). |
| `cv.getVersion` | The version adds `from…`, `createdBy`, `brief`. Each revision adds `author` and its counts. Each entry adds `slug`, `entryKey`, `review`, `reason`, `removed`, `archived` (the pool item's), `usedIn`, and, when pending, `change` and the review base's values. Option `withPool` adds the pool entries that are not in the version. |
| `cv.createVersion` | Records where it came from and who made it. Takes `brief`. |
| `cv.updateVersion` | Takes `brief`. |
| `cv.setVersionItems`, `cv.removeVersionItem` | `reason`; readable ids; the author rule; pending marks. |
| `cv.review` | New, `attendedOnly`. |
| `cv.compare` | New. |
| `cv.restoreRevision` | New. |
| `cv.exportYaml`, `cv.importYaml` | `withIds`, `id`. |
| `submissions.attachCv` | Refuses a version with pending changes, or whose newest revision Claude wrote. |

The versions list also shows the job, the company and the stage. `packages/cv` does not import `packages/submissions`, so the page reads those from `submissions.list` and joins them by `submissionId`.

All new and changed operations reach the API, the CLI, MCP and chat as the others do, except `cv.review`.

## The `cv-tailor` agent

Changes to `agents/cv-tailor.yaml`:

- A new input `instruction`: what the user typed in the dialog or in "Ask Claude for another change".
- A new input `versionId`: change this version instead of copying one. Used by "Ask Claude for another change".
- It names a version in the id style: `<role>-<company>`, lower case with hyphens.
- It sends a `reason` with every change: one line that names what the posting asks for.
- It writes the `brief`: the four to six things the posting asks for, and the gaps.
- Its hard limits stay as written.

## The page

Routes: `#cv` is the versions list. `#cv?view=pool` is the pool as a page. `#cvversion/3` is one version on the Review tab; `#cvversion/3?tab=history&revision=4&with=3` is a comparison.

`apps/web/src/pages/Cv.tsx` and `CvVersionDetail.tsx` are replaced by a folder `apps/web/src/pages/cv/`:

| File | What it is |
| --- | --- |
| `CvVersions.tsx` | The versions list. |
| `CvSheet.tsx` | The CV drawn as a page, used for the pool, a version and a comparison. Entries, marks, edit in place. |
| `EntryCard.tsx` | The hover card. |
| `CvVersion.tsx` | One version: top bar, the sheet, the side panel with its two tabs. |
| `ReviewPanel.tsx` | The job, the brief, the list of changes, "Ask Claude for another change". |
| `HistoryPanel.tsx` | The timeline and the Compare control. |
| `CvPool.tsx` | The pool as a page. |
| `NewVersionDialog.tsx` | "New version for a job". |

As in S38, the page has no automated tests. Each slice below is checked by hand against the mock.

### Versions list (mock D, first screen)

- "default" and the other versions as a tree by `fromVersionId`. A version whose parent was deleted sits at the top level.
- Each row: the name, a chip for who made it, the job with its stage, "made from default r1", the one-line counts, the number of revisions, and state chips: "7 changes to review", "sent, frozen r2", "pool has newer text (3 entries)".
- Filters: All, Made by Claude, Needs review, Sent.
- A hover card with the brief, the last three revisions, and Open, Compare with its parent, Duplicate, Delete. Delete asks first and is refused for a frozen revision as today.
- "New version for a job": pick a submission, pick the version to start from, an optional instruction. It starts `agents.run` for `cv-tailor`. A running `cv-tailor` run shows as a row "Claude is working" (from `agents.listRuns`), and the list reloads when it ends.
- Links to the pool page and to YAML import.

### One version (mock C, and mock D's second screen)

- Top bar: the breadcrumb, the name (click to rename), "made from default r1", the job chip, the revision in use, "N changes to review", and the buttons Hide archived, Show the rest of the pool, Accept all, Update from pool, Open HTML, Export YAML.
- The sheet: the CV. A pending entry has a coloured bar in the margin: reworded entries show the old words struck and the new ones marked; an added entry is green; a removed one is struck and dimmed; a moved skill is boxed, with a ghost at its old place.
- Hover card: the id (click to rename), the kind, the state (from pool, edited here and which fields, pending and which change, archived in the pool), the parent, how many other versions use it, the weight for a skill, the pool's note. For a pending entry: Claude's reason, Accept, Reject, Edit. For the others: Edit, Swap for another pool entry of the same kind, Revert to pool, Remove, Archive in the pool, Ask Claude to rewrite (which puts the id in the message box).
- Clicking an entry edits it in place. Enter or leaving the field saves; Esc cancels.
- Review tab: the job (title, company, stage, link to the submission and the posting), the brief, the changes as rows that scroll to their entry, and the message box. Sending runs `cv-tailor` with `versionId` and the text; the run's answer shows under it.
- History tab: the timeline, newest first: number, author, date, note, counts, a lock on a frozen one. Clicking a revision compares it with the one before on the sheet, read only, under a banner "Showing r4 compared with r3" with "Back to current" and "Restore as a new revision" ("Copy to a new revision" for a frozen one). Two selects above the timeline compare any revision with any other, or with the version it was made from.
- In a comparison, `fromPool` entries are teal and `editKept` entries amber; the card of an `editKept` entry shows the pool's new text beside the user's.

### The pool as a page

The same sheet, with every pool entry: all experiences, all bullets, all skills, highlights in a section of their own at the end. Archived entries are faded; "Hide archived" hides them. Editing in place changes the pool (`cv.setItems`). The card shows the id, the kind, `usedIn`, the note, and Edit, Archive or Unarchive, Delete, and "Add entry" below a section or a parent.

## Build order

Each slice passes `bun run typecheck`, `bun run lint` and `bun run test` before the next starts. Slices 1 to 4 are the package, the API and the CLI, with tests. Slices 5 to 8 are the page.

1. **Ids.** The migration (every column, so there is one migration), `slug` in the pool operations, readable ids accepted as input, YAML.
2. **Where versions come from and who wrote a revision.** `from…`, `created_by`, `author`, `entry_key`, the author rule, `cv.restoreRevision`.
3. **Review.** Pending marks, `reason`, `removed`, `cv.review`, the outputs skip removed entries, `submissions.attachCv` refuses, the `cv-tailor` file.
4. **Comparison and the list.** `cv.compare`, the new fields of `cv.listVersions` and `cv.getVersion`.
5. **The sheet.** `CvSheet`, `EntryCard`, edit in place, the pool page.
6. **One version with Review.** Top bar, marks, accept and reject, the Review tab.
7. **Versions list.** The tree, filters, the hover card, the dialog.
8. **History.** The timeline, comparison on the sheet, restore.
9. **On the real database.** Run the migration, name the 113 entries, make one version for a real job and review it on the page.

Slice 6 is the first point where the user can use the page for what they need now.

## Fork and merge (S54)

Agreed by the user on 2026-11-23, after the first build. Built the same day, with these corrections from its review: a merge is refused while either version has pending changes; the base is the revision the most recent merge in either direction brought in; with no base every rewording is a conflict; a difference that comes only from "Update from pool" is not merged; a revision a fork or merge is measured from is never edited in place.

- **Fork.** "Duplicate" is renamed "Fork" on the page. It is `cv.createVersion` with `fromVersionId`, as built.
- **Merge.** `cv.merge` brings the changes of one version (the source) into another (the target). The page offers it two ways: "Pull from <parent>" on a fork, and "Merge into <other>" on any version. Both are the same operation with the versions swapped.
- **What is brought.** The changes the source made since the merge base: entries reworded, added, removed or moved. The merge base is the source revision of the last merge between these two versions; before any merge, the revision at which one was forked from the other; for two versions with neither, their nearest common ancestor through "made from"; with none, there is no base and every difference is brought.
- **How it lands.** One new revision of the target, with the note "merge of <source> r<n>" and the caller as author. Every entry the merge changes is a pending change with the reason "From <source>.", whoever runs the merge, so the user accepts or rejects each one on the Review screen and reject gives back the target's own state. Where the target changed the same entry itself, the incoming text is still applied as pending and the reason says the target had its own text; the card shows both. An entry already equal in both is left alone.
- **Matching.** By entry key, then by pool item, as in `cv.compare`.
- **Record.** A table `cv_merges` (target version, source version, source revision, the target revision made, when) in a new migration. It gives the next merge its base and lets History name a revision as a merge.
- **Preview.** `cv.merge` with `dryRun: "yes"` returns the counts without changing anything. The versions list shows on a fork how many changes its parent has that it lacks, and how many it has that its parent lacks.
- **Attach.** Unchanged: a version with pending changes cannot be attached. (Superseded by S67: approval now gates sending, not attaching.)

## Archived per CV (S56)

Agreed by the user on 2026-11-23: "archived means that it is there but when I generate the HTML it will not appear; a CV is a complete thing; when we fork we fork archived as well, and we can decide to show or hide differently." Built the same day; existing entries all start shown, so no CV changed. It replaces S50's reading of archived on a version's page.

- **The setting.** Every entry of a revision is shown or archived (`cv_revision_items.archived`, a new migration). An archived entry stays in the CV. The page shows it faded in its place, and "Hide archived" hides it.
- **Outputs.** An archived entry, and the bullets of an archived parent, are left out of `toCv`: the HTML, the plain text, the YAML export and the snapshot sent with a submission.
- **Fork, restore, update, merge.** Every copy keeps the setting. `cv.compare` reports a change of it as `archived` or `shown`, and a merge carries it like any other change.
- **Changing it.** The card says "Archive in this CV" or "Show in this CV" (`archived` on an entry of `cv.setVersionItems`). The user's change applies at once. Claude's is a pending change with a reason, since it changes what is sent; reject puts the setting back.
- **The base CV is complete.** A version gets the action "Bring in the rest of the pool": every pool entry it lacks is added as archived, so what the CV generates does not change. (The question to the user said entries archived in the pool come in archived; the build archives every entry brought in, because an entry that was left out must not start appearing in the CV.) This replaces the "Show the rest of the pool" switch.
- **The pool's own flag.** `cv_items.archived` stays as the starting state of an entry added to a CV one at a time, and is called "archived by default" on the pool page.
- **Import.** "Add new pool entries as archived" also adds them archived to the version, when the import goes into a version.
- **`cv-tailor`.** To leave an entry out for a job it archives it in the version instead of removing it, and it may show an archived entry that fits the job. Removing stays possible.
- **The list.** A version's row counts shown and archived entries apart.

## Not in SM7

- A second render template, and PDF other than the browser's print.
- Links from a line of the posting to the entry that answers it (S52).
- Showing replies per CV version beyond the submission's stage on the list.
- The tree of ids beside the page (mock B). It can be added later as a panel.
