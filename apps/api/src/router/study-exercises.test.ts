// The ST5 exercise operations end to end: the router, a real Postgres named
// by TEST_DATABASE_URL (see test-db.ts) and the real SQL engine (PGlite in a
// worker thread). Slice 2's "done when" of docs/designs/study-st5.md: the
// mock's query with its WHERE is right, without it wrong with the cell and
// the hint, and putPage refuses a deliberately wrong reference and a pitfall
// that passes. Without the variable, these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { StartedBy } from "@exporter/contract";
import {
	EngineBusy,
	EngineUnavailable,
	FIXTURE_SHELL_DATASET,
	FIXTURE_SOURCES,
	FIXTURE_SQL_DATASET,
	FIXTURE_TOPICS,
	fixtureExercisePage,
} from "@exporter/study";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createSqlEngine } from "../exercises/sql-engine.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const page = as("page");
const mcp = as("mcp");

const SOLUTION =
	"SELECT service, count(*) AS n\nFROM incidents\nWHERE sev <= 2\nGROUP BY service";
const PITFALL =
	"SELECT service, count(*) AS n\nFROM incidents\nGROUP BY service";

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<
		string,
		{
			reason?: string;
			retry?: boolean;
			problems?: { code: string; message: string }[];
		}
	>;
}

