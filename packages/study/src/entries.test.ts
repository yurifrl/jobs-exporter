// Entries over literal snapshots: kinds, ids, fields, states, minutes,
// summaries, prep entries and a broken stored page. See docs/designs/study-home.md
// sections 1 to 3.
import {
	exampleManifestCheck,
	examplePage,
	exampleShellCheck,
	exampleSqlCheck,
	type PageDocument,
} from "@exporter/blocks";
import { describe, expect, test } from "vitest";
import { buildEntries, type Entry, type PageDates } from "./entries.ts";
import type { SnapshotTopic } from "./snapshot.ts";
import {
	daysFromNow,
	debrief,
	dueCard,
	interview,
	NOW,
	newCard,
	SUBMITTED,
	snapshotOf,
	submission,
	topicOf,
} from "./testsnapshot.ts";

const T0 = new Date("2026-12-02T12:00:00Z");
const OLD = new Date("2026-11-20T12:00:00Z");

/** Every page's dates: one instant for the page, per-block overrides. */
export function datesOf(
	topics: SnapshotTopic[],
	at = T0,
	blocks: Record<string, Date> = {},
): Map<number, PageDates> {
	return new Map(
		topics.flatMap((t) =>
			t.page
				? [
						[
							t.page.id,
							{
								page: { addedAt: at, changedAt: at },
								blocks: new Map(
									Object.entries(blocks).map(([k, d]) => [
										k,
										{ addedAt: d, changedAt: d },
									]),
								),
							},
						] as const,
					]
				: [],
		),
	);
}

/** The topic's page with a Summary and these extra elements appended before Sources. */
function extend(
	topic: SnapshotTopic,
	extra: PageDocument["elements"],
): SnapshotTopic {
	const document = structuredClone(topic.page?.document) as PageDocument;
	const page = document.elements[document.root];
	if (page?.type !== "Page") throw new Error("no page");
	document.elements.summary = {
		type: "Summary",
		props: {
			topic: topic.row.slug,
			why: { kind: "source", ref: "source:1" },
			lines: ["First   line\nof  the summary.", "Second"],
		},
	};
	Object.assign(document.elements, extra);
	page.children = ["summary", ...page.children, ...Object.keys(extra)];
	return {
		...topic,
		page: { ...(topic.page as NonNullable<SnapshotTopic["page"]>), document },
	};
}

const topicProps = (slug: string) => ({
	topic: slug,
	why: { kind: "source" as const, ref: "source:1" },
});

function fullTopic(slug = "all-kinds") {
	const base = topicOf(slug, {
		page: [
			{ deck: [1, 2] },
			{ check: "choice", key: "pick" },
			{ check: "numeric", key: "num" },
			{ check: "order", key: "ord" },
			{ clip: 2, key: "clip" },
			{ playlist: "stops", key: "stops" },
			{ playlist: "per-clip", key: "steps" },
			{ playlist: "plain", key: "watch" },
			{ reading: true, key: "reading" },
			{ drill: [], key: "drill" },
		],
		cards: (id) => [newCard(id, 1), newCard(id, 2)],
	});
	const diagram = examplePage.elements["pod-to-pod"];
	if (diagram?.type !== "Diagram") throw new Error("no diagram");
	const withProps = <T extends { props: object }>(e: T, source = 1): T => ({
		...e,
		props: { ...e.props, ...topicProps(slug), source },
	});
	return extend(base, {
		sql: withProps(
			{ type: "Check", props: { ...exampleSqlCheck, dataset: 1 } },
			1,
		) as never,
		manifest: withProps({
			type: "Check",
			props: { ...exampleManifestCheck },
		}) as never,
		shell: withProps({
			type: "Check",
			props: { ...exampleShellCheck, dataset: 1 },
		}) as never,
		diagram: withProps({ type: "Diagram", props: diagram.props }) as never,
	});
}

const byId = (entries: Entry[]) => new Map(entries.map((e) => [e.id, e]));

