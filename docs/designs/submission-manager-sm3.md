# Submission manager, third version (SM3): the CV

Status: design, written 2026-11-22. Builds on SM1 and SM2 and follows their conventions. Decisions: S19, S26, S30 in `.agents/plans/SUBMISSION-MANAGER.md`.

## What it adds

1. **The pool**: one big list of CV items in the database (header lines, summaries, skills, experiences and their bullets, projects and their bullets, highlights).
2. **Named versions**: a CV made by picking pool items. It holds copies, the user's edits as overrides, and items that exist only in that version.
3. **Update**: pulls the pool's current text under a version's overrides and saves the result as a new revision. Earlier revisions are kept.
4. **Frozen snapshot**: attaching a version to a submission freezes the revision that was attached.
5. **YAML** import and export in the shape of the site's `_data/cv.yml`, and import of `_data/cv_archive.yml` into the pool.
6. **Rendering** to one static HTML page that looks like the owner's published CV page, and to plain text.

## Choices made by the design's author

- **One items table for every kind**, with the same five content columns (`title`, `text`, `link`, `period`, `weight`); a kind uses the ones it needs. No JSON.
- **A revision row keeps the pool's text and the override side by side** (`base_*` and `override_*`). The effective value is the override when it is not null, else the base. This is what makes Update a plain copy with new bases.
- **Edits change the newest revision in place**, unless it is frozen; then the edit first copies it into a new revision (copy on write). Only Update and that copy create revisions.
- **Update is named `cv.refreshVersion`** in the API, because `cv.updateVersion` renames a version.
- **A template is one TypeScript file** exporting `render(cv): string`, in `packages/cv/src/templates/`. The first is `site.ts`, ported by hand from the Jekyll page `pages/resume/index.html` and `_sass/_cv.scss` of the site repository. The Jekyll template is not run.
- **No protection of the user's edits against an AI** inside the CV (unlike S40): a version is cheap to copy, revisions keep history, and a frozen revision cannot change.
- **PDF** stays the browser's print, as on the site.
- Test fixtures use an invented CV in the same shape. The user's real files are imported by hand after the build, not committed.

## Package `packages/cv` (`@exporter/cv`)

Imports no other `@exporter/*` package.

### Kinds

| Kind | `title` | `text` | `link` | `period` | `weight` | Parent |
| --- | --- | --- | --- | --- | --- | --- |
| `header` | which line: `name`, `role`, `location`, `email`, `linkedin`, `github`, `languages` | the value | | | | |
| `summary` | optional label | the paragraph | | | | |
| `skill` | the skill | | | | 1 to 10 | |
| `experience` | "Role - Company" | context paragraph | | "02/2024 Present" | | |
| `project` | name | one-paragraph description | URL | | | |
| `bullet` | | the bullet | | | | an `experience` or a `project` |
| `highlight` | title | content | | | | |

### Tables

`cv_items` (the pool): `id`; `kind` (check); `parent_id` (self reference, cascade; required for `bullet`, null otherwise); `title`, `text`, `link`, `period` (text, null); `weight` (integer, null); `position` (integer, order among siblings of the same kind and parent; ties by `id`); `note` (text, null; for example why a draft was declined); `archived` (boolean, default false: kept but hidden from pickers by default); `created_at`, `updated_at`.

`cv_versions`: `id`; `name` (unique, trimmed, not blank); `submission_id` (integer, null; plain integer, foreign key `ON DELETE SET NULL` in the hand-written migration); `created_at`, `updated_at`.

`cv_revisions`: `id`; `version_id` (cascade); `number` (1, 2, ...; unique with `version_id`); `skills_title` (default "Skills"), `skills_min_weight` (default 1), `projects_title` (default "Projects"), `experience_title` (default "Professional Experience"); `frozen_at` (timestamptz, null); `note` (text, null: "created", "update from the pool", "copy of revision 2 before edit"); `created_at`.

