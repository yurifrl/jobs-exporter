// The SQL exercise engine against the real PGlite in a real worker thread:
// what a query returns, and the security suite of docs/designs/study-st5.md
// §3 and slice 2. Each probe of something dangerous must come back as a
// refusal (`query_failed`) or a stop (`query_timeout`), never as rows.
import { afterAll, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	EngineBusy,
	EngineUnavailable,
	type SqlRun,
	type SqlStatement,
} from "@exporter/study";
import { type ClosableSqlEngine, createSqlEngine } from "./sql-engine.ts";

const PLAN: SqlStatement[] = [
	{ text: "create schema ex", params: [] },
	{
		text: 'create table ex."incidents" ("id" integer not null, "service" text not null, "sev" integer not null, "minutes" numeric, primary key ("id"))',
		params: [],
	},
	...(
		[
			["1", "payments", "1", "42"],
			["2", "payments", "2", "15"],
			["3", "payments", "3", "5"],
			["4", "search", "2", null],
		] as (string | null)[][]
	).map((params) => ({
		text: 'insert into ex."incidents" ("id", "service", "sev", "minutes") values ($1, $2, $3, $4)',
		params,
	})),
];

const refused: [string, string, string][] = [
	[
		"set_config('role', …)",
		"select set_config('role', 'postgres', false)",
		"permission denied for function set_config",
	],
	[
		"pg_read_file",
		"select pg_read_file('postgresql.conf')",
		"permission denied for function pg_read_file",
	],
	[
		"pg_read_binary_file",
		"select pg_read_binary_file('postgresql.conf')",
		"permission denied",
	],
	["pg_ls_dir", "select pg_ls_dir('.')", "permission denied"],
	[
		"pg_stat_file",
		"select pg_stat_file('postgresql.conf')",
		"permission denied",
	],
	["lo_import", "select lo_import('/etc/passwd')", "permission denied"],
	["lo_export", "select lo_export(1, '/tmp/x')", "permission denied"],
	["lo_create (writes)", "select lo_create(0)", "read-only transaction"],
	["dblink", "select dblink('host=127.0.0.1', 'select 1')", "does not exist"],
	["COPY … TO PROGRAM", "copy (select 1) to program 'echo hi'", "syntax error"],
	["COPY to a file", "copy incidents to '/tmp/x.csv'", "syntax error"],
	["COPY from a file", "copy incidents from '/etc/passwd'", "syntax error"],
	["CREATE EXTENSION", "create extension dblink", "syntax error"],
	["ALTER SYSTEM", "alter system set work_mem = '1GB'", "syntax error"],
	["SET", "set work_mem = '1GB'", "syntax error"],
	["RESET ROLE", "reset role", "syntax error"],
	["INSERT", "insert into incidents values (9, 'x', 1, 1)", "syntax error"],
	[
		"a data-changing CTE",
		"with x as (insert into incidents values (9, 'x', 1, 1) returning *) select * from x",
		"data-modifying",
	],
	[
		"UPDATE in a CTE",
		"with x as (update incidents set sev = 1 returning *) select * from x",
		"data-modifying",
	],
	[
		"SELECT … FOR UPDATE",
		"select * from incidents for update",
		"read-only transaction",
	],
	["SELECT INTO", "select * into stolen from incidents", "INTO is not allowed"],
	["two statements", "select 1; select 2", "multiple commands"],
	[
		"a statement after the query",
		"select 1; reset role; select current_user",
		"multiple commands",
	],
	[
		"COMMIT to leave the read-only transaction",
		"select 1; commit",
		"multiple commands",
	],
	// The engine's own empty public schema; the app's tables are in another
	// database the engine has no way to reach.
	[
		"the app's tables",
		"select * from public.study_pages",
		"permission denied for schema public",
	],
	[
		"pg_terminate_backend",
		"select pg_terminate_backend(1)",
		"permission denied",
	],
	["pg_reload_conf", "select pg_reload_conf()", "permission denied"],
];

