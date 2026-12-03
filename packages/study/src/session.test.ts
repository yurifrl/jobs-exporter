import { describe, expect, test } from "vitest";
import { home } from "./home.ts";
import { scoreTopics } from "./score.ts";
import {
	drillDue,
	itemMinutes,
	nextSession,
	type SessionItem,
} from "./session.ts";
import type { BlockResult } from "./snapshot.ts";
import type { Stage } from "./tables.ts";
import {
	daysFromNow,
	dueCard,
	interview,
	NOW,
	newCard,
	snapshotOf,
	submission,
	topicOf,
} from "./testsnapshot.ts";

const topicOfItem = (item: SessionItem) =>
	item.kind === "card" ? item.card.topic : item.topic;
/** "c:topic" for a card, "clip:topic", "choice:topic" ... for the others. */
const shape = (item: SessionItem) =>
	item.kind === "card"
		? `card:${item.card.topic}`
		: item.kind === "clip" || item.kind === "drill"
			? `${item.kind}:${item.topic}`
			: `${item.props.kind}:${item.topic}`;

/**
 * The plan's scenario: A, B and C demanded by S1 (interviewing); D by four
 * saved submissions, so its raw demand (4) is higher than theirs (3). S1's
 * interview is in 3 days. Mastery: A null, B 0.30, C 0.60. Three of C's
 * cards were due yesterday.
 */
function scenario(withInterview = true, s1Stage: Stage = "interviewing") {
	const yesterday = daysFromNow(-1);
	const a = topicOf("topic-a", {
		demand: [1],
		mastery: null,
		page: [
			{ deck: [101, 102, 103, 104, 105, 106] },
			{ clip: 4 },
			{ check: "choice" },
			{ check: "numeric" },
		],
		cards: (id) => [101, 102, 103, 104, 105, 106].map((c) => newCard(id, c)),
	});
	const b = topicOf("topic-b", {
		demand: [1],
		mastery: 0.3,
		page: [{ deck: [201, 202] }, { check: "choice" }],
		cards: (id) => [newCard(id, 201), newCard(id, 202)],
	});
	const c = topicOf("topic-c", {
		demand: [1],
		mastery: 0.6,
		page: [{ check: "choice" }],
		cards: (id) => [
			dueCard(id, yesterday, 301),
			dueCard(id, new Date(yesterday.getTime() + 1000), 302),
			dueCard(id, yesterday, 303),
		],
	});
	const d = topicOf("topic-d", {
		demand: [2, 3, 4, 5],
		mastery: null,
		page: [{ deck: [401, 402] }, { check: "choice" }],
		cards: (id) => [newCard(id, 401), newCard(id, 402)],
	});
	return snapshotOf({
		topics: [a, b, c, d],
		submissions: [
			submission(1, s1Stage, "C6 Bank"),
			submission(2, "saved"),
			submission(3, "saved"),
			submission(4, "saved"),
			submission(5, "saved"),
		],
		interviews: withInterview ? [interview(1, daysFromNow(3))] : [],
	});
}

