// ST6 sessions: scoped sessions, the mock interview's mixes, the story
// fallback ranking, the practice schedule and the war room's study view
// ("5. The story bank", "6. Questions from the CV" and "7. Mock interview"
// in docs/designs/study-st6.md). Pure: literal snapshots only.
import { exampleManifestCheck, type PageDocument } from "@exporter/blocks";
import { describe, expect, test } from "vitest";
import { companyView } from "./company.ts";
import type { CvLine } from "./ports.ts";
import { PRACTICE_AGAIN_DAYS, practiceDue, practiceKey } from "./practice.ts";
import {
	MINUTES,
	nextSession,
	type SessionItem,
	type SessionScope,
	storyOrder,
	topicOrder,
} from "./session.ts";
import type { SnapshotTopic } from "./snapshot.ts";
import type { RoundKind } from "./tables.ts";
import {
	cvLine,
	daysFromNow,
	debrief,
	dueCard,
	interview,
	NOW,
	newCard,
	probe,
	snapshotOf,
	story,
	submission,
	topicOf,
} from "./testsnapshot.ts";

const DAY = 86_400_000;
const wrong = { correct: false, at: NOW };

/** "<topic>:<block>" for a check, "drill:<topic>", "story:<id>", "probe:<id>", "card:<topic>". */
const shape = (item: SessionItem): string => {
	if (item.kind === "check") return `${item.topic}:${item.block}`;
	if (item.kind === "story") return `story:${item.story.id}`;
	if (item.kind === "probe") return `probe:${item.probe.id}`;
	if (item.kind === "card") return `card:${item.card.topic}`;
	return `${item.kind}:${item.topic}`;
};

/** A manifest check (hands-on, 4 minutes) appended to a topic's page. */
function withManifest(topic: SnapshotTopic, key: string): SnapshotTopic {
	const document = topic.page?.document as PageDocument | undefined;
	if (!document) throw new Error("no page");
	document.elements[key] = {
		type: "Check",
		props: {
			...exampleManifestCheck,
			topic: topic.row.slug,
			why: { kind: "source", ref: "source:1" },
			source: 1,
		},
	};
	document.elements.page?.children?.unshift(key);
	return topic;
}

// The CV for probes: two experiences (E1 the most recent) and their bullets.
const E1 = cvLine(100, { kind: "experience", position: 0, text: "Acme" });
const E2 = cvLine(200, { kind: "experience", position: 1, text: "Globex" });
const bullet = (id: number, parentId: number, position: number): CvLine =>
	cvLine(id, { parentId, position });
const PROBES = [
	probe(1, bullet(1, 200, 0)),
	probe(2, bullet(4, 200, 1)),
	probe(3, bullet(2, 100, 1)),
	probe(4, bullet(3, 100, 0)),
	probe(5, E1),
];
/** Most recent experience first: E1 itself, its bullets by position, then E2's. */
const PROBE_ORDER = [5, 4, 3, 1, 2];

const STORIES = [
	story(1, ["ownership"]),
	story(2, ["conflict"]),
	story(3, ["leadership"]),
	story(4, ["ownership"]),
	story(5, ["ownership"]),
	story(6, ["failure"]),
];
/** Picked 5 and 3, then 2 (conflict) and 6 (failure) add competencies, then 1 and 4 by ID. */
const STORY_ORDER = [5, 3, 2, 6, 1, 4];

/**
 * Four topics of S1 (mastery 0.1 to 0.4), each with a wrong check `w` and
 * untried `u1`, `u2`; t1 has new deck cards and a due card, t2 a drill.
 */