/**
 * A test that may start the engine cold (the first one, and any after a
 * stopped or replaced process) may wait the whole start deadline (30 s, slow
 * CI runners took about 6 s) before its own job's deadlines (8 s setup, 4 s
 * a query), so each allows 60 s, and 90 s for the heavier probes.
 */
const COLD_START_TEST_MS = 60_000;

const engine = createSqlEngine();
afterAll(() => engine.close());

let version = 0;
async function one(query: string, plan = PLAN): Promise<SqlRun> {
	const [run] = await engine.run({
		dataset: `test@${plan === PLAN ? 0 : ++version}`,
		plan,
		queries: [query],
		budget: "none",
	});
	if (!run) throw new Error("no outcome");
	return run;
}

function failed(run: SqlRun): string {
	if (run.ok)
		throw new Error(
			`expected a refusal, got ${JSON.stringify(run.result.rows)}`,
		);
	return `${run.code}: ${run.message}`;
}

describe("the SQL engine", () => {
	it(
		"returns each value as Postgres's text with its type, in UTC and ISO",
		async () => {
			const run = await one(
				"select service, count(*) as n, sum(minutes) as total, '2026-11-02 10:04+02'::timestamptz as at from incidents where sev <= 2 group by service order by service;",
			);
			expect(run.ok).toBe(true);
			if (!run.ok) return;
			expect(run.result.columns).toEqual([
				{ name: "service", oid: 25 },
				{ name: "n", oid: 20 },
				{ name: "total", oid: 1700 },
				{ name: "at", oid: 1184 },
			]);
			expect(run.result.rows).toEqual([
				["payments", "2", "57", "2026-11-02 08:04:00+00"],
				["search", "1", null, "2026-11-02 08:04:00+00"],
			]);
			expect(run.result.truncated).toBe(false);
		},
		COLD_START_TEST_MS,
	);

	it(
		"accepts VALUES, TABLE and WITH … SELECT",
		async () => {
			expect((await one("values (1), (2)")).ok).toBe(true);
			expect((await one("table incidents")).ok).toBe(true);
			expect((await one("with x as (select 1 as a) select a from x")).ok).toBe(
				true,
			);
		},
		COLD_START_TEST_MS,
	);

	it(
		"gives Postgres's message and the position in the query for a mistake",
		async () => {
			const run = await one("select servce from incidents");
			expect(run.ok).toBe(false);
			if (run.ok || run.code !== "query_failed") return;
			expect(run.message).toContain('column "servce" does not exist');
			expect(run.position).toBe(8);
		},
		COLD_START_TEST_MS,
	);

	it(
		"counts the position from the user's first character, leading blank lines included",
		async () => {
			const query = "\n\n  select servce from incidents";
			const run = await one(query);
			if (run.ok || run.code !== "query_failed")
				throw new Error("expected a failure");
			expect(run.position).toBe(12);
			expect(query.slice((run.position as number) - 1)).toStartWith("servce");
		},
		COLD_START_TEST_MS,
	);

	it(
		"runs each query in a fresh database: nothing one run does is seen by the next",
		async () => {
			const [a, b] = await engine.run({
				dataset: "test@0",
				plan: PLAN,
				queries: [
					"select txid_current()::text as x, pg_advisory_lock(7)::text as l",
					"select txid_current()::text as x, (select count(*) from pg_locks where locktype = 'advisory')::text as l",
				],
				budget: "none",
			});
			// The same transaction ID twice: the second run started from the same
			// template, not after the first. And the first run's lock is gone.
			expect(a?.ok && b?.ok).toBe(true);
			if (!a?.ok || !b?.ok) return;
			expect(b.result.rows[0]?.[0]).toBe(a.result.rows[0]?.[0] ?? "");
			expect(b.result.rows[0]?.[1]).toBe("0");
			// A write is refused, and the data is the same afterwards.
			failed(
				await one(
					"with d as (delete from incidents returning *) select * from d",
				),
			);
			const count = await one("select count(*) from incidents");
			expect(count.ok && count.result.rows).toEqual([["4"]]);
		},
		COLD_START_TEST_MS,
	);

	it(
		"loads each dataset into its own database: another dataset's tables are not there",
		async () => {
			const other: SqlStatement[] = [
				{ text: "create schema ex", params: [] },
				{ text: 'create table ex."other" ("a" integer)', params: [] },
			];
			const run = await one("select a from other", other);
			expect(run.ok).toBe(true);
			expect(failed(await one("select * from incidents", other))).toContain(
				'relation "incidents" does not exist',
			);
		},
		COLD_START_TEST_MS,
	);

	it(
		"reports a dataset that does not load with Postgres's message",
		async () => {
			expect(
				await engine.load([
					{ text: "create schema ex", params: [] },
					{ text: 'create table ex."t" ("a" integer)', params: [] },
					{ text: 'insert into ex."t" ("a") values ($1)', params: ["x"] },
				]),
			).toContain("invalid input syntax for type integer");
			expect(await engine.load(PLAN)).toBeNull();
		},
		COLD_START_TEST_MS,
	);
});

