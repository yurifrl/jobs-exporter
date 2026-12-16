// Score = demand × gap × urgency, 0 to 3 (see "Score" in
// docs/designs/study-st2.md): how much the applications in play ask for a
// topic, how little of it the user knows, and how close its nearest interview is.
// ST6 adds what their debriefs say (asked weights, the gap floor) and their CV
// (`cvFactor`), all at read time from the snapshot ("4. The debrief" and "6.
// Questions from the CV" in docs/designs/study-st6.md).
import { addDays, startOfDay } from "./day.ts";
import type { Debrief } from "./debriefs.ts";
import { evidenceHolds, type InterviewRow } from "./demand.ts";
import type { Snapshot, SnapshotTopic } from "./snapshot.ts";
import type { Outcome, Stage } from "./tables.ts";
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

/** Raw demand a topic gains from each open submission whose debrief tagged it. */
export const ASKED_WEIGHT = 3;
/** Raw demand it gains from each other open submission of that company. */
export const SAME_COMPANY_WEIGHT = 1.5;
/** The least gap of a topic blanked or shaky in a debrief, until studied since. */
export const GAP_FLOOR: Partial<Record<Outcome, number>> = {
	blanked: 0.8,
	shaky: 0.5,
};
/** The gap's factor when the CV shows the topic. */
export const CV_FACTOR = 0.8;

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
	/** Demand submissions still in play (the N of "N of M"); a debrief's counts too. */
	inPlay: number;
	/** The worst outcome of the topic in any debrief; null when never asked. */
	asked: Outcome | null;
	/** 0.8 when a CV item still shows the topic, else 1. */
	cvFactor: number;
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

/** Worst first: blanked, shaky, nailed. */
const WORST: Outcome[] = ["blanked", "shaky", "nailed"];
export function worstOutcome(outcomes: readonly Outcome[]): Outcome | null {
	return WORST.find((o) => outcomes.includes(o)) ?? null;
}

/** The debriefs with a question tagged with the topic, each with its worst outcome there. */
export function debriefsOf(
	snapshot: Pick<Snapshot, "debriefs">,
	topicId: number,
): { debrief: Debrief; outcome: Outcome }[] {
	return snapshot.debriefs.flatMap((debrief) => {
		const outcome = worstOutcome(
			debrief.questions
				.filter((q) => q.topicId === topicId)
				.map((q) => q.outcome),
		);
		return outcome ? [{ debrief, outcome }] : [];
	});
}

/**
 * The submissions that ask for a topic: its demand, and those whose debrief
 * tagged it (a debrief counts as demand from its submission).
 */
export function topicSubmissions(
	snapshot: Pick<Snapshot, "debriefs" | "submissions">,
	topic: SnapshotTopic,
): TrackedSubmission[] {
	const ids = new Set([
		...topic.row.demand.map((d) => d.submissionId),
		...debriefsOf(snapshot, topic.row.id).map((d) => d.debrief.submissionId),
	]);
	return [...ids].flatMap((id) => {
		const s = snapshot.submissions.get(id);
		return s ? [s] : [];
	});
}

/**
 * What debriefs add to a topic's raw demand: 3 for each open submission
 * whose debrief tagged it, and 1.5 for each other open submission of the
 * same company (its remaining rounds and other roles).
 */
export function askedDemand(
	snapshot: Pick<Snapshot, "debriefs" | "submissions">,
	topic: SnapshotTopic,
): number {
	const asked = new Set(
		debriefsOf(snapshot, topic.row.id)
			.map((d) => snapshot.submissions.get(d.debrief.submissionId))
			.filter(
				(s): s is TrackedSubmission => s !== undefined && !isClosed(s.stage),
			)
			.map((s) => s.id),
	);
	const companies = new Set(
		[...asked].flatMap((id) => {
			const companyId = snapshot.submissions.get(id)?.companyId;
			return companyId == null ? [] : [companyId];
		}),
	);
	let others = 0;
	for (const s of snapshot.submissions.values())
		if (
			!asked.has(s.id) &&
			!isClosed(s.stage) &&
			s.companyId !== null &&
			companies.has(s.companyId)
		)
			others += 1;
	return asked.size * ASKED_WEIGHT + others * SAME_COMPANY_WEIGHT;
}

/**
 * Whether the user studied a topic since a debrief: a review or answer after they
 * recorded it, or on a day after the round.
 */
export function studiedSince(
	lastStudiedAt: Date | null,
	debrief: Pick<Debrief, "heldOn" | "createdAt">,
	timeZone: string,
): boolean {
	if (!lastStudiedAt) return false;
	const nextDay = startOfDay(addDays(debrief.heldOn, 1), timeZone);
	const since = Math.min(debrief.createdAt.getTime(), nextDay.getTime());
	return lastStudiedAt.getTime() >= since;
}

/** 0.8 when at least one of the topic's CV evidence entries still holds, else 1. */
export function cvFactorOf(
	snapshot: Pick<Snapshot, "cvLines">,
	topic: SnapshotTopic,
): number {
	return topic.row.cvEvidence.some((e) =>
		evidenceHolds(e, snapshot.cvLines.get(e.cvItemId)),
	)
		? CV_FACTOR
		: 1;
}

/**
 * (1 − mastery) × cvFactor, but at least 0.8 (blanked) or 0.5 (shaky) while
 * a debrief says so and the topic was not studied since. Mastery itself
 * stays from cards and checks only (L26).
 */
export function gapOf(snapshot: Snapshot, topic: SnapshotTopic): number {
	const base = (1 - (topic.mastery ?? 0)) * cvFactorOf(snapshot, topic);
	let floor = 0;
	for (const { debrief, outcome } of debriefsOf(snapshot, topic.row.id)) {
		if (studiedSince(topic.lastStudiedAt, debrief, snapshot.timeZone)) continue;
		floor = Math.max(floor, GAP_FLOOR[outcome] ?? 0);
	}
	return Math.max(floor, base);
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
	const raws = snapshot.topics.map(
		(t) =>
			topicSubmissions(snapshot, t).reduce(
				(sum, s) => sum + STAGE_WEIGHT[s.stage],
				0,
			) + askedDemand(snapshot, t),
	);
	const anyDemand = snapshot.topics.some(
		(t) => t.row.demand.length > 0 || debriefsOf(snapshot, t.row.id).length > 0,
	);
	const top = Math.max(0, ...raws);
	const scores = snapshot.topics.map((topic, i): TopicScore => {
		const demand = !anyDemand ? 1 : top > 0 ? (raws[i] as number) / top : 0;
		const gap = gapOf(snapshot, topic);
		const inDemand = topicSubmissions(snapshot, topic);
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
			asked: worstOutcome(
				debriefsOf(snapshot, topic.row.id).map((d) => d.outcome),
			),
			cvFactor: cvFactorOf(snapshot, topic),
			interview,
		};
	});
	return scores.sort(
		(a, b) =>
			b.score - a.score || b.gap - a.gap || a.slug.localeCompare(b.slug),
	);
}