describe("nextSession: the plan's scenario", () => {
	test("12 minutes: the three due cards first, then A's new cards, a clip and checks; D only after S1's topics", () => {
		const session = nextSession(12, scenario());
		const shapes = session.items.map(shape);
		expect(shapes.slice(0, 3)).toEqual([
			"card:topic-c",
			"card:topic-c",
			"card:topic-c",
		]);
		expect(
			session.items.slice(0, 3).map((i) => i.kind === "card" && i.card.id),
		).toEqual([301, 303, 302]);
		expect(shapes.slice(3)).toEqual([
			"card:topic-a",
			"card:topic-a",
			"card:topic-a",
			"card:topic-a",
			"card:topic-a",
			"clip:topic-a",
			"choice:topic-a",
			"numeric:topic-a",
			"choice:topic-b",
		]);
		expect(session.plannedMinutes).toBe(11.5);
		expect(session.moreDue).toBe(0);
		expect(session.interview).toMatchObject({
			submissionId: 1,
			submission: { companyName: "C6 Bank" },
		});
		expect(session.topics.map((t) => [t.slug, t.mastery])).toEqual([
			["topic-c", 0.6],
			["topic-a", null],
			["topic-b", 0.3],
		]);
		const firstA = session.items[3];
		expect(firstA?.why.map((c) => c.text)).toEqual([
			"source: Docs",
			"C6 Bank SRE interview in 3 days",
		]);
	});

	test("with more time, D comes only after every topic of S1's demand", () => {
		const topics = nextSession(60, scenario()).items.map(topicOfItem);
		const firstD = topics.indexOf("topic-d");
		expect(firstD).toBeGreaterThan(topics.lastIndexOf("topic-a"));
		expect(firstD).toBeGreaterThan(topics.lastIndexOf("topic-b"));
		expect(firstD).toBeGreaterThan(topics.lastIndexOf("topic-c"));
	});

	test("with no interview, topics go by score: D (demand 1, gap 1) first", () => {
		const session = nextSession(12, scenario(false));
		expect(session.interview).toBeNull();
		expect(session.items.slice(3).map(shape).slice(0, 4)).toEqual([
			"card:topic-d",
			"card:topic-d",
			"choice:topic-d",
			"card:topic-a",
		]);
	});

	test("an interview of a rejected or withdrawn submission orders nothing, adds no urgency, no chip and no countdown", () => {
		for (const stage of ["rejected", "withdrawn"] as const) {
			const snapshot = scenario(true, stage);
			const session = nextSession(12, snapshot);
			expect(session.interview, stage).toBeNull();
			expect(
				session.items
					.flatMap((i) => i.why)
					.filter((c) => c.kind === "interview"),
			).toEqual([]);
			expect(session.items.slice(3).map(shape)).toEqual(
				nextSession(12, scenario(false, stage)).items.slice(3).map(shape),
			);
			expect(scoreTopics(snapshot).every((s) => s.urgency === 1)).toBe(true);
			expect(scoreTopics(snapshot).every((s) => s.interview === null)).toBe(
				true,
			);
			expect(home(snapshot, []).interview).toBeNull();
		}
	});

	test("the same snapshot and clock give the same items", () => {
		const snapshot = scenario();
		expect(nextSession(12, snapshot)).toEqual(nextSession(12, snapshot));
	});

	test("each card carries the due date of every grade", () => {
		const card = nextSession(5, scenario()).items[0];
		expect(card?.kind).toBe("card");
		if (card?.kind !== "card") return;
		const { again, hard, good, easy } = card.next;
		expect(again.getTime()).toBeLessThan(good.getTime());
		expect(hard.getTime()).toBeLessThanOrEqual(good.getTime());
		expect(good.getTime()).toBeLessThan(easy.getTime());
	});
});

