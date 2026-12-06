// The Library's filters, sorts, paging and counts, and the home's parts,
// over literal entries and snapshots. See docs/designs/study-home.md
// sections 6 and 6.1.
import { describe, expect, test } from "vitest";
import {
	buildEntries,
	ENTRY_GROUPS,
	type Entry,
	homeParts,
	library,
	type PageDates,
} from "./entries.ts";
import { scoreTopics } from "./score.ts";
import {
	daysFromNow,
	dueCard,
	interview,
	NOW,
	snapshotOf,
	submission,
	topicOf,
} from "./testsnapshot.ts";

const at = (day: string) => new Date(`${day}T12:00:00Z`);

function entry(id: string, over: Partial<Entry> = {}): Entry {
	const changedAt = over.changedAt ?? at("2026-12-01");
	return {
		id,
		kind: "check",
		group: "check",
		subtype: "choice",
		count: null,
		title: id,
		summary: null,
		topic: { slug: "alpha", title: "Alpha" },
		why: null,
		addedAt: changedAt,
		changedAt,
		day: changedAt.toISOString().slice(0, 10),
		addedDay: changedAt.toISOString().slice(0, 10),
		minutes: 2,
		state: "notTried",
		due: null,
		progress: null,
		score: 0.5,
		starred: false,
		starredAt: null,
		off: false,
		start: { to: "block", topic: "alpha", block: id },
		...over,
	};
}

const q = (over: Partial<Parameters<typeof library>[1]> = {}) => ({
	sort: "newest" as const,
	limit: 18,
	offset: 0,
	...over,
});
const ids = (r: { entries: Entry[] }) => r.entries.map((e) => e.id);

