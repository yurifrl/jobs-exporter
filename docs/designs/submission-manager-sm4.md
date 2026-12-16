# Submission manager, fourth version (SM4): reading a form's fields

Status: design, written 2026-11-22. Decisions: S5, S6, S7, S23, S41, S42 in `.agents/plans/SUBMISSION-MANAGER.md`. This is the reading half of SM4. The submitting half (S4, S20, S27) is not designed: Firecrawl Local cannot click or type, and what to do about that is asked of the user and not answered.

## What it adds

One operation that reads the application form behind a submission's link and answers with the fields it asks for. Nothing is saved by reading: the page shows the proposed fields and the user adds them with a click; an AI adds them with `submissions.setFields`.

Three readers, one file each (S6):

- **`greenhouse`**: Greenhouse publishes a job's questions without a key. No browser, no AI.
- **`html`**: any other public page. Firecrawl Local (S41, S42) loads the page and returns its HTML; the reader finds the form controls in it.
- **`linkedin`**: never fetches. It answers "link only": the user opens the page themself (S7, S23). The rule's exception lets an agent read a LinkedIn apply page in a browser, but that page needs a login and Firecrawl Local has no logged-in session, so there is nothing to read.

## Choices made by the design's author

- **Reading proposes, it does not write.** Consistent with "the app drafts; the user approves".
- **The reader is chosen by the link**, first match wins: `linkedin`, `greenhouse`, then `html`.
- **A form behind a login or a captcha** comes back from `html` with no fields; the answer says so and tells the user to add the fields by hand or paste them to the AI.
- **Firecrawl's address is a setting** (`FIRECRAWL_URL`, with `FIRECRAWL_TOKEN`). Unset: the `html` reader answers `PRECONDITION_FAILED` "Firecrawl is not configured"; `greenhouse` still works.
- **Which addresses are read.** The link may be set by an AI caller, so it is checked. `firecrawlFetch` (the access rule, `packages/sources/src/http.ts`) refuses a page that is not http or https, is LinkedIn or `lnkd.in` (any subdomain), or whose host is an IP address (v4 or v6), `localhost` in any spelling (a trailing dot, a subdomain), a name with no dot (a service of the compose network such as `api` or `postgres`), or ends in `.local` or `.internal`. The `html` reader applies the same rule before it sends anything (copied in `packages/forms`, packages do not import each other), and `submissions.requestApproval`, `preview` and `submit` refuse such a link too.
- **A redirect is not trusted.** Firecrawl Local follows redirects by itself, so the reader reads `data.metadata.url` (the address it ended on; `metadata.sourceURL` is the one it was asked for) from every answer. If that is LinkedIn the page is thrown away unread and the answer is "link only" with a note; if it is an address of this machine or its network the page is thrown away and the read fails. As a second layer the firecrawl container cannot resolve LinkedIn's names: `extra_hosts` in `compose.yaml` maps seven names to `0.0.0.0`, and because Apple's container runtime on this Mac ignores `extra_hosts`, the image's entrypoint (`deploy/docker/firecrawl-local/entrypoint.sh`) adds the same lines to `/etc/hosts` as root and then drops to the unprivileged user. Names outside the list (other LinkedIn hosts, other short-link domains) are still stopped only by the check on `data.metadata.url`, after the request was made.
- **When Firecrawl answers a status that is not ok**, the reader keeps the service's own `error` text in its message (a short plain body when it is not JSON).
- **No caching and no storage** of the page.

## Package `packages/forms` (`@exporter/forms`)

Imports no other `@exporter/*` package. It makes no HTTP connection itself: each reader receives an `http` function as an argument (S6), which the API passes in from the one place the repository allows connections.

```ts
type ProposedField = {
  label: string;
  type: FieldType;        // the nine SM1 types, declared again here
  required: boolean;
  hint: string | null;
  options: string[];      // for choice and multi_choice
};
type FormRead = {
  reader: "greenhouse" | "html" | "linkedin";
  mode: "api" | "browser" | "link_only";
  fields: ProposedField[];
  note: string | null;    // why there are no fields, or what was skipped
};
type FormReader = {
  name: FormRead["reader"];
  matches(url: URL): boolean;
  read(url: URL, deps: ReaderDeps): Promise<FormRead>;
};
```

`readers.ts` lists the three in order and exports `readForm(url, deps)`.

