// Linking postings to filters. See "Linking postings to filters" in
// docs/designs/exporter-v1.md. One rule set for every source (D72):
//
// 1. Workplace: with `remote`, a posting labelled `onsite` or `hybrid` is
//    not linked; `remote` and `unknown` are. With `any`, nothing is dropped.
// 2. Title: every word of the filter's title appears as a whole word in the
//    posting's title, in any order, ignoring case (`titleMatches`). Small
//    words ("of", "and") in the filter's title are not required; a plural
//    role noun counts as its singular; a few common abbreviations count as
//    what they stand for (SRE and Site Reliability Engineer, Sr and Senior,
//    ...). A feed posting that fails the rule is not linked. A posting a
//    search plugin returned for the filter (LinkedIn, Wellfound) is always
//    linked, and when it fails the rule the link is `loose`. An empty title
//    holds no word, so every posting passes: the accept-everything filter of
//    a source (`filters.source` set).
// 3. Location is never used to drop a posting, and neither is age: the
//    filter's maximum age only limits what a paid provider is asked for.

import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	type FilterWorkplace,
	filterDismissals,
	filterPostings,
} from "./tables.ts";

/** What the rules read from a filter. */
export type LinkFilter = {
	title: string;
	workplace: FilterWorkplace;
};

/**
 * What the rules read from a posting. A plain object, so this package does not
 * depend on `@exporter/postings`.
 */
export type LinkPosting = {
	id: number;
	title: string;
	workplace: "remote" | "hybrid" | "onsite" | "unknown";
	/** Never read: location never drops a posting. */
	locationText?: string | null;
	/**
	 * True for a posting from a feed source: when its title fails the rule it
	 * is not linked. False for one a search plugin returned for the filter:
	 * it is linked, as a loose match.
	 */
	fromFeed: boolean;
};

/**
 * The postings that link to `filter`, in the order given, each with whether
 * the link is loose (the title rule failed on a posting a search plugin
 * returned). Pure.
 */
export function postingsToLink<P extends LinkPosting>(
	filter: LinkFilter,
	postings: readonly P[],
): (P & { loose: boolean })[] {
	const titleWords = searchWords(filter.title);
	const linked: (P & { loose: boolean })[] = [];
	for (const posting of postings) {
		if (
			filter.workplace === "remote" &&
			(posting.workplace === "onsite" || posting.workplace === "hybrid")
		) {
			continue;
		}
		const have = titleWordSet(posting.title);
		const matches = titleWords.every((word) => have.has(word));
		if (!matches && posting.fromFeed) continue;
		linked.push({ ...posting, loose: !matches });
	}
	return linked;
}

/** Words of a filter's title a posting's title need not contain. */
const SMALL_WORDS = new Set([
	"a",
	"an",
	"and",
	"at",
	"for",
	"in",
	"of",
	"on",
	"or",
	"the",
	"to",
	"with",
]);

/**
 * Abbreviations and what they stand for, as lower-case words. A posting's
 * title holding either side holds the other too, so the filter "SRE" finds
 * "Site Reliability Engineer" and the filter "Site Reliability Engineer"
 * finds "Sr. SRE".
 */
const SAME_AS: readonly (readonly [string, readonly string[]])[] = [
	["sre", ["site", "reliability", "engineer"]],
	["sre", ["site", "reliability", "engineering"]],
	["swe", ["software", "engineer"]],
	// "snr" first, so that "Snr" gives "senior" and then "sr".
	["snr", ["senior"]],
	["sr", ["senior"]],
	["jr", ["junior"]],
	["mgr", ["manager"]],
	["vp", ["vice", "president"]],
	["ml", ["machine", "learning"]],
	["ai", ["artificial", "intelligence"]],
	["qa", ["quality", "assurance"]],
	["devops", ["dev", "ops"]],
	["frontend", ["front", "end"]],
	["backend", ["back", "end"]],
	["fullstack", ["full", "stack"]],
];

/**
 * Role nouns whose plural counts as the singular ("Kotlin Engineers"). Only
 * these: "Platforms" in "Engineer, Compute Platforms" is not a platform role.
 */
const ROLE_NOUNS = new Set([
	"engineer",
	"developer",
	"architect",
	"manager",
	"designer",
	"analyst",
	"scientist",
	"administrator",
	"specialist",
	"consultant",
	"lead",
	"director",
	"recruiter",
	"sre",
]);