describe("library", () => {
	const all = [
		entry("a", { changedAt: at("2026-12-03"), minutes: 5, score: 0.2 }),
		entry("b", {
			changedAt: at("2026-12-03"),
			minutes: 1,
			score: 0.9,
			state: "due",
			due: 3,
			group: "cards",
			kind: "cards",
			subtype: null,
			title: "Kubernetes   Deck",
			summary: "How a Service picks a pod",
		}),
		entry("c", {
			changedAt: at("2026-12-02"),
			minutes: 1,
			score: 0.9,
			state: "inProgress",
			group: "drill",
			kind: "drill",
			subtype: null,
			topic: { slug: "beta", title: "Beta Topic" },
		}),
		entry("d", {
			changedAt: at("2026-11-20"),
			minutes: 9,
			score: 0.9,
			state: "due",
			due: 7,
			starred: true,
			starredAt: at("2026-12-01"),
			topic: null,
			group: "prep",
			kind: "warroom",
			subtype: null,
		}),
		entry("e", {
			changedAt: at("2026-12-03"),
			state: "new",
			score: 0.9,
			minutes: 1,
		}),
	];

	test("newest: changedAt descending, ties by id", () => {
		expect(ids(library(all, q()))).toEqual(["a", "b", "e", "c", "d"]);
	});
	test("hot: score, then state order, then shorter, then id", () => {
		// b (1 min) and d (9 min) are due, c is in progress, e is new: all 0.9.
		expect(ids(library(all, q({ sort: "hot" })))).toEqual([
			"b",
			"d",
			"c",
			"e",
			"a",
		]);
	});
	test("due: state order, larger count first, then score", () => {
		expect(ids(library(all, q({ sort: "due" })))).toEqual([
			"d",
			"b",
			"c",
			"e",
			"a",
		]);
	});
	test("shortest: minutes, then score, then id", () => {
		expect(ids(library(all, q({ sort: "shortest" })))).toEqual([
			"b",
			"c",
			"e",
			"a",
			"d",
		]);
	});

	test("kind is a group", () => {
		expect(ids(library(all, q({ kind: "drill" })))).toEqual(["c"]);
		expect(ids(library(all, q({ kind: "prep" })))).toEqual(["d"]);
	});
	test("topic by slug", () => {
		expect(ids(library(all, q({ topic: "beta" })))).toEqual(["c"]);
	});
	test("starred yes / no", () => {
		expect(ids(library(all, q({ starred: "yes" })))).toEqual(["d"]);
		expect(ids(library(all, q({ starred: "no" })))).toEqual([
			"a",
			"b",
			"e",
			"c",
		]);
	});
	test("new yes / no", () => {
		expect(ids(library(all, q({ new: "yes" })))).toEqual(["e"]);
		expect(ids(library(all, q({ new: "no" })))).toHaveLength(4);
	});
	test("since: day on or after", () => {
		expect(ids(library(all, q({ since: "2026-12-03" })))).toEqual([
			"a",
			"b",
			"e",
		]);
		expect(ids(library(all, q({ since: "2026-12-02" })))).toHaveLength(4);
	});
	test("q: title (whitespace as written), summary, topic title, kind label, case-insensitive", () => {
		expect(ids(library(all, q({ q: "KUBERNETES" })))).toEqual(["b"]);
		expect(ids(library(all, q({ q: "picks a pod" })))).toEqual(["b"]);
		expect(ids(library(all, q({ q: "beta topic" })))).toEqual(["c"]);
		expect(ids(library(all, q({ q: "incident drill" })))).toEqual(["c"]);
		expect(ids(library(all, q({ q: "war room" })))).toEqual(["d"]);
		expect(ids(library(all, q({ q: "zzz" })))).toEqual([]);
	});
	test("filters combine", () => {
		expect(
			ids(library(all, q({ kind: "check", since: "2026-12-03", new: "no" }))),
		).toEqual(["a"]);
	});

	test("paging: offset and limit; past the end is empty; total ignores paging", () => {
		const page = library(all, q({ limit: 2, offset: 2 }));
		expect(ids(page)).toEqual(["e", "c"]);
		expect(page.total).toBe(5);
		expect(ids(library(all, q({ limit: 2, offset: 4 })))).toEqual(["d"]);
		const past = library(all, q({ offset: 50 }));
		expect(past.entries).toEqual([]);
		expect(past.total).toBe(5);
	});

	test("counts are over the unfiltered set; every group key is present", () => {
		const filtered = library(all, q({ kind: "drill", q: "incident" }));
		expect(filtered.total).toBe(1);
		expect(filtered.all).toBe(5);
		expect(Object.keys(filtered.counts.groups)).toEqual([...ENTRY_GROUPS]);
		expect(filtered.counts.groups).toEqual({
			topic: 0,
			cards: 1,
			check: 2,
			exercise: 0,
			drill: 1,
			diagram: 0,
			video: 0,
			reading: 0,
			prep: 1,
		});
		expect(filtered.counts.topics).toEqual([
			{ slug: "alpha", title: "Alpha", n: 3 },
			{ slug: "beta", title: "Beta Topic", n: 1 },
		]);
		expect(library(all, q()).counts).toEqual(filtered.counts);
	});

	test("latest day and its counts: added that day, and changed only", () => {
		const entries = [
			entry("x", { changedAt: at("2026-12-03"), addedAt: at("2026-12-03") }),
			entry("y", { changedAt: at("2026-12-03"), addedAt: at("2026-12-01") }),
			entry("z", { changedAt: at("2026-12-03"), addedAt: at("2026-12-03") }),
			entry("w", { changedAt: at("2026-12-02") }),
		].map((e) => ({
			...e,
			addedDay: e.addedAt.toISOString().slice(0, 10),
		}));
		const r = library(entries, q());
		expect(r.latestDay).toBe("2026-12-03");
		expect(r.latestCounts).toEqual({ added: 2, changed: 1 });
	});

	test("no entries", () => {
		const r = library([], q());
		expect(r).toMatchObject({
			entries: [],
			total: 0,
			all: 0,
			latestDay: null,
			latestCounts: { added: 0, changed: 0 },
		});
		expect(r.counts.topics).toEqual([]);
		expect(Object.values(r.counts.groups).every((n) => n === 0)).toBe(true);
	});
});

