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
	filterDismissals,
	filterPostings,
	filterSourceSets,
	filters,
	removePostings,
	titleMatches,
} from "@exporter/filters";
import {
	jobs,
	type Posting,
	postingOrigins,
	rawPostings,
	type Workplace,
} from "@exporter/postings";
import { plugins, runs, sources } from "@exporter/runs";
import type { PollResult, SearchInput, SearchPlugin } from "@exporter/sources";
import { POSTINGS_VIEWS_SQL } from "@exporter/store";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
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
const FILTER_TITLE = "Senior Engineer";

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
	/** What `trigger` was asked for, and since when. */
	triggered: [] as { search: SearchInput; since: Date | null }[],
	reset() {
		this.triggered = [];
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
	customFields: z.strictObject({ locations: z.array(z.string()).default([]) }),
	volatileFields: ["timestamp", "job_num_applicants", "job_posted_time"],
	describeTrigger: () => {
		if (fake.describeError) throw new Error(fake.describeError);
		return { method: "POST", url: "fake://trigger", body: {} };
	},
	async trigger(search, _cap, since) {
		fake.triggerCalls += 1;
		fake.triggered.push({ search, since });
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
function expected(records: unknown[], workplace: "remote" | "any") {
	const valid = records.flatMap((raw) => {
		try {
			return [fakePlugin.normalize(raw)];
		} catch {
			return [];
		}
	});
	const linked = valid.filter(
		(p) =>
			workplace === "any" ||
			(p.workplace !== "onsite" && p.workplace !== "hybrid"),
	);
	return {
		fetched: records.length,
		valid: valid.length,
		invalid: records.length - valid.length,
		linked: linked.length,
		// A search plugin's result that fails the title rule is linked as loose.
		loose: linked.filter((p) => !titleMatches(FILTER_TITLE, p.title)).length,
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
				sources,
				filters,
				filterPostings,
				filterDismissals,
				filterSourceSets,
				jobs,
				rawPostings,
				postingOrigins,
				postingClassifications,
			}),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
		for (const statement of POSTINGS_VIEWS_SQL) {
			await db.execute(sql.raw(statement));
		}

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
			sql`truncate runs, plugins, sources, filter_source_sets, filters, filter_postings, filter_dismissals, jobs, raw_postings, posting_origins, posting_classifications restart identity cascade`,
		);
		await recordPlugins(db, {
			plugins: [fakePlugin],
			loadErrors: [{ name: "linkedin.broken", error: "boom" }],
		});
		// A source starts off; these tests run it.
		await db.update(sources).set({ enabled: true });
	});

	async function newFilter(
		workplace: "remote" | "any" = "remote",
	): Promise<number> {
		const [row] = await db
			.insert(filters)
			.values({
				title: FILTER_TITLE,
				workplace,
				// The fixture's dates are fixed and old: age is not a matching rule.
				maxAgeDays: 1,
				cap: 10,
			})
			.returning({ id: filters.id });
		return row?.id as number;
	}

	async function newRun(
		filterId: number,
		recordCap = 10,
		startedBy: "cli" | "chat" | "mcp" | "schedule" = "cli",
		setId: number | null = null,
	): Promise<number> {
		const [row] = await db
			.insert(runs)
			.values({
				filterId,
				setId,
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

	const count = async (table: typeof rawPostings | typeof postingOrigins) =>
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

	it("adds each loaded source off, keeps an existing row, and stores what the plugin accepts", async () => {
		await db.delete(sources);
		await recordPlugins(db, { plugins: [fakePlugin], loadErrors: [] });
		expect(await db.select().from(sources)).toEqual([
			{ name: "linkedin", enabled: false, settings: {} },
		]);
		// A row that is there stays as it is, whatever the worker loads again.
		await db
			.update(sources)
			.set({ enabled: true, settings: { a: 1 } })
			.where(eq(sources.name, "linkedin"));
		await recordPlugins(db, { plugins: [fakePlugin], loadErrors: [] });
		expect(await db.select().from(sources)).toEqual([
			{ name: "linkedin", enabled: true, settings: { a: 1 } },
		]);
		// A plugin that failed to load adds no source.
		await recordPlugins(db, {
			plugins: [],
			loadErrors: [{ name: "wellfound.apify", error: "no token" }],
		});
		expect((await db.select().from(sources)).map((r) => r.name)).toEqual([
			"linkedin",
		]);
		const [row] = await db
			.select({
				custom: plugins.customFieldsSchema,
				settings: plugins.settingsFieldsSchema,
			})
			.from(plugins)
			.where(eq(plugins.name, PLUGIN));
		expect(row?.settings).toBeNull();
		expect(row?.custom).toMatchObject({
			type: "object",
			properties: { locations: { type: "array", items: { type: "string" } } },
		});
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
		await newRun(await newFilter("remote"), 10);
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

	it("runs a filter end to end: stores, links, finishes ok", async () => {
		const filterId = await newFilter("remote");
		fake.records = SAMPLE;
		const want = expected(SAMPLE, "remote");
		// The sample must exercise invalid records and the remote rule.
		expect(want.invalid).toBeGreaterThan(0);
		expect(want.linked).toBeGreaterThan(0);
		expect(want.linked).toBeLessThan(want.valid);
		const runId = await newRun(filterId, SAMPLE.length + 10);

		const result = await execute(runId);
		expect(result).toEqual({
			runId,
			status: "ok",
			fetched: want.fetched,
			invalid: want.invalid,
			stored: want.valid,
			newPostings: want.valid,
			linked: want.linked,
			loose: want.loose,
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
			loose: want.loose,
			error: null,
		});
		expect(await count(rawPostings)).toBe(want.valid);
		// Every record is kept as an origin, invalid ones too.
		expect(await count(postingOrigins)).toBe(want.fetched);
		const links = await db.select().from(filterPostings);
		expect(links).toHaveLength(want.linked);
		expect(
			links.every((l) => l.filterId === filterId && l.firstRunId === runId),
		).toBe(true);
		expect(links.filter((l) => l.loose)).toHaveLength(want.loose);
		const [pluginRow] = await db
			.select()
			.from(plugins)
			.where(eq(plugins.name, PLUGIN));
		expect(pluginRow?.lastSuccessAt).toBeInstanceOf(Date);
	});

	it("stores nothing new when a second run returns the same records", async () => {
		const filterId = await newFilter("any");
		const want = expected(SAMPLE, "any");
		fake.records = SAMPLE;
		const first = await newRun(filterId, 100);
		expect((await execute(first)).status).toBe("ok");
		const origins = await count(postingOrigins);

		// The same payloads, with a new volatile timestamp.
		fake.records = SAMPLE.map((r) => ({ ...r, timestamp: "later" }));
		const second = await newRun(filterId, 100);
		const result = await execute(second);
		expect(result).toMatchObject({
			status: "ok",
			fetched: want.fetched,
			stored: want.valid,
			newPostings: 0,
			linked: want.linked,
		});
		expect(await count(rawPostings)).toBe(want.valid);
		expect(await count(postingOrigins)).toBe(origins);
		const links = await db.select().from(filterPostings);
		expect(links).toHaveLength(want.linked);
		// An existing link keeps the run that first made it.
		expect(links.every((l) => l.firstRunId === first)).toBe(true);
	});

	it("links a result that fails the title rule as loose, and counts it", async () => {
		const filterId = await newFilter("any");
		fake.records = [
			record("1"),
			record("2", { job_title: "Designer" }),
			// Posted two years ago, with the filter's maximum age at one day:
			// age is not a matching rule.
			record("3", {
				job_posted_date: new Date(Date.now() - 730 * 86_400_000).toISOString(),
			}),
		];
		const runId = await newRun(filterId, 10);

		const result = await execute(runId);
		expect(result).toMatchObject({
			status: "ok",
			fetched: 3,
			linked: 3,
			loose: 1,
		});
		expect(await runRow(runId)).toMatchObject({ linked: 3, loose: 1 });
		const links = await db
			.select({
				sourcePostingId: rawPostings.sourcePostingId,
				loose: filterPostings.loose,
			})
			.from(filterPostings)
			.innerJoin(rawPostings, eq(rawPostings.id, filterPostings.postingId))
			.orderBy(rawPostings.sourcePostingId);
		expect(links).toEqual([
			{ sourcePostingId: "1", loose: false },
			{ sourcePostingId: "2", loose: true },
			{ sourcePostingId: "3", loose: false },
		]);
	});

	it("still drops what the workplace rule drops, loose or not", async () => {
		const filterId = await newFilter("remote");
		fake.records = [
			record("1", { job_title: "Designer", job_location: "Berlin (Hybrid)" }),
			record("2", { job_title: "Designer" }),
		];
		const result = await execute(await newRun(filterId, 10));
		expect(result).toMatchObject({ stored: 2, linked: 1, loose: 1 });
	});

	it("does not link a posting the filter has dismissed, on a later run", async () => {
		const filterId = await newFilter("any");
		const other = await newFilter("any");
		fake.records = [record("1"), record("2")];
		await execute(await newRun(filterId, 10));
		await execute(await newRun(other, 10));

		// "Remove postings": the filter's links go and its pairs are dismissed.
		expect(await removePostings(db, filterId)).toBe(2);
		expect(await db.select().from(filterDismissals)).toHaveLength(2);

		fake.records = [record("1"), record("2"), record("3")];
		const later = await newRun(filterId, 10);
		expect((await execute(later)).status).toBe("ok");
		await execute(await newRun(other, 10));

		const ids = async (id: number) =>
			(
				await db
					.select({ sourcePostingId: rawPostings.sourcePostingId })
					.from(filterPostings)
					.innerJoin(rawPostings, eq(rawPostings.id, filterPostings.postingId))
					.where(eq(filterPostings.filterId, id))
					.orderBy(rawPostings.sourcePostingId)
			).map((row) => row.sourcePostingId);
		expect(await ids(filterId)).toEqual(["3"]);
		expect(await ids(other)).toEqual(["1", "2", "3"]);
	});

	it("ends unknown when trigger throws, and never retries it", async () => {
		const filterId = await newFilter();
		fake.triggerError = "provider said 500";
		const runId = await newRun(filterId, 25);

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
		const filterId = await newFilter("any");
		fake.records = [record("1"), record("2")];
		const runId = await newRun(filterId, 2);

		const result = await execute(runId);
		expect(result).toMatchObject({ status: "ok", capHit: true, fetched: 2 });
		expect(await runRow(runId)).toMatchObject({
			capHit: true,
			recordsBilled: 2,
		});
	});

	it("does nothing for a run that is not running", async () => {
		const filterId = await newFilter();
		const runId = await newRun(filterId);
		await db.update(runs).set({ status: "refused" }).where(eq(runs.id, runId));
		expect((await execute(runId)).status).toBe("skipped");
		expect(fake.triggerCalls).toBe(0);
	});

	it("ends failed when the provider is not ready by the deadline", async () => {
		const skipping = await TestWorkflowEnvironment.createTimeSkipping();
		try {
			const filterId = await newFilter();
			fake.pollResult = { status: "running" };
			const runId = await newRun(filterId, 30);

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
		const filterId = await newFilter();
		const runId = await newRun(filterId, 10, "chat");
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
		const filterId = await newFilter();
		const unattended = await newRun(filterId, 10, "schedule");
		expect((await execute(unattended)).error).toContain("run 99");
		expect(fake.triggerCalls).toBe(0);
		// The CLI may still run it.
		const attended = await newRun(filterId, 10, "cli");
		expect((await execute(attended)).status).toBe("ok");
	});

	it("bills what came back past the cap, and flags the plugin", async () => {
		const filterId = await newFilter("any");
		fake.records = [record("1"), record("2"), record("3")];
		const runId = await newRun(filterId, 2);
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
		const filterId = await newFilter();
		fake.describeError = "the title is empty";
		const runId = await newRun(filterId, 25);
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
		const filterId = await newFilter();
		fake.triggerError = "Bright Data trigger failed with HTTP 401";
		fake.triggerStatus = 401;
		const runId = await newRun(filterId, 25);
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
		const filterId = await newFilter();
		fake.pollResult = { status: "failed", reason: "bad input" };
		const counted = await newRun(filterId, 20);
		expect((await execute(counted)).status).toBe("failed");
		expect((await runRow(counted))?.recordsBilled).toBe(20);

		fakePlugin.enforcesRecordLimit = "yes";
		const free = await newRun(filterId, 20);
		expect((await execute(free)).status).toBe("failed");
		expect((await runRow(free))?.recordsBilled).toBe(0);
	});

	describe("custom sets and since", () => {
		const activities = () =>
			createSearchRunActivities({ db, plugins: [fakePlugin], env: {} });
		const HOUR = 3_600_000;
		const DAY = 24 * HOUR;

		async function okRun(filterId: number, startedAt: Date, setId?: number) {
			await db.insert(runs).values({
				filterId,
				setId: setId ?? null,
				plugin: PLUGIN,
				kind: "search",
				startedBy: "cli",
				status: "ok",
				recordCap: 10,
				startedAt,
			});
		}

		it("builds the search from the source-wide values and the run's own set", async () => {
			const filterId = await newFilter();
			const loadCustom = async (setId: number | null) =>
				(await activities().loadRun(await newRun(filterId, 10, "cli", setId)))
					.search;
			// Nothing set: the plugin's defaults.
			expect(await loadCustom(null)).toMatchObject({
				title: FILTER_TITLE,
				remote: "only",
				custom: { locations: [] },
			});
			// A source-wide row is the default of every filter.
			await db.insert(filterSourceSets).values({
				source: "linkedin",
				filterId: null,
				custom: { locations: ["Brazil"] },
			});
			expect((await loadCustom(null)).custom).toEqual({
				locations: ["Brazil"],
			});
			// A row of the filter overrides it; two rows are two fetches.
			const [one, two] = await db
				.insert(filterSourceSets)
				.values([
					{ source: "linkedin", filterId, custom: { locations: ["Portugal"] } },
					{ source: "linkedin", filterId, custom: {} },
				])
				.returning({ id: filterSourceSets.id });
			expect((await loadCustom(one?.id as number)).custom).toEqual({
				locations: ["Portugal"],
			});
			expect((await loadCustom(two?.id as number)).custom).toEqual({
				locations: ["Brazil"],
			});
			// The run for "no set" no longer matches a fetch once sets exist.
			await expect(loadCustom(null)).rejects.toThrow(/changed since the run/);
		});

		it("reads the last ok run of the same filter, plugin and set, minus a day", async () => {
			const filterId = await newFilter();
			const [other] = await db
				.insert(filterSourceSets)
				.values({ source: "linkedin", filterId, custom: { locations: ["X"] } })
				.returning({ id: filterSourceSets.id });
			await db
				.update(filters)
				.set({ titleChangedAt: new Date(Date.now() - 30 * DAY) });
			await db
				.update(filterSourceSets)
				.set({ changedAt: new Date(Date.now() - 30 * DAY) });
			const at = new Date(Date.now() - 3 * HOUR);
			await okRun(filterId, at, other?.id);
			// A run of no set does not count for a run of a set, and the other way.
			const forSet = await activities().loadRun(
				await newRun(filterId, 10, "cli", other?.id),
			);
			expect(forSet.since).toBe(new Date(at.getTime() - DAY).toISOString());
			await db.delete(filterSourceSets);
			await db.delete(runs);
			await okRun(filterId, at, 999);
			const none = await activities().loadRun(await newRun(filterId));
			expect(none.since).toBeNull();
		});

		it("forgets earlier runs when the title changes", async () => {
			const filterId = await newFilter();
			await db
				.update(filters)
				.set({ titleChangedAt: new Date(Date.now() - 10 * DAY) });
			const at = new Date(Date.now() - 5 * HOUR);
			await okRun(filterId, at);
			const before = await activities().loadRun(await newRun(filterId));
			expect(before.since).toBe(new Date(at.getTime() - DAY).toISOString());
			// The title changed after that run: it asked for something else.
			await db
				.update(filters)
				.set({ titleChangedAt: new Date(Date.now() - 2 * HOUR) });
			const after = await activities().loadRun(await newRun(filterId));
			expect(after.since).toBeNull();
		});

		it("forgets earlier runs when the set's values change, or the source-wide ones", async () => {
			const filterId = await newFilter();
			await db
				.update(filters)
				.set({ titleChangedAt: new Date(Date.now() - 10 * DAY) });
			const [row] = await db
				.insert(filterSourceSets)
				.values({
					source: "linkedin",
					filterId,
					custom: { locations: ["Brazil"] },
					changedAt: new Date(Date.now() - 9 * DAY),
				})
				.returning({ id: filterSourceSets.id });
			const setId = row?.id as number;
			const at = new Date(Date.now() - 5 * HOUR);
			await okRun(filterId, at, setId);
			const run = () =>
				newRun(filterId, 10, "cli", setId).then((id) =>
					activities().loadRun(id),
				);
			expect((await run()).since).toBe(
				new Date(at.getTime() - DAY).toISOString(),
			);
			await db
				.update(filterSourceSets)
				.set({ changedAt: new Date(Date.now() - HOUR) })
				.where(eq(filterSourceSets.id, setId));
			expect((await run()).since).toBeNull();
			// Source-wide values are under every row, so they reset it too.
			await db
				.update(filterSourceSets)
				.set({ changedAt: new Date(Date.now() - 9 * DAY) })
				.where(eq(filterSourceSets.id, setId));
			expect((await run()).since).not.toBeNull();
			await db.insert(filterSourceSets).values({
				source: "linkedin",
				filterId: null,
				custom: {},
				changedAt: new Date(Date.now() - HOUR),
			});
			expect((await run()).since).toBeNull();
		});

		it("passes the parsed custom values to the plugin", async () => {
			const filterId = await newFilter();
			await db.insert(filterSourceSets).values({
				source: "linkedin",
				filterId,
				custom: { locations: ["Brazil", "Spain"] },
			});
			const [row] = await db.select().from(filterSourceSets);
			fake.records = [];
			const result = await execute(
				await newRun(filterId, 10, "cli", row?.id as number),
			);
			expect(result.status).toBe("ok");
			expect(fake.triggered[0]?.search).toEqual({
				title: FILTER_TITLE,
				remote: "only",
				maxAgeDays: 1,
				custom: { locations: ["Brazil", "Spain"] },
			});
		});

		it("fails before anything is sent when the custom values are invalid", async () => {
			const filterId = await newFilter();
			const [row] = await db
				.insert(filterSourceSets)
				.values({
					source: "linkedin",
					filterId,
					custom: { locations: "Brazil" },
				})
				.returning({ id: filterSourceSets.id });
			const runId = await newRun(filterId, 10, "cli", row?.id as number);
			const result = await execute(runId);
			expect(result.status).toBe("failed");
			expect(result.error).toContain("invalid custom values for linkedin.fake");
			expect(result.error).toContain("locations");
			expect(fake.triggerCalls).toBe(0);
			expect(await runRow(runId)).toMatchObject({
				status: "failed",
				recordsBilled: 0,
			});
		});

		it("sends nothing for a source that is off, or a filter with no title", async () => {
			const filterId = await newFilter();
			await db.update(sources).set({ enabled: false });
			const off = await execute(await newRun(filterId));
			expect(off.status).toBe("failed");
			expect(off.error).toContain("the source linkedin is off");

			await db.update(sources).set({ enabled: true });
			await db.update(filters).set({ title: "" });
			const empty = await execute(await newRun(filterId));
			expect(empty.status).toBe("failed");
			expect(empty.error).toContain("has no title");
			expect(fake.triggerCalls).toBe(0);
		});
	});
});
