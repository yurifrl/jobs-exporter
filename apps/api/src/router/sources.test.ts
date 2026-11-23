// `sources.*`, and `filters.run` over sources and custom sets, against a real
// Postgres named by TEST_DATABASE_URL (see test-db.ts). Without the variable
// these tests are skipped. Nothing is fetched: runs are only admitted.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { postingClassifications } from "@exporter/classify";
import type { StartedBy } from "@exporter/contract";
import { filterPostings, filterSourceSets, filters } from "@exporter/filters";
import { jobs, rawPostings } from "@exporter/postings";
import { plugins, runs, setCeiling, sources } from "@exporter/runs";
import { call, ORPCError } from "@orpc/server";
import { asc, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { recordingStarter, testDeps, testSettings } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");

/** What the plugin rows say the plugins accept (what the worker writes). */
const LOCATIONS_SCHEMA = {
	type: "object",
	properties: {
		locations: { type: "array", items: { type: "string" }, default: [] },
	},
	additionalProperties: false,
};
const COMPANIES_SCHEMA = {
	type: "object",
	properties: {
		companies: {
			type: "array",
			items: { type: "string", enum: ["acme", "globex"] },
			default: [],
		},
	},
	additionalProperties: false,
};

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason?: string } | undefined>;
}

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"sources.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

