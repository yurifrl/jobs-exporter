# Study section, phase ST3: the update skill and what it needs

Status: built on 2026-12-03 on the `study-st3` branch, from the approved plan `.agents/plans/2026-12-02_study-section.md` (Part 2, L2, L4, L10, L12, L13, L14, L17 to L28) and on top of ST2 (`docs/designs/study-st2.md`). Not merged. No migration. The skill has not run: the first real run is the user's, and it is ST3's acceptance (the ST3 row of "Phases").

## A. `pages.read` (L13)

| | |
|---|---|
| Operation | `pages.read`, effect `read`, `POST /api/pages/read` (POST because it calls out, like `submissions.readForm`) |
| Who | Open to the page, the CLI, MCP, chat and agents |
| Input | `{ url }` (1 to 2,048 characters) |
| Output | `{ url, finalUrl, title, status, text, truncated, length }`: the page as markdown, cut at 60,000 characters (`truncated: true`, `length` is the whole length) |
| Errors (`data.reason`) | `BAD_REQUEST` `page_refused`: LinkedIn (`linkedin.com`, `lnkd.in`, any subdomain, any number of trailing dots), not http or https, credentials in the address, a non-public host (an IP address, `localhost`, a name with no dot or an empty label, `.local`, `.internal`), or a page Firecrawl followed to LinkedIn or to a non-public host. `PRECONDITION_FAILED` `firecrawl_not_configured`: no `FIRECRAWL_URL`. `BAD_GATEWAY` `page_status`: the page answered an error status (skip it). `BAD_GATEWAY` `firecrawl_failed`: Firecrawl down or answering in another shape, or the access rule refusing the call (a `FIRECRAWL_URL` outside its allowed hosts) |

Where it lives (the smallest sound placement): the Firecrawl call that the `html` form reader made inline moved to `packages/forms/src/firecrawl.ts` (`scrape(url, formats, deps)`), shared by the reader (`["rawHtml"]`) and the new `readPage` in `packages/forms/src/pages.ts` (`["markdown"]`). The handler is `apps/api/src/router/pages.ts` and uses the same `forms` deps as `submissions.readForm`: `formsHttp`, which sends the request through `firecrawlFetch` (the access rule in `packages/sources/src/http.ts`), so a LinkedIn or non-public address is refused twice, once before any request and once by the access rule. No new package and no new import edge; `FormReadError` gains the kinds `refused` and `page_status`. The review found that a LinkedIn host with two or more trailing dots (`www.linkedin.com..`) passed `isLinkedIn`, `isLinkedInHost` and the study sources' check, which stripped one dot; all three now strip every trailing dot, and a host with an empty label is non-public. The name `forms` now also covers reading a page; a `pages` package was not worth a second copy of the client.

Tests: `packages/forms/src/pages.test.ts` (a fake `http`) and `apps/api/src/router/pages.test.ts` (a fake network under the real `formsHttp`): every refusal makes no request, the cap, the redirect to LinkedIn, not configured, Firecrawl down, and a Firecrawl setting outside its allowed hosts.

## B. Linking a stored posting to a submission (L17)

Chosen shape: a read operation to find the posting, and `postingId` on `submissions.update`. `postings.get` needed no change.

- **`postings.findByUrl`** (`read`, `GET /api/postings/by-url?url=`, open to every caller). It looks in `raw_postings`, not the `postings` view, so it finds postings no enabled filter matches (the four Acme Bank roles). A row matches when the address names the same Greenhouse, Lever or Ashby job (`atsJobOf` from the merge code: `job-boards.greenhouse.io/<board>/jobs/<id>`, `?gh_jid=`, Lever and Ashby UUIDs; matched against `source_posting_id`), or when its page or apply address is the same page (`pageKey`: either scheme, host in lower case, no fragment, no trailing slash, no tracking parameters such as `utm_*`, other parameters sorted). Each match has `id, source, title, company, url, applyUrl, matchedBy ("ats" | "url"), matchesFilter, expired, submissionIds`; at most 20, ATS matches first. SQL narrows to at most 1,000 candidates by the bare address in lower case; the exact comparison then picks, so many jobs on one path do not hide the one asked for. Not matched: another source's row (Himalayas, say) whose apply link points at the ATS job; it shares the ATS row's job anyway (exact-link merging), and the ATS row is found. The matching is `findByLink` in `packages/postings/src/find.ts`; the handler adds `matchesFilter` from the view and `submissionIds` from `submissions`.
- **`submissions.update` takes `postingId`** (a number, or null to unlink). The handler accepts any stored row that has not expired (`NOT_FOUND` for an unknown one, `BAD_REQUEST` for an expired one, whose description is gone). `updateSubmission` in `packages/submissions` writes it with the other columns.
- **Reading the description:** `postings.get` already returns a raw row that a submission points at when no filter matches it (D72), so once linked the skill reads it there.
- **It never expires:** the retention sweep's `canExpire` is "no submission points at the row", so linking protects the posting; a test links one by `submissions.update`, sweeps, unlinks and sweeps again.