describe("entries of every block kind", () => {
	const topic = fullTopic();
	const entries = buildEntries(
		snapshotOf({ topics: [topic] }),
		datesOf([topic]),
		new Map(),
	);
	const e = byId(entries);

	test("the topic page, and a piece per block; Summary and Sources are not entries", () => {
		expect(entries.map((x) => x.id)).toEqual([
			"all-kinds",
			"all-kinds/deck-0",
			"all-kinds/pick",
			"all-kinds/num",
			"all-kinds/ord",
			"all-kinds/clip",
			"all-kinds/stops",
			"all-kinds/steps",
			"all-kinds/watch",
			"all-kinds/reading",
			"all-kinds/drill",
			"all-kinds/sql",
			"all-kinds/manifest",
			"all-kinds/shell",
			"all-kinds/diagram",
		]);
		expect(e.has("all-kinds/summary")).toBe(false);
		expect(e.has("all-kinds/sources")).toBe(false);
	});

	test("kind, group, subtype and count", () => {
		const row = (id: string) => {
			const x = e.get(`all-kinds/${id}`) as Entry;
			return [x.kind, x.group, x.subtype, x.count];
		};
		expect(row("deck-0")).toEqual(["cards", "cards", null, 2]);
		expect(row("pick")).toEqual(["check", "check", "choice", null]);
		expect(row("num")).toEqual(["check", "check", "numeric", null]);
		expect(row("ord")).toEqual(["check", "check", "order", null]);
		expect(row("sql")).toEqual(["exercise", "exercise", "sql", null]);
		expect(row("manifest")).toEqual(["exercise", "exercise", "manifest", null]);
		expect(row("shell")).toEqual(["exercise", "exercise", "shell", null]);
		expect(row("drill")).toEqual(["drill", "drill", null, null]);
		expect(row("diagram")).toEqual(["diagram", "diagram", null, null]);
		expect(row("clip")).toEqual(["clip", "video", null, null]);
		expect(row("stops")).toEqual(["playlist", "video", "stops", 1]);
		expect(row("steps")).toEqual(["playlist", "video", "per-clip", 2]);
		expect(row("watch")).toEqual(["playlist", "video", "plain", 2]);
		expect(row("reading")).toEqual(["reading", "reading", null, null]);
		expect(e.get("all-kinds")).toMatchObject({
			kind: "topic",
			group: "topic",
			subtype: null,
			count: null,
		});
	});

	test("start: topic, block, drill", () => {
		expect(e.get("all-kinds")?.start).toEqual({
			to: "topic",
			topic: "all-kinds",
		});
		expect(e.get("all-kinds/pick")?.start).toEqual({
			to: "block",
			topic: "all-kinds",
			block: "pick",
		});
		expect(e.get("all-kinds/drill")?.start).toEqual({
			to: "drill",
			topic: "all-kinds",
			block: "drill",
		});
	});

	const drillElement = (topic.page as { document: PageDocument }).document
		.elements.drill;
	const drillTitle =
		drillElement?.type === "Drill" ? drillElement.props.title : "";

	test("with SQL exercises off, sql exercises are off and do not count toward the topic page", () => {
		const off = byId(
			buildEntries(
				snapshotOf({ topics: [topic] }),
				datesOf([topic]),
				new Map(),
				{
					sql: false,
				},
			),
		);
		expect([...off.values()].filter((x) => x.off).map((x) => x.id)).toEqual([
			"all-kinds/sql",
		]);
		expect(e.get("all-kinds/sql")?.off).toBe(false);
		const base = topicOf("so-t", {
			page: [{ check: "choice", key: "a" }],
			latest: { a: { correct: true, at: NOW } },
		});
		const sqlTopic = extend(base, {
			sql: {
				type: "Check",
				props: {
					...exampleSqlCheck,
					dataset: 1,
					...topicProps("so-t"),
					source: 1,
				},
			} as never,
		});
		const build = (sql: boolean) =>
			byId(
				buildEntries(
					snapshotOf({ topics: [sqlTopic] }),
					datesOf([sqlTopic]),
					new Map(),
					{ sql },
				),
			).get("so-t");
		expect(build(true)?.state).toBe("inProgress");
		expect(build(false)).toMatchObject({
			state: "done",
			progress: "1 of 1 piece",
		});
	});

	test("titles: a deck without a title, a check's prompt, a topic's title", () => {
		expect(e.get("all-kinds/deck-0")?.title).toBe("2 cards on ALL-KINDS");
		expect(e.get("all-kinds/pick")?.title).toBe("?");
		expect(e.get("all-kinds")?.title).toBe("ALL-KINDS");
		expect(e.get("all-kinds/drill")?.title).toBe(drillTitle);
	});

	test("summaries come from the block's own text", () => {
		expect(e.get("all-kinds/deck-0")?.summary).toBe("Q1");
		expect(e.get("all-kinds/pick")?.summary).toBe("!");
		expect(e.get("all-kinds/clip")?.summary).toBe("T");
		expect(e.get("all-kinds/drill")?.summary).toMatch(/\S/);
		expect(e.get("all-kinds/diagram")?.summary).toMatch(/\S/);
		expect(e.get("all-kinds/reading")?.summary?.length).toBeLessThanOrEqual(
			240,
		);
		expect(e.get("all-kinds")?.summary).toBe("First line of the summary.");
	});

	test("minutes: whole, at least 1, from the session's estimates", () => {
		expect(e.get("all-kinds/deck-0")?.minutes).toBe(1); // 2 cards x 0.5
		expect(e.get("all-kinds/pick")?.minutes).toBe(1);
		expect(e.get("all-kinds/num")?.minutes).toBe(2); // 1.5 rounds up
		expect(e.get("all-kinds/sql")?.minutes).toBe(4);
		expect(e.get("all-kinds/shell")?.minutes).toBe(3);
		expect(e.get("all-kinds/diagram")?.minutes).toBe(2);
		const pieces = entries.filter((x) => x.id.startsWith("all-kinds/"));
		expect(e.get("all-kinds")?.minutes).toBe(
			Math.max(
				1,
				pieces.reduce((s, x) => s + x.minutes, 0),
			),
		);
		for (const x of entries) expect(x.minutes).toBeGreaterThanOrEqual(1);
	});

	test("the why chip is the block's own chip; the topic page takes its first piece's", () => {
		expect(e.get("all-kinds/pick")?.why).toEqual({
			kind: "source",
			text: "source: Docs",
		});
		expect(e.get("all-kinds")?.why).toEqual(e.get("all-kinds/deck-0")?.why);
	});

	test("all pieces of a fresh topic are new on the update day; diagram too", () => {
		expect(entries.every((x) => x.state === "new")).toBe(true);
		expect(e.get("all-kinds/deck-0")?.due).toBeNull();
	});

	test("topic and piece share the topic ref and score; same input, same output", () => {
		for (const x of entries) {
			expect(x.topic).toEqual({ slug: "all-kinds", title: "ALL-KINDS" });
			expect(x.starred).toBe(false);
		}
		const again = buildEntries(
			snapshotOf({ topics: [topic] }),
			datesOf([topic]),
			new Map(),
		);
		expect(again).toEqual(entries);
	});
});

