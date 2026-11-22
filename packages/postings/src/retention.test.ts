// Retention tests against a real Postgres: the TTL setting, the keep flag,
// expiring a row in place, the sweep's rules, and a row coming back.
//
// They read TEST_DATABASE_URL (see store.test.ts) and skip when it is not
// set. Each run builds its own schema and drops it at the end.

import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, notInArray, type SQL, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	countPastTtl,
	DEFAULT_TTL_DAYS,
	expirePostings,
	readTtlDays,
	setKeep,
	setTtlDays,
	sweepExpired,
} from "./retention.ts";
import type { Posting } from "./shape.ts";
import { type StorePlugin, storeRecords } from "./store.ts";
import { jobs, postingOrigins, rawPostings, rawRetention } from "./tables.ts";

const databaseUrl = process.env.TEST_DATABASE_URL ?? "";

type Raw = { id: string; title: string; description?: string };

function pluginFor(source: string): StorePlugin {
	return {
		name: `${source}.fake`,
		source,
		normalize(raw): Posting {
			const record = raw as Raw;
			return {
				source,
				sourcePostingId: record.id,
				url: `https://jobs.example.com/${record.id}`,
				applyUrl: null,
				title: record.title,
				company: "Example",
				locationText: "Remote",
				workplace: "remote",
				postedAt: null,
				postedPrecision: null,
				payMin: null,
				payMax: null,
				payCurrency: null,
				payText: null,
				description: record.description ?? "Plain text.",
			};
		},
	};
}

const test = pluginFor("test");
const other = pluginFor("other");

const day = (n: number) => new Date(Date.UTC(2026, 10, n));
const NOW = day(20);

