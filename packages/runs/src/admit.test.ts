// Runs against a real Postgres named by TEST_DATABASE_URL, for example
//   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
// Each test file creates its own database, creates the tables in it from the
// Drizzle tables, and drops it afterwards. Without the variable, these tests are skipped.

import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	admit,
	billsPerRecord,
	finishRun,
	monthUsage,
	type RunRequest,
	refuseRun,
	setProviderRunId,
} from "./admit.ts";
import { plugins, runs } from "./tables.ts";

const URL = process.env.TEST_DATABASE_URL;
if (!URL) {
	process.stderr.write(
		"admit.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const DATABASE = `runs_test_${process.pid}`;
const ZONE = "America/Sao_Paulo";
const NOW = new Date("2026-11-15T12:00:00Z");
const clients: postgres.Sql[] = [];

function adminClient(): postgres.Sql {
	return postgres(URL as string, { max: 1, onnotice: () => {} });
}

/** Drops the test database once every connection to it is closed. */
async function dropDatabase(): Promise<void> {
	const admin = adminClient();
	await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
	await admin.end();
}

function open(max = 1): PostgresJsDatabase {
	const client = postgres(URL as string, {
		max,
		onnotice: () => {},
		database: DATABASE,
	});
	clients.push(client);
	return drizzle(client);
}

function request(over: Partial<RunRequest> = {}): RunRequest {
	return {
		filterId: 1,
		plugin: "linkedin.brightdata",
		kind: "search",
		startedBy: "cli",
		recordCap: 50,
		billsPerRecord: true,
		...over,
	};
}

describe.skipIf(!URL)("admit (Postgres)", () => {
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		const admin = adminClient();
		await admin.unsafe(`drop database if exists ${DATABASE}`);
		await admin.unsafe(`create database ${DATABASE}`);
		await admin.end();
		db = open(4);
		const statements = await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({ runs, plugins }),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
	});

	afterAll(async () => {
		await Promise.all(clients.map((client) => client.end({ timeout: 5 })));
		await dropDatabase();
	});

	beforeEach(async () => {
		await db.execute(sql`truncate runs, plugins restart identity`);
	});

	/** A run admitted and finished with `billed` records, at `at`. */
	async function finished(billed: number, at = NOW, filterId = 99) {
		const result = await admit(db, request({ filterId, recordCap: billed }), {
			ceiling: 1_000_000,
			timeZone: ZONE,
			now: at,
		});
		if (!result.ok) throw new Error(result.message);
		await finishRun(db, result.runId, {
			status: "ok",
			recordsBilled: billed,
		});
	}

	it("admits a run under the ceiling and holds its cap", async () => {
		const result = await admit(db, request(), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		expect(result).toEqual({ ok: true, runId: 1 });
		const [row] = await db.select().from(runs);
		expect(row).toMatchObject({ status: "running", recordCap: 50 });
		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(50);
	});

	it("admits a run that reaches the ceiling exactly, and refuses one past it", async () => {
		await finished(60);
		const at = await admit(db, request({ recordCap: 40 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		expect(at.ok).toBe(true);

		await db.execute(sql`truncate runs restart identity`);
		await finished(60);
		const past = await admit(db, request({ recordCap: 41 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		expect(past).toMatchObject({ ok: false, reason: "over_ceiling" });
	});

	it("counts an unfinished run at its cap, then at the records billed", async () => {
		const first = await admit(db, request({ filterId: 2, recordCap: 70 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		if (!first.ok) throw new Error(first.message);

		const refused = await admit(db, request({ recordCap: 40 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		expect(refused).toMatchObject({
			ok: false,
			reason: "over_ceiling",
			refusedRunId: 2,
		});
		const [refusedRow] = await db
			.select()
			.from(runs)
			.where(sql`${runs.id} = 2`);
		expect(refusedRow).toMatchObject({ status: "refused", recordsBilled: 0 });

		expect(
			await finishRun(db, first.runId, {
				status: "ok",
				recordsBilled: 10,
				capHit: false,
				counts: { fetched: 10, stored: 9, invalid: 1 },
			}),
		).toBe(true);
		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(10);
		const admitted = await admit(db, request({ recordCap: 40 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		expect(admitted.ok).toBe(true);
	});

	it("keeps counting an unknown run at its full cap", async () => {
		const first = await admit(db, request({ filterId: 2, recordCap: 70 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		if (!first.ok) throw new Error(first.message);
		await finishRun(db, first.runId, {
			status: "unknown",
			error: "trigger timed out",
		});
		// Finishing again changes nothing.
		expect(
			await finishRun(db, first.runId, { status: "ok", recordsBilled: 0 }),
		).toBe(false);

		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(70);
		const refused = await admit(db, request({ recordCap: 40 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		expect(refused).toMatchObject({ ok: false, reason: "over_ceiling" });
	});

	it("counts the month in the given time zone", async () => {
		// 23:30 on 31 October in São Paulo is 02:30 on 1 November in UTC.
		await finished(100, new Date("2026-11-01T02:30:00Z"));
		const options = { ceiling: 100, now: NOW };

		// In São Paulo the run belongs to October, so November is empty.
		const usage = await monthUsage(db, { timeZone: ZONE, now: NOW });
		expect(usage).toEqual({
			used: 0,
			monthStart: new Date("2026-11-01T03:00:00Z"),
			monthEnd: new Date("2026-12-01T03:00:00Z"),
		});
		expect(
			(await admit(db, request(), { ...options, timeZone: ZONE })).ok,
		).toBe(true);

		// In UTC the same run is in November and fills the month.
		expect(
			await admit(db, request({ filterId: 3 }), {
				...options,
				timeZone: "UTC",
			}),
		).toMatchObject({ ok: false, reason: "over_ceiling" });
	});

	it("lets only one of several simultaneous admissions pass", async () => {
		// Separate connections, so the transactions really run at once.
		const connections = Array.from({ length: 6 }, () => open(1));
		await Promise.all(connections.map((c) => c.execute(sql`select 1`)));
		const results = await Promise.all(
			connections.map((c, i) =>
				admit(c, request({ filterId: 10 + i, recordCap: 60 }), {
					ceiling: 100,
					timeZone: ZONE,
					now: NOW,
				}),
			),
		);
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		expect(
			results.filter((r) => !r.ok && r.reason === "over_ceiling"),
		).toHaveLength(5);
		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(60);
	});

	it("keys the unfinished-run check by set: two sets of one filter run together, the same set twice does not", async () => {
		const options = { ceiling: 1000, timeZone: ZONE, now: NOW };
		expect((await admit(db, request({ setId: 7 }), options)).ok).toBe(true);
		expect((await admit(db, request({ setId: 8 }), options)).ok).toBe(true);
		expect(await admit(db, request({ setId: 7 }), options)).toMatchObject({
			ok: false,
			reason: "already_running",
		});
		// No set is its own key: it runs beside the sets.
		expect((await admit(db, request(), options)).ok).toBe(true);
		expect(await admit(db, request({ setId: null }), options)).toMatchObject({
			ok: false,
			reason: "already_running",
		});
		expect((await db.select().from(runs)).map((r) => r.setId)).toEqual([
			7,
			8,
			null,
		]);
	});

	it("says which plugins bill per record", () => {
		expect(billsPerRecord({ kind: "search", enforcesRecordLimit: "yes" })).toBe(
			true,
		);
		expect(
			billsPerRecord({ kind: "search", enforcesRecordLimit: "unknown" }),
		).toBe(true);
		expect(
			billsPerRecord({ kind: "search", enforcesRecordLimit: "free" }),
		).toBe(false);
		expect(billsPerRecord({ kind: "feed", enforcesRecordLimit: "free" })).toBe(
			false,
		);
	});

	it("refuses a second unfinished run of the same filter and plugin", async () => {
		const options = { ceiling: 1000, timeZone: ZONE, now: NOW };
		expect((await admit(db, request(), options)).ok).toBe(true);
		expect(await admit(db, request(), options)).toMatchObject({
			ok: false,
			reason: "already_running",
		});
		// Another plugin, or another filter, may run.
		expect(
			(await admit(db, request({ plugin: "linkedin.apify" }), options)).ok,
		).toBe(true);
		expect((await admit(db, request({ filterId: 2 }), options)).ok).toBe(true);
		// No refused row is recorded for a duplicate.
		const rows = await db.select().from(runs);
		expect(rows.map((r) => r.status)).toEqual([
			"running",
			"running",
			"running",
		]);
	});

	it("admits billed runs with no limit when no ceiling is set", async () => {
		const result = await admit(db, request({ recordCap: 1_000_000 }), {
			ceiling: undefined,
			timeZone: ZONE,
			now: NOW,
		});
		expect(result.ok).toBe(true);

		// A plugin that does not bill per record holds nothing.
		const free = await admit(
			db,
			request({ kind: "feed_sync", filterId: null, billsPerRecord: false }),
			{ ceiling: undefined, timeZone: ZONE, now: NOW },
		);
		expect(free.ok).toBe(true);
		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(
			1_000_000,
		);
	});

	it("saves the provider run ID only while the run is running", async () => {
		const result = await admit(db, request(), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		if (!result.ok) throw new Error(result.message);
		expect(await setProviderRunId(db, result.runId, "snap_1")).toBe(true);
		await finishRun(db, result.runId, { status: "ok", recordsBilled: 0 });
		expect(await setProviderRunId(db, result.runId, "snap_2")).toBe(false);
		const [row] = await db.select().from(runs);
		expect(row?.providerRunId).toBe("snap_1");
	});

	it("lets a workflow that triggered finish an unknown run", async () => {
		const result = await admit(db, request({ recordCap: 50 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		if (!result.ok) throw new Error(result.message);
		// The API marked it unknown (start timed out, or abandoned).
		await finishRun(db, result.runId, { status: "unknown", error: "stuck" });
		// Without a provider run ID, a final outcome changes nothing.
		expect(
			await finishRun(db, result.runId, { status: "failed", recordsBilled: 0 }),
		).toBe(false);
		expect(await setProviderRunId(db, result.runId, "snap_1")).toBe(true);
		expect(
			await finishRun(db, result.runId, {
				status: "ok",
				recordsBilled: 12,
				counts: { fetched: 12 },
				providerRunId: "snap_1",
			}),
		).toBe(true);
		const [row] = await db.select().from(runs);
		expect(row).toMatchObject({
			status: "ok",
			recordsBilled: 12,
			providerRunId: "snap_1",
		});
		expect(await setProviderRunId(db, result.runId, "snap_2")).toBe(false);
	});

	it("records a refusal made before admission as a refused row", async () => {
		const result = await refuseRun(
			db,
			request({ startedBy: "chat" }),
			{ reason: "unattended_unenforced", message: "not attended" },
			{ now: NOW },
		);
		expect(result).toMatchObject({
			ok: false,
			reason: "unattended_unenforced",
			refusedRunId: 1,
		});
		const [row] = await db.select().from(runs);
		expect(row).toMatchObject({
			status: "refused",
			recordsBilled: 0,
			startedBy: "chat",
			error: "unattended_unenforced: not attended",
		});
		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(0);
	});

	it("marks a run that fetched past its cap and flags its plugin once", async () => {
		await db.insert(plugins).values({
			name: "linkedin.brightdata",
			source: "linkedin",
			provider: "brightdata",
			kind: "search",
			enforcesRecordLimit: "yes",
		});
		const options = { ceiling: 1000, timeZone: ZONE, now: NOW };
		const first = await admit(db, request({ recordCap: 50 }), options);
		if (!first.ok) throw new Error(first.message);
		await finishRun(db, first.runId, {
			status: "ok",
			recordsBilled: 400,
			counts: { fetched: 400 },
		});
		const second = await admit(db, request({ recordCap: 50 }), options);
		if (!second.ok) throw new Error(second.message);
		await finishRun(db, second.runId, {
			status: "ok",
			recordsBilled: 60,
			counts: { fetched: 60 },
		});

		const rows = await db.select().from(runs).orderBy(runs.id);
		expect(rows.map((r) => [r.capExceeded, r.recordsBilled])).toEqual([
			[true, 400],
			[true, 60],
		]);
		const [plugin] = await db.select().from(plugins);
		expect(plugin?.capExceededRunId).toBe(first.runId);
		expect((await monthUsage(db, { timeZone: ZONE, now: NOW })).used).toBe(460);
	});

	it("does not mark a run that fetched up to its cap", async () => {
		const result = await admit(db, request({ recordCap: 50 }), {
			ceiling: 100,
			timeZone: ZONE,
			now: NOW,
		});
		if (!result.ok) throw new Error(result.message);
		await finishRun(db, result.runId, {
			status: "ok",
			recordsBilled: 50,
			counts: { fetched: 50 },
		});
		const [row] = await db.select().from(runs);
		expect(row?.capExceeded).toBe(false);
	});
});
