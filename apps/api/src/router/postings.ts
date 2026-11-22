import {
	CLASSIFIER_VERSION,
	KNOWN_SKILLS,
	postingClassifications,
} from "@exporter/classify";
import type {
	MatchedSearch,
	Plugin,
	PostingClassification,
	PostingSummary,
	PostingsFilter,
} from "@exporter/contract";
import { OPEN_TO_BRAZIL, postings } from "@exporter/postings";
import { plugins, runs } from "@exporter/runs";
import {
	postingsToLink,
	searches,
	searchPostings,
	writeLinks,
} from "@exporter/searches";
import { ORPCError } from "@orpc/server";
import {
	and,
	asc,
	count,
	desc,
	eq,
	getTableColumns,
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

type PostingRow = typeof postings.$inferSelect;

/** Every column but the description, which lists never return. */
const { description: _description, ...summaryColumns } =
	getTableColumns(postings);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many postings share the row's job, the row included (D34, D51). The
 * outer column is written out in full: drizzle leaves a column unqualified in
 * a one-table select, where it would name the inner table.
 */
const jobPostingsCount = sql<number>`(select count(*)::int from ${postings} as same_job where same_job.job_id = "postings"."job_id")`;

export function toPostingSummary(
	row: Omit<PostingRow, "description">,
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
	if (input.searchId !== undefined) {
		where.push(
			sql`exists (select 1 from ${searchPostings} where ${searchPostings.postingId} = ${postings.id} and ${searchPostings.searchId} = ${input.searchId})`,
		);
	} else if (input.scope !== "all") {
		where.push(
			sql`exists (select 1 from ${searchPostings} join ${searches} on ${searches.id} = ${searchPostings.searchId} where ${searchPostings.postingId} = ${postings.id} and ${searches.enabled})`,
		);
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
 * Links stored postings of a feed source to a search (`searches.run` for a
 * feed source; nothing is fetched). Returns how many links are new.
 */
export async function linkFeedPostings(
	db: PostgresJsDatabase,
	link: {
		search: {
			id: number;
			title: string;
			remote: "only" | "any";
			maxAgeDays: number;
		};
		source: string;
		runId: number;
		now: Date;
	},
): Promise<number> {
	const oldest = new Date(link.now.getTime() - link.search.maxAgeDays * DAY_MS);
	const rows = await db
		.select({
			id: postings.id,
			title: postings.title,
			workplace: postings.workplace,
			postedAt: postings.postedAt,
		})
		.from(postings)
		.where(
			and(
				eq(postings.source, link.source),
				or(isNull(postings.postedAt), gte(postings.postedAt, oldest)),
			),
		);
	const matched = postingsToLink(
		link.search,
		rows.map((row) => ({ ...row, fromFeed: true })),
		link.now,
	);
	return writeLinks(db, {
		searchId: link.search.id,
		postingIds: matched.map((p) => p.id),
		runId: link.runId,
	});
}

/**
 * Removes the links of `search` made by local linking (a feed sync or a
 * `local_link` run) that its rules no longer give: the posting's title or
 * workplace does not pass (rules 2 and 4), or the search no longer covers the
 * posting's source. Age is not checked: a posting that grew old stays linked.
 * Links from a provider run (`search` runs) are never removed: they are the
 * provider's own match. Returns how many links were removed.
 */
export async function pruneLocalLinks(
	db: PostgresJsDatabase,
	search: {
		id: number;
		title: string;
		remote: "only" | "any";
		sources: readonly string[];
	},
): Promise<number> {
	const rows = await db
		.select({
			id: postings.id,
			title: postings.title,
			workplace: postings.workplace,
			postedAt: postings.postedAt,
			source: postings.source,
		})
		.from(searchPostings)
		.innerJoin(runs, eq(runs.id, searchPostings.firstRunId))
		.innerJoin(postings, eq(postings.id, searchPostings.postingId))
		.where(
			and(
				eq(searchPostings.searchId, search.id),
				inArray(runs.kind, ["feed_sync", "local_link"]),
			),
		);
	const covered = rows.filter(
		(row) => search.sources.length === 0 || search.sources.includes(row.source),
	);
	const keep = new Set(
		postingsToLink(
			// Age is left out: maxAgeDays is effectively unlimited here.
			{ title: search.title, remote: search.remote, maxAgeDays: 1e6 },
			covered.map((row) => ({ ...row, postedAt: null, fromFeed: true })),
			new Date(),
		).map((row) => row.id),
	);
	const drop = rows.filter((row) => !keep.has(row.id)).map((row) => row.id);
	if (drop.length === 0) return 0;
	const deleted = await db
		.delete(searchPostings)
		.where(
			and(
				eq(searchPostings.searchId, search.id),
				inArray(searchPostings.postingId, drop),
			),
		)
		.returning({ postingId: searchPostings.postingId });
	return deleted.length;
}

/** The searches a posting is linked to, and how each link was made. */
async function matchedSearches(
	db: PostgresJsDatabase,
	postingId: number,
): Promise<MatchedSearch[]> {
	const rows = await db
		.select({
			id: searches.id,
			identifier: searches.identifier,
			title: searches.title,
			enabled: searches.enabled,
			kind: runs.kind,
			runId: runs.id,
			plugin: runs.plugin,
			linkedAt: runs.startedAt,
		})
		.from(searchPostings)
		.innerJoin(searches, eq(searches.id, searchPostings.searchId))
		.innerJoin(runs, eq(runs.id, searchPostings.firstRunId))
		.where(eq(searchPostings.postingId, postingId))
		.orderBy(asc(runs.startedAt), asc(searches.id));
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
			const [row] = await db
				.select()
				.from(postings)
				.where(eq(postings.id, input.id));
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
				matchedSearches: await matchedSearches(db, row.id),
				sameJob: sameJob.map((p) => ({
					...toPostingSummary(p),
					classification: classifications.get(p.id) ?? null,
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
