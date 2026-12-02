// The errors the study functions throw; the router turns them into oRPC
// errors (see "3. The gates" in docs/designs/study-st2.md).
import type { PageProblem } from "@exporter/blocks";

/**
 * A write refused, with every problem found so the caller can fix them all
 * at once. `reason` is the error's code: `page_refused`, `cards_refused`,
 * `sources_refused`, `demand_refused`, or a single code such as `bad_answer`.
 */
export class StudyRefusal extends Error {
	readonly reason: string;
	readonly problems: PageProblem[];
	constructor(reason: string, problems: PageProblem[]) {
		super(`${reason}: ${problems.map((p) => p.message).join("; ")}`);
		this.name = "StudyRefusal";
		this.reason = reason;
		this.problems = problems;
	}
}

/** `expectedVersion` is not the page's version (0: there is no page). */
export class VersionConflict extends Error {
	readonly version: number;
	constructor(version: number) {
		super(`version_conflict: the page is at version ${version}`);
		this.name = "VersionConflict";
		this.version = version;
	}
}

/** A topic, page, card or source that does not exist. */
export class StudyNotFound extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StudyNotFound";
	}
}
