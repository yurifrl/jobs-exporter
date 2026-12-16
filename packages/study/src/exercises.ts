// Exercises the server checks (ST5, docs/designs/study-st5.md §2 and §3):
// what the study package needs from the engines, given by the caller as it
// gives the tracker (the engines run untrusted queries in a child process,
// which packages may not start, so they live in `apps/api/src/exercises/`);
// the engine pre-pass of a page write (L40), which runs before the page's
// transaction and lock, never inside them; and the engine side of an answer
// and of a run.
import {
	type Cell,
	canonicalCell,
	checkPage,
	ENGINE_CHECKS_MAX,
	gradeSql,
	type PageDocument,
	type PageProblem,
	pageShape,
	problem,
	type RefusalCode,
	type SqlDataset,
	type SqlRawResult,
	type SqlStatement,
	type SqlVerdict,
	sqlLoadPlan,
} from "@exporter/blocks";
import { type DatasetRow, datasetsByIds } from "./datasets.ts";
import type { Db } from "./db.ts";
import { type Block, sameJson, shapedBlocks } from "./page-document.ts";
import { StudyRefusal } from "./refusal.ts";
import { AI_CALLERS, type StartedBy } from "./tables.ts";

export type { SqlStatement };

/** One query's outcome: its rows, or why it gave none. */
export type SqlRun =
	| { ok: true; result: SqlRawResult; ms: number }
	| {
			ok: false;
			code: "query_failed";
			message: string;
			/** 1-based character position in the query, when Postgres gives one. */
			position?: number;
	  }
	| { ok: false; code: "query_timeout"; message: string };

/**
 * Whose per-minute budget a call counts toward: "owner" (the user's answers and
 * runs from the page or the CLI), "ai" (an AI caller's answers, runs, page
 * gates and dataset loads; AI callers also hold at most half the engine's
 * places), or "none" (the user's page gates and loads, bounded by their own caps).
 */
export type EngineBudget = "owner" | "ai" | "none";

/** The budget of a caller's answers and runs. */
export function budgetOf(startedBy: StartedBy): EngineBudget {
	return AI_CALLERS.includes(startedBy) ? "ai" : "owner";
}

/** The budget of a caller's page gates and dataset loads: an AI caller's count. */
export function gateBudgetOf(startedBy: StartedBy): EngineBudget {
	return AI_CALLERS.includes(startedBy) ? "ai" : "none";
}

export type SqlEngine = {
	/** Loads a dataset into a fresh database: null when it loads, else Postgres's message. */
	load(plan: SqlStatement[], budget?: EngineBudget): Promise<string | null>;
	/**
	 * Runs each query in a fresh database holding the dataset. `dataset` names
	 * the dataset and its version (`<id>@<updatedAt>`). Each query counts
	 * toward `budget`. Throws `EngineBusy` when the queue is full, the
	 * caller's places are taken or its budget is used up, and
	 * `EngineUnavailable` when the engine did not start in time.
	 */
	run(input: {
		dataset: string;
		plan: SqlStatement[];
		queries: string[];
		budget: EngineBudget;
	}): Promise<SqlRun[]>;
};

/** The engines this process has; a missing one refuses its kind (`engine_unavailable`). */
export type Engines = { sql?: SqlEngine };

/** The engine's queue is full, a call waited too long, or the per-minute limit is reached. */
export class EngineBusy extends Error {
	constructor(
		message = "engine_busy: the exercise engine is busy; try again shortly",
	) {
		super(message);
		this.name = "EngineBusy";
	}
}

/**
 * The engine could not take the job: its process did not start in time or
 * stopped while starting. Not a verdict on the query or the dataset, and
 * nothing is recorded; the caller may try again.
 */
export class EngineUnavailable extends Error {
	constructor(
		message = "engine_unavailable: the exercise engine is not running; try again shortly",
	) {
		super(message);
		this.name = "EngineUnavailable";
	}
}

/** The longest a reference solution may run. */
export const REFERENCE_MS_MAX = 1_000;
/** The whole engine pre-pass of one page write. */
export const PREPASS_MS = 20_000;

