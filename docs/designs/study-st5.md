# Study section, phase ST5: exercises checked by the server (`sql`, `promql`, `manifest`, `shell`)

Status: this is a design, written 2026-12-03 from the approved plan `.agents/plans/2026-12-02_study-section.md` (L1 to L37, the ST5 row of "Phases", and "Still to decide": ST5) and the mocks `exercises.html` and `session.html`. Nothing in it is built yet. It extends ST2 (`docs/designs/study-st2.md`), ST4 (`docs/designs/study-st4.md`) and the ST4 video design (`docs/designs/study-st4-video.md`), all merged into main at `d7fff5b`. The latest migration on main is `0032_study_st4.sql`. Anything that is not a plan decision is marked **proposed**.

Acceptance is ST5's row in the plan: "Tests per kind: a right answer passes, a wrong one fails, and `study.putPage` refuses one whose reference answer fails."

ST5 changes none of the rules ST2 and ST4 settled:
- one refusal that lists every problem (reasons `page_refused`, `dataset_refused`);
- `PAGE_REFUSALS` as the one typed list of codes, which `problem()` takes;
- gates run on the JSON round trip of what is stored (`asStored`);
- L10, enforced in the operation and not in the skill;
- AI callers' answers get a verdict but are not recorded (`recorded: false`, "Built differently" 16);
- a check or drill is recorded once per session (`(session_id, page_id, block_key, item)`);
- attempts are keyed by `attemptKey`;
- the size caps of ST2 "Built differently" 22 (64,000 characters per patch value and per dataset, 2 MB per request);
- `study_datasets` with a `kind`, upsert by name, and `dataset_in_use`;
- the session builder over a snapshot, with greedy picking and allowances;
- mastery computed when read.

## Problems with the plan

1. **"`promtool test rules` in a one-shot container" cannot run in the cluster.** A cluster deployment runs the API as a pod. It has no Docker socket, and a pod cannot start a container per request. No maintained JS or WASM PromQL evaluator exists (see "Facts"). **Proposed (L39):** run Prometheus's own `promql` engine, compiled to WASM, in a worker thread inside the API. A one-day spike comes first. The fallback is the official `promtool` binary started as a subprocess, which a pod can do. Until either works, PromQL exercises are written as `choice` checks ("pick the right query").
2. **L10 is empty for engine-backed kinds if the expected result comes from the reference query.** The reference would then always pass its own checker. **Proposed (L40):** an `sql` or `promql` check states its expected result *and* a reference query. At save time the reference must produce that result: two independent statements by the agent must agree. The check also lists 1 to 3 plausible wrong queries (`pitfalls`), and each must run and must *not* produce the expected result. That proves the dataset can tell a right answer from a wrong one. A "deliberately wrong reference" is then refused as `reference_fails`.
3. **L11 sends manifest and shell checks to the API only.** Both are pure (parsed YAML; a fixed table). **Proposed (L38):** like choice, numeric and order, they are graded in `packages/blocks`, by the page for instant feedback and by the API for the record. Only `sql` and `promql` are server-only.
4. **The mock's SQL feedback strikes the expected value in each differing cell.** That gives the answer away row by row. **Proposed:** cell-level "expected" values appear only for rows paired by a stated `key` (for example `service`), and only in the recorded verdict. Unpaired rows show only "unexpected", and missing ones only a count. "Show the expected result" is a button after the answer is recorded, as choice reveals the right option after answering.
5. **The mock PromQL dataset ("two samples, 300 s apart") returns nothing under Prometheus 3.** Range selectors are left-open since 3.0 (to verify, F6), so `[5m]` at t = 300 s sees one sample and `rate()` returns nothing. The mock's "simplified evaluator" label also contradicts the plan. **Built here:** the real engine. Datasets use 15 s or 60 s steps with at least 2× the range window before `at`. The page shows each series as "first → last".
6. **The mock manifest says "run with a schema check and a policy file".** There is no kubeconform and no OPA. **Proposed:** a built-in `shape` assertion (minimal required fields for about ten kinds) and the declarative vocabulary in §1.3.
7. **"There is no build step" (AGENTS.md) against a WASM artifact.** L39 needs a Go build run in a container (`task promql:wasm`, plus a stage in `apps/api/Dockerfile`), and a git-ignored `.wasm`. To be recorded in AGENTS.md as proposed. Fallback B (promtool) needs only a binary on the PATH, as `gws` does.
8. **The access rule forbids `node:worker_threads` and `child_process` in packages** (`packages/sources/src/access-rule.test.ts`; it scans packages and `apps/worker` only). So the engines live in `apps/api/src/exercises/`, and `packages/study` receives them as an injected `Engines` object, as it receives `Tracker` and as `@exporter/mail` receives `gws`'s `run`.
9. **The shell mock pipes into `grep -A3`.** A bare command table cannot answer that. **Proposed:** the simulator supports a fixed set of filters after `|` (`grep` with fixed strings, `head`, `tail`, `wc -l`).
10. **L3 lists the kinds for "checks".** Playlist and reading checks (`checkOf`) stay choice, numeric and order. The four new kinds exist only on the `Check` block, which keeps clip timing and reading caps sane. This changes the `Check` JSON Schema, so `packages/blocks/src/check-props.schema.json` is regenerated on purpose (ST4 video, "Built differently" 3).

Proposed amendments to record in the plan: **L38** (where each kind is checked; Run is ungraded), **L39** (the engines), **L40** (expected result plus pitfalls), **L41** (hands-on allowance in sessions, §6).

## Facts (verified 2026-12-03, or to verify in a spike)

| # | Fact | State |
|---|---|---|
| F1 | `@electric-sql/pglite` latest is **0.6.1**, Apache-2.0 (the GitHub README says dual Apache-2.0 / PostgreSQL License), no runtime dependencies, 27 MB unpacked, "3 MB gzipped" | verified (npm registry, GitHub README) |
| F2 | PGlite runs in Node, Bun, Deno and the browser; in-memory with `new PGlite()`; single user and single connection (Postgres single-user mode); alpha badge | verified (README) |
| F3 | PGlite 0.6's Postgres major version (believed 17); startup time of an in-memory instance; resident memory per instance; whether `statement_timeout` fires inside WASM; whether `temp_file_limit` and `work_mem` hold; whether `query()` refuses multiple statements (extended protocol); its default type parsers and the `parsers` override; that it runs inside a Bun `worker_threads` Worker | **to verify** (slice 2's first commit; numbers go into "Built differently") |
| F4 | No maintained JS or WASM PromQL **evaluator** exists. There are parsers only: o11y.tools (Prometheus parser to WASM) and `@qxip/promql-parser-js` (Rust, parse-only, about 3 years stale). The fork `josherich/prometheus-wasm` shows promtool built with `GOOS=js GOARCH=wasm` | verified (web search) |
| F5 | Prometheus's `promql.NewEngine(EngineOpts{MaxSamples, Timeout, LookbackDelta})` evaluates over any `storage.Queryable`; size, load time and evaluation time of a `GOOS=js` build of `promql` plus a small in-memory queryable, under Bun and Node | **to verify** (the PromQL spike) |
| F6 | Prometheus 3.x range selectors are left-open; the current 3.x version to pin | **to verify** (Prometheus 3 migration guide) |
| F7 | `yaml` 2.8.1 (already pinned in `packages/agents`, `cv`, `profile`) has `maxAliasCount`, `uniqueKeys`, `version: "1.1"`, and node ranges for line numbers; its minified and gzipped size | options known; size **to verify** |
| F8 | `promtool test rules` output format for a failed `promql_expr_tests` (the "got:" lines), and whether it caps samples | **to verify** (only if fallback B is taken) |

## Layout

There is no new package and no new import edge (`study → blocks`, `apps/api → study`, `web → blocks` exist). There is one new dependency in `apps/api` (PGlite) and one in `packages/blocks` (`yaml` 2.8.1, pinned exactly).

| Where | What |
|---|---|
| `packages/blocks/src/page.ts` | The `Check` block gains four kinds (`checkProps` becomes choice, numeric and order plus the server kinds); `checkContent` and `checkOf` are unchanged for playlists and readings; the rules dispatch per kind |
| `packages/blocks/src/manifest.ts` (new) | YAML parsing with its caps, the path grammar, assertions, `gradeManifest`, the manifest rules |
| `packages/blocks/src/shell.ts` (new) | The shell dataset schema, `runShell` (the simulator), `gradeShell`, the shell rules |
| `packages/blocks/src/sql.ts` (new) | The SQL dataset schema and its pure checks, the SQL check fields, `canonicalCell`, `compareRows`, `sqlLoadPlan` (the DDL and inserts the app generates) |
| `packages/blocks/src/promql.ts` (new) | The `metrics` dataset (the series notation and its expander), the PromQL check fields, `compareVector` |
| `packages/blocks/src/dataset.ts` | `DATASET_KINDS = ["series", "sql", "metrics", "shell"]`; `checkDataset` dispatches per kind |
| `packages/blocks/src/answers.ts` | `Answer` and `Verdict` gain the four kinds; `gradeCheck` also grades `manifest` and `shell` (pure) and returns `{ invalid: "needs_server" }` for `sql` and `promql` |
| `packages/blocks/src/rules.ts` | New codes; writing rules; `exampleSqlDataset`, `exampleMetricsDataset`, `exampleShellDataset` and one example check per kind |
| `packages/study/src/exercises.ts` (new) | The `Engines` type; `prepareExercises` (the engine pre-pass of the gate, §2); `gradeOnServer` |
| `packages/study/src/{attempts,pages,datasets,session,snapshot,mastery,progress,fixtures}.ts` | Dispatch, gates, dataset uses by checks, minutes and allowance |
| `packages/store/drizzle/0033_study_st5.sql` | Kind checks only (§4) |
| `packages/contract/src/study.ts` | Answers, verdicts, dataset kinds, `study.runExercise` |
| `apps/api/src/exercises/` (new) | `queue.ts` (one worker per engine, FIFO, limits); `sql-engine.ts` and `sql-worker.ts` (PGlite); `promql-engine.ts` and `promql-worker.ts` (WASM), or `promtool.ts` (fallback B); `engines.ts` (`createEngines(env)`) |
| `apps/api/src/router/study.ts` | `StudyDeps.engines`; the `study.runExercise` handler; 429 and 503 mapping |
| `tools/promql-wasm/` (new, slice 3) | `main.go`, `go.mod` (Prometheus pinned), `README.md`; built by `task promql:wasm` in `golang:<pinned>` into the git-ignored `apps/api/vendor/promql.wasm`; `wasm_exec.js` copied from the same Go version (BSD) |
| `apps/web/src/pages/study/` | `code.tsx` (the editor), `exercise.tsx` (SQL, PromQL and manifest views, the result table), `terminal.tsx` (shell); `items.tsx` dispatch; `study.css` |