/** Lower-cased runs of letters and digits. */
function words(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The words of a filter's title a posting's title must hold. */
function searchWords(title: string): string[] {
	const all = words(title);
	const kept = all.filter((word) => !SMALL_WORDS.has(word));
	return kept.length > 0 ? kept : all;
}

/**
 * The words a posting's title holds: its own, the singular of each plural,
 * and each side of an abbreviation (`SAME_AS`) whose other side it holds.
 */
function titleWordSet(title: string): Set<string> {
	const list = words(title);
	const singular = list.map((word) =>
		word.endsWith("s") && ROLE_NOUNS.has(word.slice(0, -1))
			? word.slice(0, -1)
			: word,
	);
	const have = new Set([...list, ...singular]);
	const own = new Set(singular);
	for (const [short, long] of SAME_AS) {
		// Only an abbreviation the title itself holds is spelled out, so
		// "Site Reliability Engineering" gives "sre" but not "engineer".
		if (own.has(short)) {
			for (const word of long) have.add(word);
		} else if (
			long.length === 1
				? have.has(long[0] as string)
				: holdsPhrase(singular, long)
		) {
			have.add(short);
		}
	}
	return have;
}

/** Whether `phrase` appears in `list` as consecutive words. */
function holdsPhrase(list: readonly string[], phrase: readonly string[]) {
	for (let i = 0; i + phrase.length <= list.length; i++) {
		if (phrase.every((word, j) => list[i + j] === word)) return true;
	}
	return false;
}

/** Rule 2: whether a posting's title matches a filter's title. Pure. */
export function titleMatches(filterTitle: string, postingTitle: string) {
	const have = titleWordSet(postingTitle);
	return searchWords(filterTitle).every((word) => have.has(word));
}

/** Rows per insert, to stay under Postgres' limit on bind parameters. */
const INSERT_CHUNK = 4000;

/**
 * Writes `filter_postings` rows. Safe to repeat: an existing link is left as
 * it is, so it keeps its `first_run_id` and `loose`. A posting the filter's
 * `filter_dismissals` hold is skipped, whoever asks. Returns how many links
 * are new.
 */
export async function writeLinks(
	db: PostgresJsDatabase,
	link: {
		filterId: number;
		postings: readonly { id: number; loose?: boolean }[];
		runId: number;
	},
): Promise<number> {
	if (link.postings.length === 0) return 0;
	const dismissed = new Set(
		(
			await db
				.select({ postingId: filterDismissals.postingId })
				.from(filterDismissals)
				.where(eq(filterDismissals.filterId, link.filterId))
		).map((row) => row.postingId),
	);
	const wanted = new Map<number, boolean>();
	for (const posting of link.postings) {
		if (!dismissed.has(posting.id) && !wanted.has(posting.id)) {
			wanted.set(posting.id, posting.loose ?? false);
		}
	}
	const rows = [...wanted].map(([postingId, loose]) => ({
		filterId: link.filterId,
		postingId,
		firstRunId: link.runId,
		loose,
	}));
	let inserted = 0;
	for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
		const added = await db
			.insert(filterPostings)
			.values(rows.slice(i, i + INSERT_CHUNK))
			.onConflictDoNothing({
				target: [filterPostings.filterId, filterPostings.postingId],
			})
			.returning({ postingId: filterPostings.postingId });
		inserted += added.length;
	}
	return inserted;
}

/**
 * Removes every posting the filter links to and records each as dismissed, in
 * one transaction, so `writeLinks` never links the pair again. Returns how
 * many were removed.
 */
export async function removePostings(
	db: PostgresJsDatabase,
	filterId: number,
): Promise<number> {
	return db.transaction(async (tx) => {
		await tx
			.insert(filterDismissals)
			.select(
				tx
					.select({
						filterId: filterPostings.filterId,
						postingId: filterPostings.postingId,
						dismissedAt: sql`now()`.as("dismissed_at"),
					})
					.from(filterPostings)
					.where(eq(filterPostings.filterId, filterId)),
			)
			.onConflictDoNothing();
		const removed = await tx
			.delete(filterPostings)
			.where(eq(filterPostings.filterId, filterId))
			.returning({ postingId: filterPostings.postingId });
		return removed.length;
	});
}
