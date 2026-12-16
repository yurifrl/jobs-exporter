// ST6 scoring: what a debrief and the CV change at read time ("4. The
// debrief" and "6. Questions from the CV" in docs/designs/study-st6.md), the
// debrief chip, the topic suggester and the home's "how did it go?" list.
// Pure: literal snapshots only.
import { describe, expect, test } from "vitest";
import { chipFor, type Evidence, shortDay } from "./evidence.ts";
import { debriefDue } from "./home.ts";
import {
	ASKED_WEIGHT,
	askedDemand,
	CV_FACTOR,
	cvFactorOf,
	GAP_FLOOR,
	gapOf,
	SAME_COMPANY_WEIGHT,
	scoreTopics,
	studiedSince,
} from "./score.ts";
import { suggestTopics } from "./suggest.ts";
import {
	cvLine,
	daysFromNow,
	debrief,
	interview,
	NOW,
	PRIMARY,
	snapshotOf,
	submission,
	TZ,
	topicOf,
} from "./testsnapshot.ts";

const scoreOf = (snapshot: ReturnType<typeof snapshotOf>, slug: string) =>
	scoreTopics(snapshot).find((s) => s.slug === slug);

describe("the design's acceptance scenario", () => {
	// S1 interviewing (company 7), S2 saved (company 8), S3 interviewing
	// (company 9). D is in all three (raw 7), B in S2 only, A in S1 only.
	function build(options: { withDebrief: boolean; bStudiedAt?: Date | null }) {
		const d = topicOf("topic-d", { demand: [1, 2, 3], mastery: 0.5 });
		const b = topicOf("topic-b", {
			demand: [2],
			mastery: 0.5,
			lastStudiedAt: options.bStudiedAt ?? null,
		});
		const a = topicOf("topic-a", { demand: [1], mastery: 0.9 });
		const debriefs = options.withDebrief
			? [
					debrief(
						1,
						[
							[b.row.id, "blanked"],
							[a.row.id, "nailed"],
						],
						{ heldOn: "2026-12-01", createdAt: NOW },
					),
				]
			: [];
		return snapshotOf({
			topics: [d, b, a],
			submissions: [
				submission(1, "interviewing", "Acme Bank", 7),
				submission(2, "saved", "Acme", 8),
				submission(3, "interviewing", "Globex", 9),
			],
			debriefs,
		});
	}

	test("B's demand and score rise with the debrief; A's score does not fall (rule: a tag counts as demand plus ASKED_WEIGHT)", () => {
		const before = build({ withDebrief: false });
		const after = build({ withDebrief: true });
		const b0 = scoreOf(before, "topic-b");
		const b1 = scoreOf(after, "topic-b");
		const a0 = scoreOf(before, "topic-a");
		const a1 = scoreOf(after, "topic-a");
		// Without: D 7, B 1, A 3. With: B gains S1 (3) and ASKED 3: 7; A gains ASKED 3: 6.
		expect(b0?.demand).toBeCloseTo(1 / 7, 12);
		expect(b1?.demand).toBe(1);
		expect(b1?.score).toBeGreaterThan(b0?.score ?? 0);
		expect(a1?.demand).toBeCloseTo(6 / 7, 12);
		expect(a1?.score).toBeGreaterThanOrEqual(a0?.score ?? 0);
		expect(scoreOf(after, "topic-d")?.demand).toBe(1);
	});

	test("asked is the worst outcome; B's inPlay counts S1 (rule: a debrief counts as demand from its submission)", () => {
		const before = build({ withDebrief: false });
		const after = build({ withDebrief: true });
		expect(scoreOf(after, "topic-b")?.asked).toBe("blanked");
		expect(scoreOf(after, "topic-a")?.asked).toBe("nailed");
		expect(scoreOf(after, "topic-d")?.asked).toBeNull();
		expect(scoreOf(before, "topic-b")?.inPlay).toBe(1);
		expect(scoreOf(after, "topic-b")?.inPlay).toBe(2);
	});

	test("B's gap is at least 0.8 until it is studied after the debrief (rule: the blanked floor until studied since)", () => {
		expect(scoreOf(build({ withDebrief: false }), "topic-b")?.gap).toBe(0.5);
		expect(scoreOf(build({ withDebrief: true }), "topic-b")?.gap).toBe(0.8);
		// Studied on the day of the round (Dec 1, 17:00 in São Paulo), before recording it.
		expect(
			scoreOf(
				build({
					withDebrief: true,
					bStudiedAt: new Date("2026-12-01T20:00:00Z"),
				}),
				"topic-b",
			)?.gap,
		).toBe(0.8);
		// After the debrief was recorded.
		expect(
			scoreOf(
				build({
					withDebrief: true,
					bStudiedAt: new Date(NOW.getTime() + 60_000),
				}),
				"topic-b",
			)?.gap,
		).toBe(0.5);
		// On a day after the round (Dec 2, 01:00 local), before it was recorded.
		expect(
			scoreOf(
				build({
					withDebrief: true,
					bStudiedAt: new Date("2026-12-02T04:00:00Z"),
				}),
				"topic-b",
			)?.gap,
		).toBe(0.5);
	});
});

