// The operations against a real Postgres named by TEST_DATABASE_URL (see
// test-db.ts). Without the variable, these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { classifyAndSave } from "@exporter/classify";
import type { StartedBy } from "@exporter/contract";
import { jobs, postings } from "@exporter/postings";
import { plugins, runs } from "@exporter/runs";
import { searches, searchPostings } from "@exporter/searches";
import { call, ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import type { RunSettings } from "../config.ts";
import { allowedHosts } from "../origin.ts";
import { StartFailed, type StartSearchRun } from "../temporal.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { recordingStarter, testDeps, testSettings } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"operations.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const cli = { context: { startedBy: "cli" as StartedBy } };

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason?: string } | undefined>;
}

describe.skipIf(!TEST_DATABASE_URL)("operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
	});

	function router(
		settings: Partial<RunSettings> = {},
		over: Partial<RouterDeps> = {},
	) {
		return createRouter(
			testDeps(pong, {
				db,
				settings: { ...testSettings, ...settings },
				...over,
			}),
		);
	}

	async function addSearch(
		fields: { identifier?: string; recordCap?: number } = {},
	) {
		return call(
			router().searches.create,
			{
				identifier: fields.identifier ?? "backend",
				title: "backend engineer",
				...fields,
			},
			cli,
		);
	}

	async function addPlugin(
		name = "linkedin.brightdata",
		kind: "search" | "feed" = "search",
	) {
		const [source, provider] = name.split(".") as [string, string];
		await db.insert(plugins).values({ name, source, provider, kind });
	}

	describe("searches", () => {
		test("create fills the defaults from the settings; get, update, delete", async () => {
			const created = await call(
				router({ defaultMaxAgeDays: 7, defaultRecordCap: 20 }).searches.create,
				{ identifier: "backend", title: "backend engineer" },
				cli,
			);
			expect(created).toMatchObject({
				identifier: "backend",
				title: "backend engineer",
				location: null,
				remote: "any",
				sources: [],
				schedule: null,
				maxAgeDays: 7,
				recordCap: 20,
				enabled: true,
			});
			expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);

			const r = router();
			expect(await call(r.searches.get, { id: created.id }, cli)).toEqual(
				created,
			);

			const updated = await call(
				r.searches.update,
				{ id: created.id, recordCap: 10, location: "Brazil", enabled: false },
				cli,
			);
			expect(updated).toMatchObject({
				recordCap: 10,
				location: "Brazil",
				enabled: false,
				maxAgeDays: 7,
			});
			const cleared = await call(
				r.searches.update,
				{ id: created.id, location: null },
				cli,
			);
			expect(cleared.location).toBeNull();

			expect(
				(await call(r.searches.list, {}, cli)).searches.map((s) => s.id),
			).toEqual([created.id]);

			expect(
				(
					await failure(
						call(
							r.searches.delete,
							{ id: created.id },
							{ context: { startedBy: "chat" } },
						),
					)
				).code,
			).toBe("FORBIDDEN");
			expect(await call(r.searches.delete, { id: created.id }, cli)).toEqual(
				{},
			);
			expect(
				(await failure(call(r.searches.get, { id: created.id }, cli))).code,
			).toBe("NOT_FOUND");
			expect(
				(await failure(call(r.searches.delete, { id: created.id }, cli))).code,
			).toBe("NOT_FOUND");
		});

		test("the default defaults are 5 days and 50 records", async () => {
			expect(await addSearch()).toMatchObject({ maxAgeDays: 5, recordCap: 50 });
		});

		test("an identifier already taken is a conflict", async () => {
			await addSearch();
			expect((await failure(addSearch())).code).toBe("CONFLICT");
		});

		test("an identifier left out or empty is filled from title and location, unique", async () => {
			const r = router();
			const create = (input: {
				title: string;
				location?: string;
				identifier?: string;
			}) => call(r.searches.create, input, cli);
			const sre = { title: "Site Reliability Engineer", location: "Brazil" };
			expect((await create(sre)).identifier).toBe(
				"Site Reliability Engineer · Brazil",
			);
			expect((await create({ ...sre, identifier: "" })).identifier).toBe(
				"Site Reliability Engineer · Brazil (2)",
			);
			expect((await create({ ...sre, identifier: "  " })).identifier).toBe(
				"Site Reliability Engineer · Brazil (3)",
			);
			expect(
				(await create({ title: "Site Reliability Engineer" })).identifier,
			).toBe("Site Reliability Engineer");
			expect((await create({ title: "100% remote" })).identifier).toBe(
				"100% remote",
			);
			expect((await create({ title: "100% remote" })).identifier).toBe(
				"100% remote (2)",
			);
		});
	});

	describe("searches.run", () => {
		test("admits a run per plugin and starts its workflow with the run ID", async () => {
			await addPlugin();
			const search = await addSearch();
			const starter = recordingStarter();
			const output = await call(
				router({ ceiling: 1000 }, { startSearchRun: starter }).searches.run,
				{ id: search.id },
				{ context: { startedBy: "page" } },
			);
			expect(output.runIds).toHaveLength(1);
			expect(starter.started).toEqual([{ runId: output.runIds[0] as number }]);
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({
				id: output.runIds[0],
				searchId: search.id,
				plugin: "linkedin.brightdata",
				kind: "search",
				startedBy: "page",
				status: "running",
				recordCap: 50,
			});
		});

		test("with no ceiling set, a billed run is admitted (no monthly limit)", async () => {
			await addPlugin();
			const search = await addSearch();
			const starter = recordingStarter();
			const output = await call(
				router({}, { startSearchRun: starter }).searches.run,
				{ id: search.id },
				cli,
			);
			expect(output.runIds).toHaveLength(1);
			expect(starter.started).toHaveLength(1);
		});

		test("refuses an unattended run of a plugin without an enforced limit, and records it", async () => {
			await addPlugin();
			const search = await addSearch();
			const starter = recordingStarter();
			const error = await failure(
				call(
					router({}, { startSearchRun: starter }).searches.run,
					{ id: search.id },
					{ context: { startedBy: "chat" } },
				),
			);
			expect(error.code).toBe("FORBIDDEN");
			expect(error.data?.reason).toBe("unattended_unenforced");
			expect(starter.started).toEqual([]);
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({
				status: "refused",
				startedBy: "chat",
				recordsBilled: 0,
			});
		});

		test("runs an unattended plugin that declares an enforced limit", async () => {
			await addPlugin();
			await db.update(plugins).set({ enforcesRecordLimit: "yes" });
			const search = await addSearch();
			const output = await call(
				router({}).searches.run,
				{ id: search.id },
				{ context: { startedBy: "mcp" } },
			);
			expect(output.runIds).toHaveLength(1);
		});

		test("refused when this run's cap would go over the ceiling", async () => {
			await addPlugin();
			const search = await addSearch();
			// 20 held by another search's run: under the ceiling of 60, so the
			// gate admits; 20 + 50 is over it, so the admit step refuses.
			await db.insert(runs).values({
				searchId: search.id + 100,
				plugin: "linkedin.brightdata",
				kind: "search",
				startedBy: "cli",
				status: "running",
				recordCap: 20,
			});
			const starter = recordingStarter();
			const error = await failure(
				call(
					router({ ceiling: 60 }, { startSearchRun: starter }).searches.run,
					{ id: search.id },
					cli,
				),
			);
			expect(error.code).toBe("FORBIDDEN");
			expect(error.data?.reason).toBe("over_ceiling");
			expect(error.message).toContain("over_ceiling");
			expect(starter.started).toEqual([]);
			const refused = await db
				.select()
				.from(runs)
				.where(eq(runs.status, "refused"));
			expect(refused).toHaveLength(1);
		});

		test("once the month has reached the ceiling, the refusal is recorded as a run", async () => {
			await addPlugin();
			const search = await addSearch({ recordCap: 1 });
			await db.insert(runs).values({
				searchId: null,
				plugin: "linkedin.brightdata",
				kind: "search",
				startedBy: "cli",
				status: "ok",
				recordCap: 60,
				recordsBilled: 60,
			});
			const error = await failure(
				call(router({ ceiling: 60 }).searches.run, { id: search.id }, cli),
			);
			expect(error.data?.reason).toBe("over_ceiling");
			// searches.run admits itself: the refusal leaves a refused run.
			const refused = await db
				.select()
				.from(runs)
				.where(eq(runs.status, "refused"));
			expect(refused).toHaveLength(1);
		});

		test("refused as a duplicate while the same search and plugin run", async () => {
			await addPlugin();
			const search = await addSearch();
			const starter = recordingStarter();
			const r = router({ ceiling: 1000 }, { startSearchRun: starter });
			await call(r.searches.run, { id: search.id }, cli);
			const error = await failure(call(r.searches.run, { id: search.id }, cli));
			expect(error.code).toBe("CONFLICT");
			expect(error.data?.reason).toBe("already_running");
			expect(starter.started).toHaveLength(1);
			expect(await db.select().from(runs)).toHaveLength(1);
		});

		test("a workflow that did not start fails its run, which frees the plugin", async () => {
			await addPlugin();
			const search = await addSearch();
			const unreachable: StartSearchRun = async ({ runId }) => {
				throw new StartFailed(`run ${runId}: no Temporal`, false, undefined);
			};
			const error = await failure(
				call(
					router({ ceiling: 1000 }, { startSearchRun: unreachable }).searches
						.run,
					{ id: search.id },
					cli,
				),
			);
			expect(error.code).toBe("SERVICE_UNAVAILABLE");
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({ status: "failed", recordsBilled: 0 });
		});

		test("a named plugin that is not loaded, or a source with no plugin, is a bad request", async () => {
			await addPlugin();
			const search = await addSearch();
			const r = router({ ceiling: 1000 });
			expect(
				(
					await failure(
						call(
							r.searches.run,
							{ id: search.id, plugin: "linkedin.apify" },
							cli,
						),
					)
				).code,
			).toBe("BAD_REQUEST");
			expect(
				(
					await failure(
						call(r.searches.run, { id: search.id, source: "wellfound" }, cli),
					)
				).code,
			).toBe("BAD_REQUEST");
			expect((await failure(call(r.searches.run, { id: 999 }, cli))).code).toBe(
				"NOT_FOUND",
			);
		});

		test("runs fake.local only when the API has it switched on", async () => {
			await addPlugin("fake.local");
			const search = await addSearch();
			const off = await failure(
				call(
					router({ ceiling: 1000 }).searches.run,
					{ id: search.id, plugin: "fake.local" },
					cli,
				),
			);
			expect(off.code).toBe("BAD_REQUEST");
			expect(await db.select().from(runs)).toEqual([]);

			const starter = recordingStarter();
			const on = await call(
				router(
					{ ceiling: 1000, blockedPlugins: [] },
					{ startSearchRun: starter },
				).searches.run,
				{ id: search.id, source: "fake" },
				cli,
			);
			expect(on.runIds).toHaveLength(1);
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({ plugin: "fake.local", status: "running" });
		});

		test("a feed source links stored postings and records a run with nothing billed", async () => {
			// The search first: creating it would already link (see below).
			const search = await addSearch();
			await addPlugin("greenhouse.test", "feed");
			const ids = await addPostings([
				{ source: "greenhouse", title: "Senior Backend Engineer" },
				{ source: "greenhouse", title: "Frontend Engineer" },
				{ source: "linkedin", title: "Backend Engineer" },
			]);
			const starter = recordingStarter();
			const output = await call(
				router({ ceiling: 1000 }, { startSearchRun: starter }).searches.run,
				{ id: search.id, source: "greenhouse" },
				cli,
			);
			expect(starter.started).toEqual([]);
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({
				id: output.runIds[0],
				kind: "local_link",
				status: "ok",
				recordCap: 0,
				recordsBilled: 0,
				linked: 1,
			});
			const links = await db.select().from(searchPostings);
			expect(links.map((l) => l.postingId)).toEqual([ids[0] as number]);
		});

		test("create links stored feed postings at once; update links again and drops stale local links, never provider links", async () => {
			await addPlugin("greenhouse.test", "feed");
			await addPlugin("lever.test", "feed");
			await addPlugin("linkedin.brightdata", "search");
			const [backend, sre, linkedin, leverBackend] = await addPostings([
				{ source: "greenhouse", title: "Senior Backend Engineer" },
				{ source: "greenhouse", title: "Site Reliability Engineer" },
				{ source: "linkedin", title: "Backend Engineer" },
				{ source: "lever", title: "Backend Engineer" },
			]);
			const starter = recordingStarter();
			const r = router({ ceiling: 1000 }, { startSearchRun: starter });
			const search = await call(
				r.searches.create,
				{
					identifier: "be",
					title: "backend engineer",
					sources: ["greenhouse"],
				},
				cli,
			);
			// Nothing is fetched: one local_link run, for the covered feed source.
			expect(starter.started).toEqual([]);
			const linkRuns = await db.select().from(runs);
			expect(linkRuns).toMatchObject([
				{ kind: "local_link", plugin: "greenhouse.test", status: "ok" },
			]);
			const linkedIds = async () =>
				(
					await db
						.select({ id: searchPostings.postingId })
						.from(searchPostings)
						.where(eq(searchPostings.searchId, search.id))
				)
					.map((l) => l.id)
					.sort((x, y) => x - y);
			expect(await linkedIds()).toEqual([backend as number]);

			// A provider run's link (LinkedIn) is the provider's own match.
			const [providerRun] = await db
				.insert(runs)
				.values({
					searchId: search.id,
					plugin: "linkedin.brightdata",
					kind: "search",
					startedBy: "cli",
					status: "ok",
					recordCap: 10,
				})
				.returning();
			await db.insert(searchPostings).values({
				searchId: search.id,
				postingId: linkedin as number,
				firstRunId: providerRun?.id as number,
			});

			// A new title: the backend local link goes, the SRE one comes, the
			// provider link stays. The abbreviation matches the full title.
			await call(r.searches.update, { id: search.id, title: "SRE" }, cli);
			expect(await linkedIds()).toEqual([sre as number, linkedin as number]);

			// Changing the identifier only does not link again.
			const before = (await db.select().from(runs)).length;
			await call(r.searches.update, { id: search.id, identifier: "x" }, cli);
			expect((await db.select().from(runs)).length).toBe(before);

			// Every source: the lever posting is covered now.
			await call(
				r.searches.update,
				{ id: search.id, title: "Backend Engineer", sources: [] },
				cli,
			);
			expect(await linkedIds()).toEqual([
				backend as number,
				linkedin as number,
				leverBackend as number,
			]);
		});

		test("over HTTP, a refusal is a 403 naming the reason", async () => {
			await addPlugin();
			const search = await addSearch();
			const app = createApp({
				...testDeps(pong, {
					db,
					settings: { ...testSettings, ceiling: 0 },
				}),
				allowedHosts: allowedHosts(4400),
			});
			const response = await app.fetch(
				new Request(`http://localhost:4400/api/searches/${search.id}/run`, {
					method: "POST",
					headers: {
						host: "localhost:4400",
						"content-type": "application/json",
					},
					body: "{}",
				}),
			);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				code: "FORBIDDEN",
				status: 403,
				message: expect.stringContaining("over_ceiling"),
				data: { reason: "over_ceiling" },
			});
		});
	});

	describe("feeds.sync", () => {
		test("admits a feed_sync run holding nothing and starts its workflow, with no ceiling set", async () => {
			await addPlugin("himalayas.api", "feed");
			const starter = recordingStarter();
			// No ceiling: free feeds pass the budget gate anyway.
			const output = await call(
				router({}, { startFeedSync: starter }).feeds.sync,
				{ plugin: "himalayas.api" },
				{ context: { startedBy: "page" } },
			);
			expect(starter.started).toEqual([{ runId: output.runId }]);
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({
				id: output.runId,
				searchId: null,
				plugin: "himalayas.api",
				kind: "feed_sync",
				startedBy: "page",
				status: "running",
				recordCap: 0,
			});
		});

		test("is not counted or refused by a reached ceiling", async () => {
			await addPlugin("himalayas.api", "feed");
			await db.insert(runs).values({
				searchId: null,
				plugin: "linkedin.brightdata",
				kind: "search",
				startedBy: "cli",
				status: "ok",
				recordCap: 60,
				recordsBilled: 60,
			});
			const output = await call(
				router({ ceiling: 60 }).feeds.sync,
				{ plugin: "himalayas.api" },
				cli,
			);
			expect(output.runId).toBeGreaterThan(0);
		});

		test("refuses a second sync of the same plugin while one is unfinished", async () => {
			await addPlugin("himalayas.api", "feed");
			const starter = recordingStarter();
			const r = router({}, { startFeedSync: starter });
			await call(r.feeds.sync, { plugin: "himalayas.api" }, cli);
			const error = await failure(
				call(r.feeds.sync, { plugin: "himalayas.api" }, cli),
			);
			expect(error.code).toBe("CONFLICT");
			expect(error.data?.reason).toBe("already_running");
			expect(starter.started).toHaveLength(1);
		});

		test("refuses a plugin that is not loaded or not a feed, before any run", async () => {
			await addPlugin("linkedin.brightdata", "search");
			await db.insert(plugins).values({
				name: "remotive.api",
				source: "remotive",
				provider: "api",
				kind: "feed",
				loadError: "boom",
			});
			const r = router();
			for (const plugin of [
				"linkedin.brightdata",
				"remotive.api",
				"nope.api",
			]) {
				const error = await failure(call(r.feeds.sync, { plugin }, cli));
				expect(error.code).toBe("BAD_REQUEST");
			}
			expect(await db.select().from(runs)).toEqual([]);
		});

		test("a workflow that did not start fails its run, which frees the plugin", async () => {
			await addPlugin("himalayas.api", "feed");
			const unreachable: StartSearchRun = async ({ runId }) => {
				throw new StartFailed(`run ${runId}: no Temporal`, false, undefined);
			};
			const error = await failure(
				call(
					router({}, { startFeedSync: unreachable }).feeds.sync,
					{ plugin: "himalayas.api" },
					cli,
				),
			);
			expect(error.code).toBe("SERVICE_UNAVAILABLE");
			expect(error.data?.reason).toBe("workflow_not_started");
			const [run] = await db.select().from(runs);
			expect(run).toMatchObject({ status: "failed", recordsBilled: 0 });
			// Freed: a new sync is admitted.
			const starter = recordingStarter();
			await call(
				router({}, { startFeedSync: starter }).feeds.sync,
				{ plugin: "himalayas.api" },
				cli,
			);
			expect(starter.started).toHaveLength(1);
		});
	});

	describe("budget.get", () => {
		test("splits the month's records into used and held", async () => {
			const base = {
				plugin: "linkedin.brightdata",
				kind: "search" as const,
				startedBy: "cli" as const,
			};
			await db.insert(runs).values([
				{
					...base,
					searchId: 1,
					status: "ok",
					recordCap: 50,
					recordsBilled: 10,
				},
				{ ...base, searchId: 2, status: "running", recordCap: 50 },
				{ ...base, searchId: 3, status: "unknown", recordCap: 5 },
				{
					...base,
					searchId: 4,
					status: "refused",
					recordCap: 50,
					recordsBilled: 0,
				},
			]);
			const budget = await call(router({ ceiling: 100 }).budget.get, {}, cli);
			expect(budget).toMatchObject({
				ceiling: 100,
				recordsUsed: 15,
				recordsHeld: 50,
				refusingPaidRuns: false,
			});
			expect(budget.month).toMatch(/^\d{4}-\d{2}$/);

			expect(
				await call(router({ ceiling: 65 }).budget.get, {}, cli),
			).toMatchObject({ refusingPaidRuns: true });
			expect(await call(router().budget.get, {}, cli)).toMatchObject({
				ceiling: null,
				// No ceiling: no monthly limit.
				refusingPaidRuns: false,
			});
		});

		test("names the month in the app's time zone", async () => {
			// 02:00 UTC on 1 December is still November in São Paulo.
			const budget = await call(
				router({ ceiling: 10 }, { now: () => new Date("2026-12-01T02:00:00Z") })
					.budget.get,
				{},
				cli,
			);
			expect(budget.month).toBe("2026-11");
		});
	});

	describe("runs", () => {
		test("list: newest first, filtered by search and status, limited", async () => {
			const base = {
				plugin: "linkedin.brightdata",
				kind: "search" as const,
				startedBy: "cli" as const,
				recordCap: 5,
			};
			await db.insert(runs).values([
				{
					...base,
					searchId: 1,
					status: "ok",
					startedAt: new Date("2026-11-01T00:00:00Z"),
				},
				{
					...base,
					searchId: 1,
					status: "failed",
					startedAt: new Date("2026-11-02T00:00:00Z"),
				},
				{
					...base,
					searchId: 2,
					status: "ok",
					startedAt: new Date("2026-11-03T00:00:00Z"),
				},
			]);
			const r = router();
			const all = (await call(r.runs.list, {}, cli)).runs;
			expect(all.map((run) => run.searchId)).toEqual([2, 1, 1]);
			expect(all[0]?.startedAt).toBe("2026-11-03T00:00:00.000Z");
			expect(all[0]?.finishedAt).toBeNull();

			const ofOne = (await call(r.runs.list, { searchId: 1 }, cli)).runs;
			expect(ofOne.map((run) => run.status)).toEqual(["failed", "ok"]);
			const ok = (await call(r.runs.list, { status: "ok" }, cli)).runs;
			expect(ok.map((run) => run.searchId)).toEqual([2, 1]);
			const both = (await call(r.runs.list, { searchId: 1, status: "ok" }, cli))
				.runs;
			expect(both).toHaveLength(1);
			expect((await call(r.runs.list, { limit: 1 }, cli)).runs).toHaveLength(1);

			const id = all[0]?.id as number;
			expect((await call(r.runs.get, { id }, cli)).id).toBe(id);
			expect((await failure(call(r.runs.get, { id: 999 }, cli))).code).toBe(
				"NOT_FOUND",
			);
		});

		test("abandon: a running run becomes unknown, only for a person", async () => {
			const [stuck] = await db
				.insert(runs)
				.values({
					plugin: "linkedin.brightdata",
					kind: "search",
					startedBy: "page",
					recordCap: 5,
					searchId: 1,
					status: "running",
				})
				.returning({ id: runs.id });
			const id = stuck?.id as number;
			const r = router();

			for (const startedBy of ["chat", "mcp"] as const) {
				const refused = await failure(
					call(r.runs.abandon, { id }, { context: { startedBy } }),
				);
				expect(refused.code).toBe("FORBIDDEN");
			}
			expect((await call(r.runs.get, { id }, cli)).status).toBe("running");

			const run = await call(
				r.runs.abandon,
				{ id },
				{ context: { startedBy: "page" } },
			);
			expect(run).toMatchObject({ id, status: "unknown", recordsBilled: null });
			expect(run.error).toContain("abandoned by page");
			expect(run.finishedAt).not.toBeNull();

			expect((await failure(call(r.runs.abandon, { id }, cli))).code).toBe(
				"CONFLICT",
			);
			expect((await failure(call(r.runs.abandon, { id: 999 }, cli))).code).toBe(
				"NOT_FOUND",
			);
		});
	});

	type PostingSeed = {
		source?: string;
		title?: string;
		jobId?: number;
		workplace?: "remote" | "hybrid" | "onsite" | "unknown";
		postedAt?: Date | null;
	};

	/** Inserts postings, each in its own job unless one is given. */
	async function addPostings(seeds: PostingSeed[]): Promise<number[]> {
		const ids: number[] = [];
		let n = 0;
		for (const seed of seeds) {
			n++;
			let jobId = seed.jobId;
			if (jobId === undefined) {
				const [job] = await db.insert(jobs).values({}).returning();
				jobId = job?.id as number;
			}
			const [row] = await db
				.insert(postings)
				.values({
					source: seed.source ?? "linkedin",
					sourcePostingId: `p${n}-${Math.random()}`,
					jobId,
					url: `https://example.com/jobs/${n}`,
					title: seed.title ?? `Engineer ${n}`,
					company: "Acme",
					workplace: seed.workplace ?? "remote",
					postedAt: seed.postedAt === undefined ? new Date() : seed.postedAt,
					postedPrecision: seed.postedAt === null ? null : "exact",
					description: `Description ${n}`,
					firstSeenAt: new Date(),
					lastSeenAt: new Date(),
				})
				.returning({ id: postings.id });
			ids.push(row?.id as number);
		}
		return ids;
	}

	describe("postings", () => {
		test("list pages through postings without descriptions", async () => {
			await addPostings([{}, {}, {}, {}, {}]);
			const r = router();
			// Not linked to any search: only `scope: "all"` lists them.
			expect(
				(await call(r.postings.list, { page: 1, limit: 2 }, cli)).total,
			).toBe(0);
			const first = await call(
				r.postings.list,
				{ scope: "all", page: 1, limit: 2 },
				cli,
			);
			expect(first.postings).toHaveLength(2);
			expect(first).toMatchObject({ page: 1, limit: 2, total: 5 });
			for (const posting of first.postings) {
				expect(posting).not.toHaveProperty("description");
			}
			const last = await call(
				r.postings.list,
				{ scope: "all", page: 3, limit: 2 },
				cli,
			);
			expect(last.postings).toHaveLength(1);
			const seen = new Set(
				[
					...first.postings,
					...(
						await call(
							r.postings.list,
							{ scope: "all", page: 2, limit: 2 },
							cli,
						)
					).postings,
					...last.postings,
				].map((p) => p.id),
			);
			expect(seen.size).toBe(5);
		});

		test("list filters by search, source, text, workplace and posting date", async () => {
			const search = await addSearch();
			const [a, b] = await addPostings([
				{ source: "linkedin", title: "Backend Engineer", workplace: "remote" },
				{ source: "greenhouse", title: "Data_Scientist", workplace: "onsite" },
				{
					source: "linkedin",
					title: "Old Backend Role",
					postedAt: new Date("2026-01-01T00:00:00Z"),
				},
			]);
			await db
				.insert(searchPostings)
				.values({ searchId: search.id, postingId: a as number, firstRunId: 1 });
			const r = router();
			const ids = async (input: Record<string, unknown>) =>
				(
					await call(r.postings.list, { scope: "all", ...input }, cli)
				).postings.map((p) => p.id);
			const byDefault = async () =>
				(await call(r.postings.list, {}, cli)).postings.map((p) => p.id);

			// By default only postings an enabled search matched.
			expect(await byDefault()).toEqual([a as number]);
			expect(await ids({ searchId: search.id })).toEqual([a as number]);
			expect(await ids({ source: "greenhouse" })).toEqual([b as number]);
			expect((await ids({ text: "backend" })).length).toBe(2);
			expect(await ids({ text: "backend engineer" })).toEqual([a as number]);
			// `_` is a letter here, not a LIKE wildcard.
			expect(await ids({ text: "a_s" })).toEqual([b as number]);
			expect(await ids({ text: "ACME data" })).toEqual([b as number]);
			expect(await ids({ workplace: "onsite" })).toEqual([b as number]);
			expect((await ids({ postedSince: "2026-06-01" })).length).toBe(2);
			expect(
				(await ids({ postedSince: "2025-12-31T00:00:00-03:00" })).length,
			).toBe(3);
			// A disabled search's postings leave the default scope.
			await db
				.update(searches)
				.set({ enabled: false })
				.where(eq(searches.id, search.id));
			expect(await byDefault()).toEqual([]);
			expect(await ids({ searchId: search.id })).toEqual([a as number]);
		});

		test("get returns the description and the other postings of the same job", async () => {
			const [first] = await addPostings([{ source: "linkedin" }]);
			const [job] = await db
				.select({ jobId: postings.jobId })
				.from(postings)
				.where(eq(postings.id, first as number));
			const [second] = await addPostings([
				{ source: "greenhouse", jobId: job?.jobId },
			]);
			await addPostings([{}]);

			const output = await call(
				router().postings.get,
				{ id: first as number },
				cli,
			);
			expect(output.posting).toMatchObject({
				id: first,
				description: expect.stringContaining("Description"),
			});
			expect(output.sameJob.map((p) => p.id)).toEqual([second as number]);
			expect(output.sameJob[0]).not.toHaveProperty("description");
			// The list counts every posting of each job (D34, D51).
			const listed = await call(router().postings.list, { scope: "all" }, cli);
			expect(
				Object.fromEntries(listed.postings.map((p) => [p.id, p.jobPostings])),
			).toMatchObject({ [first as number]: 2, [second as number]: 2 });
			expect(listed.postings.every((p) => (p.jobPostings ?? 0) >= 1)).toBe(
				true,
			);
			expect(
				(await failure(call(router().postings.get, { id: 999 }, cli))).code,
			).toBe("NOT_FOUND");
		});

		test("get lists the searches a posting matched and how", async () => {
			const one = await addSearch({ identifier: "one" });
			const two = await addSearch({ identifier: "two" });
			const [posting, other] = await addPostings([{}, {}]);
			const [provider, local] = await db
				.insert(runs)
				.values([
					{
						searchId: one.id,
						plugin: "linkedin.brightdata",
						kind: "search" as const,
						startedBy: "cli" as const,
						status: "ok" as const,
						recordCap: 10,
						startedAt: new Date("2026-11-01T00:00:00Z"),
					},
					{
						searchId: null,
						plugin: "greenhouse.api",
						kind: "feed_sync" as const,
						startedBy: "schedule" as const,
						status: "ok" as const,
						recordCap: 0,
						startedAt: new Date("2026-11-02T00:00:00Z"),
					},
				])
				.returning();
			await db.insert(searchPostings).values([
				{
					searchId: two.id,
					postingId: posting as number,
					firstRunId: local?.id as number,
				},
				{
					searchId: one.id,
					postingId: posting as number,
					firstRunId: provider?.id as number,
				},
			]);
			const output = await call(
				router().postings.get,
				{ id: posting as number },
				cli,
			);
			expect(output.matchedSearches).toEqual([
				{
					id: one.id,
					identifier: "one",
					title: "backend engineer",
					enabled: true,
					how: "provider",
					runId: provider?.id as number,
					plugin: "linkedin.brightdata",
					linkedAt: "2026-11-01T00:00:00.000Z",
				},
				{
					id: two.id,
					identifier: "two",
					title: "backend engineer",
					enabled: true,
					how: "local",
					runId: local?.id as number,
					plugin: "greenhouse.api",
					linkedAt: "2026-11-02T00:00:00.000Z",
				},
			]);
			const none = await call(
				router().postings.get,
				{ id: other as number },
				cli,
			);
			expect(none.matchedSearches).toEqual([]);
		});

		test("list shows and filters by the classifier's attributes (D70, proposed)", async () => {
			const [sre, onsite, contractor, unclassified] = await addPostings([
				{ title: "Staff Site Reliability Engineer" },
				{ title: "Senior Data Engineer", workplace: "onsite" },
				{ title: "Platform Engineer" },
				{ title: "Designer" },
			]);
			const input = (
				title: string,
				description: string,
				workplace = "remote",
			) => ({
				title,
				company: "Acme",
				locationText: null,
				workplace: workplace as "remote" | "onsite",
				remoteScope: "unknown" as const,
				description,
			});
			await classifyAndSave(db, [
				{
					postingId: sre as number,
					input: input(
						"Staff Site Reliability Engineer",
						"8+ years of experience with Kubernetes and Terraform. Bachelor's degree or equivalent experience. Work in UTC-3 to UTC+0 hours.",
					),
				},
				{
					postingId: onsite as number,
					input: input(
						"Senior Data Engineer",
						"Bachelor's degree required. 3+ years of experience with Kafka.",
						"onsite",
					),
				},
				{
					postingId: contractor as number,
					input: input(
						"Platform Engineer",
						"Independent contractor role. Kubernetes. Must work PST business hours.",
					),
				},
			]);
			const r = router();
			const ids = async (filters: Record<string, unknown>) =>
				(
					await call(r.postings.list, { scope: "all", ...filters }, cli)
				).postings
					.map((p) => p.id)
					.sort((x, y) => x - y);

			const listed = await call(
				r.postings.list,
				{ scope: "all", limit: 10 },
				cli,
			);
			const first = listed.postings.find((p) => p.id === sre);
			expect(first?.classification).toMatchObject({
				seniority: "staff",
				roleFamily: "sre",
				degree: "soft",
				yearsMin: 8,
				brazil: "unverified",
				skills: ["kubernetes", "sre", "terraform"],
			});
			expect(first?.classification?.evidence.degree).toContain("equivalent");
			expect(
				listed.postings.find((p) => p.id === unclassified)?.classification,
			).toBe(null);

			// `open` keeps what is not plainly closed to Brazil, unclassified included.
			expect(await ids({ brazil: "open" })).toEqual([
				sre as number,
				contractor as number,
				unclassified as number,
			]);
			expect(await ids({ brazil: "no" })).toEqual([onsite as number]);
			expect(await ids({ degree: "strict" })).toEqual([onsite as number]);
			// Lenient: unclassified postings stay.
			expect(await ids({ degree: "not-strict" })).toEqual([
				sre as number,
				contractor as number,
				unclassified as number,
			]);
			expect(await ids({ hiringModel: "contractor" })).toEqual([
				contractor as number,
			]);
			expect(await ids({ seniority: "staff" })).toEqual([sre as number]);
			expect(await ids({ roleFamily: "platform" })).toEqual([
				contractor as number,
			]);
			expect(await ids({ skills: "kubernetes" })).toEqual([
				sre as number,
				contractor as number,
			]);
			expect(await ids({ skills: "kubernetes,terraform" })).toEqual([
				sre as number,
			]);
			expect(await ids({ maxYears: 5 })).toEqual([
				onsite as number,
				contractor as number,
			]);
			// PST (UTC-8) is 5 hours from Brazil; UTC-3..0 meets it.
			expect(await ids({ nearBrazilTime: "yes" })).toEqual([
				sre as number,
				onsite as number,
			]);

			const detail = await call(r.postings.get, { id: sre as number }, cli);
			expect(detail.posting.classification?.roleFamily).toBe("sre");
		});

		test("classifier.status counts coverage, values and fit, and classifierState drills in (D70, proposed)", async () => {
			const [sre, platform, onsite, designer, unmatched] = await addPostings([
				{ title: "Staff Site Reliability Engineer" },
				{ title: "Platform Engineer" },
				{ title: "Senior Data Engineer", workplace: "onsite" },
				{ title: "Designer" },
				{ title: "Accountant" },
			]);
			// Only postings a saved search matched count (D70): four of five.
			const search = await addSearch();
			await db.insert(searchPostings).values(
				[sre, platform, onsite, designer].map((postingId) => ({
					searchId: search.id,
					postingId: postingId as number,
					firstRunId: 1,
				})),
			);
			const input = (
				title: string,
				description: string,
				workplace: "remote" | "onsite" = "remote",
			) => ({
				title,
				company: "Acme",
				locationText: null,
				workplace,
				remoteScope: "unknown" as const,
				description,
			});
			await classifyAndSave(db, [
				{
					postingId: sre as number,
					input: input(
						"Staff Site Reliability Engineer",
						"Kubernetes. Bachelor's degree or equivalent experience. Contractor role. UTC-3 hours.",
					),
				},
				{
					postingId: onsite as number,
					input: input(
						"Senior Data Engineer",
						"Bachelor's degree required.",
						"onsite",
					),
				},
			]);
			// One answer from Jev, as the worker would save it.
			await classifyAndSave(
				db,
				[
					{
						postingId: platform as number,
						input: input("Platform Engineer", "Go."),
					},
				],
				{
					jev: {
						async systemOne(request) {
							const answers: Record<string, unknown> = {};
							for (const name of Object.keys(request.questions)) {
								answers[name] =
									name === "seniority"
										? { choice: "senior", confidence: 0.9 }
										: { choice: "not_stated", confidence: 0.9 };
							}
							return {
								model: "typesafe/jev-test",
								answers,
								usage: { input_tokens: 3 },
							};
						},
					},
				},
			);

			// Classified, but matched by no search: left out of the status.
			await classifyAndSave(db, [
				{
					postingId: unmatched as number,
					input: input("Accountant", "Excel."),
				},
			]);

			const status = await call(router().classifier.status, {}, cli);
			expect(status.coverage).toMatchObject({
				postings: 4,
				stored: 5,
				classified: 3,
				unclassified: 1,
				stale: 0,
				withJev: 1,
				lastDay: 3,
			});
			// The rules left gaps on the two without Jev.
			expect(status.coverage.waitingJev).toBe(2);
			expect(status.sweep.state).toBe("none");
			const seniority = status.attributes.find(
				(a) => a.attribute === "seniority",
			);
			expect(seniority?.values).toEqual(
				expect.arrayContaining([
					{ value: "senior", postings: 2, byJev: 1 },
					{ value: "staff", postings: 1, byJev: 0 },
				]),
			);
			expect(status.jev.find((j) => j.attribute === "seniority")).toEqual({
				attribute: "seniority",
				answers: 1,
				meanConfidence: 0.9,
			});
			expect(status.jevModels).toEqual([
				{ model: "typesafe/jev-test", postings: 1 },
			]);
			expect(status.stated).toMatchObject({ timezone: 1, skills: 3 });
			const data = status.byRole.find((r) => r.roleFamily === "data");
			expect(data).toMatchObject({
				postings: 1,
				brazilOpen: 0,
				strictDegree: 1,
				fit: 0,
			});
			const sreRole = status.byRole.find((r) => r.roleFamily === "sre");
			expect(sreRole).toMatchObject({ postings: 1, brazilOpen: 1, fit: 1 });

			const ids = async (
				classifierState:
					| "unclassified"
					| "stale"
					| "waiting-jev"
					| "jev"
					| "rules-only",
			) =>
				(await call(r().postings.list, { classifierState }, cli)).postings
					.map((p) => p.id)
					.sort((x, y) => x - y);
			const r = () => router();
			expect(await ids("jev")).toEqual([platform as number]);
			expect(await ids("rules-only")).toEqual([
				sre as number,
				onsite as number,
			]);
			expect((await ids("unclassified")).length).toBe(1);
			expect(await ids("stale")).toEqual([]);
			expect((await ids("waiting-jev")).length).toBe(2);
		});

		test("classify starts the sweep, and says when Temporal is unreachable", async () => {
			const started: { all: boolean }[] = [];
			const r = router(
				{},
				{
					startClassify: async (args) => {
						started.push(args);
						return { workflowId: "exporter-classify", alreadyRunning: false };
					},
				},
			);
			expect(await call(r.postings.classify, {}, cli)).toEqual({
				workflowId: "exporter-classify",
				alreadyRunning: false,
			});
			await call(r.postings.classify, { all: true }, cli);
			expect(started).toEqual([{ all: false }, { all: true }]);

			const down = router(
				{},
				{
					startClassify: async () => {
						throw new StartFailed("no connection", false, null);
					},
				},
			);
			const error = await failure(call(down.postings.classify, {}, cli));
			expect(error.code).toBe("SERVICE_UNAVAILABLE");
			expect(error.message).toContain("Temporal is unreachable");
		});
	});

	describe("plugins.list", () => {
		test("lists the plugins the worker wrote; empty is valid", async () => {
			expect(await call(router().plugins.list, {}, cli)).toEqual({
				plugins: [],
			});
			await addPlugin();
			await db.insert(plugins).values({
				name: "broken.test",
				source: "broken",
				provider: "test",
				kind: "search",
				loadError: "boom",
			});
			const { plugins: listed } = await call(router().plugins.list, {}, cli);
			expect(listed).toEqual([
				{
					name: "broken.test",
					source: "broken",
					provider: "test",
					kind: null,
					lastSuccessAt: null,
					lastError: null,
					loadError: "boom",
				},
				{
					name: "linkedin.brightdata",
					source: "linkedin",
					provider: "brightdata",
					kind: "search",
					lastSuccessAt: null,
					lastError: null,
					loadError: null,
				},
			]);
		});
	});
});
