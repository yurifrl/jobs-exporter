// The debrief (ST6): what the user was asked in an interview round and how each
// question went. Their own data: only the page and the CLI write it (the
// operations are `attendedOnly`); an AI caller may only tag an untagged
// question. Nothing else is stored: scoring reads debriefs at read time. See
// "4. The debrief" in docs/designs/study-st6.md.
import { type PageProblem, problem } from "@exporter/blocks";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { dayOf } from "./day.ts";
import type { Db } from "./db.ts";
import { textKey } from "./ports.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import {
	AI_CALLERS,
	type Outcome,
	type RoundKind,
	type Stage,
	type StartedBy,
	studyDebriefQuestions,
	studyDebriefs,
	studyInterviews,
	studyTopics,
} from "./tables.ts";
import { needsStage, type Tracker } from "./tracker.ts";

export type DebriefQuestion = {
	id: number;
	position: number;
	text: string;
	topicId: number | null;
	/** The topic's slug; null when untagged. */
	topic: string | null;
	taggedBy: StartedBy | null;
	outcome: Outcome;
};

export type Debrief = {
	id: number;
	submissionId: number;
	stageId: number | null;
	kind: RoundKind;
	/** `YYYY-MM-DD`, the day the round was held. */
	heldOn: string;
	note: string | null;
	createdBy: StartedBy;
	createdAt: Date;
	updatedAt: Date;
	/** By position. */
	questions: DebriefQuestion[];
};

export type DebriefInput = {
	submissionId: number;
	heldOn: string;
	kind: RoundKind;
	stageId?: number | null;
	/** Add the stage the round implies, dated `heldOn`, when the application is before it. */
	advanceStage: boolean;
	note?: string | null;
	questions: { text: string; topic?: string | null; outcome: Outcome }[];
};

type Options = { startedBy: StartedBy; now: Date; timeZone: string };

/** The stage a round implies: a recruiter screen is screening, any other round interviewing. */
export function impliedStage(kind: RoundKind): Stage {
	return kind === "recruiter_screen" ? "screening" : "interviewing";
}

/** Debriefs with their questions, newest round first (then highest ID). */
export async function loadDebriefs(
	db: Db,
	where: { ids?: number[]; submissionIds?: number[] } = {},
): Promise<Debrief[]> {
	if (where.ids?.length === 0 || where.submissionIds?.length === 0) return [];
	const rows = await db
		.select()
		.from(studyDebriefs)
		.where(
			where.ids
				? inArray(studyDebriefs.id, where.ids)
				: where.submissionIds
					? inArray(studyDebriefs.submissionId, where.submissionIds)
					: undefined,
		);
	if (rows.length === 0) return [];
	const questions = await db
		.select({
			id: studyDebriefQuestions.id,
			debriefId: studyDebriefQuestions.debriefId,
			position: studyDebriefQuestions.position,
			text: studyDebriefQuestions.text,
			topicId: studyDebriefQuestions.topicId,
			topic: studyTopics.slug,
			taggedBy: studyDebriefQuestions.taggedBy,
			outcome: studyDebriefQuestions.outcome,
		})
		.from(studyDebriefQuestions)
		.leftJoin(studyTopics, eq(studyTopics.id, studyDebriefQuestions.topicId))
		.where(
			inArray(
				studyDebriefQuestions.debriefId,
				rows.map((r) => r.id),
			),
		)
		.orderBy(asc(studyDebriefQuestions.position));
	return rows
		.map(
			(row): Debrief => ({
				...row,
				questions: questions
					.filter((q) => q.debriefId === row.id)
					.map(({ debriefId: _, ...q }) => ({ ...q, topic: q.topic ?? null })),
			}),
		)
		.sort(
			(a, b) =>
				b.heldOn.localeCompare(a.heldOn) ||
				b.createdAt.getTime() - a.createdAt.getTime() ||
				b.id - a.id,
		);
}

/**
 * Every problem of a debrief, and the topic ID of each question's topic.
 * `submission_unknown`, `stage_unknown`, `date_in_future`, `topic_unknown`,
 * `duplicate_question`.
 */
