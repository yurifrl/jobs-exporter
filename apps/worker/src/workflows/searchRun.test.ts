// Runs the search-run workflow end to end with a fake search plugin, against
// a real Postgres named by TEST_DATABASE_URL, for example
//   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
// The file creates its own database, creates the tables in it from the
// packages' Drizzle tables, and drops it afterwards. Without the variable the
// database-backed tests are skipped. Temporal runs in its test environments,
// never the live server.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { postingClassifications } from "@exporter/classify";
import { TASK_QUEUE, WORKFLOWS } from "@exporter/contract/workflows";
import {
	jobs,
	type Posting,
	postingOrigins,
	postings,
	type Workplace,
} from "@exporter/postings";
import { plugins, runs } from "@exporter/runs";
import { searches, searchPostings } from "@exporter/searches";
import type { PollResult, SearchPlugin } from "@exporter/sources";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClassifyActivities } from "../activities/classify.ts";
import { describeWorker } from "../activities/index.ts";
import { createSearchRunActivities } from "../activities/searchRun.ts";
import { recordPlugins } from "../plugins.ts";
import type { SearchRunResult } from "./searchRun.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
	process.stderr.write(
		"searchRun.test.ts: database tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const DATABASE = `worker_test_${process.pid}`;
const PLUGIN = "linkedin.fake";

/**
 * Records shaped like Bright Data's LinkedIn output: the synthetic fixture of
 * `@exporter/sources` (made up by hand, never fetched), or hand-made ones if
 * it is gone. Records with no `job_posting_id` are invalid to the fake plugin.
 */
const FIXTURE = fileURLToPath(
	new URL(
		"../../../../packages/sources/src/test-fixtures/linkedin.brightdata.synthetic.json",
		import.meta.url,
	),
);
const SAMPLE: Record<string, unknown>[] = existsSync(FIXTURE)
	? JSON.parse(readFileSync(FIXTURE, "utf8")).records
	: [
			record("1"),
			record("2", { job_location: "Berlin (Hybrid)" }),
			{ ...record("3"), job_posting_id: null },
		];

/** A hand-made record with a unique ID. */
function record(id: string, over: Record<string, unknown> = {}) {
	return {
		job_posting_id: id,
		url: `https://www.linkedin.com/jobs/view/${id}`,
		apply_link: null,
		job_title: `Senior Engineer ${id}`,
		company_name: "Acme",
		job_location: "Brazil (Remote)",
		job_posted_date: new Date().toISOString(),
		job_summary: "Build things.",
		// Changes on every download; left out of the content hash.
		timestamp: new Date().toISOString(),
		...over,
	};
}

/** What the fake plugin does, set per test. */
const fake = {
	records: [] as unknown[],
	triggerCalls: 0,
	pollCalls: 0,
	triggerError: null as string | null,
	/** The HTTP status the trigger error carries, as a provider error does. */
	triggerStatus: undefined as number | undefined,
	/** Thrown by `describeTrigger`: the inputs are invalid, nothing is sent. */
	describeError: null as string | null,
	pollResult: { status: "ready" } as PollResult,
	reset() {
		this.records = [];
		this.triggerCalls = 0;
		this.pollCalls = 0;
		this.triggerError = null;
		this.triggerStatus = undefined;
		this.describeError = null;
		this.pollResult = { status: "ready" };
		fakePlugin.enforcesRecordLimit = "yes";
	},
};

const text = (value: unknown): string | null =>
	typeof value === "string" && value.trim() ? value : null;

function workplaceOf(location: string | null): Workplace {
	if (!location) return "unknown";
	if (/hybrid|h\u00edbrido/i.test(location)) return "hybrid";
	if (/on-site|onsite|presencial/i.test(location)) return "onsite";
	if (/remot/i.test(location)) return "remote";
	return "unknown";
}

/** A search plugin that sends nothing anywhere. */
const fakePlugin: SearchPlugin = {
	name: PLUGIN,
	source: "linkedin",
	provider: "fake",
	kind: "search",
	appliesInputs: { title: true, location: true, remote: true, age: false },
	enforcesRecordLimit: "yes",
	requiredEnv: [],
	volatileFields: ["timestamp", "job_num_applicants", "job_posted_time"],
	describeTrigger: () => {
		if (fake.describeError) throw new Error(fake.describeError);
		return { method: "POST", url: "fake://trigger", body: {} };
	},
	async trigger() {
		fake.triggerCalls += 1;
		if (fake.triggerError) {
			throw Object.assign(new Error(fake.triggerError), {
				status: fake.triggerStatus,
			});
		}
		return `snap_${fake.triggerCalls}`;
	},
	async poll() {
		fake.pollCalls += 1;
		return fake.pollResult;
	},
	async *download() {
		yield* fake.records;
	},
	normalize(raw): Posting {
		const r = raw as Record<string, unknown>;
		const id = r.job_posting_id;
		if (typeof id !== "string" && typeof id !== "number") {
			throw new Error("no job_posting_id");
		}
		const location = text(r.job_location);
		const posted = text(r.job_posted_date);
		return {
			source: "linkedin",
			sourcePostingId: String(id),
			url: text(r.url) ?? "",
			applyUrl: text(r.apply_link),
			title: text(r.job_title) ?? "",
			company: text(r.company_name) ?? "",
			locationText: location,
			workplace: workplaceOf(location),
			postedAt: posted ? new Date(posted) : null,
			postedPrecision: posted ? "exact" : null,
			payMin: null,
			payMax: null,
			payCurrency: null,
			payText: null,
			description: text(r.job_summary) ?? "",
		};
	},
};

/** What the fake plugin makes of `records`, to compute expected counts. */
function expected(records: unknown[], remote: "only" | "any") {
	const valid = records.flatMap((raw) => {
		try {
			return [fakePlugin.normalize(raw)];
		} catch {
			return [];
		}
	});
	const linked = valid.filter(
		(p) =>
			remote === "any" ||
			(p.workplace !== "onsite" && p.workplace !== "hybrid"),
	);
	return {
		fetched: records.length,
		valid: valid.length,
		invalid: records.length - valid.length,
		linked: linked.length,
	};
}

describe.skipIf(!DB_URL)("searchRunWorkflow (Postgres)", () => {
	const clients: postgres.Sql[] = [];
	let db: PostgresJsDatabase;
	let env: TestWorkflowEnvironment;
	let workflowBundle: Awaited<ReturnType<typeof bundleWorkflowCode>>;

	const admin = () =>
		postgres(DB_URL as string, { max: 1, onnotice: () => {} });

	beforeAll(async () => {
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE}`);
		await a.unsafe(`create database ${DATABASE}`);
		await a.end();
		const client = postgres(DB_URL as string, {
			max: 4,
			onnotice: () => {},
			database: DATABASE,
		});
		clients.push(client);
		db = drizzle(client);
		const statements = await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({
				runs,
				plugins,
				searches,
				searchPostings,
				jobs,
				postings,
				postingOrigins,
				postingClassifications,
			}),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));

		workflowBundle = await bundleWorkflowCode({
			workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
			logger: {
				log() {},
				trace() {},
				debug() {},
				info() {},
				warn() {},
				error() {},
			},
		});
		env = await TestWorkflowEnvironment.createLocal();
	});

	afterAll(async () => {
		await env?.teardown();
		await Promise.all(clients.map((c) => c.end({ timeout: 5 })));
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
		await a.end();
	});

	beforeEach(async () => {
		fake.reset();
		await db.execute(
			sql`truncate runs, plugins, searches, search_postings, jobs, postings, posting_origins, posting_classifications restart identity cascade`,
		);
		await recordPlugins(db, {
			plugins: [fakePlugin],
			loadErrors: [{ name: "linkedin.broken", error: "boom" }],
		});
	});

	async function newSearch(remote: "only" | "any" = "only"): Promise<number> {
		const [row] = await db
			.insert(searches)
			.values({
				identifier: `search-${Math.random()}`,
				title: "Senior Engineer",
				remote,
				// The fixture's dates are fixed; keep them all inside the window.
				maxAgeDays: 3650,
				recordCap: 10,
			})
			.returning({ id: searches.id });
		return row?.id as number;
	}

	async function newRun(
		searchId: number,
		recordCap = 10,
		startedBy: "cli" | "chat" | "mcp" | "schedule" = "cli",
	): Promise<number> {
		const [row] = await db
			.insert(runs)
			.values({
				searchId,
				plugin: PLUGIN,
				kind: "search",
				startedBy,
				status: "running",
				recordCap,
			})
			.returning({ id: runs.id });
		return row?.id as number;
	}

	async function execute(
		runId: number,
		testEnv: TestWorkflowEnvironment = env,
	): Promise<SearchRunResult> {
		const worker = await Worker.create({
			connection: testEnv.nativeConnection,
			taskQueue: TASK_QUEUE,
			workflowBundle,
			activities: {
				describeWorker,
				...createSearchRunActivities({
					db,
					plugins: [fakePlugin],
					env: {},
				}),
				...createClassifyActivities({ db, jev: null }),
			},
		});
		// Started by the contract's name, as the API starts it.
		return worker.runUntil(
			testEnv.client.workflow.execute<
				(args: { runId: number }) => Promise<SearchRunResult>
			>(WORKFLOWS.searchRun, {
				args: [{ runId }],
				taskQueue: TASK_QUEUE,
				workflowId: `search-run-test-${runId}-${Date.now()}`,
			}),
		);
	}

	async function runRow(runId: number) {
		const [row] = await db.select().from(runs).where(eq(runs.id, runId));
		return row;
	}

	const count = async (table: typeof postings | typeof postingOrigins) =>
		(await db.select({ n: sql<number>`count(*)::int` }).from(table))[0]?.n;

	it("writes the plugin list, with load errors", async () => {
		const rows = await db.select().from(plugins).orderBy(plugins.name);
		expect(rows).toMatchObject([
			{
				name: "linkedin.broken",
				loadError: "boom",
				source: "linkedin",
				enforcesRecordLimit: "unknown",
			},
			{
				name: PLUGIN,
				kind: "search",
				loadError: null,
				provider: "fake",
				enforcesRecordLimit: "yes",
			},
		]);
	});

	it("deletes an unused switched-off plugin's row, marks a used one, adds none", async () => {
		const off = { error: "switched off" };
		await recordPlugins(db, {
			plugins: [],
			loadErrors: [],
			off: [
				{ name: PLUGIN, ...off },
				{ name: "never.listed", ...off },
			],
		});
		expect(
			(await db.select().from(plugins).orderBy(plugins.name)).map((r) => [
				r.name,
				r.loadError,
			]),
		).toEqual([["linkedin.broken", "boom"]]);

		// A plugin with runs keeps its row, so the runs stay readable.
		await recordPlugins(db, {
			plugins: [fakePlugin],
			loadErrors: [],
		});
		await newRun(await newSearch("only"), 10);
		await recordPlugins(db, {
			plugins: [],
			loadErrors: [],
			off: [{ name: PLUGIN, ...off }],
		});
		expect(
			(await db.select().from(plugins).orderBy(plugins.name)).map((r) => [
				r.name,
				r.loadError,
			]),
		).toEqual([
			["linkedin.broken", "boom"],
			[PLUGIN, "switched off"],
		]);
	});

	it("runs a search end to end: stores, links, finishes ok", async () => {
		const searchId = await newSearch("only");
		fake.records = SAMPLE;
		const want = expected(SAMPLE, "only");
		// The sample must exercise invalid records and the remote rule.
		expect(want.invalid).toBeGreaterThan(0);
		expect(want.linked).toBeGreaterThan(0);
		expect(want.linked).toBeLessThan(want.valid);
		const runId = await newRun(searchId, SAMPLE.length + 10);

		const result = await execute(runId);
		expect(result).toEqual({
			runId,
			status: "ok",
			fetched: want.fetched,
			invalid: want.invalid,
			stored: want.valid,
			newPostings: want.valid,
			linked: want.linked,
			capHit: false,
			error: null,
		});
		expect(fake.triggerCalls).toBe(1);

		expect(await runRow(runId)).toMatchObject({
			status: "ok",
			providerRunId: "snap_1",
			recordsBilled: want.fetched,
			capHit: false,
			fetched: want.fetched,
			invalid: want.invalid,
			stored: want.valid,
			newPostings: want.valid,
			linked: want.linked,
			error: null,
		});
		expect(await count(postings)).toBe(want.valid);
		// Every record is kept as an origin, invalid ones too.
		expect(await count(postingOrigins)).toBe(want.fetched);
		const links = await db.select().from(searchPostings);
		expect(links).toHaveLength(want.linked);
		expect(
			links.every((l) => l.searchId === searchId && l.firstRunId === runId),
		).toBe(true);
		const [pluginRow] = await db
			.select()
			.from(plugins)
			.where(eq(plugins.name, PLUGIN));
		expect(pluginRow?.lastSuccessAt).toBeInstanceOf(Date);
	});

	it("stores nothing new when a second run returns the same records", async () => {
		const searchId = await newSearch("any");
		const want = expected(SAMPLE, "any");
		fake.records = SAMPLE;
		const first = await newRun(searchId, 100);
		expect((await execute(first)).status).toBe("ok");
		const origins = await count(postingOrigins);

		// The same payloads, with a new volatile timestamp.
		fake.records = SAMPLE.map((r) => ({ ...r, timestamp: "later" }));
		const second = await newRun(searchId, 100);
		const result = await execute(second);
		expect(result).toMatchObject({
			status: "ok",
			fetched: want.fetched,
			stored: want.valid,
			newPostings: 0,
			linked: want.linked,
		});
		expect(await count(postings)).toBe(want.valid);
		expect(await count(postingOrigins)).toBe(origins);
		const links = await db.select().from(searchPostings);
		expect(links).toHaveLength(want.linked);
		// An existing link keeps the run that first made it.
		expect(links.every((l) => l.firstRunId === first)).toBe(true);
	});

	it("ends unknown when trigger throws, and never retries it", async () => {
		const searchId = await newSearch();
		fake.triggerError = "provider said 500";
		const runId = await newRun(searchId, 25);

		const result = await execute(runId);
		expect(result.status).toBe("unknown");
		expect(result.error).toContain("provider said 500");
		expect(fake.triggerCalls).toBe(1);
		expect(fake.pollCalls).toBe(0);
		expect(await runRow(runId)).toMatchObject({
			status: "unknown",
			recordsBilled: null,
			recordCap: 25,
			providerRunId: null,
		});
		expect((await runRow(runId))?.error).toContain("provider said 500");
	});

	it("sets cap hit when the records returned equal the cap", async () => {
		const searchId = await newSearch("any");
		fake.records = [record("1"), record("2")];
		const runId = await newRun(searchId, 2);

		const result = await execute(runId);
		expect(result).toMatchObject({ status: "ok", capHit: true, fetched: 2 });
		expect(await runRow(runId)).toMatchObject({
			capHit: true,
			recordsBilled: 2,
		});
	});

	it("does nothing for a run that is not running", async () => {
		const searchId = await newSearch();
		const runId = await newRun(searchId);
		await db.update(runs).set({ status: "refused" }).where(eq(runs.id, runId));
		expect((await execute(runId)).status).toBe("skipped");
		expect(fake.triggerCalls).toBe(0);
	});

	it("ends failed when the provider is not ready by the deadline", async () => {
		const skipping = await TestWorkflowEnvironment.createTimeSkipping();
		try {
			const searchId = await newSearch();
			fake.pollResult = { status: "running" };
			const runId = await newRun(searchId, 30);

			const result = await execute(runId, skipping);
			expect(result.status).toBe("failed");
			expect(result.error).toContain("not ready after 30 minutes");
			// Every 15 seconds for 30 minutes, about 120 questions.
			expect(fake.pollCalls).toBeGreaterThanOrEqual(120);
			expect(fake.pollCalls).toBeLessThanOrEqual(122);
			expect(fake.triggerCalls).toBe(1);
			expect(await runRow(runId)).toMatchObject({
				status: "failed",
				providerRunId: "snap_1",
				// The provider may still finish and bill: the cap is counted.
				recordsBilled: 30,
			});
		} finally {
			await skipping.teardown();
		}
	}, 180_000);

	it("refuses an unattended run of a plugin that does not enforce the limit", async () => {
		fakePlugin.enforcesRecordLimit = "unknown";
		const searchId = await newSearch();
		const runId = await newRun(searchId, 10, "chat");
		const result = await execute(runId);
		expect(result.status).toBe("failed");
		expect(result.error).toContain('enforcesRecordLimit "unknown"');
		expect(fake.triggerCalls).toBe(0);
		expect(await runRow(runId)).toMatchObject({
			status: "failed",
			recordsBilled: 0,
		});
	});

	it("refuses an unattended run of a plugin that once fetched past its cap", async () => {
		await db
			.update(plugins)
			.set({ capExceededRunId: 99 })
			.where(eq(plugins.name, PLUGIN));
		const searchId = await newSearch();
		const unattended = await newRun(searchId, 10, "schedule");
		expect((await execute(unattended)).error).toContain("run 99");
		expect(fake.triggerCalls).toBe(0);
		// The CLI may still run it.
		const attended = await newRun(searchId, 10, "cli");
		expect((await execute(attended)).status).toBe("ok");
	});

	it("bills what came back past the cap, and flags the plugin", async () => {
		const searchId = await newSearch("any");
		fake.records = [record("1"), record("2"), record("3")];
		const runId = await newRun(searchId, 2);
		expect((await execute(runId)).status).toBe("ok");
		expect(await runRow(runId)).toMatchObject({
			recordsBilled: 3,
			capExceeded: true,
		});
		const [row] = await db
			.select()
			.from(plugins)
			.where(eq(plugins.name, PLUGIN));
		expect(row?.capExceededRunId).toBe(runId);
	});

	it("ends failed with nothing billed when the trigger was not sent", async () => {
		const searchId = await newSearch();
		fake.describeError = "the title is empty";
		const runId = await newRun(searchId, 25);
		const result = await execute(runId);
		expect(result.status).toBe("failed");
		expect(result.error).toContain("not sent: the title is empty");
		expect(fake.triggerCalls).toBe(0);
		expect(await runRow(runId)).toMatchObject({
			status: "failed",
			recordsBilled: 0,
		});
	});

	it("ends failed with nothing billed when the provider refuses with a 4xx", async () => {
		const searchId = await newSearch();
		fake.triggerError = "Bright Data trigger failed with HTTP 401";
		fake.triggerStatus = 401;
		const runId = await newRun(searchId, 25);
		const result = await execute(runId);
		expect(result.status).toBe("failed");
		expect(fake.triggerCalls).toBe(1);
		expect(await runRow(runId)).toMatchObject({
			status: "failed",
			recordsBilled: 0,
		});
	});

	it("counts the cap when the provider fails a run of a plugin without an enforced limit", async () => {
		fakePlugin.enforcesRecordLimit = "unknown";
		const searchId = await newSearch();
		fake.pollResult = { status: "failed", reason: "bad input" };
		const counted = await newRun(searchId, 20);
		expect((await execute(counted)).status).toBe("failed");
		expect((await runRow(counted))?.recordsBilled).toBe(20);

		fakePlugin.enforcesRecordLimit = "yes";
		const free = await newRun(searchId, 20);
		expect((await execute(free)).status).toBe("failed");
		expect((await runRow(free))?.recordsBilled).toBe(0);
	});
});
