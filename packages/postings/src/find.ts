// Finding stored postings by an address (L17, ST3): a submission entered by
// hand has a form link but no posting. This finds the raw rows that link
// names, whether or not an enabled filter matches them, so the submission can
// point at one. Only the link's text is read; nothing is fetched.

import { and, asc, eq, inArray, like, or, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { atsJobOf } from "./merge.ts";
import { rawPostings } from "./tables.ts";

/** The most rows one lookup returns. */
export const FIND_BY_LINK_LIMIT = 20;
/** The most candidate rows SQL hands to the exact comparison (many jobs may share one path). */
const CANDIDATES = 1000;

export type LinkMatch = {
	id: number;
	source: string;
	title: string;
	company: string;
	url: string;
	applyUrl: string | null;
	/** `ats`: the same Greenhouse, Lever or Ashby job; `url`: the same page address. */
	matchedBy: "ats" | "url";
	expired: boolean;
};

/** Query parameters that only track where a click came from. */
const TRACKING = /^(utm_.*|gh_src|ref|source|src|lever-source|lever-origin)$/i;

/**
 * A page address as compared here: http and https alike, the host in lower
 * case, no fragment, no trailing slash, no tracking parameters, the other
 * parameters sorted. Null when `link` is not an http or https address.
 */
export function pageKey(link: string): string | null {
	if (!URL.canParse(link)) return null;
	const url = new URL(link);
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	const params = [...url.searchParams]
		.filter(([name]) => !TRACKING.test(name))
		.sort(([a, av], [b, bv]) =>
			a === b ? av.localeCompare(bv) : a.localeCompare(b),
		);
	const query = new URLSearchParams(params).toString();
	const path = url.pathname.replace(/\/+$/, "");
	return `${url.host}${path}${query === "" ? "" : `?${query}`}`;
}

/** The address without fragment, query and trailing slash: what SQL narrows by. */
function pageBase(link: string): string {
	const url = new URL(link);
	return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** `column` in lower case, without fragment, query and trailing slash, in SQL. */
function baseOf(column: SQL | typeof rawPostings.url): SQL {
	return sql`lower(rtrim(split_part(split_part(${column}, '#', 1), '?', 1), '/'))`;
}

/** The condition for "this row is the ATS job the link names", or null. */
function atsCondition(link: string): SQL | null {
	const job = atsJobOf(link);
	if (job === null) return null;
	if (job.system === "greenhouse") {
		// The feed stores `<board>:<id>`; Greenhouse job IDs are unique on their own.
		return and(
			eq(rawPostings.source, "greenhouse"),
			or(
				eq(rawPostings.sourcePostingId, job.id),
				like(rawPostings.sourcePostingId, `%:${job.id}`),
			),
		) as SQL;
	}
	return and(
		eq(rawPostings.source, job.system),
		sql`lower(${rawPostings.sourcePostingId}) = ${job.id}`,
	) as SQL;
}

/**
 * The stored postings an address names, expired ones included (marked), in
 * `raw_postings`: the ATS job it points at, then rows whose page or apply
 * link is the same address. At most `FIND_BY_LINK_LIMIT`, ATS matches first.
 */
export async function findByLink(
	db: Pick<PostgresJsDatabase, "select">,
	link: string,
): Promise<LinkMatch[]> {
	const ats = atsCondition(link);
	const key = pageKey(link);
	// SQL narrows by the bare address (either scheme); the key decides below.
	const bases =
		key === null
			? []
			: [
					pageBase(link),
					pageBase(link).replace(/^https?:/, (scheme) =>
						scheme === "https:" ? "http:" : "https:",
					),
				].map((base) => base.toLowerCase());
	const byUrl =
		key === null
			? null
			: (or(
					inArray(baseOf(rawPostings.url), bases),
					inArray(baseOf(sql`${rawPostings.applyUrl}`), bases),
				) as SQL);
	const conditions = [ats, byUrl].filter((c): c is SQL => c !== null);
	if (conditions.length === 0) return [];
	const isAts = ats ?? sql`false`;
	const rows = await db
		.select({
			id: rawPostings.id,
			source: rawPostings.source,
			title: rawPostings.title,
			company: rawPostings.company,
			url: rawPostings.url,
			applyUrl: rawPostings.applyUrl,
			ats: sql<boolean>`(${isAts})`,
			expiredAt: rawPostings.expiredAt,
		})
		.from(rawPostings)
		.where(or(...conditions))
		// Postgres refuses a constant in ORDER BY, so only a real condition sorts.
		.orderBy(...(ats === null ? [] : [sql`(${ats}) desc`]), asc(rawPostings.id))
		.limit(CANDIDATES);
	const samePage = (address: string | null) =>
		address !== null && key !== null && pageKey(address) === key;
	return rows
		.filter((row) => row.ats || samePage(row.url) || samePage(row.applyUrl))
		.slice(0, FIND_BY_LINK_LIMIT)
		.map(({ ats: atsMatch, expiredAt, ...row }) => ({
			...row,
			matchedBy: atsMatch ? "ats" : "url",
			expired: expiredAt !== null,
		}));
}
