// ST5 against Postgres, with a fake SQL engine (the real one, PGlite in a
// worker thread, lives in apps/api, which tests it): the engine pre-pass of a
// page write (L40), the shell and manifest gates, answers of each new kind,
// study.runExercise, sql datasets, and hands-on checks in sessions (L41).
// See slices 1 and 2 of docs/designs/study-st5.md.
import type { SqlRawResult } from "@exporter/blocks";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { answer, runExercise } from "./attempts.ts";
import { listDatasets, putDataset } from "./datasets.ts";
import {
	EngineBusy,
	type Engines,
	prepareExercises,
	type SqlEngine,
	type SqlRun,
} from "./exercises.ts";
import {
	FIXTURE_SHELL_DATASET,
	FIXTURE_SQL_DATASET,
	fixtureExercisePage,
} from "./fixtures.ts";
import { home } from "./home.ts";
import { deletePage, patchPage, putPage } from "./pages.ts";
import { progress } from "./progress.ts";
import { StudyRefusal } from "./refusal.ts";
import { nextSession } from "./session.ts";
import { loadSnapshot } from "./snapshot.ts";
import { type StartedBy, studyAttempts, studyDatasets } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const NOW = new Date("2026-12-03T12:00:00Z");
const T = "sql-indexes";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const SOLUTION =
	"SELECT service, count(*) AS n\nFROM incidents\nWHERE sev <= 2\nGROUP BY service";
const PITFALL =
	"SELECT service, count(*) AS n\nFROM incidents\nGROUP BY service";

/** Rows as the engine returns them: Postgres text, service text and n bigint. */
function counts(rows: [string, number][]): SqlRawResult {
	return {
		columns: [
			{ name: "service", oid: 25 },
			{ name: "n", oid: 20 },
		],
		rows: rows.map(([service, n]) => [service, String(n)]),
		truncated: false,
	};
}
const RIGHT = counts([
	["checkout", 2],
	["payments", 2],
	["search", 1],
]);
const ALL_ROWS = counts([
	["checkout", 2],
	["payments", 3],
	["search", 1],
]);

/**
 * A fake engine answering known queries (by their text, whitespace
 * collapsed) and counting its calls; anything else fails as Postgres would.
 */
function fakeEngine(
	answers: Record<string, SqlRun> = {},
	hooks: { onRun?: () => Promise<void> } = {},
): SqlEngine & { runs: string[][]; loads: number; budgets: string[] } {
	const known: Record<string, SqlRun> = {
		[SOLUTION]: { ok: true, result: RIGHT, ms: 3 },
		[PITFALL]: { ok: true, result: ALL_ROWS, ms: 3 },
		...answers,
	};
	const norm = (q: string) => q.replace(/\s+/g, " ").trim();
	const byText = new Map(Object.entries(known).map(([q, r]) => [norm(q), r]));
	const engine = {
		runs: [] as string[][],
		loads: 0,
		/** Each call's budget: `load:<budget>` or `run:<budget>`. */
		budgets: [] as string[],
		async load(_plan: unknown, budget = "none") {
			engine.loads += 1;
			engine.budgets.push(`load:${budget}`);
			return null;
		},
		async run(input: { queries: string[]; budget: string }) {
			engine.runs.push(input.queries);
			engine.budgets.push(`run:${input.budget}`);
			await hooks.onRun?.();
			return input.queries.map(
				(q) =>
					byText.get(norm(q)) ?? {
						ok: false as const,
						code: "query_failed" as const,
						message: `syntax error at or near "${q.split(" ")[0]}"`,
						position: 1,
					},
			);
		},
	};
	return engine;
}

async function refusal(promise: Promise<unknown>): Promise<StudyRefusal> {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(StudyRefusal);
	return error as StudyRefusal;
}

