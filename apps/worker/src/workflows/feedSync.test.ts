// Runs the feed-sync workflow end to end with a fake feed plugin, against a
// real Postgres named by TEST_DATABASE_URL (see searchRun.test.ts). The file
// creates its own database and drops it afterwards. Without the variable the
// tests are skipped. Temporal runs in its test environment, never the live
// server, and nothing is fetched: the fake plugin yields records from memory.

import { fileURLToPath } from "node:url";
import { postingClassifications } from "@exporter/classify";
import { TASK_QUEUE, WORKFLOWS } from "@exporter/contract/workflows";
import {
	filterDismissals,
	filterPostings,
	filterSourceSets,
	filters,
} from "@exporter/filters";
import {
	jobs,
	type Posting,
	postingOrigins,
	rawPostings,
	rawRetention,
	setTtlDays,
} from "@exporter/postings";
import { plugins, runs, type StartedBy, sources } from "@exporter/runs";
import type { FeedPlugin } from "@exporter/sources";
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
import {
	type ActivityHandle,
	createFeedSyncActivities,
	type FeedSyncProgress,
} from "../activities/feedSync.ts";
import { recordPlugins } from "../plugins.ts";
import type { FeedSyncResult } from "./feedSync.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
	process.stderr.write(
		"feedSync.test.ts: database tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const DATABASE = `worker_feed_test_${process.pid}`;
const PLUGIN = "board.fake";
const NOW = new Date("2026-11-21T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

/** A raw record of the fake board. One with no `id` is invalid. */
function record(id: string | null, over: Record<string, unknown> = {}) {
	return {
		id,
		title: `Senior Go Engineer ${id}`,
		company: "Acme",
		workplace: "remote",
		posted: new Date(NOW.getTime() - DAY_MS).toISOString(),
		...over,
	};
}

/** What the fake plugin does and declares, set per test. */
const fake = {
	records: [] as unknown[],
	/** Thrown after the records, as a board error part way would be. */
	failAfter: null as string | null,
	requiredEnv: [] as string[],
	limit: "unknown" as FeedPlugin["enforcesRecordLimit"],
	calls: [] as { since: Date; maxRequests: number; settings: unknown }[],
	reset() {
		this.records = [];
		this.failAfter = null;
		this.requiredEnv = [];
		this.limit = "unknown";
		this.calls = [];
	},
};

/** A feed plugin that sends nothing anywhere. */
const fakeFeed: FeedPlugin = {
	name: PLUGIN,
	source: "board",
	provider: "fake",
	kind: "feed",
	appliesInputs: { title: false, location: false, remote: false, age: true },
	get enforcesRecordLimit() {
		return fake.limit;
	},
	get requiredEnv() {
		return fake.requiredEnv;
	},
	maxRequests: 7,
	settingsFields: z.strictObject({
		companies: z.array(z.string()).default([]),
	}),
	async *sync(since, maxRequests, ctx) {
		fake.calls.push({ since, maxRequests, settings: ctx.settings });
		yield* fake.records;
		if (fake.failAfter) throw new Error(fake.failAfter);
	},
	normalize(raw): Posting {
		const r = raw as Record<string, unknown>;
		if (typeof r.id !== "string") throw new Error("no id");
		return {
			source: "board",
			sourcePostingId: r.id,
			url: `https://board.example/jobs/${r.id}`,
			applyUrl: null,
			title: String(r.title),
			company: String(r.company),
			locationText: null,
			workplace: r.workplace as Posting["workplace"],
			postedAt: new Date(String(r.posted)),
			postedPrecision: "exact",
			payMin: null,
			payMax: null,
			payCurrency: null,
			payText: null,
			description: "",
		};
	},
};

describe.skipIf(!DB_URL)("feedSyncWorkflow (Postgres)", () => {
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
				rawRetention,
				postingOrigins,
				postingClassifications,
			}),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
		for (const statement of POSTINGS_VIEWS_SQL) {
			await db.execute(sql.raw(statement));
		}

		const quiet = () => {};
		workflowBundle = await bundleWorkflowCode({
			workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
			logger: {
				log: quiet,
				trace: quiet,
				debug: quiet,
				info: quiet,
				warn: quiet,
				error: quiet,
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
			sql`truncate runs, plugins, sources, filter_source_sets, filters, filter_postings, filter_dismissals, jobs, raw_postings, raw_retention, posting_origins, posting_classifications restart identity cascade`,
		);
		await recordPlugins(db, { plugins: [fakeFeed], loadErrors: [] });
		// A source starts off; these tests sync it.
		await db.update(sources).set({ enabled: true });
	});

	async function newFilter(
		fields: {
			title?: string;
			workplace?: "remote" | "any";
			enabled?: boolean;
			/** Null: a global filter; else the source it exists on. */
			source?: string | null;
		} = {},
	): Promise<number> {
		const [row] = await db
			.insert(filters)
			.values({
				title: fields.title ?? "go engineer",
				workplace: fields.workplace ?? "remote",
				enabled: fields.enabled ?? true,
				source: fields.source ?? null,
				maxAgeDays: 30,
				cap: 10,
			})
			.returning({ id: filters.id });
		return row?.id as number;
	}

	async function newRun(
		fields: {
			startedBy?: StartedBy;
			status?: "running" | "ok";
			startedAt?: Date;
		} = {},
	): Promise<number> {
		const [row] = await db
			.insert(runs)
			.values({
				filterId: null,
				plugin: PLUGIN,
				kind: "feed_sync",
				startedBy: fields.startedBy ?? "page",
				status: fields.status ?? "running",
				recordCap: 0,
				startedAt: fields.startedAt ?? NOW,
			})
			.returning({ id: runs.id });
		return row?.id as number;
	}

	async function execute(
		runId: number,
		processEnv: Record<string, string | undefined> = {},
	): Promise<FeedSyncResult> {
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue: TASK_QUEUE,
			workflowBundle,
			activities: {
				...createFeedSyncActivities({
					db,
					plugins: [fakeFeed],
					env: processEnv,
					now: () => NOW,
				}),
				...createClassifyActivities({ db, jev: null, now: () => NOW }),
			},
		});
		// Started by the contract's name, as the API starts it.
		return worker.runUntil(
			env.client.workflow.execute<
				(args: { runId: number }) => Promise<FeedSyncResult>
			>(WORKFLOWS.feedSync, {
				args: [{ runId }],
				taskQueue: TASK_QUEUE,
				workflowId: `feed-sync-test-${runId}-${Date.now()}`,
			}),
		);
	}

	async function runRow(runId: number) {
		const [row] = await db.select().from(runs).where(eq(runs.id, runId));
		return row;
	}

	async function pluginRow() {
		const [row] = await db
			.select()
			.from(plugins)
			.where(eq(plugins.name, PLUGIN));
		return row;
	}

	it("syncs end to end: stores, links to every enabled filter, finishes ok", async () => {
		const go = await newFilter({ title: "Go engineer" });
		const goAny = await newFilter({ title: "go", workplace: "any" });
		await newFilter({ title: "go", enabled: false });
		await newFilter({ title: "rust" });
		fake.records = [
			record("1"),
			record("2", { workplace: "hybrid" }),
			record("3", { title: "Designer" }),
			record(null),
		];
		const runId = await newRun();

		const result = await execute(runId);
		expect(result).toEqual({
			runId,
			status: "ok",
			fetched: 4,
			invalid: 1,
			stored: 3,
			newPostings: 3,
			// go: 1 (2 is hybrid, 3 has no "go"); goAny: 1 and 2.
			linked: 3,
			error: null,
		});
		// The retention window (7 days by default), and the plugin's own request bound.
		expect(fake.calls).toEqual([
			{
				since: new Date(NOW.getTime() - 7 * DAY_MS),
				maxRequests: 7,
				settings: {},
			},
		]);
		expect(await runRow(runId)).toMatchObject({
			status: "ok",
			kind: "feed_sync",
			recordCap: 0,
			recordsBilled: 0,
			capHit: false,
			fetched: 4,
			invalid: 1,
			stored: 3,
			newPostings: 3,
			linked: 3,
			error: null,
		});
		const links = await db.select().from(filterPostings);
		expect(
			links
				.map((l) => [l.filterId, l.postingId, l.firstRunId])
				.sort((a, b) => (a[0] as number) - (b[0] as number)),
		).toEqual([
			[go, 1, runId],
			[goAny, 1, runId],
			[goAny, 2, runId],
		]);
		expect((await pluginRow())?.lastSuccessAt).toBeInstanceOf(Date);
		// The postings a filter matched (1 and 2) are classified, rules only
		// (no Jev here); 3 matched no filter, so it is not (D70).
		const classified = await db
			.select({
				postingId: postingClassifications.postingId,
				workplace: postingClassifications.workplace,
				needsJev: postingClassifications.needsJev,
			})
			.from(postingClassifications)
			.orderBy(postingClassifications.postingId);
		expect(classified.map((c) => [c.postingId, c.workplace])).toEqual([
			[1, "remote"],
			[2, "hybrid"],
		]);
		expect(classified.every((c) => c.needsJev)).toBe(true);
	});

	it("asks since now minus the retention TTL, whatever earlier syncs did", async () => {
		// With no earlier sync, and after an ok one a day ago: the same window.
		const first = await newRun();
		expect((await execute(first)).status).toBe("ok");
		expect(fake.calls[0]?.since).toEqual(new Date(NOW.getTime() - 7 * DAY_MS));

		fake.reset();
		await newRun({ status: "ok", startedAt: new Date(NOW.getTime() - DAY_MS) });
		const next = await newRun();
		expect((await execute(next)).status).toBe("ok");
		expect(fake.calls[0]?.since).toEqual(new Date(NOW.getTime() - 7 * DAY_MS));
	});

	it("reads the TTL each time, so changing it changes the window", async () => {
		await setTtlDays(db, 30);
		const runId = await newRun();
		expect((await execute(runId)).status).toBe("ok");
		expect(fake.calls[0]?.since).toEqual(new Date(NOW.getTime() - 30 * DAY_MS));

		fake.reset();
		await setTtlDays(db, 1);
		const next = await newRun();
		expect((await execute(next)).status).toBe("ok");
		expect(fake.calls[0]?.since).toEqual(new Date(NOW.getTime() - DAY_MS));
	});

	it("links to global filters and to the source's own filter, not to another source's", async () => {
		const all = await newFilter({ title: "go" });
		// The accept-everything filter of this source: no title, any workplace.
		const everything = await newFilter({
			title: "",
			workplace: "any",
			source: "board",
		});
		await newFilter({ title: "", workplace: "any", source: "linkedin" });
		fake.records = [record("1"), record("2", { title: "Designer" })];
		const result = await execute(await newRun());
		expect(result.linked).toBe(3);
		const links = await db.select().from(filterPostings);
		expect(links.map((l) => [l.filterId, l.postingId]).sort()).toEqual([
			[all, 1],
			[everything, 1],
			[everything, 2],
		]);
	});

	it("classifies only what a filter with a title matched, not what accept-everything alone took", async () => {
		await newFilter({ title: "", workplace: "any", source: "board" });
		await newFilter({ title: "go" });
		fake.records = [record("1"), record("2", { title: "Designer" })];
		expect((await execute(await newRun())).linked).toBe(3);
		const classified = await db
			.select({ postingId: postingClassifications.postingId })
			.from(postingClassifications);
		expect(classified.map((c) => c.postingId)).toEqual([1]);
	});

	it("does not sync a source that is off, and links nothing for it", async () => {
		await newFilter({ title: "go" });
		await db.update(sources).set({ enabled: false });
		fake.records = [record("1")];
		const runId = await newRun();
		const result = await execute(runId);
		expect(result.status).toBe("failed");
		expect(result.error).toContain("the source board is off");
		expect(fake.calls).toEqual([]);
		expect(await db.select().from(filterPostings)).toEqual([]);
	});

	it("gives the plugin the source's settings, and refuses ones it does not accept", async () => {
		await db.update(sources).set({ settings: { companies: ["acme"] } });
		const ok = await execute(await newRun());
		expect(ok.status).toBe("ok");
		expect(fake.calls[0]?.settings).toEqual({ companies: ["acme"] });

		fake.reset();
		await db.update(sources).set({ settings: { companies: 7 } });
		const bad = await execute(await newRun());
		expect(bad.status).toBe("failed");
		expect(bad.error).toContain("invalid settings for board.fake");
		expect(fake.calls).toEqual([]);
	});

	it("does not link a posting a filter has dismissed, however often it syncs", async () => {
		const go = await newFilter({ title: "go" });
		const other = await newFilter({ title: "go" });
		fake.records = [record("1"), record("2")];
		await execute(await newRun());
		expect(
			(await db.select().from(filterPostings)).filter((l) => l.filterId === go),
		).toHaveLength(2);

		// The person removes the first filter's postings: both are dismissed.
		await db.delete(filterPostings).where(eq(filterPostings.filterId, go));
		await db.insert(filterDismissals).values([
			{ filterId: go, postingId: 1 },
			{ filterId: go, postingId: 2 },
		]);
		fake.records = [record("1"), record("2"), record("3")];
		await execute(await newRun());

		const links = await db.select().from(filterPostings);
		const pairs = links.map((l) => [l.filterId, l.postingId]);
		// `go` gets only the new posting; `other` keeps everything.
		expect(pairs.filter(([f]) => f === go)).toEqual([[go, 3]]);
		expect(
			pairs
				.filter(([f]) => f === other)
				.map(([, p]) => p)
				.sort(),
		).toEqual([1, 2, 3]);
	});

	it("has no age rule: an old posting links when its title matches", async () => {
		const go = await newFilter({ title: "go" });
		fake.records = [
			record("1", {
				posted: new Date(NOW.getTime() - 100 * DAY_MS).toISOString(),
			}),
		];
		await execute(await newRun());
		expect(
			(await db.select().from(filterPostings)).map((l) => l.filterId),
		).toEqual([go]);
	});

	it("fails closed when a required variable is unset: nothing is sent, the plugin shows the error", async () => {
		const runId = await newRun();
		for (const processEnv of [{}, { BOARD_KEY: "  " }]) {
			fake.reset();
			fake.requiredEnv = ["BOARD_KEY"];
			await db
				.update(runs)
				.set({ status: "running", error: null })
				.where(eq(runs.id, runId));
			const result = await execute(runId, processEnv);
			expect(result.status).toBe("failed");
			expect(result.error).toContain(
				"Missing required environment variable: BOARD_KEY",
			);
			expect(fake.calls).toEqual([]);
		}
		expect(await runRow(runId)).toMatchObject({
			status: "failed",
			recordsBilled: 0,
			fetched: 0,
		});
		expect((await pluginRow())?.lastError).toContain("BOARD_KEY");
		expect((await pluginRow())?.lastSuccessAt).toBeNull();
	});

	it("refuses an unattended start unless the plugin is capped or free", async () => {
		for (const startedBy of ["chat", "mcp", "schedule", "agent"] as const) {
			fake.reset();
			const runId = await newRun({ startedBy });
			const result = await execute(runId);
			expect(result.status).toBe("failed");
			expect(result.error).toContain(`not from ${startedBy}`);
			expect(fake.calls).toEqual([]);
		}
		fake.reset();
		fake.limit = "yes";
		const capped = await newRun({ startedBy: "mcp" });
		expect((await execute(capped)).status).toBe("ok");
		expect(fake.calls).toHaveLength(1);
	});

	it("keeps and links what was stored when the feed fails part way, and ends failed", async () => {
		await newFilter({ title: "go" });
		fake.records = [record("1"), record("2")];
		fake.failAfter = "board.fake: board.example answered HTTP 502";
		const runId = await newRun();

		const result = await execute(runId);
		expect(result).toMatchObject({
			status: "failed",
			fetched: 2,
			stored: 2,
			linked: 2,
		});
		expect(result.error).toContain("HTTP 502");
		expect(await runRow(runId)).toMatchObject({
			status: "failed",
			recordsBilled: 0,
			stored: 2,
			linked: 2,
		});
		expect((await pluginRow())?.lastError).toContain("HTTP 502");
		expect(await db.select().from(rawPostings)).toHaveLength(2);
	});

	it("clears the plugin's last error when a later sync succeeds", async () => {
		fake.records = [record("1")];
		fake.failAfter = "board.fake: board.example answered HTTP 429";
		expect((await execute(await newRun())).status).toBe("failed");
		expect((await pluginRow())?.lastError).toContain("HTTP 429");

		fake.reset();
		fake.records = [record("2")];
		expect((await execute(await newRun())).status).toBe("ok");
		const row = await pluginRow();
		expect(row?.lastError).toBeNull();
		expect(row?.lastSuccessAt).toBeInstanceOf(Date);
	});

	it("resumes a sync cut short from its last heartbeat, without counting twice", async () => {
		// Three boards of two jobs each; the feed checkpoints between boards.
		const boards = [
			[record("a1"), record("a2")],
			[record("b1"), record("b2")],
			[record("c1"), record("c2")],
		];
		const asked: number[] = [];
		const paged: FeedPlugin = {
			...fakeFeed,
			async *sync(_since, _max, ctx) {
				const from =
					(ctx.resumeFrom as { next?: number } | undefined)?.next ?? 0;
				for (let board = from; board < boards.length; board += 1) {
					ctx.checkpoint?.({ next: board });
					asked.push(board);
					yield* boards[board] ?? [];
				}
			},
		};
		const runId = await newRun();
		const input = { runId, plugin: PLUGIN, since: NOW.toISOString() };

		// Attempt 1: the worker shuts down once both jobs of board 1 are
		// stored, before the next checkpoint.
		const beats: FeedSyncProgress[] = [];
		const abort = new AbortController();
		let stored = 0;
		const first: ActivityHandle = {
			heartbeatDetails: undefined,
			heartbeat: (details) => beats.push(details),
			cancellationSignal: abort.signal,
		};
		const attempt1 = createFeedSyncActivities({
			db,
			plugins: [
				{
					...paged,
					normalize(raw) {
						stored += 1;
						if (stored === 4) abort.abort(new Error("WORKER_SHUTDOWN"));
						return fakeFeed.normalize(raw);
					},
				},
			],
			env: {},
			now: () => NOW,
			activity: () => first,
		});
		await expect(attempt1.syncFeed(input)).rejects.toThrow("WORKER_SHUTDOWN");
		const last = beats.at(-1);
		expect(last).toMatchObject({
			cursor: { next: 1 },
			atCursor: { fetched: 2, invalid: 0, stored: 2 },
			newPostings: 4,
		});
		expect(last?.postingIds).toHaveLength(4);

		// Attempt 2 resumes at board 1: board 0 is not asked again, and the
		// jobs of board 1 stored before the shutdown are not counted new twice.
		asked.length = 0;
		const attempt2 = createFeedSyncActivities({
			db,
			plugins: [paged],
			env: {},
			now: () => NOW,
			activity: () => ({
				heartbeatDetails: last,
				heartbeat: () => {},
				cancellationSignal: new AbortController().signal,
			}),
		});
		const result = await attempt2.syncFeed(input);
		expect(asked).toEqual([1, 2]);
		expect(result).toMatchObject({
			fetched: 6,
			invalid: 0,
			stored: 6,
			newPostings: 6,
			error: null,
		});
		expect(result.postingIds).toHaveLength(6);
		expect(await db.select().from(rawPostings)).toHaveLength(6);
		expect(await db.select().from(postingOrigins)).toHaveLength(6);
	});

	it("does nothing for a run that is not running", async () => {
		const runId = await newRun({ status: "ok" });
		expect((await execute(runId)).status).toBe("skipped");
		expect(fake.calls).toEqual([]);
	});
});