describe("SAME_COMPANY_WEIGHT", () => {
	const x = topicOf("topic-x");
	const base = [
		submission(4, "applied", "Acme Bank", 7),
		submission(5, "rejected", "Acme Bank", 7),
		submission(6, "applied", "Acme", 8),
	];

	test("the constants", () => {
		expect(ASKED_WEIGHT).toBe(3);
		expect(SAME_COMPANY_WEIGHT).toBe(1.5);
	});

	test("3 for S1 and 1.5 for its company's other open submission only (rule: same company, open, once)", () => {
		const snapshot = snapshotOf({
			topics: [x],
			submissions: [submission(1, "interviewing", "Acme Bank", 7), ...base],
			debriefs: [debrief(1, [[x.row.id, "shaky"]])],
		});
		expect(askedDemand(snapshot, x)).toBe(4.5);
		// Two debriefs of S1 tagging X still add S4 once.
		const twice = snapshotOf({
			topics: [x],
			submissions: [submission(1, "interviewing", "Acme Bank", 7), ...base],
			debriefs: [
				debrief(1, [[x.row.id, "shaky"]]),
				debrief(1, [[x.row.id, "blanked"]], { heldOn: "2026-11-28" }),
			],
		});
		expect(askedDemand(twice, x)).toBe(4.5);
		// Raw demand: S1's stage weight (3) + 4.5 = 7.5; Y has S1 only (3).
		const y = topicOf("topic-y", { demand: [1] });
		const scored = snapshotOf({
			topics: [x, y],
			submissions: [submission(1, "interviewing", "Acme Bank", 7), ...base],
			debriefs: [debrief(1, [[x.row.id, "shaky"]])],
		});
		expect(scoreOf(scored, "topic-x")?.demand).toBe(1);
		expect(scoreOf(scored, "topic-y")?.demand).toBeCloseTo(3 / 7.5, 12);
	});

	test("a closed S1 adds nothing (rule: only while open)", () => {
		const snapshot = snapshotOf({
			topics: [x],
			submissions: [submission(1, "rejected", "Acme Bank", 7), ...base],
			debriefs: [debrief(1, [[x.row.id, "blanked"]])],
		});
		expect(askedDemand(snapshot, x)).toBe(0);
	});

	test("a submission with no company adds no same-company weight", () => {
		const snapshot = snapshotOf({
			topics: [x],
			submissions: [
				submission(1, "interviewing", "Acme Bank", null),
				submission(2, "applied", "Acme Bank", null),
			],
			debriefs: [debrief(1, [[x.row.id, "blanked"]])],
		});
		expect(askedDemand(snapshot, x)).toBe(3);
	});
});