type SqlCheck = Extract<Block, { type: "Check" }>["props"] & { kind: "sql" };

/** The `sql` checks of a document whose shape holds, with their keys. */
function sqlChecks(document: unknown): [string, SqlCheck][] {
	if (!pageShape.safeParse(document).success) return [];
	return shapedBlocks(document as PageDocument).flatMap(([key, block]) =>
		block.type === "Check" && block.props.kind === "sql"
			? [[key, block.props as SqlCheck]]
			: [],
	);
}

/** The name the engine caches a dataset's template under: its ID and version. */
function datasetKey(row: DatasetRow): string {
	return `${row.id}@${row.updatedAt.toISOString()}`;
}

export type Prepared = {
	problems: PageProblem[];
	/** Each `sql` dataset the pre-pass used, with the `updated_at` it saw. */
	datasets: Map<number, Date>;
};

/**
 * The engine gate of a page write (L40): for every `sql` check of
 * `candidate` that differs from the same key in `current` (the stored page),
 * the reference solution must run within 1 s and give `expected`, and each
 * pitfall must run and must not. A check left as it was stored was proven at
 * its own save, and its dataset cannot have changed since (`dataset_in_use`).
 * A missing or non-`sql` dataset is left to `gatePage` (`dataset_unknown`).
 * A page `checkPage` refuses is refused for that without running anything,
 * and never more than ENGINE_CHECKS_MAX checks run. Runs with no
 * transaction and no lock; the whole pass has a 20 s budget.
 */
export async function prepareExercises(
	db: Db,
	engines: Engines,
	candidate: unknown,
	current: unknown,
	options: {
		budgetMs?: number;
		now?: () => number;
		/** Whose budget the evaluations count toward (an AI caller's write: "ai"). */
		budget?: EngineBudget;
	} = {},
): Promise<Prepared> {
	const prepared: Prepared = { problems: [], datasets: new Map() };
	const checks = sqlChecks(candidate);
	if (checks.length === 0) return prepared;
	const add = (code: RefusalCode, path: string, message: string) =>
		prepared.problems.push(problem(code, path, message));
	const rows = await datasetsByIds(
		db,
		checks.map(([, props]) => props.dataset),
	);
	// Every sql dataset as the pre-pass saw it, so the gate can tell one that
	// appeared or changed since (`dataset_changed`).
	for (const row of rows.values())
		if (row.kind === "sql") prepared.datasets.set(row.id, row.updatedAt);
	// The page is refused for its structure anyway: no engine work for it.
	if (!checkPage(candidate).ok) return prepared;
	const stored = new Map(
		pageShape.safeParse(current).success
			? shapedBlocks(current as PageDocument)
			: [],
	);
	const unchanged = (key: string, props: SqlCheck) => {
		const before = stored.get(key);
		return before?.type === "Check" && sameJson(before.props, props);
	};
	const engine = engines.sql;
	if (!engine) {
		// A stored check was proven at its own save, and its dataset cannot
		// have changed since: only a new or changed one needs the engine.
		for (const [key, props] of checks)
			if (!unchanged(key, props))
				add(
					"engine_unavailable",
					`/elements/${key}/props/kind`,
					`"${key}" is a new or changed sql check, and this server runs no SQL engine (SQL_EXERCISES is off); leave it as it is stored, or write it as a choice check`,
				);
		return prepared;
	}
	const now = options.now ?? (() => performance.now());
	const deadline = now() + (options.budgetMs ?? PREPASS_MS);
	for (const [key, props] of checks.slice(0, ENGINE_CHECKS_MAX)) {
		const at = `/elements/${key}/props`;
		const row = rows.get(props.dataset);
		if (row?.kind !== "sql") continue;
		if (unchanged(key, props)) continue;
		if (now() >= deadline) {
			add(
				"engine_timeout",
				at,
				`"${key}" was not checked: the page's exercises took longer than ${(options.budgetMs ?? PREPASS_MS) / 1000} s; send fewer changed sql checks at once`,
			);
			continue;
		}
		let runs: SqlRun[];
		try {
			runs = await engine.run({
				dataset: datasetKey(row),
				plan: sqlLoadPlan(row.data as SqlDataset),
				queries: [props.solution, ...props.pitfalls.map((p) => p.query)],
				budget: options.budget ?? "none",
			});
		} catch (error) {
			if (!(error instanceof EngineBusy)) throw error;
			add("engine_busy", at, `"${key}" was not checked: ${error.message}`);
			continue;
		}
		const [solution, ...pitfalls] = runs;
		if (!solution?.ok) {
			if (solution?.code === "query_timeout")
				add(
					"reference_slow",
					`${at}/solution`,
					`"${key}": the solution did not finish (${solution.message}); a reference runs in at most ${REFERENCE_MS_MAX} ms`,
				);
			else
				add(
					"reference_error",
					`${at}/solution`,
					`"${key}": the solution fails on dataset ${row.id}: ${solution?.message ?? "no outcome"}`,
				);
		} else if (solution.ms > REFERENCE_MS_MAX) {
			add(
				"reference_slow",
				`${at}/solution`,
				`"${key}": the solution took ${solution.ms} ms; a reference runs in at most ${REFERENCE_MS_MAX} ms`,
			);
		} else {
			const verdict = gradeSql(props, solution.result);
			if (!verdict.correct)
				add(
					"reference_fails",
					`${at}/expected`,
					`"${key}": the solution's result is not the expected one: ${describeDiff(verdict, props.expected)}`,
				);
		}
		pitfalls.forEach((run, i) => {
			const path = `${at}/pitfalls/${i}/query`;
			if (!run.ok)
				add(
					"pitfall_error",
					path,
					`"${key}": pitfall ${i} does not run: ${run.message}; a pitfall is a plausible wrong query that runs`,
				);
			else if (gradeSql(props, run.result).correct)
				add(
					"pitfall_passes",
					path,
					`"${key}": pitfall ${i} gives the expected result, so the dataset cannot tell it from the solution; add rows that expose the mistake`,
				);
		});
	}
	return prepared;
}

