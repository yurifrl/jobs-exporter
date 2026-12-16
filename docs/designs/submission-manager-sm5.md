# Submission manager, fifth version (SM5): pipeline view, email, calendar

Status: design, written 2026-11-22. Builds on SM1 to SM3 and follows their conventions. Decisions: S11, S16, S43, D16, D17 in `.agents/plans/SUBMISSION-MANAGER.md`. (SM5 is built before SM4's submit part, which waits for a decision; nothing here depends on it.)

## What it adds

1. **Pipeline view**: where every submission stands, how many move from one stage to the next, how long they sit, and replies per CV version.
2. **Email**: find the Gmail threads of a submission, link them after the user or the AI picks them, read a linked thread, write drafts, and send a draft after the user clicks Send on the page (S43).
3. **Calendar**: upcoming Google Calendar events that belong to active submissions, read-only.

Email and calendar go through the Google Workspace CLI `gws`, already installed and logged in on this machine.

## Choices made by the design's author

- **Nothing watches the mailbox.** Mail is searched when someone asks, for one submission at a time.
- **An AI cannot search the mailbox or link a thread.** `mail.search` and `mail.link` are `attendedOnly` (the page and the CLI), like `mail.send`: they are not MCP, chat or agent tools, and an agent file that names them is invalid. (An earlier version let an AI run the search the app builds from the company name and people's addresses, and link what it found; both inputs are writable by an AI, so that was a free search of the mailbox in two or three calls, and it was removed after review.) The AI asks the user to link the threads on the submission's page.
- **An AI reads only linked threads.** `mail.readThread` and `mail.listThreads` stay open to an AI; `mail.readThread` takes a link row's id, not a Gmail thread id.
- **Each link records who made it.** Links are made by the page or the CLI, so `linked_by` is `yuri` for new links; rows made by an AI before the change keep `ai`, and the page shows them with a mark and an unlink button (`mail.unlink` stays open to an AI).
- **Drafts live in the app's database, not in Gmail**, until sent. Sending is `attendedOnly`.
- **Message bodies are not stored.** A link row keeps the subject, the people, the dates and Gmail's snippet. Bodies are fetched live when read.
- **The calendar is read-only**, and nothing is stored.
- **A switch per feature** (S14): `MAIL_ENABLED` and `CALENDAR_ENABLED` in the settings, both off by default and off in Compose (the containers have no `gws`). With a switch off its operations answer `PRECONDITION_FAILED` with "mail is turned off"; the page hides the panels.

## Pipeline view

No new table. One operation over `submissions`, `submission_stages` and the CV link.

`submissions.pipeline`, `GET /submissions/pipeline`, read, no input. Output:

- `stages`: for each of the seven stages, `{stage, current` (submissions whose newest stage it is)`, reached` (submissions that ever entered it)`, medianDays` (median time from entering it to entering the next row, over submissions that left it; null when none)`}`.
- `conversion`: `{applied, replied` (ever entered screening, interviewing or offer)`, interviewed` (ever interviewing or offer)`, offers, rejected, withdrawn}` over submissions that ever entered `applied`.
- `byCv`: for each CV version attached to at least one submission, `{versionId, versionName, submissions, applied, replied, interviewed, offers}`; plus one row with `versionId: null` for submissions with no version.
- `stale`: submissions whose newest stage is `applied` or `screening` and older than 14 days, `{id, title, company, stage, days}`, oldest first, at most 50.

The functions live in `packages/submissions` (pure aggregation over rows it reads) and get the version names from the router, which asks `packages/cv`.

Page: a **Pipeline** panel at the top of the Submissions view: the seven stages as a row of counts, the conversion line, the per-CV table and the stale list with links.

## Package `packages/mail` (`@exporter/mail`)

Imports no other `@exporter/*` package. It offers Gmail and Calendar access through `gws`, and the tables for links and drafts.

### `gws.ts`

One function `runGws(args: string[], {timeoutMs}): Promise<unknown>` that spawns `gws` with an argument array (never through a shell), asks for JSON output, parses it, and throws a typed error with the exit code and the first line of stderr. The binary's path comes from a setting `GWS_PATH` (default `gws`). All other functions take `run` as an argument so tests pass a fake; no test calls the real `gws`.

- `searchThreads(run, query, limit)` → `{gmailThreadId, subject, from, to, lastMessageAt, snippet, messageCount}[]`
- `readThread(run, gmailThreadId)` → `{subject, messages: {id, from, to, cc, date, text}[]}`; `text` is the plain-text part, or the HTML part with tags stripped; attachments are named, never downloaded.
- `sendMessage(run, {to, cc, subject, body, replyToThreadId?, replyToMessageId?})` → `{gmailMessageId, gmailThreadId}`
- `listEvents(run, {from, to})` → `{id, title, start, end, attendees, link, location}[]`

The exact `gws` arguments and the JSON they return must be confirmed against `gws <command> --help` and one real read with a limit of 1, printing only the key names, never content.

### Tables

`submission_threads`: `id`; `submission_id` (plain integer; foreign key cascade in the hand-written migration); `gmail_thread_id` (text); `subject`; `participants` (text, comma-separated addresses); `last_message_at`; `snippet`; `linked_by` (`yuri` or `ai`); `created_at`. Unique on (`submission_id`, `gmail_thread_id`).

`mail_drafts`: `id`; `submission_id` (as above, cascade); `thread_id` (references `submission_threads`, set null on delete; null = a new conversation); `to_addresses`, `cc_addresses` (text, comma-separated); `subject`; `body` (plain text); `origin` (`yuri` or `ai`: who last wrote it); `status` (`draft`, `sending` or `sent`); `gmail_message_id` (null until sent, and null when the user settled a send by hand); `sent_at`; `created_at`, `updated_at`.

Both tables go wholly into `READONLY_EXCLUDED`.

A sent draft cannot be changed or sent again, and neither can one in the state `sending` (below). A draft's recipients must each look like an address; sending with no recipient is refused. Migration 0019 widens the status check to the three values and relaxes the sent check to `status = 'sent'` exactly when `sent_at` is set, because a send settled by hand has no Gmail ID.

## Operations

| Operation | Route | Effect | Input | Output |
| --- | --- | --- | --- | --- |
| `submissions.pipeline` | `GET /submissions/pipeline` | read | none | above |
| `mail.search` | `POST /submissions/{id}/mail/search` | read (POST because it calls out), `attendedOnly` | `{id, query?, limit?` (default 10, max 25)`}` | `{query, threads: FoundThread[]}`; each carries `linked: boolean` |
| `mail.link` | `POST /submissions/{id}/threads` | write, `attendedOnly` | `{id, gmailThreadId}` | `LinkedThread` |
| `mail.unlink` | `DELETE /submissions/{id}/threads/{threadId}` | write | `{id, threadId}` | none |
| `mail.listThreads` | `GET /submissions/{id}/threads` | read | `{id}` | `{threads: LinkedThread[]}` |
| `mail.readThread` | `POST /submissions/{id}/threads/{threadId}/read` | read | `{id, threadId}` | `{subject, messages[]}`; also refreshes the row's subject, snippet and date |
| `mail.setDraft` | `POST /submissions/{id}/drafts` | write | `{id, draftId?, threadId?, to?: string[], cc?: string[], subject?, body?}`; without `draftId` it creates | `MailDraft` |
| `mail.listDrafts` | `GET /submissions/{id}/drafts` | read | `{id}` | `{drafts: MailDraft[]}` |
| `mail.deleteDraft` | `DELETE /submissions/{id}/drafts/{draftId}` | write | `{id, draftId}`; an AI caller is refused (CONFLICT, reason `yuri_draft`) when the draft's origin is `yuri` | none |
| `mail.send` | `POST /submissions/{id}/drafts/{draftId}/send` | write, `attendedOnly` | `{id, draftId}` | `MailDraft` |
| `mail.resolveDraft` | `POST /submissions/{id}/drafts/{draftId}/resolve` | write, `attendedOnly` | `{id, draftId, outcome: "sent" \| "draft"}` | `MailDraft` |
| `calendar.upcoming` | `GET /calendar/upcoming` | read | `{days?` (default 30, max 90)`}` | `{events: CalendarEvent[]}` |

The default search query is built in the router: the company name in quotes, `OR` each person's email address from the company record when they have one, limited to the last 180 days. Only the page and the CLI reach it.

An AI changing a draft the user wrote follows S40: refused unless `overwrite: true` is passed, and the draft's origin becomes `ai`.

`mail.send` replies in the linked thread when the draft has one, else starts a new conversation. It goes in three steps, and no transaction is open while Gmail is called: (1) in a short transaction that locks the draft's row, `status` becomes `sending` (a second click finds `sending` and is refused); (2) `gws` sends; (3) on success `status` `sent`, `gmail_message_id`, `sent_at`, and the thread is linked if it was not. On a clean failure (`gws` exited with an error, or never started) the draft goes back to `draft` and the error is returned. On an unknown outcome (the 30 second timeout, output that was lost or not JSON, an answer without a message ID: `GwsError.maybeSent`) the draft stays `sending` and the error says to check Gmail. A `sending` draft cannot be sent, changed or deleted until the user settles it with `mail.resolveDraft` after looking in Gmail: `sent` records it as sent now (no Gmail ID, the thread is not linked), `draft` makes it a draft again. A failure while reading the thread to reply in happens before anything is sent and counts as a clean failure.

`calendar.upcoming` lists the calendar's events for the window and keeps those whose title, location or attendee addresses contain the company name as a whole word or words, any case, accents ignored (so "Box" matches "Box planning" and not "inbox"; a name whose key is shorter than 3 characters is never matched), or a person's address, of a submission whose newest stage is not `rejected` or `withdrawn`. Each event carries `{submissionId, title, company}` of its match.

The company record's people need an email address for the default query: `company_people` gains `email` (text, null), exposed in `companies.addPerson` and `updatePerson` and on the Company page.

## Page

- Submission detail gains a **Mail** panel: "Find mail" (shows the query, editable, and the found threads with "Link"); the linked threads with who linked them, "Read" (opens the messages) and "Unlink"; drafts with an editor (to, cc, subject, body), "Save", "Delete" and **Send**, which asks "Send this message to …?" once before calling `mail.send`. A draft written by an AI is marked. A draft left `sending` shows what happened and two buttons, "It was sent" and "It was not sent" (`mail.resolveDraft`), and nothing else.
- Submissions view: the Pipeline panel, and under it "Upcoming" from `calendar.upcoming`.

## MCP and chat instructions

Add: you cannot search the mailbox or link threads, so ask the user to link the threads on the submission's page; read the linked ones with `mail_listThreads` and `mail_readThread`; write replies with `mail_setDraft` and give the user the submission's page link to review and send; you cannot send. You cannot delete a draft the user wrote.

## Migrations

Generated: the two tables and `company_people.email`. Hand-written: the two `submission_id` foreign keys.

## Phases

1. Pipeline aggregation in `packages/submissions` with tests, the operation, the panel.
2. Package `mail`: `gws.ts` with a fake runner in tests, tables, store; migrations, exclusions; `company_people.email`.
3. Contract and router for `mail.*` and `calendar.upcoming`, with API tests using the fake runner (including: `mail.search`, `mail.link`, `mail.send` and `mail.resolveDraft` refused from MCP, chat and agents and absent from the MCP tool list; an AI cannot delete a draft the user wrote; a send that timed out leaves the draft `sending`; a sent draft cannot change; the switch off).
4. Page, prompts, settings (`MAIL_ENABLED`, `CALENDAR_ENABLED`, `GWS_PATH` in the settings module and `.env.example` if one exists), documents.

After each phase: `bun run typecheck`, `bun run lint`, `bun run test` with `TEST_DATABASE_URL` set to the throwaway server.
