# Submission manager, fourth version (SM4): submitting

Status: design, written 2026-11-22. The submitting half of SM4; the reading half is `submission-manager-sm4.md`. Decisions: S4, S7, S15, S20, S27, S36, S41, S42 and S45 in `.agents/plans/SUBMISSION-MANAGER.md`.

## What it adds

After the user reviews a submission's values and clicks Submit on the app's page, the app opens the employer's form in a browser, fills it, presses the form's submit button, and keeps evidence of what happened. Nothing else can start it: not MCP, not chat, not an agent.

Firecrawl Local cannot click or type, so the step is done by a **browser driver** chosen by a setting (S45):

- `playwright`: a Playwright browser running in its own Docker container. The one that works today.
- `firecrawl`: the same step through Firecrawl's `actions`. Written, off, and answers "this Firecrawl cannot click or type" against Firecrawl Local. It is there for the day Firecrawl can.
- `off` (the default): there is no Submit button; the copy-and-paste page is the way to apply, as before.

## Choices made by the design's author

- **The feature is off by default** (`SUBMIT_DRIVER=off`).
- **One driver contract, one file per driver** (S6), in `packages/apply`.
- **The fill plan is computed before the browser opens**, from the submission's fields and the form's controls, by the same label rules the `html` reader uses. The driver only executes a plan; it decides nothing.
- **Nothing is submitted unless every required control of the form is matched and filled.** Otherwise the run fails before the click, with the list of what was missing.
- **A login page or a captcha fails the run** with that reason and a screenshot. The user applies by hand. Nobody takes over the browser.
- **LinkedIn is never opened** by any driver, and any redirect to it stops the run.
- **Only public pages are opened.** The form link can be written by an AI caller, so no driver opens an address that is not a public name: an IP address, `localhost` in any spelling, a name with no dot (`api`, `postgres`, `temporal`: services of the compose network) or a `.local` or `.internal` name. The plan refuses such a page and a form that posts to one; `requestApproval`, `preview` and `submit` refuse the link; both drivers refuse it before connecting and stop when the page ends on one after a redirect (the Firecrawl driver reads `metadata.url`; the Playwright driver aborts navigation to one and checks `page.url()`). A redirect hop that the browser has already requested cannot be taken back: Playwright's resolver rule stops LinkedIn's names by itself, but there is no such rule for private addresses, so that hop is detected after the request. `PlaywrightConfig.allowPrivateAddresses` is for the tests that serve a form from this machine.
- **A preview** fills the form and stops before the click. It is page-only too.
- **Evidence** (S20): the final address, the page text and two screenshots (the filled form before the click, the page after). Screenshots are files in a folder set by `EVIDENCE_DIR`; the database keeps their paths. Page text is a text column.
- **The résumé file**: when a file control is matched to a field with no file location, the label looks like a résumé or CV, and the submission has an attached CV version, the driver prints that version's HTML to a PDF in the same browser and uploads it. Any other file field needs a location on this machine that the worker can read; a missing file fails the run before the click.
- **No batch approval** (S4 allows it per provider) in this version: one submission, one click.
- **The run is a Temporal workflow** on the app's worker, so it is visible, has a timeout and is never retried after the click.

## States (S15, S36)

`submissions.apply_action` gains: `awaiting_approval`, `in_progress`, `submitted`, `failed` (beside `not_started`).

- `submissions.requestApproval` → `awaiting_approval`.
- `submissions.submit` → `in_progress`, then `submitted` or `failed`.
- A change to any field value while `awaiting_approval` leaves the state; the approval screen always shows the current values, and the click carries the fingerprint of what was shown (below).
- On `submitted` the app adds the stage row `applied` (set by `yuri`, note "submitted by the app"), unless the newest stage is already `applied` or later.
- A `failed` submission can be previewed and submitted again. A `submitted` one cannot.

## Approval tied to the values (S27)