function mockSnapshot(
	options: {
		kind?: RoundKind | null;
		interviewAt?: Date | null;
		blankT4?: boolean;
		manifest?: boolean;
		probes?: typeof PROBES;
		picks?: number[];
		stories?: typeof STORIES;
	} = {},
) {
	const checks = [
		{ check: "choice" as const, key: "w" },
		{ check: "choice" as const, key: "u1" },
		{ check: "choice" as const, key: "u2" },
	];
	const t1 = topicOf("topic-1", {
		demand: [1],
		mastery: 0.1,
		page: [...checks, { deck: [11, 12] }],
		cards: (id) => [
			newCard(id, 11),
			newCard(id, 12),
			dueCard(id, daysFromNow(-1), 13),
		],
		latest: { w: wrong },
	});
	const t2 = topicOf("topic-2", {
		demand: [1],
		mastery: 0.2,
		page: [...checks, { drill: [] }],
		latest: { w: wrong },
	});
	const t3 = topicOf("topic-3", {
		demand: [1],
		mastery: 0.3,
		page: checks,
		latest: { w: wrong },
	});
	const t4 = topicOf("topic-4", {
		demand: [1],
		mastery: 0.4,
		page: checks,
		latest: { w: wrong },
	});
	if (options.manifest) withManifest(t4, "m");
	const at =
		options.interviewAt === undefined ? daysFromNow(3) : options.interviewAt;
	return snapshotOf({
		topics: [t1, t2, t3, t4],
		submissions: [submission(1, "interviewing", "Acme Bank", 7)],
		interviews: at ? [interview(1, at, { kind: options.kind ?? null })] : [],
		debriefs: options.blankT4 ? [debrief(1, [[t4.row.id, "blanked"]])] : [],
		stories: options.stories ?? STORIES,
		probes: options.probes ?? PROBES,
		cvLines: [E1, E2],
		picks: new Map([[1, options.picks ?? [5, 3]]]),
	});
}

const mock = (round?: RoundKind): SessionScope => ({
	submissionIds: [1],
	submissionId: 1,
	preset: "mock",
	...(round ? { round } : {}),
});

describe("a scoped session", () => {
	function scoped() {
		const tA = topicOf("topic-a", {
			demand: [1],
			mastery: 0.2,
			page: [{ check: "choice" }],
			cards: (id) => [dueCard(id, daysFromNow(-1), 501)],
		});
		// Only a debrief of S1 asks for B: still in scope.
		const tB = topicOf("topic-b", {
			mastery: 0.9,
			page: [{ check: "choice" }],
		});
		const tC = topicOf("topic-c", {
			demand: [1],
			mastery: 0.7,
			page: [{ check: "choice" }],
		});
		const tE = topicOf("topic-e", {
			demand: [1],
			mastery: 0.1,
			page: [{ check: "choice" }],
		});
		const tD = topicOf("topic-d", {
			demand: [2],
			mastery: 0,
			page: [{ check: "choice" }],
			cards: (id) => [dueCard(id, daysFromNow(-1), 502)],
		});
		// Blanked in S2's debrief: not of the scope.
		const tF = topicOf("topic-f", { page: [{ check: "choice" }] });
		return snapshotOf({
			topics: [tA, tB, tC, tD, tE, tF],
			submissions: [
				submission(1, "interviewing", "Acme Bank", 7),
				submission(2, "interviewing", "Acme", 8),
			],
			debriefs: [
				debrief(1, [
					[tB.row.id, "blanked"],
					[tC.row.id, "shaky"],
				]),
				debrief(2, [[tF.row.id, "blanked"]]),
			],
		});
	}

	test("blanked first, then shaky, then by mastery; only the scope's topics (rule: topicOrder with debrief rank, scoped)", () => {
		const snapshot = scoped();
		expect(
			topicOrder(snapshot, new Set([1]), true).map((t) => t.row.slug),
		).toEqual(["topic-b", "topic-c", "topic-e", "topic-a"]);
	});

	test("only scoped material and due cards; out-of-scope due cards count nowhere; scope echoed (rule: a scoped session takes only its topics' due cards)", () => {
		const session = nextSession(
			30,
			scoped(),
			{ sql: true },
			{
				submissionIds: [1],
			},
		);
		expect(session.scope).toEqual([1]);
		expect(session.items.filter((i) => i.kind === "card").map(shape)).toEqual([
			"card:topic-a",
		]);
		expect(session.moreDue).toBe(0);
		expect(session.items.filter((i) => i.kind === "check").map(shape)).toEqual([
			"topic-b:choice-0",
			"topic-c:choice-0",
			"topic-e:choice-0",
			"topic-a:choice-0",
		]);
		expect(session.topics.map((t) => t.slug).sort()).toEqual([
			"topic-a",
			"topic-b",
			"topic-c",
			"topic-e",
		]);
		// Unscoped, D's due card and material come back.
		const open = nextSession(30, scoped());
		expect(open.scope).toEqual([]);
		expect(open.items.map(shape)).toContain("card:topic-d");
	});
});

