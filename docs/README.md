# Docs

Documentation for the exporter app.

- `designs/exporter-v1.md`: the v1 design (job search app). Proposed, 2026-11-21, by the author. Reviewed by independent reviewers and revised the same day. Updated after milestone 1 to match what was built.

- `designs/submission-manager-sm1.md`: the design of the submission manager's first version (submissions, typed fields, stage history, companies and people, the copy-and-paste page). Proposed, 2026-11-22, by the author. Built (merged into main and migrated). Its decisions are in `.agents/plans/SUBMISSION-MANAGER.md`.

- `designs/submission-manager-sm2.md`: the design of the submission manager's second version (personal data in the database, the answer bank, YAML export and import, filling a submission's fields from them). Written 2026-11-22. Built; it follows the SM1 design.

- `designs/submission-manager-sm3.md`: the design of the submission manager's third version (the CV: a pool of items, named versions with edits and frozen revisions, "Update from pool", YAML import and export, HTML and text renders). Written 2026-11-22. Built; it follows the SM1 and SM2 designs.

- `designs/submission-manager-sm6.md`: the design of the submission manager's sixth version (agent jobs: one YAML file per agent, run on the app's own worker, calling the same operations as the chat as an AI caller, with a record of each run's steps). Written 2026-11-22. Built the same day, after SM5.
- `designs/submission-manager-sm4.md`: the design of the reading half of the submission manager's fourth version (reading an application form's fields: Greenhouse through its public API, other pages through Firecrawl Local, LinkedIn never; `submissions.readForm`, the `form-reader` agent). Written 2026-11-22 and built the same day, after SM6. The submitting half is `submission-manager-sm4-submit.md`.
- `designs/submission-manager-sm4-submit.md`: the design of the submitting half of SM4 (a browser driver chosen by `SUBMIT_DRIVER`, Playwright in its own container or Firecrawl; the fill plan; the attempts and their evidence; approval tied to the values by a fingerprint; `submissions.requestApproval`, `preview`, `submit`, `listAttempts`, `attemptImage`). Written 2026-11-22 and built the same day (S45).
- `designs/submission-manager-sm5.md`: the design of the submission manager's fifth version (the pipeline view, Gmail threads and drafts, sending after the user's click, read-only calendar, through `gws`). Written 2026-11-22. Built the same day, before SM4.

- `profile-starter.yaml`: a starter profile for the Profile page's YAML import: the fifteen modules found in real forms as entries with labels and types and no values.

- `notes/m1-library-notes.md`: what the installed libraries do and how milestone 1 uses them, with the decisions taken while building it. A practical reference for the next milestone. Where it differs from the design, the notes are right.

- `legacy/job-searching-skill/`: the earlier skill (`SKILL.md`), its stopgap fetcher (`scripts/sync.py`, `sync.toml`) and its local data (`data/`, git-ignored). Reference only.
- `submission-manager-status.md`: what was asked of the submission manager, what was built, what was not, and what was never tried for real.
- `spikes/st0-json-render/`: the spike that compared json-render with the earlier chat UI format (prompts, schemas, bundle sizes, test runs). Reference only.
