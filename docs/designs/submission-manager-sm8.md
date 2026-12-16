# Submission manager, eighth version (SM8): the CV as a library and forks

Status: design, written 2026-11-23, agreed the same day from a mock ("much better, print it, ship it"), built, merged and migrated the same day. It replaces most of SM7 (`docs/designs/submission-manager-sm7.md`). Decisions S57 to S61 in `.agents/plans/SUBMISSION-MANAGER.md`; S67 (2026-12-01) changes S61's approval from attaching to sending.

## Why

SM7 gave every CV its own copy of each text, with edits on top of the library's text, review marks, "Update from pool", merging and an archived setting. The user found it too much to hold in their head. What they want: "a library of items me and AI can pull from, and a fork button", items that are the same in every CV, and an editor that looks like the rest of the app, apart from the rendered CV.

## The model

- **Library.** Every item: a header line, a summary, a skill, an experience, a project, a bullet (under an experience or a project), a highlight. An item has one text. It is the same in every CV that uses it. (S57)
- **A new wording is a new item.** Its id is the original's id with `-v2`, then `-v3`. It records which item it is a version of, so the library shows them together. (S57)
- **A CV** is a name and the list of items it picks, in order. Nothing else: no text of its own. (S58)
- **Fork** makes a new CV with the same picks. (S58)
- **A template** renders a CV's picked items. There are two: `site` and `classic`. A CV remembers its template. The editor does not use a template's look. (S59)
- **What was sent.** Attaching a CV to a submission stores a snapshot: a copy of the texts at that moment. Later edits of an item do not change it. (S60)
- **Claude.** Claude may add items, make a new version of an item, fork a CV and change a CV's picks. It may not change the text of an existing item. A CV Claude changed can be attached, but a submission it is attached to is not sent until the user approves the CV; the picks Claude added or removed are marked until then. (S61, changed by S67)

Removed from SM7: a CV's own copy and edits of a text, revisions and history of a CV, comparing, restoring, "Update from pool", merging, the archived setting (per CV and in the library), "bring in the rest of the pool", the review base, entry keys.

## Data

One migration (0024), hand-written like 0021, with its snapshot and journal entry.

| Table | What it is now |
| --- | --- |
| `cv_items` | The library. Keeps `id`, `kind`, `parent_id`, `slug`, `title`, `text`, `link`, `period`, `weight`, `position`, `note`, `content_by`, timestamps. New: `version_of` (the item this is a version of; null for an original; set null when that item is deleted). `archived` is dropped. |
| `cv_versions` | A CV. Keeps `id`, `name`, `submission_id`, `from_version_id`, `created_by`, `brief`, timestamps. New: `template` (`site` or `classic`, default `site`), `needs_approval` boolean, the four section settings moved here from revisions (`skills_title`, `skills_min_weight`, `projects_title`, `experience_title`). `from_revision_id` is dropped. |
| `cv_picks` (new) | One row per item a CV picks: `version_id` (cascade), `item_id` (cascade), `position`, `pending` (`added`, `removed` or null), `reason`. Unique on (`version_id`, `item_id`). A bullet's pick belongs under its parent's pick; a bullet is only rendered when its parent is picked. |
| `cv_revisions`, `cv_revision_items` | Now only the snapshots of what was sent: a revision is a snapshot of a CV at the time it was attached, its items are copies of the texts. Kept: `cv_revisions` (`id`, `version_id` set null on delete of the CV so a snapshot outlives it, `number`, the section settings, `template`, `frozen_at`, `note`, `created_at`; `unreviewed` added by S67 in migration 0028); `cv_revision_items` (`id`, `revision_id`, `item_id` set null, `parent_id`, `kind`, `position`, `slug`, and one set of content columns `title`, `text`, `link`, `period`, `weight`). Everything else on them is dropped (overrides, `base_changed`, `entry_key`, `review`, `reason`, `removed`, `archived`, review bases, `author`). |
| `cv_merges` | Dropped. |

`submissions.cv_revision_id` keeps pointing at a snapshot.

### Moving the data that exists

For each CV, from its newest revision:

1. An entry that is archived or removed-pending is not picked.
2. An entry with a pool item whose effective content equals the item's content: pick the item.
3. An entry with a pool item whose effective content differs: make a new item, a version of that item (`<slug>-v2`, the next free number), with the entry's content and `content_by` taken from who wrote the edit when known, else `user`; pick it.
4. An entry with no pool item: make a library item from it (its own slug when free), pick it.
5. Picks keep the revision's order. Pending marks are not carried: the CV gets `needs_approval` when its newest revision was Claude's or had pending entries.
6. The section settings and nothing else come from the newest revision.

