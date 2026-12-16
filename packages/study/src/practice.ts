// Practising a story ("tell it in two minutes") or a probe ("answer as you
// would in the interview") (ST6): the user ticks what they covered and grades the
// telling themself. Only the page and the CLI record it; an AI caller is
// answered and nothing is stored. Also the stories picked for an interview
// and the practice schedule. See "5. The story bank" and "7. Mock interview"
// in docs/designs/study-st6.md.
import { type PageProblem, problem } from "@exporter/blocks";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "./db.ts";
import type { StoryBank } from "./ports.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import {
	ATTENDED,
	type Outcome,
	type StartedBy,
	studyInterviewStories,
	studyInterviews,
	studyPractice,
	studyProbes,
} from "./tables.ts";

/** The parts of a story the user ticks: situation, task, action, result. */
export const STAR_PARTS = 4;
/** At most this many stories picked per interview. */
export const PICKS_MAX = 3;

const DAY_MS = 86_400_000;
/** Days after which a practised item comes back, by its last outcome. */
export const PRACTICE_AGAIN_DAYS: Record<Outcome, number> = {
	blanked: 2,
	shaky: 5,
	nailed: 21,
};

export type LastPractice = { outcome: Outcome; at: Date };

/** Whether a story or probe is offered: never practised, or its last outcome is old enough. */
export function practiceDue(last: LastPractice | null, now: Date): boolean {
	if (!last) return true;
	return (
		now.getTime() - last.at.getTime() >=
		PRACTICE_AGAIN_DAYS[last.outcome] * DAY_MS
	);
}

/** The key of an item's practice: `story:<id>` or `probe:<id>`. */
export const practiceKey = (kind: "story" | "probe", id: number) =>
	`${kind}:${id}`;

/** The newest practice of each story and probe, by `practiceKey`. */
export async function lastPractice(db: Db): Promise<Map<string, LastPractice>> {
	const rows = await db
		.selectDistinctOn([studyPractice.storyId, studyPractice.probeId], {
			storyId: studyPractice.storyId,
			probeId: studyPractice.probeId,
			outcome: studyPractice.outcome,
			at: studyPractice.practicedAt,
		})
		.from(studyPractice)
		.orderBy(
			studyPractice.storyId,
			studyPractice.probeId,
			desc(studyPractice.practicedAt),
			desc(studyPractice.id),
		);
	return new Map(
		rows.map((r) => [
			r.storyId !== null
				? practiceKey("story", r.storyId)
				: practiceKey("probe", r.probeId as number),
			{ outcome: r.outcome, at: r.at },
		]),
	);
}

export type PracticeInput = {
	storyId?: number;
	probeId?: number;
	outcome: Outcome;
	/** Indices of the points ticked (a story's STAR parts are 0 to 3). */
	covered: number[];
	session?: string;
	durationMs?: number;
};

/**
 * Records a practice of a reviewed story or a live probe. The target and
 * the ticks are checked for every caller; only the page and the CLI record
 * (`recorded: false` and no ID for an AI caller). A retry in the same
 * session records nothing new and returns the first record.
 */
