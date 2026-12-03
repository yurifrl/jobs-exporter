// Score = demand × gap × urgency, 0 to 3 (see "Score" in
// docs/designs/study-st2.md): how much the applications in play ask for a
// topic, how little of it Yuri knows, and how close its nearest interview is.
import type { InterviewRow } from "./demand.ts";
import type { Snapshot, SnapshotTopic } from "./snapshot.ts";
import type { Stage } from "./tables.ts";
import { isClosed, type TrackedSubmission } from "./tracker.ts";

/** How much a submission at each stage counts toward demand. */
export const STAGE_WEIGHT: Record<Stage, number> = {
	interviewing: 3,
	offer: 3,
	screening: 2,
	applied: 1.5,
	saved: 1,
	rejected: 0,
	withdrawn: 0,
};

/** Urgency rises over the 14 days before an interview. */
export const URGENCY_DAYS = 14;

const DAY_MS = 86_400_000;

export type TopicScore = {
	slug: string;
	demand: number;
	gap: number;
	urgency: number;
	score: number;
	mastery: number | null;
	/** Demand submissions still in play (the N of "N of M"). */
	inPlay: number;
	/** The nearest future interview of a submission in the topic's demand that is still in play. */
	interview: InterviewRow | null;
};

/** The distinct submissions of a topic's demand that the tracker still knows. */
export function demandSubmissions(
	topic: SnapshotTopic,
	submissions: Map<number, TrackedSubmission>,
): TrackedSubmission[] {
	const ids = [...new Set(topic.row.demand.map((d) => d.submissionId))];
	return ids.flatMap((id) => {
		const s = submissions.get(id);
		return s ? [s] : [];
	});
}

/** Σ weight(current stage) over the topic's demand; deleted submissions are skipped. */
export function rawDemand(
	topic: SnapshotTopic,
	submissions: Map<number, TrackedSubmission>,
): number {
	return demandSubmissions(topic, submissions).reduce(
		(sum, s) => sum + STAGE_WEIGHT[s.stage],
		0,
	);
}

/** 1 + 2 × (1 − d/14) for an interview d days away (d ≤ 14), else 1. */
export function urgencyOf(at: Date | null, now: Date): number {
	if (!at) return 1;
	const d = (at.getTime() - now.getTime()) / DAY_MS;
	if (d < 0 || d > URGENCY_DAYS) return 1;
	return 1 + 2 * (1 - d / URGENCY_DAYS);
}

/** The nearest interview at or after now of these submissions. */
export function nearestInterview(
	interviews: readonly InterviewRow[],
	submissionIds: ReadonlySet<number>,
	now: Date,
): InterviewRow | null {
	let best: InterviewRow | null = null;
	for (const i of interviews) {
		if (!submissionIds.has(i.submissionId) || i.at.getTime() < now.getTime())
			continue;
		if (
			!best ||
			i.at.getTime() < best.at.getTime() ||
			(i.at.getTime() === best.at.getTime() &&
				i.submissionId < best.submissionId)
		) {
			best = i;
		}
	}
	return best;
}

/** Every topic's score, highest first; ties by gap (higher first), then slug. */
export function scoreTopics(snapshot: Snapshot): TopicScore[] {
	const raws = snapshot.topics.map((t) => rawDemand(t, snapshot.submissions));
	const anyDemand = snapshot.topics.some((t) => t.row.demand.length > 0);
	const top = Math.max(0, ...raws);
	const scores = snapshot.topics.map((topic, i): TopicScore => {
		const demand = !anyDemand ? 1 : top > 0 ? (raws[i] as number) / top : 0;
		const gap = 1 - (topic.mastery ?? 0);
		const inDemand = demandSubmissions(topic, snapshot.submissions);
		const open = inDemand.filter((s) => !isClosed(s.stage));
		const interview = nearestInterview(
			snapshot.interviews,
			new Set(open.map((s) => s.id)),
			snapshot.now,
		);
		const urgency = urgencyOf(interview?.at ?? null, snapshot.now);
		return {
			slug: topic.row.slug,
			demand,
			gap,
			urgency,
			score: demand * gap * urgency,
			mastery: topic.mastery,
			inPlay: open.length,
			interview,
		};
	});
	return scores.sort(
		(a, b) =>
			b.score - a.score || b.gap - a.gap || a.slug.localeCompare(b.slug),
	);
}