`valuesFingerprint(submission)`: a SHA-256 over the form link, and each field's id, label, type and value parts in position order, and the attached CV revision id. `submissions.get` returns it. `submissions.submit` and the preview require it as input and refuse with `CONFLICT` "the values changed since you reviewed them" when it differs from the current one.

## Package `packages/apply` (`@exporter/apply`)

Imports no other `@exporter/*` package. It offers the plan, the driver contract and the drivers.

```ts
type PlanStep =
  | { kind: "fill"; selector: string; value: string }          // text, long text, link, date
  | { kind: "select"; selector: string; option: string }       // choice
  | { kind: "check"; selector: string; checked: boolean }      // yes/no, each multiple-choice tick
  | { kind: "choose"; selector: string }                       // one radio of a group
  | { kind: "upload"; selector: string; file: PlanFile };      // file
type Plan = {
  url: string;
  steps: PlanStep[];
  submitSelector: string;
  unmatchedRequired: string[];   // labels of required controls with no value
  unusedFields: string[];        // submission fields with a value that matched no control
};
type DriverResult = {
  outcome: "submitted" | "previewed" | "failed";
  reason: string | null;
  finalUrl: string | null;
  pageText: string | null;       // at most 20,000 characters
  before: Uint8Array | null;     // PNG
  after: Uint8Array | null;
};
type BrowserDriver = {
  name: "playwright" | "firecrawl";
  run(plan: Plan, options: { preview: boolean; timeoutMs: number }, deps: DriverDeps): Promise<DriverResult>;
};
```

