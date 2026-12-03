// Mastery of a topic, in [0, 1] or null (no evidence yet), computed when read
// (Problem 5): live cards add their retrievability (a new card adds 0), and
// each check whose latest attempt was right adds 1, over the count of both.
// Clips do not count.
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "./db.ts";
import { type CardState, isNew, retrievability } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import { studyAttempts, studyCards, studyPages } from "./tables.ts";

/**
 * `checks` holds each check block's latest result: true, false, or null when
 * it was never tried.
 */
export function masteryOf(
	cards: readonly CardState[],
	checks: readonly (boolean | null)[],
	now: Date,
): number | null {
	const evidence =
		cards.some((card) => !isNew(card)) || checks.some((c) => c !== null);
	if (!evidence) return null;
	const total = cards.length + checks.length;
	const sum =
		cards.reduce((acc, card) => acc + retrievability(card, now), 0) +
		checks.filter((c) => c === true).length;
	return sum / total;
}

export type LatestAttempt = {
	pageId: number;
	blockKey: string;
	correct: boolean | null;
	answeredAt: Date;
	answer: unknown;
};

/** The newest attempt of each block of these pages. */
export async function latestAttempts(
	db: Db,
	pageIds: readonly number[],
): Promise<LatestAttempt[]> {
	if (pageIds.length === 0) return [];
	return db
		.selectDistinctOn([studyAttempts.pageId, studyAttempts.blockKey], {
			pageId: studyAttempts.pageId,
			blockKey: studyAttempts.blockKey,
			correct: studyAttempts.correct,
			answeredAt: studyAttempts.answeredAt,
			answer: studyAttempts.answer,
		})
		.from(studyAttempts)
		.where(inArray(studyAttempts.pageId, [...pageIds]))
		.orderBy(
			studyAttempts.pageId,
			studyAttempts.blockKey,
			desc(studyAttempts.answeredAt),
			desc(studyAttempts.id),
		);
}

/** The mastery of one topic, from its live cards, its page's checks and their attempts. */
export async function topicMastery(
	db: Db,
	topicId: number,
	now: Date,
): Promise<number | null> {
	const cards = await db
		.select()
		.from(studyCards)
		.where(and(eq(studyCards.topicId, topicId), isNull(studyCards.retiredAt)));
	const [page] = await db
		.select()
		.from(studyPages)
		.where(eq(studyPages.topicId, topicId));
	const checks: (boolean | null)[] = [];
	if (page) {
		const latest = await latestAttempts(db, [page.id]);
		for (const [key, block] of orderedBlocks(page.document)) {
			if (block.type !== "Check") continue;
			checks.push(latest.find((a) => a.blockKey === key)?.correct ?? null);
		}
	}
	return masteryOf(cards, checks, now);
}
