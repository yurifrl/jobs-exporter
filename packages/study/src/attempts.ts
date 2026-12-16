// An answer to a check, a clip watched or skipped, or a drill run
// (`study.answer`). The verdict comes from the same checker the page uses
// (L11), against the page version the answer was given on. An invalid answer
// is never recorded.
import {
	type Answer,
	type CheckContent,
	type DrillAnswer,
	type DrillVerdict,
	gradeCheck,
	gradeDrill,
	problem,
	type RefusalCode,
	type Verdict,
} from "@exporter/blocks";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { topicBySlug } from "./demand.ts";
import {
	budgetOf,
	type Engines,
	type ExerciseRun,
	gradeSqlAnswer,
	runSqlExercise,
} from "./exercises.ts";
import { type Block, orderedBlocks } from "./page-document.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import {
	ATTENDED,
	type AttemptKind,
	type StartedBy,
	studyAttempts,
	studyPageRevisions,
	studyPages,
} from "./tables.ts";

export type AnswerInput = {
	topic: string;
	block: string;
	/** A part of the block: a playlist's stop, per-clip check or plain item, or a reading's check. */
	item?: string;
	answer: Answer | { kind: "clip"; watched: boolean } | DrillAnswer;
	/** The page version the answer was given on; left out: the current one. */
	version?: number;
	session?: string;
	durationMs?: number;
};

export type AnswerResult = {
	verdict: Verdict | DrillVerdict | null;
	/** Null when nothing was recorded (an AI caller). */
	attemptId: number | null;
	/** False for an AI caller: the verdict is given, nothing is stored. */
	recorded: boolean;
};

function badAnswer(code: RefusalCode, message: string): StudyRefusal {
	return new StudyRefusal("bad_answer", [problem(code, "/answer", message)]);
}

type Part = { kind: "check"; check: CheckContent } | { kind: "plain" };

/**
 * The answerable part of a playlist or reading an `item` names: a stop, a
 * per-clip check, a plain item, or a reading's check. A per-clip item's own
 * key names nothing answerable (its checks are).
 */
function partOf(block: Block, item: string): Part | null {
	if (item === "") return null;
	if (block.type === "Reading") {
		const check = block.props.checks.find((c) => c.key === item);
		return check ? { kind: "check", check } : null;
	}
	if (block.type !== "Playlist") return null;
	const p = block.props;
	if (p.mode === "stops") {
		const stop = p.stops.find((s) => s.key === item);
		return stop ? { kind: "check", check: stop } : null;
	}
	if (p.mode === "plain")
		return p.items.some((i) => i.key === item) ? { kind: "plain" } : null;
	const check = p.items.flatMap((i) => i.checks).find((c) => c.key === item);
	return check ? { kind: "check", check } : null;
}

function partNames(block: Block): string {
	if (block.type === "Reading") return "check";
	if (block.type !== "Playlist") return "item";
	return block.props.mode === "stops"
		? "stop"
		: block.props.mode === "plain"
			? "item"
			: "check";
}

/** The page, version and block an answer is for. */
async function answerTarget(
	db: Db,
	input: { topic: string; block: string; version?: number },
) {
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
	return { block, page, topic, version };
}