- `plan.ts` (pure): `buildPlan(html, url, fields, files)`. It finds the form and its controls as `packages/forms`' `html` reader does (the parsing rules are written again here; the two packages do not import each other), gives every control a stable CSS selector (`#id`, else `[name="…"]`, else a positional path), and matches controls to fields by normalised label. Money goes into one control as the amount, or into amount and currency controls when both exist. A choice value must equal an option ignoring case. The submit control is the form's `button[type=submit]`, `input[type=submit]`, or its only button.
- `playwright.ts`: connects to `PLAYWRIGHT_WS_URL` with `playwright-core`, opens a fresh context, goes to the URL, waits for the form, executes the steps, takes the "before" screenshot, and unless `preview`, clicks submit, waits for navigation or for the form to disappear (at most 30 seconds), takes the "after" screenshot and the page text. It returns `failed` with a reason when: the address or any redirect is on LinkedIn; a step's selector is missing; the page shows a password field or a known captcha frame; the form is still there with visible validation errors after the click (the errors' text is the reason). It also has `renderPdf(html)`, used for the résumé.
- `firecrawl.ts`: turns the plan into one `/v2/scrape` request with `actions` (write, click, press, screenshot). Before sending, it asks the service's capabilities; against Firecrawl Local it returns `failed` with "this Firecrawl cannot click or type" without calling. File uploads are not expressible; a plan with an upload step fails with that reason.
- The HTML the plan is built from comes from the driver itself for `playwright` (the page's content after load), so reading and filling see the same page.

## Evidence table (in `packages/submissions`)

`submission_attempts`: `id`; `submission_id` (cascade); `kind` (`preview` or `submit`); `driver`; `outcome` (`submitted`, `previewed`, `failed`); `reason`; `final_url`; `page_text`; `before_path`, `after_path` (file paths under `EVIDENCE_DIR`, null when none); `fingerprint`; `workflow_id`; `started_at`, `finished_at`. Wholly in the read-only exclusion list.

## Operations

| Operation | Route | Effect | Input | Output |
| --- | --- | --- | --- | --- |
| `submissions.requestApproval` | `POST /submissions/{id}/approval` | write | `{id}` | `{submission, link}`; `link` is the page's approval screen for it |
| `submissions.preview` | `POST /submissions/{id}/preview` | write, `attendedOnly` | `{id, fingerprint}` | `SubmissionAttempt` (running) |
| `submissions.submit` | `POST /submissions/{id}/submit` | write, `attendedOnly` | `{id, fingerprint}` | `SubmissionAttempt` (running) |
| `submissions.listAttempts` | `GET /submissions/{id}/attempts` | read | `{id}` | `{attempts: SubmissionAttempt[]}` |
| `submissions.attemptImage` | `GET /submissions/{id}/attempts/{attemptId}/image` | read, `attendedOnly` | `{id, attemptId, which: "before" \| "after"}` | `{mime, base64}` |

`requestApproval` is open to AI callers: it is how an AI hands the decision to the user (S27). It is refused when the link is on LinkedIn (the answer says to apply by hand, S23), when the submission has no form link, and when `SUBMIT_DRIVER` is `off` (the answer gives the copy-and-paste page link instead).

`preview` and `submit` refuse: a wrong fingerprint; `SUBMIT_DRIVER` off; a LinkedIn link; a submission already `submitted`; an attempt already running. They write the attempt row and start the workflow `applyRun`, which: builds the plan (activity, through the driver), fails early on `unmatchedRequired` or a missing file, runs the driver once (activity, no retry, 3-minute timeout), writes the evidence files and the row, and sets the state and the stage.

`submissions.get` gains `applyAction`'s new values, `fingerprint` and `canSubmit: {allowed: boolean, reason: string | null}`.

## Page

- Submission detail: when the driver is on and the link is not LinkedIn, an **Apply** panel: the state; "Preview the filled form" (shows the "before" screenshot and the lists of unmatched required controls and unused fields); **Submit application**, which asks "Send this application to <company>? This cannot be undone." once; the attempts with outcome, reason, final address, the two screenshots and the page text.
- The approval screen is this panel, reached by `#submission/<id>/apply`; while `awaiting_approval` it is shown at the top with "An AI asked you to review this".
- With the driver off, or a LinkedIn link, the panel says why and points to "Copy all".

## Settings and Compose

`SUBMIT_DRIVER` (`off`, `playwright`, `firecrawl`), `PLAYWRIGHT_WS_URL`, `EVIDENCE_DIR` (default `.tmp/evidence`) for the API and the worker. Compose gains a `playwright` service: the official Playwright image at the version of `playwright-core` in the lockfile, running `playwright run-server`, published on `127.0.0.1` only, not started by default profiles; `task playwright` starts it.

## Rules text

`AGENTS.md`: the browser rule becomes "Reading a page goes through Firecrawl Local. Filling and submitting a form goes through the submission manager's submit step only (a Playwright container or Firecrawl, set by `SUBMIT_DRIVER`), started by the user's click on the page. No agent drives a browser any other way." The chat and MCP prompts: you cannot submit; when the user wants to apply through the app, call `submissions_requestApproval` and give them the link.

## Phases

1. `packages/apply`: `plan.ts` with tests on hand-made forms (every control type, money, unmatched required, unused fields, selectors), the driver contract, `firecrawl.ts` with a fake `http` (including the Local refusal).
2. `playwright.ts`, tested for real against a local test form: a small static page and a tiny local server that records what was posted, with the Playwright container (or, if the container cannot be started on this machine, a locally installed Chromium through `playwright-core`; say which). Tests that need the browser are skipped unless `PLAYWRIGHT_WS_URL` is set, as the Postgres tests do. Cover: fill and submit posts the right values; preview posts nothing; a missing selector, a password field and validation errors each fail with their reason; a PDF is produced from HTML.
3. States, fingerprint, the attempts table and migration, the workflow and activities, with tests using a fake driver (wrong fingerprint; already submitted; unmatched required stops before the driver; stage row added once; AI callers refused on `preview`, `submit` and `attemptImage`; `requestApproval` allowed and refused for LinkedIn).
4. Page, prompts, settings, Compose, `AGENTS.md`, documents.

After each phase: `bun run typecheck`, `bun run lint`, `bun run test` with `TEST_DATABASE_URL` set to the throwaway server.