describe("the gap floor", () => {
	test("the constants", () => {
		expect(GAP_FLOOR).toEqual({ blanked: 0.8, shaky: 0.5 });
		expect(CV_FACTOR).toBe(0.8);
	});

	test("shaky floors at 0.5, nailed gives no floor, the strongest of several wins (rule: GAP_FLOOR)", () => {
		const t = topicOf("topic-f", { mastery: 0.9 });
		const gap = (debriefs: ReturnType<typeof debrief>[]) =>
			gapOf(snapshotOf({ topics: [t], debriefs }), t);
		expect(gap([])).toBeCloseTo(0.1, 12);
		expect(gap([debrief(1, [[t.row.id, "shaky"]])])).toBe(0.5);
		expect(gap([debrief(1, [[t.row.id, "nailed"]])])).toBeCloseTo(0.1, 12);
		expect(
			gap([
				debrief(1, [[t.row.id, "shaky"]]),
				debrief(2, [[t.row.id, "blanked"]]),
				debrief(3, [[t.row.id, "nailed"]]),
			]),
		).toBe(0.8);
		// A question untagged or of another topic gives no floor.
		expect(gap([debrief(1, [[null, "blanked"]])])).toBeCloseTo(0.1, 12);
		// The floor never lowers a larger gap.
		const weak = topicOf("topic-w", { mastery: 0.05 });
		expect(
			gapOf(
				snapshotOf({
					topics: [weak],
					debriefs: [debrief(1, [[weak.row.id, "shaky"]])],
				}),
				weak,
			),
		).toBeCloseTo(0.95, 12);
	});

	test("an old blanked debrief studied since gives way to a newer shaky one", () => {
		const t = topicOf("topic-g", {
			mastery: 0.9,
			lastStudiedAt: new Date("2026-11-25T12:00:00Z"),
		});
		const old = debrief(1, [[t.row.id, "blanked"]], {
			heldOn: "2026-11-20",
			createdAt: new Date("2026-11-20T22:00:00Z"),
		});
		const newer = debrief(1, [[t.row.id, "shaky"]], {
			heldOn: "2026-12-01",
			createdAt: new Date("2026-12-01T22:00:00Z"),
		});
		expect(gapOf(snapshotOf({ topics: [t], debriefs: [old, newer] }), t)).toBe(
			0.5,
		);
	});

	test("studiedSince: the day of the round before recording is not since; at or after recording is (rule: min(createdAt, next local day))", () => {
		const round = {
			heldOn: "2026-12-02",
			createdAt: new Date("2026-12-02T15:00:00Z"),
		};
		expect(studiedSince(null, round, TZ)).toBe(false);
		expect(studiedSince(new Date("2026-12-02T14:59:59Z"), round, TZ)).toBe(
			false,
		);
		expect(studiedSince(new Date("2026-12-02T15:00:00Z"), round, TZ)).toBe(
			true,
		);
		// Recorded two days late: the start of the next local day (Dec 3, 03:00Z) counts.
		const late = {
			heldOn: "2026-12-02",
			createdAt: new Date("2026-12-04T15:00:00Z"),
		};
		expect(studiedSince(new Date("2026-12-03T02:59:59Z"), late, TZ)).toBe(
			false,
		);
		expect(studiedSince(new Date("2026-12-03T03:00:00Z"), late, TZ)).toBe(true);
	});
});

