// Progress per topic: mastery, card counts, the checks whose latest answer
// was wrong, and when the topic was last studied (`study.progress`).
import { isNew } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import { dueCards } from "./session.ts";
import type { Snapshot } from "./snapshot.ts";

export type TopicProgress = {
	slug: string;
	mastery: number | null;
	cards: { live: number; new: number; due: number; lapses: number };
	failedChecks: { block: string; prompt: string; lastAt: Date }[];
	lastStudiedAt: Date | null;
};

export function progress(snapshot: Snapshot, topic?: string): TopicProgress[] {
	const due = dueCards(snapshot);
	return snapshot.topics
		.filter((t) => topic === undefined || t.row.slug === topic)
		.map((t) => {
			const failedChecks: TopicProgress["failedChecks"] = [];
			for (const [key, block] of t.page ? orderedBlocks(t.page.document) : []) {
				const last = t.latest.get(key);
				if (block.type === "Check" && last && last.correct === false) {
					failedChecks.push({
						block: key,
						prompt: block.props.prompt,
						lastAt: last.at,
					});
				}
			}
			return {
				slug: t.row.slug,
				mastery: t.mastery,
				cards: {
					live: t.cards.length,
					new: t.cards.filter(isNew).length,
					due: due.filter((c) => c.topicId === t.row.id).length,
					lapses: t.cards.reduce((sum, c) => sum + c.lapses, 0),
				},
				failedChecks,
				lastStudiedAt: t.lastStudiedAt,
			};
		});
}