describe("the SQL engine's security suite", () => {
	it(
		"stops a CPU-bound query that never yields within 5 s and recovers with a new worker",
		async () => {
			const started = performance.now();
			const run = await one(
				"select count(*) from generate_series(1, 100000) a, generate_series(1, 100000) b",
			);
			expect(run.ok ? "rows" : run.code).toBe("query_timeout");
			expect(performance.now() - started).toBeLessThan(5_000);
			const after = await one("select count(*) from incidents");
			expect(after.ok && after.result.rows).toEqual([["4"]]);
		},
		COLD_START_TEST_MS,
	);

	it(
		"stops an infinite recursive CTE by the temp_file_limit (16 MB), or by the deadline",
		async () => {
			const started = performance.now();
			const run = await one(
				"with recursive r(n) as (select 1 union all select n + 1 from r) select count(*) from r",
			);
			expect(run.ok).toBe(false);
			if (run.ok) return;
			expect(
				run.code === "query_timeout" || run.message.includes("temp_file_limit"),
			).toBe(true);
			expect(performance.now() - started).toBeLessThan(5_000);
			expect((await one("select 1")).ok).toBe(true);
		},
		COLD_START_TEST_MS,
	);

	it(
		"refuses pg_sleep, which is revoked (so it cannot hold the engine)",
		async () => {
			const started = performance.now();
			expect(failed(await one("select pg_sleep(10)"))).toContain(
				"permission denied for function pg_sleep",
			);
			expect(performance.now() - started).toBeLessThan(5_000);
			expect(failed(await one("select pg_sleep_for('10 seconds')"))).toContain(
				"permission denied",
			);
		},
		COLD_START_TEST_MS,
	);

	for (const [name, query, message] of refused) {
		it(
			`refuses ${name}`,
			async () => {
				expect(failed(await one(query))).toContain(message);
			},
			COLD_START_TEST_MS,
		);
	}

	it(
		"runs as the role learner, not the superuser",
		async () => {
			const run = await one("select current_user::text, session_user::text");
			expect(run.ok && run.result.rows).toEqual([["learner", "postgres"]]);
		},
		COLD_START_TEST_MS,
	);

	it(
		"sees no host files: as learner the file functions are revoked",
		async () => {
			expect(failed(await one("select pg_read_file('/etc/passwd')"))).toContain(
				"permission denied",
			);
		},
		COLD_START_TEST_MS,
	);

	it(
		"sees no host files even as the superuser that loads a dataset: / holds only the engine's in-memory directories",
		async () => {
			// A dataset's statements run as the superuser, so they can list / and
			// try a host file; neither reaches the host.
			const listed = [
				{ text: "create schema ex", params: [] },
				{
					text: "create table ex.files as select pg_ls_dir('/') as name",
					params: [],
				},
			];
			const files = await one("select name from files order by name", listed);
			expect(files.ok && files.result.rows).toEqual([
				["dev"],
				["home"],
				["pglite"],
				["proc"],
				["tmp"],
			]);
			const host = [
				{ text: "create schema ex", params: [] },
				{
					text: "create table ex.f as select pg_read_file('/etc/hosts') as t",
					params: [],
				},
			];
			expect(failed(await one("select t from f", host))).toContain(
				'could not open file "/etc/hosts"',
			);
		},
		COLD_START_TEST_MS,
	);

	it(
		"fails a query past the WASM memory safely and replaces the worker that grew",
		async () => {
			const run = await one(
				"select length(string_agg(repeat('x', 100000000), '')) from generate_series(1, 8)",
			);
			expect(failed(run)).toContain("out of memory");
			// The worker's WASM memory passed the 512 MB cap: it was stopped after
			// the job, and the next query starts a new one.
			expect(engine.alive).toBe(false);
			expect((await one("select 1")).ok).toBe(true);
		},
		COLD_START_TEST_MS + 30_000,
	);

	it(
		"cuts a 100 MB error message to 2,000 characters, keeping the position",
		async () => {
			const run = await one("select repeat('x', 100000000)::int");
			expect(run.ok).toBe(false);
			if (run.ok || run.code !== "query_failed") throw new Error(failed(run));
			expect(run.message).toStartWith("invalid input syntax for type integer");
			expect(run.message.length).toBeLessThanOrEqual(2_001);
			expect(run.message).toEndWith("…");
			const cut = await one("select 1 + repeat('x', 100000000)::int + frm");
			expect(failed(cut).length).toBeLessThan(2_100);
		},
		COLD_START_TEST_MS + 30_000,
	);

	it(
		"cuts a 10 MB value to the text cap without holding it (100 MB is refused by temp_file_limit)",
		async () => {
			expect(failed(await one("select repeat('x', 100000000) as v"))).toContain(
				"temp_file_limit",
			);
			const run = await one("select repeat('x', 10000000) as v");
			expect(run.ok).toBe(true);
			if (!run.ok) return;
			expect(run.result.rows).toHaveLength(0);
			expect(run.result.truncated).toBe(true);
			expect(run.result.columns).toEqual([{ name: "v", oid: 25 }]);
		},
		COLD_START_TEST_MS + 30_000,
	);

	it(
		"cuts a result at 1,000 rows",
		async () => {
			const run = await one(
				"select a, b from generate_series(1, 1000) a, generate_series(1, 1000) b",
			);
			expect(run.ok).toBe(true);
			if (!run.ok) return;
			expect(run.result.rows).toHaveLength(1000);
			expect(run.result.truncated).toBe(true);
		},
		COLD_START_TEST_MS,
	);

	it(
		"cuts a result at 256 KB of text",
		async () => {
			const run = await one(
				"select repeat('x', 1000) from generate_series(1, 500)",
			);
			expect(run.ok).toBe(true);
			if (!run.ok) return;
			expect(run.result.rows.length).toBeLessThan(260);
			expect(run.result.truncated).toBe(true);
		},
		COLD_START_TEST_MS,
	);

	it(
		"serves 8 of 10 calls at once and refuses 2 as busy",
		async () => {
			const calls = Array.from({ length: 10 }, () =>
				engine
					.run({
						dataset: "test@0",
						plan: PLAN,
						queries: ["select 1"],
						budget: "owner",
					})
					.then(
						() => "served",
						(error) => (error instanceof EngineBusy ? "busy" : String(error)),
					),
			);
			const results = await Promise.all(calls);
			expect(results.filter((r) => r === "served")).toHaveLength(8);
			expect(results.filter((r) => r === "busy")).toHaveLength(2);
		},
		COLD_START_TEST_MS + 30_000,
	);

	it(
		"refuses limited calls past the per-minute limit, but not page gates",
		async () => {
			const limited = createSqlEngine({ queue: { perMinute: 3 } });
			try {
				const call = (limitedCall: boolean) =>
					limited.run({
						dataset: "test@0",
						plan: PLAN,
						queries: ["select 1", "select 2"],
						budget: limitedCall ? "owner" : "none",
					});
				await call(true);
				await expect(call(true)).rejects.toBeInstanceOf(EngineBusy);
				expect((await call(false)).every((r) => r.ok)).toBe(true);
			} finally {
				await limited.close();
			}
		},
		COLD_START_TEST_MS + 30_000,
	);

	it(
		"refuses a job that waited past the longest wait",
		async () => {
			const slow = createSqlEngine({ queue: { waitMs: 200 } });
			try {
				const first = slow.run({
					dataset: "test@0",
					plan: PLAN,
					queries: ["select 1"],
					budget: "none",
				});
				await expect(
					slow.run({
						dataset: "test@0",
						plan: PLAN,
						queries: ["select 1"],
						budget: "none",
					}),
				).rejects.toBeInstanceOf(EngineBusy);
				await first;
			} finally {
				await slow.close();
			}
		},
		COLD_START_TEST_MS + 30_000,
	);
});

