// Progress per topic: mastery, card counts, the checks whose latest answer
// was wrong (a playlist's stops and per-clip checks too, with their item),
// and when the topic was last studied (`study.progress`).
import { attemptKey } from "@exporter/blocks";
import { isNew } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import { dueCards } from "./session.ts";
import type { Snapshot } from "./snapshot.ts";

export type TopicProgress = {
	slug: string;
	mastery: number | null;
	cards: { live: number; new: number; due: number; lapses: number };
	failedChecks: {
		block: string;
		/** The stop or check key inside a playlist. */
		item?: string;
		/** The check's kind: choice, numeric, order, sql, manifest or shell. */
		kind: string;
		prompt: string;
		lastAt: Date;
	}[];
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
						kind: block.props.kind,
						prompt: block.props.prompt,
						lastAt: last.at,
					});
				}
				if (block.type === "Playlist" && block.props.mode !== "plain") {
					const checks =
						block.props.mode === "stops"
							? block.props.stops
							: block.props.items.flatMap((i) => i.checks);
					for (const check of checks) {
						const result = t.latest.get(attemptKey(key, check.key));
						if (result?.correct === false)
							failedChecks.push({
								block: key,
								item: check.key,
								kind: check.kind,
								prompt: check.prompt,
								lastAt: result.at,
							});
					}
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