describe("a company with no application", () => {
	test("its scoped mock is empty: no stories, probes or checks from elsewhere", () => {
		const session = nextSession(
			20,
			mockSnapshot(),
			{ sql: true },
			{ submissionIds: [], scoped: true, preset: "mock" },
		);
		expect(session.items).toEqual([]);
		expect(session.scope).toEqual([]);
	});
});

describe("the mock interview", () => {
	const noCards = (items: SessionItem[]) =>
		expect(items.filter((i) => i.kind === "card")).toEqual([]);

	test("technical: 3 weakest topics' checks (wrong, untried, 2 each), a drill, 2 probes, more checks (rule: technical mix)", () => {
		for (const round of ["technical", "system_design"] as const) {
			const session = nextSession(
				20,
				mockSnapshot(),
				{ sql: true },
				mock(round),
			);
			expect(session.preset).toBe("mock");
			expect(session.round).toBe(round);
			noCards(session.items);
			expect(session.items.map(shape)).toEqual([
				"topic-1:w",
				"topic-2:w",
				"topic-3:w",
				"topic-1:u1",
				"topic-2:u1",
				"topic-3:u1",
				"drill:topic-2",
				"probe:5",
				"probe:4",
				"topic-1:u2",
				"topic-2:u2",
				"topic-3:u2",
			]);
			expect(session.plannedMinutes).toBeLessThanOrEqual(20);
		}
	});

	test("technical: a debrief-blanked topic is among the weakest first; no drill under 12 minutes left", () => {
		const session = nextSession(
			20,
			mockSnapshot({ blankT4: true }),
			{ sql: true },
			mock("technical"),
		);
		expect(session.items.map(shape).slice(0, 6)).toEqual([
			"topic-4:w",
			"topic-1:w",
			"topic-2:w",
			"topic-4:u1",
			"topic-1:u1",
			"topic-2:u1",
		]);
		expect(session.items.map(shape)).not.toContain("topic-3:w");
		// 16 minutes: 6 checks leave 10, below the drill's 12.
		const short = nextSession(
			16,
			mockSnapshot(),
			{ sql: true },
			mock("technical"),
		);
		expect(short.items.map((i) => i.kind)).not.toContain("drill");
		expect(short.items.filter((i) => i.kind === "probe")).toHaveLength(2);
	});

	test("coding: checks only, hands-on first (rule: coding mix)", () => {
		const session = nextSession(
			20,
			mockSnapshot({ manifest: true }),
			{ sql: true },
			mock("coding"),
		);
		noCards(session.items);
		expect(session.items.every((i) => i.kind === "check")).toBe(true);
		expect(shape(session.items[0] as SessionItem)).toBe("topic-4:m");
		expect(session.items).toHaveLength(13);
	});

	test("behavioural and hiring_manager: 4 stories (picked first, then the fallback), then 3 probes (rule: behavioural mix)", () => {
		for (const round of ["behavioural", "hiring_manager"] as const) {
			const session = nextSession(
				20,
				mockSnapshot(),
				{ sql: true },
				mock(round),
			);
			expect(session.items.map(shape)).toEqual([
				...STORY_ORDER.slice(0, 4).map((id) => `story:${id}`),
				...PROBE_ORDER.slice(0, 3).map((id) => `probe:${id}`),
			]);
			expect(session.items.map((i) => i.kind === "story" && i.picked)).toEqual([
				true,
				true,
				false,
				false,
				false,
				false,
				false,
			]);
			expect(session.plannedMinutes).toBe(18);
		}
	});

	test("recruiter_screen: 2 stories, then 4 probes most recent experience first (rule: recruiter mix, CV order)", () => {
		const session = nextSession(
			20,
			mockSnapshot(),
			{ sql: true },
			mock("recruiter_screen"),
		);
		expect(session.items.map(shape)).toEqual([
			"story:5",
			"story:3",
			"probe:5",
			"probe:4",
			"probe:3",
			"probe:1",
		]);
		expect(session.plannedMinutes).toBe(2 * MINUTES.story + 4 * MINUTES.probe);
	});

	test("other: 2 stories, 2 probes, then checks for the rest (rule: other mix)", () => {
		const session = nextSession(
			20,
			mockSnapshot(),
			{ sql: true },
			mock("other"),
		);
		noCards(session.items);
		expect(session.items.map(shape)).toEqual([
			"story:5",
			"story:3",
			"probe:5",
			"probe:4",
			"topic-1:w",
			"topic-1:u1",
			"topic-1:u2",
			"topic-2:w",
			"topic-2:u1",
			"topic-2:u2",
			"topic-3:w",
			"topic-3:u1",
			"topic-3:u2",
			"topic-4:w",
		]);
		expect(session.plannedMinutes).toBe(20);
	});

	test("the round: the one asked for, else the interview's kind, else other", () => {
		const round = (snapshot: ReturnType<typeof mockSnapshot>, r?: RoundKind) =>
			nextSession(20, snapshot, { sql: true }, mock(r)).round;
		expect(round(mockSnapshot({ kind: "behavioural" }))).toBe("behavioural");
		expect(round(mockSnapshot({ kind: "behavioural" }), "coding")).toBe(
			"coding",
		);
		expect(round(mockSnapshot({ kind: null }))).toBe("other");
		expect(round(mockSnapshot({ interviewAt: null }))).toBe("other");
		// An ordinary session has no round.
		expect(nextSession(20, mockSnapshot()).round).toBeNull();
	});

	test("never a card, and never more minutes than asked, for every round and length", () => {
		const rounds: RoundKind[] = [
			"recruiter_screen",
			"technical",
			"system_design",
			"coding",
			"behavioural",
			"hiring_manager",
			"other",
		];
		for (const round of rounds)
			for (const minutes of [3, 7, 20, 45]) {
				const session = nextSession(
					minutes,
					mockSnapshot({ manifest: true }),
					{ sql: true },
					mock(round),
				);
				noCards(session.items);
				expect(session.plannedMinutes).toBeLessThanOrEqual(minutes);
			}
	});
});

