// Topics, their demand (which submissions ask for them) and interview dates.
// `setDemand` creates missing topics and replaces each listed topic's demand
// whole; `setInterview` holds one upcoming interview per submission
// (Problem 1). Submissions are checked through the `Tracker`.
import { type PageProblem, problem } from "@exporter/blocks";
import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { StudyRefusal } from "./refusal.ts";
import {
	type DemandEntry,
	type StartedBy,
	studyInterviews,
	studyTopics,
} from "./tables.ts";
import type { Tracker } from "./tracker.ts";

export type TopicRow = typeof studyTopics.$inferSelect;
export type InterviewRow = typeof studyInterviews.$inferSelect;

export type DemandInput = {
	slug: string;
	title: string;
	demand: DemandEntry[];
};

export async function topicBySlug(
	db: Db,
	slug: string,
): Promise<TopicRow | null> {
	const [row] = await db
		.select()
		.from(studyTopics)
		.where(eq(studyTopics.slug, slug));
	return row ?? null;
}

export async function listTopicRows(db: Db): Promise<TopicRow[]> {
	return db.select().from(studyTopics).orderBy(asc(studyTopics.slug));
}

/**
 * Creates missing topics and replaces each listed topic's demand, all or
 * nothing. A submission the tracker does not know is `submission_unknown`.
 */
export async function setDemand(
	db: Db,
	tracker: Tracker,
	topics: readonly DemandInput[],
	now: Date,
): Promise<TopicRow[]> {
	const ids = [
		...new Set(topics.flatMap((t) => t.demand.map((d) => d.submissionId))),
	];
	const known = new Set((await tracker.submissions(ids)).map((s) => s.id));
	const problems: PageProblem[] = [];
	const seen = new Map<string, number>();
	topics.forEach((topic, i) => {
		const first = seen.get(topic.slug);
		if (first !== undefined) {
			problems.push(
				problem(
					"duplicate_item",
					`/topics/${i}/slug`,
					`"${topic.slug}" is also topic ${first}`,
				),
			);
		}
		seen.set(topic.slug, first ?? i);
		topic.demand.forEach((entry, j) => {
			if (!known.has(entry.submissionId)) {
				problems.push(
					problem(
						"submission_unknown",
						`/topics/${i}/demand/${j}/submissionId`,
						`no submission with ID ${entry.submissionId}`,
					),
				);
			}
		});
	});
	if (problems.length > 0) throw new StudyRefusal("demand_refused", problems);

	return db.transaction(async (tx) => {
		const out: TopicRow[] = [];
		for (const topic of topics) {
			const [row] = await tx
				.insert(studyTopics)
				.values({
					slug: topic.slug,
					title: topic.title,
					demand: topic.demand,
					demandSetAt: now,
					createdAt: now,
					updatedAt: now,
				})
				.onConflictDoUpdate({
					target: studyTopics.slug,
					set: {
						title: sql`excluded.title`,
						demand: sql`excluded.demand`,
						demandSetAt: now,
						updatedAt: now,
					},
				})
				.returning();
			out.push(row as TopicRow);
		}
		return out;
	});
}

export type InterviewInput = {
	submissionId: number;
	stageId?: number | null;
	/** Null clears the interview. */
	at: Date | null;
	setBy: StartedBy;
	now: Date;
};

/** Sets, moves or clears a submission's upcoming interview. */
export async function setInterview(
	db: Db,
	tracker: Tracker,
	input: InterviewInput,
): Promise<InterviewRow | null> {
	const [submission] = await tracker.submissions([input.submissionId]);
	if (!submission) {
		throw new StudyRefusal("interview_refused", [
			problem(
				"submission_unknown",
				"/submissionId",
				`no submission with ID ${input.submissionId}`,
			),
		]);
	}
	if (input.at === null) {
		await db
			.delete(studyInterviews)
			.where(eq(studyInterviews.submissionId, input.submissionId));
		return null;
	}
	const stageId = input.stageId ?? null;
	if (stageId !== null && !submission.stageIds.includes(stageId)) {
		throw new StudyRefusal("interview_refused", [
			problem(
				"stage_unknown",
				"/stageId",
				`stage ${stageId} is not a stage of submission ${input.submissionId}`,
			),
		]);
	}
	const [row] = await db
		.insert(studyInterviews)
		.values({
			submissionId: input.submissionId,
			stageId,
			at: input.at,
			setBy: input.setBy,
			createdAt: input.now,
			updatedAt: input.now,
		})
		.onConflictDoUpdate({
			target: studyInterviews.submissionId,
			set: { stageId, at: input.at, setBy: input.setBy, updatedAt: input.now },
		})
		.returning();
	return row as InterviewRow;
}

export async function interviewsFor(
	db: Db,
	submissionIds: readonly number[],
): Promise<InterviewRow[]> {
	if (submissionIds.length === 0) return [];
	return db
		.select()
		.from(studyInterviews)
		.where(inArray(studyInterviews.submissionId, [...new Set(submissionIds)]));
}

export async function listInterviews(db: Db): Promise<InterviewRow[]> {
	return db
		.select()
		.from(studyInterviews)
		.orderBy(asc(studyInterviews.at), asc(studyInterviews.submissionId));
}