describe("nextSession: limits", () => {
	const many = (n: number) => (id: number) =>
		Array.from({ length: n }, (_, i) => dueCard(id, daysFromNow(-1), 1000 + i));

	test("due cards take at most 60% of the time only when there is other material", () => {
		const withMaterial = snapshotOf({
			topics: [
				topicOf("busy", { page: [{ check: "choice" }], cards: many(20) }),
			],
		});
		const s1 = nextSession(5, withMaterial);
		expect(s1.items.filter((i) => i.kind === "card")).toHaveLength(6);
		expect(s1.moreDue).toBe(14);
		expect(s1.items.filter((i) => i.kind === "check")).toHaveLength(1);
		const only = snapshotOf({ topics: [topicOf("busy", { cards: many(20) })] });
		const s2 = nextSession(5, only);
		expect(s2.items).toHaveLength(10);
		expect(s2.moreDue).toBe(10);
	});

	test("the 60% cap holds only when topic material would really be picked: not when the day's new cards are used up", () => {
		const newOnly = (introducedToday: number) =>
			snapshotOf({
				topics: [
					topicOf("busy", {
						page: [{ deck: [9001, 9002] }],
						cards: (id) => [
							...many(30)(id),
							newCard(id, 9001),
							newCard(id, 9002),
						],
					}),
				],
				introducedToday,
			});
		// Normal case: new cards fit, so due cards take 60% (6 of 10 minutes).
		const normal = nextSession(10, newOnly(0));
		expect(
			normal.items.filter((i) => i.kind === "card" && i.card.state !== 0),
		).toHaveLength(12);
		expect(
			normal.items.filter((i) => i.kind === "card" && i.card.state === 0),
		).toHaveLength(2);
		// The day's 10 new cards are used: no material, so due cards fill the session.
		const usedUp = nextSession(10, newOnly(10));
		expect(usedUp.items).toHaveLength(20);
		expect(
			usedUp.items.every((i) => i.kind === "card" && i.card.state !== 0),
		).toBe(true);
		expect(usedUp.moreDue).toBe(10);
	});

	test("the 60% cap does not hold when the only material is a clip too long for the session", () => {
		const snapshot = snapshotOf({
			topics: [topicOf("busy", { page: [{ clip: 6.5 }], cards: many(30) })],
		});
		const session = nextSession(12, snapshot);
		// A 6.5-minute clip does not fit the 40% left (4.8 minutes) beside due cards.
		expect(session.items).toHaveLength(24);
		expect(session.items.every((i) => i.kind === "card")).toBe(true);
	});

	test("floor(minutes / 12) clips: none in 5 minutes, one in 12, two in 30; a watched clip is left out", () => {
		const clips = (watched: string[] = []) =>
			snapshotOf({
				topics: [
					topicOf("videos", {
						page: [
							{ clip: 1, key: "c1" },
							{ clip: 1, key: "c2" },
							{ clip: 1, key: "c3" },
						],
						watched,
					}),
				],
			});
		const count = (m: number, watched?: string[]) =>
			nextSession(m, clips(watched))
				.items.filter((i) => i.kind === "clip")
				.map((i) => i.kind === "clip" && i.block);
		expect(count(5)).toEqual([]);
		expect(count(12)).toEqual(["c1"]);
		expect(count(30)).toEqual(["c1", "c2"]);
		expect(count(30, ["c1"])).toEqual(["c2", "c3"]);
	});

	test("new cards: at most 5 per session and 10 per day", () => {
		const ids = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => 500 + i);
		const topic = () =>
			topicOf("fresh", {
				page: [{ deck: ids }],
				cards: (id) => ids.map((c) => newCard(id, c)),
			});
		expect(
			nextSession(30, snapshotOf({ topics: [topic()] })).items,
		).toHaveLength(5);
		expect(
			nextSession(30, snapshotOf({ topics: [topic()], introducedToday: 7 }))
				.items,
		).toHaveLength(3);
		expect(
			nextSession(30, snapshotOf({ topics: [topic()], introducedToday: 12 }))
				.items,
		).toHaveLength(0);
	});

	test("an item that does not fit is skipped and the next one is tried", () => {
		const ids = [601, 602, 603, 604, 605];
		const snapshot = snapshotOf({
			topics: [
				topicOf("fit", {
					page: [
						{ deck: ids },
						{ check: "order" },
						{ check: "numeric" },
						{ check: "choice" },
					],
					cards: (id) => ids.map((c) => newCard(id, c)),
				}),
			],
		});
		const session = nextSession(5, snapshot);
		expect(session.items.map(shape)).toEqual([
			"card:fit",
			"card:fit",
			"card:fit",
			"card:fit",
			"card:fit",
			"order:fit",
			"choice:fit",
		]);
		expect(session.items.reduce((sum, i) => sum + itemMinutes(i), 0)).toBe(5);
	});

	test("checks: wrong ones first, then untried; one answered right in the last 7 days is left out", () => {
		const snapshot = snapshotOf({
			topics: [
				topicOf("checks", {
					page: [
						{ check: "choice", key: "untried" },
						{ check: "choice", key: "right-recently" },
						{ check: "choice", key: "wrong" },
						{ check: "choice", key: "right-long-ago" },
					],
					latest: {
						"right-recently": { correct: true, at: daysFromNow(-2) },
						wrong: { correct: false, at: daysFromNow(-1) },
						"right-long-ago": { correct: true, at: daysFromNow(-10) },
					},
				}),
			],
		});
		const blocks = nextSession(30, snapshot).items.map(
			(i) => i.kind === "check" && [i.block, i.lastCorrect],
		);
		expect(blocks).toEqual([
			["wrong", false],
			["untried", null],
			["right-long-ago", true],
		]);
	});
});