describe("summary text rules", () => {
	test("a reading's passage: whitespace collapsed, cut at 240 with an ellipsis", () => {
		const topic = topicOf("long-text", {
			page: [{ reading: true, key: "r" }],
		});
		const doc = (topic.page as { document: PageDocument }).document;
		const reading = doc.elements.r;
		if (reading?.type !== "Reading") throw new Error();
		reading.props.note = undefined;
		reading.props.passage = `${"word  \n ".repeat(100)}end`;
		const [, piece] = buildEntries(
			snapshotOf({ topics: [topic] }),
			datesOf([topic]),
			new Map(),
		);
		const text = piece?.summary as string;
		expect(text.length).toBe(240);
		expect(text.endsWith("…")).toBe(true);
		expect(text).not.toMatch(/\s{2}/);
	});
});

describe("state", () => {
	// An anchor topic changed today makes today the update day, so the
	// topics under test (changed in November) stay notTried, not new.
	const anchor = topicOf("anchor-t", { page: [{ check: "choice", key: "a" }] });
	const at = (topics: SnapshotTopic[]) =>
		byId(
			buildEntries(
				snapshotOf({ topics: [...topics, anchor] }),
				new Map([...datesOf(topics, OLD), ...datesOf([anchor], T0)]),
				new Map(),
			),
		);

	test("deck: every card new is notTried; mixed is inProgress; due counts; all reviewed is done", () => {
		const mk = (cards: (id: number) => ReturnType<typeof newCard>[]) =>
			topicOf("deck-t", { page: [{ deck: [1, 2] }], cards });
		expect(
			at([mk((id) => [newCard(id, 1), newCard(id, 2)])]).get("deck-t/deck-0"),
		).toMatchObject({
			state: "notTried",
			due: null,
		});
		expect(
			at([mk((id) => [newCard(id, 1), dueCard(id, daysFromNow(5), 2)])]).get(
				"deck-t/deck-0",
			)?.state,
		).toBe("inProgress");
		expect(
			at([
				mk((id) => [
					dueCard(id, daysFromNow(-1), 1),
					dueCard(id, daysFromNow(-2), 2),
				]),
			]).get("deck-t/deck-0"),
		).toMatchObject({ state: "due", due: 2 });
		expect(
			at([
				mk((id) => [
					dueCard(id, daysFromNow(4), 1),
					dueCard(id, daysFromNow(5), 2),
				]),
			]).get("deck-t/deck-0")?.state,
		).toBe("done");
	});

	test("check: untried, wrong is inProgress, right is done", () => {
		const mk = (latest = {}) =>
			topicOf("chk-t", {
				page: [{ check: "choice", key: "c" }],
				latest,
			});
		const r = (correct: boolean) => ({ correct, at: NOW });
		expect(at([mk()]).get("chk-t/c")?.state).toBe("notTried");
		expect(at([mk({ c: r(false) })]).get("chk-t/c")?.state).toBe("inProgress");
		expect(at([mk({ c: r(true) })]).get("chk-t/c")?.state).toBe("done");
	});

	test("drill: no run notTried; below full marks inProgress, due again after 2 days; full marks done", () => {
		const run = (score: number, days: number) => ({
			correct: null,
			at: daysFromNow(-days),
			score: { score, max: 3 },
		});
		const mk = (latest = {}) =>
			topicOf("drl-t", { page: [{ drill: [], key: "d" }], latest });
		expect(at([mk()]).get("drl-t/d")?.state).toBe("notTried");
		expect(at([mk({ d: run(1, 1) })]).get("drl-t/d")?.state).toBe("inProgress");
		expect(at([mk({ d: run(1, 3) })]).get("drl-t/d")?.state).toBe("due");
		expect(at([mk({ d: run(3, 3) })]).get("drl-t/d")?.state).toBe("done");
		expect(at([mk({ d: run(3, 31) })]).get("drl-t/d")?.state).toBe("due");
	});

	test("clip: watched is done", () => {
		const t = (watched: string[]) =>
			topicOf("clp-t", { page: [{ clip: 2, key: "c" }], watched });
		expect(at([t([])]).get("clp-t/c")?.state).toBe("notTried");
		expect(at([t(["c"])]).get("clp-t/c")?.state).toBe("done");
	});

	test("playlist: parts done give progress; none left is done", () => {
		const t = (latest = {}) =>
			topicOf("ply-t", { page: [{ playlist: "plain", key: "p" }], latest });
		const tick = { correct: null, at: NOW, watched: true };
		expect(at([t()]).get("ply-t/p")).toMatchObject({
			state: "notTried",
			progress: null,
		});
		expect(at([t({ "p#intro": tick })]).get("ply-t/p")).toMatchObject({
			state: "inProgress",
			progress: "1 of 2",
		});
	});

	test("reading: answered checks decide", () => {
		const doc = topicOf("rd-t", { page: [{ reading: true, key: "r" }] });
		const reading = (doc.page as { document: PageDocument }).document.elements
			.r;
		if (reading?.type !== "Reading") throw new Error();
		const keys = reading.props.checks.map((c) => c.key);
		const latest = (n: number) =>
			Object.fromEntries(
				keys.slice(0, n).map((k) => [`r#${k}`, { correct: true, at: NOW }]),
			);
		const t = (n: number) =>
			topicOf("rd-t", {
				page: [{ reading: true, key: "r" }],
				latest: latest(n),
			});
		expect(at([t(0)]).get("rd-t/r")?.state).toBe("notTried");
		expect(at([t(keys.length)]).get("rd-t/r")?.state).toBe("done");
		if (keys.length > 1)
			expect(at([t(1)]).get("rd-t/r")?.state).toBe("inProgress");
	});

	test("topic page: tried count, due sum and done, diagrams aside", () => {
		const r = (correct: boolean) => ({ correct, at: NOW });
		const mk = (latest: Record<string, ReturnType<typeof r>>) =>
			topicOf("tp-t", {
				page: [
					{ check: "choice", key: "a" },
					{ check: "choice", key: "b" },
					{ deck: [1] },
				],
				cards: (id) => [dueCard(id, daysFromNow(-1), 1)],
				latest,
			});
		expect(at([mk({ a: r(true) })]).get("tp-t")).toMatchObject({
			state: "due",
			due: 1,
			progress: "2 of 3 pieces",
		});
		const calm = (latest: Record<string, ReturnType<typeof r>>) =>
			topicOf("tp-t", {
				page: [
					{ check: "choice", key: "a" },
					{ check: "choice", key: "b" },
				],
				latest,
			});
		expect(at([calm({ a: r(true) })]).get("tp-t")).toMatchObject({
			state: "inProgress",
			progress: "1 of 2 pieces",
		});
		expect(at([calm({ a: r(true), b: r(true) })]).get("tp-t")?.state).toBe(
			"done",
		);
		expect(at([calm({})]).get("tp-t")?.state).toBe("notTried");
	});

	test("counts say one in the singular: one card on a deck, one open application", () => {
		const topic = topicOf("one-t", {
			page: [{ deck: [1] }],
			cards: (id) => [newCard(id, 1)],
		});
		const e = byId(
			buildEntries(
				snapshotOf({
					topics: [topic],
					submissions: [submission(5, "applied", "Solo", 9)],
				}),
				datesOf([topic]),
				new Map(),
			),
		);
		expect(e.get("one-t/deck-0")?.title).toBe("1 card on ONE-T");
		expect(e.get("company/9")?.summary).toBe("1 open application: SRE");
	});

	test("a deck with no live cards does not keep its topic page from done", () => {
		const topic = topicOf("ed-t", {
			page: [{ deck: [99] }, { check: "choice", key: "a" }],
			latest: { a: { correct: true, at: NOW } },
		});
		const e = byId(
			buildEntries(
				snapshotOf({ topics: [topic] }),
				datesOf([topic]),
				new Map(),
			),
		);
		const deck = [...e.values()].find((x) => x.kind === "cards");
		expect(deck?.count).toBe(0);
		expect(e.get("ed-t")?.state).toBe("done");
		expect(e.get("ed-t")?.progress).toBe("1 of 1 piece");
	});

	test("new: not tried and changed on the latest update day only", () => {
		const topic = topicOf("nw-t", {
			page: [
				{ check: "choice", key: "old" },
				{ check: "choice", key: "fresh" },
				{ check: "choice", key: "triedfresh" },
			],
			latest: { triedfresh: { correct: true, at: NOW } },
		});
		const e = byId(
			buildEntries(
				snapshotOf({ topics: [topic] }),
				datesOf([topic], OLD, {
					fresh: T0,
					triedfresh: T0,
				}),
				new Map(),
			),
		);
		expect(e.get("nw-t/old")?.state).toBe("notTried");
		expect(e.get("nw-t/fresh")?.state).toBe("new");
		expect(e.get("nw-t/triedfresh")?.state).toBe("done");
	});

	test("a block with no dates falls back to its page's; days are in the zone", () => {
		const topic = topicOf("zn-t", { page: [{ check: "choice", key: "a" }] });
		// 01:30Z on 3 December is still 2 December in Sao Paulo.
		const at0 = new Date("2026-12-03T01:30:00Z");
		const [page, piece] = buildEntries(
			snapshotOf({ topics: [topic] }),
			datesOf([topic], at0),
			new Map(),
		);
		expect(piece?.changedAt).toEqual(at0);
		expect(piece?.day).toBe("2026-12-02");
		expect(page?.addedDay).toBe("2026-12-02");
	});
});

