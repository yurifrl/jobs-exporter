// The pipeline view (SM5): where every submission stands, how many pass from
// one stage to the next, how long they sit, and replies per CV version. See
// "Pipeline view" in docs/designs/submission-manager-sm5.md.
//
// `readPipelineRows` reads what is needed; `summarise` is pure, so the
// arithmetic is tested without a database. A submission's CV version is not
// known here (the `cv` package owns it): the caller passes a map from CV
// revision ID to its version.

import { asc } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import { STAGES, type Stage, submissionStages, submissions } from "./tables.ts";

type Db = PgDatabase<PostgresJsQueryResultHKT>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A submission in `stale` is in one of these stages for longer than this. */
export const STALE_AFTER_DAYS = 14;
const STALE_STAGES: readonly Stage[] = ["applied", "screening"];
const STALE_LIMIT = 50;

export type PipelineRow = {
	id: number;
	title: string;
	companyName: string;
	/** `cv_revisions.id` of the attached CV, or null. */
	cvRevisionId: number | null;
	/** Oldest first: by `enteredAt`, then ID. Never empty. */
	stages: { stage: Stage; enteredAt: Date }[];
};

export type StageStats = {
	stage: Stage;
	/** Submissions whose newest stage it is. */
	current: number;
	/** Submissions that ever entered it. */
	reached: number;
	/**
	 * Median days from entering it to entering the next row, one figure per
	 * submission that left it (its stays summed); null when none did.
	 */
	medianDays: number | null;
};

export type Conversion = {
	applied: number;
	replied: number;
	interviewed: number;
	offers: number;
	rejected: number;
	withdrawn: number;
};

export type CvStats = {
	versionId: number | null;
	versionName: string | null;
	/** Submissions with this version (null: with none), whatever their stage. */
	submissions: number;
	/** Of those, the ones that ever entered `applied` and went on. */
	applied: number;
	replied: number;
	interviewed: number;
	offers: number;
};

export type StaleSubmission = {
	id: number;
	title: string;
	company: string;
	stage: Stage;
	days: number;
};

export type Pipeline = {
	stages: StageStats[];
	conversion: Conversion;
	byCv: CvStats[];
	stale: StaleSubmission[];
};

/** Every submission with its stage rows, oldest row first. */
export async function readPipelineRows(db: Db): Promise<PipelineRow[]> {
	const [subs, stages] = await Promise.all([
		db
			.select({
				id: submissions.id,
				title: submissions.title,
				companyName: submissions.companyName,
				cvRevisionId: submissions.cvRevisionId,
			})
			.from(submissions)
			.orderBy(asc(submissions.id)),
		db
			.select({
				submissionId: submissionStages.submissionId,
				stage: submissionStages.stage,
				enteredAt: submissionStages.enteredAt,
			})
			.from(submissionStages)
			.orderBy(asc(submissionStages.enteredAt), asc(submissionStages.id)),
	]);
	const bySubmission = new Map<number, PipelineRow["stages"]>();
	for (const row of stages) {
		const list = bySubmission.get(row.submissionId) ?? [];
		list.push({ stage: row.stage, enteredAt: row.enteredAt });
		bySubmission.set(row.submissionId, list);
	}
	return subs.flatMap((sub) => {
		const list = bySubmission.get(sub.id);
		return list === undefined || list.length === 0
			? []
			: [{ ...sub, stages: list }];
	});
}

function median(values: number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	const value =
		sorted.length % 2 === 1
			? (sorted[middle] as number)
			: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
	return value;
}

const oneDecimal = (days: number) => Math.round(days * 10) / 10;

/**
 * The pipeline from the rows. `versions` maps a CV revision ID to its version;
 * a revision missing from it counts as no version.
 */
export function summarise(
	rows: readonly PipelineRow[],
	versions: ReadonlyMap<number, { id: number; name: string }>,
	now: Date,
): Pipeline {
	const current = new Map<Stage, number>();
	const reached = new Map<Stage, number>();
	const stays = new Map<Stage, number[]>();
	const conversion: Conversion = {
		applied: 0,
		replied: 0,
		interviewed: 0,
		offers: 0,
		rejected: 0,
		withdrawn: 0,
	};
	const byCv = new Map<number | null, CvStats>();
	const stale: (StaleSubmission & { enteredAt: number })[] = [];

	for (const row of rows) {
		const newest = row.stages[row.stages.length - 1];
		if (!newest) continue;
		current.set(newest.stage, (current.get(newest.stage) ?? 0) + 1);

		const seen = new Set(row.stages.map((s) => s.stage));
		for (const stage of seen) reached.set(stage, (reached.get(stage) ?? 0) + 1);

		// Time spent in each stage that was left: row to next row, summed.
		const spent = new Map<Stage, number>();
		for (const [index, entered] of row.stages.entries()) {
			const next = row.stages[index + 1];
			if (!next) continue;
			spent.set(
				entered.stage,
				(spent.get(entered.stage) ?? 0) +
					(next.enteredAt.getTime() - entered.enteredAt.getTime()),
			);
		}
		for (const [stage, ms] of spent) {
			const list = stays.get(stage) ?? [];
			list.push(ms / DAY_MS);
			stays.set(stage, list);
		}

		const version =
			row.cvRevisionId === null ? undefined : versions.get(row.cvRevisionId);
		const key = version?.id ?? null;
		const cv = byCv.get(key) ?? {
			versionId: key,
			versionName: version?.name ?? null,
			submissions: 0,
			applied: 0,
			replied: 0,
			interviewed: 0,
			offers: 0,
		};
		cv.submissions += 1;
		byCv.set(key, cv);

		if (seen.has("applied")) {
			const replied =
				seen.has("screening") || seen.has("interviewing") || seen.has("offer");
			const interviewed = seen.has("interviewing") || seen.has("offer");
			conversion.applied += 1;
			cv.applied += 1;
			if (replied) {
				conversion.replied += 1;
				cv.replied += 1;
			}
			if (interviewed) {
				conversion.interviewed += 1;
				cv.interviewed += 1;
			}
			if (seen.has("offer")) {
				conversion.offers += 1;
				cv.offers += 1;
			}
			if (seen.has("rejected")) conversion.rejected += 1;
			if (seen.has("withdrawn")) conversion.withdrawn += 1;
		}

		const age = now.getTime() - newest.enteredAt.getTime();
		if (
			STALE_STAGES.includes(newest.stage) &&
			age > STALE_AFTER_DAYS * DAY_MS
		) {
			stale.push({
				id: row.id,
				title: row.title,
				company: row.companyName,
				stage: newest.stage,
				days: Math.floor(age / DAY_MS),
				enteredAt: newest.enteredAt.getTime(),
			});
		}
	}

	const medianOf = (stage: Stage) => {
		const value = median(stays.get(stage) ?? []);
		return value === null ? null : oneDecimal(value);
	};

	return {
		stages: STAGES.map((stage) => ({
			stage,
			current: current.get(stage) ?? 0,
			reached: reached.get(stage) ?? 0,
			medianDays: medianOf(stage),
		})),
		conversion,
		// Versions by ID, then the submissions with none.
		byCv: [...byCv.values()].sort(
			(a, b) =>
				(a.versionId ?? Number.POSITIVE_INFINITY) -
				(b.versionId ?? Number.POSITIVE_INFINITY),
		),
		stale: stale
			.sort((a, b) => a.enteredAt - b.enteredAt || a.id - b.id)
			.slice(0, STALE_LIMIT)
			.map(({ enteredAt: _enteredAt, ...rest }) => rest),
	};
}