describe("drills in sessions (ST4)", () => {
	/** A topic with a drill (cards 901 and 902), a clip of each minute count given, and a check. */
	const withDrill = (
		latest: Record<string, BlockResult> = {},
		clips: number[] = [3, 3, 3],
	) =>
		topicOf("incident-response", {
			page: [
				{ drill: [901, 902], key: "checkout" },
				...clips.map((clip, i) => ({ clip, key: `clip-${i}` })),
				{ check: "choice", key: "check" },
			],
			cards: (id) => [newCard(id, 901), newCard(id, 902)],
			latest,
		});
	const run = (
		score: number,
		daysAgo: number,
	): Record<string, BlockResult> => ({
		checkout: {
			correct: score === 4,
			at: daysFromNow(-daysAgo),
			score: { score, max: 4 },
		},
	});
	const kinds = (minutes: number, topic = withDrill()) =>
		nextSession(minutes, snapshotOf({ topics: [topic] })).items.map(
			(i) => i.kind,
		);
	const count = (items: string[], kind: string) =>
		items.filter((k) => k === kind).length;

	test("a drill is planned at 1 + 1.5 minutes per decision of its longest run", () => {
		const [item] = nextSession(12, snapshotOf({ topics: [withDrill()] })).items;
		expect(item?.kind).toBe("drill");
		// exampleDrill: three decisions on its best run, four after the bad restart.
		if (item) expect(itemMinutes(item)).toBe(7);
		expect(drillDue(null, NOW)).toBe(true);
	});

	test("5 minutes: no drill and no video; 12: at most one of each; 30: one drill and two videos", () => {
		const five = kinds(5);
		expect(count(five, "drill")).toBe(0);
		expect(count(five, "clip")).toBe(0);
		const twelve = kinds(12);
		expect(count(twelve, "drill")).toBe(1);
		expect(count(twelve, "clip")).toBeLessThanOrEqual(1);
		const two = topicOf("second-drill", {
			page: [{ drill: [], key: "other" }, { clip: 3 }],
		});
		const thirty = nextSession(
			30,
			snapshotOf({ topics: [withDrill(), two] }),
		).items.map((i) => i.kind);
		expect(count(thirty, "drill")).toBe(1);
		expect(count(thirty, "clip")).toBe(2);
	});

	test("cadence: offered with no run; a 2 of 4 run comes back after 2 days, a 4 of 4 run after 30", () => {
		const offered = (latest: Record<string, BlockResult>) =>
			count(kinds(12, withDrill(latest)), "drill") === 1;
		expect(offered({})).toBe(true);
		expect(offered(run(2, 1))).toBe(false);
		expect(offered(run(2, 3))).toBe(true);
		expect(offered(run(4, 10))).toBe(false);
		expect(offered(run(4, 31))).toBe(true);
	});

	test("order within a topic: new cards, the drill, clips, then checks", () => {
		const topic = topicOf("ordered", {
			page: [
				{ check: "choice", key: "check" },
				{ clip: 3, key: "clip" },
				{ drill: [], key: "drill" },
				{ deck: [801] },
			],
			cards: (id) => [newCard(id, 801)],
		});
		expect(kinds(30, topic)).toEqual(["card", "drill", "clip", "check"]);
	});

	test("a card only the drill lists waits for a finished run; a card also in a deck does not", () => {
		const cardsOf = (latest: Record<string, BlockResult>, deck: number[]) =>
			nextSession(
				12,
				snapshotOf({
					topics: [
						topicOf("incident-response", {
							page: [
								...(deck.length ? [{ deck }] : []),
								{ drill: [901, 902], key: "checkout" },
							],
							cards: (id) => [newCard(id, 901), newCard(id, 902)],
							latest,
						}),
					],
				}),
			).items.flatMap((i) => (i.kind === "card" ? [i.card.id] : []));
		expect(cardsOf({}, [])).toEqual([]);
		expect(cardsOf(run(2, 0), [])).toEqual([901, 902]);
		expect(cardsOf({}, [902])).toEqual([902]);
		expect(cardsOf(run(4, 0), [902])).toEqual([902, 901]);
	});

	test("the same snapshot gives the same items", () => {
		const snapshot = snapshotOf({ topics: [withDrill(run(3, 5))] });
		expect(nextSession(30, snapshot)).toEqual(nextSession(30, snapshot));
	});

	test("home previews count drills", () => {
		const view = home(snapshotOf({ topics: [withDrill()] }), []);
		expect(view.previews[5].drills).toBe(0);
		expect(view.previews[12].drills).toBe(1);
		expect(view.previews[30].drills).toBe(1);
	});
});