export async function practice(
	db: Db,
	stories: StoryBank,
	input: PracticeInput,
	options: { startedBy: StartedBy; now: Date },
): Promise<{ recorded: boolean; practiceId: number | null }> {
	const problems: PageProblem[] = [];
	let points = STAR_PARTS;
	if (input.storyId !== undefined) {
		const [story] = await stories.stories([input.storyId]);
		if (!story)
			problems.push(
				problem(
					"story_unknown",
					"/storyId",
					`no story with ID ${input.storyId}`,
				),
			);
		else if (!story.reviewed)
			problems.push(
				problem(
					"story_unreviewed",
					"/storyId",
					`story ${story.id} is a draft the user has not reviewed`,
				),
			);
	} else {
		const [probe] = await db
			.select()
			.from(studyProbes)
			.where(
				and(
					eq(studyProbes.id, input.probeId as number),
					isNull(studyProbes.retiredAt),
				),
			);
		if (!probe)
			throw new StudyNotFound(`No live probe with ID ${input.probeId}`);
		points = probe.points.length;
	}
	input.covered.forEach((index, i) => {
		if (index >= points)
			problems.push(
				problem(
					"point_unknown",
					`/covered/${i}`,
					`${index} is not a point: there are ${points} (0 to ${points - 1})`,
				),
			);
	});
	if (problems.length > 0) throw new StudyRefusal("practice_refused", problems);
	if (!ATTENDED.includes(options.startedBy))
		return { recorded: false, practiceId: null };
	const [row] = await db
		.insert(studyPractice)
		.values({
			storyId: input.storyId ?? null,
			probeId: input.probeId ?? null,
			outcome: input.outcome,
			covered: [...new Set(input.covered)].sort((a, b) => a - b),
			sessionId: input.session ?? null,
			durationMs: input.durationMs ?? null,
			startedBy: options.startedBy,
			practicedAt: options.now,
		})
		.onConflictDoNothing()
		.returning({ id: studyPractice.id });
	if (row) return { recorded: true, practiceId: row.id };
	const [first] = await db
		.select({ id: studyPractice.id })
		.from(studyPractice)
		.where(
			and(
				eq(studyPractice.sessionId, input.session as string),
				input.storyId !== undefined
					? eq(studyPractice.storyId, input.storyId)
					: eq(studyPractice.probeId, input.probeId as number),
			),
		);
	return { recorded: true, practiceId: first?.id ?? null };
}

/** The stories picked for each interview, by interview ID, in order. */
export async function interviewPicks(
	db: Db,
	interviewIds?: readonly number[],
): Promise<Map<number, number[]>> {
	if (interviewIds?.length === 0) return new Map();
	const rows = await db
		.select()
		.from(studyInterviewStories)
		.where(
			interviewIds
				? inArray(studyInterviewStories.interviewId, [...interviewIds])
				: undefined,
		)
		.orderBy(asc(studyInterviewStories.position));
	const picks = new Map<number, number[]>();
	for (const row of rows)
		picks.set(row.interviewId, [
			...(picks.get(row.interviewId) ?? []),
			row.storyId,
		]);
	return picks;
}

/**
 * Replaces the stories picked for a submission's interview (0 to 3), all or
 * nothing (`interview_refused`): the interview must be set, and every story
 * must exist and be reviewed.
 */
export async function pickStories(
	db: Db,
	stories: StoryBank,
	input: { submissionId: number; storyIds: number[] },
): Promise<number[]> {
	const [interview] = await db
		.select({ id: studyInterviews.id })
		.from(studyInterviews)
		.where(eq(studyInterviews.submissionId, input.submissionId));
	const problems: PageProblem[] = [];
	if (!interview)
		problems.push(
			problem(
				"interview_unknown",
				"/submissionId",
				`submission ${input.submissionId} has no interview set; study.setInterview first`,
			),
		);
	const found = new Map(
		(input.storyIds.length ? await stories.stories(input.storyIds) : []).map(
			(s) => [s.id, s],
		),
	);
	const seen = new Set<number>();
	input.storyIds.forEach((id, i) => {
		const story = found.get(id);
		if (seen.has(id))
			problems.push(
				problem(
					"duplicate_item",
					`/storyIds/${i}`,
					`story ${id} is listed twice`,
				),
			);
		seen.add(id);
		if (!story)
			problems.push(
				problem("story_unknown", `/storyIds/${i}`, `no story with ID ${id}`),
			);
		else if (!story.reviewed)
			problems.push(
				problem(
					"story_unreviewed",
					`/storyIds/${i}`,
					`story ${id} is a draft the user has not reviewed; it is never used as theirs`,
				),
			);
	});
	if (problems.length > 0)
		throw new StudyRefusal("interview_refused", problems);
	const interviewId = (interview as { id: number }).id;
	await db.transaction(async (tx) => {
		await tx
			.delete(studyInterviewStories)
			.where(eq(studyInterviewStories.interviewId, interviewId));
		if (input.storyIds.length > 0)
			await tx.insert(studyInterviewStories).values(
				input.storyIds.map((storyId, position) => ({
					interviewId,
					storyId,
					position,
				})),
			);
	});
	return input.storyIds;
}
