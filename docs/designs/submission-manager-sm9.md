# Submission manager, ninth version (SM9): the cover letter

Status: design, written 2026-11-26, agreed the same day from four questions (one text per submission; injected into the form both as text and as a PDF file; part of the approval fingerprint; downloaded as PDF and text). Decisions S62 to S65 in `.agents/plans/SUBMISSION-MANAGER.md`. Not built (checked 2026-11-30: no migration 0027, no `coverLetter` in any package or worktree). Amended 2026-11-30 from the user's request (S66, agreed the same day): the letter is a tab of the submission, and it counts as a field the way the CV does, so `field-filler` routes a cover-letter field to the `cover-letter` agent instead of `answer-writer`. Build steps and checks: `.agents/plans/2026-11-30_cover-letter-sm9.md`.

## Why

A submission can carry a CV but not a letter. Every application asks for one, some as a file, most as a text box. Today that text lives in the agent's head and dies with the run: there is nowhere to write it, read it back, edit it, attach it, or send it.

The letter is the CV's sibling, not a second CV system: one text per submission (S62), no library, no versions, no forks. The CV is a library with revisions because the user reuses texts across applications; a letter is written for one job.

## Why not the CV's shape

A `cover_letters` table with revisions, a snapshot on attach and a review gate would repeat SM3–SM8 for a single text that no one reuses. What the CV's design buys is reuse and history; a letter has neither. So: two columns on `submissions`, and the letter is simply part of the submission's values — which is exactly what makes it part of the fingerprint (S63) and what lets it be injected into a form field like any other value (S64).

## Data

Migration `0027_cover_letter.sql` (journal `idx: 27`, tag `0027_cover_letter`):

```sql
ALTER TABLE "submissions" ADD COLUMN "cover_letter" text;
ALTER TABLE "submissions" ADD COLUMN "cover_letter_updated_at" timestamp with time zone;
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_cover_letter_check"
  CHECK (("cover_letter" is null) = ("cover_letter_updated_at" is null));
```

- `cover_letter` null means no letter. `''` is never stored: the setter refuses text that is only whitespace, and clearing is `deleteCoverLetter`.
- `cover_letter_updated_at` is written by `updateSubmission` whenever `coverLetter` is in the changes, so no caller passes a clock. It is null exactly when the letter is null (the check enforces it).
- At most 20 000 characters, the same ceiling the driver keeps for page text.

No new package: the letter is a submission's own column, and `packages/submissions` already owns the submission, its fields, its text render and its fingerprint. `packages/cv` is a library and stays one.

## The letter as a value

- `Submission` (contract) gains `coverLetter: string | null` and `coverLetterUpdatedAt: string | null` (ISO). `submissions.get` and every other operation that returns a submission carry both, so the agent reads the letter it is about to change.
- `valuesFingerprint` (packages/submissions/src/apply.ts) covers the letter: the canonical object gains `coverLetter`. Editing the letter after approval was asked for drops the approval (`updateSubmission` calls `leaveApproval` when `coverLetter` is in the changes, as it does for `formUrl` and `cvRevisionId`), and the driver refuses an attempt whose fingerprint no longer matches — so what the user approved is exactly what is sent (S63).
- `renderText` (packages/submissions/src/text.ts) appends the letter under a `COVER LETTER` heading after `CV`, so `submissions.text` — the MCP tool an agent reads the submission with — includes it.

## Operations (`submissions` namespace)

| Operation | Route | Input | Output |
| --- | --- | --- | --- |
| `setCoverLetter` | `POST /submissions/{id}/cover-letter` | `{ id, text }` (1 to 20 000 characters, not only whitespace) | `Submission` |
| `deleteCoverLetter` | `DELETE /submissions/{id}/cover-letter` | `ById` | `Submission` |
| `coverLetterHtml` | `POST /submissions/{id}/cover-letter/html` | `{ id, text }` | `{ html }` |