describe("homeParts", () => {
	const subs = [
		submission(7, "interviewing", "Acme"),
		submission(8, "applied", "Beta Inc"),
	];
	const topics = () => [
		topicOf("alpha", {
			demand: [7],
			page: [
				{ check: "choice", key: "c1" },
				{ drill: [], key: "drill" },
			],
		}),
		topicOf("beta", {
			demand: [8],
			page: [{ check: "numeric", key: "n" }, { deck: [1] }],
			cards: (id) => [dueCard(id, daysFromNow(-1), 1)],
		}),
		topicOf("gamma", { page: [{ clip: 2, key: "clip" }] }),
	];
	const T0 = at("2026-12-02");
	const datesOf = (ts: ReturnType<typeof topics>): Map<number, PageDates> =>
		new Map(
			ts.flatMap((t) =>
				t.page
					? [
							[
								t.page.id,
								{
									page: { addedAt: T0, changedAt: T0 },
									blocks: new Map(),
								},
							] as const,
						]
					: [],
			),
		);
	const build = (
		options: {
			stars?: [string, Date][];
			interviews?: boolean;
			ts?: ReturnType<typeof topics>;
		} = {},
	) => {
		const ts = options.ts ?? topics();
		const snapshot = snapshotOf({
			topics: ts,
			submissions: subs,
			interviews:
				options.interviews === false
					? []
					: [interview(7, daysFromNow(2), { kind: "technical" })],
		});
		const entries = buildEntries(
			snapshot,
			datesOf(ts),
			new Map(options.stars ?? []),
		);
		return { snapshot, entries, parts: homeParts(snapshot, entries) };
	};

	test("highlight prefers the interview topic's drill, with exact reasons", () => {
		const { parts } = build();
		expect(parts.highlight?.entry.id).toBe("alpha/drill");
		expect(parts.highlight?.reasons).toEqual([
			"ALPHA is asked for by 1 of your 2 applications",
			"You have not run this drill",
			"The Acme interview is in 2 days",
		]);
	});

	test("highlight without an interview: highest score, then untried, then id; no topic pages", () => {
		const { parts, entries } = build({ interviews: false });
		const top = parts.highlight?.entry as Entry;
		expect(top.kind).not.toBe("topic");
		expect(top.group).not.toBe("prep");
		const best = Math.max(
			...entries
				.filter((e) => e.kind !== "topic" && e.state !== "done")
				.map((e) => e.score),
		);
		expect(top.score).toBe(best);
		expect(parts.highlight?.reasons.some((r) => r.startsWith("The "))).toBe(
			false,
		);
	});

	test("highlight is deterministic", () => {
		expect(build().parts.highlight).toEqual(build().parts.highlight);
	});

	test("reasons for other states", () => {
		const half = topics();
		half[0] = topicOf("alpha", {
			demand: [7],
			page: [{ check: "choice", key: "c1" }],
			latest: { c1: { correct: false, at: NOW } },
		});
		const { parts } = build({ ts: half });
		expect(parts.highlight?.reasons).toContain("You left it half done");
		const due = homeParts(snapshotOf({ topics: [half[1] as never] }), [
			entry("beta/deck-1", {
				state: "due",
				due: 3,
				topic: { slug: "beta", title: "BETA" },
			}),
		]);
		expect(due.highlight?.reasons).toContain("3 cards are due");
	});

	test("upNext: in progress, due, then not tried; no prep, no done, at most 8", () => {
		const ts = topics();
		ts[2] = topicOf("gamma", {
			page: [{ clip: 2, key: "clip" }],
			watched: ["clip"],
		});
		ts[0] = topicOf("alpha", {
			demand: [7],
			page: [
				{ check: "choice", key: "c1" },
				{ drill: [], key: "drill" },
			],
			latest: { c1: { correct: false, at: NOW } },
		});
		const { parts } = build({ ts });
		const rank = (e: Entry) =>
			e.state === "inProgress" ? 0 : e.state === "due" ? 1 : 2;
		expect(parts.upNext.length).toBeLessThanOrEqual(8);
		expect(parts.upNext.map(rank)).toEqual([...parts.upNext.map(rank)].sort());
		expect(parts.upNext.some((e) => e.state === "done")).toBe(false);
		expect(parts.upNext.some((e) => e.group === "prep")).toBe(false);
		expect(parts.upNext.slice(0, 2).map((e) => e.id)).toEqual([
			"alpha",
			"alpha/c1",
		]);
	});

	test("upNext: at most 2 per topic while other topics have entries to show", () => {
		const t = (slug: string) => ({ slug, title: slug.toUpperCase() });
		const many = [1, 2, 3, 4, 5].map((n) =>
			entry(`alpha/c${n}`, { topic: t("alpha"), score: 2, state: "notTried" }),
		);
		const others = [
			entry("beta/c1", { topic: t("beta"), score: 1, state: "notTried" }),
			entry("gamma/c1", { topic: t("gamma"), score: 0.5, state: "notTried" }),
		];
		const parts = homeParts(snapshotOf({ topics: [] }), [...many, ...others]);
		expect(parts.upNext.map((e) => e.id)).toEqual([
			"alpha/c1",
			"alpha/c2",
			"beta/c1",
			"gamma/c1",
			"alpha/c3",
			"alpha/c4",
			"alpha/c5",
		]);
	});

	test("hot: one entry per topic, five at most, with the topic's score parts", () => {
		const { parts, snapshot } = build();
		const slugs = parts.hot.map((h) => h.entry.topic?.slug);
		expect(new Set(slugs).size).toBe(slugs.length);
		expect(slugs).toEqual(["alpha", "beta", "gamma"].slice(0, slugs.length));
		const alpha = scoreTopics(snapshot).find((s) => s.slug === "alpha");
		expect(parts.hot[0]).toMatchObject({
			demand: alpha?.demand,
			inPlay: alpha?.inPlay,
			activeCount: 2,
			mastery: alpha?.mastery,
			gap: alpha?.gap,
			urgency: alpha?.urgency,
			score: alpha?.score,
		});
	});

	test("new: the latest day's entries with counts of added and changed", () => {
		const ts = topics();
		const dates = datesOf(ts);
		const first = ts[0]?.page?.id as number;
		dates.set(first, {
			page: { addedAt: at("2026-11-01"), changedAt: T0 },
			blocks: new Map([
				["c1", { addedAt: at("2026-11-01"), changedAt: T0 }],
				["drill", { addedAt: at("2026-11-01"), changedAt: at("2026-11-02") }],
			]),
		});
		const snapshot = snapshotOf({ topics: ts, submissions: subs });
		const entries = buildEntries(snapshot, dates, new Map());
		const { new: fresh } = homeParts(snapshot, entries);
		expect(fresh.day).toBe("2026-12-02");
		const onDay = entries.filter((e) => e.day === "2026-12-02");
		expect(fresh.added + fresh.changed).toBe(onDay.length);
		expect(fresh.changed).toBe(2); // alpha's page and c1
		expect(fresh.entries.length).toBeLessThanOrEqual(8);
		expect(fresh.entries.every((e) => e.day === "2026-12-02")).toBe(true);
	});

	test("starred: newest star first", () => {
		const { parts } = build({
			stars: [
				["alpha/c1", at("2026-12-01")],
				["gamma/clip", at("2026-12-02")],
				["gone/block", at("2026-12-03")],
			],
		});
		expect(parts.starred.map((e) => e.id)).toEqual(["gamma/clip", "alpha/c1"]);
	});

	test("byKind: every group in order, counting new, due and done", () => {
		const { parts, entries } = build();
		expect(parts.byKind.map((k) => k.group)).toEqual([...ENTRY_GROUPS]);
		const cards = parts.byKind.find((k) => k.group === "cards");
		expect(cards).toEqual({
			group: "cards",
			total: 1,
			new: 0,
			due: 1,
			done: 0,
		});
		expect(parts.byKind.reduce((s, k) => s + k.total, 0)).toBe(entries.length);
		const checks = parts.byKind.find((k) => k.group === "check");
		expect(checks?.new).toBe(
			entries.filter((e) => e.group === "check" && e.state === "new").length,
		);
	});

	test("an empty snapshot gives empty parts", () => {
		const snapshot = snapshotOf({ topics: [] });
		const parts = homeParts(
			snapshot,
			buildEntries(snapshot, new Map(), new Map()),
		);
		expect(parts).toEqual({
			highlight: null,
			upNext: [],
			new: { day: null, added: 0, changed: 0, entries: [] },
			hot: [],
			starred: [],
			byKind: ENTRY_GROUPS.map((group) => ({
				group,
				total: 0,
				new: 0,
				due: 0,
				done: 0,
			})),
		});
	});

	test("nothing to do is never recommended: diagrams, decks with no live cards, topic pages with only those", () => {
		const t = (slug: string) => ({ slug, title: slug.toUpperCase() });
		const idle = [
			entry("idle/diagram", {
				kind: "diagram",
				group: "diagram",
				subtype: null,
				topic: t("idle"),
				score: 9,
			}),
			entry("idle/deck", {
				kind: "cards",
				group: "cards",
				subtype: null,
				count: 0,
				topic: t("idle"),
				score: 9,
			}),
			entry("idle", {
				kind: "topic",
				group: "topic",
				subtype: null,
				topic: t("idle"),
				score: 9,
			}),
		];
		const work = entry("alpha/c1", { score: 1 });
		const snapshot = snapshotOf({
			topics: [topicOf("idle", { demand: [7] }), topicOf("alpha")],
			submissions: subs,
		});
		const parts = homeParts(snapshot, [...idle, work]);
		expect(parts.highlight?.entry.id).toBe("alpha/c1");
		expect(parts.upNext.map((e) => e.id)).toEqual(["alpha/c1"]);
		expect(parts.hot.map((h) => h.entry.id)).toEqual(["alpha/c1"]);
		// Only idle entries: nothing to recommend at all.
		const none = homeParts(snapshot, idle);
		expect(none.highlight).toBeNull();
		expect(none.upNext).toEqual([]);
		expect(none.hot).toEqual([]);
	});

	test("an entry switched off on this server (an sql exercise with SQL off) is not recommended", () => {
		const t = { slug: "sqlt", title: "SQLT" };
		const sql = entry("sqlt/q", {
			kind: "exercise",
			group: "exercise",
			subtype: "sql",
			topic: t,
			score: 9,
			off: true,
		});
		const page = entry("sqlt", {
			kind: "topic",
			group: "topic",
			subtype: null,
			topic: t,
			score: 9,
		});
		const other = entry("alpha/c1", { score: 1 });
		const snapshot = snapshotOf({
			topics: [topicOf("sqlt", { demand: [7] }), topicOf("alpha")],
			submissions: subs,
		});
		const parts = homeParts(snapshot, [sql, page, other]);
		expect(parts.highlight?.entry.id).toBe("alpha/c1");
		expect(parts.upNext.map((e) => e.id)).toEqual(["alpha/c1"]);
		expect(parts.hot.map((h) => h.entry.id)).toEqual(["alpha/c1"]);
		// Switched on, it is the pick.
		expect(
			homeParts(snapshot, [{ ...sql, off: false }, page, other]).highlight
				?.entry.id,
		).toBe("sqlt/q");
	});

	test("everything done leaves no highlight", () => {
		const done = [entry("x", { state: "done" })];
		expect(homeParts(snapshotOf({ topics: [] }), done).highlight).toBeNull();
	});
});
