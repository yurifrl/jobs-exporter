// What the study package needs from the tracker, given by the caller (the
// API implements it on `submissions` and `submission_stages`). The study
// package never imports `submissions`.
import type { Db } from "./db.ts";
import { STAGES, type Stage } from "./tables.ts";

export type TrackedSubmission = {
	id: number;
	title: string;
	companyName: string;
	/** The company record it is linked to (ST6); null when not linked. */
	companyId: number | null;
	/** When the application was created. */
	createdAt: Date;
	/** The current stage: newest `entered_at`, then highest ID. */
	stage: Stage;
	/** Every stage row of the submission. */
	stageIds: number[];
	/** The stage of every row, in any order: a backdated row is not current. */
	stages: Stage[];
	/** When each stage row was entered, in the order of `stageIds`. */
	enteredAt: Date[];
};

export type Tracker = {
	/** These submissions; unknown IDs are left out. */
	submissions(ids: number[]): Promise<TrackedSubmission[]>;
	/** How many submissions are not rejected or withdrawn (the M of "N of M"). */
	countActive(): Promise<number>;
	/** The submissions linked to a company (ST6), by ID, at most 50. */
	ofCompany(companyId: number): Promise<TrackedSubmission[]>;
	/**
	 * Adds a stage row dated `date` (a local `YYYY-MM-DD`, not after today)
	 * inside the caller's transaction `tx` (ST6: a debrief's `advanceStage`),
	 * and returns its ID; null when the submission is gone.
	 */
	addStage(
		tx: Db,
		input: { submissionId: number; stage: Stage; date: string },
	): Promise<number | null>;
};

/** A stage that no longer counts: the application is over. */
export function isClosed(stage: Stage): boolean {
	return stage === "rejected" || stage === "withdrawn";
}

/**
 * Whether `stage` comes before `target` in the tracker's order (saved,
 * applied, screening, interviewing, offer). A closed application comes
 * before nothing: it is not moved on.
 */
/**
 * Whether a debrief's `advanceStage` adds `target`: the current stage comes
 * before it and no row, current or backdated, is at or past it already.
 */
export function needsStage(
	submission: Pick<TrackedSubmission, "stage" | "stages">,
	target: Stage,
): boolean {
	return (
		stageBefore(submission.stage, target) &&
		submission.stages.every((s) => isClosed(s) || stageBefore(s, target))
	);
}

export function stageBefore(stage: Stage, target: Stage): boolean {
	if (isClosed(stage) || isClosed(target)) return false;
	return STAGES.indexOf(stage) < STAGES.indexOf(target);
}