- Both write operations return the whole submission: the page keeps the fresh fingerprint and the `updatedAt` in one round trip, exactly as `submissions.update` does.
- `setCoverLetter` is open to MCP and the chat: the agent writes the letter (S65). `deleteCoverLetter` too, marked destructive like the other deletes.
- `coverLetterHtml` has the `read` effect and a POST route because the text travels in the body (the same reason `submissions.readForm` is a POST). It renders the text it is given, not the stored one, so the editor previews unsaved work. It is what the page prints to PDF and what the driver renders, so both produce the same page.
- A submission with no letter answers `notFound`-free: `coverLetterHtml` renders its text (the editor's), and `deleteCoverLetter` on a submission that has none is a no-op that returns the submission.

## The page

`#submission/<id>/cover` — a sub-route of the submission, like `#submission/<id>/apply`, shown as a tab (S66): the submission page gains a tab bar, **Submission** (`#submission/<id>`) and **Cover letter** (`#submission/<id>/cover`, with a dot when written). The tab holds the editor on the left and the rendered page on the right.

- A textarea is the editor (the letter is prose; nothing to structure). Save is explicit, with a "not saved" marker and Cmd-S; leaving with unsaved text asks first. `Save` calls `setCoverLetter` and keeps the returned submission, so the fingerprint moves with it.
- The preview is an iframe of `coverLetterHtml` for the text in the editor, debounced 400 ms, so what is printed is what is stored by the same function.
- Toolbar: Save, Copy, Download text (`.txt`), Download PDF (the browser's print of the same HTML at A4 — the CV's download does the same), Delete (asks first).
- The CV line in the submission header gains a "Cover letter: written / not written" line linking to the tab, and the Apply panel shows a line for it: "Cover letter — written / not written", linking to the editor.
- The approval screen shows the letter read-only, below the fields and above the button: the user approves the letter text together with the values (S63).

## The letter as a field (S66)

The CV counts as a field: a file field labelled résumé is filled from the attached CV, and nobody types into it. The letter works the same way.

- One label test, `isCoverLetterLabel(label)` (`cover letter`, `carta de apresentação`/`carta de motivação`, `lettre de motivation`, `anschreiben`, `motivation letter`, each as a whole word), exported from `packages/contract` so the plan, the text render and the page use the same one; a label that also says url or link is a link to the letter, not the letter. `packages/apply` gains the `contract` dependency for it (proposed; today it has none).
- A field matching it with no value of its own shows, on the submission page and in the copy-and-paste view, "from the cover letter" with a link to the tab, and the letter's text (or "not written"). `submissions.text` renders that field's value as `(the cover letter, below)` and the letter under `COVER LETTER`.
- `field-filler` step 4 changes: a field matching the label is not sent to `answer-writer`; the agent calls `agent_cover-letter` once when the submission has no letter, and leaves the field empty so the letter fills it at submit. If the submission has a letter already, it does nothing (the user's text wins). Its report lists the field as "Filled: from the cover letter".
- A cover-letter field the user typed into keeps their text: the letter is used only for empty fields (S64 stands).

## Sending it

`packages/apply/src/plan.ts` learns one rule: a field whose label names a cover letter and that has no value of its own is filled from the submission's letter.

- Text and long-text fields get the letter as text (`fill`).
- File fields get the letter as a PDF: `PlanFile` gains `{ kind: "letter", name, text }` and `PlanFiles` gains `coverLetter: { name, text } | null`. The letter's text travels inside the plan, so the worker renders `coverLetterHtml` from the text the plan was made with and the driver prints it, the way `{ kind: "cv" }` works today.
- The label test: `cover letter`, `carta de apresentação`/`carta de motivação`, `lettre de motivation`, `anschreiben`, case- and space-insensitive.
- A field with its own value is never overwritten: the user's edit wins, and the driver's fingerprint covers it.
- A letter file is never uploaded when the submission has no letter: the field stays unfilled and the plan says why, exactly as an empty file field does today.
- A question that offers both ways ("attach or paste", a file input and a box under one label) gets the letter in the box, and the file input is left; the plan says so in a note, which the attempt's reason carries. The text half is a textarea or a plain text input, never a URL or a date control.
- `DriverDeps` gains `coverLetterHtml: string | null`; the apply activity renders it from the letter in the plan, and the run re-checks the approval fingerprint before the driver: a save between the plan and the run, the letter's included, stops the attempt with a named reason and sends nothing.

## The agent

`agents/cover-letter.yaml` (S65): inputs `submissionId`. It reads the submission (`submissions.get`: title, company, form fields and the CV text), the posting (`postings.get`), the personal data (`profile.list`) and writes one letter with `submissions.setCoverLetter`. Instructions: first person, the job's own words for what it asks, four paragraphs at most, no invented facts, no placeholders — the greeting and the signature included, since the text is the whole letter.

`agents/field-filler.yaml` calls it: one new step, "when the submission has no cover letter and the form asks for one, call the cover-letter agent", and `cover-letter` in its `agents:` list.

## Not in SM9

A library of letters or versions of one; a review gate of its own (the fingerprint is the gate); sending the letter by email; a template with the recipient's address block read from the form; letters written for a company rather than a submission; PDF rendering on the server (the browser and the driver both print the same HTML).