### `greenhouse.ts`

- Matches `boards.greenhouse.io/<board>/jobs/<id>`, `job-boards.greenhouse.io/<board>/jobs/<id>`, the `embed/job_app?for=<board>&token=<id>` form, and any link carrying `gh_jid=<id>` when the board is known from the path. A link it cannot parse falls through to `html`.
- Calls `https://boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true`.
- Maps `questions[]` (and `location_questions`, `demographic_questions.questions` when present): `input_text` → text; `textarea` → long text; `input_file` → file; `multi_value_single_select` → choice, or yes/no when its two values are Yes and No; `multi_value_multi_select` → multiple choice; `input_hidden` skipped. A question with a file field and a textarea field (resume or cover letter "attach or paste") becomes one file field. `required` and `description` (tags stripped) carry over. Compliance and demographic questions are marked in the hint as optional self-identification.
- A 404 answers with no fields and the note "this job is no longer published on Greenhouse".

### `html.ts`

- Posts to `<FIRECRAWL_URL>/v2/scrape` with `{url, formats: ["rawHtml"], waitFor: 3000}` and the bearer token, then parses the HTML with a parser library.
- Takes the `form` with the most visible controls (or the whole document when the page has controls and no `form`). Skips hidden inputs, buttons, submit and reset, password fields, anything with `display:none`/`hidden`/`aria-hidden`, and names that look like tokens or honeypots (`csrf`, `token`, `captcha`, `honeypot`, `_gotcha`).
- Label, in order: `label[for]`, a wrapping `label`, `aria-labelledby`, `aria-label`, the legend of the nearest `fieldset` (for radio and checkbox groups), `placeholder`, the `name` made readable. A trailing `*` is removed and marks the field required.
- Type: `text`, `email`, `tel`, `number`, `search` → text; `url` → link; `date` → date; `textarea` → long text; `select` → choice (`multiple` → multiple choice; the empty first option is dropped); radio group → choice, or yes/no when its options are Yes and No; checkbox group → multiple choice; one checkbox → yes/no; `file` → file.
- Required: the attribute, `aria-required="true"`, or the `*`.
- Hint: `aria-describedby` text, or the `accept` list for a file.
- No controls found: no fields, with a note that names the likely reason (a login form was found; an iframe from a known applicant system was found, with its address so the user can paste that link instead; a captcha was found; or nothing).

### `linkedin.ts`

Matches `linkedin.com` and its subdomains. Returns `mode: "link_only"`, no fields, and the note. It never calls `http`.

## Operation

`submissions.readForm`, `POST /submissions/{id}/form/read`, effect read (POST because it calls out), input `{id, url?}` (default: the submission's form link; neither set is `BAD_REQUEST`), output `FormRead` plus `url` and, per field, `exists: boolean` (a field with the same normalised label is already on the submission).

Open to the page, the CLI, MCP, chat and agents. It reads one page per call.

## Page

Submission detail gains "Read the form" beside the form link. The result lists the proposed fields (label, type, required, options) with a tick each, those that already exist greyed out, and "Add ticked fields", which calls `setFields`. A read with no fields shows the note.

## MCP, chat and agents

Prompts: read a form with `submissions_readForm`, then add the fields with `submissions_setFields`; never open a form in a browser tool. New agent file `form-reader`: reads the form, adds the missing fields, then calls `field-filler`.

## Settings and Compose

`FIRECRAWL_URL` and `FIRECRAWL_TOKEN` in the API's settings. In Compose the API gets `FIRECRAWL_URL=http://firecrawl:3002` and the same default token as the `firecrawl` service. For `task dev` the README says to start the service with `task firecrawl` and set `FIRECRAWL_URL=http://127.0.0.1:3002`.

## Phases

1. Package `forms`: the three readers with tests on hand-made fixtures (a Greenhouse answer in the documented shape; HTML pages covering every label source, every type, groups, hidden and honeypot controls, a login page, an applicant-system iframe) and a fake `http`.
2. Contract and router: `submissions.readForm` with API tests (default link, no link, LinkedIn never calls `http`, Firecrawl not configured, `exists` flags).
3. Page, prompts, the `form-reader` agent file, settings, Compose, Dockerfiles, documents.

After each phase: `bun run typecheck`, `bun run lint`, `bun run test` with `TEST_DATABASE_URL` set to the throwaway server.