describe("cvFactor", () => {
	const line = cvLine(1, { title: "Platform lead", text: "Cut costs by 37%" });
	const factor = (
		quote: string,
		lines = [line],
		options: { mastery?: number } = {},
	) => {
		const t = topicOf("topic-cv", {
			mastery: options.mastery ?? 0.5,
			cv: [{ cvItemId: 1, quote }],
		});
		const snapshot = snapshotOf({ topics: [t], cvLines: lines });
		return { cv: cvFactorOf(snapshot, t), gap: gapOf(snapshot, t), t };
	};

	test("0.8 while an entry holds: the user's item, the quote in its text or title, whitespace collapsed (rule: evidenceHolds)", () => {
		expect(factor("Cut  costs\nby").cv).toBe(0.8);
		expect(factor("Platform lead").cv).toBe(0.8);
		expect(factor("Cut costs by 37%").gap).toBeCloseTo(0.4, 12);
	});

	test("1 when the item is gone, is Claude's, or the text changed", () => {
		expect(factor("Cut costs", []).cv).toBe(1);
		expect(factor("Cut costs", [{ ...line, contentBy: "claude" }]).cv).toBe(1);
		expect(
			factor("Cut costs by 37%", [{ ...line, text: "Cut costs by 40%" }]).cv,
		).toBe(1);
		expect(factor("Cut costs", []).gap).toBe(0.5);
	});

	test("gap = max(floor, (1 − mastery) × cvFactor)", () => {
		const t = topicOf("topic-cvf", {
			mastery: 0.5,
			cv: [{ cvItemId: 1, quote: "Cut costs" }],
		});
		const gap = (outcome: "shaky" | "nailed" | "blanked") =>
			gapOf(
				snapshotOf({
					topics: [t],
					cvLines: [line],
					debriefs: [debrief(1, [[t.row.id, outcome]])],
				}),
				t,
			);
		expect(gap("nailed")).toBeCloseTo(0.4, 12);
		expect(gap("shaky")).toBe(0.5);
		expect(gap("blanked")).toBe(0.8);
		expect(
			scoreTopics(snapshotOf({ topics: [t], cvLines: [line] }))[0],
		).toMatchObject({ cvFactor: 0.8 });
	});
});

describe("the debrief chip", () => {
	const T = "k8s-networking";
	const topic = topicOf(T, { demand: [1] });
	const other = topicOf("sql-indexes");
	const d = debrief(
		1,
		[
			[topic.row.id, "shaky"],
			[topic.row.id, "blanked"],
			[other.row.id, "nailed"],
		],
		{
			heldOn: "2026-12-01",
			kind: "technical",
			topics: new Map([
				[topic.row.id, T],
				[other.row.id, "sql-indexes"],
			]),
		},
	);
	const evidence = (debriefs: Evidence["debriefs"]): Evidence => ({
		topic: topic.row,
		cited: new Set([PRIMARY.id]),
		sources: new Map([[PRIMARY.id, PRIMARY]]),
		mastery: 0.5,
		tracked: new Map([[1, submission(1, "interviewing", "Acme Bank", 7)]]),
		interviews: new Map(),
		debriefs,
		activeCount: 4,
		now: NOW,
		timeZone: TZ,
	});

	test("the worst outcome of that topic's questions in that debrief (rule: debriefText)", () => {
		expect(
			chipFor(
				{ kind: "debrief", ref: `debrief:${d.id}/topic:${T}` },
				evidence(new Map([[d.id, d]])),
			),
		).toEqual({
			kind: "debrief",
			text: "asked in your Acme Bank technical round on 1 Dec · blanked",
		});
		expect(
			chipFor(
				{ kind: "debrief", ref: `debrief:${d.id}/topic:sql-indexes` },
				evidence(new Map([[d.id, d]])),
			)?.text,
		).toBe("asked in your Acme Bank technical round on 1 Dec · nailed");
	});

	test("null when the debrief is not in evidence or has no question of that topic (rule: resolves)", () => {
		expect(
			chipFor(
				{ kind: "debrief", ref: `debrief:${d.id}/topic:${T}` },
				evidence(new Map()),
			),
		).toBeNull();
		expect(
			chipFor(
				{ kind: "debrief", ref: `debrief:${d.id}/topic:redis-caching` },
				evidence(new Map([[d.id, d]])),
			),
		).toBeNull();
	});

	test("shortDay", () => {
		expect(shortDay("2026-12-04")).toBe("4 Dec");
		expect(shortDay("2027-01-31")).toBe("31 Jan");
	});
});