## 1. The kinds

The `Check` block keeps `topic`, `why`, `prompt` (≤ 500), `source` (an ID; must be primary) and `explain` (≤ 1000), and gains four members of the `kind` union. Shared helpers: `code(n) = z.string().min(1).max(n)` (multi-line, no trim) and `pitfall(n) = z.strictObject({ query: code(n), hint: line(300) })`.

### 1.1 `sql`

```ts
const ident = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).refine(s => !s.startsWith("pg_"));
const cell  = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
sql: {
  kind: z.literal("sql"),
  dataset: id,                                   // a study_datasets row of kind "sql"
  starter: code(4000).optional(),                // shown in the editor at start, e.g. "SELECT\nFROM incidents"
  solution: code(4000),                          // the reference query
  expected: z.strictObject({
    columns: z.array(ident).min(1).max(8),
    rows: z.array(z.array(cell).max(8)).min(1).max(50),
  }),
  ordered: z.boolean().optional(),               // true only when the prompt asks for an order
  key: z.array(ident).min(1).max(3).optional(),  // pairs rows for cell-level feedback
  tolerance: z.number().min(0).max(1).optional(),// absolute; default 1e-9 × max(1, |v|)
  pitfalls: z.array(pitfall(4000)).min(1).max(3),
}
```

**The `sql` dataset** (`checkDataset("sql", …)`, strict):

```ts
const SQL_TYPES = ["integer","bigint","numeric","double precision","text","boolean",
                   "date","timestamp","timestamptz","interval","jsonb"] as const;
sqlDataset = z.strictObject({
  tables: z.array(z.strictObject({
    name: ident,
    columns: z.array(z.strictObject({ name: ident, type: z.enum(SQL_TYPES), nullable: z.boolean().optional() })).min(1).max(10),
    primaryKey: z.array(ident).min(1).max(3).optional(),
    rows: z.array(z.array(cell.or(z.record(z.string(), z.unknown()))).max(10)).max(200),
  })).min(1).max(6),
  note: line(200).optional(),   // "Times are UTC."
});
```

- **Declarative, not DDL (proposed).** The app writes the `CREATE TABLE` and the parameterised `INSERT`s itself (`sqlLoadPlan`, every identifier quoted). No agent-written DDL is ever run, and the page can draw each table ("Table incidents · 6 rows").
- **Caps:** at most 600 rows across tables, and 64,000 characters of JSON (`dataset_too_large`).
- **Pure value checks:**
  - `integer` is a safe integer in the int4 range;
  - `numeric` and `double precision` take a finite number;
  - `date` is `YYYY-MM-DD`;
  - `timestamp` is `YYYY-MM-DD HH:MM[:SS]`;
  - `timestamptz` is the same with `Z` or `±HH:MM`;
  - `interval` matches `^[0-9a-z :.-]{1,40}$`;
  - `jsonb` is any JSON of at most 2,000 characters;
  - `text` is at most 500 characters;
  - `null` is allowed only when the column is `nullable`.

  Codes: `sql_row_length` and `sql_value_type`; `duplicate_key` for table or column names.
- **At `putDataset`**, before the transaction, the engine loads the dataset into a fresh instance (3 s budget). A Postgres refusal is `sql_dataset_load_failed`, with Postgres's message.

**What the user submits:** `{ kind: "sql", query }`, at most 4,000 characters, one statement. The query must be a `SELECT`, `WITH … SELECT`, `VALUES` or `TABLE` (enforced by `DECLARE CURSOR`, §3).

**What "correct" means** (`compareRows(expected, got, { ordered, key, tolerance })`, pure, in `blocks`):

- **Canonical values.** The worker returns every value as Postgres text (PGlite `parsers` overridden for all OIDs, F3), and `canonicalCell(oid, text)` maps it:
  - int2, int4, int8, float4, float8 and numeric become a number when it is finite and round-trips, else they stay a string;
  - bool becomes a boolean;
  - date stays `YYYY-MM-DD`;
  - timestamp becomes `YYYY-MM-DDTHH:MM:SS[.fff]`;
  - timestamptz becomes `…Z`, after the session runs with `TimeZone = 'UTC'` and `DateStyle = ISO`;
  - interval keeps its text in `IntervalStyle = postgres`;
  - jsonb becomes canonical JSON with sorted keys;
  - anything else becomes its text, cut at 200 characters.

  Expected values are canonicalised the same way, so `"2026-11-02 10:04:00+00"` equals `2026-11-02T10:04:00Z`.
- **Columns.** The returned names must equal the expected set, in any order. Rows are reordered to the expected column order. Two returned columns with one name fail with "two columns named `count`; name them with AS".
- **Rows.** They are compared as a multiset: duplicates count, and a got row is matched greedily to the first unmatched expected row that is equal cell by cell. Numbers are equal within the tolerance; a string never equals a number; NULL equals only NULL. With `ordered`, rows are compared by position, and when the multiset matches but the positions do not, the verdict says `orderWrong`.
- **`correct`** means the columns match, there is no unexpected or missing row, and the order is right when it matters.

**Verdict** (stored in `detail`, at most 32,000 characters of JSON; result rows are dropped from the end to fit, with `truncated: true`):

```ts
{ kind: "sql"; correct: boolean;
  columns: { ok: boolean; got: string[]; missing: string[]; extra: string[] };
  rowCount: { got: number; expected: number };
  marks: ("ok" | "unexpected" | "differs")[];        // per returned row, first 50
  cells: { row: number; column: string; expected: Cell }[];   // only rows paired by `key`, at most 20
  missing: number; orderWrong: boolean;
  hint: string | null;                                // a pitfall's hint when the user's rows equal that pitfall's rows
  result: { columns: string[]; rows: Cell[][]; truncated: boolean } }
```

Pairing by `key`: a got row left unmatched whose key values equal those of an unmatched expected row becomes `differs`. Its differing cells go into `cells`, which is the mock's struck value. With no `key` there are only `unexpected` marks and the `missing` count. Feedback lines (web): "Row count differs: 3 returned, 2 expected", "1 unexpected row (marked)", "1 expected row missing", "Same rows, wrong order", "Columns: `max` was not expected; `longest_min` is missing".

### 1.2 `promql`

```ts
const labelName = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/);
const sampleValue = z.union([z.number(), z.enum(["NaN", "+Inf", "-Inf"])]);
promql: {
  kind: z.literal("promql"),
  dataset: id,                                   // kind "metrics"
  at: z.number().int().min(0).max(86_400),       // evaluation time, seconds after the dataset's first sample
  starter: code(1000).optional(),
  solution: code(1000),
  expected: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("vector"),
      samples: z.array(z.strictObject({ labels: z.record(labelName, line(200)), value: sampleValue })).min(1).max(20) }),
    z.strictObject({ type: z.literal("scalar"), value: sampleValue }),
  ]),
  tolerance: z.number().min(0).max(1).optional(),   // absolute; default 1e-6 × max(1, |v|)
  pitfalls: z.array(pitfall(1000)).min(1).max(3),
}
```