describe.skipIf(!databaseUrl)("exercises (Postgres, a fake SQL engine)", () => {
	const state = useDatabase();
	const tracker = fakeTracker();
	const as = (startedBy: StartedBy, engines: Engines = {}) => ({
		startedBy,
		now: NOW,
		timeZone: TZ,
		engines,
	});

	async function seed(engine = fakeEngine()) {
		const fixtures = await seedFixtures(state.db, tracker, NOW);
		const engines = { sql: engine };
		const sql = await putDataset(
			state.db,
			FIXTURE_SQL_DATASET,
			as("cli", engines),
		);
		const shell = await putDataset(state.db, FIXTURE_SHELL_DATASET, as("cli"));
		const primary = fixtures.sources.sql;
		const doc = (): Json =>
			structuredClone(
				fixtureExercisePage({ primary, sql: sql.id, shell: shell.id }),
			);
		const put = (
			document: unknown,
			startedBy: StartedBy = "cli",
			e = engines,
		) => putPage(state.db, tracker, { topic: T, document }, as(startedBy, e));
		return { engine, engines, sql, shell, doc, put, fixtures };
	}

	const codes = (error: StudyRefusal) => error.problems.map((p) => p.code);

	describe("the engine pre-pass of a page write (L40)", () => {
		test("a sql check whose solution gives expected and whose pitfall does not is stored, after one engine call", async () => {
			const { engine, doc, put } = await seed();
			const page = await put(doc());
			expect(page.version).toBe(1);
			expect(engine.runs).toEqual([[SOLUTION, PITFALL]]);
		});

		test("a deliberately wrong reference is refused as reference_fails, naming payments", async () => {
			const { doc, put } = await seed();
			const d = doc();
			d.elements["per-service"].props.solution = PITFALL;
			d.elements["per-service"].props.pitfalls = [
				{ query: SOLUTION, hint: "a hint" },
			];
			const error = await refusal(put(d));
			expect(error.reason).toBe("page_refused");
			const fails = error.problems.find((p) => p.code === "reference_fails");
			expect(fails?.path).toBe("/elements/per-service/props/expected");
			expect(fails?.message).toContain("payments");
			expect(fails?.message).toContain("n is 3");
		});

		test("a pitfall that gives the expected result is refused as pitfall_passes", async () => {
			const { doc, put } = await seed(
				fakeEngine({ "SELECT 'x'": { ok: true, result: RIGHT, ms: 1 } }),
			);
			const d = doc();
			d.elements["per-service"].props.pitfalls.push({
				query: "SELECT 'x'",
				hint: "same rows",
			});
			const error = await refusal(put(d));
			expect(codes(error)).toEqual(["pitfall_passes"]);
			expect(error.problems[0]?.path).toBe(
				"/elements/per-service/props/pitfalls/1/query",
			);
		});

		test("a solution that fails, one that is slow, and a pitfall that fails are each refused", async () => {
			const { doc, put } = await seed(
				fakeEngine({
					"SELECT slow": { ok: true, result: RIGHT, ms: 1500 },
					"SELECT stopped": {
						ok: false,
						code: "query_timeout",
						message: "stopped",
					},
				}),
			);
			const broken = doc();
			broken.elements["per-service"].props.solution = "SELEC nothing";
			broken.elements["per-service"].props.pitfalls[0].query = "SELEC other";
			expect(codes(await refusal(put(broken))).sort()).toEqual([
				"pitfall_error",
				"reference_error",
			]);
			const slow = doc();
			slow.elements["per-service"].props.solution = "SELECT slow";
			expect(codes(await refusal(put(slow)))).toEqual(["reference_slow"]);
			const stopped = doc();
			stopped.elements["per-service"].props.solution = "SELECT stopped";
			expect(codes(await refusal(put(stopped)))).toEqual(["reference_slow"]);
		});

		test("with no SQL engine a page holding a sql check is refused as engine_unavailable", async () => {
			const { doc, put } = await seed();
			const error = await refusal(put(doc(), "cli", {} as never));
			expect(codes(error)).toEqual(["engine_unavailable"]);
		});

		test("with no SQL engine an edit that leaves the stored sql checks as they were is written; a new or changed one is refused", async () => {
			const { doc, put } = await seed();
			await put(doc());
			const off = {} as never;
			const other = doc();
			other.elements["oom-pod"].props.prompt =
				"A pod in checkout keeps restarting. Find out why it was last terminated.";
			expect((await put(other, "cli", off)).version).toBe(2);
			const patched = await patchPage(
				state.db,
				tracker,
				{
					topic: T,
					ops: [
						{
							op: "replace",
							path: "/elements/oom-pod/props/explain",
							value: "Read the pod's last state.",
						},
					],
				},
				{ ...as("cli"), engines: {} },
			);
			expect(patched.version).toBe(3);
			const changed = doc();
			changed.elements["per-service"].props.prompt = "Count per service.";
			const error = await refusal(put(changed, "cli", off));
			expect(codes(error)).toEqual(["engine_unavailable"]);
			expect(error.problems[0]?.path).toBe("/elements/per-service/props/kind");
		});

		test("a busy engine is engine_busy, a dataset of another kind is dataset_unknown", async () => {
			const busy = fakeEngine();
			busy.run = async () => {
				throw new EngineBusy();
			};
			const { doc, put, shell } = await seed();
			expect(codes(await refusal(put(doc(), "cli", { sql: busy })))).toEqual([
				"engine_busy",
			]);
			const d = doc();
			d.elements["per-service"].props.dataset = shell.id;
			expect(codes(await refusal(put(d)))).toEqual(["dataset_unknown"]);
		});

		test("patchPage re-runs no unchanged sql check, and re-runs a changed one", async () => {
			const { engine, doc, put } = await seed();
			await put(doc());
			expect(engine.runs).toHaveLength(1);
			await patchPage(
				state.db,
				tracker,
				{
					topic: T,
					ops: [
						{
							op: "replace",
							path: "/elements/oom-pod/props/prompt",
							value: "Which pod was killed for memory?",
						},
					],
				},
				as("cli", { sql: engine }),
			);
			expect(engine.runs).toHaveLength(1);
			await patchPage(
				state.db,
				tracker,
				{
					topic: T,
					ops: [
						{
							op: "replace",
							path: "/elements/per-service/props/prompt",
							value: "Count sev 1 and 2 incidents per service.",
						},
					],
				},
				as("cli", { sql: engine }),
			);
			expect(engine.runs).toHaveLength(2);
		});

		test("a dataset changed while the pre-pass ran is dataset_changed", async () => {
			const later = new Date(NOW.getTime() + 1000);
			const { doc, put, sql } = await seed();
			const moving = fakeEngine(
				{},
				{
					onRun: async () => {
						await state.db
							.update(studyDatasets)
							.set({ updatedAt: later })
							.where(eq(studyDatasets.id, sql.id));
					},
				},
			);
			expect(codes(await refusal(put(doc(), "cli", { sql: moving })))).toEqual([
				"dataset_changed",
			]);
		});

		test("a dataset that appears after the pre-pass looked is dataset_changed, so no check is stored unproven", async () => {
			const { doc, put, engines, shell } = await seed();
			// The next dataset's ID, created while the first check runs.
			const late = shell.id + 1;
			const appearing = fakeEngine(
				{},
				{
					onRun: async () => {
						await putDataset(
							state.db,
							{ ...FIXTURE_SQL_DATASET, name: "incidents-later" },
							as("cli", engines),
						);
					},
				},
			);
			const d = doc();
			d.elements["per-service-late"] = structuredClone(
				d.elements["per-service"],
			);
			d.elements["per-service-late"].props.dataset = late;
			d.elements.page.children.splice(1, 0, "per-service-late");
			const error = await refusal(put(d, "cli", { sql: appearing }));
			expect(error.problems.map((p) => [p.code, p.path])).toEqual([
				["dataset_changed", "/elements/per-service-late/props/dataset"],
			]);
		});

		test("an AI caller's page write counts its evaluations toward the AI budget; the user's does not", async () => {
			const { doc, put, engine } = await seed();
			const limits: string[] = [];
			const run = engine.run.bind(engine);
			engine.run = async (input) => {
				limits.push(input.budget);
				return run(input);
			};
			await put(doc(), "mcp");
			const d = doc();
			d.elements["per-service"].props.prompt = "Count per service.";
			await put(d, "page");
			expect(limits).toEqual(["ai", "none"]);
		});

		test("a page refused for its structure is refused without running the engine", async () => {
			const { doc, put, engine } = await seed();
			// Seven sql checks: the shape holds, the page rules refuse it.
			const d = doc();
			for (let i = 2; i <= 7; i++) {
				const key = `per-service-${i}`;
				d.elements[key] = structuredClone(d.elements["per-service"]);
				d.elements[key].props.prompt = `Count per service (${i}).`;
				d.elements.page.children.push(key);
			}
			const error = await refusal(put(d));
			expect(codes(error)).toContain("too_many_engine_checks");
			expect(engine.runs).toEqual([]);
		});

		test("checks left when the 20 s budget runs out get engine_timeout", async () => {
			const { doc, engines } = await seed();
			const prepared = await prepareExercises(state.db, engines, doc(), null, {
				budgetMs: 0,
			});
			expect(prepared.problems.map((p) => p.code)).toEqual(["engine_timeout"]);
		});
	});

	describe("the pure kinds' gates", () => {
		test("a shell whose solution never shows the answer is refused as reference_fails", async () => {
			const { doc, put } = await seed();
			const d = doc();
			d.elements["oom-pod"].props.prompt =
				"One pod in checkout keeps restarting. Why was it last terminated?";
			d.elements["oom-pod"].props.answer = { accept: ["OOMKilled"] };
			d.elements["oom-pod"].props.solution = ["kubectl get pods -n checkout"];
			const error = await refusal(put(d));
			expect(codes(error)).toEqual(["reference_fails"]);
			expect(error.problems[0]?.path).toContain("/elements/oom-pod/props");
		});

		test("a manifest whose solution still has the probe on 8000 is refused naming probe-port", async () => {
			const { doc, put } = await seed();
			const d = doc();
			const props = d.elements["probe-fix"].props;
			props.solution = props.starter;
			const error = await refusal(put(d));
			expect(codes(error)).toContain("reference_fails");
			expect(
				error.problems.find((p) => p.code === "reference_fails")?.message,
			).toContain("probe-port");
		});
	});

	describe("answers", () => {
		const target = (block: string) => ({ topic: T, block });

		test("manifest: the solution is right, the starter wrong with 3 of 4, and bad YAML is not recorded", async () => {
			const { doc, put } = await seed();
			const d = doc();
			await put(d);
			const props = d.elements["probe-fix"].props;
			const right = await answer(
				state.db,
				{
					...target("probe-fix"),
					answer: { kind: "manifest", yaml: props.solution },
				},
				as("page"),
			);
			expect(right).toMatchObject({
				verdict: { kind: "manifest", correct: true, passed: 4, of: 4 },
				recorded: true,
			});
			const wrong = await answer(
				state.db,
				{
					...target("probe-fix"),
					answer: { kind: "manifest", yaml: props.starter },
				},
				as("page"),
			);
			expect(wrong.verdict).toMatchObject({ correct: false, passed: 3, of: 4 });
			const bad = await refusal(
				answer(
					state.db,
					{
						...target("probe-fix"),
						answer: { kind: "manifest", yaml: "a: [1" },
					},
					as("page"),
				),
			);
			expect(codes(bad)).toEqual(["yaml_invalid"]);
			const rows = await state.db.select().from(studyAttempts);
			expect(rows.map((r) => [r.kind, r.correct])).toEqual([
				["manifest", true],
				["manifest", false],
			]);
		});

		test("shell: the OOMKilled pod is right, another pod wrong, and the verdict never holds the answer", async () => {
			const { doc, put } = await seed();
			await put(doc());
			const right = await answer(
				state.db,
				{
					...target("oom-pod"),
					answer: {
						kind: "shell",
						text: "  checkout-7d9f8c6b5-9tmwz ",
						commands: ["kubectl get pods -n checkout"],
					},
				},
				as("page"),
			);
			expect(right.verdict).toEqual({
				kind: "shell",
				correct: true,
				given: "checkout-7d9f8c6b5-9tmwz",
			});
			const wrong = await answer(
				state.db,
				{
					...target("oom-pod"),
					answer: { kind: "shell", text: "checkout-7d9f8c6b5-2xkqp" },
				},
				as("page"),
			);
			expect(wrong.verdict).toEqual({
				kind: "shell",
				correct: false,
				given: "checkout-7d9f8c6b5-2xkqp",
			});
			const [stored] = await state.db.select().from(studyAttempts);
			expect(stored?.answer).toEqual({
				kind: "shell",
				text: "  checkout-7d9f8c6b5-9tmwz ",
				commands: ["kubectl get pods -n checkout"],
			});
		});

		test("sql: the query with WHERE is right; without it wrong, with cells naming n for payments and the pitfall's hint", async () => {
			const { doc, put, engines, engine } = await seed();
			await put(doc());
			engine.runs.length = 0;
			const right = await answer(
				state.db,
				{ ...target("per-service"), answer: { kind: "sql", query: SOLUTION } },
				as("page", engines),
			);
			expect(right.verdict).toMatchObject({
				kind: "sql",
				correct: true,
				hint: null,
			});
			// A right answer runs no pitfall.
			expect(engine.runs).toEqual([[SOLUTION]]);
			const wrong = await answer(
				state.db,
				{ ...target("per-service"), answer: { kind: "sql", query: PITFALL } },
				as("page", engines),
			);
			expect(wrong.verdict).toMatchObject({
				kind: "sql",
				correct: false,
				marks: ["ok", "differs", "ok"],
				cells: [{ row: 1, column: "n", expected: 2 }],
				missing: 0,
				hint: "WHERE runs before GROUP BY: without it every row is counted, the sev 3 ones too.",
			});
			const rows = await state.db.select().from(studyAttempts);
			expect(rows.map((r) => [r.kind, r.correct])).toEqual([
				["sql", true],
				["sql", false],
			]);
		});

		test("sql: a query that fails is refused with Postgres's message and not recorded; no engine is engine_unavailable", async () => {
			const { doc, put, engines } = await seed();
			await put(doc());
			const failed = await refusal(
				answer(
					state.db,
					{
						...target("per-service"),
						answer: { kind: "sql", query: "SELEC 1" },
					},
					as("page", engines),
				),
			);
			expect(failed.reason).toBe("bad_answer");
			expect(codes(failed)).toEqual(["query_failed"]);
			expect(failed.problems[0]?.message).toContain("at character 1");
			const off = await refusal(
				answer(
					state.db,
					{
						...target("per-service"),
						answer: { kind: "sql", query: SOLUTION },
					},
					as("page"),
				),
			);
			expect(off.reason).toBe("engine_unavailable");
			expect(await state.db.select().from(studyAttempts)).toEqual([]);
		});

		test("an AI caller gets each kind's verdict with recorded: false", async () => {
			const { doc, put, engines } = await seed();
			const d = doc();
			await put(d);
			const answers = [
				["per-service", { kind: "sql", query: SOLUTION }],
				[
					"probe-fix",
					{ kind: "manifest", yaml: d.elements["probe-fix"].props.solution },
				],
				["oom-pod", { kind: "shell", text: "checkout-7d9f8c6b5-9tmwz" }],
			] as const;
			for (const [block, given] of answers) {
				const result = await answer(
					state.db,
					{ ...target(block), answer: given },
					as("mcp", engines),
				);
				expect(result).toMatchObject({
					verdict: { kind: given.kind, correct: true },
					attemptId: null,
					recorded: false,
				});
			}
			expect(await state.db.select().from(studyAttempts)).toEqual([]);
		});

		test("a sql answer sent again in the same session returns the stored attempt without running the engine", async () => {
			const { doc, put, engines, engine } = await seed();
			await put(doc());
			const session = "00000000-0000-4000-8000-000000000001";
			const first = await answer(
				state.db,
				{
					...target("per-service"),
					session,
					answer: { kind: "sql", query: PITFALL },
				},
				as("page", engines),
			);
			const runs = engine.runs.length;
			const again = await answer(
				state.db,
				{
					...target("per-service"),
					session,
					answer: { kind: "sql", query: SOLUTION },
				},
				as("page", engines),
			);
			expect(engine.runs.length).toBe(runs);
			expect(again.attemptId).toBe(first.attemptId);
			expect(again.verdict).toEqual(first.verdict);
		});

		test("a wrong answer is graded and recorded with no hint when the pitfalls cannot run (engine busy or failing)", async () => {
			const { doc, put, engines, engine } = await seed();
			await put(doc());
			const run = engine.run.bind(engine);
			for (const failure of [
				new EngineBusy(),
				new Error("the exercise engine failed"),
			]) {
				let calls = 0;
				engine.run = async (input) => {
					calls += 1;
					if (calls === 2) throw failure;
					return run(input);
				};
				const wrong = await answer(
					state.db,
					{
						...target("per-service"),
						answer: { kind: "sql", query: PITFALL },
					},
					as("page", engines),
				);
				expect(calls).toBe(2);
				expect(wrong.verdict).toMatchObject({ correct: false, hint: null });
				expect(wrong.recorded).toBe(true);
			}
			expect(await state.db.select().from(studyAttempts)).toHaveLength(2);
		});

		test("each caller's engine calls count toward its own budget: an AI caller's answers, runs and loads as ai, the user's answers and runs as owner, their loads not at all", async () => {
			const { doc, put, engines, engine } = await seed();
			await put(doc());
			engine.budgets.length = 0;
			const sql = { kind: "sql" as const, query: SOLUTION };
			await answer(
				state.db,
				{ ...target("per-service"), answer: sql },
				as("mcp", engines),
			);
			await answer(
				state.db,
				{ ...target("per-service"), answer: sql },
				as("page", engines),
			);
			await runExercise(
				state.db,
				{ ...target("per-service"), query: SOLUTION },
				{ startedBy: "chat", engines },
			);
			await runExercise(
				state.db,
				{ ...target("per-service"), query: SOLUTION },
				{ startedBy: "cli", engines },
			);
			await putDataset(
				state.db,
				{ ...FIXTURE_SQL_DATASET, name: "incidents-ai" },
				as("agent", engines),
			);
			await putDataset(
				state.db,
				{ ...FIXTURE_SQL_DATASET, name: "incidents-user" },
				as("cli", engines),
			);
			expect(engine.budgets).toEqual([
				"run:ai",
				"run:owner",
				"run:ai",
				"run:owner",
				"load:ai",
				"load:none",
			]);
		});

		test("runExercise shows the user's own rows, not compared; a failure is an error, not a refusal", async () => {
			const { doc, put, engines } = await seed();
			await put(doc());
			const run = await runExercise(
				state.db,
				{ ...target("per-service"), query: PITFALL },
				{ startedBy: "page", engines },
			);
			expect(run).toEqual({
				result: {
					columns: ["service", "n"],
					rows: [
						["checkout", 2],
						["payments", 3],
						["search", 1],
					],
					rowCount: 3,
					truncated: false,
				},
				error: null,
				ms: 3,
			});
			const failed = await runExercise(
				state.db,
				{ ...target("per-service"), query: "SELEC 1" },
				{ startedBy: "page", engines },
			);
			expect(failed.result).toBeNull();
			expect(failed.error).toMatchObject({ code: "query_failed", position: 1 });
			const wrongKind = await refusal(
				runExercise(
					state.db,
					{ ...target("probe-fix"), query: "select 1" },
					{ startedBy: "page", engines },
				),
			);
			expect(codes(wrongKind)).toEqual(["wrong_kind"]);
			expect(await state.db.select().from(studyAttempts)).toEqual([]);
		});
	});

	describe("sql and shell datasets", () => {
		test("a sql dataset Postgres refuses is sql_dataset_load_failed; no engine is engine_unavailable", async () => {
			const refusing = fakeEngine();
			refusing.load = async () => "value too long for type character varying";
			const error = await refusal(
				putDataset(state.db, FIXTURE_SQL_DATASET, as("cli", { sql: refusing })),
			);
			expect(error.reason).toBe("dataset_refused");
			expect(codes(error)).toEqual(["sql_dataset_load_failed"]);
			const off = await refusal(
				putDataset(state.db, FIXTURE_SQL_DATASET, as("cli")),
			);
			expect(codes(off)).toEqual(["engine_unavailable"]);
			expect(await listDatasets(state.db)).toEqual([]);
		});

		test("a dataset a page's sql or shell check uses is in use", async () => {
			const { doc, put, engines } = await seed();
			await put(doc());
			const listed = await listDatasets(state.db);
			expect(listed.map((d) => [d.name, d.usedBy])).toEqual([
				["incidents", [T]],
				["checkout-pods", [T]],
			]);
			for (const dataset of [FIXTURE_SQL_DATASET, FIXTURE_SHELL_DATASET]) {
				const error = await refusal(
					putDataset(state.db, dataset, as("cli", engines)),
				);
				expect(codes(error)).toEqual(["dataset_in_use"]);
			}
		});
	});

	describe("sessions and progress (L41)", () => {
		const session = async (minutes: number) =>
			nextSession(
				minutes,
				await loadSnapshot(state.db, tracker, { now: NOW, timeZone: TZ }),
			);
		const handsOn = (items: Awaited<ReturnType<typeof session>>["items"]) =>
			items.flatMap((i) =>
				i.kind === "check" &&
				["sql", "manifest", "shell"].includes(i.props.kind)
					? [i.block]
					: [],
			);

		test("one hands-on check per 12 minutes: none in 5, at most one in 12, at most two in 30", async () => {
			const { doc, put } = await seed();
			await put(doc());
			// Only the exercise page, so the other topic's material takes no time.
			await deletePage(state.db, "k8s-networking");
			expect(handsOn((await session(5)).items)).toEqual([]);
			expect(handsOn((await session(12)).items)).toHaveLength(1);
			expect(handsOn((await session(30)).items)).toHaveLength(2);
		});

		test("a wrong sql check comes before an untried manifest, and carries its dataset", async () => {
			const { doc, put, engines } = await seed();
			const d = doc();
			// The manifest first on the page, so page order alone would put it first.
			d.elements.page.children = [
				"probe-fix",
				"oom-pod",
				"per-service",
				"sources",
			];
			await put(d);
			await answer(
				state.db,
				{
					topic: T,
					block: "per-service",
					answer: { kind: "sql", query: PITFALL },
				},
				as("page", engines),
			);
			const first = (await session(30)).items.find(
				(i) => i.kind === "check" && i.topic === T,
			);
			expect(first).toMatchObject({
				kind: "check",
				block: "per-service",
				lastCorrect: false,
				dataset: { kind: "sql", name: "incidents" },
			});
			const [row] = progress(
				await loadSnapshot(state.db, tracker, { now: NOW, timeZone: TZ }),
				T,
			);
			expect(row?.failedChecks).toMatchObject([
				{ block: "per-service", kind: "sql" },
			]);
		});

		test("home previews count hands-on checks apart from the quick checks", async () => {
			const { doc, put } = await seed();
			await put(doc());
			await deletePage(state.db, "k8s-networking");
			const view = home(
				await loadSnapshot(state.db, tracker, { now: NOW, timeZone: TZ }),
				[],
			);
			expect(view.previews[5]).toMatchObject({ handsOn: 0, checks: 0 });
			expect(view.previews[12]).toMatchObject({ handsOn: 1, checks: 0 });
			expect(view.previews[30]).toMatchObject({ handsOn: 2, checks: 0 });
		});

		test("with no SQL engine, sessions and home previews leave sql checks out", async () => {
			const { doc, put } = await seed();
			await put(doc());
			await deletePage(state.db, "k8s-networking");
			const snapshot = await loadSnapshot(state.db, tracker, {
				now: NOW,
				timeZone: TZ,
			});
			const off = { sql: false };
			const offered = handsOn(nextSession(30, snapshot, off).items);
			expect(offered).not.toContain("per-service");
			expect(offered.length).toBeGreaterThan(0);
			expect(handsOn(nextSession(30, snapshot, { sql: true }).items)).toContain(
				"per-service",
			);
			const view = home(snapshot, [], off);
			expect(view.previews[30]).toMatchObject({ handsOn: offered.length });
		});

		test("a hands-on check whose dataset is missing is not offered", async () => {
			const { doc, put, shell } = await seed();
			await put(doc());
			await state.db
				.delete(studyDatasets)
				.where(eq(studyDatasets.id, shell.id));
			const offered = handsOn((await session(60)).items);
			expect(offered).not.toContain("oom-pod");
			expect(offered).toContain("per-service");
		});
	});
});
