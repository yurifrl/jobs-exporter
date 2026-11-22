// Linking postings to searches. See "Linking postings to searches" in
// docs/designs/exporter-v1.md. The rules, in order:
//
// 1. Age: a posting older than the search's maximum age is not linked; a
//    posting with no date is.
// 2. Remote: with `only`, a posting labelled `onsite` or `hybrid` is not
//    linked; `remote` and `unknown` are. With `any`, nothing is dropped.
// 3. Location: never used to drop a posting.
// 4. Title, for feed postings only: every word of the search's title appears
//    in the posting's title, in any order, ignoring case. Postings from a
//    search plugin keep the provider's own match.

import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type Remote, searchPostings } from "./tables.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the rules read from a search. */
export type LinkSearch = {
	title: string;
	remote: Remote;
	maxAgeDays: number;
	/** Never read: location never drops a posting (rule 3). */
	location?: string | null;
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
	const titleWords = words(search.title);
	return postings.filter((posting) => {
		if (posting.postedAt && posting.postedAt.getTime() < oldest) return false;
		if (
			search.remote === "only" &&
			(posting.workplace === "onsite" || posting.workplace === "hybrid")
		) {
			return false;
		}
		if (posting.fromFeed) {
			const have = new Set(words(posting.title));
			if (!titleWords.every((word) => have.has(word))) return false;
		}
		return true;
	});
}

/** Lower-cased runs of letters and digits. */
function words(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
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