describe("prep entries", () => {
	const topic = topicOf("prep-t", {
		demand: [7],
		page: [{ check: "choice", key: "a" }],
	});
	const subs = [
		submission(7, "interviewing", "Acme", 3),
		submission(8, "applied", "Acme", 3),
		submission(9, "rejected", "Gone", 4),
	];
	const at = daysFromNow(2);
	const build = (
		extra: Parameters<typeof snapshotOf>[0] extends infer O
			? Partial<O>
			: never = {},
	) =>
		buildEntries(
			snapshotOf({
				topics: [topic],
				submissions: subs,
				interviews: [
					interview(7, at, { kind: "technical", covers: "Postgres" }),
				],
				...extra,
			}),
			datesOf([topic]),
			new Map(),
		);

	test("a war room per company with an open application; a sheet per open application with an interview", () => {
		const e = byId(build());
		expect(e.get("company/3")).toMatchObject({
			kind: "warroom",
			group: "prep",
			title: "Acme war room",
			summary: "2 open applications: SRE, SRE",
			minutes: 20,
			state: "new",
			topic: { slug: "prep-t", title: "PREP-T" },
			start: { to: "company", companyId: 3 },
		});
		expect(e.has("company/4")).toBe(false);
		expect(e.get("sheet/7")).toMatchObject({
			kind: "sheet",
			group: "prep",
			title: "Acme: the night before",
			summary: "Technical round on 4 Dec: Postgres",
			minutes: 4,
			start: { to: "sheet", submissionId: 7 },
		});
		expect(e.has("sheet/8")).toBe(false);
		expect(e.get("sheet/7")?.why?.text).toContain("interview in 2 days");
		expect(e.get("company/3")?.why?.text).toContain("interview in 2 days");
		expect(e.get("sheet/7")?.score).toBe(e.get("prep-t")?.score);
	});

	test("a war room carries its interview's chip even when the interview is weeks away", () => {
		const e = byId(
			build({
				interviews: [interview(7, daysFromNow(30), { kind: "technical" })],
			}),
		);
		expect(e.get("company/3")?.why?.text).toContain("interview in 30 days");
		expect(e.get("sheet/7")?.why?.text).toContain("interview in 30 days");
	});

	test("war room dates span its applications, interviews, debriefs and demand; sheet dates are the interview row's", () => {
		const e = byId(build());
		expect(e.get("sheet/7")?.addedAt).toEqual(NOW);
		expect(e.get("company/3")?.addedAt).toEqual(SUBMITTED);
		expect(e.get("company/3")?.changedAt).toEqual(NOW);
		const d = debrief(7, [], { createdAt: new Date("2026-12-05T00:00:00Z") });
		const later = byId(build({ debriefs: [d] }));
		expect(later.get("company/3")?.changedAt).toEqual(d.createdAt);
		expect(later.get("company/3")?.state).toBe("inProgress");
	});

	test("a war room with no interview, debrief or demand takes its applications' dates, never the clock (review case)", () => {
		const page = topicOf("nr-t", {
			page: [{ check: "choice", key: "a" }],
		});
		const T30 = new Date("2026-11-30T12:00:00Z");
		const snap = snapshotOf({
			topics: [page],
			submissions: [
				submission(1, "rejected", "Acme", 7),
				submission(2, "applied", "Acme", 7, new Date("2026-11-27T12:00:00Z")),
			],
			debriefs: [debrief(1, [], { createdAt: T30 })],
		});
		const e = byId(buildEntries(snap, datesOf([page], T30), new Map()));
		expect(e.get("company/7")?.addedAt).toEqual(
			new Date("2026-11-27T12:00:00Z"),
		);
		expect(e.get("company/7")?.changedAt).toEqual(
			new Date("2026-11-27T12:00:00Z"),
		);
		expect(e.get("company/7")?.state).toBe("notTried");
		// The latest update day is the page's: its pieces stay new.
		expect(e.get("nr-t/a")?.state).toBe("new");
		expect(e.get("nr-t")?.state).toBe("new");
		// An hour later, the same dates.
		const later = byId(
			buildEntries(
				{ ...snap, now: new Date(snap.now.getTime() + 3_600_000) },
				datesOf([page], T30),
				new Map(),
			),
		);
		expect(later.get("company/7")?.changedAt).toEqual(
			e.get("company/7")?.changedAt,
		);
		expect(later.get("company/7")?.addedAt).toEqual(
			e.get("company/7")?.addedAt,
		);
	});

	test("a stage row dates the war room too", () => {
		const s = submission(2, "screening", "Acme", 7);
		s.enteredAt = [new Date("2026-11-28T12:00:00Z"), SUBMITTED];
		const e = byId(
			buildEntries(
				snapshotOf({ topics: [topic], submissions: [s] }),
				datesOf([topic]),
				new Map(),
			),
		);
		expect(e.get("company/7")?.changedAt).toEqual(
			new Date("2026-11-28T12:00:00Z"),
		);
	});

	test("editing an interview today does not hide yesterday's new pieces", () => {
		const yesterday = new Date("2026-12-01T12:00:00Z");
		const edited = { ...interview(7, at), updatedAt: NOW };
		const e = byId(
			buildEntries(
				snapshotOf({
					topics: [topic],
					submissions: subs,
					interviews: [edited],
				}),
				datesOf([topic], yesterday),
				new Map(),
			),
		);
		expect(e.get("prep-t/a")?.state).toBe("new");
		expect(e.get("sheet/7")?.day).toBe("2026-12-02");
		expect(e.get("sheet/7")?.state).toBe("notTried");
	});

	test("a night-before sheet lives until a day after its interview", () => {
		const sheetAt = (when: Date) =>
			byId(build({ interviews: [interview(7, when)] })).has("sheet/7");
		expect(sheetAt(daysFromNow(3))).toBe(true);
		expect(sheetAt(new Date(NOW.getTime() - 12 * 3_600_000))).toBe(true);
		expect(sheetAt(new Date(NOW.getTime() - 25 * 3_600_000))).toBe(false);
		expect(sheetAt(daysFromNow(-5))).toBe(false);
	});

	test("a snapshot with no companies or interviews has no prep entries", () => {
		const e = buildEntries(
			snapshotOf({ topics: [topic] }),
			datesOf([topic]),
			new Map(),
		);
		expect(e.map((x) => x.group)).not.toContain("prep");
	});
});