/** What differs, in words, from the verdict's own marks: for a refusal's message. */
function describeDiff(
	verdict: SqlVerdict,
	expected: { columns: string[]; rows: Cell[][] },
): string {
	const parts: string[] = [];
	if (verdict.duplicateColumns.length > 0)
		parts.push(
			`two columns named ${verdict.duplicateColumns.map((c) => `"${c}"`).join(", ")}`,
		);
	if (verdict.columns.missing.length > 0)
		parts.push(
			`missing columns ${verdict.columns.missing.map((c) => `"${c}"`).join(", ")}`,
		);
	if (verdict.columns.extra.length > 0)
		parts.push(
			`unexpected columns ${verdict.columns.extra.map((c) => `"${c}"`).join(", ")}`,
		);
	if (verdict.columns.ok) {
		if (verdict.rowCount.got !== verdict.rowCount.expected)
			parts.push(
				`${verdict.rowCount.got} rows, ${verdict.rowCount.expected} expected`,
			);
		const differing = verdict.cells.map((cell) => {
			const row = verdict.result.rows[cell.row] ?? [];
			const label = row
				.map((v, c) => [verdict.result.columns[c], v] as const)
				.filter(([name]) => name !== cell.column)
				.map(([name, v]) => `${name} ${JSON.stringify(v)}`)
				.join(", ");
			const got = row[verdict.result.columns.indexOf(cell.column)];
			return `${cell.column} is ${JSON.stringify(got)} where ${label} (expected ${JSON.stringify(cell.expected)})`;
		});
		parts.push(...differing.slice(0, 5));
		const unexpected = verdict.marks.filter((m) => m === "unexpected").length;
		if (unexpected > 0) parts.push(`${unexpected} unexpected rows`);
		if (verdict.missing > 0)
			parts.push(`${verdict.missing} expected rows missing`);
		if (verdict.orderWrong) parts.push("the rows are in another order");
	}
	if (parts.length === 0)
		parts.push(`expected ${JSON.stringify(expected.rows)}`);
	return parts.join("; ");
}

function badAnswer(
	code: RefusalCode,
	message: string,
	path = "/answer",
): StudyRefusal {
	return new StudyRefusal("bad_answer", [problem(code, path, message)]);
}

