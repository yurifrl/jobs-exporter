# Stage 7: Critic Review

Target: `docs/designs/submission-manager-sm1.md`, lines 1 to 471. Reviewers: design, structural and style, each in a fresh context, 2026-11-22. No Blocker. Line numbers are the reviewers'.

## Design critic

Checked against the code and correct as written: the read-only role refuses unlisted tables (`packages/store/src/migrate.ts:223-238`, `migrate.test.ts:156`); the CLI refuses per command (`apps/cli/src/main.ts:662-668`); the open question on the chat tool layer is the right call.

### Major

1. **`setFields` has no stated atomicity, concurrency rule or idempotency** (282, 306, 326).
   - Nothing in the feature range says the 100-item call is one transaction. No router code except `apps/api/src/router/sql.ts:113` uses one today, so it will not happen by habit.
   - The page's one-value save and an AI's whole-list call both go through it, and the last write wins. An AI that re-sends the list with IDs overwrites a value the user just corrected and flips `value_origin` to `ai`.
   - Items without an `id` append, so a call retried after a timeout duplicates every field.
   - `position` has no unique constraint, and "append" needs max plus one under concurrency.
   - Change: one transaction per call; a precondition on the field's `updated_at`, or refuse to overwrite a `yuri` value without an explicit flag; a stable key (label within the submission, or a client key).
2. **The stage model** (164-171). The current stage is the newest `entered_at`, which can be supplied and backdated, with no tie-break. `deleteStage` can remove the newest row and silently revert the stage. Define the order as (`entered_at`, `id`), refuse to delete the last row, and say what the list shows when there is none.
3. **Value integrity** (197-220). The database enforces only "one of four columns filled". It does not enforce that `part` fits the field's `type`, that money has exactly three rows, or that `value_origin` is null exactly when there are no rows. A choice value is stored as label text, so renaming or deleting an option orphans values. Changing a field's `type` through `setFields` is unspecified and would leave rows of the old type. State that the type cannot change, or that rows are replaced in the same transaction.
4. **Company matching** (250, 277, 310).
   - Linking on create is silent. A posting's `company` is free scraped text (`packages/postings/src/tables.ts:38`), staffing firms included. Common names are different companies.
   - Dropping `co`, `sa`, `ag`, `bv` makes "Acme AG" equal "Acme".
   - The function is undefined for non-Latin names, accents, "&" against "and", and names that reduce to empty; empty keys would collide on one unique value.
   - Change: define the Unicode handling and reject an empty key. Do not link on create; return the match as a suggestion. Say what `submissions.update` does to `company_id` when `company_name` changes. `companies.create` must map the unique violation to a conflict (pattern at `apps/api/src/router/searches.ts:61-77`).
5. **Prompt injection and delete** (273, 317, 438-440).
   - The listed route (labels through `get` and `text`) misses the main one: the employer's page, read by Claude Code's own browser tool, which never sees the app's prompts. Third-party text also lands in a company's description and a person's notes.
   - With deletes open to MCP and chat (S39, not relitigated), one injected call does permanent damage, and the cascades widen it.
   - `apps/api/src/mcp.ts:95` sets only `readOnlyHint`, so an MCP client has nothing to prompt on.
   - Without reversing S39: set `destructiveHint: true` on the delete operations so Claude Code's own permission prompt can apply; keep a soft delete or a dump before deleting; log deletes with their arguments. Say plainly that the prompt lines are not a control.
6. **Origin tracking** (297). `startedByFromHeaders` (`apps/api/src/startedBy.ts:15-17`) trusts a header, so any HTTP caller that sends `page` is recorded as the user, not only the CLI. The origin mark cannot serve as an audit. Say so.
7. **Links** (232, 245, 306, 312). `form_url`, `linkedin_url` and `link` values are free text rendered as links. An AI or a posting can store a `javascript:` address. Restrict to `http` and `https` on write and on render.

### Nit

8. `submission_stages.person_id` set to null erases the interviewer from history when a person is deleted, and nothing checks that the person belongs to the submission's company. Say it is accepted.
9. The decision range is stale (17, 458). The rollback line should say the cross-package keys go with the tables.

## Structural reviewer

Clean: heading hierarchy, CUJ headings, table syntax, the code fence, and the counts of tables, field types, stages and views between sections.

1. **Major. Stale decision range** (17, 458; S39 cited at 273, 424, 438).
2. **Major. Alternatives are not symmetric.** E, H, M and N have a descriptive paragraph before the three bullets; the others do not.
3. **Major. "Additional Resources" and "Future Improvements" are third-level headings** that fall under "Non-Functional Requirements" (434, 454-466).
4. **Nit.** The Future Improvements item "A check before drafting" (468) is formatted unlike the others.
5. **Nit.** The paragraph on what the CLI can write (269) sits under "Value shape in the API" and belongs under "Operations".

Two of this reviewer's nits were dropped as wrong against the template: the template does have an "Overview" heading and a separator before "Additional Resources".

## Style reviewer

### Major

1. **Stale decision range** (17, 458).
2. **The goal contradicts the plan** (47 against 269): "every operation above works through ... the CLI", while field values cannot be written from the terminal.
3. **A result is stated that the document calls unproven** (48, 103 against 65): the 8-step limit "is enough".
4. **"The same order as the existing list limit" gives no number** (327).
5. **Undefined at first use**: "ax substrate" (59), "effect gate" (126), "effect labels" (273).

### Nit

6. "The people worth knowing there" (13) is a judgment.
7. The stage definition omits `withdrawn` (24).
8. "A job the app has never seen" (38) and "a job the app never stored" (146) name one case.
9. "One or two calls" (72) against "one call" (103).
10. "Without a reload of anything else" (91) is unclear.
11. "Web page's chat", "web chat" and "chat" name one thing (99, 101, 124).
12. "Fail with only a log line" (156); "Their foreign keys" (252) has no clear referent.
13. Judgments stated as facts: "an antipattern here" (338), "the costliest part of the concept" (375), "no extra index is needed" (452).
14. "Zoom-out review" (430) and "career-ops" (468) are undefined. "Tens of submissions" (452) is vague.
15. Fragments in Future Improvements (466).