Then: frozen revisions stay as snapshots, with each item's effective content written into the single content columns and its slug filled; every revision that is not frozen is deleted. A frozen revision's CV keeps its `submission_id` link as before.

A test migrates a database built at 0023 with every case above and checks the picks, the new items and the snapshots, and that `cv.html` of each CV is the same before and after for a CV with no pending entries.

## Behaviour

**Ids.** As in SM7: lower case, digits, single hyphens, 3 to 32 for generated ones, unique across the library, readable ids accepted wherever an item's id is. A new version's id is the original's root id plus `-v<n>`, the next number not in use (the root is the id with any `-v<n>` ending removed; `version_of` always points at the root item).

**Who wrote it.** The caller decides, as in SM7: the page and the CLI are `user`; chat, MCP and agents are `claude`.

**Editing an item** (`cv.setItems`): changes it in every CV. By `claude`: allowed to create items and to change `note`, `position`; refused for the content, slug or parent of an existing item, with the message to make a new version instead. An item Claude created keeps `content_by = claude` until the user edits it or marks it read (`reviewed: true`, the user only).

**A new version of an item** (`cv.newItemVersion { id, text?, title?, link?, period?, weight?, inVersionId? }`): copies the item (same kind, parent, the fields not given) as `<root>-v<n>`. With `inVersionId` it also swaps the pick in that CV: the new item takes the old one's place and the old one is unpicked (by `claude` both are pending). Only header lines, summaries, skills, bullets and highlights can have versions. An experience's or a project's own fields (title, dates, context, link) are edited in place, for every CV.

**Deleting an item:** refused while any CV picks it (the message names them). Snapshots are not affected.