Tests: `packages/postings/src/find.test.ts` (matching against Postgres), `packages/submissions/src/store.test.ts` (set and clear), and "linking a stored posting to a submission (L17)" in `apps/api/src/router/retention.test.ts`.

## C. The YouTube transcript reader (L12)

Removed 2026-12-03 (L29, L34): `study.transcript` reads FOSDEM's subtitles instead; `deploy/docker/yt-dlp/` and the tasks are deleted.

`task study:transcript -- <video id or url>` runs `deploy/docker/yt-dlp/` (`python:3.13-alpine`, `yt-dlp==2026.11.23` pinned, 28 MB, non-root) with `--skip-download --write-subs --write-auto-subs --sub-langs "en.*,en" --sub-format vtt --no-playlist`: subtitles only, never the video. `transcript.py` prefers a manual English track, removes the repeated lines of auto captions and prints `# <title> (<id>), <duration>` then `[mm:ss] text` lines. Exit 2 for an argument that is not a YouTube video, 3 for no English transcript, 4 for any other yt-dlp failure (through `task` every failure shows as 201 with task's own line; `docker run` gives the exact code). `task study:transcript:build` builds the image when it is missing or its files changed. `AGENTS.md` records the fetch under Rules.

Proved once on 2026-12-03 against a public talk (Google I/O 2012, "Go Concurrency Patterns", `f6kdp27TYZs`): 2,178 lines, starting `[00:04] ROB PIKE: Hi, everyone.`

## E. `StudyRef` in the chat (L19)

- `StudyRef` is a leaf in the chat catalog (`packages/blocks/src/catalog.ts`): `{ topic, block?, card? }`, never both `block` and `card` (`study_ref_both`, a rule in `check`). It carries no study text.
- `render_ui` (`apps/api/src/ui.ts`) takes a resolver and refuses, after the document check, any `StudyRef` that names nothing stored (`study_ref_unresolved`); with no resolver every `StudyRef` is refused. The chat's resolver (`studyRefResolver` in `apps/api/src/chat.ts`) goes through `study.getPage` (a page; a block key on it other than the root) and `study.listCards` (a live card of that topic), called as the chat.
- The web app draws it (`apps/web/src/Blocks.tsx`) as a compact link to `#study/topic/<slug>` naming the block or card; the item itself is drawn on the topic page. Drawing the item inline, read-only, is left for later.

Tests: `packages/blocks/src/check.test.ts`, `apps/api/src/ui.test.ts`, "a StudyRef in the chat resolves only to a stored page, block or live card" in `apps/api/src/router/study.test.ts`, and `apps/web/src/Blocks.test.tsx`.

## D. The skill

`.agents/skills/study-update/SKILL.md` with `sources.md`, `writing.md` and `demand.md`. It follows "What a run does", adapted to what was built:

- There is no `study.listDebriefs` yet (ST6), so a run reads submissions, progress, flags, topics, sources, and the calendar and mail when they answer.
- The fresh-agent fact check runs on the drafts **before** they are sent, not after: an AI caller cannot delete a card, only retire it, and a retired card still counts toward the day's 20.
- A "run" is the day's caps per AI caller (L24): 3 new pages, 20 new cards.

## Not done

- The run by hand that ST3's acceptance asks for (three pages for the topics with the highest demand, a planted wrong fact dropped, a submission with no posting named, the Inbox report). It needs Firecrawl Local running (`task firecrawl`, `FIRECRAWL_URL` set in the API), ST3 merged and the API restarted so MCP offers `pages_read` and `postings_findByUrl`, and Claude Code connected to the exporter MCP server.
- Drawing a `StudyRef`'s item inline in the chat.
