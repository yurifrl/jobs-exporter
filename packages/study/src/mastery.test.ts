import { Rating } from "ts-fsrs";
import { describe, expect, test } from "vitest";
import {
	emptyCard,
	fromCard,
	retrievability,
	scheduler,
	toCard,
} from "./fsrs.ts";
import {
	type BlockResult,
	masteryOf,
	pageResults,
	topicMastery,
} from "./mastery.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	useDatabase,
} from "./testdb.ts";
import { pageOf } from "./testsnapshot.ts";

const NOW = new Date("2026-12-02T12:00:00Z");
const LATER = new Date("2026-12-09T12:00:00Z");

/** A card graded `rating` at NOW. */
function reviewed(rating: Rating.Again | Rating.Good | Rating.Easy) {
	return fromCard(scheduler.next(toCard(emptyCard(NOW)), NOW, rating).card);
}

describe("masteryOf", () => {
	test("is null with no evidence: only new cards and untried checks", () => {
		expect(
			masteryOf([emptyCard(NOW), emptyCard(NOW)], [null, null], [], LATER),
		).toBeNull();
		expect(masteryOf([], [], [], LATER)).toBeNull();
	});

	test("sums retrievability and right checks over cards plus checks", () => {
		const good = reviewed(Rating.Good);
		const easy = reviewed(Rating.Easy);
		const fresh = emptyCard(NOW);
		const expected =
			(retrievability(good, LATER) +
				retrievability(easy, LATER) +
				0 +
				1 +
				0 +
				0) /
			6;
		expect(
			masteryOf([good, easy, fresh], [true, false, null], [], LATER),
		).toBeCloseTo(expected, 12);
		expect(retrievability(fresh, LATER)).toBe(0);
		// Checks alone count as evidence.
		expect(masteryOf([fresh], [true], [], LATER)).toBe(0.5);
	});

	test("a drill adds its latest run's score over max, and is evidence once run", () => {
		// A drill at 3 of 4 with no other evidence.
		expect(masteryOf([], [], [0.75], LATER)).toBe(0.75);
		// A drill with no run adds 0 to the sum and 1 to the count.
		expect(masteryOf([], [false], [null], LATER)).toBe(0);
		// Drills with no run alone are no evidence.
		expect(masteryOf([], [], [null, null], LATER)).toBeNull();
		expect(masteryOf([emptyCard(NOW)], [true], [0.5, null], LATER)).toBe(
			1.5 / 4,
		);
	});
});

describe("pageResults", () => {
	test("checks by block, drills by score; clips, diagrams and parts of blocks do not count", () => {
		const document = pageOf("topic-a", [
			{ check: "choice", key: "c1" },
			{ drill: [], key: "d1" },
			{ clip: 2, key: "v1" },
			{ check: "order", key: "c2" },
			{ drill: [], key: "d2" },
		]);
		const at = NOW;
		const latest = new Map<string, BlockResult>([
			["c1", { correct: true, at }],
			["v1", { correct: null, at }],
			["d1", { correct: false, at, score: { score: 3, max: 4 } }],
			["c2#part", { correct: true, at }],
		]);
		expect(pageResults(document, latest)).toEqual({
			checks: [true, null],
			drills: [0.75, null],
		});
	});
});

describe.skipIf(!databaseUrl)("topicMastery (Postgres)", () => {
	const state = useDatabase();

	test("null before any study, then from the cards and the latest attempt of each check", async () => {
		const tracker = fakeTracker();
		await seedFixtures(state.db, tracker, NOW);
		const [{ id: topicId }] =
			(await state.client`select id from study_topics where slug = 'k8s-networking'`) as unknown as [
				{ id: number },
			];
		expect(await topicMastery(state.db, topicId, NOW)).toBeNull();
		const [{ id: pageId }] =
			(await state.client`select id from study_pages`) as unknown as [
				{ id: number },
			];
		const attempt = (block: string, correct: boolean, at: Date) =>
			state.client`insert into study_attempts (page_id, page_version, block_key, topic_id, kind, answer, correct, started_by, answered_at)
				values (${pageId}, 1, ${block}, ${topicId}, 'choice', '{}'::jsonb, ${correct}, 'page', ${at.toISOString()})`;
		await attempt("dns", false, NOW);
		await attempt("dns", true, LATER);
		await attempt("mtu", false, NOW);
		// 8 live cards (all new) + 3 checks; one check right in its latest attempt.
		expect(await topicMastery(state.db, topicId, LATER)).toBeCloseTo(
			1 / 11,
			12,
		);
	});
});
