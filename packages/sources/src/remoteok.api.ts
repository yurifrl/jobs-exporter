// The feed plugin `remoteok.api`: RemoteOK's public API, fetched directly (`feedFetch`, D57).
//
// RemoteOK publishes no API documentation page; the API's own answer is the
// documentation, and it was read once, directly, in the research (2026-11-19,
// before the access rule) and checked on real answers (2026-11-22). The
// shape below is from that research and from RemoteOK's widely used public
// format:
//   * `GET https://remoteok.com/api` returns one JSON array: the first element
//     is a legal notice ({ last_updated, legal }), then about 100 of the
//     newest jobs. There is no paging. The sync makes one request and yields
//     every job in it (D72: the answer is the whole list, and seeing a job
//     again is what keeps its `last_seen_at` current).
//   * Job fields: id, slug, epoch (Unix seconds), date (ISO), company,
//     company_logo, position, tags, description (HTML), location (free text,
//     often empty), salary_min, salary_max (yearly USD; 0 when not given),
//     apply_url, url.
//   * The terms ask for a link back to RemoteOK; the posting's `url` is kept.
//
// Settled by the first real sync (2026-11-22): the answer is the notice and
// the 100 newest jobs (about three days); field names are as above;
// salary_min/salary_max are 0 on almost every job, so pay is also read from
// the description when it states a range (`payInText`). `apply_url` is the
// posting's own RemoteOK page.

import { htmlToText, Posting, readDate } from "@exporter/postings";
import type { FeedPlugin, PluginContext, RawRecord } from "./contract.ts";
import {
	checkMaxRequests,
	feedJson,
	httpUrl,
	positiveAmount,
	record,
	remoteUnlessSaid,
	structuredPay,
	text,
	withPayInText,
} from "./feeds.ts";

const NAME = "remoteok.api";
export const FEED_URL = "https://remoteok.com/api";

/** `epoch` when it reads as a date, else `date`. */
function posted(job: Record<string, unknown>) {
	for (const value of [job.epoch, job.date]) {
		const read = readDate(value, new Date(0));
		if (read !== null && read.precision !== "relative") return read;
	}
	return null;
}

function jobId(job: Record<string, unknown>): string | null {
	const id = job.id;
	if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
		return String(id);
	}
	return text(id);
}

/** A job, as opposed to the legal notice that opens the array. */
function isJob(job: Record<string, unknown>): boolean {
	return jobId(job) !== null && text(job.position) !== null;
}

/**
 * Maps one RemoteOK job to a posting. Pure. Throws when the record has no
 * `id` (the legal notice has none) or the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = jobId(job);
	if (id === null) throw new Error(`${NAME}: the record has no id`);
	const locationText = text(job.location);
	const date = posted(job);
	const statedPay = structuredPay({
		min: positiveAmount(job.salary_min),
		max: positiveAmount(job.salary_max),
		currency: "USD",
		period: "year",
	});
	const description = htmlToText(text(job.description));
	const pay = withPayInText(statedPay, description);
	return Posting.parse({
		source: "remoteok",
		sourcePostingId: id,
		url:
			httpUrl(job.url) ??
			`https://remoteok.com/remote-jobs/${encodeURIComponent(id)}`,
		applyUrl: httpUrl(job.apply_url),
		title: text(job.position) ?? "",
		company: text(job.company) ?? "",
		locationText,
		workplace: remoteUnlessSaid(null, locationText),
		postedAt: date?.at ?? null,
		postedPrecision: date?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.min === null ? null : pay.currency,
		payText: pay.text,
		description,
	});
}

/**
 * One request; yields every job the answer lists, legal notice left out. The
 * answer is the whole list (D72), so `since` is not used.
 */
async function* sync(
	_since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const body = await feedJson(NAME, FEED_URL, ctx);
	if (!Array.isArray(body))
		throw new Error(`${NAME}: the answer is not a list`);
	for (const raw of body) {
		const job = record(raw);
		if (job === null || !isJob(job)) continue;
		yield raw;
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "remoteok",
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