async function check(
	db: Db,
	tracker: Tracker,
	input: DebriefInput,
	options: Options,
) {
	const problems: PageProblem[] = [];
	const [submission] = await tracker.submissions([input.submissionId]);
	if (!submission)
		problems.push(
			problem(
				"submission_unknown",
				"/submissionId",
				`no submission with ID ${input.submissionId}`,
			),
		);
	const stageId = input.stageId ?? null;
	if (submission && stageId !== null && !submission.stageIds.includes(stageId))
		problems.push(
			problem(
				"stage_unknown",
				"/stageId",
				`stage ${stageId} is not a stage of submission ${input.submissionId}`,
			),
		);
	const today = dayOf(options.now, options.timeZone);
	if (input.heldOn > today)
		problems.push(
			problem(
				"date_in_future",
				"/heldOn",
				`the round on ${input.heldOn} is after today (${today}); record it once it is held`,
			),
		);
	const slugs = [
		...new Set(input.questions.flatMap((q) => (q.topic ? [q.topic] : []))),
	];
	const topics = slugs.length
		? await db
				.select({ id: studyTopics.id, slug: studyTopics.slug })
				.from(studyTopics)
				.where(inArray(studyTopics.slug, slugs))
		: [];
	const topicId = new Map(topics.map((t) => [t.slug, t.id]));
	const seen = new Map<string, number>();
	input.questions.forEach((q, i) => {
		if (q.topic && !topicId.has(q.topic))
			problems.push(
				problem(
					"topic_unknown",
					`/questions/${i}/topic`,
					`no study topic "${q.topic}"; leave the question untagged or pick a topic that exists`,
				),
			);
		const key = textKey(q.text);
		const first = seen.get(key);
		if (first !== undefined)
			problems.push(
				problem(
					"duplicate_question",
					`/questions/${i}/text`,
					`question ${i} reads the same as question ${first}`,
				),
			);
		else seen.set(key, i);
	});
	if (problems.length > 0) throw new StudyRefusal("debrief_refused", problems);
	return { submission: submission as NonNullable<typeof submission>, topicId };
}

/**
 * Writes the debrief's row and questions in `tx`, after adding the implied
 * stage when asked and the application is before it; ends the interview row
 * the round was (its time passed and the round was held on or after its day).
 */
async function write(
	tx: Db,
	tracker: Tracker,
	input: DebriefInput,
	checked: Awaited<ReturnType<typeof check>>,
	options: Options,
	existing: number | null,
): Promise<{ id: number; stageId: number | null }> {
	const { submission, topicId } = checked;
	let stageId = input.stageId ?? null;
	let added: number | null = null;
	const target = impliedStage(input.kind);
	// The submission row is locked first (by `addStage`), then study rows.
	if (input.advanceStage && needsStage(submission, target)) {
		added = await tracker.addStage(tx, {
			submissionId: submission.id,
			stage: target,
			date: input.heldOn,
		});
		if (added !== null) stageId = added;
	}
	const values = {
		submissionId: input.submissionId,
		stageId,
		kind: input.kind,
		heldOn: input.heldOn,
		note: input.note ?? null,
		updatedAt: options.now,
	};
	let id: number;
	if (existing === null) {
		const [row] = await tx
			.insert(studyDebriefs)
			.values({
				...values,
				createdBy: options.startedBy,
				createdAt: options.now,
			})
			.returning({ id: studyDebriefs.id });
		id = (row as { id: number }).id;
	} else {
		await tx
			.update(studyDebriefs)
			.set(values)
			.where(eq(studyDebriefs.id, existing));
		id = existing;
	}
	// An edit updates questions in place by position: a surviving position
	// keeps its ID, and its tag keeps who set it while the topic is unchanged.
	const before = new Map(
		(existing === null
			? []
			: await tx
					.select()
					.from(studyDebriefQuestions)
					.where(eq(studyDebriefQuestions.debriefId, existing))
		).map((q) => [q.position, q]),
	);
	const fresh = [];
	for (const [position, q] of input.questions.entries()) {
		const topic = q.topic ? (topicId.get(q.topic) ?? null) : null;
		const old = before.get(position);
		const taggedBy =
			topic === null
				? null
				: old !== undefined && old.topicId === topic
					? old.taggedBy
					: options.startedBy;
		const row = { text: q.text, topicId: topic, taggedBy, outcome: q.outcome };
		if (old === undefined) fresh.push({ debriefId: id, position, ...row });
		else
			await tx
				.update(studyDebriefQuestions)
				.set(row)
				.where(eq(studyDebriefQuestions.id, old.id));
	}
	if (existing !== null)
		await tx
			.delete(studyDebriefQuestions)
			.where(
				and(
					eq(studyDebriefQuestions.debriefId, existing),
					gte(studyDebriefQuestions.position, input.questions.length),
				),
			);
	if (fresh.length > 0) await tx.insert(studyDebriefQuestions).values(fresh);
	const [interview] = await tx
		.select()
		.from(studyInterviews)
		.where(eq(studyInterviews.submissionId, input.submissionId));
	if (
		interview &&
		interview.at.getTime() < options.now.getTime() &&
		input.heldOn >= dayOf(interview.at, options.timeZone)
	) {
		await tx
			.delete(studyInterviews)
			.where(eq(studyInterviews.id, interview.id));
	}
	return { id, stageId: added };
}