describe("determinism and what is never offered", () => {
	test("the same snapshot gives deep-equal sessions for every preset (rule: deterministic)", () => {
		const snapshot = mockSnapshot({ manifest: true });
		const scopes: (SessionScope | undefined)[] = [
			undefined,
			{ submissionIds: [1] },
			mock("technical"),
			mock("coding"),
			mock("behavioural"),
			mock("recruiter_screen"),
			mock("other"),
		];
		for (const scope of scopes)
			expect(nextSession(20, snapshot, { sql: true }, scope)).toEqual(
				nextSession(20, snapshot, { sql: true }, scope),
			);
	});

	test("stale probes and probes whose item is gone are never offered (rule: probeOrder skips them)", () => {
		const changed = probe(6, cvLine(6), { itemText: "Cut costs by 99%" });
		const gone = { ...probe(7, cvLine(7)), item: null, stale: true };
		const fresh = probe(8, cvLine(8));
		expect(changed.stale).toBe(true);
		const session = nextSession(
			20,
			mockSnapshot({ probes: [changed, gone, fresh] }),
			{ sql: true },
			mock("recruiter_screen"),
		);
		expect(session.items.filter((i) => i.kind === "probe").map(shape)).toEqual([
			"probe:8",
		]);
	});

	test("a story not in the snapshot (a draft) is never offered, even when picked (rule: reviewed stories only)", () => {
		const session = nextSession(
			20,
			mockSnapshot({ picks: [9, 5], stories: STORIES.slice(0, 5) }),
			{ sql: true },
			mock("behavioural"),
		);
		const stories = session.items.filter((i) => i.kind === "story").map(shape);
		expect(stories).not.toContain("story:9");
		expect(stories[0]).toBe("story:5");
		// A story the snapshot holds unreviewed is not offered either.
		const draft = { ...story(9), reviewed: false };
		expect(
			storyOrder(
				snapshotOf({ topics: [], stories: [draft, story(1)] }),
				null,
				false,
			).map((e) => e.story.id),
		).toEqual([1]);
	});
});

