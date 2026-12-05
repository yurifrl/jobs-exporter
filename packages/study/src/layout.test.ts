// The home layout and the stars against Postgres, and the pure
// normalisation. See sections 4 and 5 of docs/designs/study-home.md.
import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { blockDates, buildEntries } from "./entries.ts";
import {
	DEFAULT_LAYOUT,
	getLayout,
	listStars,
	normalizeLayout,
	STARS_MAX,
	setLayout,
	star,
} from "./layout.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import { loadSnapshot } from "./snapshot.ts";
import { studyPages } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const IDS = DEFAULT_LAYOUT.components.map((c) => c.id);

describe("normalizeLayout", () => {
	test("the default is the nine in order, all on, none pinned", () => {
		expect(IDS).toEqual([
			"highlight",
			"upNext",
			"new",
			"hot",
			"topics",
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
		expect(out.components).toHaveLength(9);
	});

	test("a saved layout of the first eight gains Topics after Hot, switched on", () => {
		const eight = [
			"history",
			"hot",
			"highlight",
			"upNext",
			"new",
			"starred",
			"byKind",
			"readiness",
		].map((id) => ({ id, on: id !== "byKind", pinned: id === "history" }));
		const out = normalizeLayout({ components: eight });
		expect(out.components.map((c) => c.id)).toEqual([
			"history",
			"hot",
			"topics",
			"highlight",
			"upNext",
			"new",
			"starred",
			"byKind",
			"readiness",
		]);
		expect(out.components[2]).toEqual({
			id: "topics",
			on: true,
			pinned: false,
		});
		expect(out.components.find((c) => c.id === "byKind")?.on).toBe(false);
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
			"topics",
			"history",
			...IDS.filter((id) => !["hot", "topics", "history"].includes(id)),
		]);
		expect(saved.components[2]).toEqual({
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
		expect(layout.components).toHaveLength(9);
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

	test("a star call never deletes other stars, even of entries missing now", async () => {
		await star(state.db, { entryId: "a", starred: true }, ENTRIES);
		await star(state.db, { entryId: "b", starred: true }, ENTRIES);
		// "a" is not an entry right now (its page is broken, say).
		await star(state.db, { entryId: "c", starred: true }, new Set(["b", "c"]));
		await star(state.db, { entryId: "c", starred: false }, new Set(["c"]));
		expect([...(await listStars(state.db)).keys()].sort()).toEqual(["a", "b"]);
	});

	test("star_cap: a new star beyond STARS_MAX is refused; re-starring and unstarring still work", async () => {
		await state.client`insert into study_stars (entry_id) select 'x' || g from generate_series(1, ${STARS_MAX}::int) g`;
		const refused = await star(
			state.db,
			{ entryId: "a", starred: true },
			ENTRIES,
		).catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(StudyRefusal);
		expect((refused as StudyRefusal).reason).toBe("star_cap");
		expect((refused as StudyRefusal).problems.map((p) => p.code)).toEqual([
			"star_cap",
		]);
		// Re-starring one already starred is not a new star.
		await star(state.db, { entryId: "x1", starred: true }, new Set(["x1"]));
		await star(state.db, { entryId: "x1", starred: false }, ENTRIES);
		await star(state.db, { entryId: "a", starred: true }, ENTRIES);
		expect((await listStars(state.db)).size).toBe(STARS_MAX);
	});

	test("a star on a piece survives its page being broken for a while (review sequence)", async () => {
		const tracker = fakeTracker();
		await seedFixtures(state.db, tracker, new Date("2026-12-01T12:00:00Z"));
		const ids = async () => {
			const snap = await loadSnapshot(state.db, tracker, {
				now: new Date("2026-12-03T15:00:00Z"),
				timeZone: TZ,
			});
			const pages = snap.topics.flatMap((t) =>
				t.page ? [{ id: t.page.id, version: t.page.version }] : [],
			);
			return new Set(
				buildEntries(
					snap,
					await blockDates(state.db, pages, new Map()),
					new Map(),
				).map((e) => e.id),
			);
		};
		await star(
			state.db,
			{ entryId: "k8s-networking/dns", starred: true },
			await ids(),
		);
		const [row] = await state.db.select().from(studyPages);
		if (!row) throw new Error("no page");
		const original = structuredClone(row.document);
		const broken = structuredClone(row.document) as {
			elements: Record<string, { props: Record<string, unknown> }>;
		};
		(broken.elements.dns as { props: Record<string, unknown> }).props.prompt =
			5;
		await state.db
			.update(studyPages)
			.set({ document: broken })
			.where(eq(studyPages.id, row.id));
		const during = await ids();
		expect(during.has("k8s-networking/dns")).toBe(false);
		await star(state.db, { entryId: "k8s-networking", starred: true }, during);
		await state.db
			.update(studyPages)
			.set({ document: original })
			.where(eq(studyPages.id, row.id));
		expect([...(await listStars(state.db)).keys()]).toContain(
			"k8s-networking/dns",
		);
	});
});
