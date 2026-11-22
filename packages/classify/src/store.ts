// Classifying postings and saving the result (D69, proposed). The caller
// hands over postings in the classifier's input format; this package never
// reads the postings table.

import { isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	CLASSIFIER_VERSION,
	type Classification,
	type ClassifyInput,
} from "./attributes.ts";
import { type Jev, refineWithJev, unknownAttributes } from "./jev.ts";
import { classifyByRules } from "./rules.ts";
import { postingClassifications } from "./tables.ts";

export type ClassifyItem = { postingId: number; input: ClassifyInput };

export type ClassifyCounts = {
	classified: number;
	/** Postings Jev was asked about. */
	jevAsked: number;
	/** Attributes Jev answered with enough confidence. */
	jevAnswered: number;
	/** Postings whose Jev request failed; they keep the rules' answer and `needs_jev`. */
	jevFailed: number;
	inputTokens: number;
	/** The first Jev error, when there was one. */
	jevError: string | null;
};

export type ClassifyOptions = {
	/** Null or left out: rules only, and rows that Jev could improve keep `needs_jev`. */
	jev?: Jev | null;
	now?: () => Date;
	/** Jev requests in flight at once. Jev allows 80 a second. */
	concurrency?: number;
};

/** Stop asking Jev in this call after this many failures in a row. */
const MAX_FAILURES_IN_A_ROW = 3;

/**
 * Classifies each posting (rules, then Jev for what they left unknown, when
 * a client is given) and saves the result, replacing any earlier one.
 */
export async function classifyAndSave(
	db: PostgresJsDatabase,
	items: readonly ClassifyItem[],
	options: ClassifyOptions = {},
): Promise<ClassifyCounts> {
	const counts: ClassifyCounts = {
		classified: 0,
		jevAsked: 0,
		jevAnswered: 0,
		jevFailed: 0,
		inputTokens: 0,
		jevError: null,
	};
	let failuresInARow = 0;
	const now = options.now ?? (() => new Date());

	async function one(item: ClassifyItem) {
		let classification = classifyByRules(item.input);
		let jevModel: string | null = null;
		let needsJev = unknownAttributes(classification).length > 0;
		const jev = options.jev;
		if (needsJev && jev && failuresInARow < MAX_FAILURES_IN_A_ROW) {
			counts.jevAsked += 1;
			try {
				const refined = await refineWithJev(item.input, classification, jev);
				classification = refined.classification;
				jevModel = refined.model;
				counts.jevAnswered += refined.answered.length;
				counts.inputTokens += refined.inputTokens;
				needsJev = false;
				failuresInARow = 0;
			} catch (error) {
				counts.jevFailed += 1;
				failuresInARow += 1;
				counts.jevError ??=
					error instanceof Error ? error.message : String(error);
			}
		}
		return toRow(item.postingId, classification, {
			needsJev,
			jevModel,
			at: now(),
		});
	}

	const rows: (typeof postingClassifications.$inferInsert)[] = [];
	const queue = [...items];
	const workers = Array.from(
		{ length: Math.max(1, options.concurrency ?? 4) },
		async () => {
			for (let item = queue.shift(); item; item = queue.shift()) {
				rows.push(await one(item));
			}
		},
	);
	await Promise.all(workers);

	if (rows.length > 0) {
		await db.insert(postingClassifications).values(rows).onConflictDoUpdate({
			target: postingClassifications.postingId,
			set: excludedAll(),
		});
	}
	counts.classified = rows.length;
	return counts;
}

function toRow(
	postingId: number,
	c: Classification,
	meta: { needsJev: boolean; jevModel: string | null; at: Date },
): typeof postingClassifications.$inferInsert {
	return {
		postingId,
		version: CLASSIFIER_VERSION,
		workplace: c.workplace,
		remoteScope: c.remoteScope,
		brazil: c.brazil,
		brazilReason: c.brazilReason,
		degree: c.degree,
		hiringModel: c.hiringModel,
		seniority: c.seniority,
		roleFamily: c.roleFamily,
		yearsMin: c.yearsMin,
		tzMin: c.tzMin,
		tzMax: c.tzMax,
		skills: c.skills,
		evidence: c.evidence,
		classifiedBy: c.by,
		confidence: c.confidence,
		needsJev: meta.needsJev,
		jevModel: meta.jevModel,
		classifiedAt: meta.at,
	};
}

/** `set` for an upsert that replaces every column but the key. */
function excludedAll(): Record<string, SQL> {
	const set: Record<string, SQL> = {};
	for (const [key, column] of Object.entries(postingClassifications)) {
		if (typeof column !== "object" || column === null || !("name" in column)) {
			continue;
		}
		if (key === "postingId") continue;
		set[key] = sql.raw(`excluded."${(column as { name: string }).name}"`);
	}
	return set;
}

/**
 * The condition, over `posting_classifications` left-joined to postings,
 * that a posting needs classifying: never classified, classified by an older
 * version, or (when Jev is available) left for Jev.
 */
export function needsClassifying(jevAvailable: boolean): SQL {
	const conditions: SQL[] = [
		isNull(postingClassifications.postingId),
		lt(postingClassifications.version, CLASSIFIER_VERSION),
	];
	if (jevAvailable) conditions.push(sql`${postingClassifications.needsJev}`);
	return or(...conditions) as SQL;
}