describe("the fallback ranking", () => {
	test("a word shared with covers, then a new competency, then practised longest ago (never first), then ID (rule: storyOrder)", () => {
		const at = (days: number) => ({
			outcome: "nailed" as const,
			at: new Date(NOW.getTime() - days * DAY),
		});
		const snapshot = snapshotOf({
			topics: [],
			stories: [
				story(1, ["ownership"], "Payments outage"),
				story(2, ["ownership"], "Kafka cutover"),
				story(3, ["conflict"], "Team dispute"),
				story(4, ["ownership"], "Billing rewrite"),
				story(5, ["ownership"], "Search latency"),
				story(6, ["ownership"], "Cost cuts"),
			],
			practice: new Map([
				[practiceKey("story", 1), at(1)],
				[practiceKey("story", 3), at(10)],
				[practiceKey("story", 5), at(3)],
			]),
		});
		const round = {
			...interview(1, daysFromNow(3), {
				kind: "behavioural",
				covers: "Kafka migration incident",
			}),
			submission: submission(1, "interviewing"),
		};
		expect(storyOrder(snapshot, round, false).map((e) => e.story.id)).toEqual([
			2, 3, 4, 6, 5, 1,
		]);
		// With dueOnly, a story nailed 1, 3 or 10 days ago is not offered.
		expect(storyOrder(snapshot, round, true).map((e) => e.story.id)).toEqual([
			2, 4, 6,
		]);
	});
});

