# Submission manager, second version (SM2): personal data and the answer bank

Status: design, written 2026-11-22. Builds on `submission-manager-sm1.md` and follows its conventions (tables without JSON, one contract operation per action, origin `user` or `ai` from who called). Decisions: S17, S18, S22, S25, S29, S37, S39, S40 in `.agents/plans/SUBMISSION-MANAGER.md`.

## What it adds

1. A store of the user's personal data in the database: one entry per fact or answer ("Full name", "Notice period", "Why do you want to work in SRE?").
2. YAML export and import of that store (S22).
3. Filling a submission's fields from the store, by copy (S29), never without a click or an explicit call.
4. The answer bank (S18): the same store. An answer is an entry whose label is the question. Each entry records where it came from and whether the user has reviewed it. Only reviewed entries fill fields.

## Choices made by the design's author

These are implementation choices, recorded here, not product decisions.

- **One store, not two.** Personal data and the answer bank share one table. An entry's key puts it in a section (`identity.full_name`, `answers.why_sre`).
- **No variants (D14) yet.** Pay per region is separate entries (`pay.expected_eur_b2b`, `pay.expected_usd`).
- **No options table.** A `choice` entry stores the chosen text; a `multi_choice` entry stores one value row per chosen text.
- **Review follows the caller.** An entry written from the page or the CLI is reviewed at once. An entry written through MCP or chat is unreviewed until the user reviews it on the page. `profile.review` is `attendedOnly`.
- **An AI does not overwrite a reviewed entry** unless it passes `overwrite: true` for that entry (the S40 rule). Doing so makes the entry unreviewed again, so it stops filling fields until the user reviews it.
- **Matching is by key or exact label.** The app suggests an entry for a field when the field already names the entry's key, or when the two labels are equal after normalising (lower case, trimmed, runs of spaces collapsed, trailing `*`, `:` and `?` removed). Anything smarter is the AI's job: it reads `profile.list` and calls `submissions.setFields` with `fromProfile`.
- **Delete is open to MCP and chat** with `destructiveHint`, as S39.

## Package `packages/profile` (`@exporter/profile`)

