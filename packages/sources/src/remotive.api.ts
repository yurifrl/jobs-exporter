// The feed plugin `remotive.api`: Remotive's public remote-jobs API,
// fetched directly (`feedFetch`, D57).
//
// From the API docs (https://github.com/remotive-com/remote-jobs-api, read
// 2026-11-21) and a real answer (2026-11-22):
//   * `GET https://remotive.com/api/remote-jobs` returns every active job in
//     one answer: { "0-legal-notice", "job-count", jobs: [...] }. There is no
//     paging; `limit` only caps the count. "Sorted by publication date", but
//     the docs do not say in which direction, so the sync reads the one answer
//     and yields every job in it (D72: the answer is the whole list, and
//     seeing a job again is what keeps its `last_seen_at` current).
//   * Job fields: id, url, title, company_name, company_logo, category,
//     job_type, publication_date ("2020-02-15T10:23:26", no offset),
//     candidate_required_location, salary (optional text, "usually a yearly
//     salary range, in USD"), description (HTML).
//   * At most 4 fetches a day are advised; more than 2 a minute are blocked.
//     Listings are delayed by 24 hours. One request per sync.
//
// Settled by real answers (2026-11-22):
//   * The free API now returns only the 16 newest jobs ("total-job-count":
//     16), newest first, whatever `category` or `limit` is sent; the full
//     list is a paid API. So a sync keeps at most 16 jobs, reaching about a
//     month back, and a five-day window kept 1.
//   * `publication_date` has no offset and is read as UTC.
//   * `salary` is free text ("$14/hour"); it is parsed when it names a
//     currency.

import { htmlToText, Posting, readDate } from "@exporter/postings";
import type { FeedPlugin, PluginContext, RawRecord } from "./contract.ts";
import {
	checkMaxRequests,
	feedJson,
	httpUrl,
	record,
	remoteUnlessSaid,
	structuredPay,
	text,
	withPayInText,
} from "./feeds.ts";

const NAME = "remotive.api";
export const FEED_URL = "https://remotive.com/api/remote-jobs";

function posted(job: Record<string, unknown>) {
	const read = readDate(job.publication_date, new Date(0));
	return read !== null && read.precision !== "relative" ? read : null;
}

function jobId(job: Record<string, unknown>): string | null {
	const id = job.id;
	if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
		return String(id);
	}
	return text(id);
}

/**
 * Maps one Remotive job to a posting. Pure. Throws when the job has no `id`
 * or the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = jobId(job);
	if (id === null) throw new Error(`${NAME}: the record has no id`);
	const locationText = text(job.candidate_required_location);
	const date = posted(job);
	// The docs say the text is "usually" yearly USD; only the text is read, so a
	// figure with no currency sign stays unparsed rather than guessed.
	const statedPay = structuredPay({
		min: null,
		max: null,
		currency: null,
		period: null,
		text: text(job.salary),
	});
	const url =
		httpUrl(job.url) ??
		`https://remotive.com/remote-jobs/${encodeURIComponent(id)}`;
	const description = htmlToText(text(job.description));
	const pay = withPayInText(statedPay, description);
	return Posting.parse({
		source: "remotive",
		sourcePostingId: id,
		url,
		// Remotive's apply button is on the posting's page.
		applyUrl: null,
		title: text(job.title) ?? "",
		company: text(job.company_name) ?? "",
		locationText,
		workplace: remoteUnlessSaid(null, locationText),
		postedAt: date?.at ?? null,
		postedPrecision: date?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.currency,
		payText: pay.text,
		description,
	});
}

/**
 * One request; yields every job the answer lists, in the feed's order. The
 * answer is the whole list (D72), so `since` is not used.
 */
async function* sync(
	_since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const body = record(await feedJson(NAME, FEED_URL, ctx));
	const jobs = Array.isArray(body?.jobs) ? body.jobs : null;
	if (jobs === null) throw new Error(`${NAME}: the answer has no jobs list`);
	for (const raw of jobs) {
		const job = record(raw);
		if (job === null) continue;
		yield raw;
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "remotive",
	provider: "api",
	kind: "feed",
	appliesInputs: { title: false, location: false, remote: false, age: false },

	// A free public feed: nothing is billed (proposed, PLAN.md after D57).
	// `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	requiredEnv: [],
	volatileFields: [],
	maxRequests: 1,
	sync,
	normalize,
};

export default plugin;