/** Records a debrief, all or nothing. Returns it, and the stage row it added (null when none). */
export async function recordDebrief(
	db: Db,
	tracker: Tracker,
	input: DebriefInput,
	options: Options,
): Promise<{ debrief: Debrief; stageId: number | null }> {
	const checked = await check(db, tracker, input, options);
	const { id, stageId } = await db.transaction((tx) =>
		write(tx, tracker, input, checked, options, null),
	);
	const [debrief] = await loadDebriefs(db, { ids: [id] });
	return { debrief: debrief as Debrief, stageId };
}

/** Replaces a debrief whole (its questions too). */
export async function updateDebrief(
	db: Db,
	tracker: Tracker,
	id: number,
	input: DebriefInput,
	options: Options,
): Promise<{ debrief: Debrief; stageId: number | null }> {
	const [found] = await db
		.select({ id: studyDebriefs.id })
		.from(studyDebriefs)
		.where(eq(studyDebriefs.id, id));
	if (!found) throw new StudyNotFound(`No debrief with ID ${id}`);
	const checked = await check(db, tracker, input, options);
	const { stageId } = await db.transaction(async (tx) => {
		// Gone between the check and now: nothing to replace.
		const [still] = await tx
			.select({ id: studyDebriefs.id })
			.from(studyDebriefs)
			.where(eq(studyDebriefs.id, id))
			.for("update");
		if (!still) throw new StudyNotFound(`No debrief with ID ${id}`);
		return write(tx, tracker, input, checked, options, id);
	});
	const [debrief] = await loadDebriefs(db, { ids: [id] });
	return { debrief: debrief as Debrief, stageId };
}

export async function deleteDebrief(db: Db, id: number): Promise<void> {
	const deleted = await db
		.delete(studyDebriefs)
		.where(eq(studyDebriefs.id, id))
		.returning({ id: studyDebriefs.id });
	if (deleted.length === 0) throw new StudyNotFound(`No debrief with ID ${id}`);
}

/**
 * Tags a debrief question with a topic. An AI caller may tag only an
 * untagged question (`already_tagged`); the page and the CLI may retag. The
 * text and the outcome never change.
 */
export async function tagQuestion(
	db: Db,
	input: { questionId: number; topic: string },
	options: { startedBy: StartedBy },
): Promise<DebriefQuestion> {
	return db.transaction(async (tx) => {
		const [question] = await tx
			.select()
			.from(studyDebriefQuestions)
			.where(eq(studyDebriefQuestions.id, input.questionId))
			.for("update");
		if (!question)
			throw new StudyNotFound(
				`No debrief question with ID ${input.questionId}`,
			);
		const [topic] = await tx
			.select({ id: studyTopics.id, slug: studyTopics.slug })
			.from(studyTopics)
			.where(eq(studyTopics.slug, input.topic));
		const problems: PageProblem[] = [];
		if (question.topicId !== null && AI_CALLERS.includes(options.startedBy))
			problems.push(
				problem(
					"already_tagged",
					"/questionId",
					`question ${question.id} is already tagged; only the user changes a tag`,
				),
			);
		if (!topic)
			problems.push(
				problem(
					"topic_unknown",
					"/topic",
					`no study topic "${input.topic}"; study.setDemand creates it`,
				),
			);
		if (problems.length > 0)
			throw new StudyRefusal("question_refused", problems);
		const id = (topic as { id: number }).id;
		await tx
			.update(studyDebriefQuestions)
			.set({ topicId: id, taggedBy: options.startedBy })
			.where(eq(studyDebriefQuestions.id, question.id));
		return {
			id: question.id,
			position: question.position,
			text: question.text,
			topicId: id,
			topic: input.topic,
			taggedBy: options.startedBy,
			outcome: question.outcome,
		};
	});
}
