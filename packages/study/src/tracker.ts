// What the study package needs from the tracker, given by the caller (the
// API implements it on `submissions` and `submission_stages`). The study
// package never imports `submissions`.
import type { Stage } from "./tables.ts";

export type TrackedSubmission = {
	id: number;
	title: string;
	companyName: string;
	/** The current stage: newest `entered_at`, then highest ID. */
	stage: Stage;
	/** Every stage row of the submission. */
	stageIds: number[];
};

export type Tracker = {
	/** These submissions; unknown IDs are left out. */
	submissions(ids: number[]): Promise<TrackedSubmission[]>;
	/** How many submissions are not rejected or withdrawn (the M of "N of M"). */
	countActive(): Promise<number>;
};

/** A stage that no longer counts: the application is over. */
export function isClosed(stage: Stage): boolean {
	return stage === "rejected" || stage === "withdrawn";
}