**Picks** (`cv.setPicks { id, add?: [{ item, after?: item | null }], remove?: [item], order?: [item, ...], reason? }`):
- `add` picks library items, each after a sibling it names or at its natural place (after the last picked sibling that precedes it in the library's order). Adding a bullet whose parent is not picked also picks the parent. Adding an experience or a project picks it without its bullets, unless `withBullets: "yes"` is on that entry.
- `remove` unpicks; removing an experience or a project unpicks its bullets with it.
- `order` reorders the picks named among their siblings.
- By `user` it applies at once. A pick Claude had added and the user removes, or the reverse, simply ends up as the user left it, with the mark cleared.
- By `claude`: an added pick is stored with `pending = added`; a removed pick stays, with `pending = removed`; both carry `reason`. Adding back a pending-removed pick, or removing a pending-added one, clears it. Any change by `claude` to a CV (picks, order, template, section settings) sets `needs_approval`. So does a change by `claude` to the title, text, link, period or weight of an item it wrote: every CV that picks the item gets `needs_approval` (S67).

**Review** (`cv.review`, `attendedOnly`, the user only): `{ id, decisions?: [{ item, decision: "accept" | "reject" }], all?: "accept" }`. Accept keeps an added pick and deletes a removed one; reject does the reverse. `all: "accept"` settles every mark. When no mark is left the call clears `needs_approval`; `all: "accept"` clears it even with none (the approval of an order or template change).

**Rendering.** A CV's content for a template is its picked items in order, as the CV would be if every mark were accepted: picks Claude added are in, picks Claude removed are out. So the preview shows Claude's proposal, and attaching it before the user's review snapshots that proposal (S67). Bullets render under their picked parent. Skills lighter than `skills_min_weight` are left out. Highlights are never rendered.

**Fork** (`cv.createVersion { name, fromVersionId?, itemIds?, submissionId?, brief? }`): with `fromVersionId`, copies the picks (pending marks included), the template and the section settings, and records `from_version_id`. Without it and without `itemIds`, an empty CV. By `claude` the new CV has `needs_approval`.

**Attach** (`submissions.attachCv`): never refused for a CV that needs approval (S67). It writes a snapshot of the CV as it renders (a `cv_revisions` row, frozen, with the template and section settings, and a `cv_revision_items` row per rendered item with its text and slug) and points the submission at it. The snapshot is marked `unreviewed` (migration 0028, default false, so snapshots taken before are not) when the CV had `needs_approval` or a pending pick when it was taken. `cv.html` and `cv.text` take either a CV or a snapshot.

**Sending** (S67). The approval gates sending, not attaching. The gate applies only to a snapshot marked `unreviewed`; any other snapshot is what was attached and is sent as it is, whatever happens to the CV later (S60). A submission whose snapshot is `unreviewed` cannot be sent through the app (`canSubmit`, `submissions.requestApproval`, `submissions.preview`, `submissions.submit`) unless all of these hold: the CV still exists (else "the CV was deleted: attach a CV again"); it has no `needs_approval` and no pending pick (else the message names the CV and its page, `#cv/<id>`); and the snapshot's content equals what the CV renders now: the same items in the same order with the same title, text, link, period and weight, and the same template and section settings, stricter than what renders: the same library items and readable ids, including items the template does not render, such as highlights or skills under `skills_min_weight` (else "changed since it was attached: attach it again (Update snapshot)"). Content is compared, not timestamps, so a rename, a brief or a submission link does not matter, and "Accept all" needs no new snapshot while a reject does. Nothing re-snapshots by itself. A submitted submission reports that first. The copy-and-paste page is not sending and is not gated.

**YAML.** One format, as today, with ids. `cv.importYaml { text, target, name?, versionId?, fileName? }`:
- `newVersion`: every entry of the file is found in the library (by `id`, else by content, else by title for an entry with no description) or created there, and a new CV picks them all in the file's order.
- `version`: the same, and the entries the CV lacks are picked into it. An entry whose `id` exists with other text makes a new version of that item and swaps the pick. Nothing is unpicked.
- `library`: the entries are added to the library only. (This replaces "add as archived".)
- By `claude`, picks are pending as above and an existing item's text is never changed (a new version is made instead).
`cv.exportYaml { id, withIds? }` writes the CV's rendered items in the `cv.yml` shape; unchanged for the same content.

**Export to file** (added after SM8). `cv.exportToFile { id, path?, write? }` writes the CV's YAML, in the site's format without ids, to a file on the machine the API runs on, and answers `{ path, changed }`. With `path` it saves that path on the CV (`cv_versions.export_path`, migration 0029) and writes there; without, it writes to the saved path and fails when none is saved; `path: null` clears the saved path and writes nothing. `write: "no"` with a `path` saves the path after every check an export would run (and that the file, or its folder for a new file, is writable) and writes nothing; a path the checks refuse is not saved. A fork does not copy the path, so a CV made for one job never overwrites the site's file by accident. The path must be absolute and end in `.yml` or `.yaml`, and its folder must exist (none is made). An existing file must read as a CV file, or nothing is written. Two more refusals leave a file alone: a file whose formatting the `yaml` library cannot write back byte for byte (a list not indented under its key, folded or wrapped text, escapes, flow lists, Windows line ends, no newline at the end; reformatting it once, or exporting to a new file, fixes that), and a file that holds what only the export with ids writes (`ids`, `tags`, `summaries`, `highlights`, a `note` or `id` on an entry, a bullet written as a mapping), which this export would strip. A file that is not writable, or a link that points to nothing, is refused too; a link is followed, and the file keeps its mode. The text goes to a temporary file in the same folder, renamed over the target, so a failure leaves no half-written file; when the text is the same as the file's, nothing is written and `changed` is false. The operation is `attendedOnly`: it writes a file at a path from the request, so MCP, the chat and agents cannot call it.

The site's `_data/cv.yml` is formatted by hand, with no rule a plain export could follow (some texts in double quotes, some plain, blank lines between sections), so an existing file is written onto, not replaced: `exportYaml` with `onto` (the file's text) puts the new content on the file's own YAML document. A mapping keeps its keys in place, drops the keys the CV no longer has and adds a new key after the one before it. A list keeps the node of each element it still has (a text by its value, a mapping by its `id`, else its `title`, else its `text`), in the CV's order; an element with no match takes an unmatched node at the same place, else is new, and a new text takes the quotes of the same key in a neighbouring element (a new skill among `title: "Kubernetes"` entries is quoted too). A value that did not change is left as it was; a changed text keeps its quotes where they can still write it. So exporting a file's own content onto it gives the file back byte for byte, and `git diff` after an export shows only real changes. On the page, the Preview has a "+" button under the downloads: it opens a path field with "Save" (which saves the path with `write: "no"`, writing nothing) and "Cancel". With a path saved, the row shows "Export" (one click, writes onto that file), the path, a "×" that removes it (`path: null`) and the "+", which opens the field filled in to replace it. "Download YAML" opens the system's save window where the browser has one (`showSaveFilePicker`, Chrome and Edge), so the plain export (with or without ids, as the toggle says) goes where the user chooses; elsewhere it downloads as before. The window opens from the click before the text is fetched, as the browser requires.

**Templates.** `packages/cv/src/templates/site.ts` stays. `classic.ts` is new: a serif face from system fonts; the name centred and large (when there is a `name` header line), the role under it in grey; one contact line across the width (phone, email, linkedin, github, location, as present); section headings in small caps with a full-width hairline; each experience with the company in bold on the left and the dates in bold on the right, the role in italic under it, the context, then indented justified bullets; when there are four or more experiences, the oldest ones (three when there are six or more, else two) go in a compact "Earlier experience" block with the role on the left and the company with its dates on the right, no bullets; skills as one block; projects; languages. `phone` is a new header line, before `email`.

