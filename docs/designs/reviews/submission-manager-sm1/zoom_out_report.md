# Stage 5: Initial Zoom Out Review

Target: `docs/designs/submission-manager-sm1.md`. Reviewers: zoom-out and inventive catalyst, each in a fresh context, 2026-11-22. No Blocker. Decisions S1 to S39 were treated as fixed.

## Zoom-out reviewer

### Major

1. **The current-stage rule can give the wrong answer.** (Tables, `submissions.create`, `submissions.setStage`, CUJ 2)
   - The current stage is "the row with the newest `entered_at`". `setStage` takes an optional date, and the page's date inputs are `YYYY-MM-DD`.
   - A `saved` row is created at 14:00. "Applied" recorded with a bare date for the same day is stored as midnight and sorts before `saved`, so the submission still shows `saved`.
   - Two rows with the same timestamp have no tie-break.
   - Change: say how a date-only value becomes a timestamp and what breaks ties, and test the same-day case. Or make the current stage the highest `id` and keep `entered_at` for display, which loses "recorded late" and so must be decided deliberately.
2. **The tool surface grows from 22 to 41 operations and the design never weighs it.**
   - `packages/contract/src/contract.test.ts:27-50` lists 22 operations. `apps/api/src/chat.ts:72-79` registers every one as a chat tool, so every chat turn will carry 41 tool schemas, the large `setFields` one included.
   - Trims that keep S3 and S39: drop `companies.find` and give `companies.list` a `name` filter; reconsider `submissions.deleteStage`, whose "never the last row" rule is extra logic for a rare case.
   - Add a sentence on whether the prompts say which tools to prefer.
3. **Step 0 has two outcomes and neither is specified in full.** (Open Questions, Value shape, step 0, files 4, 20, 24, 36)
   - The contract schema, value shape, `toRows` and page inputs are all written for the by-type shape. The flat fallback is one clause.
   - `toRows` already checks type against value in the handler, so the schema-level choice of shapes duplicates that check.
   - Change: make the flat shape the baseline and the by-type shape an upgrade if the chat test passes, or write the fallback out in full.

### Nit

4. **Altitude.** The Technical Plan names code-level things that belong in the file list: the suffix list, `toRows`, `fromRows`, `checkAgainstOptions`, `renderText`, the `FieldInput` shape. File 14's accent and suffix-only test cases are over-specified.
5. **Stale decision ranges.** The Overview says "S1 to S32" and Additional Resources says "S1 to S38"; the plan runs to S39.
6. **"Postings are never deleted" holds** (only `jobs` rows are deleted, `packages/postings/src/merge.ts:323`, `store.ts:260`), yet file 17 writes `posting_id` with "set null on delete". Say in one clause that this is defensive.
7. **Silent company link.** `submissions.create` links a company on a name match. The suffix list drops `co`, `ag` and `sa`, so different companies can collapse to one key. Show the link on the paste page header and say it can be changed.
8. **Reuse check passed.** No existing company-name normaliser; migrations 0000 to 0007 exist, so 0008 and 0009 are right; `packages/classify` is missing from both Dockerfiles as the design says.
9. **Reading values through three levels of rows is fine** at this volume. Do not add caching.

Root-problem alignment: the design solves the stated problem with no browser code, no outbound requests and no worker changes, and follows the existing package and router patterns.

## Inventive catalyst

1. **Major. AI deletes are irreversible and guarded only by the prompt**, while the same MCP session reads untrusted form text (CUJ 1). Transform: keep S39, but make deletes that arrive through MCP or chat recoverable (a `deleted_at` column or a tombstone table). Cost: every read filters tombstones; a soft-deleted company still holds its `name_key`; a purge path is needed.
2. **Major. A CLI write by an AI is recorded as `yuri`.** S18 later reuses an answer only after the user reviewed it, so a mislabelled origin would pass that gate. `cv_text` and `note` carry no origin at all, though a Goal says each value records where it came from. Transform: a third origin, `cli` ("unattributed"), shown as unreviewed. Cost: a three-state mark on the page.
3. **Major. Last write wins between the page and an AI**, and CUJ 4 promises the page shows a new field without a reload with no mechanism for it. Transform: `setFields` items accept an optional `expectedUpdatedAt`; a mismatch returns a conflict and the page refetches. Cost: conflict handling on the page and an AI retry path.
4. **Major. `entered_at` is both the date and the order**, so a backdated row sets the wrong current stage. Transform: order by `id` for the current stage; keep `entered_at` for dates. Cost: date-order views sort separately.
5. **Nit. Renaming a company to resolve a name collision breaks `companies.find`** for that posting text. Transform: a `company_aliases` table. Cost: an eighth table.
6. **Nit. The CV is a special column** with no origin, no copy handling and no place in the text form's field order. Transform: a pinned `long_text` field labelled CV. Cost: that field cannot be deleted or reordered, and SM3 migrates it out.
7. **Nit. The CLI cannot write field values.** Transform: accept a JSON file or standard input for object-shaped inputs. Cost: a second input path in the CLI, and finding 2 becomes live for fields.

Checked and fine: excluding the new tables whole works, because the read-only role uses exact grants (`packages/store/src/migrate.ts`).
