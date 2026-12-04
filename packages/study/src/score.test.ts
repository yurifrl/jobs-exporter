import { describe, expect, test } from "vitest";
import { rawDemand, STAGE_WEIGHT, scoreTopics, urgencyOf } from "./score.ts";
import {
	daysFromNow,
	interview,
	NOW,
	snapshotOf,
	submission,
	topicOf,
} from "./testsnapshot.ts";

describe("score", () => {
	test("stage weights", () => {
		expect(STAGE_WEIGHT).toEqual({
			interviewing: 3,
			offer: 3,
			screening: 2,
			applied: 1.5,
			saved: 1,
			rejected: 0,
			withdrawn: 0,
		});
		const subs = new Map(
			[
				submission(1, "interviewing"),
				submission(2, "applied"),
				submission(3, "rejected"),
			].map((s) => [s.id, s]),
		);
		// Submission 9 was deleted: skipped. A submission listed twice counts once.
		expect(rawDemand(topicOf("t-raw", { demand: [1, 2, 3, 9, 1] }), subs)).toBe(
			4.5,
		);
	});

	test("demand is normalized by the highest raw demand; a topic with no entries has 0", () => {
		const snapshot = snapshotOf({
			topics: [
				topicOf("aaa", { demand: [1] }),
				topicOf("bbb", { demand: [1, 2] }),
				topicOf("ccc"),
			],
			submissions: [submission(1, "interviewing"), submission(2, "saved")],
		});
		const scores = scoreTopics(snapshot);
		expect(scores.map((s) => [s.slug, s.demand])).toEqual([
			["bbb", 1],
			["aaa", 0.75],
			["ccc", 0],
		]);
		expect(scores[0]?.inPlay).toBe(2);
	});

	test("with no demand anywhere, demand is 1 for every topic and mastery orders them", () => {
		const snapshot = snapshotOf({
			topics: [
				topicOf("strong", { mastery: 0.9 }),
				topicOf("weak", { mastery: 0.2 }),
				topicOf("unknown"),
			],
		});
		expect(scoreTopics(snapshot).map((s) => [s.slug, s.demand, s.gap])).toEqual(
			[
				["unknown", 1, 1],
				["weak", 1, 0.8],
				["strong", 1, expect.closeTo(0.1, 10)],
			],
		);
	});

	test("urgency at d = 0, 3, 14 and 15 days", () => {
		expect(urgencyOf(NOW, NOW)).toBe(3);
		expect(urgencyOf(daysFromNow(3), NOW)).toBeCloseTo(1 + 2 * (11 / 14), 12);
		expect(urgencyOf(daysFromNow(14), NOW)).toBe(1);
		expect(urgencyOf(daysFromNow(15), NOW)).toBe(1);
		expect(urgencyOf(daysFromNow(-1), NOW)).toBe(1);
		expect(urgencyOf(null, NOW)).toBe(1);
	});

	test("the nearest interview of a topic's demand sets its urgency; ties go by gap, then slug", () => {
		const snapshot = snapshotOf({
			topics: [
				topicOf("bbb", { demand: [1] }),
				topicOf("aaa", { demand: [1] }),
				topicOf("ccc", { demand: [2] }),
			],
			submissions: [submission(1, "screening"), submission(2, "screening")],
			interviews: [interview(2, daysFromNow(0))],
		});
		const scores = scoreTopics(snapshot);
		expect(scores.map((s) => s.slug)).toEqual(["ccc", "aaa", "bbb"]);
		expect(scores[0]).toMatchObject({ urgency: 3, score: 3 });
	});
});
