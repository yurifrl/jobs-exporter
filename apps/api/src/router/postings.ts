import {
	CLASSIFIER_VERSION,
	KNOWN_SKILLS,
	postingClassifications,
} from "@exporter/classify";
import type {
	MatchedFilter,
	Plugin,
	PostingClassification,
	PostingSummary,
	PostingsFilter,
} from "@exporter/contract";
import {
	filterPostings,
	filters,
	postingsToLink,
	writeLinks,
} from "@exporter/filters";
import {
	findByLink,
	OPEN_TO_BRAZIL,
	postings,
	rawPostings,
	setKeep,
} from "@exporter/postings";
import { plugins, runs } from "@exporter/runs";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import {
	and,
	asc,
	count,
	desc,
	eq,
	getTableColumns,
	getViewSelectedFields,
	gte,
	ilike,
	inArray,
	isNotNull,
	isNull,
	ne,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as z from "zod";
import { type StartClassify, StartFailed } from "../temporal.ts";
import { os } from "./base.ts";
import { BY_JEV } from "./classifier.ts";

type PostingRow = typeof rawPostings.$inferSelect;

/** Every column of the `postings` view but the description, `filter_ids` and `expired_at` (null in the view), which lists never return. */
const {
	description: _description,
	filterIds: _filterIds,
	expiredAt: _expiredAt,
	...summaryColumns
} = getViewSelectedFields(postings);

/**
 * How many postings share the row's job, the row included (D34, D51). The
 * outer column is written out in full: drizzle leaves a column unqualified in
 * a one-table select, where it would name the inner table.
 */
const jobPostingsCount = sql<number>`(select count(*)::int from ${postings} as same_job where same_job.job_id = "postings"."job_id")`;

export function toPostingSummary(
	row: Omit<PostingRow, "description" | "expiredAt">,
): PostingSummary {
	return {
		id: row.id,
		jobId: row.jobId,
		source: row.source,
		sourcePostingId: row.sourcePostingId,
		url: row.url,
		applyUrl: row.applyUrl,
		title: row.title,
		company: row.company,
		locationText: row.locationText,
		workplace: row.workplace,
		postedAt: row.postedAt?.toISOString() ?? null,
		postedPrecision: row.postedPrecision,
		payMin: row.payMin,
		payMax: row.payMax,
		payCurrency: row.payCurrency,
		payText: row.payText,
		remoteScope: row.remoteScope,
		payYearlyUsd: row.payYearlyUsd,
		firstSeenAt: row.firstSeenAt.toISOString(),
		lastSeenAt: row.lastSeenAt.toISOString(),
		keep: row.keep,
	};
}

/** `%` and `_` match themselves in a LIKE pattern built from this. */
function likeEscape(text: string): string {
	return text.replaceAll(/[\\%_]/g, (c) => `\\${c}`);
}

/** Every word appears in the title or the company, ignoring case. */
function textFilter(text: string): SQL[] {
	return text
		.split(/\s+/)
		.filter((word) => word !== "")
		.map((word) => {
			const pattern = `%${likeEscape(word)}%`;
			return or(
				ilike(postings.title, pattern),
				ilike(postings.company, pattern),
			) as SQL;
		});
}

/**
 * `postedSince` as a time: a day starts at midnight in the app's time zone;
 * a time with an offset is taken as it is.
 */
function sinceFilter(since: string, timeZone: string): SQL {
	const at = /^\d{4}-\d{2}-\d{2}$/.test(since)
		? sql`(${since}::timestamp at time zone ${timeZone})`
		: sql`${since}::timestamptz`;
	return sql`${postings.postedAt} >= ${at}`;
}

/** The shared posting filters, as `postings.list` and the stats read them. */
export type PostingsFilterValues = z.output<typeof PostingsFilter>;

/** The scopes `openToBrazil=yes` keeps (D64, proposed). */
const OPEN_TO_BRAZIL_SQL = sql.raw(
	OPEN_TO_BRAZIL.map((scope) => `'${scope}'`).join(", "),
);

/** The WHERE clause for the shared posting filters; undefined when none is set. */
export function postingsFilter(
	input: PostingsFilterValues,
	timeZone: string,
): SQL | undefined {
	const where: SQL[] = [];
	if (input.filterId !== undefined) {
		where.push(sql`${postings.filterIds} @> array[${input.filterId}::integer]`);
	}
	if (input.source !== undefined) {
		where.push(eq(postings.source, input.source));
	}
	if (input.text !== undefined) {
		where.push(...textFilter(input.text));
	}
	if (input.skill !== undefined) {
		// The classifier's skills (D71, proposed): the names stats.topSkills returns.
		const skill = input.skill.trim().toLowerCase();
		if (!KNOWN_SKILLS.includes(skill)) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Unknown skill "${input.skill}": use a name stats.topSkills returns`,
			});
		}
		where.push(
			classified(
				sql`${postingClassifications.skills} @> ${toTextArray([skill])}`,
			),
		);
	}
	if (input.workplace !== undefined) {
		where.push(eq(postings.workplace, input.workplace));
	}
	if (input.postedSince !== undefined) {
		where.push(sinceFilter(input.postedSince, timeZone));
	}
	if (input.openToBrazil === "yes") {
		where.push(sql`${postings.remoteScope} in (${OPEN_TO_BRAZIL_SQL})`);
	} else if (input.openToBrazil === "no") {
		where.push(sql`${postings.remoteScope} not in (${OPEN_TO_BRAZIL_SQL})`);
	}
	if (input.remoteScope !== undefined) {
		where.push(eq(postings.remoteScope, input.remoteScope));
	}
	if (input.keep === "yes") {
		where.push(eq(postings.keep, true));
	} else if (input.keep === "no") {
		where.push(eq(postings.keep, false));
	}
	if (input.hasPay === "yes") {
		where.push(
			or(isNotNull(postings.payMin), isNotNull(postings.payMax)) as SQL,
		);
	} else if (input.hasPay === "no") {
		where.push(and(isNull(postings.payMin), isNull(postings.payMax)) as SQL);
	}
	if (input.minPayUsd !== undefined) {
		where.push(gte(postings.payYearlyUsd, input.minPayUsd));
	}
	where.push(...classificationFilter(input));
	return and(...where);
}

/** The classification of the row's posting matches `condition`. */
function classified(condition: SQL): SQL {
	return sql`exists (select 1 from ${postingClassifications} where ${postingClassifications.postingId} = ${postings.id} and ${condition})`;
}

/**
 * The classifier's filters (D70, proposed). A posting not classified yet
 * matches none of them but the lenient two, `brazil=open` and
 * `degree=not-strict`, which keep what is not plainly ruled out.
 */
function classificationFilter(input: PostingsFilterValues): SQL[] {
	const c = postingClassifications;
	const where: SQL[] = [];
	if (input.brazil === "open") {
		where.push(sql`not ${classified(eq(c.brazil, "no"))}`);
	} else if (input.brazil !== undefined) {
		where.push(classified(eq(c.brazil, input.brazil)));
	}
	if (input.degree === "not-strict") {
		// Lenient, like `brazil=open`: only a plain requirement drops a posting.
		where.push(sql`not ${classified(eq(c.degree, "strict"))}`);
	} else if (input.degree !== undefined) {
		where.push(classified(eq(c.degree, input.degree)));
	}
	if (input.hiringModel !== undefined) {
		where.push(classified(eq(c.hiringModel, input.hiringModel)));
	}
	if (input.seniority !== undefined) {
		where.push(classified(eq(c.seniority, input.seniority)));
	}
	if (input.roleFamily !== undefined) {
		where.push(classified(eq(c.roleFamily, input.roleFamily)));
	}
	if (input.skills !== undefined) {
		const wanted = input.skills.split(",");
		where.push(classified(sql`${c.skills} @> ${toTextArray(wanted)}`));
	}
	if (input.maxYears !== undefined) {
		where.push(
			classified(
				or(isNull(c.yearsMin), sql`${c.yearsMin} <= ${input.maxYears}`) as SQL,
			),
		);
	}
	if (input.classifierState === "unclassified") {
		where.push(sql`not ${classified(sql`true`)}`);
	} else if (input.classifierState === "stale") {
		where.push(classified(sql`${c.version} < ${CLASSIFIER_VERSION}`));
	} else if (input.classifierState === "waiting-jev") {
		where.push(classified(sql`${c.needsJev}`));
	} else if (input.classifierState === "jev") {
		where.push(classified(BY_JEV));
	} else if (input.classifierState === "rules-only") {
		where.push(classified(sql`not ${BY_JEV}`));
	}
	if (input.nearBrazilTime === "yes") {
		// GMT-3, give or take 3 hours: the range [-6, 0] meets the posting's.
		where.push(
			classified(
				or(isNull(c.tzMin), sql`(${c.tzMin} <= 0 and ${c.tzMax} >= -6)`) as SQL,
			),
		);
	}
	return where;
}

/** A Postgres text array parameter. */
function toTextArray(values: string[]): SQL {
	return sql`array[${sql.join(
		values.map((v) => sql`${v}`),
		sql`, `,
	)}]::text[]`;
}

type ClassificationRow = typeof postingClassifications.$inferSelect;

export function toPostingClassification(
	row: ClassificationRow,
): PostingClassification {
	return {
		workplace: row.workplace,
		remoteScope: row.remoteScope,
		brazil: row.brazil,
		brazilReason: row.brazilReason,
		degree: row.degree,
		hiringModel: row.hiringModel,
		seniority: row.seniority,
		roleFamily: row.roleFamily,
		yearsMin: row.yearsMin,
		tzMin: row.tzMin,
		tzMax: row.tzMax,
		skills: row.skills,
		evidence: row.evidence as Record<string, string>,
		classifiedBy: row.classifiedBy as Record<string, "rules" | "jev">,
		jevModel: row.jevModel,
		classifiedAt: row.classifiedAt.toISOString(),
	};
}

/** The classifications of these postings, by posting ID. */
async function classificationsOf(
	db: PostgresJsDatabase,
	postingIds: number[],
): Promise<Map<number, PostingClassification>> {
	if (postingIds.length === 0) return new Map();
	const rows = await db
		.select()
		.from(postingClassifications)
		.where(inArray(postingClassifications.postingId, postingIds));
	return new Map(
		rows.map((row) => [row.postingId, toPostingClassification(row)]),
	);
}

/**
 * Links stored postings of a feed source to a filter (`filters.run` for a
 * feed source; nothing is fetched). Returns how many links are new.
 */
export async function linkFeedPostings(
	db: PostgresJsDatabase,
	link: {
		filter: {
			id: number;
			title: string;
			workplace: "remote" | "any";
		};
		source: string;
		runId: number;
	},
): Promise<number> {
	const rows = await db
		.select({
			id: rawPostings.id,
			title: rawPostings.title,
			workplace: rawPostings.workplace,
		})
		.from(rawPostings)
		.where(
			and(eq(rawPostings.source, link.source), isNull(rawPostings.expiredAt)),
		);
	const matched = postingsToLink(
		link.filter,
		rows.map((row) => ({ ...row, fromFeed: true })),
	);
	return writeLinks(db, {
		filterId: link.filter.id,
		postings: matched,
		runId: link.runId,
	});
}

/**
 * Removes the links of `filter` made by local linking (a feed sync or a
 * `local_link` run) that its rules no longer give: the posting's title or
 * workplace does not pass, or the filter no longer covers the posting's
 * source. Links from a provider run (`search` runs) are never removed: they
 * are the provider's own match, loose or not. Returns how many links were
 * removed.
 */
export async function pruneLocalLinks(
	db: PostgresJsDatabase,
	filter: {
		id: number;
		title: string;
		workplace: "remote" | "any";
		/** Null for a global filter; else the one source it exists on. */
		source: string | null;
	},
): Promise<number> {
	const rows = await db
		.select({
			id: rawPostings.id,
			title: rawPostings.title,
			workplace: rawPostings.workplace,
			source: rawPostings.source,
		})
		.from(filterPostings)
		.innerJoin(runs, eq(runs.id, filterPostings.firstRunId))
		.innerJoin(rawPostings, eq(rawPostings.id, filterPostings.postingId))
		.where(
			and(
				eq(filterPostings.filterId, filter.id),
				inArray(runs.kind, ["feed_sync", "local_link"]),
				isNull(rawPostings.expiredAt),
			),
		);
	const covered = rows.filter(
		(row) => filter.source === null || filter.source === row.source,
	);
	const keep = new Set(
		postingsToLink(
			filter,
			covered.map((row) => ({ ...row, fromFeed: true })),
		).map((row) => row.id),
	);
	const drop = rows.filter((row) => !keep.has(row.id)).map((row) => row.id);
	if (drop.length === 0) return 0;
	const deleted = await db
		.delete(filterPostings)
		.where(
			and(
				eq(filterPostings.filterId, filter.id),
				inArray(filterPostings.postingId, drop),
			),
		)
		.returning({ postingId: filterPostings.postingId });
	return deleted.length;
}

/** The filters a posting is linked to, and how each link was made. */
async function matchedFilters(
	db: PostgresJsDatabase,
	postingId: number,
): Promise<MatchedFilter[]> {
	const rows = await db
		.select({
			id: filters.id,
			title: filters.title,
			source: filters.source,
			enabled: filters.enabled,
			loose: filterPostings.loose,
			kind: runs.kind,
			runId: runs.id,
			plugin: runs.plugin,
			linkedAt: runs.startedAt,
		})
		.from(filterPostings)
		.innerJoin(filters, eq(filters.id, filterPostings.filterId))
		.innerJoin(runs, eq(runs.id, filterPostings.firstRunId))
		.where(eq(filterPostings.postingId, postingId))
		.orderBy(asc(runs.startedAt), asc(filters.id));
	return rows.map(({ kind, linkedAt, ...row }) => ({
		...row,
		how: kind === "search" ? "provider" : "local",
		linkedAt: linkedAt.toISOString(),
	}));
}

export function postingsRouter(deps: {
	db: PostgresJsDatabase;
	timeZone: string;
	startClassify: StartClassify;
}) {
	const { db } = deps;
	return {
		list: os.postings.list.handler(async ({ input }) => {
			const filter = postingsFilter(input, deps.timeZone);

			const [rows, [total]] = await Promise.all([
				db
					.select({ ...summaryColumns, jobPostings: jobPostingsCount })
					.from(postings)
					.where(filter)
					.orderBy(
						...(input.sort === "pay"
							? [sql`${postings.payYearlyUsd} desc nulls last`]
							: []),
						sql`${postings.postedAt} desc nulls last`,
						desc(postings.id),
					)
					.limit(input.limit)
					.offset((input.page - 1) * input.limit),
				db.select({ total: count() }).from(postings).where(filter),
			]);
			const classifications = await classificationsOf(
				db,
				rows.map((row) => row.id),
			);
			return {
				postings: rows.map((row) => ({
					...toPostingSummary(row),
					jobPostings: row.jobPostings,
					classification: classifications.get(row.id) ?? null,
				})),
				page: input.page,
				limit: input.limit,
				total: total?.total ?? 0,
			};
		}),

		get: os.postings.get.handler(async ({ input }) => {
			const [visible] = await db
				.select()
				.from(postings)
				.where(eq(postings.id, input.id));
			// A posting a submission points at stays readable by its ID when no
			// enabled filter links it any more (D72). This is the one read of a
			// raw row outside fetching and matching: the submission needs the
			// posting it was made from, and the row never expires while it
			// exists (`notInASubmission`, retention.ts).
			const [held] = visible
				? []
				: await db
						.select(getTableColumns(rawPostings))
						.from(rawPostings)
						.where(
							and(
								eq(rawPostings.id, input.id),
								sql`exists (select 1 from ${submissions} where ${submissions.postingId} = ${input.id})`,
							),
						);
			const row: PostingRow | undefined = visible ?? held;
			if (!row) {
				throw new ORPCError("NOT_FOUND", {
					message: `No posting with ID ${input.id}`,
				});
			}
			const sameJob = await db
				.select(summaryColumns)
				.from(postings)
				.where(and(eq(postings.jobId, row.jobId), ne(postings.id, row.id)))
				.orderBy(asc(postings.id));
			const classifications = await classificationsOf(db, [
				row.id,
				...sameJob.map((p) => p.id),
			]);
			return {
				posting: {
					...toPostingSummary(row),
					classification: classifications.get(row.id) ?? null,
					description: row.description,
				},
				matchedFilters: await matchedFilters(db, row.id),
				sameJob: sameJob.map((p) => ({
					...toPostingSummary(p),
					classification: classifications.get(p.id) ?? null,
				})),
			};
		}),

		keep: os.postings.keep.handler(async ({ input }) => {
			// Only a posting (the view) can be kept or unkept, as for every
			// other operation: an expired or unmatched row is not one.
			const [row] = await db
				.select({ id: postings.id })
				.from(postings)
				.where(eq(postings.id, input.id));
			if (!row) {
				throw new ORPCError("NOT_FOUND", {
					message: `No posting with ID ${input.id}`,
				});
			}
			await setKeep(db, row.id, input.keep);
			return { id: row.id, keep: input.keep };
		}),

		findByUrl: os.postings.findByUrl.handler(async ({ input }) => {
			// Raw rows, matched by a filter or not (L17): a submission entered by
			// hand needs the posting its form link names, even one no enabled
			// filter matches. The view and `submissions` add what each row is.
			const found = await findByLink(db, input.url);
			const ids = found.map((p) => p.id);
			const [inView, pointing] =
				ids.length === 0
					? [[], []]
					: await Promise.all([
							db
								.select({ id: postings.id })
								.from(postings)
								.where(inArray(postings.id, ids)),
							db
								.select({
									id: submissions.id,
									postingId: submissions.postingId,
								})
								.from(submissions)
								.where(inArray(submissions.postingId, ids))
								.orderBy(asc(submissions.id)),
						]);
			const matched = new Set(inView.map((row) => row.id));
			return {
				postings: found.map((posting) => ({
					...posting,
					matchesFilter: matched.has(posting.id),
					submissionIds: pointing
						.filter((row) => row.postingId === posting.id)
						.map((row) => row.id),
				})),
			};
		}),

		classify: os.postings.classify.handler(async ({ input }) => {
			try {
				return await deps.startClassify({ all: input.all });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: `The classifier did not start${
						error instanceof StartFailed && !error.sent
							? " (Temporal is unreachable)"
							: ""
					}: ${message}`,
				});
			}
		}),
	};
}

type PluginRow = typeof plugins.$inferSelect;

export function toPlugin(row: PluginRow): Plugin {
	return {
		name: row.name,
		source: row.source,
		provider: row.provider,
		kind: row.loadError === null ? row.kind : null,
		lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
		lastError: row.lastError,
		loadError: row.loadError,
	};
}

export function pluginsRouter(db: PostgresJsDatabase) {
	return {
		list: os.plugins.list.handler(async () => {
			const rows = await db.select().from(plugins).orderBy(asc(plugins.name));
			return { plugins: rows.map(toPlugin) };
		}),
	};
}
