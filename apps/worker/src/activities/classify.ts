// The activities of the classifier (D70, proposed). They read stored
// postings, hand them to @exporter/classify in its input format, and save
// what it says. What they return crosses Temporal: counts only.

import {
	type ClassifyCounts,
	type ClassifyItem,
	classifyAndSave,
	type Jev,
	needsClassifying,
	postingClassifications,
} from "@exporter/classify";
import { postings } from "@exporter/postings";
import { searches, searchPostings } from "@exporter/searches";
import { and, asc, eq, gt, inArray, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type ClassifyDeps = {
	db: PostgresJsDatabase;
	/** Null when `OPENROUTER_API_KEY` is unset: rules only. */
	jev: Jev | null;
	now?: () => Date;
};

/**
 * Only postings linked to an enabled saved search are classified (Yuri,
 * 2026-11-22): feeds store whole job boards, mostly unrelated roles, and Jev
 * costs per request. A posting is classified once a search links it.
 */
export const MATCHED_BY_A_SEARCH = sql`exists (select 1 from ${searchPostings} join ${searches} on ${searches.id} = ${searchPostings.searchId} where ${searchPostings.postingId} = ${postings.id} and ${searches.enabled})`;

/** Postings per batch: one database read, one upsert. */
export const CLASSIFY_BATCH = 200;

export type ClassifyBatch = ClassifyCounts & {
	/** The highest posting ID read; the next batch starts after it. */
	lastId: number;
	/** True when there was nothing left to read. */
	done: boolean;
	/** Whether Jev could be asked (the worker has `OPENROUTER_API_KEY`). */
	jevEnabled: boolean;
};

const inputColumns = {
	id: postings.id,
	title: postings.title,
	company: postings.company,
	locationText: postings.locationText,
	workplace: postings.workplace,
	remoteScope: postings.remoteScope,
	description: postings.description,
};

type InputRow = {
	id: number;
	title: string;
	company: string;
	locationText: string | null;
	workplace: ClassifyItem["input"]["workplace"];
	remoteScope: ClassifyItem["input"]["remoteScope"];
	description: string;
};

function toItem(row: InputRow): ClassifyItem {
	const { id, ...input } = row;
	return { postingId: id, input };
}

function empty(): ClassifyCounts {
	return {
		classified: 0,
		jevAsked: 0,
		jevAnswered: 0,
		jevFailed: 0,
		inputTokens: 0,
		jevError: null,
	};
}

function add(total: ClassifyCounts, more: ClassifyCounts): ClassifyCounts {
	return {
		classified: total.classified + more.classified,
		jevAsked: total.jevAsked + more.jevAsked,
		jevAnswered: total.jevAnswered + more.jevAnswered,
		jevFailed: total.jevFailed + more.jevFailed,
		inputTokens: total.inputTokens + more.inputTokens,
		jevError: total.jevError ?? more.jevError,
	};
}

export function createClassifyActivities(deps: ClassifyDeps) {
	const { db } = deps;
	const options = {
		jev: deps.jev,
		...(deps.now && { now: deps.now }),
	};

	return {
		/**
		 * Classifies those of the given postings that a saved search matched,
		 * whatever their state: the step after a search run or feed sync stores
		 * and links them. Safe to repeat.
		 */
		async classifyPostings(args: {
			postingIds: number[];
		}): Promise<ClassifyCounts> {
			let total = empty();
			const ids = [...new Set(args.postingIds)];
			for (let i = 0; i < ids.length; i += CLASSIFY_BATCH) {
				const chunk = ids.slice(i, i + CLASSIFY_BATCH);
				const rows = (await db
					.select(inputColumns)
					.from(postings)
					.where(
						and(inArray(postings.id, chunk), MATCHED_BY_A_SEARCH),
					)) as InputRow[];
				total = add(
					total,
					await classifyAndSave(db, rows.map(toItem), options),
				);
			}
			return total;
		},

		/**
		 * One batch of the sweep: postings after `afterId` that a saved search
		 * matched and that need classifying (never classified, an old
		 * classifier version, or left for Jev when Jev is available), or all
		 * of the matched ones when `all`.
		 */
		async classifyPendingBatch(args: {
			afterId: number;
			all: boolean;
		}): Promise<ClassifyBatch> {
			const conditions: SQL[] = [
				gt(postings.id, args.afterId),
				MATCHED_BY_A_SEARCH,
			];
			if (!args.all) conditions.push(needsClassifying(deps.jev !== null));
			const rows = (await db
				.select(inputColumns)
				.from(postings)
				.leftJoin(
					postingClassifications,
					eq(postingClassifications.postingId, postings.id),
				)
				.where(and(...conditions))
				.orderBy(asc(postings.id))
				.limit(CLASSIFY_BATCH)) as InputRow[];
			if (rows.length === 0) {
				return {
					...empty(),
					lastId: args.afterId,
					done: true,
					jevEnabled: deps.jev !== null,
				};
			}
			const counts = await classifyAndSave(db, rows.map(toItem), options);
			return {
				...counts,
				lastId: rows[rows.length - 1]?.id ?? args.afterId,
				done: rows.length < CLASSIFY_BATCH,
				jevEnabled: deps.jev !== null,
			};
		},
	};
}

export type ClassifyActivities = ReturnType<typeof createClassifyActivities>;