Same layout as `packages/submissions`. It imports no other `@exporter/*` package; the field types and origins are declared again here (a little duplication, by the repository's rule).

### Tables

`profile_entries`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer identity | |
| `key` | text, unique, not null | `section.name`; matches `^[a-z0-9_]+(\.[a-z0-9_]+)+$` (check constraint) |
| `label` | text, not null | trimmed, not blank; for an answer, the question |
| `type` | text, not null | one of the nine SM1 field types; never changes |
| `position` | integer, not null | order inside the section; ties by `id` |
| `origin` | text, not null | `user` or `ai`: who wrote the current value (or created the entry, when it has no value) |
| `origin_note` | text, null | where the value came from, for example "typed on the Acme form" |
| `source_submission_id` | integer, null | the submission it was saved from; plain integer here, foreign key `ON DELETE SET NULL` in the hand-written migration |
| `reviewed_at` | timestamptz, null | null = not reviewed |
| `created_at`, `updated_at` | timestamptz | |

`profile_entry_values`: the same columns and the same part names as `submission_field_values` (`entry_id` instead of `field_id`, cascade on delete). A text entry has one row; money has three (amount, currency, period); multiple choice one per chosen text; file two (name, location).

Both tables go wholly into `READONLY_EXCLUDED` (S25).

`submission_fields` gains `profile_key text null` (S17): the key of the entry the value was copied from. It is a plain text, not a foreign key: deleting or renaming an entry does not touch submissions (S29).

### Functions (`store.ts`, `values.ts`, `yaml.ts`, `match.ts`)

- `listEntries(db, {section?, reviewed?})`, `getEntry(db, id)`, `getEntryByKey(db, key)`.
- `setEntries(db, items, {origin, protectReviewed, now})`: upsert by key in one transaction. Returns `{entries, skipped}`.
- `deleteEntry(db, id)`, `reviewEntries(db, ids, now)`.
- `exportYaml(entries): string`, `parseYaml(text): items` (pure, in `yaml.ts`, with the `yaml` package).
- `normaliseLabel(label)`, `suggestFor(fields, entries)` (pure, in `match.ts`).

`setEntries` rules, per item:

1. Key not found: create. `label` and `type` are required, else the item is skipped with reason `missing label or type`.
2. Key found and `type` given and different: skipped, `type cannot change`.
3. Key found, the entry is reviewed, `protectReviewed` is true and the item has no `overwrite: true`: skipped, `reviewed by the user; pass overwrite to replace`. (Changing only `label` or `position` counts as a change too.)
4. Otherwise apply. `value: null` clears the value; `value` omitted leaves it. `origin` is the caller's. `reviewed_at` becomes `now` when the origin is `user`, null when it is `ai`.
5. A value that does not fit the type is refused for the whole call with `BAD_REQUEST`, as `setFields` does.

The value shape in the API is SM1's flat one (`text`, `choices`, `yesNo`, `date`, `amount`, `currency`, `period`, `fileName`, `fileLocation`), validated by the same rules, except that `choice` and `multi_choice` accept any non-blank text because an entry has no option list.

### YAML

```yaml
profile:
  identity:
    full_name: { label: Full name, type: text, value: Example Name }
    phone: { label: Phone, type: text }
  pay:
    expected_eur_b2b:
      label: Expected pay, EUR, B2B
      type: money
      value: { amount: 7000, currency: EUR, period: month }
  answers:
    why_sre:
      label: Why do you want to work in SRE?
      type: long_text
      value: |
        ...
      note: typed on the Acme form
```

- The key is `section.name`. A key with more than two parts nests further.
- `value` by type: a string for text, long text, choice, link, date (`YYYY-MM-DD`); a boolean for yes/no; a list of strings for multiple choice; `{amount, currency, period}` for money; `{name, location}` for file. Missing `value` = no value.
- Export writes every entry, reviewed or not, in section then position order. It does not write the review state or the origin.
- Import upserts through `setEntries` with the caller's origin. It never deletes an entry that is missing from the file. A file that does not parse, or an entry with an unknown type, refuses the whole import with the line or key named.

## Operations

All in the group `profile`, plus two changes to `submissions`.

| Operation | Route | Effect | Input | Output |
| --- | --- | --- | --- | --- |
| `profile.list` | `GET /profile/entries` | read | `{section?: string, reviewed?: "yes" \| "no"}` | `{entries: ProfileEntry[]}` |
| `profile.get` | `GET /profile/entries/{id}` | read | `{id}` | `ProfileEntry` |
| `profile.set` | `POST /profile/entries` | write | `{entries: ProfileEntryInput[]}` (1 to 200) | `{entries: ProfileEntry[], skipped: {key, reason}[]}` |
| `profile.delete` | `DELETE /profile/entries/{id}` | write, destructive hint | `{id}` | none |
| `profile.review` | `POST /profile/review` | write, `attendedOnly` | `{ids: number[]}` | `{entries: ProfileEntry[]}` |
| `profile.exportYaml` | `GET /profile/yaml` | read | none | `{text}` |
| `profile.importYaml` | `POST /profile/yaml` | write | `{text}` | `{entries: ProfileEntry[], skipped: {key, reason}[]}` |
| `submissions.suggestions` | `GET /submissions/{id}/suggestions` | read | `{id}` | `{suggestions: Suggestion[]}` |

`ProfileEntry`: `{id, key, section, label, type, position, value (flat shape or null), valueText (the one-line text form, or null), origin, originNote, sourceSubmissionId, reviewed: boolean, reviewedAt, createdAt, updatedAt}`.

`ProfileEntryInput`: `{key, label?, type?, position?, value? (flat shape or null), originNote?, sourceSubmissionId?, overwrite?}`.

`Suggestion`: `{fieldId, fieldLabel, entryId, entryKey, entryLabel, valueText, matchedBy: "key" | "label"}`. One per field at most (a key match wins over a label match; among label matches the lowest position). Only fields with no value, only reviewed entries that have a value and whose value can be copied into the field (rules below).

`submissions.setFields` change: a field item may carry `fromProfile: "<key>"` instead of `value` (both together is `BAD_REQUEST`). The router reads the entry and copies its value:

- Entry missing, unreviewed or without a value: the field is skipped with the reason.
- Same type: copy as is. For `choice` and `multi_choice` each text must equal one of the field's options ignoring case, else skipped with `no matching option`.
- Field is `text` or `long_text` and the entry is another type: copy the entry's `valueText`.
- Any other pair: skipped, `type mismatch`.
- On copy: the field's `profile_key` is set to the key, `origin_note` to `profile: <key>` unless the item gives its own. The value's origin is the caller's, and the S40 protection applies as for any other value.
- A field item may also carry `profileKey` alone (string or null) to record or clear the link without copying.

The submission's field output gains `profileKey`. `submissions.text` is unchanged.

The `submissions` package does not import `profile`: the router resolves `fromProfile` into a plain value and passes it down.

## Page

- New tab **Profile**: entries grouped by section, each with its label, key, value, origin note and a "not reviewed" mark. Add, edit, delete. "Review" on one entry and "Review all" for the unreviewed ones. "Export YAML" (shows the text with a copy button) and "Import YAML" (a text box).
- Submission detail: above the fields, the suggestions as a list with "Use" per row and "Use all"; each calls `setFields` with `fromProfile`. Each field with a value has "Save to profile" (asks for a key, proposes `answers.<slug of the label>`), which calls `profile.set` with `sourceSubmissionId`. A field filled from the store shows its key.

No automated page tests (S38).

## MCP and chat instructions

Add to both prompts: read `profile_list` before filling a form; fill with `fromProfile` when an entry fits; a new answer worth keeping is saved with `profile_set` and stays unreviewed until the user reviews it on the Profile page, so tell them; never pass `overwrite` unless they asked for that change.

## Migrations

- Renumbered after the merge with main's Sources work (migrations 0010 to 0013 are main's): SM2's part is in `0014_profile_cv_mail.sql` (generated, together with SM3 and SM5): the two profile tables and `submission_fields.profile_key`.
- `0015_profile_cv_mail_keys.sql` (hand-written, together with SM3 and SM5): `profile_entries.source_submission_id` references `submissions(id) ON DELETE SET NULL`.