describe.skipIf(!TEST_DATABASE_URL)(
	"study exercises (Postgres, real PGlite)",
	() => {
		let testDb: TestDatabase;
		let db: PostgresJsDatabase;
		const clock = new Date("2026-12-03T12:00:00Z");
		const engine = createSqlEngine();

		beforeAll(async () => {
			testDb = await createTestDatabase(
				TEST_DATABASE_URL as string,
				`api_exercises_test_${process.pid}`,
			);
			db = testDb.db;
		});
		afterAll(async () => {
			await engine.close();
			await testDb?.drop();
		});
		beforeEach(async () => {
			await testDb.reset();
		});

		function router(over: Partial<RouterDeps> = {}) {
			return createRouter(
				testDeps(pong, {
					db,
					now: () => clock,
					engines: { sql: engine },
					...over,
				}),
			);
		}

		// `by` is whose budget the seeding counts toward (AI callers: 30 a minute).
		async function seed(by = mcp) {
			const r = router();
			const { sources } = await call(
				r.study.putSources,
				{ sources: FIXTURE_SOURCES },
				by,
			);
			const primary = (sources[1] as { id: number }).id;
			await call(
				r.study.setDemand,
				{ topics: FIXTURE_TOPICS.map((t) => ({ ...t, demand: [] })) },
				by,
			);
			const sql = await call(r.study.putDataset, FIXTURE_SQL_DATASET, by);
			const shell = await call(r.study.putDataset, FIXTURE_SHELL_DATASET, by);
			const doc = (): Json =>
				structuredClone(
					fixtureExercisePage({
						primary,
						sql: sql.dataset.id,
						shell: shell.dataset.id,
					}),
				);
			return { r, doc, sql: sql.dataset, shell: shell.dataset };
		}
		const put = (r: ReturnType<typeof router>, document: Json, by = mcp) =>
			call(r.study.putPage, { topic: "sql-indexes", document }, by);

		test("putDataset loads a sql dataset into the engine, and refuses one Postgres will not load", async () => {
			const { r, sql } = await seed();
			expect(sql).toMatchObject({ name: "incidents", kind: "sql", usedBy: [] });
			const { datasets } = await call(r.study.listDatasets, {}, mcp);
			expect(
				datasets.map((d) => [d.name, d.tables, d.rows, d.commands]),
			).toEqual([
				["incidents", ["incidents"], 6, undefined],
				["checkout-pods", undefined, undefined, 5],
			]);
			// A timestamp Postgres cannot read passes the pure check (it has the
			// right shape) but not the load.
			const data: Json = structuredClone(FIXTURE_SQL_DATASET.data);
			data.tables[0].columns.push({
				name: "acked_after",
				type: "interval",
				nullable: true,
			});
			for (const row of data.tables[0].rows) row.push(null);
			data.tables[0].rows[0][5] = "soon";
			const error = await failure(
				call(
					r.study.putDataset,
					{ ...FIXTURE_SQL_DATASET, name: "bad", data },
					mcp,
				),
			);
			expect(error.data?.reason).toBe("dataset_refused");
			expect(error.data?.problems?.map((p) => p.code)).toEqual([
				"sql_dataset_load_failed",
			]);
		}, 60_000);

		test("the mock's page passes the engine gate; the query with WHERE is right, without it wrong with n for payments and the hint", async () => {
			const { r, doc } = await seed();
			const stored = await put(r, doc());
			expect(stored.version).toBe(1);
			const target = { topic: "sql-indexes", block: "per-service" };
			const right = await call(
				r.study.answer,
				{ ...target, answer: { kind: "sql", query: `${SOLUTION};` } },
				page,
			);
			expect(right).toMatchObject({
				verdict: { kind: "sql", correct: true },
				recorded: true,
			});
			const wrong = await call(
				r.study.answer,
				{ ...target, answer: { kind: "sql", query: PITFALL } },
				page,
			);
			expect(wrong.verdict).toMatchObject({
				kind: "sql",
				correct: false,
				cells: [{ column: "n", expected: 2 }],
				hint: "WHERE runs before GROUP BY: without it every row is counted, the sev 3 ones too.",
			});
			const verdict = wrong.verdict as Json;
			const row = verdict.result.rows[verdict.cells[0].row];
			expect(row).toEqual(["payments", 3]);
			// An AI caller's answer is graded and not recorded.
			const ai = await call(
				r.study.answer,
				{ ...target, answer: { kind: "sql", query: SOLUTION } },
				mcp,
			);
			expect(ai).toMatchObject({ verdict: { correct: true }, recorded: false });
		}, 60_000);

		test("putPage refuses a deliberately wrong reference (reference_fails naming payments) and a pitfall that passes", async () => {
			const { r, doc } = await seed();
			const wrongReference = doc();
			const check = wrongReference.elements["per-service"].props;
			check.solution = PITFALL;
			check.pitfalls = [
				{
					query:
						"SELECT service, 0::bigint AS n FROM incidents GROUP BY service",
					hint: "count, not zero",
				},
			];
			const refused = await failure(put(r, wrongReference));
			expect(refused.data?.reason).toBe("page_refused");
			const fails = refused.data?.problems?.find(
				(p) => p.code === "reference_fails",
			);
			expect(fails?.message).toContain("payments");
			const passing = doc();
			passing.elements["per-service"].props.pitfalls.push({
				query:
					"SELECT service, count(*) AS n FROM incidents WHERE sev < 3 GROUP BY service",
				hint: "the same filter",
			});
			const error = await failure(put(r, passing));
			expect(error.data?.problems?.map((p) => p.code)).toEqual([
				"pitfall_passes",
			]);
			const broken = doc();
			broken.elements["per-service"].props.solution =
				"SELECT servce FROM incidents";
			const message = await failure(put(r, broken));
			expect(message.data?.problems?.[0]).toMatchObject({
				code: "reference_error",
			});
			expect(message.data?.problems?.[0]?.message).toContain(
				'column "servce" does not exist',
			);
		}, 60_000);

		test("runExercise shows the rows of any query, a failure as an error with its position, and nothing is recorded", async () => {
			const { r, doc } = await seed();
			await put(r, doc());
			const target = { topic: "sql-indexes", block: "per-service" };
			const run = await call(
				r.study.runExercise,
				{
					...target,
					query: "select id, opened_at from incidents order by id limit 2",
				},
				mcp,
			);
			expect(run.result).toEqual({
				columns: ["id", "opened_at"],
				rows: [
					[1, "2026-11-02T10:04:00"],
					[2, "2026-11-09T22:40:00"],
				],
				rowCount: 2,
				truncated: false,
			});
			expect(run.error).toBeNull();
			const failed = await call(
				r.study.runExercise,
				{ ...target, query: "select nope from incidents" },
				mcp,
			);
			expect(failed).toMatchObject({
				result: null,
				error: { code: "query_failed", position: 8 },
			});
			const wrongKind = await failure(
				call(
					r.study.runExercise,
					{ topic: "sql-indexes", block: "oom-pod", query: "x" },
					mcp,
				),
			);
			expect(wrongKind.data?.reason).toBe("bad_answer");
			const answer = await failure(
				call(
					r.study.answer,
					{ ...target, answer: { kind: "sql", query: "select 1; select 2" } },
					page,
				),
			);
			expect(answer.data?.problems?.map((p) => p.code)).toEqual([
				"query_failed",
			]);
			const progress = await call(
				r.study.progress,
				{ topic: "sql-indexes" },
				page,
			);
			expect(progress.topics[0]?.failedChecks).toEqual([]);
			await call(
				r.study.answer,
				{ ...target, answer: { kind: "sql", query: PITFALL } },
				page,
			);
			const after = await call(
				r.study.progress,
				{ topic: "sql-indexes" },
				page,
			);
			expect(after.topics[0]?.failedChecks).toMatchObject([
				{ block: "per-service", kind: "sql" },
			]);
		}, 60_000);

		test("a busy engine answers 429 engine_busy; no engine answers 503 engine_unavailable", async () => {
			const { r, doc } = await seed();
			await put(r, doc());
			const target = {
				topic: "sql-indexes",
				block: "per-service",
				query: SOLUTION,
			};
			const busy = router({
				engines: {
					sql: {
						load: async () => null,
						run: async () => {
							throw new EngineBusy();
						},
					},
				},
			});
			const tooMany = await failure(call(busy.study.runExercise, target, mcp));
			expect(tooMany.code).toBe("TOO_MANY_REQUESTS");
			expect(tooMany.data?.reason).toBe("engine_busy");
			const off = router({ engines: {} });
			const unavailable = await failure(
				call(off.study.runExercise, target, mcp),
			);
			expect(unavailable.code).toBe("SERVICE_UNAVAILABLE");
			expect(unavailable.data?.reason).toBe("engine_unavailable");
		}, 60_000);

		test("an engine that did not start answers 503 engine_unavailable, not a refused query or dataset, and records nothing", async () => {
			// Seeded as the user, so the AI budget the other tests share is untouched.
			const { r, doc } = await seed(page);
			await put(r, doc(), page);
			const notStarted = new EngineUnavailable(
				"engine_unavailable: the SQL exercise engine did not start within 30000 ms (the machine may be busy); try again shortly",
			);
			const cold = router({
				engines: {
					sql: {
						load: async () => {
							throw notStarted;
						},
						run: async () => {
							throw notStarted;
						},
					},
				},
			});
			const ran = await failure(
				call(
					cold.study.runExercise,
					{ topic: "sql-indexes", block: "per-service", query: SOLUTION },
					mcp,
				),
			);
			expect(ran.code).toBe("SERVICE_UNAVAILABLE");
			expect(ran.data?.reason).toBe("engine_unavailable");
			expect(ran.data?.retry).toBe(true);
			expect(ran.message).toContain("did not start within 30000 ms");
			const loaded = await failure(
				call(
					cold.study.putDataset,
					{ ...FIXTURE_SQL_DATASET, name: "cold" },
					mcp,
				),
			);
			expect(loaded.code).toBe("SERVICE_UNAVAILABLE");
			expect(loaded.data?.reason).toBe("engine_unavailable");
			const { datasets } = await call(r.study.listDatasets, {}, mcp);
			expect(datasets.map((d) => d.name)).not.toContain("cold");
		}, 60_000);

		test("catalog gives each dataset kind's schema; the session item of a sql check carries its dataset", async () => {
			const { r, doc } = await seed();
			await put(r, doc());
			const { datasetSchemas } = await call(r.study.catalog, {}, mcp);
			expect(Object.keys(datasetSchemas)).toEqual(["series", "sql", "shell"]);
			expect(datasetSchemas.sql).toHaveProperty("properties.tables");
			expect(datasetSchemas.shell).toHaveProperty("properties.commands");
			const session = await call(r.study.nextSession, { minutes: 30 }, page);
			const sql = session.items.find(
				(i) => i.kind === "check" && i.block === "per-service",
			);
			expect(sql).toMatchObject({
				kind: "check",
				dataset: { kind: "sql", name: "incidents" },
			});
		}, 60_000);

		test("with SQL exercises off, nextSession leaves sql checks out and getPage says so", async () => {
			const { r, doc } = await seed();
			await put(r, doc());
			const off = router({ engines: {} });
			const topic = { topic: "sql-indexes" };
			expect((await call(r.study.getPage, topic, page)).sqlExercises).toBe(
				true,
			);
			expect((await call(off.study.getPage, topic, page)).sqlExercises).toBe(
				false,
			);
			const session = await call(off.study.nextSession, { minutes: 30 }, page);
			expect(
				session.items.some(
					(i) => i.kind === "check" && i.block === "per-service",
				),
			).toBe(false);
			// The home does not recommend it, and the Library marks it off.
			const id = "sql-indexes/per-service";
			const upNext = async (router: typeof r) =>
				(await call(router.study.home, {}, page)).upNext.map((e) => e.id);
			expect(await upNext(r)).toContain(id);
			expect(await upNext(off)).not.toContain(id);
			const offIn = async (router: typeof r) =>
				(await call(router.study.library, { limit: 100 }, page)).entries
					.filter((e) => e.off)
					.map((e) => e.id);
			expect(await offIn(r)).toEqual([]);
			expect(await offIn(off)).toEqual([id]);
		}, 60_000);
	},
);