describe("the practice schedule", () => {
	const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

	test("never practised, or blanked ≥ 2 days, shaky ≥ 5, nailed ≥ 21 (rule: PRACTICE_AGAIN_DAYS)", () => {
		expect(PRACTICE_AGAIN_DAYS).toEqual({ blanked: 2, shaky: 5, nailed: 21 });
		expect(practiceDue(null, NOW)).toBe(true);
		for (const [outcome, days] of [
			["blanked", 2],
			["shaky", 5],
			["nailed", 21],
		] as const) {
			expect(practiceDue({ outcome, at: ago(days) }, NOW)).toBe(true);
			expect(practiceDue({ outcome, at: ago(days - 0.1) }, NOW)).toBe(false);
		}
	});

	function ordinary(kind: RoundKind, inDays: number) {
		const t = topicOf("topic-a", {
			demand: [1],
			page: [
				{ deck: [21, 22] },
				{ check: "choice" },
				{ check: "numeric" },
				{ check: "order" },
			],
			cards: (id) => [newCard(id, 21), newCard(id, 22)],
		});
		return snapshotOf({
			topics: [t],
			submissions: [submission(1, "interviewing", "Acme Bank", 7)],
			interviews: [interview(1, daysFromNow(inDays), { kind })],
			stories: [story(1), story(2), story(3)],
			practice: new Map([
				[practiceKey("story", 1), { outcome: "nailed", at: ago(1) }],
			]),
			probes: PROBES,
			cvLines: [E1, E2],
		});
	}

	test("24 minutes with a behavioural round in 3 days: 2 due stories at the end (rule: one per 12 minutes within 7 days)", () => {
		const session = nextSession(24, ordinary("behavioural", 3));
		const shapes = session.items.map(shape);
		expect(shapes.slice(-2)).toEqual(["story:2", "story:3"]);
		expect(shapes.slice(0, -2).some((s) => s.startsWith("story"))).toBe(false);
		expect(shapes.some((s) => s.startsWith("probe"))).toBe(false);
		expect(session.plannedMinutes).toBeLessThanOrEqual(24);
	});

	test("none when the round is 10 days away or the session is 10 minutes", () => {
		const far = nextSession(24, ordinary("behavioural", 10)).items;
		expect(far.some((i) => i.kind === "story" || i.kind === "probe")).toBe(
			false,
		);
		const short = nextSession(10, ordinary("behavioural", 3)).items;
		expect(short.some((i) => i.kind === "story" || i.kind === "probe")).toBe(
			false,
		);
	});

	test("a technical round adds due probes instead", () => {
		const shapes = nextSession(24, ordinary("technical", 3)).items.map(shape);
		expect(shapes.slice(-2)).toEqual(["probe:5", "probe:4"]);
		expect(shapes.some((s) => s.startsWith("story"))).toBe(false);
	});
});

describe("companyView", () => {
	function company(withInterview: boolean) {
		const x = topicOf("topic-x", { demand: [2, 3, 4], mastery: 0.4 });
		const y = topicOf("topic-y", { demand: [2], mastery: 0.8 });
		return snapshotOf({
			topics: [x, y],
			submissions: [
				submission(1, "applied", "Acme Bank", 7),
				submission(2, "interviewing", "Acme Bank", 7),
				submission(3, "screening", "Acme Bank", 7),
				submission(4, "rejected", "Acme Bank", 7),
			],
			interviews: withInterview
				? [interview(3, daysFromNow(5), { kind: "behavioural" })]
				: [],
			debriefs: [
				debrief(
					2,
					[
						[x.row.id, "blanked"],
						[null, "nailed"],
					],
					{ topics: new Map([[x.row.id, "topic-x"]]) },
				),
			],
			stories: [story(1), story(2)],
			picks: new Map([[3, [9, 1]]]),
		});
	}

	test("readiness, focus, shared, asked and stories (rule: companyView)", () => {
		const view = companyView(company(true), [1, 2, 3, 4]);
		const app = (id: number) =>
			view.applications.find((a) => a.submissionId === id);
		expect(app(1)).toMatchObject({
			readiness: null,
			weakest: null,
			topics: [],
		});
		expect(app(2)?.readiness).toBeCloseTo(0.6, 12);
		expect(app(2)).toMatchObject({ weakest: "topic-x", blankedTopics: 1 });
		// The nearest interview wins over the more advanced stage.
		expect(view.focus).toBe(3);
		expect(companyView(company(false), [1, 2, 3, 4]).focus).toBe(2);
		expect(view.shared.map((s) => [s.slug, s.count, s.of])).toEqual([
			["topic-x", 2, 3],
			["topic-y", 1, 3],
		]);
		expect(view.shared[0]?.quotes.map((q) => q.submissionId)).toEqual([2, 3]);
		expect(view.shared[0]?.asked).toBe("blanked");
		expect(view.asked.map((q) => [q.submissionId, q.outcome, q.topic])).toEqual(
			[
				[2, "blanked", "topic-x"],
				[2, "nailed", null],
			],
		);
		expect(view.stories.map((s) => [s.story.id, s.picked])).toEqual([
			[1, true],
			[2, false],
		]);
	});
});