`cv_revision_items`: `id`; `revision_id` (cascade); `item_id` (the pool item, `ON DELETE SET NULL`; null for an item that exists only in this version); `parent_id` (self reference inside the revision, cascade); `kind`; `position`; `base_title`, `base_text`, `base_link`, `base_period`, `base_weight`; `override_title`, `override_text`, `override_link`, `override_period`, `override_weight` (all null = no edit); `base_changed` (boolean, default false: set by Update when this row has an override and the pool's text changed underneath).

`submissions` gains `cv_revision_id` (integer, null; foreign key to `cv_revisions` `ON DELETE RESTRICT` in the hand-written migration).

All four tables and the new column go into `READONLY_EXCLUDED`.

### Rules

- **Create a version**: from a list of pool item ids (a bullet's parent is added when missing; picking an experience or project does not pick its bullets unless `withBullets` is true, which is the default), or as a copy of another version's newest revision (`fromVersionId`; bases and overrides are copied). Revision 1, not frozen.
- **Edit a version** (`setVersionItems`, `removeVersionItem`, section titles): applies to the newest revision. If it is frozen, first copy it to a new revision (not frozen, note "copy of revision N before edit") and apply there.
- **Override**: setting a content field writes `override_*`; sending `null` for it clears the override. For an item with no pool item, the fields are written to `base_*` directly.
- **Update** (`refreshVersion`): make a new revision; copy every row; for a row whose pool item still exists, set `base_*` from the pool now; keep overrides; set `base_changed` where the row has at least one override and any `base_*` differs from the previous revision's. Rows whose pool item is gone keep their bases. Bullets added to the pool since are not added. The output lists what changed: `{refreshed: n, changedUnderOverride: [revision item ids]}`.
- **Locking**: every transaction that edits a version (`setVersionItems`, `removeVersionItem`, `updateVersion`, `refreshVersion`) or freezes a revision (`freezeVersion`, which `attachCv` calls inside its own transaction) first takes a row lock on the version's `cv_versions` row (`select ... for update`). Without it an edit that had read the newest, not yet frozen, revision could write into it after `attachCv` froze it and rendered `cv_text`, so the attached text and the frozen revision would differ.
- **Freeze**: `submissions.attachCv` sets `frozen_at` on the version's newest revision (if not already frozen), stores its id in `submissions.cv_revision_id`, and writes the plain-text render into `submissions.cv_text` (S30's column), so `submissions.text` keeps working unchanged. `versionId: null` clears the link and leaves the text.
- **Delete**: a version with a revision some submission points at is refused (`CONFLICT`, naming the submissions). A pool item can always be deleted; revision rows keep their copies.

### YAML

Two shapes, told apart by their top-level keys.

- **CV shape** (`title`, `location`, `email`, `linkedin`, `github`, `languages`, `content`, `proficiencies {title, min_weight, items[{title, weight}]}`, `projects {title, items[{title, link, content, contents[]}]}`, `previous {title, items[{title, period, context, contents[]}]}`, and optionally `name`). Import needs a version `name`. Each piece is looked up in the pool (same kind, parent, `title` and `text`); missing ones are added; then a version is made that picks them in file order. Export writes a version's revision (newest by default) in the same shape, with effective values.
- **Archive shape** (`summaries[{title, content}]`, `main_items[{title, content}]` as highlights, `bullets[{role, items[]}]`, `projects[...]`, `declined_drafts[{why, content}]`). Import adds to the pool only. A `bullets` group is attached to the experience whose title equals `role`; if none exists, an experience with that title is created. A declined draft becomes an archived `bullet` under an archived experience titled "Declined drafts", with `why` in `note`.

Import is idempotent for the pool: importing the same file twice adds no second copy of an item.

### Render

`render(cv)` receives the effective revision as a plain object: header lines by name, summary paragraphs, skills (weight at or above the minimum, highest first, ties in position order, joined by ", "), experiences with bullets, projects with bullets, section titles. `site.ts` returns one complete HTML document with the stylesheet inlined and every value HTML-escaped. Links are http or https only; the header email is a `mailto:` link only when it is one plain address (no `?`, `&`, `#`, `%`, space or comma that could add a recipient or a header to the shared page's link), else it is shown as text. `renderText(cv)` returns the same content as plain text.

## Operations

Group `cv`, plus one on `submissions`.

| Operation | Route | Effect | Input | Output |
| --- | --- | --- | --- | --- |
| `cv.listItems` | `GET /cv/items` | read | `{kind?, archived?: "yes" \| "no" \| "all"}` (default `no`) | `{items: CvItem[]}` |
| `cv.setItems` | `POST /cv/items` | write | `{items: CvItemInput[]}` (1 to 200); an item with `id` is changed, without is created | `{items: CvItem[]}` |
| `cv.deleteItem` | `DELETE /cv/items/{id}` | write, destructive | `{id}` | none |
| `cv.listVersions` | `GET /cv/versions` | read | none | `{versions: CvVersionSummary[]}` |
| `cv.getVersion` | `GET /cv/versions/{id}` | read | `{id, revision?: number}` | `CvVersion` |
| `cv.createVersion` | `POST /cv/versions` | write | `{name, itemIds?: number[], withBullets?: boolean, fromVersionId?, submissionId?}` | `CvVersion` |
| `cv.updateVersion` | `PATCH /cv/versions/{id}` | write | `{id, name?, submissionId? (null clears), skillsTitle?, skillsMinWeight?, projectsTitle?, experienceTitle?}` | `CvVersion` |
| `cv.deleteVersion` | `DELETE /cv/versions/{id}` | write, destructive | `{id}` | none |
| `cv.setVersionItems` | `POST /cv/versions/{id}/items` | write | `{id, items: CvVersionItemInput[]}` | `CvVersion` |
| `cv.removeVersionItem` | `DELETE /cv/versions/{id}/items/{itemId}` | write | `{id, itemId}` (a revision item id; its bullets go too) | `CvVersion` |
| `cv.refreshVersion` | `POST /cv/versions/{id}/refresh` | write | `{id}` | `{version: CvVersion, refreshed: number, changedUnderOverride: number[]}` |
| `cv.exportYaml` | `GET /cv/versions/{id}/yaml` | read | `{id, revision?}` | `{text}` |
| `cv.importYaml` | `POST /cv/yaml` | write | `{text, name?}` (`name` required for the CV shape) | `{itemsAdded: number, version: CvVersion \| null}` |
| `cv.html` | `GET /cv/versions/{id}/html` | read | `{id, revision?, template?}` | `{text}` |
| `cv.text` | `GET /cv/versions/{id}/text` | read | `{id, revision?}` | `{text}` |
| `submissions.attachCv` | `POST /submissions/{id}/cv` | write | `{id, versionId: number \| null}` | `Submission` |

`CvItem`: `{id, kind, parentId, title, text, link, period, weight, position, note, archived, createdAt, updatedAt}`. `CvItemInput`: the same fields, all optional except `kind` on create; `null` clears a nullable field.

`CvVersion`: `{id, name, submissionId, revision: {id, number, frozen: boolean, frozenAt, note, skillsTitle, skillsMinWeight, projectsTitle, experienceTitle, createdAt}, revisions: {number, frozen, note, createdAt}[], items: CvVersionItem[]}`.

`CvVersionItem`: `{id, itemId, parentId, kind, position, title, text, link, period, weight` (effective)`, overridden: string[]` (names of the overridden fields)`, base: {title, text, link, period, weight}, baseChanged: boolean}`.

`CvVersionItemInput`: `{id?` (a revision item to change)`, itemId?` (a pool item to add)`, kind?` and `parentId?` (to add an item that exists only here)`, position?, title?, text?, link?, period?, weight?}`. Exactly one of `id`, `itemId` or `kind` identifies what the entry does.

`CvVersionSummary`: `{id, name, submissionId, revisionNumber, frozen, itemCount, updatedAt}`.

`Submission` gains `cvRevisionId` and `cvVersionName` (null when not attached).

## Page

- New tab **CV** with two views.
- **Pool**: items grouped by kind, bullets under their experience or project; add, edit, archive, delete; "Show archived"; "Import YAML" (text box and an optional version name).
- **Versions**: a list (name, revision, frozen, linked submission) and "New version" (a name, then tick pool items, or copy another version).
- **Version detail**: the items in CV order with inline editing; an edited field is marked and has "Reset to pool"; a `baseChanged` item shows "The pool text changed since your edit" with the pool's text; "Add from pool", "Add item only here", remove; "Update from pool"; revision picker (older revisions are read-only); "Preview" (the HTML in a frame), "Download HTML", "Copy text", "Export YAML".
- **Submission detail**: "Attach a CV version" picker; when attached, the version's name, revision number and a link to it; the plain text stays visible and editable as in SM1.

## MCP and chat instructions

Add: to tailor a CV for a submission, copy a version with `cv_createVersion` (`fromVersionId`, `submissionId`), edit the copy with `cv_setVersionItems`, and tell the user to review it on the page; do not edit the pool unless they ask; attach with `submissions_attachCv` only when they say the version is ready.

## Migrations

- Generated: the four tables and `submissions.cv_revision_id`.
- Hand-written: `cv_versions.submission_id` references `submissions(id) ON DELETE SET NULL`; `submissions.cv_revision_id` references `cv_revisions(id) ON DELETE RESTRICT`.

## Phases

1. Package: tables, pool store, with tests. Migrations, exclusions, `migrate.test.ts`.
2. Versions: create, copy, edit with copy on write, remove, Update, with tests for every rule above.
3. YAML (both shapes, round trip, idempotent pool import) and the two renders, with tests on an invented CV.
4. Contract and router for `cv.*` and `submissions.attachCv` (freeze, `cv_text`, delete refused while attached), with API tests.
5. Page.
6. Prompts, Dockerfiles, documents.

After each phase: `bun run typecheck`, `bun run lint`, `bun run test` with `TEST_DATABASE_URL` set to the throwaway server.