describe("suggestTopics", () => {
	const topics = [
		{ slug: "k8s-scheduler", title: "Kubernetes scheduler", quotes: [] },
		{ slug: "pod-quotas", title: "Resource quotas", quotes: ["scheduler"] },
		{
			slug: "pod-lifecycle",
			title: "Pods lifecycle",
			quotes: ["placing pods"],
		},
		{ slug: "what-is-this", title: "The how and the why", quotes: [] },
		{ slug: "query-plans", title: "Explain plans", quotes: [] },
		{ slug: "node-affinity", title: "Node affinity", quotes: ["pods"] },
		{ slug: "taints", title: "Taints and tolerations", quotes: ["pods"] },
	];
	const question = "Explain how the scheduler places pods: what is this?";

	test("deterministic and independent of the topic list's order", () => {
		const first = suggestTopics(question, topics);
		expect(suggestTopics(question, topics)).toEqual(first);
		expect(suggestTopics(question, [...topics].reverse())).toEqual(first);
	});

	test("at most 3; a slug or title word weighs 2, a quote-only word 1; no match is left out (rule: strong vs weak words)", () => {
		const out = suggestTopics(question, topics);
		expect(out).toHaveLength(3);
		// k8s-scheduler: scheduler in the title (2). pod-lifecycle: pods in
		// the title (2). Then the quote-only matches (1): node-affinity,
		// pod-quotas and taints, by slug ("pod" in a slug is not "pods").
		expect(out.map((s) => s.slug)).toEqual([
			"k8s-scheduler",
			"pod-lifecycle",
			"node-affinity",
		]);
		expect(out[0]?.matched).toEqual(["scheduler"]);
		// The quote-only match ranks below the title match, against slug order.
		const pair = suggestTopics("scheduler", [
			{ slug: "a-quotas", title: "Quotas", quotes: ["scheduler"] },
			{ slug: "z-scheduler", title: "Scheduler", quotes: [] },
		]);
		expect(pair.map((s) => s.slug)).toEqual(["z-scheduler", "a-quotas"]);
	});

	test("stop words never match; a topic with no match is left out", () => {
		expect(suggestTopics("what is this? how and why", topics)).toEqual([]);
		expect(
			suggestTopics("explain the plan", topics).map((s) => s.slug),
		).toEqual([]);
		expect(
			suggestTopics("explain query plans", topics).map((s) => s.slug),
		).toEqual(["query-plans"]);
	});
});

describe("debriefDue", () => {
	test("a past round of an open application with no debrief since is listed; a debrief that day, a closed one or a future round is not (rule: debriefDue)", () => {
		const snapshot = snapshotOf({
			topics: [],
			submissions: [
				submission(1, "interviewing", "Acme Bank"),
				submission(2, "interviewing", "Acme"),
				submission(3, "rejected", "Globex"),
				submission(4, "interviewing", "Initech"),
				submission(5, "interviewing", "Umbrella"),
			],
			interviews: [
				interview(1, daysFromNow(-1), { kind: "technical" }),
				// Held Nov 30 local; a debrief that day removes it.
				interview(2, new Date("2026-11-30T20:00:00Z")),
				interview(3, daysFromNow(-1)),
				interview(4, daysFromNow(1)),
				// A debrief held before the round's day does not count.
				interview(5, new Date("2026-11-30T20:00:00Z")),
			],
			debriefs: [
				debrief(2, [[null, "shaky"]], { heldOn: "2026-11-30" }),
				debrief(5, [[null, "shaky"]], { heldOn: "2026-11-29" }),
			],
		});
		expect(debriefDue(snapshot)).toEqual([
			{
				submissionId: 5,
				title: "SRE",
				companyName: "Umbrella",
				kind: null,
				at: new Date("2026-11-30T20:00:00Z"),
			},
			{
				submissionId: 1,
				title: "SRE",
				companyName: "Acme Bank",
				kind: "technical",
				at: daysFromNow(-1),
			},
		]);
	});
});