describe.skipIf(!databaseUrl)("retention against Postgres", () => {
	const schema = `retention_test_${randomBytes(4).toString("hex")}`;
	let client: postgres.Sql;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
		await admin.unsafe(`create schema ${schema}`);
		await admin.end();
		client = postgres(databaseUrl, {
			max: 2,
			onnotice: () => {},
			connection: { search_path: schema },
		});
		db = drizzle(client);
		const statements = await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({ jobs, rawPostings, postingOrigins, rawRetention }),
		);
		for (const statement of statements) {
			await client.unsafe(statement.replaceAll('"public".', ""));
		}
	});

	afterAll(async () => {
		if (!client) return;
		await client.unsafe(`drop schema ${schema} cascade`);
		await client.end({ timeout: 5 });
	});

	beforeEach(async () => {
		await client.unsafe(
			"truncate posting_origins, raw_postings, raw_retention, jobs restart identity",
		);
	});

	/** Stores one record of a plugin, seen at `at`; returns the posting's ID. */
	async function seen(
		plugin: StorePlugin,
		id: string,
		at: Date,
		extra: Partial<Raw> = {},
	): Promise<number> {
		const result = await storeRecords(db, {
			plugin,
			runId: 1,
			records: [{ id, title: `Job ${id}`, ...extra }],
			now: at,
		});
		return result.postingIds[0] as number;
	}

	const rowOf = async (id: number) => {
		const [row] = await db
			.select()
			.from(rawPostings)
			.where(eq(rawPostings.id, id));
		return row as typeof rawPostings.$inferSelect;
	};
	const originsOf = (id: number) =>
		db.select().from(postingOrigins).where(eq(postingOrigins.postingId, id));

	/** No extra rule: the caller of the sweep adds its own (the API passes "not in a submission"). */
	const ANY: SQL = sql`true`;

	/** The sweep's usual call: `test` was fetched successfully on day 19. */
	const sweep = (
		lastOk: Record<string, Date> = { test: day(19) },
		inTransaction?: Parameters<typeof sweepExpired>[1]["inTransaction"],
		canExpire: SQL = ANY,
	) =>
		sweepExpired(db, {
			now: NOW,
			ttlDays: 7,
			lastOkFetchStart: new Map(Object.entries(lastOk)),
			canExpire,
			...(inTransaction ? { inTransaction } : {}),
		});

	describe("the TTL setting", () => {
		it("is 7 days when no row exists, and is changed in place", async () => {
			expect(DEFAULT_TTL_DAYS).toBe(7);
			expect(await readTtlDays(db)).toBe(7);
			expect(await setTtlDays(db, 30)).toBe(30);
			expect(await readTtlDays(db)).toBe(30);
			await setTtlDays(db, 1);
			expect(await readTtlDays(db)).toBe(1);
			expect(await db.select().from(rawRetention)).toEqual([
				{ id: 1, ttlDays: 1 },
			]);
		});

		it("refuses anything but a whole number from 1 to 365", async () => {
			for (const bad of [0, 366, 2.5, Number.NaN, -3]) {
				await expect(setTtlDays(db, bad)).rejects.toThrow(RangeError);
			}
			expect(await readTtlDays(db)).toBe(7);
			await setTtlDays(db, 365);
			expect(await readTtlDays(db)).toBe(365);
		});
	});

	describe("the keep flag", () => {
		it("starts off, is set and cleared by ID, and is false for an unknown ID", async () => {
			const id = await seen(test, "1", day(1));
			expect((await rowOf(id)).keep).toBe(false);
			expect(await setKeep(db, id, true)).toBe(true);
			expect((await rowOf(id)).keep).toBe(true);
			expect(await setKeep(db, id, false)).toBe(true);
			expect((await rowOf(id)).keep).toBe(false);
			expect(await setKeep(db, 9999, true)).toBe(false);
		});

		it("survives the row being stored again", async () => {
			const id = await seen(test, "1", day(1));
			await setKeep(db, id, true);
			await seen(test, "1", day(5));
			expect((await rowOf(id)).keep).toBe(true);
		});
	});

	describe("the sweep expires a row only when all four conditions hold", () => {
		it("leaves a kept row, and expires its twin that is not kept", async () => {
			const kept = await seen(test, "kept", day(1));
			const plain = await seen(test, "plain", day(1));
			await setKeep(db, kept, true);
			expect(await sweep()).toEqual({ test: 1 });
			expect((await rowOf(kept)).expiredAt).toBeNull();
			expect((await rowOf(plain)).expiredAt).toEqual(NOW);
		});

		it("leaves a row seen within the TTL", async () => {
			// Day 14 is exactly 6 days before day 20: inside a 7-day TTL.
			const recent = await seen(test, "recent", day(14));
			const old = await seen(test, "old", day(12));
			expect(await sweep()).toEqual({ test: 1 });
			expect((await rowOf(recent)).expiredAt).toBeNull();
			expect((await rowOf(old)).expiredAt).toEqual(NOW);
		});

		it("leaves a row when no fetch of its source succeeded after it was last seen", async () => {
			const stale = await seen(test, "stale", day(1));
			const elsewhere = await seen(other, "stale", day(1));
			// `other` has no successful fetch at all (off, or failing): not swept.
			expect(await sweep({ test: day(19) })).toEqual({ test: 1 });
			expect((await rowOf(stale)).expiredAt).toEqual(NOW);
			expect((await rowOf(elsewhere)).expiredAt).toBeNull();

			// The latest successful fetch started before the row was last seen:
			// it did not get the chance to miss it.
			const later = await seen(test, "later", day(10));
			expect(await sweep({ test: day(10) })).toEqual({});
			expect((await rowOf(later)).expiredAt).toBeNull();
			// One that started after: the job was not listed, so it expires.
			expect(await sweep({ test: new Date(day(10).getTime() + 1) })).toEqual({
				test: 1,
			});
			expect((await rowOf(later)).expiredAt).toEqual(NOW);
		});

		it("expires a row that meets all four, once", async () => {
			const id = await seen(test, "gone", day(1));
			expect(await sweep()).toEqual({ test: 1 });
			expect((await rowOf(id)).expiredAt).toEqual(NOW);
			// An expired row is not expired again.
			expect(await sweep()).toEqual({});
		});

		it("does not read rows of other sources, and counts per source", async () => {
			await seen(test, "a", day(1));
			await seen(test, "b", day(1));
			await seen(other, "a", day(1));
			expect(await sweep({ test: day(19), other: day(19) })).toEqual({
				test: 2,
				other: 1,
			});
		});
	});

	describe("expiring a row", () => {
		it("empties the description, deletes its payloads, runs the caller's step, and keeps the row", async () => {
			const id = await seen(test, "1", day(1), { description: "Long text" });
			await seen(test, "1", day(2), { description: "Longer text" });
			const before = await rowOf(id);
			expect(before.description).toBe("Longer text");
			expect(await originsOf(id)).toHaveLength(2);

			const steps: number[][] = [];
			expect(
				await sweep({ test: day(19) }, async (_tx, expired) => {
					steps.push(expired);
				}),
			).toEqual({ test: 1 });

			expect(steps).toEqual([[id]]);
			const after = await rowOf(id);
			expect(after).toMatchObject({
				id,
				source: "test",
				sourcePostingId: "1",
				title: "Job 1",
				company: "Example",
				jobId: before.jobId,
				firstSeenAt: before.firstSeenAt,
				lastSeenAt: day(2),
				keep: false,
				description: "",
			});
			expect(after.expiredAt).toEqual(NOW);
			expect(await originsOf(id)).toHaveLength(0);
			// The job stays too: the row still points at it.
			expect(await db.select().from(jobs)).toHaveLength(1);
		});

		it("is one transaction: a failing step leaves the row, its payloads and its description alone", async () => {
			const id = await seen(test, "1", day(1), { description: "Long text" });
			await expect(
				sweep({ test: day(19) }, async () => {
					throw new Error("links could not be deleted");
				}),
			).rejects.toThrow("links could not be deleted");
			const row = await rowOf(id);
			expect(row.expiredAt).toBeNull();
			expect(row.description).toBe("Long text");
			expect(await originsOf(id)).toHaveLength(1);
		});

		it("skips a row that is kept or already expired when the batch runs", async () => {
			const kept = await seen(test, "kept", day(1));
			const live = await seen(test, "live", day(1));
			await setKeep(db, kept, true);
			expect(
				await expirePostings(db, [kept, live, 9999], {
					now: NOW,
					canExpire: ANY,
				}),
			).toEqual([live]);
			expect(
				await expirePostings(db, [live], { now: NOW, canExpire: ANY }),
			).toEqual([]);
		});
	});

	describe("a row the caller's rule protects", () => {
		it("stays in the sweep, in the batch and out of the expiring count; the others expire", async () => {
			const protectedId = await seen(test, "protected", day(1));
			const free = await seen(test, "free", day(1));
			const canExpire = notInArray(rawPostings.id, [protectedId]);

			const input = { now: NOW, ttlDays: 7 };
			expect([
				...(await countPastTtl(db, { ...input, canExpire: ANY })),
			]).toEqual([["test", 2]]);
			expect([...(await countPastTtl(db, { ...input, canExpire }))]).toEqual([
				["test", 1],
			]);
			expect(
				await expirePostings(db, [protectedId], { now: NOW, canExpire }),
			).toEqual([]);
			expect(await sweep({ test: day(19) }, undefined, canExpire)).toEqual({
				test: 1,
			});
			expect((await rowOf(protectedId)).expiredAt).toBeNull();
			expect((await rowOf(free)).expiredAt).toEqual(NOW);
		});
	});

	describe("expiring counts", () => {
		it("counts live, unkept rows past the TTL by source, whatever the fetches did", async () => {
			const kept = await seen(test, "kept", day(1));
			await setKeep(db, kept, true);
			await seen(test, "old", day(1));
			await seen(test, "recent", day(18));
			const expired = await seen(test, "expired", day(1));
			await expirePostings(db, [expired], { now: NOW, canExpire: ANY });
			await seen(other, "old", day(2));
			const counts = await countPastTtl(db, {
				now: NOW,
				ttlDays: 7,
				canExpire: ANY,
			});
			expect([...counts]).toEqual(
				expect.arrayContaining([
					["test", 1],
					["other", 1],
				]),
			);
			expect(counts.size).toBe(2);
		});
	});

	describe("a row that expired and is listed again", () => {
		it("keeps its ID and job, is not new, is live again with fresh fields and a payload", async () => {
			const id = await seen(test, "1", day(1), { description: "Old text" });
			await sweep();
			expect((await rowOf(id)).expiredAt).toEqual(NOW);

			const result = await storeRecords(db, {
				plugin: test,
				runId: 7,
				records: [{ id: "1", title: "Job 1 renamed", description: "New text" }],
				now: day(21),
			});
			expect(result).toMatchObject({
				stored: 1,
				newPostings: 0,
				newOrigins: 1,
				postingIds: [id],
			});
			const row = await rowOf(id);
			expect(row).toMatchObject({
				id,
				title: "Job 1 renamed",
				description: "New text",
				expiredAt: null,
				lastSeenAt: day(21),
				firstSeenAt: day(1),
			});
			expect(await db.select().from(jobs)).toHaveLength(1);
			expect(await db.select().from(rawPostings)).toHaveLength(1);
			expect(await originsOf(id)).toHaveLength(1);
			// Live again, so the next sweep leaves it alone.
			expect(
				await sweepExpired(db, {
					now: day(22),
					ttlDays: 7,
					lastOkFetchStart: new Map([["test", day(22)]]),
					canExpire: ANY,
				}),
			).toEqual({});
		});
	});
});