describe("stars and broken pages", () => {
	test("stars set starred and starredAt", () => {
		const topic = topicOf("st-t", { page: [{ check: "choice", key: "a" }] });
		const at = new Date("2026-12-01T00:00:00Z");
		const e = byId(
			buildEntries(
				snapshotOf({ topics: [topic] }),
				datesOf([topic]),
				new Map([["st-t/a", at]]),
			),
		);
		expect(e.get("st-t/a")).toMatchObject({ starred: true, starredAt: at });
		expect(e.get("st-t")).toMatchObject({ starred: false, starredAt: null });
	});

	test("a page failing checkPage gives its topic entry and no pieces, and does not throw", () => {
		const good = topicOf("good-t", { page: [{ check: "choice", key: "a" }] });
		const broken = topicOf("bad-t", { page: [{ check: "choice", key: "a" }] });
		const doc = broken.page?.document as PageDocument;
		(doc.elements.a as { props: Record<string, unknown> }).props.prompt = 5;
		const topics = [good, broken, topicOf("none-t")];
		const entries = buildEntries(
			snapshotOf({ topics }),
			datesOf(topics),
			new Map(),
		);
		expect(entries.map((x) => x.id)).toEqual(["good-t", "good-t/a", "bad-t"]);
		expect(entries.find((x) => x.id === "bad-t")?.state).toBe("new");
	});
});
