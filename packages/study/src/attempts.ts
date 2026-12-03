// An answer to a check, or a clip watched or skipped (`study.answer`). The
// verdict comes from the same checker the page uses (L11), against the page
// version the answer was given on. An invalid answer is never recorded.
import {
	type Answer,
	gradeCheck,
	problem,
	type RefusalCode,
	type Verdict,
} from "@exporter/blocks";
import { and, eq } from "drizzle-orm";
import type { Db } from "./db.ts";
import { topicBySlug } from "./demand.ts";
import { orderedBlocks } from "./page-document.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import {
	ATTENDED,
	type StartedBy,
	studyAttempts,
	studyPageRevisions,
	studyPages,
} from "./tables.ts";

export type AnswerInput = {
	topic: string;
	block: string;
	answer: Answer | { kind: "clip"; watched: boolean };
	/** The page version the answer was given on; left out: the current one. */
	version?: number;
	session?: string;
	durationMs?: number;
};

export type AnswerResult = {
	verdict: Verdict | null;
	/** Null when nothing was recorded (an AI caller). */
	attemptId: number | null;
	/** False for an AI caller: the verdict is given, nothing is stored. */
	recorded: boolean;
};

function badAnswer(code: RefusalCode, message: string): StudyRefusal {
	return new StudyRefusal("bad_answer", [problem(code, "/answer", message)]);
}

export async function answer(
	db: Db,
	input: AnswerInput,
	options: { startedBy: StartedBy; now: Date },
): Promise<AnswerResult> {
	const topic = await topicBySlug(db, input.topic);
	const [page] = topic
		? await db.select().from(studyPages).where(eq(studyPages.topicId, topic.id))
		: [];
	if (!topic || !page)
		throw new StudyNotFound(`The topic "${input.topic}" has no page`);
	const version = input.version ?? page.version;
	let document: unknown = page.document;
	if (version !== page.version) {
		const [revision] = await db
			.select()
			.from(studyPageRevisions)
			.where(
				and(
					eq(studyPageRevisions.pageId, page.id),
					eq(studyPageRevisions.version, version),
				),
			);
		if (!revision)
			throw new StudyNotFound(
				`The page "${input.topic}" has no version ${version}`,
			);
		document = revision.document;
	}
	const block = orderedBlocks(document).find(
		([key]) => key === input.block,
	)?.[1];
	if (!block)
		throw new StudyNotFound(
			`Version ${version} of "${input.topic}" has no block "${input.block}"`,
		);

	let verdict: Verdict | null = null;
	let kind: "choice" | "numeric" | "order" | "clip";
	if (block.type === "Check") {
		if (input.answer.kind === "clip")
			throw badAnswer("wrong_kind", `"${input.block}" is a check, not a clip`);
		const graded = gradeCheck(block.props, input.answer);
		if ("invalid" in graded)
			throw badAnswer(
				graded.invalid,
				`the answer is not one "${input.block}" can grade`,
			);
		verdict = graded;
		kind = block.props.kind;
	} else if (block.type === "Clip") {
		if (input.answer.kind !== "clip")
			throw badAnswer(
				"wrong_kind",
				`"${input.block}" is a clip: send { kind: "clip", watched }`,
			);
		kind = "clip";
	} else {
		throw badAnswer(
			"wrong_kind",
			`"${input.block}" is a ${block.type} block, which takes no answer`,
		);
	}

	if (!ATTENDED.includes(options.startedBy))
		return { verdict, attemptId: null, recorded: false };
	const stored =
		input.answer.kind === "clip"
			? { watched: input.answer.watched }
			: input.answer;
	const [row] = await db
		.insert(studyAttempts)
		.values({
			pageId: page.id,
			pageVersion: version,
			blockKey: input.block,
			topicId: topic.id,
			kind,
			answer: stored,
			correct: verdict?.correct ?? null,
			detail: verdict,
			sessionId: input.session ?? null,
			durationMs: input.durationMs ?? null,
			startedBy: options.startedBy,
			answeredAt: options.now,
		})
		.onConflictDoNothing()
		.returning({ id: studyAttempts.id });
	if (row) return { verdict, attemptId: row.id, recorded: true };
	// The same session answered this block already: return what was stored.
	const [existing] = await db
		.select()
		.from(studyAttempts)
		.where(
			and(
				eq(studyAttempts.sessionId, input.session as string),
				eq(studyAttempts.pageId, page.id),
				eq(studyAttempts.blockKey, input.block),
			),
		);
	if (!existing) throw new Error("the attempt was neither stored nor found");
	return {
		verdict: (existing.detail as Verdict | null) ?? null,
		attemptId: existing.id,
		recorded: true,
	};
}
