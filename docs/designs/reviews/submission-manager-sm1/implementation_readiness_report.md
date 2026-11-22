# Stage 9: Implementation Readiness Test

Target: `docs/designs/submission-manager-sm1.md`, lines 472 to the end. Reviewers: implementation readiness, codebase details and style, each in a fresh context, 2026-11-22. Verdict: a coding agent could not build this from the document without making decisions that matter.

## Implementation readiness reviewer (IR)

### Blocker

1. **No operation has its method, path, input or output** (files 20, 21). Missing: where IDs go for `deleteField`, `deleteStage`, `updatePerson`, `deletePerson`, `addPerson`; what each create, update, `setStage`, `setFields` and delete returns; the shape and sort order of list outputs; the filter names of `submissions.list`; the fields of the submission summary and the company summary; the input of `companies.find`.
2. **`setFields` semantics are open** (files 8, 20, 24). Is `type` required on an update; what an omitted key means against a null one (hint, options, origin note, value, position); whether a type can change on a field that has a value; how position collisions resolve; what a repeated `id` in one call does; whether `value_origin` changes when only the label changes; whether a blank label is refused.
3. **A planned test cannot pass** (files 15, 27, 29). `apps/api/src/test-db.ts` builds tables from the table files only, so the migration-only keys of file 17 do not exist there. "Deleting a company leaves submissions with a null company" fails unless the handler clears the link itself.
4. **An existing CLI test breaks** (files 22, 32). `apps/cli/src/main.test.ts:247-254` runs `flagsOf` over every contract procedure and expects no throw. `setFields` makes it throw. File 32 says "no other CLI change".

### Major

5. **Step 0** needs the schemas of file 20 and a handler in a file not on the list, and does not say whether its code is kept. The mock helper sends an empty input; a helper with arguments is needed. The pass criterion is vague, and the fallback's effect on files 4, 20, 24 and 36 is not written.
6. **No phases or checkpoints.** Nothing says at which points the tree must typecheck and pass tests.
7. **Columns not pinned**: precision and Drizzle mode of `value_number` and the contract type of `amount`; timestamp mode; defaults and not-null for `required`, `position`, `apply_action`, `set_by`, `created_at`; when `updated_at` changes; allowed values of `outcome`; currency case; missing indexes on `submissions.posting_id`, `submissions.company_id` and `submission_field_options.field_id`.
8. **Current-stage ties**; the type of the date input; whether the same stage can repeat; the error code when the last row's delete is refused.
9. **`submissions.update`**: whether it can set or clear the company; whether a company ID is checked to exist; in create, which wins when a posting and a title are both given; blank strings.
10. **The name key** (file 14): punctuation is replaced before suffixes are dropped, so "S.A." becomes "s a" and never matches "sa". Repeated suffixes, the Unicode rule and a punctuation-only name are not specified.
11. **Company conflict**: the shape of the conflict error; whether a rename can conflict; list order and filter; whether `companies.get` limits its submissions.
12. **The text form's exact layout** is not pinned, so the "exact expected text" test cannot be written (files 6, 7).
13. **The paste page** (file 36): when an edit saves; the input for a choice field with no options; how clearing is sent; how errors show; the add-field form; what shows after a save; which stage buttons exist and what they ask; whether deletes confirm; the stage filter's hash parameter.
14. **The page link in the prompts** is deferred and no base address is named (file 30).
15. **Migrations**: which workspace runs the generate script, and the names to pass (file 17).

### Nit

16. The `schedule` caller is not mapped to an origin (file 24).
17. The Overview says the posting page links earlier submissions; file 38 gives only the company link.
18. File 28's tool-list assertion repeats an existing exact comparison.
19. Stale decision range in Additional Resources.
20. "No change needed" for the Tools panel was not shown for this input.

## Codebase details reviewer (CB)