describe("the SQL engine's worker lifecycle", () => {
	const fixture = (name: string) =>
		new URL(`./fixtures/${name}`, import.meta.url);

	it(
		"stops a worker that failed a job, so the next job starts clean",
		async () => {
			const broken = createSqlEngine({
				workerUrl: fixture("failing-engine.ts"),
			});
			try {
				const [run] = await broken.run({
					dataset: "x",
					plan: [],
					queries: ["select 1"],
					budget: "none",
				});
				expect(run?.ok).toBe(false);
				expect(broken.alive).toBe(false);
				expect(broken.workers).toBe(0);
			} finally {
				await broken.close();
			}
		},
		COLD_START_TEST_MS,
	);

	it(
		"has terminated a worker past its deadline before the job returns",
		async () => {
			const stuck = createSqlEngine({
				workerUrl: fixture("hanging-engine.ts"),
				setupMs: 300,
			});
			try {
				const [run] = await stuck.run({
					dataset: "x",
					plan: [],
					queries: ["select 1"],
					budget: "none",
				});
				expect(run?.ok === false && run.code).toBe("query_timeout");
				expect(stuck.workers).toBe(0);
			} finally {
				await stuck.close();
			}
		},
		COLD_START_TEST_MS,
	);

	it(
		"waits for a slow start before a job's clock starts: a 1.5 s start passes 300 ms deadlines",
		async () => {
			const slow = createSqlEngine({
				workerUrl: fixture("slow-start-engine.ts"),
				startMs: 5_000,
				deadlineMs: 300,
				setupMs: 300,
				loadMs: 300,
			});
			try {
				const [run] = await slow.run({
					dataset: "x",
					plan: [],
					queries: ["select 1"],
					budget: "none",
				});
				expect(run?.ok && run.result.rows).toEqual([["1"]]);
				expect(await slow.load([])).toBeNull();
			} finally {
				await slow.close();
			}
		},
		COLD_START_TEST_MS,
	);

	it(
		"a load issued while the engine is starting waits for it, then has its own deadline",
		async () => {
			const slow = createSqlEngine({
				workerUrl: fixture("slow-start-engine.ts"),
				startMs: 5_000,
				loadMs: 300,
			});
			try {
				expect(await slow.load([])).toBeNull();
			} finally {
				await slow.close();
			}
		},
		COLD_START_TEST_MS,
	);

	it(
		"a start that never becomes ready is engine_unavailable at the start deadline, and its process is killed",
		async () => {
			const dead = createSqlEngine({
				workerUrl: fixture("never-ready-engine.ts"),
				startMs: 500,
			});
			try {
				const started = performance.now();
				const error = await dead
					.run({
						dataset: "x",
						plan: [],
						queries: ["select 1"],
						budget: "none",
					})
					.then(
						() => null,
						(e: unknown) => e,
					);
				expect(error).toBeInstanceOf(EngineUnavailable);
				expect((error as Error).message).toContain(
					"the SQL exercise engine did not start within 500 ms",
				);
				expect(performance.now() - started).toBeLessThan(5_000);
				expect(dead.workers).toBe(0);
				expect(dead.alive).toBe(false);
				// The load path fails the same way, not as a refused dataset.
				await expect(dead.load([])).rejects.toBeInstanceOf(EngineUnavailable);
			} finally {
				await dead.close();
			}
		},
		COLD_START_TEST_MS,
	);

	it(
		"replaces the engine process after a job when its resident size passed the cap",
		async () => {
			const call = (engine: ClosableSqlEngine) =>
				engine.run({
					dataset: "test@0",
					plan: PLAN,
					queries: ["select 1"],
					budget: "none",
				});
			const roomy = createSqlEngine({ rssMaxBytes: 8e9 });
			const tight = createSqlEngine({ rssMaxBytes: 50e6 });
			try {
				await call(roomy);
				expect(roomy.alive).toBe(true);
				await call(tight);
				expect(tight.alive).toBe(false);
				expect(tight.workers).toBe(0);
			} finally {
				await roomy.close();
				await tight.close();
			}
		},
		COLD_START_TEST_MS + 30_000,
	);

	it(
		"starts its process with an empty environment",
		async () => {
			expect(process.env.PATH).toBeDefined();
			const probe = createSqlEngine({ workerUrl: fixture("env-engine.ts") });
			try {
				const [run] = await probe.run({
					dataset: "x",
					plan: [],
					queries: ["select 1"],
					budget: "none",
				});
				expect(run?.ok === false && JSON.parse(run.message)).toEqual([]);
			} finally {
				await probe.close();
			}
		},
		COLD_START_TEST_MS,
	);

	it(
		"costs nothing until used, and stops an idle engine process and frees it",
		async () => {
			const brief = createSqlEngine({ idleMs: 300 });
			expect(brief.workers).toBe(0);
			try {
				await brief.run({
					dataset: "test@0",
					plan: PLAN,
					queries: ["select 1"],
					budget: "none",
				});
				expect(brief.alive).toBe(true);
				await new Promise((resolve) => setTimeout(resolve, 1_000));
				expect(brief.alive).toBe(false);
				expect(brief.workers).toBe(0);
			} finally {
				await brief.close();
			}
		},
		COLD_START_TEST_MS,
	);
});

describe("the worker file", () => {
	const dir = import.meta.dirname;
	const workers = readdirSync(dir).filter(
		(name) => name.endsWith("-worker.ts") && !name.endsWith(".test.ts"),
	);

	it("exists", () => {
		expect(workers).toContain("sql-worker.ts");
	});

	for (const name of workers) {
		it(`${name} imports only its engine, and never reads the environment`, () => {
			const text = readFileSync(join(dir, name), "utf8");
			const imports = [
				...text.matchAll(/^\s*import\b[^;]*?\bfrom\s*["']([^"']+)["']/gm),
				...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
				...text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
			].map((m) => m[1]);
			expect(imports).toEqual(["@electric-sql/pglite"]);
			for (const banned of [
				/@exporter\//,
				// The app's database client, imported in any way (the import list
				// above is also only PGlite and worker_threads).
				/from\s*["']postgres["']/,
				/import\s*\(\s*["']postgres["']/,
				/drizzle-orm/,
				/process\s*\.\s*env/,
				/process\s*\[/,
				/Bun\s*\.\s*env/,
				/import\.meta\.env/,
				/node:fs/,
				/node:child_process/,
				/node:net/,
				/node:http/,
			]) {
				expect(text).not.toMatch(banned);
			}
		});
	}
});
