---
title: Cover letter (SM9) build plan
date: 2026-11-30
description: Build steps and checks for the cover letter: one text per submission, its own tab with a live editor and downloads, MCP operations, the cover-letter agent, and the letter counted as a field like the CV.
tags: [submission-manager, sm9, cover-letter]
---

# Cover letter (SM9): build plan

Spec: `docs/designs/submission-manager-sm9.md` (S62 to S65 agreed, S66 proposed). Work in a worktree `.worktrees/cover-letter`, branch `cover-letter`, off `main`. Each task ends green on `bun run typecheck`, `bun run lint` and `bun run test`.

## Done means

1. Migration 0026 applies on a copy of the real database (dump first) and on the real one; `\d submissions` shows both columns and the check.
2. API tests: set, read (on `submissions.get`), replace, delete; whitespace-only and 20 001 characters refused; editing the letter after `requestApproval` drops the approval; `valuesFingerprint` changes with the letter.
3. MCP lists `submissions_setCoverLetter` and `submissions_deleteCoverLetter` (destructive hint); chat has them; `submissions.text` prints the letter under `COVER LETTER`.
4. Plan tests (`packages/apply`): an empty text field labelled "Cover letter" gets the letter; an empty file field gets `{ kind: "letter" }`; a field with its own value is untouched; no letter means unfilled with a reason. The Playwright test form gets a letter text box and a letter file field and both are filled.
5. The tab: a screenshot of `#submission/<id>/cover` with text in the editor and the preview matching; reload keeps the tab; Download PDF and Download text produce files; leaving with unsaved text asks.
6. The field view: a cover-letter field on the submission page shows "from the cover letter" and links to the tab (screenshot).
7. Agents: `cover-letter.yaml` loads; a mock-model test of `field-filler` on a form with a cover-letter field calls `agent_cover-letter`, not `agent_answer-writer`, and leaves the field empty.
8. A fresh-session review of the diff, findings fixed.

## Tasks

| # | Task | Owner | Check |
| --- | --- | --- | --- |
| 1 | Migration 0026, contract `coverLetter`/`coverLetterUpdatedAt` on `Submission`, `COVER_LETTER_LABEL` in contract | Sonnet | 1, typecheck |
| 2 | `packages/submissions`: store read/write, `updateSubmission` stamps the time and calls `leaveApproval`, fingerprint, `renderText` | Sonnet | 2 (package part), 3 (text) |
| 3 | Operations `setCoverLetter`, `deleteCoverLetter`, `coverLetterHtml` (one HTML render, A4 print CSS) through API, MCP, chat, CLI | Sonnet | 2, 3 |
| 4 | `packages/apply`: label rule, `PlanFile { kind: "letter" }`, `DriverDeps.coverLetterHtml`, worker activity renders it, Playwright prints and uploads | Opus | 4 |
| 5 | Web: tab bar on the submission page, `SubmissionCover.tsx` (textarea, Cmd-S, unsaved guard, debounced iframe preview, Copy, Download text, Download PDF, Delete), header line, Apply panel line, read-only letter on the approval screen | Sonnet | 5, then `bun run build` in `apps/web` |
| 6 | Field view: "from the cover letter" on matching empty fields, in `SubmissionDetail` and `SubmissionForm` | Sonnet | 6 |
| 7 | `agents/cover-letter.yaml`, `field-filler.yaml` step 4 change | Opus | 7 |
| 8 | Review, fix, update AGENTS.md status and the SM9 row, merge into `main`, migrate | lead | 8, 1 |

Order: 1 → 2 → 3, then 4, 5–6 and 7 in parallel, then 8. Tasks 1 to 3 touch the same files, so one agent does them in sequence.

## Not in scope

Letter library or versions, a review gate of its own, emailing the letter, server-side PDF. Running `cover-letter` with a real model waits for `ANTHROPIC_API_KEY`.
