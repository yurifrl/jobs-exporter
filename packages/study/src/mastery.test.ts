import { Rating } from "ts-fsrs";
import { describe, expect, test } from "vitest";
import {
	emptyCard,
	fromCard,
	retrievability,
	scheduler,
	toCard,
} from "./fsrs.ts";
import { masteryOf, topicMastery } from "./mastery.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	useDatabase,
} from "./testdb.ts";

const NOW = new Date("2026-12-02T12:00:00Z");
const LATER = new Date("2026-12-09T12:00:00Z");

/** A card graded `rating` at NOW. */
function reviewed(rating: Rating.Again | Rating.Good | Rating.Easy) {
	return fromCard(scheduler.next(toCard(emptyCard(NOW)), NOW, rating).card);
}

describe("masteryOf", () => {
	test("is null with no evidence: only new cards and untried checks", () => {
		expect(
			masteryOf([emptyCard(NOW), emptyCard(NOW)], [null, null], LATER),
		).toBeNull();
		expect(masteryOf([], [], LATER)).toBeNull();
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
			masteryOf([good, easy, fresh], [true, false, null], LATER),
		).toBeCloseTo(expected, 12);
		expect(retrievability(fresh, LATER)).toBe(0);
		// Checks alone count as evidence.
		expect(masteryOf([fresh], [true], LATER)).toBe(0.5);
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
