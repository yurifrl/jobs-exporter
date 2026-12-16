# Stage 6: Comprehension Test

Target: `docs/designs/submission-manager-sm1.md`, read alone by a reviewer with no other context, 2026-11-22. Line numbers are the reviewer's.

## Feature range (lines 1-471)

The exporter app already stores job postings. SM1 adds "submissions" (one job application: job, the employer-form fields with typed values, CV text, stage history) and "companies" (what a company does, plus people there with a LinkedIn link and a draft message). The app reads no employer forms and submits nothing. The user's Claude Code session reads the form with its own browser tool and writes the fields into the app through MCP. The user opens a "paste page", copies each value into the employer's form, submits there themself, and clicks "Mark as applied". Every operation is one contract entry, so it works as HTTP route, MCP tool, chat tool and CLI command. Values live in typed rows, not JSON. The AI's free SQL tool is blocked from the new tables. Why: nothing records applications today.

## Detailed range (lines 472-711)

Step 0 first proves that the web chat's tool layer accepts a field input whose value shape depends on type, or falls back to one flat shape. Then build, in order: package `submissions` (tables, value-to-rows functions, text renderer, store functions, tests) and package `companies` (tables, name-key function, store, tests). Then a generated migration plus a hand-written one for the three cross-package keys, and read-only-role exclusions. Then 19 contract operations and two API router files that join the packages. Then prompt text, Dockerfile lines, CLI formatting of a `{text}` result, four web views with a copy button, posting-page additions, docs. Verification: typecheck, lint, tests against Postgres, one manual run.

The paraphrase matches the author's intent. No part of the design was misread.

## Findings

### Major

1. **Decision range contradicts itself** (17, 458, 273, 424): "S1 to S32", then "S1 to S38", while S39 is cited.
2. **Rationale is not self-contained**: every decision is cited by number, and the numbers resolve only in another file. The alternatives give only "rejected by author".
3. **A file field's "location" is never defined** (220, 40): a path, a URL, or something else.
4. **A stage's `outcome` has no definition or allowed values** (166).
5. **Stage date against the `entered_at` timestamp is unclear** (165, 171, 284). Ties on the newest `entered_at` have no tie-break. Whether any transition is allowed, and the same stage twice, is not stated.
6. **Updating one field through `setFields` reads two ways** (282, 305, 585): is `type` required on an update; does an item without `value` change `value_origin`. Line 267 says a left-out value means empty; file 8 implies it means untouched.
7. **"Two state fields" and "failed form run" are undefined** (350, 349, 151). The purpose of `apply_action` is never stated for SM1, which has no form run.
8. **Undefined terms** (59, 363, 468, 430): "ax substrate", "feature switches", "four overlapping stores", "career-ops", "zoom-out review".
9. **Used before defined** (127, 273, 590, 297): "effect gate", `attendedOnly`, the `startedBy` values (defined only at 605). `READONLY_EXCLUDED` and `READONLY_GRANTS` are explained only partly (318).

### Nit

10. The stage definition in the Overview omits `withdrawn` (24 against 43).
11. `concepts_brief.md` has no path (17, 458).
12. "Without a reload of anything else" reads two ways (91). Nothing says when an edit saves.
13. The text form marks only required fields, while CUJ 7 says each field shows whether it is required (299 against 109).
14. File 14 adds name rules absent from the plan (250 against 550): suffix-only names, accents, non-Latin names. Whether a repeated suffix ("Co Ltd") drops twice is not stated.
15. `deleteStage` refusing the last stage row appears only in file 8, not in the operations table (285 against 520).
16. The diagram can be read as `packages/submissions` reading postings, against line 133 (129).
17. A posting with no company name is not addressed (277).
18. Files 35 and 36 add "New submission", "Delete submission" and "remove", which the Web page section does not list (306 against 665). How a type is chosen when adding a field is not stated.
19. File 31 pulls in an unexplained package, `packages/classify`, and a build fix outside the scope (640).
20. "oRPC", `@orpc/ai-sdk`, "mock model" and "ListLimit" are undefined (65, 625, 279, 585).
21. A stored choice value is the option's label, so renaming an option orphans stored values (156, 252, 518).
22. "the user" is never introduced as the single user and the author (11-15).