Verified correct against the code: `mcp.ts:15-22`, `chat.ts:29-41`, `migrate.ts:130-133`, `migrate.test.ts:76-85`, `merge.ts:318-324`, `test-db.ts:21-30` and `:74`, `postings/tables.ts:58-72`, `0001_cross_package_keys.sql`, the last journal entry (0007), `MAX_CHAT_STEPS = 8`, both Dockerfiles lacking `classify`, no dependency change in `packages/store`. Nothing was run; every claim comes from reading the code.

### Blocker

1. **The existing CLI test** (same as IR-4): `flagsOf` throws for a list of objects (`apps/cli/src/main.ts:153-166`), so `bun run test` fails. The plan must say how that loop changes.

### Major

2. **`companies.find` returning "company or null" fails an existing test.** `packages/contract/src/contract.test.ts:105-107` requires each output schema to have a top-level type; a nullable object does not. `mcp.ts:87` gives structured output only for an object. Use an object wrapper, and object outputs for every list.
3. **The company-delete test** (same as IR-3). `searches.delete` relies on the database key (`apps/api/src/router/searches.ts:442-449`).
4. **"A name conflict shows a link to the existing company" cannot work as planned.** The page's error path drops the error's data (`apps/web/src/client.ts:93-98`, `:117-150`), and `client.ts` is not in the file list.
5. **The enum check holds in one direction only.** The repository already has a test for this (`apps/api/src/classify-lists.test.ts:8-15`). Add the same for stages, field types, origins and apply actions, and list it.
6. **No root `bun run generate`.** The script is in `packages/store/package.json:13` and must run from that folder. Plain generate gives a random file name. Give the commands with `--name`.
7. **`bun.lock` is not a listed file**, yet two new workspaces change it and both Dockerfiles install with a frozen lockfile.
8. **Paths** (same as IR-1). `contract.test.ts:70-76` requires unique method and path pairs; `GET /companies/find` collides with `GET /companies/{id}`. GET inputs may not contain booleans.
9. **The prompt link** (same as IR-14). `hashOf` lives in `apps/web` and returns a relative hash, so the API cannot use it.
10. **Step 0 breaks existing tests as soon as it starts**: the ordered operation list (`contract.test.ts:27-50`), the rule that every procedure is implemented (`apps/api/src/router/index.ts:136-140`), and the mock helper's fixed empty input (`router.test.ts:85-95`).

### Nit

11. Line 269 cites `main.ts:136-171`; the range is 135-167, and flags also carry booleans, enums, lists of simple values and nullables.
12. File 22: the list is lines 27-50.
13. File 28: the tool lists are already derived from the contract.
14. File 30: "Never submit an application..." is only in `chat.ts:40`, not in the MCP instructions.
15. File 24: there are five caller values (`effect.ts:14`); `schedule` is not mapped. Any HTTP caller can claim `page`.
16. File 40: `docs/README.md` already lists the design; `README.md`'s page table has no Classifier row; `exporter-v1.md:463` still says three packages are empty.
17. **Reuse missed**: `ExternalLink` and `safeUrl` (`apps/web/src/components/ui.tsx:132-166`) for third-party links; `formatDate` and `formatDateTime` (`:176-189`); `isUniqueViolation` (`searches.ts:62-69`) is private and file 15 needs the same check.

## Style reviewer (SY)

### Major

1. "The numbers move up; the names stay" reads two ways (file 17).
2. `updateSubmission`, `deleteSubmission`, `deleteField`, `addStage`, `deleteStage` are listed with no behaviour (file 8).
3. The store says `addStage`; the contract and router say `setStage`. The 19 operations cannot be counted from the file list.
4. File 24 does not say which origin column each operation writes.
5. The prompt link is deferred to a later step (file 30).
6. "The rules at the top of the file" does not name the file (file 20).
7. "For a moment" (file 34); "in each place the other packages are listed" (file 31).

### Nit

8. "A few lines" (file 30); `ListLimit` undefined; long sentences in files 3, 8, 20, 24; "the Technical Plan" without a section; "the existing variables and classes" (file 39); "which is accepted" without saying by whom; "used by three views" without naming them; three spellings of one operation name across surfaces.
