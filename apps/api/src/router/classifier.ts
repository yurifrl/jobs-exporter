// `classifier.status` (D70, proposed): what the Classifier page shows. How
// far classification has got, the sweep's progress from Temporal, what the
// classifier produced (each attribute's values, how many from Jev), and per
// role family how many postings fit Yuri. Counted in Postgres, one query per
// part.

import {
	ATTRIBUTES,
	CLASSIFIER_VERSION,
	postingClassifications as c,
	JEV_MODEL,
} from "@exporter/classify";
import type { ClassifierStatus } from "@exporter/contract";
import { postings } from "@exporter/postings";
import { searches, searchPostings } from "@exporter/searches";
import { type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { DescribeClassify } from "../temporal.ts";
import { os } from "./base.ts";

/**
 * The classifier covers only postings an enabled saved search matched
 * (Yuri, 2026-11-22), so the status counts those. `id` is the posting ID.
 */
function matched(id: SQL): SQL {
	return sql`exists (select 1 from ${searchPostings} join ${searches} on ${searches.id} = ${searchPostings.searchId} where ${searchPostings.postingId} = ${id} and ${searches.enabled})`;
}
const MATCHED_ROW = matched(sql`${c.postingId}`);

/** A classification with at least one value from Jev. */
export const BY_JEV = sql`${c.classifiedBy} @? '$.* ? (@ == "jev")'`;

/** Attribute name, its column, and its key in `classified_by` (null: never from Jev). */
const DISTRIBUTIONS: [string, SQL, string | null][] = [
	["brazil", sql`${c.brazil}`, null],
	["degree", sql`${c.degree}`, "degree"],
	["hiringModel", sql`${c.hiringModel}`, "hiringModel"],
	["seniority", sql`${c.seniority}`, "seniority"],
	["roleFamily", sql`${c.roleFamily}`, "roleFamily"],
	["workplace", sql`${c.workplace}`, "workplace"],
	["remoteScope", sql`${c.remoteScope}`, "remoteScope"],
];

const int = (value: unknown): number => Number(value ?? 0);

export function classifierRouter(deps: {
	db: PostgresJsDatabase;
	describeClassify: DescribeClassify;
}) {
	const { db } = deps;

	async function coverage(): Promise<ClassifierStatus["coverage"]> {
		const [row] = await db.execute<Record<string, unknown>>(sql`
			select
				count(*) as postings,
				count(${c.postingId}) as classified,
				count(*) filter (where ${c.postingId} is null) as unclassified,
				count(*) filter (where ${c.version} < ${CLASSIFIER_VERSION}) as stale,
				count(*) filter (where ${c.needsJev}) as waiting_jev,
				count(*) filter (where ${BY_JEV}) as with_jev,
				count(*) filter (where ${c.classifiedAt} > now() - interval '1 day') as last_day,
				max(${c.classifiedAt}) as last_classified_at,
				(select count(*) from ${postings}) as stored
			from ${postings}
			left join ${c} on ${c.postingId} = ${postings.id}
			where ${matched(sql`${postings.id}`)}`);
		const last = row?.last_classified_at;
		return {
			postings: int(row?.postings),
			stored: int(row?.stored),
			classified: int(row?.classified),
			unclassified: int(row?.unclassified),
			stale: int(row?.stale),
			waitingJev: int(row?.waiting_jev),
			withJev: int(row?.with_jev),
			lastDay: int(row?.last_day),
			lastClassifiedAt:
				last === null || last === undefined
					? null
					: new Date(last as string).toISOString(),
		};
	}

	async function attributes(): Promise<ClassifierStatus["attributes"]> {
		return Promise.all(
			DISTRIBUTIONS.map(async ([attribute, column, key]) => {
				const byJev =
					key === null
						? sql`0`
						: sql`count(*) filter (where ${c.classifiedBy} ->> ${key} = 'jev')`;
				const rows = await db.execute<Record<string, unknown>>(sql`
					select ${column} as value, count(*) as postings, ${byJev} as by_jev
					from ${c} where ${MATCHED_ROW} group by 1 order by 2 desc, 1`);
				return {
					attribute,
					values: rows.map((r) => ({
						value: String(r.value),
						postings: int(r.postings),
						byJev: int(r.by_jev),
					})),
				};
			}),
		);
	}

	async function stated(): Promise<ClassifierStatus["stated"]> {
		const [row] = await db.execute<Record<string, unknown>>(sql`
			select
				count(*) filter (where ${c.yearsMin} is not null) as years,
				count(*) filter (where ${c.tzMin} is not null) as tz,
				count(*) filter (where cardinality(${c.skills}) > 0) as skills
			from ${c} where ${MATCHED_ROW}`);
		return {
			yearsMin: int(row?.years),
			timezone: int(row?.tz),
			skills: int(row?.skills),
		};
	}

	async function jev(): Promise<ClassifierStatus["jev"]> {
		const parts = ATTRIBUTES.map(
			(key) => sql`select ${key} as attribute,
				count(*) filter (where ${c.classifiedBy} ->> ${key} = 'jev') as answers,
				avg((${c.confidence} ->> ${key})::float) filter (where ${c.classifiedBy} ->> ${key} = 'jev') as mean
				from ${c} where ${MATCHED_ROW}`,
		);
		const rows = await db.execute<Record<string, unknown>>(
			sql.join(parts, sql` union all `),
		);
		return rows.map((r) => ({
			attribute: String(r.attribute),
			answers: int(r.answers),
			meanConfidence:
				r.mean === null ? null : Math.round(Number(r.mean) * 1000) / 1000,
		}));
	}

	async function jevModels(): Promise<ClassifierStatus["jevModels"]> {
		const rows = await db.execute<Record<string, unknown>>(sql`
			select ${c.jevModel} as model, count(*) as postings from ${c}
			where ${c.jevModel} is not null and ${MATCHED_ROW} group by 1 order by 2 desc`);
		return rows.map((r) => ({
			model: String(r.model),
			postings: int(r.postings),
		}));
	}

	async function byRole(): Promise<ClassifierStatus["byRole"]> {
		const fit = sql`(${c.brazil} <> 'no' and ${c.degree} <> 'strict')`;
		const rows = await db.execute<Record<string, unknown>>(sql`
			select
				${c.roleFamily} as role_family,
				count(*) as postings,
				count(*) filter (where ${c.brazil} <> 'no') as brazil_open,
				count(*) filter (where ${c.degree} = 'strict') as strict_degree,
				count(*) filter (where ${fit}) as fit,
				count(*) filter (where ${postings.payYearlyUsd} is not null) as with_pay,
				percentile_cont(0.5) within group (order by ${postings.payYearlyUsd})
					filter (where ${fit} and ${postings.payYearlyUsd} is not null) as fit_median
			from ${c} join ${postings} on ${postings.id} = ${c.postingId}
			where ${MATCHED_ROW}
			group by 1 order by count(*) filter (where ${fit}) desc, 2 desc`);
		return rows.map((r) => ({
			roleFamily: String(r.role_family),
			postings: int(r.postings),
			brazilOpen: int(r.brazil_open),
			strictDegree: int(r.strict_degree),
			fit: int(r.fit),
			withPay: int(r.with_pay),
			fitMedianUsd:
				r.fit_median === null ? null : Math.round(Number(r.fit_median)),
		}));
	}

	return {
		status: os.classifier.status.handler(async () => {
			const [cov, sweep, attrs, st, j, models, roles] = await Promise.all([
				coverage(),
				deps.describeClassify(),
				attributes(),
				stated(),
				jev(),
				jevModels(),
				byRole(),
			]);
			return {
				version: CLASSIFIER_VERSION,
				jevModel: JEV_MODEL,
				coverage: cov,
				sweep,
				attributes: attrs,
				stated: st,
				jev: j,
				jevModels: models,
				byRole: roles,
			};
		}),
	};
}
