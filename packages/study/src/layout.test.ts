// The home layout and the stars against Postgres, and the pure
// normalisation. See sections 4 and 5 of docs/designs/study-home.md.
import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
	DEFAULT_LAYOUT,
	getLayout,
	listStars,
	normalizeLayout,
	setLayout,
	star,
} from "./layout.ts";
import { StudyNotFound } from "./refusal.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";

const IDS = DEFAULT_LAYOUT.components.map((c) => c.id);

describe("normalizeLayout", () => {
	test("the default is the eight in order, all on, none pinned", () => {
		expect(IDS).toEqual([
			"highlight",
			"upNext",
			"new",
			"hot",
			"starred",
			"byKind",
			"readiness",
			"history",
		]);
		expect(DEFAULT_LAYOUT.components.every((c) => c.on && !c.pinned)).toBe(
			true,
		);
	});

	test.each([null, undefined, 5, "x", {}, { components: "no" }, []])(
		"garbage %j gives the default",
		(raw) => {
			expect(normalizeLayout(raw)).toEqual(DEFAULT_LAYOUT);
		},
	);

	test("drops unknown ids and malformed items, keeps the first of duplicates", () => {
		const out = normalizeLayout({
			components: [
				{ id: "hot", on: false, pinned: false },
				{ id: "nope", on: true, pinned: false },
				{ id: "hot", on: true, pinned: true },
				"junk",
				{ id: "new", on: "yes" },
			],
		});
		expect(out.components.filter((c) => c.id === "hot")).toEqual([
			{ id: "hot", on: false, pinned: false },
		]);
		expect(out.components.map((c) => c.id)).not.toContain("nope");
		expect(out.components.find((c) => c.id === "new")).toEqual({
			id: "new",
			on: true,
			pinned: false,
		});
		expect(out.components).toHaveLength(8);
	});

	test("appends missing ids in default order, on and not pinned", () => {
		const out = normalizeLayout({
			components: [{ id: "history", on: false, pinned: false }],
		});
		expect(out.components.map((c) => c.id)).toEqual([
			"history",
			...IDS.filter((id) => id !== "history"),
		]);
		expect(out.components[1]).toEqual({
			id: "highlight",
			on: true,
			pinned: false,
		});
	});

	test("moves pinned first, keeping relative order", () => {
		const out = normalizeLayout({
			components: [
				{ id: "new", on: true, pinned: false },
				{ id: "history", on: true, pinned: true },
				{ id: "hot", on: true, pinned: false },
				{ id: "upNext", on: true, pinned: true },
			],
		});
		expect(out.components.map((c) => c.id).slice(0, 4)).toEqual([
			"history",
			"upNext",
			"new",
			"hot",
		]);
	});
});

describe.skipIf(!databaseUrl)("layout and stars (Postgres)", () => {
	const state = useDatabase();
	const ENTRIES = new Set(["a", "b", "c"]);

	test("with no row, the default", async () => {
		expect(await getLayout(state.db)).toEqual(DEFAULT_LAYOUT);
	});

	test("set then get round trip, normalised", async () => {
		const saved = await setLayout(state.db, {
			components: [
				{ id: "hot", on: true, pinned: true },
				{ id: "history", on: false },
				{ id: "bogus", on: true },
			],
		});
		expect(saved.components.map((c) => c.id)).toEqual([
			"hot",
			"history",
			...IDS.filter((id) => id !== "hot" && id !== "history"),
		]);
		expect(saved.components[1]).toEqual({
			id: "history",
			on: false,
			pinned: false,
		});
		expect(await getLayout(state.db)).toEqual(saved);
		// A second set replaces the one row.
		const again = await setLayout(state.db, { components: [] });
		expect(again).toEqual(DEFAULT_LAYOUT);
		const rows = await state.client`select id from study_home_layout`;
		expect(rows).toHaveLength(1);
	});

	test("read normalises an old stored layout", async () => {
		await state.db.execute(
			sql`insert into study_home_layout (id, layout) values (1, ${JSON.stringify(
				{
					components: [
						{ id: "old", on: true, pinned: true },
						{ id: "readiness", on: false, pinned: true },
					],
				},
			)}::jsonb)`,
		);
		const layout = await getLayout(state.db);
		expect(layout.components).toHaveLength(8);
		expect(layout.components[0]).toEqual({
			id: "readiness",
			on: false,
			pinned: true,
		});
		expect(layout.components.map((c) => c.id)).not.toContain("old");
	});

	test("star and unstar", async () => {
		expect(
			await star(state.db, { entryId: "a", starred: true }, ENTRIES),
		).toEqual({ entryId: "a", starred: true });
		await star(state.db, { entryId: "b", starred: true }, ENTRIES);
		expect([...(await listStars(state.db)).keys()].sort()).toEqual(["a", "b"]);
		expect(
			await star(state.db, { entryId: "a", starred: false }, ENTRIES),
		).toEqual({ entryId: "a", starred: false });
		expect([...(await listStars(state.db)).keys()]).toEqual(["b"]);
	});

	test("an unknown entry id is refused NOT_FOUND, and nothing is stored", async () => {
		await expect(
			star(state.db, { entryId: "zzz", starred: true }, ENTRIES),
		).rejects.toBeInstanceOf(StudyNotFound);
		expect((await listStars(state.db)).size).toBe(0);
	});

	test("unstarring is idempotent, even for an unknown id", async () => {
		await star(state.db, { entryId: "a", starred: false }, ENTRIES);
		await star(state.db, { entryId: "zzz", starred: false }, ENTRIES);
		await star(state.db, { entryId: "a", starred: true }, ENTRIES);
		await star(state.db, { entryId: "a", starred: false }, ENTRIES);
		await star(state.db, { entryId: "a", starred: false }, ENTRIES);
		expect((await listStars(state.db)).size).toBe(0);
	});

	test("re-starring keeps the original created_at", async () => {
		await star(state.db, { entryId: "a", starred: true }, ENTRIES);
		await state.client`update study_stars set created_at = '2026-01-01T00:00:00Z'`;
		await star(state.db, { entryId: "a", starred: true }, ENTRIES);
		expect((await listStars(state.db)).get("a")?.toISOString()).toBe(
			"2026-01-01T00:00:00.000Z",
		);
	});

	test("the next star call deletes stars whose entries vanished", async () => {
		await star(state.db, { entryId: "a", starred: true }, ENTRIES);
		await star(state.db, { entryId: "b", starred: true }, ENTRIES);
		// "a" is no longer an entry.
		await star(state.db, { entryId: "c", starred: true }, new Set(["b", "c"]));
		expect([...(await listStars(state.db)).keys()].sort()).toEqual(["b", "c"]);
		// An unstar call cleans up too.
		await star(state.db, { entryId: "c", starred: false }, new Set(["c"]));
		expect((await listStars(state.db)).size).toBe(0);
	});
});