/** The engine and the stored dataset an `sql` block needs, or a refusal. */
async function sqlSetup(
	db: Db,
	engines: Engines,
	block: string,
	props: SqlCheck,
): Promise<{ engine: SqlEngine; row: DatasetRow }> {
	const engine = engines.sql;
	if (!engine)
		throw new StudyRefusal("engine_unavailable", [
			problem(
				"engine_unavailable",
				"/block",
				`"${block}" is a sql check, and this server runs no SQL engine`,
			),
		]);
	const row = (await datasetsByIds(db, [props.dataset])).get(props.dataset);
	if (row?.kind !== "sql")
		throw badAnswer(
			"dataset_unknown",
			`"${block}"'s dataset ${props.dataset} is not a sql dataset`,
			"/block",
		);
	return { engine, row };
}

function runRefusal(run: Exclude<SqlRun, { ok: true }>): StudyRefusal {
	const at =
		run.code === "query_failed" && run.position !== undefined
			? ` (at character ${run.position})`
			: "";
	return badAnswer(run.code, `${run.message}${at}`, "/answer/query");
}

/**
 * Grades the user's query on a `sql` check: the engine runs it; when it is
 * wrong, the pitfalls run too, and the first whose rows equal the user's gives
 * the hint. A query that fails or times out is refused, not graded.
 */
export async function gradeSqlAnswer(
	db: Db,
	engines: Engines,
	block: string,
	props: SqlCheck,
	query: string,
	budget: EngineBudget,
): Promise<SqlVerdict> {
	const { engine, row } = await sqlSetup(db, engines, block, props);
	const input = {
		dataset: datasetKey(row),
		plan: sqlLoadPlan(row.data as SqlDataset),
		budget,
	};
	const [run] = await engine.run({ ...input, queries: [query] });
	if (!run) throw new Error("the SQL engine returned no outcome");
	if (!run.ok) throw runRefusal(run);
	const first = gradeSql(props, run.result);
	if (first.correct) return first;
	// The hint is a nicety: when the pitfalls cannot run (the engine is busy
	// or failed), the answer is graded with no hint rather than lost.
	let pitfalls: SqlRun[];
	try {
		pitfalls = await engine.run({
			...input,
			queries: props.pitfalls.map((p) => p.query),
		});
	} catch {
		return first;
	}
	// A pitfall that did not run stands in as null, so the hints keep their
	// pitfalls' positions.
	return gradeSql(
		props,
		run.result,
		pitfalls.map((p) => (p.ok ? p.result : null)),
	);
}

/** The rows `study.runExercise` shows: at most this many. */
export const RUN_ROWS_MAX = 50;

export type ExerciseRun = {
	result: {
		columns: string[];
		rows: Cell[][];
		rowCount: number;
		truncated: boolean;
	} | null;
	error: {
		code: "query_failed" | "query_timeout";
		message: string;
		position?: number;
	} | null;
	ms: number;
};

/** Runs the user's query on a `sql` check's dataset and shows their own rows, not compared. */
export async function runSqlExercise(
	db: Db,
	engines: Engines,
	block: string,
	props: SqlCheck,
	query: string,
	budget: EngineBudget,
): Promise<ExerciseRun> {
	const { engine, row } = await sqlSetup(db, engines, block, props);
	const started = Date.now();
	const [run] = await engine.run({
		dataset: datasetKey(row),
		plan: sqlLoadPlan(row.data as SqlDataset),
		queries: [query],
		budget,
	});
	if (!run) throw new Error("the SQL engine returned no outcome");
	if (!run.ok) {
		const { ok: _, ...error } = run;
		return { result: null, error, ms: Date.now() - started };
	}
	const { columns, rows, truncated } = run.result;
	return {
		result: {
			columns: columns.map((c) => c.name),
			rows: rows
				.slice(0, RUN_ROWS_MAX)
				.map((r) =>
					r.map((text, i) => canonicalCell(columns[i]?.oid ?? 0, text)),
				),
			rowCount: rows.length,
			truncated: truncated || rows.length > RUN_ROWS_MAX,
		},
		error: null,
		ms: run.ms,
	};
}
