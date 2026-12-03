// Mastery of a topic, in [0, 1] or null (no evidence yet), computed when read
// (Problem 5): live cards add their retrievability (a new card adds 0), each
// check whose latest attempt was right adds 1 (a playlist's stops and
// per-clip checks too), and each drill its latest run's score / max (ST4),
// over the count of all three. Clips, plain playlists, diagrams and reading
// checks do not count: a reading stands on a talk, not a primary source.
import { attemptKey, type DrillVerdict } from "@exporter/blocks";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "./db.ts";
import { type CardState, isNew, retrievability } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import { studyAttempts, studyCards, studyPages } from "./tables.ts";

/**
 * `checks` holds each check's latest result: true, false, or null when it
 * was never tried. `drills` holds each drill's latest run as score / max, or
 * null when it was never run (it adds 0, and is not evidence).
 */
export function masteryOf(
	cards: readonly CardState[],
	checks: readonly (boolean | null)[],
	drills: readonly (number | null)[],
	now: Date,
): number | null {
	const evidence =
		cards.some((card) => !isNew(card)) ||
		checks.some((c) => c !== null) ||
		drills.some((d) => d !== null);
	if (!evidence) return null;
	const total = cards.length + checks.length + drills.length;
	const sum =
		cards.reduce((acc, card) => acc + retrievability(card, now), 0) +
		checks.filter((c) => c === true).length +
		drills.reduce<number>((acc, d) => acc + (d ?? 0), 0);
	return sum / total;
}

/** The newest result of a block or of a part of one. */
export type BlockResult = {
	correct: boolean | null;
	at: Date;
	/** A drill run's score. */
	score?: { score: number; max: number };
	/** A clip's or plain item's latest tick. */
	watched?: boolean;
};

/** Each check's and each drill's latest result, in page order, from results keyed by `attemptKey`. */
export function pageResults(
	document: unknown,
	latest: ReadonlyMap<string, BlockResult>,
): { checks: (boolean | null)[]; drills: (number | null)[] } {
	const checks: (boolean | null)[] = [];
	const drills: (number | null)[] = [];
	for (const [key, block] of orderedBlocks(document)) {
		if (block.type === "Check") checks.push(latest.get(key)?.correct ?? null);
		if (block.type === "Playlist") {
			const p = block.props;
			const keys =
				p.mode === "stops"
					? p.stops.map((s) => s.key)
					: p.mode === "per-clip"
						? p.items.flatMap((i) => i.checks.map((c) => c.key))
						: [];
			for (const item of keys)
				checks.push(latest.get(attemptKey(key, item))?.correct ?? null);
		}
		if (block.type === "Drill") {
			const score = latest.get(key)?.score;
			drills.push(score && score.max > 0 ? score.score / score.max : null);
		}
	}
	return { checks, drills };
}

export type LatestAttempt = {
	pageId: number;
	blockKey: string;
	item: string;
	correct: boolean | null;
	answeredAt: Date;
	answer: unknown;
	/** A drill run's score, from its verdict. */
	score?: { score: number; max: number };
	/** A clip answer's tick. */
	watched?: boolean;
};

/** The newest attempt of each block, and of each part of a block, of these pages. */
export async function latestAttempts(
	db: Db,
	pageIds: readonly number[],
): Promise<LatestAttempt[]> {
	if (pageIds.length === 0) return [];
	const rows = await db
		.selectDistinctOn(
			[studyAttempts.pageId, studyAttempts.blockKey, studyAttempts.item],
			{
				pageId: studyAttempts.pageId,
				blockKey: studyAttempts.blockKey,
				item: studyAttempts.item,
				kind: studyAttempts.kind,
				correct: studyAttempts.correct,
				answeredAt: studyAttempts.answeredAt,
				answer: studyAttempts.answer,
				detail: studyAttempts.detail,
			},
		)
		.from(studyAttempts)
		.where(inArray(studyAttempts.pageId, [...pageIds]))
		.orderBy(
			studyAttempts.pageId,
			studyAttempts.blockKey,
			studyAttempts.item,
			desc(studyAttempts.answeredAt),
			desc(studyAttempts.id),
		);
	return rows.map(({ kind, detail, ...row }) => {
		const verdict = detail as DrillVerdict | null;
		if (kind === "drill" && verdict)
			return { ...row, score: { score: verdict.score, max: verdict.max } };
		if (kind === "clip")
			return {
				...row,
				watched: (row.answer as { watched?: unknown } | null)?.watched === true,
			};
		return row;
	});
}

/** Latest attempts of one page, keyed by `attemptKey`. */
export function resultsOf(
	latest: readonly LatestAttempt[],
	pageId: number,
): Map<string, BlockResult> {
	const results = new Map<string, BlockResult>();
	for (const a of latest) {
		if (a.pageId !== pageId) continue;
		results.set(attemptKey(a.blockKey, a.item), {
			correct: a.correct,
			at: a.answeredAt,
			...(a.score ? { score: a.score } : {}),
			...(a.watched === undefined ? {} : { watched: a.watched }),
		});
	}
	return results;
}

/** The mastery of one topic, from its live cards, its page's checks and drills, and their attempts. */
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
	const { checks, drills } = page
		? pageResults(
				page.document,
				resultsOf(await latestAttempts(db, [page.id]), page.id),
			)
		: { checks: [], drills: [] };
	return masteryOf(cards, checks, drills, now);
}
