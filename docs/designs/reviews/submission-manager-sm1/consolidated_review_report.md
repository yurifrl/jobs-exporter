# Consolidated review: Submission Manager, first version (SM1)

Target: `docs/designs/submission-manager-sm1.md`. Reviewed on 2026-11-22 in five stages by ten reviewers, each in a fresh context with no access to the drafting conversation. Six ran on Sonnet and four on Haiku.

**Verdict: the feature design holds; the implementation list is not ready to build from.** No reviewer found a blocker in what is being built or why. The blockers are all in the implementation list: it says what each file is for, not what each operation takes and returns.

Stage reports, in this folder: `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `intermediate_zoom_out_report.md`, `implementation_readiness_report.md`.

Finding IDs: ZO-Z and ZO-I (stage 5, zoom-out and inventive), CP (stage 6), CR-D, CR-St, CR-Sy (stage 7, design, structural, style), Z8 (stage 8), IR, CB, SY (stage 9, readiness, codebase, style).

## Decisions for the author

Five findings change something the user decided or would notice. They are not applied until they answer.

| # | Decision | Raised by |
| --- | --- | --- |
| A | Value shape in the API: by field type (as drafted), or one flat shape checked by the handler, which removes step 0 and the open question. | ZO-Z3, Z8, IR-5, CB-10 |
| B | Choice options: their own table (as drafted, S37), or text on the field with no validation. | Z8, CR-D3, CP-21 |
| C | An AI overwriting a value the user typed: last write wins, or refused unless the AI says so explicitly. | CR-D1, ZO-I3 |
| D | Company link on create: automatic and shown with a way to unlink, or offered as a suggestion only. | CR-D4, ZO-Z7, Z8 |
| E | Delete tools marked destructive for MCP clients, so Claude Code can ask before running them. S39 stays. | CR-D5, Z8 |

Flagged and not asked again: the apply action column holds one constant in SM1 (Z8). S36 decided it stays.

## Blockers (fix before building)

| # | Action | Trace |
| --- | --- | --- |
| B1 | Give every operation its HTTP method, path, input fields (required and optional), output shape, sort order and error codes. Paths must be unique; `GET /companies/find` collides with `GET /companies/{id}`. Every output is an object. | IR-1, CB-2, CB-8 |
| B2 | Write the full rules of `setFields`: what an omitted key means against a null one; type on update; positions; a repeated ID in one call; when the origin changes; blank labels; one transaction. | IR-2, CR-D1, CP-6 |
| B3 | Decide how the company and person links are cleared on delete, given that the API test database has no cross-package keys: the handler clears them, or the test database applies the keys. | IR-3, CB-3 |
| B4 | Change the existing CLI test that runs every operation through the flag builder, since the bulk operation cannot be expressed as flags. | IR-4, CB-1 |

## Major

| # | Action | Trace |
| --- | --- | --- |
| M1 | Current stage: order by (`entered_at`, `id`); say how a date-only input becomes a timestamp; refuse deleting the last stage row, in the operations table, with its error code; test the same-day case. | ZO-Z1, ZO-I4, CR-D2, CP-5, CP-15, IR-8 |
| M2 | Pin the columns: number precision and mode, timestamp mode, defaults, not-null, when `updated_at` changes, the meaning and values of `outcome`, currency case, the missing indexes. | IR-7, CP-4 |
| M3 | A field's type cannot change after it is created. State that the database checks only "one value column filled" and the handler checks the rest. | CR-D3, Z8 |
| M4 | Company name key: fix the order (suffixes before punctuation, so "S.A." matches), define repeated suffixes and the Unicode rule, reject an empty key, reconsider dropping `co`, `ag`, `sa`. Give the conflict error its shape; say whether a rename can conflict. | CR-D4, IR-10, IR-11, ZO-Z7, CP-14 |
| M5 | Links: accept only `http` and `https` for the form link, LinkedIn links and `link` values, on write, and render them with the existing `ExternalLink` and `safeUrl`. | CR-D7, CB-17 |
| M6 | State what the origin mark is and is not: any HTTP caller can claim to be the page, so it is a label, not an audit. Map the `schedule` caller. Say that the CV text and note carry no origin. | CR-D6, ZO-I2, CB-15, IR-16 |
| M7 | State plainly that the prompt lines are not a control and that Claude Code reads employers' pages outside the app. Third-party text also lands in company descriptions and people's notes. | CR-D5 |
| M8 | Pin the text form's exact layout, so its test can be written. | IR-12, CP-13 |
| M9 | Pin the paste page: when an edit saves, how a value is cleared, the add-field form, what shows after a save, the stage buttons, delete confirmation, the conflict link (the page's error path drops error data today, so `apps/web/src/client.ts` must change). | IR-13, CB-4, CP-12, CP-18 |
| M10 | Give the prompts the literal page link form; `hashOf` is in the web app and the API cannot use it. | IR-14, CB-9, SY-5 |
| M11 | Migrations: the exact commands, run from `packages/store`, with `--name`. List `bun.lock` as a changed file. | CB-6, CB-7, IR-15, SY-1 |
| M12 | Add a test that the contract's lists (stages, field types, origins, apply actions) equal the packages' lists, as `apps/api/src/classify-lists.test.ts` does. | CB-5 |
| M13 | Add phases with checkpoints: the points at which the tree must typecheck and pass tests. If step 0 stays, say which existing tests it breaks and how. | IR-5, IR-6, CB-10 |
| M14 | Drop `companies.find`; give `companies.list` a name filter. | ZO-Z2, Z8 |
| M15 | A retried bulk call must not duplicate fields: an item without an ID whose label already exists in the submission updates that field. | CR-D1, Z8 |
| M16 | Fix the document's own contradictions: the goal that says every operation works from the CLI; "8 steps is enough" stated as proven; the decision range (S1 to S39); the Overview's claim about earlier submissions on the posting page. | CR-Sy2, CR-Sy3, CP-1, ZO-Z5, CR-St1, IR-17 |
| M17 | Define at first use: effect gate, effect labels, `attendedOnly`, the caller names, a file's "location", ax substrate, career-ops, oRPC. Say who the user is. | CP-3, CP-8, CP-9, CP-20, CP-22, CR-Sy5 |
| M18 | Name the database functions' behaviour, and use one name for adding a stage. | SY-2, SY-3, SY-4 |
| M19 | Take the `packages/classify` Dockerfile fix out of this design; ship it as its own change first. | Z8, CP-19 |

## Nit

| # | Action | Trace |
| --- | --- | --- |
| N1 | Heading levels of "Additional Resources" and "Future Improvements"; symmetric alternatives; the CLI paragraph under "Operations". | CR-St2, CR-St3, CR-St5 |
| N2 | Wording: one name for the web chat and for "a job the app never stored"; drop judgments stated as facts; give numbers where "tens" and "a moment" stand. | CR-Sy6 to CR-Sy15, SY-7, SY-8 |
| N3 | Say the "set null" on `posting_id` is defensive; say a deleted person leaves a stage row without its interviewer. | ZO-Z6, CR-D8 |
| N4 | Correct the cited line ranges (`main.ts:135-167`, `contract.test.ts:27-50`) and the documentation entry (`docs/README.md` already lists the design; "Never submit..." is only in the chat prompt). | CB-11, CB-12, CB-14, CB-16 |
| N5 | Drop the redundant tool-list assertion. | CB-13, IR-18 |
| N6 | Move code-level names out of the Technical Plan into the file list. | ZO-Z4 |

## Declined, with the reason

| Proposal | Reason | Trace |
| --- | --- | --- |
| Recoverable deletes (a deleted-at column or tombstones) | Touches every read, holds the company name key, needs a purge. S39 was decided knowing deletes cannot be undone. A database dump before a long session covers it. | ZO-I1, CR-D5, Z8 |
| Conflict detection with a conflict screen | More machinery than one user needs; decision C covers the case that matters. | ZO-I3, Z8 |
| A company alias table | An eighth table for a rare rename. | ZO-I5, Z8 |
| The CV as a pinned field | SM3 replaces the CV text anyway. | ZO-I6, Z8 |
| A file or standard-input path for the CLI | A second input path; an AI and the page already write values. | ZO-I7, Z8 |
| Database checks that a value's parts fit its type | Handler tests cover it. | CR-D3, Z8 |
| A third origin value for the CLI | Stating that the mark is not an audit is enough for SM1. | ZO-I2, Z8 |

## Checked and found correct

- The read-only role refuses tables it is not granted (`packages/store/src/migrate.ts:223-238`).
- Postings are never deleted; only job rows are (`packages/postings/src/merge.ts:318-324`).
- The CLI refuses an unsupported operation alone, not the whole tool (`apps/cli/src/main.ts:662-668`).
- No existing company-name normaliser to reuse; migration numbers 0008 and 0009 are free.
- A reader with only the document could say back what is built and how.