describe.skipIf(!TEST_DATABASE_URL)("sources (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_sources_test_${process.pid}`,
		);
		db = test_db.db;
	});
	afterAll(async () => {
		await test_db?.drop();
	});
	beforeEach(async () => {
		await test_db.reset();
		// What the worker records: LinkedIn (a search plugin that bills, with
		// custom fields), Greenhouse (a feed, with settings), both off.
		await db.insert(plugins).values([
			{
				name: "linkedin.brightdata",
				source: "linkedin",
				provider: "brightdata",
				kind: "search",
				enforcesRecordLimit: "yes",
				customFieldsSchema: LOCATIONS_SCHEMA,
			},
			{
				name: "greenhouse.api",
				source: "greenhouse",
				provider: "api",
				kind: "feed",
				enforcesRecordLimit: "free",
				settingsFieldsSchema: COMPANIES_SCHEMA,
			},
		]);
		await db.insert(sources).values([
			{ name: "linkedin", enabled: false },
			{ name: "greenhouse", enabled: false },
		]);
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

	/** The monthly record ceiling, as the page sets it (null: no limit). */
	const ceiling = (n: number | null) => setCeiling(db, n);

	const on = (...names: string[]) =>
		Promise.all(
			names.map((name) =>
				db.update(sources).set({ enabled: true }).where(eq(sources.name, name)),
			),
		);

	async function addFilter(title = "backend engineer", cap = 250) {
		return call(router().filters.create, { title, cap }, cli);
	}

	async function addPosting(source: string, title: string, n: number) {
		const [job] = await db.insert(jobs).values({}).returning();
		const [row] = await db
			.insert(rawPostings)
			.values({
				source,
				sourcePostingId: `p${n}`,
				jobId: job?.id as number,
				url: `https://example.com/${n}`,
				title,
				company: "Acme",
				workplace: "remote",
				description: "text",
				firstSeenAt: new Date(),
				lastSeenAt: new Date(),
			})
			.returning({ id: rawPostings.id });
		return row?.id as number;
	}

	describe("sources.list", () => {
		test("shows each source with its schemas, counts, run state, sets and last run", async () => {
			await on("linkedin");
			const filter = await addFilter("backend engineer", 100);
			const first = await addPosting("linkedin", "Backend Engineer", 1);
			await addPosting("linkedin", "Designer", 2);
			await db
				.insert(filterPostings)
				.values({ filterId: filter.id, postingId: first, firstRunId: 1 });
			await ceiling(1000);
			const r = router();
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: null,
					sets: [{ custom: { locations: ["Brazil"] } }],
				},
				cli,
			);
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [
						{ custom: { locations: ["Portugal"] }, cap: 40 },
						{ custom: {} },
					],
				},
				cli,
			);
			const [run] = await db
				.insert(runs)
				.values({
					filterId: filter.id,
					plugin: "linkedin.brightdata",
					kind: "search",
					startedBy: "cli",
					status: "ok",
					recordCap: 40,
				})
				.returning();

			const { sources: listed } = await call(r.sources.list, {}, cli);
			expect(listed.map((s) => s.name)).toEqual(["greenhouse", "linkedin"]);
			const [greenhouse, linkedin] = listed;
			expect(greenhouse).toMatchObject({
				enabled: false,
				kind: "feed",
				billsPerRecord: false,
				customFieldsSchema: null,
				settingsFieldsSchema: COMPANIES_SCHEMA,
				settings: {},
				acceptAll: false,
				counts: { raw: 0, postings: 0 },
				canRun: false,
				cannotRunReason: "the source is off",
			});
			expect(linkedin).toMatchObject({
				enabled: true,
				kind: "search",
				primaryPlugin: "linkedin.brightdata",
				billsPerRecord: true,
				plugins: [
					{
						name: "linkedin.brightdata",
						loadError: null,
						lastSuccessAt: null,
						lastError: null,
					},
				],
				customFieldsSchema: LOCATIONS_SCHEMA,
				settingsFieldsSchema: null,
				// Two rows are in the table, one of them stored but not linked.
				counts: { raw: 2, postings: 1 },
				canRun: true,
				cannotRunReason: null,
				sourceWide: { custom: { locations: ["Brazil"] }, cap: null },
			});
			const row = linkedin?.filters[0];
			expect(row).toMatchObject({
				filterId: filter.id,
				title: "backend engineer",
				enabled: true,
			});
			// Two sets: two fetches, each over the source-wide values.
			expect(row?.fetches).toMatchObject([
				{
					custom: { locations: ["Portugal"] },
					cap: 40,
					own: { custom: { locations: ["Portugal"] }, cap: 40 },
					lastRun: null,
				},
				{
					custom: { locations: ["Brazil"] },
					cap: 100,
					own: { custom: {}, cap: null },
					lastRun: null,
				},
			]);
			expect(row?.fetches.map((f) => f.setId)).not.toContain(null);
			// The run of the first set shows up as that fetch's last run.
			await db
				.update(runs)
				.set({ setId: row?.fetches[0]?.setId as number })
				.where(eq(runs.id, (run as { id: number }).id));
			const again = await call(r.sources.list, {}, cli);
			expect(
				again.sources[1]?.filters[0]?.fetches.map((f) => f.lastRun?.id ?? null),
			).toEqual([(run as { id: number }).id, null]);
		});

		test("says why a source cannot run: no titled filter, or no ceiling", async () => {
			await on("linkedin");
			const reason = async (limit: number | null) => {
				await ceiling(limit);
				return (await call(router().sources.list, {}, cli)).sources.find(
					(s) => s.name === "linkedin",
				)?.cannotRunReason;
			};
			expect(await reason(100)).toContain("no enabled filter");
			await addFilter();
			expect(await reason(null)).toContain("no monthly ceiling");
			expect(await reason(100)).toBeNull();
			// A disabled filter does not count.
			await db.update(filters).set({ enabled: false });
			expect(await reason(100)).toContain("no enabled filter");
		});

		test("leaves out the plugins the API blocks", async () => {
			await db.insert(plugins).values({
				name: "fake.local",
				source: "fake",
				provider: "local",
				kind: "search",
			});
			await db.insert(sources).values({ name: "fake", enabled: true });
			const { sources: listed } = await call(router().sources.list, {}, cli);
			expect(listed.map((s) => s.name)).toEqual(["greenhouse", "linkedin"]);
		});
	});

	describe("sources.update", () => {
		test("a source that bills cannot be switched on without a ceiling, nor by an agent", async () => {
			const noCeiling = await failure(
				call(router().sources.update, { name: "linkedin", enabled: true }, cli),
			);
			expect(noCeiling.code).toBe("FORBIDDEN");
			expect(noCeiling.data?.reason).toBe("no_ceiling");
			expect(noCeiling.message).toContain("budget.update");

			await ceiling(100);
			for (const who of ["chat", "mcp", "schedule", "agent"] as const) {
				const refused = await failure(
					call(
						router().sources.update,
						{ name: "linkedin", enabled: true },
						as(who),
					),
				);
				expect(refused.data?.reason).toBe("attended_only");
			}
			const [still] = await db
				.select()
				.from(sources)
				.where(eq(sources.name, "linkedin"));
			expect(still?.enabled).toBe(false);

			const updated = await call(
				router().sources.update,
				{ name: "linkedin", enabled: true },
				as("page"),
			);
			expect(updated).toMatchObject({ name: "linkedin", enabled: true });
		});

		test("a source that bills is refused with no ceiling, and switches on once the page has set one", async () => {
			const r = router();
			const refused = await failure(
				call(r.sources.update, { name: "linkedin", enabled: true }, as("page")),
			);
			expect(refused.data?.reason).toBe("no_ceiling");
			await call(r.budget.update, { ceiling: 2000 }, as("page"));
			expect(
				await call(
					r.sources.update,
					{ name: "linkedin", enabled: true },
					as("page"),
				),
			).toMatchObject({ name: "linkedin", enabled: true });
			// Removing the limit later does not switch it off: a paid run of a
			// source that is already on is admitted with no ceiling.
			await call(r.budget.update, { ceiling: null }, as("page"));
			const { sources: listed } = await call(r.sources.list, {}, cli);
			expect(listed.find((s) => s.name === "linkedin")?.enabled).toBe(true);
		});

		test("a free source may be switched on or off by an agent", async () => {
			const r = router();
			expect(
				await call(
					r.sources.update,
					{ name: "greenhouse", enabled: true },
					as("mcp"),
				),
			).toMatchObject({ enabled: true });
			expect(
				await call(
					r.sources.update,
					{ name: "greenhouse", enabled: false },
					as("chat"),
				),
			).toMatchObject({ enabled: false });
		});

		test("an unknown source is not found", async () => {
			const error = await failure(
				call(router().sources.update, { name: "nowhere", enabled: true }, cli),
			);
			expect(error.code).toBe("NOT_FOUND");
		});

		test("settings are checked against the plugin's schema, and replaced whole", async () => {
			const r = router();
			const bad = await failure(
				call(
					r.sources.update,
					{ name: "greenhouse", settings: { companies: ["nope"] } },
					cli,
				),
			);
			expect(bad.code).toBe("BAD_REQUEST");
			expect(bad.message).toContain("settings");
			const extra = await failure(
				call(
					r.sources.update,
					{ name: "greenhouse", settings: { other: 1 } },
					cli,
				),
			);
			expect(extra.code).toBe("BAD_REQUEST");
			const ok = await call(
				r.sources.update,
				{ name: "greenhouse", settings: { companies: ["acme"] } },
				cli,
			);
			expect(ok.settings).toEqual({ companies: ["acme"] });
			expect(
				(
					await call(
						r.sources.update,
						{ name: "greenhouse", settings: {} },
						cli,
					)
				).settings,
			).toEqual({});
			// LinkedIn declares no settings.
			const none = await failure(
				call(r.sources.update, { name: "linkedin", settings: { a: 1 } }, cli),
			);
			expect(none.message).toContain("no settings");
		});

		test("accept-everything: only a feed; creates a filter with no title that links the stored rows, and deleting it removes the links", async () => {
			await on("greenhouse");
			await addPosting("greenhouse", "Designer", 1);
			await addPosting("greenhouse", "Anything", 2);
			await addPosting("lever", "Elsewhere", 3);
			const r = router();

			const search = await failure(
				call(r.sources.update, { name: "linkedin", acceptAll: true }, cli),
			);
			expect(search.code).toBe("BAD_REQUEST");

			const created = await call(
				r.sources.update,
				{ name: "greenhouse", acceptAll: true },
				cli,
			);
			expect(created.acceptAll).toBe(true);
			expect(created.counts).toEqual({ raw: 2, postings: 2, expiring: 0 });
			const [filter] = await db.select().from(filters);
			expect(filter).toMatchObject({
				title: "",
				source: "greenhouse",
				workplace: "any",
				enabled: true,
			});
			expect(await db.select().from(filterPostings)).toHaveLength(2);
			expect(await db.select().from(runs)).toMatchObject([
				{ kind: "local_link", plugin: "greenhouse.api", linked: 2 },
			]);

			// Twice makes no second filter.
			await call(
				r.sources.update,
				{ name: "greenhouse", acceptAll: true },
				cli,
			);
			expect(await db.select().from(filters)).toHaveLength(1);

			const removed = await call(
				r.sources.update,
				{ name: "greenhouse", acceptAll: false },
				cli,
			);
			expect(removed).toMatchObject({
				acceptAll: false,
				counts: { raw: 2, postings: 0 },
			});
			expect(await db.select().from(filters)).toHaveLength(0);
			expect(await db.select().from(filterPostings)).toHaveLength(0);
			expect(await db.select().from(rawPostings)).toHaveLength(3);
		});

		test("accept-everything filter is not classified, and cannot be edited as a filter", async () => {
			await on("greenhouse");
			const posting = await addPosting("greenhouse", "Designer", 1);
			const r = router();
			await call(
				r.sources.update,
				{ name: "greenhouse", acceptAll: true },
				cli,
			);
			const status = await call(r.classifier.status, {}, cli);
			// It is a posting (the view shows it) that the classifier leaves alone.
			expect(status.coverage).toMatchObject({ postings: 0, unclassified: 0 });
			expect(
				await db
					.select()
					.from(postingClassifications)
					.where(eq(postingClassifications.postingId, posting)),
			).toHaveLength(0);
			const [filter] = await db.select().from(filters);
			const error = await failure(
				call(r.filters.update, { id: filter?.id as number, title: "x" }, cli),
			);
			expect(error.code).toBe("BAD_REQUEST");
		});

		test("turning on a feed source links what it stored while off", async () => {
			await addPosting("greenhouse", "Backend Engineer", 1);
			const r = router();
			await addFilter();
			expect(await db.select().from(filterPostings)).toHaveLength(0);
			await call(r.sources.update, { name: "greenhouse", enabled: true }, cli);
			expect(await db.select().from(filterPostings)).toHaveLength(1);
		});
	});

	describe("sources.putSets", () => {
		const sets = async () =>
			db.select().from(filterSourceSets).orderBy(asc(filterSourceSets.id));

		test("replaces the sets of a pair; bumps changed_at only where the values changed; keeps a row's ID", async () => {
			const filter = await addFilter();
			await ceiling(100);
			const r = router();
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [
						{ custom: { locations: ["Brazil"] } },
						{ custom: { locations: ["Spain"] } },
					],
				},
				cli,
			);
			const [a, b] = await sets();
			// Age both rows, so a bump shows.
			const past = new Date("2026-01-01T00:00:00Z");
			await db.update(filterSourceSets).set({ changedAt: past });

			// The same values in the other order, and a cap on one: no values changed.
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [
						{ custom: { locations: ["Spain"] }, cap: 30 },
						{ custom: { locations: ["Brazil"] } },
					],
				},
				cli,
			);
			expect(
				(await sets()).map((s) => [s.id, s.cap, s.changedAt.getTime()]),
			).toEqual([
				[(a as { id: number }).id, null, past.getTime()],
				[(b as { id: number }).id, 30, past.getTime()],
			]);

			// One value changed: that row's changed_at moves, and it keeps its ID.
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [
						{ custom: { locations: ["Spain"] }, cap: 30 },
						{ custom: { locations: ["Chile"] } },
					],
				},
				cli,
			);
			const after = await sets();
			expect(after.map((s) => s.id)).toEqual([
				(a as { id: number }).id,
				(b as { id: number }).id,
			]);
			expect(after[0]?.custom).toEqual({ locations: ["Chile"] });
			expect(after[0]?.changedAt.getTime()).toBeGreaterThan(past.getTime());
			expect(after[1]?.changedAt.getTime()).toBe(past.getTime());

			// Fewer sets removes the rest; an empty list removes all.
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [{ custom: { locations: ["Chile"] } }],
				},
				cli,
			);
			expect(await sets()).toHaveLength(1);
			const out = await call(
				r.sources.putSets,
				{ source: "linkedin", filterId: filter.id, sets: [] },
				cli,
			);
			expect(await sets()).toHaveLength(0);
			expect(out.name).toBe("linkedin");
		});

		test("a source has at most one source-wide set, kept apart from the filters' sets", async () => {
			const filter = await addFilter();
			await ceiling(100);
			const r = router();
			const many = await failure(
				call(
					r.sources.putSets,
					{
						source: "linkedin",
						filterId: null,
						sets: [{ custom: {} }, { custom: {} }],
					},
					cli,
				),
			);
			expect(many.code).toBe("BAD_REQUEST");
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: null,
					sets: [{ custom: { locations: ["Brazil"] } }],
				},
				cli,
			);
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [{ custom: { locations: ["Spain"] } }],
				},
				cli,
			);
			// Replacing the filter's sets leaves the source-wide one alone.
			await call(
				r.sources.putSets,
				{ source: "linkedin", filterId: filter.id, sets: [] },
				cli,
			);
			expect(await sets()).toMatchObject([
				{ filterId: null, custom: { locations: ["Brazil"] } },
			]);
		});

		test("refuses values the plugin does not accept, an unknown filter and a filter of one source", async () => {
			await ceiling(100);
			const r = router();
			const wrongType = await failure(
				call(
					r.sources.putSets,
					{
						source: "linkedin",
						filterId: null,
						sets: [{ custom: { locations: "Brazil" } }],
					},
					cli,
				),
			);
			expect(wrongType.code).toBe("BAD_REQUEST");
			const unknownField = await failure(
				call(
					r.sources.putSets,
					{
						source: "linkedin",
						filterId: null,
						sets: [{ custom: { place: "x" } }],
					},
					cli,
				),
			);
			expect(unknownField.code).toBe("BAD_REQUEST");
			// A source with no custom fields takes no values.
			const none = await failure(
				call(
					r.sources.putSets,
					{
						source: "greenhouse",
						filterId: null,
						sets: [{ custom: { a: 1 } }],
					},
					cli,
				),
			);
			expect(none.message).toContain("takes no values");
			const missing = await failure(
				call(
					r.sources.putSets,
					{ source: "linkedin", filterId: 99, sets: [] },
					cli,
				),
			);
			expect(missing.code).toBe("NOT_FOUND");
			await on("greenhouse");
			await call(
				r.sources.update,
				{ name: "greenhouse", acceptAll: true },
				cli,
			);
			const [scoped] = await db.select().from(filters);
			const own = await failure(
				call(
					r.sources.putSets,
					{ source: "linkedin", filterId: scoped?.id as number, sets: [] },
					cli,
				),
			);
			expect(own.code).toBe("BAD_REQUEST");
			expect(await sets()).toHaveLength(0);
		});

		test("a cap is for a source that bills, and only for a person", async () => {
			await ceiling(100);
			const r = router();
			const free = await failure(
				call(
					r.sources.putSets,
					{
						source: "greenhouse",
						filterId: null,
						sets: [{ custom: {}, cap: 5 }],
					},
					cli,
				),
			);
			expect(free.message).toContain("does not bill per record");
			for (const who of ["chat", "mcp", "agent"] as const) {
				const refused = await failure(
					call(
						r.sources.putSets,
						{
							source: "linkedin",
							filterId: null,
							sets: [{ custom: {}, cap: 5 }],
						},
						as(who),
					),
				);
				expect(refused.data?.reason).toBe("attended_only");
			}
			// An agent may set values without a cap.
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: null,
					sets: [{ custom: { locations: ["Brazil"] } }],
				},
				as("mcp"),
			);
			// No upper limit: above the filter's 500.
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: null,
					sets: [{ custom: {}, cap: 5000 }],
				},
				as("page"),
			);
			expect((await sets())[0]?.cap).toBe(5000);
		});
	});

	describe("filters.run over sources", () => {
		const runRows = () => db.select().from(runs).orderBy(asc(runs.id));

		test("runs every source that is on: a search run per set, a link for a feed", async () => {
			await on("linkedin", "greenhouse");
			await addPosting("greenhouse", "Backend Engineer", 1);
			const filter = await addFilter("backend engineer", 100);
			await db.delete(runs);
			const starter = recordingStarter();
			await ceiling(1000);
			const r = router({}, { startSearchRun: starter });
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [
						{ custom: { locations: ["Brazil"] } },
						{ custom: { locations: ["Portugal"] }, cap: 30 },
					],
				},
				cli,
			);
			const { runIds } = await call(r.filters.run, { id: filter.id }, cli);
			expect(runIds).toHaveLength(3);
			expect(starter.started).toHaveLength(2);
			const rows = await runRows();
			const [one, two] = await db
				.select()
				.from(filterSourceSets)
				.orderBy(asc(filterSourceSets.id));
			expect(rows.map((x) => [x.plugin, x.kind, x.setId, x.recordCap])).toEqual(
				[
					["greenhouse.api", "local_link", null, 0],
					["linkedin.brightdata", "search", (one as { id: number }).id, 100],
					["linkedin.brightdata", "search", (two as { id: number }).id, 30],
				],
			);
			expect(
				rows.every((x) => x.status === "running" || x.kind === "local_link"),
			).toBe(true);
		});

		test("the same set cannot run twice at once, another set of the filter can", async () => {
			await on("linkedin");
			const filter = await addFilter();
			await ceiling(1000);
			const r = router();
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [
						{ custom: { locations: ["Brazil"] } },
						{ custom: { locations: ["Spain"] } },
					],
				},
				cli,
			);
			const [one] = await db
				.select()
				.from(filterSourceSets)
				.orderBy(asc(filterSourceSets.id));
			// One of the two is already running.
			await db.insert(runs).values({
				filterId: filter.id,
				setId: (one as { id: number }).id,
				plugin: "linkedin.brightdata",
				kind: "search",
				startedBy: "cli",
				status: "running",
				recordCap: 10,
			});
			const output = await call(r.filters.run, { id: filter.id }, cli);
			// The running set was refused, the other started.
			expect(output.runIds).toHaveLength(1);
			const rows = await runRows();
			expect(rows).toHaveLength(2);
			expect(rows[1]?.setId).not.toBe((one as { id: number }).id);
			// Both running: a third try is refused as a duplicate.
			const again = await failure(call(r.filters.run, { id: filter.id }, cli));
			expect(again.data?.reason).toBe("already_running");
		});

		test("a source that is off is not run, and naming it is a bad request", async () => {
			await on("greenhouse");
			const filter = await addFilter();
			// Creating the filter linked the feed's stored rows (a local_link run).
			await db.delete(runs);
			const starter = recordingStarter();
			await ceiling(1000);
			const r = router({}, { startSearchRun: starter });
			const output = await call(r.filters.run, { id: filter.id }, cli);
			// Only the feed source is on.
			expect((await runRows()).map((x) => x.plugin)).toEqual([
				"greenhouse.api",
			]);
			expect(output.runIds).toHaveLength(1);
			expect(starter.started).toEqual([]);

			const off = await failure(
				call(r.filters.run, { id: filter.id, source: "linkedin" }, cli),
			);
			expect(off.code).toBe("BAD_REQUEST");
			expect(off.message).toContain("is off");
			const named = await failure(
				call(
					r.filters.run,
					{ id: filter.id, plugin: "linkedin.brightdata" },
					cli,
				),
			);
			expect(named.message).toContain("is off");

			await db.update(sources).set({ enabled: false });
			const none = await failure(call(r.filters.run, { id: filter.id }, cli));
			expect(none.message).toContain("No source is on");
			expect(await runRows()).toHaveLength(1);
		});

		test("a filter with no title never reaches a search plugin", async () => {
			await on("linkedin");
			const [blank] = await db
				.insert(filters)
				.values({
					title: "",
					source: "linkedin",
					workplace: "any",
					maxAgeDays: 1,
					cap: 10,
				})
				.returning();
			const starter = recordingStarter();
			await ceiling(1000);
			const error = await failure(
				call(
					router({}, { startSearchRun: starter }).filters.run,
					{ id: blank?.id as number },
					cli,
				),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(starter.started).toEqual([]);
			expect(await runRows()).toEqual([]);
		});

		test("a source-wide cap beats the filter's, and a set's beats both", async () => {
			await on("linkedin");
			const filter = await addFilter("backend engineer", 100);
			await ceiling(10_000);
			const r = router();
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: null,
					sets: [{ custom: {}, cap: 700 }],
				},
				cli,
			);
			await call(r.filters.run, { id: filter.id }, cli);
			expect((await runRows()).map((x) => [x.setId, x.recordCap])).toEqual([
				[null, 700],
			]);
			await db.update(runs).set({ status: "ok" });
			await call(
				r.sources.putSets,
				{
					source: "linkedin",
					filterId: filter.id,
					sets: [{ custom: {}, cap: 900 }],
				},
				cli,
			);
			await call(r.filters.run, { id: filter.id }, cli);
			expect((await runRows()).at(-1)?.recordCap).toBe(900);
		});
	});

	describe("feeds.sync", () => {
		test("refuses a source that is off", async () => {
			const error = await failure(
				call(router().feeds.sync, { plugin: "greenhouse.api" }, cli),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.data?.reason).toBe("source_off");
			expect(await db.select().from(runs)).toHaveLength(0);
			await on("greenhouse");
			const ok = await call(
				router().feeds.sync,
				{ plugin: "greenhouse.api" },
				cli,
			);
			expect(ok.runId).toBeGreaterThan(0);
		});
	});
});
