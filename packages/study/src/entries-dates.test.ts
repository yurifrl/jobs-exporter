// Entry dates from page revisions, against Postgres: added and changed per
// block, the version cache, and a broken stored page read next to a good
// one. See docs/designs/study-home.md section 2.
import type { PageDocument } from "@exporter/blocks";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
	blockDates,
	buildEntries,
	type DatesCache,
	homeParts,
	library,
} from "./entries.ts";
import { putPage } from "./pages.ts";
import { loadSnapshot } from "./snapshot.ts";
import { studyPageRevisions, studyPages, studyTopics } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const T1 = new Date("2026-12-01T12:00:00Z");
const T2 = new Date("2026-12-02T12:00:00Z");
const T3 = new Date("2026-12-03T12:00:00Z");
const NOW = new Date("2026-12-03T15:00:00Z");
const T = "k8s-networking";

describe.skipIf(!databaseUrl)("entry dates from revisions", () => {
	const state = useDatabase();
	const tracker = fakeTracker();

	/** Writes `change(document)` as a new version at `now`. */
	async function rewrite(
		now: Date,
		change: (doc: PageDocument) => void,
		slug = T,
	) {
		const [row] = await state.db
			.select()
			.from(studyPages)
			.innerJoin(studyTopics, eq(studyTopics.id, studyPages.topicId))
			.where(eq(studyTopics.slug, slug));
		const document = structuredClone(row?.study_pages.document) as PageDocument;
		change(document);
		await putPage(
			state.db,
			tracker,
			{ topic: slug, document },
			{ startedBy: "cli", now, timeZone: TZ },
		);
	}
	const pages = () =>
		state.db
			.select({ id: studyPages.id, version: studyPages.version })
			.from(studyPages);

	async function seedThreeVersions() {
		await seedFixtures(state.db, tracker, T1);
		await rewrite(T2, (doc) => {
			const dns = doc.elements.dns;
			if (dns?.type !== "Check") throw new Error();
			doc.elements.extra = structuredClone(dns);
			const root = doc.elements.page;
			if (root?.type !== "Page") throw new Error();
			root.children.splice(root.children.indexOf("sources"), 0, "extra");
		});
		await rewrite(T3, (doc) => {
			const dns = doc.elements.dns;
			if (dns?.type !== "Check" || dns.props.kind !== "choice")
				throw new Error();
			dns.props.prompt = "Which component serves cluster DNS for Services?";
		});
	}

	test("added when first seen, changed when the block differs, untouched keeps both", async () => {
		await seedThreeVersions();
		const dates = await blockDates(state.db, await pages(), new Map());
		const [id] = [...dates.keys()];
		const d = dates.get(id as number);
		expect(d?.page).toEqual({ addedAt: T1, changedAt: T3 });
		expect(d?.blocks.get("mtu")).toEqual({ addedAt: T1, changedAt: T1 });
		expect(d?.blocks.get("dns")).toEqual({ addedAt: T1, changedAt: T3 });
		expect(d?.blocks.get("extra")).toEqual({ addedAt: T2, changedAt: T2 });
	});

	test("a key that left and came back counts as added again", async () => {
		await seedFixtures(state.db, tracker, T1);
		const original = new Map<string, unknown>();
		await rewrite(T2, (doc) => {
			original.set("mtu", structuredClone(doc.elements.mtu));
			delete doc.elements.mtu;
			const root = doc.elements.page;
			if (root?.type !== "Page") throw new Error();
			root.children = root.children.filter((k) => k !== "mtu");
		});
		await rewrite(T3, (doc) => {
			doc.elements.mtu = original.get(
				"mtu",
			) as PageDocument["elements"][string];
			const root = doc.elements.page;
			if (root?.type !== "Page") throw new Error();
			root.children.splice(root.children.indexOf("sources"), 0, "mtu");
		});
		const [d] = [
			...(await blockDates(state.db, await pages(), new Map())).values(),
		];
		expect(d?.blocks.get("mtu")).toEqual({ addedAt: T3, changedAt: T3 });
		expect(d?.blocks.get("dns")).toEqual({ addedAt: T1, changedAt: T1 });
	});

	test("the cache reads revisions only when the version changed", async () => {
		await seedThreeVersions();
		const cache: DatesCache = new Map();
		const first = await blockDates(state.db, await pages(), cache);
		const [[pageId, firstDates]] = [...first] as [[number, unknown]];
		expect(cache.size).toBe(1);
		// Tamper with a stored revision: a re-read would show it.
		await state.db.update(studyPageRevisions).set({ writtenAt: T3 });
		const again = await blockDates(state.db, await pages(), cache);
		expect(again.get(pageId)).toBe(firstDates);
		// A new version is read again.
		await rewrite(NOW, (doc) => {
			const dns = doc.elements.dns;
			if (dns?.type !== "Check" || dns.props.kind !== "choice")
				throw new Error();
			dns.props.explain = "Changed once more.";
		});
		const third = await blockDates(state.db, await pages(), cache);
		expect(third.get(pageId)).not.toBe(firstDates);
		expect(third.get(pageId)?.blocks.get("dns")?.changedAt).toEqual(NOW);
		expect(third.get(pageId)?.blocks.get("mtu")?.addedAt).toEqual(T3);
		expect(cache.size).toBe(1);
	});

	test("entries carry the dates, and the day is the local one", async () => {
		await seedThreeVersions();
		const snapshot = await loadSnapshot(state.db, tracker, {
			now: NOW,
			timeZone: TZ,
		});
		const dates = await blockDates(state.db, await pages(), new Map());
		const entries = buildEntries(snapshot, dates, new Map());
		const byId = new Map(entries.map((e) => [e.id, e]));
		expect(byId.get(`${T}/dns`)).toMatchObject({
			addedAt: T1,
			changedAt: T3,
			addedDay: "2026-12-01",
			day: "2026-12-03",
		});
		expect(byId.get(`${T}/extra`)?.addedDay).toBe("2026-12-02");
		expect(byId.get(`${T}/mtu`)?.day).toBe("2026-12-01");
		// Latest update day is 3 Dec: only dns changed that day.
		const lib = library(entries, {
			sort: "newest",
			limit: 100,
			offset: 0,
		});
		expect(lib.latestDay).toBe("2026-12-03");
		expect(byId.get(`${T}/mtu`)?.state).toBe("notTried");
		expect(byId.get(`${T}/dns`)?.state).toBe("new");
		expect(lib.latestCounts.changed).toBeGreaterThanOrEqual(1);
	});

	test("a broken stored page gives its topic entry and no pieces, and nothing throws", async () => {
		await seedThreeVersions();
		const [row] = await state.db.select().from(studyPages);
		const broken = structuredClone(row?.document) as PageDocument;
		const dns = broken.elements.dns;
		if (dns?.type !== "Check") throw new Error();
		(dns.props as { prompt: unknown }).prompt = 5;
		await state.db
			.update(studyPages)
			.set({ document: broken })
			.where(eq(studyPages.id, row?.id as number));
		const snapshot = await loadSnapshot(state.db, tracker, {
			now: NOW,
			timeZone: TZ,
		});
		const dates = await blockDates(state.db, await pages(), new Map());
		const entries = buildEntries(snapshot, dates, new Map());
		expect(entries.map((e) => e.id)).toEqual([T]);
		const lib = library(entries, { sort: "hot", limit: 10, offset: 0 });
		expect(lib.total).toBe(1);
		expect(() => homeParts(snapshot, entries)).not.toThrow();
	});
});