## Operations

| Operation | |
| --- | --- |
| `cv.listItems` | Each item: content, `slug`, `versionOf` (id and slug), `contentBy`, `usedIn` (the CVs that pick it: id and name). Options: `kind`, `notInVersionId` (only the items a CV does not pick). |
| `cv.setItems` | As above. |
| `cv.newItemVersion` | New. |
| `cv.deleteItem` | As above. |
| `cv.listVersions` | Each CV: `id`, `name`, `fromVersionId`, `fromVersionName`, `createdBy`, `submissionId`, `template`, `needsApproval`, `pending` (count), `itemCount`, `sentAt` (newest snapshot's date or null), `updatedAt`. |
| `cv.getVersion` | The CV, its section settings, and `items`: the picked items in CV order, each with the item's content, `slug`, `versionOf`, `otherVersions` (the item's sibling versions: id, slug, text), `usedIn`, `contentBy`, `pending`, `reason`. Option `snapshot: <number>` returns a snapshot instead. |
| `cv.createVersion`, `cv.updateVersion`, `cv.deleteVersion` | `updateVersion` takes `name`, `submissionId`, `brief`, `template`, the section settings. |
| `cv.setPicks` | New. Replaces `cv.setVersionItems` and `cv.removeVersionItem`. |
| `cv.review` | `attendedOnly`. |
| `cv.exportToFile` | `attendedOnly`. Added after SM8: see "Export to file" above. |
| `cv.importYaml`, `cv.exportYaml`, `cv.html`, `cv.text` | `cv.html` takes `template` (default the CV's). |
| Removed | `cv.setVersionItems`, `cv.removeVersionItem`, `cv.refreshVersion`, `cv.restoreRevision`, `cv.compare`, `cv.merge`, `cv.addRestOfPool`. |

All reach the API, CLI, MCP and chat as before, except `cv.review` and `cv.exportToFile` (API and CLI only).

The `cv-tailor` agent is rewritten for these: fork the CV for the submission, pick and unpick with a reason each, make a new version of an item when the wording should change, write the brief, never attach. Its hard limits stay.

## The page

Routes: `#cv` (the first CV) and `#cv/<id>` with `?view=preview`. The folder `apps/web/src/pages/cv/` is rewritten; the SM7 files that no longer apply are deleted.

In the app's own design (the styles of the other admin pages), never a template's:

- **Sub-bar:** the CVs as pill tabs (they wrap; with more than eight, the rest are in a select), "Fork" (an inline name field), for a fork the muted "forked from <name>", a small menu on the active CV (Rename, Link to a submission, Delete), and on the right "Show preview beside" and the segmented control Edit / Preview.
- **Edit, left, "This CV":** one collapsible block per section with a count: Header, Summary, Skills, Experience, Projects. Each item is a row: drag handle, the text edited in place, the id in small monospace, "v2" (where the kind allows) and "Remove". A role is a sub-block with its title, company, dates and context as labelled fields and its bullets as rows; skills are tags with their weight. Rows drag to reorder among their siblings. While a row has focus: "Used in 3 CVs. The change shows in all of them." (or "Only this CV has it.").
- **Edit, right, "Library":** the items this CV does not pick, grouped the same way, each with "Add"; versions of an item together, indented under the original; search; a count. "New item" under each group. An item Claude wrote and the user has not read is tagged, with "Mark as read". "Import YAML" opens the import dialog (three targets).
- **Claude's changes:** when the CV needs approval, a notice at the top of Edit: "Claude changed this CV. 3 added, 2 removed." with "Approve all". A pick Claude added has a small "added by Claude" tag, its reason, and Accept / Reject; one it removed stays in place, struck, with the same.
- **Preview:** a toolbar with Template (Site, Classic) and Download (HTML, YAML), then the rendered CV, read only, in an isolated frame so no app style reaches it. "Show preview beside" swaps the Library for a small live preview.
- The CV's job (when linked to a submission) and the brief sit in a collapsed block under the sub-bar.

The page has no automated tests (S38).

## Build order

1. Backend: the migration, `packages/cv` rewritten to the model, the operations, the `classic` template, the agent file, tests.
2. The page.
3. On the real database: a dump, the migration, the page checked with the real data.

## Not in SM8

History of a CV and of an item; merging; education, certifications, grouped skills and achievements as kinds of item (asked, not answered); moving a bullet to another role; running `cv-tailor` from the page.
