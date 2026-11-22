# Stage 8: Intermediate Zoom Out Review

Target: `docs/designs/submission-manager-sm1.md`, unchanged since the earlier stages. One zoom-out reviewer in a fresh context, 2026-11-22. Its job: sort every fix proposed in stages 5 to 7, for a tool used by one person with tens of submissions and nothing running in the background.

References: ZO = `zoom_out_report.md` (Z = zoom-out reviewer, I = inventive catalyst), CP = `comprehension_report.md`, CR = `critic_report.md` (D = design, St = structural, Sy = style).

## Take it: small, and it closes a real fault

- **ZO-Z1, ZO-I4, CR-D2.** Define the current stage as ordered by (`entered_at`, `id`). One sentence and one test. Put "never delete the last stage row" (CP-15) in the operations table. Do not switch to ordering by `id` alone: that loses "recorded late".
- **CR-D1, transaction part.** `setFields` runs in one transaction. The file 9 rollback test already implies it; state it in the Technical Plan.
- **CR-D3, type part.** A field's type cannot change after it is created. Keep the database checks as they are.
- **CR-D4, empty key.** Reject a name that normalises to nothing. Map the unique violation to a conflict, which file 15 already does.
- **CR-D7.** Accept only `http` and `https` for the form link, LinkedIn links and `link` values, checked in the contract schema.
- **CR-D5, destructive marker only.** Set `destructiveHint` on the delete operations in `apps/api/src/mcp.ts:95`, which today sets only `readOnlyHint`. One line; it lets Claude Code's own permission prompt apply. S39 is untouched.
- **ZO-Z5, CP-1, CR-St1, CR-Sy1.** Fix the decision range to S1 to S39.
- **ZO-Z6.** One clause saying the "set null" on `posting_id` is defensive.
- **CR-Sy2, CR-Sy3.** Fix the goal that says every operation works from the CLI, and the "8 steps is enough" claim.
- **CP-3, CP-4, CP-6.** Define a file's "location", a stage's `outcome`, and what a missing value means on an update.
- **CR-St3.** Heading levels.

## Take a smaller version

- **ZO-Z2 (41 tools).** Drop only `companies.find` and give `companies.list` a name filter. Keep `deleteStage`: it undoes a mistaken stage. No tool-preference paragraph; the prompt lines in file 30 are enough.
- **ZO-Z3 (the fallback).** Make the flat shape (every value part optional, checked by the handler) the baseline. This removes step 0 and the open question. The by-type schema adds nothing beyond what `toRows` already checks. The reviewer calls this the biggest saving available.
- **CR-D1, concurrency and retries.** Skip `expectedUpdatedAt` (ZO-I3) and client keys. Take only this: an item without an `id` whose label already exists in that submission updates that field, not a new one. That makes an AI's retry harmless. State that the last write wins.
- **CR-D4, linking.** Keep the link on create (S35 is fixed), but show the linked company in the paste page header with a way to unlink (ZO-Z7). Handle "&" against "and" and accents only if cheap; otherwise state that the key is plain lower-case ASCII and cut file 14's accent tests (ZO-Z4).
- **CR-D5, injection.** One plain sentence: the prompt lines are not a control, and Claude Code reads employers' pages outside the app. Skip the delete log.
- **CR-D6, ZO-I2.** No third origin. Say that the origin mark is not an audit, because the header is trusted, and that the CV text and note carry no origin.
- **CR-D3, option renames.** State that renaming an option does not change stored values. No cascade logic.
- **CR-St2.** Make the alternatives symmetric, or leave them.
- **CP-2, CP-8, CP-9, CP-20, CP-22.** One short glossary entry per term used before it is defined.

## Decline

- **ZO-I1 and CR-D5, soft delete or a dump before delete.** Tombstones touch every read, hold the name key and need a purge. S39 was chosen knowing a delete cannot be undone. A `pg_dump` before a big session covers it.
- **ZO-I3, `expectedUpdatedAt` with a conflict screen.** Too much for one person.
- **ZO-I5, `company_aliases`.** An eighth table for a nit.
- **ZO-I6, the CV as a pinned field.** SM3 migrates it out.
- **ZO-I7, JSON from a file or standard input in the CLI.** A second input path; agents can already write values.
- **CR-D3, database checks** that a part fits its type, that money has three rows, that `value_origin` is null exactly when there are no rows. Handler tests cover this.
- **CR-D8.** Accept that a person need not belong to the submission's company.
- **CP-14, CP-19, CP-21.** Low value.

## Simplifications the earlier stages missed

1. **Drop `submission_field_options` and choice validation.** Keep the form's choices as text on the field (its hint) and validate nothing. That removes one table, the option-rename problem and `checkAgainstOptions`. The reviewer's strongest candidate after the flat shape.
2. **Drop `apply_action`.** S36 fixes it, so this is only flagged: the column holds one constant and a later migration is cheap.
3. **"Mark as applied" is a stage button**, not a special one.
4. **Take the `packages/classify` Dockerfile fix out of this design** and ship it as its own commit.

The three-level value model (S37) was treated as fixed and not challenged.