**The `metrics` dataset** (proposed: a new kind, not ST4's `series`). `series` has a scenario clock, units and no labels, so it does not fit PromQL.

```ts
metricsDataset = z.strictObject({
  stepSeconds: z.number().int().min(5).max(300),
  series: z.array(z.strictObject({
    metric: labelName,
    labels: z.record(labelName, line(200)),            // at most 10; no "__name__"
    values: z.string().max(2000),                      // promqltest notation: "10000+40x20", "1 2 _ 4", "0+1x10 10+0x5", "stale"
  })).min(1).max(20),
});
```

- `expandValues(notation, stepSeconds)` in `blocks` (pure) expands the notation to explicit `(t, v | stale | missing)` points. Errors are `metrics_notation`. More than 240 points in a series or 2,400 in total is `metrics_too_many_points`; the same metric and label set twice is `duplicate_key`.
- **The engine receives explicit samples, never the notation**, so our expander and Prometheus's parser can never disagree.

**What the user submits:** `{ kind: "promql", query }`, at most 1,000 characters, evaluated as an instant query at `at`.

**Correct** (`compareVector`):
- The result type is the expected one. A `matrix` result fails with "a range vector: wrap it in a function such as `rate()`".
- Samples are a multiset paired by their exact label set, `__name__` included when present.
- Values agree within the tolerance; NaN equals NaN, and an infinity equals the same infinity.

**Verdict:**

```ts
{ kind: "promql"; correct; resultType: "vector" | "scalar" | "matrix" | "string";
  samples: { labels: Record<string, string>; value: number | string; mark: "ok" | "unexpected" | "differs"; expected?: number | string }[];   // ≤ 50
  missing: number; hint: string | null; truncated: boolean }
```

A label set present in both but with a different value is `differs` and shows the expected value, which is the mock's "returned / expected" table.

### 1.3 `manifest`

```ts
manifest: {
  kind: z.literal("manifest"),
  starter: code(8000),      // the broken YAML the user edits
  solution: code(8000),     // the fixed YAML
  assertions: z.array(assertion).min(2).max(8),
}
assertion = z.strictObject({
  key: itemKey, label: line(120),                      // "readinessProbe targets a declared containerPort"
  target: z.strictObject({ kind: line(40), name: line(63).optional() }),
  test: z.discriminatedUnion("op", [ ...below ]),
});
```

**Parsing** (`parseManifest(text)`, pure):
- `yaml` 2.8.1 `parseAllDocuments` with `{ version: "1.1", uniqueKeys: true, maxAliasCount: 0, prettyErrors: true }`. YAML 1.1 is what kubectl's `sigs.k8s.io/yaml` reads, so `on`/`no` are booleans; to verify against `yaml`'s 1.1 schema in slice 1.
- Aliases are refused outright (`maxAliasCount: 0`), so no alias bomb.
- At most 8,000 characters, 300 lines, 4 documents, and a depth of 20 (checked by walking the parsed value).
- Tags other than core are refused.
- An empty document is skipped.

**Paths:** `seg ( "." seg | "[" int "]" | "[*]" | "[" field "=" value "]" | "[\"" quoted "\"]" )*`, where `seg = [A-Za-z0-9_-]+`, at most 200 characters, for example `spec.template.spec.containers[name=api].readinessProbe.httpGet.port` or `metadata.labels["app.kubernetes.io/name"]`. A path that does not parse is `manifest_path_invalid` at save time. A wildcard gives every match.

**The target:** exactly one document of `target.kind` (and `metadata.name`, when given) in the user's YAML. When there is none, or more than one, every assertion on that target fails with "no Deployment named checkout".

| `op` | Fields | Passes when | Detail when it fails (from the user's data, never the answer) |
|---|---|---|---|
| `shape` | — | `apiVersion`, `kind` and `metadata.name` are strings, and the kind's built-in required fields exist with the right type (Deployment, StatefulSet, DaemonSet, Pod, Service, ConfigMap, Ingress, NetworkPolicy, PodDisruptionBudget, HorizontalPodAutoscaler, Job, CronJob) | "spec.selector is missing" |
| `exists` | `path` | at least one match, none null | "no value at …" |
| `absent` | `path` | no match | "found at line 14" |
| `equals` | `path`, `value` (scalar) | at least one match, all equal | "is 1, at line 5" |
| `oneOf` | `path`, `values` (≤ 8) | at least one match, all in the list | "is `Always`" |
| `quantity` | `path`, `min?`, `max?` (Kubernetes quantities) | each match parses (`512Mi`, `500m`, `1.5`) and is in bounds | "memory limit 64Mi" |
| `count` | `path`, `min?`, `max?` | number of matches (or array length) in bounds | "3 containers" |
| `labelsMatch` | `selector: path`, `labels: { target?, path }` | the selector map is non-empty and every pair is in the labels map (labels may sit in another document: a Service's selector against a Deployment's pod template) | "selector app=checkout-api; pod labels app=checkout" |
| `portResolves` | `port: path`, `ports: { target?, path }` (a list of `{ containerPort, name }`) | a number equals some `containerPort`, or a string equals some `name` | "probe port 8000, declared ports [8080]" |
| `refResolves` | `from: path`, `to: { target?, path }` | every name at `from` appears among the names at `to` (volumeMounts → volumes, `envFrom.configMapRef.name` → a ConfigMap's `metadata.name`) | "volume `config` is not declared" |

Each result carries `line?` (from the YAML node range), so the page can mark lines as the mock does.

- **Submit:** `{ kind: "manifest", yaml }`, at most 8,000 characters.
- **Invalid, not recorded:** YAML that does not parse is `yaml_invalid`, with the line and the parser's message (as `not_a_number` is today).
- **Correct:** every assertion passes.
- **Verdict:** `{ kind: "manifest"; correct; results: { key; pass; detail; line? }[]; passed; of }`.

### 1.4 `shell`

```ts
shell: {
  kind: z.literal("shell"),
  dataset: id,                                         // kind "shell"
  start: z.array(line(300)).max(4).optional(),         // commands already run, shown in the scrollback
  answer: z.strictObject({ accept: z.array(line(200)).min(1).max(5), caseSensitive: z.boolean().optional() }),
  solution: z.array(line(300)).min(1).max(8),          // one way to find it
}
shellDataset = z.strictObject({
  host: line(40), user: line(32), cwd: line(120),       // the prompt: "user@bastion:~$"
  commands: z.array(z.strictObject({ match: line(300), output: z.string().max(4000), exit: z.number().int().min(0).max(255).optional() })).min(1).max(60),
  fallbacks: z.array(z.strictObject({ program: line(40), output: z.string().max(500) })).max(10).optional(),
});
```

**`runShell(dataset, line)`** (pure; no real shell, ever):
1. Tokenise with `'…'` and `"…"` quoting and collapse whitespace. `2>&1` is dropped.
2. Split on unquoted `|`, at most 3 pipes.
3. Match the head against `commands[].match`, in table order, token by token:
   - a literal token matches itself;
   - `*` matches any one token;
   - `**` (last) matches the rest, zero or more tokens;
   - `{a,b}` matches either, as in `{-n,--namespace}`.
4. If there is no match:
   - when the first word is a program that appears in the table or in `fallbacks`, the output is that program's fallback, or `error: unknown command or arguments`;
   - otherwise it is `bash: <word>: command not found` (exit 127).
5. Apply the filters to the output:
   - `grep [-i] [-v] [-A N] [-B N] [-C N] STRING`, fixed strings only (`grep -E` answers "only fixed strings in this simulator"), N ≤ 20;
   - `head [-n] N`, `tail [-n] N`, `wc -l`.

   Any other filter is `<name>: not available here`.
6. Built-ins: `help` (lists the programs, never their arguments), `clear`, `history`.

| Item | Rule |
|---|---|
| Submit | `{ kind: "shell", text, commands? }`, with `text` ≤ 200 and `commands` (≤ 50, each ≤ 300) the lines typed, recorded and not graded |
| Correct | `text`, trimmed and with whitespace collapsed (case-folded unless `caseSensitive`), equals one entry of `accept` normalised the same way |
| Verdict | `{ kind: "shell"; correct; given }` |

Shell rules at save time:
- `reference_fails`: a solution command does not match a table entry, or the last solution command's filtered output does not contain `accept[0]`.
- `shell_answer_given`: an accepted answer appears in the prompt or in the output of a `start` command.
- `duplicate_items`: the same entry twice in `accept`.
- `shell_pattern_invalid`: an empty token, `**` not last, or a `{}` with fewer than 2 options.
- `duplicate_item`: two identical `match` lines, in the dataset.

### 1.5 Save-time gates (L10, L40) and the answer path

| Kind | Structure gate (`checkPage`, pure) | Engine gate (`prepareExercises`, §2) | `study.answer` |
|---|---|---|---|
| sql | the columns of `expected` unique; every row as long as the columns (`sql_expected_shape`); `key` columns among the columns and unique in `expected` (`sql_key_not_unique`); a pitfall identical to the solution after whitespace collapse (`pitfall_duplicate`) | the dataset exists and is `sql` (`dataset_unknown`); the solution runs (`reference_error`, with Postgres's message), within 1,000 ms (`reference_slow`), and its result equals `expected` under `compareRows` (`reference_fails`, the message carrying the diff); each pitfall runs (`pitfall_error`) and does not equal `expected` (`pitfall_passes`) | the engine runs the query; `compareRows`; if wrong, the pitfalls run and the first whose result equals the user's gives `hint` |
| promql | the same, plus no duplicate label sets in `expected`; `at` ≥ 2 × `stepSeconds` | the same codes over `compareVector`; `at` within the dataset's span (`metrics_at_outside`) | the same |
| manifest | `starter` and `solution` parse (`manifest_unparsable`, with the line); paths parse; `solution` passes every assertion (`reference_fails`, naming the failing ones); `starter` passes every assertion (`manifest_starter_passes`, so there is nothing to fix) | — | `gradeManifest` (pure); `yaml_invalid` is not recorded |
| shell | `duplicate_items`, `shell_answer_given` (prompt part), the `accept` text | `gatePage` (data, in the lock): the dataset exists and is `shell`; the solution walk and `shell_answer_given` against the dataset's outputs (pure, from the row) | `gradeShell` (pure) |

- A page holds at most 6 `sql` and `promql` checks together (`too_many_engine_checks`), so a page write runs at most 6 × (1 + 3) engine evaluations.
- **A deliberately wrong reference fails:** a test puts the mock's SQL check with the solution missing `WHERE sev <= 2`, and its `expected` still says `n = 2` for payments, so the page is refused with `reference_fails` and a message naming `payments`. For manifest, a `solution` with the probe still on port 8000 is refused naming `probe-port`. For shell, a solution ending at `kubectl get pods` (whose output lacks "OOMKilled"), with `accept: ["OOMKilled"]`, is refused.

**Recorded in `study_attempts`:**
- `kind` is the check's kind.
- `answer` is the answer as sent (the query, the YAML, or the shell text and commands).
- `correct` is the verdict's.
- `detail` is the verdict, capped at 32,000 characters.

The rules that already hold for every check stay: once per session, and AI callers answered but not recorded. Not recorded, for invalid answers: `query_failed` (a Postgres or PromQL error, with its message and, for SQL, `position`), `query_timeout`, `yaml_invalid`.

## 2. Where the checkers live and run

| Kind | Graded by | Page | Server |
|---|---|---|---|
| manifest, shell | pure functions in `blocks` | instant: "Run tests" shows the assertion list; the terminal runs locally; Check shows the local verdict at once | `study.answer` grades again with the same function and records (L38) |
| sql, promql | the engines in `apps/api`, the comparison pure in `blocks` | "Run" shows the user's own rows or series, not compared (`study.runExercise`); "Check" shows "Running…" and then the server's verdict | `study.answer` |

**The engine gate runs before `putPage`'s transaction and lock, never inside them.** This is the reasoning that kept the FOSDEM HEAD out of the lock (ST4 video §1): a page write holds `pg_advisory_xact_lock(hashtext('study_pages'))`. Engine work takes from milliseconds to seconds, may time out, and depends on a worker that can be busy. Holding the page lock and a database transaction through it would serialise every study write behind a sandbox.

**Flow (proposed):**
1. **Pre-pass, with no transaction:** `prepareExercises(db, engines, candidate, current)`.
   - `putPage`: the candidate is `asStored(input.document)`.
   - `patchPage`: read the page without a lock, apply the patch to a copy, and keep the version that was read (`readVersion`).
   - For every `sql` and `promql` `Check` in the candidate: if the current stored page has a check with the same key and byte-identical JSON, and its dataset's `updated_at` is unchanged, skip it (it was proven at its own save; datasets in use cannot change).
   - Otherwise load the dataset and run the solution and the pitfalls.
   - The whole pre-pass has a **20 s budget**; checks left unrun when it runs out each get `engine_timeout`.
   - It returns `{ problems, datasets: Map<id, updatedAt> }`.
2. **Then the transaction as today.**
   - `patchPage` checks that the locked page's version equals `readVersion`. When it differs, the whole call is retried once from step 1, then refused as `version_conflict`.
   - `gatePage` compares each dataset's `updated_at` with the pre-pass's (`dataset_changed`: "send the page again") and appends the pre-pass problems, so the refusal still lists every problem in one go.
3. When `deps.engines.sql` or `deps.engines.promql` is missing (the WASM is not built, `SQL_EXERCISES=off`), a page that holds that kind is refused with `engine_unavailable`.

`putDataset` for `sql` runs the load test before its transaction in the same way. `dataset_in_use` and `usedBy` now count `Check` blocks of kinds `sql`, `promql` and `shell` as well as drills (`datasetUses` reads them through `blocksEachShaped`).

## 3. Engines and security

**Threat model.** The input is learner-written and agent-written SQL and PromQL (the agent writes through MCP, so it is as untrusted as the learner), plus YAML and shell lines (pure parsers only). Attacker goals:
- (a) read or change the app's real database;
- (b) reach the network or the host file system;
- (c) run code in the API process;
- (d) deny service to the API by CPU, memory or queue flooding;
- (e) break out of one exercise into another's data.

The API is single-user today; a later multi-user version would hold the same controls per request.

### SQL: PGlite in a worker thread (recommended; built as a child process, see "Built differently (review fixes)" 3)

| Control | How |
|---|---|
| Not the real database (a) | PGlite is a separate Postgres compiled to WASM, in memory (`new PGlite()`), in `apps/api/src/exercises/sql-worker.ts`. The worker imports only `@electric-sql/pglite` and receives only dataset JSON and query text by `postMessage`. A test fails if a worker file imports `@exporter/store`, `postgres` or `drizzle-orm`, or reads `process.env`. After the engine's security suite, a test asserts that the app's Postgres has the same schemas and roles as before |
| No network or host files (b) | Emscripten Postgres has no sockets. The in-memory data directory mounts no host directory (F3: verify that `memory://` uses MEMFS only). No extensions are loaded (`extensions: {}`), and `CREATE EXTENSION` is impossible (read-only transaction, role without create). At setup, as superuser: `REVOKE EXECUTE` from PUBLIC on `set_config`, `pg_read_file`, `pg_read_binary_file`, `pg_ls_dir`, `pg_stat_file`, `lo_import`, `lo_export`, `dblink*` (if present), `pg_sleep*` |
| No escalation (c) | Each evaluation: `BEGIN READ ONLY; SET LOCAL ROLE learner; SET LOCAL search_path = ex; SET LOCAL statement_timeout = 2000; SET LOCAL work_mem = '4MB'; SET LOCAL temp_file_limit = '16MB'`, then `DECLARE c NO SCROLL CURSOR FOR <query>` (only SELECT and VALUES are accepted), `FETCH 1001 FROM c`, `ROLLBACK`. The query goes through `query()` (extended protocol, which refuses a second statement, F3), after one trailing `;` is stripped. `learner` is `NOLOGIN` with only `USAGE` on `ex` and `SELECT` on its tables. `RESET ROLE` would need a second statement, and `set_config('role', …)` is revoked. Even a full escape lands inside a throwaway WASM instance with no host access |
| No cross-exercise data (e) | One dataset is loaded at a time (schema `ex`). An instance is rebuilt when the dataset (ID and `updated_at`) differs from the loaded one, or after 200 evaluations |
| CPU (d) | `statement_timeout` 2,000 ms (if it fires in WASM, F3) and a **hard deadline of 4,000 ms**, after which the host calls `worker.terminate()` and the next call starts a new worker. The answer is `query_timeout`. Reference solutions must finish in 1,000 ms |
| Memory (d) | `work_mem` and `temp_file_limit` as above; results cut at 1,000 rows and 256 KB of text; `resourceLimits: { maxOldGenerationSizeMb: 256 }`. After each evaluation the worker reports its WASM memory size, and the host recycles the worker above 512 MB. The chart's `api.resources` gains the measured headroom (proposed 768 Mi, set from the spike's numbers) |
| Queue (d) | One worker per engine, started on first use and stopped after 10 idle minutes. A FIFO with at most 8 waiting and at most 10 s wait, otherwise 429 `engine_busy`. At most 60 engine evaluations a minute per process across `study.answer` and `study.runExercise` (429 `engine_busy`). Page gates are bounded by `too_many_engine_checks` and the 20 s budget instead |

**Rejected: a throwaway schema in the app's own Postgres with a locked-down role.**
- It puts untrusted SQL on the production database: catalog metadata of every schema is visible, and a runaway query competes with the app.
- It needs new roles and grants in migrations and in `READONLY_*` bookkeeping.
- It depends on getting every revoke right on the one database that matters.

PGlite costs about 3 MB gzipped on the server and a cold start, and fails safe.

### PromQL: Prometheus's engine in WASM in a worker (recommended, after a spike)

| Option | Cluster | Fidelity | Cost | Verdict |
|---|---|---|---|---|
| A. `promql` package compiled to WASM (`GOOS=js GOARCH=wasm`), a tiny `main.go` exposing `promqlEval(json) → json` over an **in-memory `storage.Queryable` of the given samples** (no TSDB, no disk) | yes (in-process) | exact: Prometheus's own engine, with `EngineOpts{ MaxSamples: 200_000, Timeout: 2s, LookbackDelta: 5m }` enforced natively | a Go build in a container; a 20 to 45 MB artifact (F5); our ~150 lines of Go | **recommended** |
| B. `promtool test rules` as a subprocess (`apps/api/src/exercises/promtool.ts`, like `gws.ts`) with a temp rules and test file; actual samples parsed from the "got:" lines of a deliberately failing test | yes (a process, not a container); `COPY --from=prom/prometheus:<pin> /bin/promtool` in the API image, `brew install prometheus` locally | exact | parsing text output (F8); temp files; memory bounded only by the timeout kill and `GOMEMLIMIT=256MiB` | fallback 1 |
| C. Long-running Prometheus or VictoriaMetrics with each exercise's series loaded (compose service plus chart template) | yes | Prometheus: backfilling old samples needs `promtool tsdb create-blocks-from` and a restart, and series of every exercise share one TSDB (leakage unless every query is rewritten). VictoriaMetrics: MetricsQL's `rate` does not extrapolate, so it would teach wrong numbers | a new service in two places | rejected |
| D. `promql` checks written as `choice` ("which query returns…") | yes | — | none | fallback 2, the skill's rule until A or B lands |

**Controls for A:**
- The worker loads Go's plain `wasm_exec.js`, not `wasm_exec_node.js`. Go's `os` and `syscall/js` then have no `fs` (wasm_exec's stub answers "not implemented").
- Before instantiating, the worker deletes `globalThis.fetch`, `WebSocket` and `XMLHttpRequest`, so a linked `net/http` has nothing to call.
- The Go side receives explicit samples. PromQL has no I/O functions.
- `MaxSamples` and `Timeout` bound memory and CPU inside the engine; the host's hard deadline of 4,000 ms and the 512 MB recycle rule apply as for SQL.
- Same queue and rate limit.

**The spike (one day, before slice 3), passing only if all hold:**
1. The build is at most 60 MB and loads in at most 2 s in a Bun worker and in a Node worker.
2. The mock's two queries on the fixture evaluate in at most 50 ms with the expected numbers (41.0 and 38.8; 0.02256).
3. `rate(x[1y:1ms])` is stopped by `MaxSamples` or `Timeout` with memory under 512 MB.
4. `x[5m]` at `t = 300` with 60 s samples confirms left-open ranges (F6).
5. A file read attempted from Go returns an error.

If 1 or 3 fails, take B and run the same checks against it. If B fails too, ship D for PromQL and leave `promql` out of the schema.

## 4. Data and migration

**`study_datasets.kind`** gains `sql`, `metrics` and `shell` (`DATASET_KINDS`; `STUDY_DATASET_KINDS` in the contract). `data` stores the checked JSON as sent. A row never changes kind (`invalid_dataset` at `/kind`, ST4 "Built differently" 10).

| Kind | Size caps |
|---|---|
| `sql` | 6 tables, 10 columns, 200 rows per table, 600 rows total, 64,000 characters |
| `metrics` | 20 series, 240 points per series, 2,400 total, 64,000 characters |
| `shell` | 60 commands, 4,000 characters per output, 64,000 characters total |

**`study_attempts.kind`** gains `sql`, `promql`, `manifest` and `shell` (`ATTEMPT_KINDS`). There are no new columns. `duration_ms` stays capped at 1,800,000.

**Migration `0033_study_st5.sql`** (journal idx 33, generated by `drizzle-kit generate` from the two constants; renumbered at merge if another branch takes 33) drops and re-creates `study_datasets_kind_check` and `study_attempts_kind_check`. It is written whole in slice 1, so slices 2 and 3 need none. No table or column is added, so `READONLY_EXCLUDED` and `migrate.test.ts` do not change (both tables are already excluded with every column). It is reversed by restoring the two old checks. Rehearse it as ST2 did; it rewrites nothing.

**Contract:**
- `DatasetSummary` keeps `points`, `series` and `logs` as optional and gains optional `tables` (names), `rows`, `commands`.
- `study.catalog` adds `datasetSchemas: Record<kind, JSONSchema>`, and keeps `datasetSchema` for `series`.

## 5. Operations

| Operation | Effect | Route | Input | Output | Who |
|---|---|---|---|---|---|
| `study.answer` (changed) | write | as ST2 | `answer` adds `{ kind: "sql", query ≤ 4000 }`, `{ kind: "promql", query ≤ 1000 }`, `{ kind: "manifest", yaml ≤ 8000 }`, `{ kind: "shell", text ≤ 200, commands? }` | `verdict` adds the four verdicts | as ST2; 429 `engine_busy`, 503 `engine_unavailable` |
| `study.runExercise` (new) | read | POST `/study/run` | `{ topic, block, version?, query }` (sql or promql blocks only, else `wrong_kind`) | `{ result: { columns, rows ≤ 50, rowCount, truncated } \| { resultType, samples ≤ 50, truncated } \| null, error: { code: "query_failed" \| "query_timeout", message, position? } \| null, ms }` | every caller; nothing recorded; counts toward the rate limit |
| `study.putDataset`, `study.listDatasets` (changed) | as ST4 | | kinds `sql`, `metrics`, `shell` | summaries per kind | as ST4 |
| `study.getPage`, `study.nextSession` (changed) | read | | | `datasets` include the checks' datasets; a `check` session item gains `dataset?: DatasetView` | as ST2 |
| `study.progress` (changed) | read | | | `failedChecks[]` gains `kind` | |

`contract.test.ts` lists `study.runExercise`; MCP, chat and the CLI get it from the contract (`query` as a plain string flag). New refusal and answer codes go into `PAGE_REFUSALS`:

`sql_row_length`, `sql_value_type`, `sql_dataset_load_failed`, `sql_expected_shape`, `sql_key_not_unique`, `metrics_notation`, `metrics_too_many_points`, `metrics_at_outside`, `manifest_unparsable`, `manifest_too_large`, `manifest_path_invalid`, `manifest_starter_passes`, `shell_pattern_invalid`, `shell_answer_given`, `pitfall_duplicate`, `pitfall_passes`, `pitfall_error`, `reference_error`, `reference_slow`, `too_many_engine_checks`, `engine_timeout`, `engine_unavailable`, `dataset_changed`, `query_failed`, `query_timeout`, `yaml_invalid`, `needs_server`.

## 6. Session and mastery (proposed, L41)

| Kind | `MINUTES` |
|---|---|
| sql | 4 |
| promql | 3 |
| manifest | 4 |
| shell | 3 |

- **Hands-on allowance:** the four kinds share `floor(minutes / 12)`: none in a 5-minute session, 1 in a 12-minute session, 2 in a 30-minute one. At most one of them is `sql` or `promql` per 12 minutes, which comes out the same. Engine load is a few evaluations per session; the allowance exists for time, not load.
- **Order of a topic's material:** cards, drill cards, the drill, video items, a reading, then the **hands-on group** (wrong, untried, stale, with ST2's rules), then the quick checks' groups. Greedy picking and the 60% due-card rule are unchanged.
- **Mastery:** each new check counts as one check, 1 when its latest attempt is right (as `pageResults` already does for every `Check` block, so there is no code change beyond the kinds). Not weighted.
- `nextSession` stays deterministic; the snapshot loads the datasets of `sql`, `promql` and `shell` checks.

Tests:
- `nextSession(5)` has no hands-on item;
- `nextSession(12)` has at most one and `nextSession(30)` at most two;
- a wrong SQL check comes before an untried manifest;
- a hands-on check whose dataset is missing is not offered.

## 7. Web

**Editor (`code.tsx`, `CodeEditor`): a plain `<textarea>` with no dependency (proposed).** CodeMirror 6 with SQL and YAML modes adds over 100 KB gzipped for highlighting that does not change the answer.
- `wrap="off"`, a monospace font, and `font-size: 16px` below 640 px (no iOS zoom on focus).
- `spellcheck`, `autocapitalize` and `autocorrect` off.
- Tab and Shift+Tab indent and outdent by two spaces; Esc, then Tab, leaves the editor (said by `aria-describedby`).
- Cmd/Ctrl+Enter runs (Run for sql and promql, Run tests for manifest); Cmd/Ctrl+Shift+Enter checks.
- The textarea scrolls sideways itself (`overflow: auto`); the page never does.
- Its height is `clamp(8lh, 40vh, 18lh)`, fixed, so typing never moves anything.
- The starter text loads once and survives a reload in the stored session.

**SQL and PromQL item (`exercise.tsx`):**
- The prompt and chips.
- The dataset in a `<details>`, open from 640 px up and closed on a phone: SQL tables as small tables ("Table incidents · 6 rows"); metrics as one line per series with `first → last` and the step.
- The editor.
- A result area with a reserved `min-height: 10rem`, showing "Run your query to see its rows" until the first run.
- **Run** shows the user's rows or series with no marks.
- **Check** shows "Running…" (`aria-busy`), then the verdict:
  - a mark per row in text and colour ("✓", "unexpected", "differs");
  - for `cells`, the expected value struck before the user's in bold, as in the mock;
  - the lines "Row count differs…", "1 expected row missing", "Same rows, wrong order";
  - the pitfall `hint` when there is one;
  - then `explain` and a "Show expected result" button that draws `expected` from props.
- The table sits in its own `overflow-x: auto` container with `tabindex=0` and an `aria-label`; below 560 px cells stack with `data-label`, as in mocks.css. At most 50 rows, then "and N more".
- Errors: the Postgres or PromQL message, with a caret under `position` when there is one.

**Manifest:**
- The editor holds `starter`, with a line-number gutter (a sibling column scrolled in step, the same font metrics).
- The assertion list (`ul.st-tests`), with every label visible from the start and a pass or fail mark plus detail after "Run tests" (pure, local, unlimited) or Check. A failing assertion's `line` marks the gutter line.
- "Run tests" is like running CI; Check is what is recorded.
- `yaml` is loaded only with this item: the blocks package gets a subpath export `@exporter/blocks/manifest`, imported with `import()`. Budget: a lazy chunk of at most 40 KB gzipped (F7).

**Shell (`terminal.tsx`):**
- A fixed-height scrollback (`clamp(14rem, 45vh, 26rem)`, `role="log"`, `aria-live="polite"`, `white-space: pre`, sideways scroll inside), pre-filled with the `start` commands and their outputs.
- An input line with the dataset's prompt; Enter runs `runShell`; Up and Down walk the history; `clear`.
- Below it, the answer line ("Your answer") and Check; the verdict says "matches" or "does not match" and never shows the accepted answer.
- `explain` after answering.
- The small print "Simulated terminal; nothing runs." is always there.

**Phone (390 px):**
- Run and Check are pinned in `.st-dock` (one grid cell each, so swapping labels moves nothing).
- The editor, the result tables and the terminal scroll sideways inside themselves only.
- The plan's scripted checks add: no sideways page scroll; Run, Check and Run tests move no element above the result area; every button has a 44 px target.

**Keyboard on the session player:** `keyAction` gains these items. Enter is not "Check" inside an editor; the editor's shortcuts are used there. Esc first leaves the editor, and a second Esc ends the session.

## 8. The skill

**`SKILL.md`:**
- Order of calls: `study_putSources` → `study_setDemand` → `study_putDataset` (`sql`, `metrics`, `shell`) → `study_addCards` → `study_putPage` or `study_patchPage`.
- Step 3: hands-on checks go on topics with demand for SQL or Postgres, Prometheus or PromQL, Kubernetes, and debugging or on-call. At most 2 per page per run, added with `study_patchPage`.
- While `promql` is not in the catalog (`study_catalog` lists the kinds), write PromQL as `choice` checks whose options are queries.
- **Step 7, self-test:**
  - `sql` and `promql`: `study_answer` with the solution (must be correct), then each pitfall (must be wrong, and must show its own `hint`).
  - `manifest`: the solution (correct), then the starter (wrong, with the intended assertion failing).
  - `shell`: `accept[0]` (correct), then a decoy taken from the outputs, such as another pod's name (wrong). Also check with `study_runExercise` that the starter, if any, runs.
  - A check that fails is removed and logged.

**`writing.md` gains a section per kind:**
- **SQL.**
  - Start from a Postgres docs chapter: 7 Queries (joins, `GROUP BY` and `HAVING`, `WITH`), 9.21 Aggregate Functions, 9.22 Window Functions, 9.9 Date/Time. Cite it as `source`.
  - pgexercises is curated: for the shape only.
  - One concept per check (a filter before grouping, a `LEFT JOIN` that keeps zeros, `count(*)` against `count(col)` with NULLs, a window `rank()`).
  - The dataset is 5 to 30 rows that make the trap matter: a sev 3 row that a missing `WHERE` counts, a NULL that `count(col)` skips, a tie that `rank` and `row_number` treat differently.
  - State the columns and the order in the prompt.
  - Set `ordered` only when the prompt asks for an order, and `key` when rows have a natural identity.
  - Prefer numbers to intervals (`extract(epoch …)/60`).
  - Write `expected` by hand from the data, then let the gate confirm it.
  - Pitfalls are the mistakes the dataset is built to expose, each with a one-line hint about the mechanism, never the fix verbatim.
- **PromQL.**
  - From the Prometheus docs: Querying basics, Operators (aggregation, vector matching, `on` and `ignoring`), Functions (`rate`, `increase`, `histogram_quantile`), and the 3.0 migration guide (left-open ranges).
  - PromLabs material is curated, for the shape only.
  - Counters as linear notation (`10000+40x20`) with a 15 s or 60 s step, so the expected values are the slopes and can be computed by hand.
  - `at` at least 2× the range window after the start.
  - One trap per check: summing before dividing, `by` against `without`, `rate` on a gauge, a `histogram_quantile` missing `le`.
- **Manifest.**
  - A real bug from the Kubernetes docs: a selector against template labels, a probe port against `containerPort`, a Service `targetPort` name, a missing memory limit, `volumeMounts` against `volumes`, `maxUnavailable` against replicas.
  - Pages: Labels and Selectors, Configure Liveness, Readiness and Startup Probes, Service, Resource Management for Pods and Containers.
  - The starter fails exactly the assertion that teaches; the other assertions guard against "fixes" that delete the probe (`exists`).
  - No YAML anchors.
  - The prompt describes the symptom ("never gets traffic"), not the fix.
- **Shell.**
  - An investigation of 2 to 4 steps from the Kubernetes "Debug Running Pods" and "Determine the Reason for Pod Failure" pages or the man pages (man7.org, `signal(7)`: 137 = 128 + 9).
  - SadServers is curated, for the shape only.
  - Outputs copy the real tool's columns and wording from the docs' examples.
  - Patterns cover the usual argument forms (`{-n,--namespace}`); fallbacks for `kubectl` and `journalctl`.
  - The answer is a name or a number found only by a non-obvious step.
- **Fact check:** the fresh agent gets each prompt, explanation and pitfall hint, each assertion label, and the cited source text, and confirms every claim about semantics with a quote. Expected results are machine-checked, so they are not fact-checked. For shell, it compares the output format against the docs' examples.

## 9. Slices

**Slice 1 (server, pure kinds): `manifest` and `shell`, the migration, session and mastery.**
- Files:
  - `packages/blocks/src/{page,answers,dataset,rules,index}.ts`, new `manifest.ts` and `shell.ts` with tests, `check-props.schema.json` regenerated, `package.json` (`yaml` 2.8.1);
  - `packages/study/src/{tables,attempts,datasets,pages,session,snapshot,progress,fixtures,index}.ts` with tests;
  - `packages/store` 0033 with its journal and snapshot;
  - `packages/contract/src/study.ts` and `contract.test.ts`;
  - `apps/api/src/router/study.ts` and `study.test.ts`.
- Tests:
  - every assertion op passing and failing;
  - the path grammar;
  - YAML caps: an alias refused, more than 4 documents, depth 21, 8,001 characters;
  - `runShell`: a match, `*`, `**`, `{a,b}`, command not found, a fallback, each filter, `grep -E` refused;
  - one test per new pure code;
  - **done when:** the mock's manifest solution is correct and the starter wrong (3 of 4); the mock's shell answer is correct and another pod is wrong; `putPage` refuses a manifest whose solution fails and a shell whose solution never shows the answer;
  - an AI caller gets the verdict with `recorded: false`;
  - session allowance tests (§6);
  - `drizzle-kit generate` shows no diff.

**Slice 2 (server): `sql`.**
- Files: `packages/blocks/src/sql.ts`; `packages/study/src/exercises.ts` and the pre-pass in `pages.ts`, `datasets.ts`, `attempts.ts`; `apps/api/src/exercises/{queue,sql-engine,sql-worker,engines}.ts`; `apps/api/package.json` (PGlite 0.6.1, pinned); `router/study.ts` (`engines`, `study.runExercise`); the app's main wiring.
- The first commit records F3's numbers.
- Tests (bun, real PGlite):
  - **done when:** the mock's query with `WHERE` is correct, without it is wrong with `cells` naming `n` for payments and the pitfall's hint, and `putPage` refuses the deliberately wrong reference (`reference_fails`) and a pitfall that passes;
  - `compareRows`: unordered, ordered, duplicates, NULL, tolerance, column order and names, `key` pairing;
  - **security suite:** `pg_sleep(10)` gives `query_timeout` in under 5 s and the worker recovers; `set_config('role', …)`, `pg_read_file`, `COPY … TO PROGRAM`, `INSERT`, a data-changing CTE, two statements and `CREATE EXTENSION` each give `query_failed`; a cross join of a million rows is cut at 1,000 with `truncated`; 10 calls at once give 8 served and 2 `engine_busy`; the app database is unchanged;
  - `patchPage` re-runs no unchanged engine check (a counting fake engine);
  - `dataset_changed`, `engine_unavailable`.

**Slice 3 (server): `promql`, after the spike.**
- Files: `tools/promql-wasm/`, `Taskfile.yml` (`promql:wasm`), a stage in `apps/api/Dockerfile`, `.gitignore`, `apps/api/src/exercises/promql-*.ts` (or `promtool.ts`), `packages/blocks/src/promql.ts`, kind `metrics`.
- Tests:
  - `expandValues` and `compareVector` (pure, always run);
  - the engine tests run when `PROMQL_WASM` exists (`describe.skipIf`), and the slice is accepted only after running them once with it;
  - **done when:** the `sum by (instance)` query is right, plain `rate` is wrong with the hint "four series", and a wrong reference is refused;
  - `MaxSamples` and the deadline stop `rate(x[1y:1ms])`.

**Slice 4 (web).**
- **4a**, after slice 1: `code.tsx`, the manifest view, `terminal.tsx`.
- **4b**, after slices 2 and 3: the SQL and PromQL views and the result table.
- Also: `items.tsx`, `StudySession.tsx`, `session.ts`, `study.css`, `scripts/study-seed.ts` (seeds the four mock exercises).
- Tests with happy-dom:
  - Tab inserts two spaces, and Esc then Tab leaves;
  - the result area exists before Run;
  - a verdict with `cells` draws struck expected values only in those cells;
  - "Show expected result" appears only after a recorded answer;
  - the terminal history;
  - a shell verdict never contains `accept`.

**Slice 5 (skill):** `SKILL.md` and `writing.md` as §8 (the manifest and shell parts can land with slice 1); the plan gains L38 to L41 as proposed; `AGENTS.md` records the engines, the WASM build step and `study.runExercise`.

**By hand in the browser** (throwaway database from `study-seed.ts`, at 390, 768 and 1280 px, `agent-browser` shots):
1. Each of the four exercises answered right and wrong, matching `exercises.html`'s states.
2. SQL at 390: type a query with the phone keyboard (no zoom on focus), Run, scroll the result table sideways inside itself, Check from the pinned dock.
3. A query that times out: the message, then the next Run works.
4. Manifest: Run tests turns the probe line from fail to pass; Check records.
5. Shell: `kubectl get pods`, a `describe | grep -A3 "Last State"`, a typo ("command not found"), then the answer.
6. A 30-minute session holding two hands-on items, end to end at 390 and 1280.
7. The scripted checks: no sideways page scroll; Run, Check and Run tests move no element above the result; 44 px targets.

Every slice ends with `bun run typecheck`, `bun run lint` and `bun run test` passing, and a fresh session's review.

## 10. Open questions for the user

1. **Run before Check.** May you run your SQL or PromQL and see your own rows as often as you like, with only "Check" counting? Recommended: yes. It is what you would do with a database at hand in an interview. Run never says right or wrong.
2. **After a wrong answer, show the expected result?** Recommended: behind a "Show expected result" button after the answer is recorded. Before that the page shows only which of your rows are off and how many are missing (the expected result is hidden in the UI, readable in the page's data: see "Built differently (review fixes)" 12).
3. **PromQL until the evaluator exists.** If the in-app PromQL engine is not ready, should PromQL exercises appear as "pick the right query" questions in the meantime? Recommended: yes.
4. **How many hands-on exercises per session.** Recommended: one per 12 minutes (none in 5 minutes, one in 12, two in 30), placed after videos and before quick questions.
5. **Syntax colours in the editor.** Recommended: none for now (plain monospace, a lighter page). Add them later only if typing feels hard without them.

## Not in ST5

- graphs of a PromQL range query;
- `EXPLAIN` and index exercises;
- multi-step shell state (a command changing later outputs);
- a real cluster to repair;
- engine-backed checks inside playlists and readings;
- deleting datasets.

## Built differently (slices 1 and 2, server side, 2026-12-03)

Built in the `study-st5` worktree: `manifest`, `shell` and `sql`, migration 0033, sessions and mastery, the SQL engine and `study.runExercise`, and the manifest, shell, SQL and PromQL-as-choice parts of the skill. `promql` (slice 3) and the web (slice 4) are not built.

### F3: what PGlite 0.6.1 does (measured on this machine, Bun 1.4.4 and Node 26.13.1)

| Question | Answer |
|---|---|
| Postgres version | **19.0** ("PostgreSQL 19.0 (PGlite 0.6.1) on wasm32-unknown-emscripten"), not 17 |
| Start of an in-memory instance | 475 to 630 ms from nothing (it runs initdb); 40 to 80 ms when restored from a dumped data directory (`loadDataDir`, about 40 MB) |
| Memory | 200 MB of WASM memory per instance at start. The process grows by 0.45 to 1 GB while an instance lives (compiled WASM included). In a worker under Bun it drops back to about 50 MB when the worker is terminated; under Node the process keeps about 550 MB. Twelve create-and-close cycles in one worker do not grow it |
| `statement_timeout` | **Does not fire.** `pg_sleep(3)` with a 1 s timeout ran 3 s; an infinite recursive CTE never stopped. So the hard deadline, which stops the engine, is the only CPU control. (Wrong, found in review: under Bun `worker.terminate()` returns but the thread busy inside the WASM keeps running, a full core and its memory, and its promise never settles; under Node it stops in milliseconds. The engine is now a child process killed with SIGKILL: "Built differently (review fixes)" 3) |
| `temp_file_limit`, `work_mem` | `temp_file_limit` holds: an infinite recursive CTE stops with "temporary file size exceeds temp_file_limit (16384kB)". Both are set before `SET LOCAL ROLE` (a non-superuser may not set `temp_file_limit`) |
| Several statements in `query()` | Refused: "cannot insert multiple commands into a prepared statement" |
| Type parsers | The defaults turn `date` and `timestamp` into JS dates (a timestamp read in local time), `int8` into a number and `numeric` into a string. The worker passes an identity parser for every `pg_type` OID (637) per query, so the host gets Postgres's own text |
| In a worker thread | Works in `node:worker_threads` under Bun and under Node (the `.ts` worker file runs on Node's type stripping); loads its WASM from its own files with `fetch`, `WebSocket` and `XMLHttpRequest` deleted first. Now run as a child process (`child_process.fork`), which works the same under both |
| File system | Emscripten's in-memory one only (`/pglite`, `/home`, `/tmp`, `/dev`, `/proc`); `/etc/passwd` does not exist in it. The only extension available is `plpgsql` |
| `COPY … TO PROGRAM` as superuser | Answers with no error and no rows, and the instance then hangs on the next statement. A learner can never send it (a cursor takes only a query), and each query has its own instance |

### The security probes (`apps/api/src/exercises/sql-engine.test.ts`, real PGlite in a real worker)

Each answers `query_failed` with the message given, unless noted:

| Probe | Result |
|---|---|
| `set_config('role', 'postgres', false)` | permission denied for function set_config (revoked) |
| `pg_read_file`, `pg_read_binary_file`, `pg_ls_dir`, `pg_stat_file`, `lo_import`, `lo_export`, `pg_reload_conf`, `pg_terminate_backend` | permission denied (revoked; most are superuser-only already) |
| `pg_sleep(10)`, `pg_sleep_for` | permission denied, at once (revoked, so they cannot hold the engine) |
| `lo_create(0)`, `SELECT … FOR UPDATE` | cannot execute in a read-only transaction |
| `dblink(...)` | function does not exist (no extension) |
| `COPY … TO PROGRAM`, `COPY` to or from a file, `CREATE EXTENSION`, `ALTER SYSTEM`, `SET`, `RESET ROLE`, `INSERT` | syntax error: a cursor takes only a `SELECT`, `VALUES` or `TABLE` |
| `SELECT … INTO` | SELECT ... INTO is not allowed here |
| A data-changing CTE (`INSERT`, `UPDATE`, `DELETE`) | DECLARE CURSOR must not contain data-modifying statements in WITH |
| Two statements, `select 1; commit`, `select 1; reset role; …` | cannot insert multiple commands into a prepared statement |
| `public.study_pages` (the app's table name) | permission denied for schema public: the engine's own empty schema; the app's database is not reachable at all |
| `current_user` | `learner` (session user `postgres`) |
| A CPU-bound cross join that never yields | `query_timeout` in under 5 s; the next query runs on a new worker |
| An infinite recursive CTE | stopped by `temp_file_limit` (or the deadline) |
| A million-row cross join | cut at 1,000 rows, `truncated` |
| 500 rows of 1,000 characters | cut at 256 KB of text, `truncated` |
| Fresh database per query | two queries see the same `txid_current()` and the first one's advisory lock is gone in the second; a write is refused and the data unchanged |
| Another dataset | its tables only; the previous dataset's tables do not exist |
| 10 calls at once | 8 served, 2 `engine_busy` |
| Past the per-minute limit | `engine_busy` for answers and runs; page gates are not counted |
| The worker file | imports only PGlite, never `@exporter/*`, `postgres`, `drizzle-orm`, `process.env` or `node:fs` (a test reads it); the engine's process is started with an empty environment (a test starts a stand-in with the engine's own spawn and reads its environment: no key) |
| Host files as the superuser | a dataset's statements run as the superuser: `pg_ls_dir('/')` lists only `dev`, `home`, `pglite`, `proc` and `tmp` (Emscripten's in-memory file system), and `pg_read_file('/etc/hosts')` finds no such file |

### Choices that differ from the design

1. **A fresh database per query, not per dataset.** The worker builds a template per dataset once (a base data directory with the role and the revokes, the dataset loaded, then dumped) and restores a new instance from it for every query, closing it afterwards (about 50 ms). This replaces "rebuild after 200 evaluations": nothing a query does can reach the next one, and the 512 MB recycle rule only guards against a growing WASM heap.
2. **No `statement_timeout`** (it does not fire, F3). The 4 s deadline per query terminates the worker; the 1,000 ms reference limit is measured inside the worker around `DECLARE` and `FETCH`.
3. **More revokes than the design lists:** `pg_ls_dir`, `pg_stat_file`, `pg_sleep_for`, `pg_sleep_until`, `pg_reload_conf`, `pg_terminate_backend`, `pg_cancel_backend`, and `revoke all on schema public from public`. Consequence: `pg_sleep(10)` is refused at once (`query_failed`), not stopped (`query_timeout`); the deadline test uses a CPU-bound cross join instead.
4. **The queue holds 8 jobs counting the running one**, so 10 calls at once give 8 served and 2 busy, as the design's test says. The per-minute limit counts each query of an answer or a run; an answer runs the user's query first and the pitfalls only when it is wrong. (Changed in review: two budgets, see "Built differently (review fixes)" 4.)
5. **Budgets:** a dataset's load test has 3 s; a run may take 8 s to build its dataset's template before its first query; the page pre-pass has 20 s; the engine stops after 2 idle minutes (10 before the review).
6. **Migration 0033 also allows `promql` attempts and `metrics` datasets** (constants `RESERVED_ATTEMPT_KINDS` and `RESERVED_DATASET_KINDS` beside the kinds in `packages/study/src/tables.ts`), so the PromQL task needs no migration. The app still refuses both until that task adds them. No table or column is added, so `READONLY_EXCLUDED` and the grant-level test are unchanged; a test applies 0033 to the 0032 state with a page, cards, a series dataset, a check answer and a drill run, and a second `drizzle-kit generate` gives no diff.
7. **The pre-pass skips a check that is byte-identical to the stored one** (datasets in use cannot change, so their `updated_at` need not be compared then). `dataset_changed` compares the `updated_at` the pre-pass saw with the one in the transaction. `patchPage` reads the page, prepares, then checks in the lock that the page is still that version; it starts over once and then answers `version_conflict`.
8. **`engine_busy` is a refusal code too**: the pre-pass gives it per check when the queue is full. `study.putDataset` of a `sql` dataset with no engine is refused as `engine_unavailable`.
9. **`study.runExercise` rows are canonical cells** (numbers, booleans, ISO times), at most 50, with `rowCount` the rows returned (at most 1,000). A failed query in `study.answer` is a `bad_answer` refusal whose message ends "(at character N)"; `study.runExercise` returns the position as a field.
10. **The session item of a `sql` or `shell` check carries `dataset: { id, name, title, kind, data }`**, and `failedChecks` in `study.progress` carries `kind`. The router maps `EngineBusy` to 429 `engine_busy` and an `engine_unavailable` refusal to 503.
11. **The web (minimum):** the topic page shows one line for an exercise check, and `startSession` leaves hands-on checks out of the player. `gradeCheck` now pulls `yaml` into the main web chunk; the subpath `@exporter/blocks/manifest` exists for slice 4 to load it lazily.
12. **`pageWritingRules()` grew from about 40,000 to 55,000 characters**, mostly because the Check line repeats the `why` union once per kind.
13. **From `packages/blocks`:**
    - `yaml` 2.8.1 has no `maxAliasCount` parse option (it is a `toJS` option and did not refuse a scalar alias), so the parser walks the document and refuses aliases and non-core tags itself, with their line. YAML 1.1 is confirmed: `on`, `no`, `yes`, `off`, `y` and `n` are booleans; `1:30` is 90, `010` is 8, a bare date is a date.
    - Empty documents are skipped; the 4-document cap counts the others.
    - The dataset gate is `shellDatasetRules(props, dataset, at)`; the dataset's own pattern rules run in `checkDataset("shell")`. A solution command counts as matching only when its filters are accepted too. `runShell` takes the history as an optional third argument, so `history` works and the function stays pure. `shell_answer_given` matches whole words, so "9" does not match inside "19".
    - `SqlVerdict` has `duplicateColumns`; when the columns do not match, rows are not compared and `marks` is empty. `tolerance` is absolute on top of the 1e-9 relative slack.
    - `canonicalExpected` reads strings by their look (timestamps with or without a zone; JSON objects and arrays). Changed in review: by the returned column's type, see "Built differently (review fixes)" 11.
    - `sql` dataset cells take text up to 500 characters and arrays as `jsonb`.
    - Extra structural rules: a repeated primary key tuple (`duplicate_key`); a key column missing or nullable (`invalid_dataset`); a pitfall equal to another (`pitfall_duplicate`); a `quantity` or `count` with no bound or min above max (`invalid_block`); a repeated assertion key (`duplicate_key`).
    - The required fields per kind for `shape` are in `SHAPES` in `manifest.ts`.
    - The mock's shell solution ends with `kubectl describe pods -n checkout | grep -B9 OOMKilled`, because the answer is the pod's name and the mock's `grep -A3 "Last State"` output does not show it.
14. **Memory headroom.** WASM memory is outside the worker's heap limits, and PGlite's build caps it at 2 GB (32,768 pages), which cannot be lowered without rebuilding PGlite. A query can grow its instance to that cap within the deadline: `string_agg` of 800 MB fails safely with Postgres's "out of memory", but the process reached about 2.7 GB on the way. The worker samples its WASM memory after every query and the host replaces a worker that passed 512 MB after the job (tested). So the bound is one instance at a time, at most 2 GB of WASM memory plus about 0.5 GB of the instance's code. The design's 768 Mi for `api.resources` is too low: proposed 3 Gi for the API when SQL exercises are on, and `SQL_EXERCISES=off` where that is not available (the chart now sets it; measured numbers in "Built differently (review fixes)" 2).
15. **After a fresh review:** a result the engine cut (`truncated`) is never graded correct; a pitfall that did not run gives no hint; a text longer than 200 characters is cut with "…" so it never equals an expected value; `dataset_changed` also fires for a dataset the pre-pass did not see (one created in the meantime), so no check is stored unproven; `putPage` checks in the lock that the page is still the version the pre-pass compared with, and starts over once, as `patchPage` does; an AI caller's page write counts its engine evaluations toward the per-minute limit, so an agent resending pages cannot starve the user's answers. Not changed then: rows were still matched greedily (the design's rule); changed in review, see "Built differently (review fixes)" 6.

### For the later tasks

- **PromQL (slice 3):** add `promql.ts` and the `metrics` dataset in `packages/blocks` (`DATASET_KINDS`, `datasetSchemas`, `ENGINE_CHECK_KINDS`, the `metrics_*` codes in `PAGE_REFUSALS`), `promql` in `HANDS_ON_KINDS` and `MINUTES` (3) in `packages/study/src/session.ts`, `Engines.promql` and its branch in `prepareExercises`, `gradeSqlAnswer`'s counterpart and `runExercise`, the answer, verdict and run result in the contract, and the engine in `apps/api/src/exercises/` behind the same `EngineQueue`. The database already allows both kinds: no migration.
- **The web (slice 4):** remove `playable` from `apps/web/src/pages/study/session.ts` and the placeholder in `StudyBlocks.tsx`; the shapes are the contract's `StudyVerdict` (`sql`, `manifest`, `shell`), `StudyRunExerciseOutput` and the session item's `dataset`; `runShell` and `gradeManifest` give the terminal and "Run tests" locally.

## Built differently (slice 4, the web, 2026-12-04)

1. **`yaml` out of the main chunk took a package change.** A dynamic `import()` of `manifest.ts` could not split it off: the `@exporter/blocks` barrel imports it statically. So the web reads stored pages with `readPage` (the shape only; the API already ran the gates) and grades light checks with `gradeLightCheck`, and `manifest.ts` imports its parser from `#yaml` (`package.json` `imports`): the `yaml` package on the server and in tests, a stand-in in the browser that `@exporter/blocks/manifest` (`manifest.browser.ts`) fills once it has loaded `yaml`. Main chunk 341.1 kB gzipped before, 316.0 kB after; the manifest chunk 31.6 kB.
2. **Home previews gained `handsOn`** (hands-on checks apart from `checks`), so the contents line says "2 hands-on exercises".
3. **Drafts.** In the player the typed query, YAML or shell answer and the terminal lines live in the stored session (`draft`, cleared when the player moves on); on a topic page in `localStorage` under `exporter.study.draft.<topic>.<block>`. The terminal is pure, so its lines are run again on a reload.
4. **Layout.** The result area is a fixed box (`clamp(15rem, 46vh, 30rem)`; beside the editor, as tall as the editor's column) that scrolls inside, with "Your rows" and "Check" tabs once both exist; the manifest's assertion details hold two lines and its verdict box holds its longest text from the start; Run and Check are pinned at the bottom of an exercise in the player at every width (an exercise is taller than a laptop screen), and are 44 px with a mouse too. The dataset's tables are real tables (name, type under each column, six sample rows, "Show all"), not the mock's preformatted text.
5. **The mock's 1e12 `generate_series`** is stopped at once by `temp_file_limit` (a `query_failed` with Postgres's message), not by the deadline; the CPU-bound cross join of the engine tests gives `query_timeout` in 4.3 s.
6. Key hints are hidden under `(hover: none)`, `(pointer: coarse)` or below 640 px on the exercises.

## Built differently (review fixes, 2026-12-04)

After a fresh review of slices 1 to 4. Measured on this machine (Bun 1.4.4, Apple silicon); "total" is the API process plus the engine process, by `ps`.

1. **Every text the engine sends is capped, and Postgres's reply is read as it streams.** `select repeat('x', 100000000)::int` used to answer a 100 MB error message and take the process past 4.5 GB. Two causes: Postgres logged the error with its whole message to its server log, which PGlite's stderr turned into JS strings several times its size (3.7 GB of the 4.6 GB), and PGlite's protocol reader held the whole message. Now the worker sets `log_min_messages` and `log_min_error_statement` to `panic` (as the superuser, before `SET LOCAL ROLE`), and reads the reply with `execProtocolRawStream` and a reader of its own (`Reply` in `sql-worker.ts`): an error field keeps its first 2,000 characters plus "…" (the position is kept), a data row too big for what is left of the 256 KB text cap is skipped unread, and nothing past the caps becomes a JS value. Every message to the host goes through `post()`: the dataset's load error and the engine's failure text are cut to 2,000 characters, and an outcome heavier than 1 MB as JSON is replaced by a refusal. Column names are at most 63 bytes (Postgres's `NAMEDATALEN`). No Postgres setting bounds a single value: `work_mem` bounds sorts and hashes, not `repeat()`, and a value can grow to 1 GB (`MaxAllocSize`) inside the 2 GB WASM cap; `temp_file_limit` refuses a 100 MB value returned through the cursor (it is spooled to a temporary file), but not one built and refused inside an expression.
2. **Memory, measured** (`SQL_EXERCISES` on, after the fixes):

   | Moment | Total resident | API process |
   |---|---|---|
   | Idle, before the first SQL query (no engine process) | 53 MB | 53 MB |
   | After a normal query (engine process alive) | 1,019 MB | 50 MB |
   | 100 MB error probe: peak / after | 1,480 MB / 52 MB (engine replaced: its WASM memory passed 512 MB) | 51 MB |
   | 250 MB error probe: peak / after | 1,876 MB / 52 MB (replaced) | 50 MB |
   | After the idle stop | 57 MB | |

   Before the fixes, in a worker thread: 4,595 MB peak on the 100 MB probe (the message came back whole, 100,000,041 characters) and 5,615 MB on the 250 MB probe (which hit the 4 s deadline). The 0.8 to 1.2 GB the review saw "idle" was an engine left alive: it lived 10 minutes after its last query. Now it lives 2 minutes, and its memory goes with its process.
3. **The engine is a child process, not a worker thread.** Under Bun, `worker.terminate()` does not stop a thread busy inside WASM: after a timed-out cross join the thread kept a full core and about 600 MB, its promise never settled and no `exit` came, so each timed-out query leaked a runaway thread. `sql-engine.ts` now forks `sql-worker.ts` (`child_process.fork`, IPC with JSON, empty environment, no output, `--max-old-space-size=256` on Node only) and stops it with SIGKILL, which ends it at once and gives its memory back. Every stop (the deadline, the recycle, the idle stop) is awaited inside a queue turn, so two engine processes never overlap; the idle stop takes a queue turn of its own. A process is replaced after its job when it failed the job (the catch path skipped this before), its WASM memory passed 512 MB, or its resident size passed 1.25 GB (it reports both in `done` and `loaded`). The JS heap limit holds on Node only and WASM memory is outside it anyway, so these caps and the caps of 1 are the real bounds. The access rule's ban on `node:child_process` covers packages and `apps/worker`, not `apps/api`. The design's §3 table says "worker" and `worker.terminate()`; read "engine process" and SIGKILL.
4. **Two budgets.** AI callers (`mcp`, `chat`, `agent`) have their own per-minute budget of 30 engine queries (their answers, runs, page gates and dataset loads, a load counting as one) and hold at most half the queue's 8 places; the user's answers and runs from the page or the CLI have 60 a minute and the other places, so AI load never refuses them; their page gates and loads are not counted. A budget is checked on arrival and counted when the job starts, so a wait that ends in a refusal costs nothing. `SqlEngine.run` takes `budget: "owner" | "ai" | "none"` instead of `limited`, and `load` takes a budget too.
5. **A wrong answer is never lost to its hint:** when the pitfalls cannot run (the engine busy or failing), the answer is graded with no hint and recorded.
6. **Rows pair by maximum matching under a tolerance:** exact matches first, then a maximum bipartite matching within the tolerance, so expected `[[1.0],[2.0]]` with tolerance 0.6 accepts `[[1.5],[1.0]]`. Under `ordered` a row tries the expected row at its own position first, and a result that matches only as a multiset is `orderWrong` (expected `[[1.0],[1.4]]`, tolerance 0.5, `[[1.4],[1.0]]` is wrong).
7. **The caret:** the worker keeps the space before the user's query (it trims only the end), so Postgres's position counts from their first character, blank lines included; `caretAt` reads that position in characters (code points), so an emoji before the mistake no longer moves the caret.
8. **An answer sent again in the same session** returns the stored attempt before anything is graded, so a repeated `sql` answer does not run the engine.
9. **The shell gate** finds the first accepted answer in the solution's output as a whole word (accept `1` against output `10` is `reference_fails`).
10. **The pre-pass runs only for a page `checkPage` accepts,** and never more than 6 (`ENGINE_CHECKS_MAX`) checks.
11. **An expected string is read by the returned column's type:** a timestamp or jsonb column reads it as that type, a text column compares it as written, so a text column holding `2024-01-01 10:00` or `{"a": 1}` equals that expected string. With no column of that name, the old reading by look applies.
12. **Answers are in the page's data before they are earned, declared not stripped.** `getPage` and `nextSession` send a check's `solution`, `expected`, `pitfalls` and a shell check's `accept` to the browser, as they already send a choice check's right option. This app has one user studying for themself: the expected result is hidden in the UI, readable in the page's data.
13. **With SQL exercises off** (`SQL_EXERCISES=off`, as in the cluster, whose chart sets it because the API pod has 768Mi): the engine costs nothing; sessions and home previews leave `sql` checks out (`nextSession` and `home` take `{ sql: boolean }`, which the router passes from its engines); `study.getPage` carries `sqlExercises`, and the topic page shows a `sql` exercise's prompt with "SQL exercises are switched off on this server." instead of the editor, Run and Check; `putPage` and `patchPage` refuse only new or changed `sql` checks (`engine_unavailable`): one left as stored was proven at its own save, and its dataset cannot have changed since (`dataset_in_use`), so an edit to another block goes through. `putDataset` of a `sql` dataset is still refused. The engine starts on the first SQL job (a test checks no process exists before), as before.
14. **Tests that could not fail are replaced:** "the app's database is unchanged" is removed (the engine never had a way to reach it); the engine's process environment and the superuser's view of `/` are tested instead (security probes table above).

## Built differently (start-up deadline, 2026-12-04)

Found on GitHub Actions: seven tests of "study exercises (Postgres, real PGlite)" failed with `sql_dataset_load_failed: … the dataset took longer than 3000 ms to load`, and passed on this machine.

1. **What the deadlines covered.** The engine process starts on the first job, and the host armed the job's deadline the moment it forked it. So `study.putDataset`'s 3,000 ms load deadline covered the spawn, Bun loading the worker, importing PGlite, compiling its WASM and initialising Postgres in the first instance, building the base template, and only then restoring it, running the dataset's statements and dumping the template. A run's 8,000 ms setup deadline covered the same start before its dataset's template. On this machine the start is about 0.6 s (the first `new PGlite()`) and a load after it about 0.1 s; on the CI runner the first engine test took 6.3 s. A timed-out load kills the process, so the next load started cold again and timed out too: every later test of the file failed the same way. The same would happen on any slow or busy machine to the first SQL exercise after the engine was idle, recycled or replaced, reported as the learner's query or the agent's dataset being too slow.
2. **Starting has its own deadline.** The worker, once it starts, loads PGlite and builds the base template, then sends `{ type: "ready" }`. The host sends no job before that, and a job's deadlines (load 3,000 ms, setup 8,000 ms, query 4,000 ms, as designed) start only then. Starting has its own `startMs`, 30 s by default: past it the process is killed (SIGKILL, awaited inside the queue turn, as for a job past its deadline) and the job is refused with `EngineUnavailable` (in `packages/study`, beside `EngineBusy`), which the router answers as `SERVICE_UNAVAILABLE` with `reason: "engine_unavailable"` and `retry: true`, the message saying the engine did not start within 30 s. A process that exits before it is ready is refused the same way. It is not a query outcome, not `sql_dataset_load_failed` and not a page refusal (`prepareExercises` passes it on), and nothing is recorded.
3. **Waiting.** The start happens inside the turn of the job that needed it, so the jobs behind wait in the queue by its own rules (at most 8 held, 10 s longest wait), and the queue cannot be held longer than the start deadline plus the job's own. The per-minute budgets are unchanged: a job refused because the engine did not start was counted when it started its turn, as before.
4. **Every path that starts a process pays the start under `startMs`:** the first job, the job after the idle stop, after a job that failed or timed out, and after a replacement for memory. The first restore of a dataset's template is inside the job's deadline as before, but no longer pays for the base template. `close()` also kills a process that is still starting.
5. **The page.** A `study.answer` or `study.runExercise` refused with `retry: true` says "The SQL engine did not start in time (the server may be busy). Your query is kept: try again in a moment.", not that SQL exercises are switched off. "Running…" does not say the engine is starting: the call is one request and the page cannot tell a start from a query without a status call, so this is left as it is.
6. **Tests.** Fixture engines in `apps/api/src/exercises/fixtures/`: `slow-start-engine.ts` is busy for 1.5 s before it is ready, and a run and a load with 300 ms deadlines pass; `never-ready-engine.ts` never is, and with `startMs` 500 the job is `EngineUnavailable` and the process is gone. The router test answers an engine that did not start as 503 `engine_unavailable` with `retry: true` and stores no dataset. The engine tests that may start cold allow 60 s (90 s for the heavier probes), the router's 60 s. Reproduced by pointing the router test's engine at the real worker behind a 4 s CPU-bound start: before the change all 8 tests failed with the CI's message; after, all 8 pass.
