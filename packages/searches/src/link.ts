// Linking postings to searches. See "Linking postings to searches" in
// docs/designs/exporter-v1.md. The rules, in order:
//
// 1. Age: a posting older than the search's maximum age is not linked; a
//    posting with no date is.
// 2. Remote: with `only`, a posting labelled `onsite` or `hybrid` is not
//    linked; `remote` and `unknown` are. With `any`, nothing is dropped.
// 3. Location: never used to drop a posting.
// 4. Title, for feed postings only: every word of the search's title appears
//    as a whole word in the posting's title, in any order, ignoring case
//    (`titleMatches`). Small words ("of", "and") in the search's title are
//    not required; a plural role noun counts as its singular; a few common
//    abbreviations count as what they stand for (SRE and Site Reliability
//    Engineer, Sr and Senior, ...). Postings from a search plugin keep the
//    provider's own match.

import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type Remote, searchPostings } from "./tables.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the rules read from a search. */
export type LinkSearch = {
	title: string;
	remote: Remote;
	maxAgeDays: number;
	/** Never read: location never drops a posting (rule 3). */
	locations?: readonly string[];
};

/**
 * What the rules read from a posting. A plain object, so this package does not
 * depend on `@exporter/postings`.
 */
export type LinkPosting = {
	id: number;
	title: string;
	workplace: "remote" | "hybrid" | "onsite" | "unknown";
	postedAt: Date | null;
	/** Never read: location never drops a posting (rule 3). */
	locationText?: string | null;
	/** True for a posting from a feed source: only these face the title rule. */
	fromFeed: boolean;
};

/** The postings that link to `search`, in the order given. Pure. */
export function postingsToLink<P extends LinkPosting>(
	search: LinkSearch,
	postings: readonly P[],
	now: Date,
): P[] {
	const oldest = now.getTime() - search.maxAgeDays * DAY_MS;
	const titleWords = searchWords(search.title);
	return postings.filter((posting) => {
		if (posting.postedAt && posting.postedAt.getTime() < oldest) return false;
		if (
			search.remote === "only" &&
			(posting.workplace === "onsite" || posting.workplace === "hybrid")
		) {
			return false;
		}
		if (posting.fromFeed) {
			const have = titleWordSet(posting.title);
			if (!titleWords.every((word) => have.has(word))) return false;
		}
		return true;
	});
}

/** Words of a search's title a posting's title need not contain. */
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
 * title holding either side holds the other too, so the search "SRE" finds
 * "Site Reliability Engineer" and the search "Site Reliability Engineer"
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

/** The words of a search's title a posting's title must hold. */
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

/** Rule 4: whether a posting's title matches a search's title. Pure. */
export function titleMatches(searchTitle: string, postingTitle: string) {
	const have = titleWordSet(postingTitle);
	return searchWords(searchTitle).every((word) => have.has(word));
}

/**
 * Writes `search_postings` rows. Safe to repeat: an existing link is left as
 * it is, so it keeps its `first_run_id`. Returns how many links are new.
 */
export async function writeLinks(
	db: PostgresJsDatabase,
	link: { searchId: number; postingIds: readonly number[]; runId: number },
): Promise<number> {
	if (link.postingIds.length === 0) return 0;
	const inserted = await db
		.insert(searchPostings)
		.values(
			[...new Set(link.postingIds)].map((postingId) => ({
				searchId: link.searchId,
				postingId,
				firstRunId: link.runId,
			})),
		)
		.onConflictDoNothing({
			target: [searchPostings.searchId, searchPostings.postingId],
		})
		.returning({ postingId: searchPostings.postingId });
	return inserted.length;
}