## Files

Create: `packages/profile/{package.json,tsconfig.json,src/{tables,values,store,yaml,match,index}.ts}` with tests beside each; `apps/api/src/router/profile.ts` and its test; `apps/web/src/pages/Profile.tsx`; `docs/profile-starter.yaml` (the fifteen modules from the plan as empty entries, no personal values).

Modify: `packages/store/{drizzle.config.ts,src/migrate.ts,src/migrate.test.ts}` and the generated migration files; `packages/submissions/src/{tables,store,index}.ts` and tests (`profile_key`); `packages/contract/src/{schemas,index,contract.test}.ts`; `apps/api/src/router/{index,submissions}.ts` and tests, `apps/api/src/{test-db,mcp,chat}.ts`, `apps/api/package.json`; `apps/cli` only if a test lists operations; `apps/web/src/{route.ts,App.tsx,styles.css,pages/SubmissionDetail.tsx}`; both Dockerfiles; `README.md`, `docs/README.md`, `AGENTS.md` status, the plan's "built" section.

## Phases

1. Package `profile`: tables, values, store, YAML, matching, with tests. Migrations 0010 and 0011, the read-only exclusions and `migrate.test.ts`.
2. Contract and router for `profile.*`, with API tests (including: MCP caller creates unreviewed; MCP caller cannot overwrite a reviewed entry without `overwrite`; `profile.review` refused from MCP; YAML export then import gives the same entries).
3. `submissions`: `profile_key`, `fromProfile` in `setFields`, `submissions.suggestions`, with tests for every copy rule above.
4. Page, prompts, Dockerfiles, documents.

After each phase: `bun run typecheck`, `bun run lint`, `bun run test` with `TEST_DATABASE_URL` set to the throwaway server.