export async function answer(
	db: Db,
	input: AnswerInput,
	options: { startedBy: StartedBy; now: Date; engines?: Engines },
): Promise<AnswerResult> {
	const { block, page, topic, version } = await answerTarget(db, input);
	const item = input.item ?? "";
	if (
		item !== "" &&
		(block.type === "Check" ||
			block.type === "Clip" ||
			block.type === "Drill" ||
			block.type === "Diagram")
	)
		throw badAnswer(
			"item_unknown",
			`"${input.block}" is a ${block.type} block, which has no items; send no item`,
		);

	// A session records a check or a drill run once: an answer sent again
	// returns what was stored, before anything is graded (an sql answer would
	// run the engine for nothing).
	if (
		input.session &&
		input.answer.kind !== "clip" &&
		ATTENDED.includes(options.startedBy)
	) {
		const stored = await storedAttempt(
			db,
			input.session,
			page.id,
			input.block,
			item,
		);
		if (stored) return stored;
	}

	let verdict: Verdict | DrillVerdict | null = null;
	let kind: AttemptKind;
	if (block.type === "Check") {
		if (input.answer.kind === "clip" || input.answer.kind === "drill")
			throw badAnswer(
				"wrong_kind",
				`"${input.block}" is a check, not a ${input.answer.kind}`,
			);
		if (block.props.kind === "sql" && input.answer.kind === "sql") {
			// Graded on the server only: the engine runs the query (L38).
			verdict = await gradeSqlAnswer(
				db,
				options.engines ?? {},
				input.block,
				block.props,
				input.answer.query,
				budgetOf(options.startedBy),
			);
		} else {
			const graded = gradeCheck(block.props, input.answer);
			if ("invalid" in graded)
				throw badAnswer(
					graded.invalid,
					graded.message ?? `the answer is not one "${input.block}" can grade`,
				);
			verdict = graded;
		}
		kind = block.props.kind;
	} else if (block.type === "Clip") {
		if (input.answer.kind !== "clip")
			throw badAnswer(
				"wrong_kind",
				`"${input.block}" is a clip: send { kind: "clip", watched }`,
			);
		kind = "clip";
	} else if (block.type === "Playlist" || block.type === "Reading") {
		const part = partOf(block, item);
		if (!part)
			throw badAnswer(
				"item_unknown",
				item === ""
					? `"${input.block}" is a ${block.type} block: send the item (${partNames(block)}) the answer is for`
					: `"${input.block}" has no ${partNames(block)} "${item}"`,
			);
		if (part.kind === "plain") {
			if (input.answer.kind !== "clip")
				throw badAnswer(
					"wrong_kind",
					`"${item}" is a clip to watch: send { kind: "clip", watched }`,
				);
			kind = "clip";
		} else {
			if (input.answer.kind === "clip" || input.answer.kind === "drill")
				throw badAnswer(
					"wrong_kind",
					`"${item}" is a ${part.check.kind} check, not a ${input.answer.kind}`,
				);
			const graded = gradeCheck(part.check, input.answer);
			if ("invalid" in graded)
				throw badAnswer(
					graded.invalid,
					`the answer is not one "${item}" can grade`,
				);
			verdict = graded;
			kind = part.check.kind;
		}
	} else if (block.type === "Drill") {
		if (input.answer.kind !== "drill")
			throw badAnswer(
				"wrong_kind",
				`"${input.block}" is a drill: send { kind: "drill", choices }`,
			);
		const graded = gradeDrill(block.props, input.answer);
		if ("invalid" in graded)
			throw badAnswer(
				graded.invalid,
				`the run is not one "${input.block}" can grade`,
			);
		verdict = graded;
		kind = "drill";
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
			: input.answer.kind === "drill"
				? { choices: input.answer.choices }
				: input.answer;
	const values = {
		pageId: page.id,
		pageVersion: version,
		blockKey: input.block,
		item,
		topicId: topic.id,
		kind,
		answer: stored,
		correct: verdict?.correct ?? null,
		detail: verdict,
		sessionId: input.session ?? null,
		durationMs: input.durationMs ?? null,
		startedBy: options.startedBy,
		answeredAt: options.now,
	};
	// A session records a check and a drill run once; a clip's tick is a
	// state, so a later tick or untick in the same session replaces it and the
	// latest is what is stored.
	const insert = db.insert(studyAttempts).values(values);
	const [row] = await (input.answer.kind === "clip" && input.session
		? insert.onConflictDoUpdate({
				target: [
					studyAttempts.sessionId,
					studyAttempts.pageId,
					studyAttempts.blockKey,
					studyAttempts.item,
				],
				targetWhere: sql`${studyAttempts.sessionId} is not null`,
				set: {
					pageVersion: values.pageVersion,
					answer: values.answer,
					durationMs: values.durationMs,
					answeredAt: values.answeredAt,
				},
			})
		: insert.onConflictDoNothing()
	).returning({ id: studyAttempts.id });
	if (row) return { verdict, attemptId: row.id, recorded: true };
	// The same session answered this block meanwhile: return what was stored.
	const existing = await storedAttempt(
		db,
		input.session as string,
		page.id,
		input.block,
		item,
	);
	if (!existing) throw new Error("the attempt was neither stored nor found");
	return existing;
}

/** The attempt a session stored for a block's item, as `answer` returns it. */
async function storedAttempt(
	db: Db,
	session: string,
	pageId: number,
	block: string,
	item: string,
): Promise<AnswerResult | null> {
	const [existing] = await db
		.select()
		.from(studyAttempts)
		.where(
			and(
				eq(studyAttempts.sessionId, session),
				eq(studyAttempts.pageId, pageId),
				eq(studyAttempts.blockKey, block),
				eq(studyAttempts.item, item),
			),
		);
	if (!existing) return null;
	return {
		verdict: (existing.detail as Verdict | DrillVerdict | null) ?? null,
		attemptId: existing.id,
		recorded: true,
	};
}

/**
 * Runs the user's query on a `sql` check's dataset (`study.runExercise`): their
 * own rows, not compared and not recorded. Ungraded and unlimited but for
 * the caller's per-minute engine budget (L38).
 */
export async function runExercise(
	db: Db,
	input: { topic: string; block: string; version?: number; query: string },
	options: { startedBy: StartedBy; engines?: Engines },
): Promise<ExerciseRun> {
	const { block } = await answerTarget(db, input);
	if (block.type !== "Check" || block.props.kind !== "sql")
		throw badAnswer(
			"wrong_kind",
			`"${input.block}" is not a sql check; only a sql check's query can be run`,
		);
	return runSqlExercise(
		db,
		options.engines ?? {},
		input.block,
		block.props,
		input.query,
		budgetOf(options.startedBy),
	);
}
