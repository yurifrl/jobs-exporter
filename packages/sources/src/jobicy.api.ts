// The feed plugin `jobicy.api`: Jobicy's public remote-jobs API, fetched
// directly (`feedFetch`, D57).
//
// From the API docs (https://jobicy.com/jobs-rss-feed, read 2026-11-21; NO
// REAL CALL HAS BEEN MADE yet):
//   * `GET https://jobicy.com/api/jobs?count=100` (count 1 to 100) returns
//     { jobs, jobCount, nextCursor, hasMore, lastUpdate, ... }. Paging: pass
//     `nextCursor` back as `cursor`, with the same filters, until
//     `nextCursor` is null and `hasMore` is false. The feed covers the last 7
//     days.
//   * "Jobs are ordered by publication time in UTC, newest first", so the sync
//     stops at the first job older than `since`.
//   * Job fields: id, url, jobTitle, companyName, companyLogo, jobIndustry,
//     jobType, jobGeo ("Anywhere", "USA", ...), jobLevel, jobExcerpt,
//     jobDescription (HTML), pubDate (ISO 8601 with offset), salaryMin,
//     salaryMax (only when given), salaryCurrency, salaryPeriod ("yearly",
//     "hourly", ...).
//   * "Allow at least 1 second between requests"; 1.1 seconds are waited
//     between pages.
//
// The research (2026-11-19) used `/api/v2/remote-jobs`, whose records named
// pay `annualSalaryMin`/`annualSalaryMax` and dated `pubDate` as
// "2024-05-14 05:19:47". The current docs name neither; both are still read.
//
// Settled by the first real sync (2026-11-22): `/api/jobs` answers as
// documented, newest first; `pubDate` has an offset; pay comes as
// salaryMin/salaryMax/salaryCurrency/salaryPeriod ("yearly" seen), in USD,
// GBP, EUR and others; `jobType` and `jobIndustry` are arrays.

import { htmlToText, Posting, readDate } from "@exporter/postings";
import type { FeedPlugin, PluginContext, RawRecord } from "./contract.ts";
import {
	checkMaxRequests,
	feedJson,
	httpUrl,
	olderThan,
	pause,
	positiveAmount,
	record,
	remoteUnlessSaid,
	structuredPay,
	text,
	withPayInText,
} from "./feeds.ts";

const NAME = "jobicy.api";
const FEED_URL = "https://jobicy.com/api/jobs";
const PAGE_SIZE = 100;
const PAGE_PAUSE_MS = 1_100;
/**
 * Seven days of jobs at 100 a page. About 200 jobs a day were posted in
 * November 2026, so ten pages (the first limit) cut a five-day sync at 1,000.
 */
const MAX_REQUESTS = 30;

export function pageUrl(cursor: string | null): string {
	const url = new URL(FEED_URL);
	url.searchParams.set("count", String(PAGE_SIZE));
	if (cursor !== null) url.searchParams.set("cursor", cursor);
	return url.href;
}

function posted(job: Record<string, unknown>) {
	const read = readDate(job.pubDate, new Date(0));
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
 * Maps one Jobicy job to a posting. Pure. Throws when the job has no `id` or
 * the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = jobId(job);
	if (id === null) throw new Error(`${NAME}: the record has no id`);
	const locationText = text(job.jobGeo);
	const date = posted(job);
	const statedPay = structuredPay({
		min: positiveAmount(job.salaryMin ?? job.annualSalaryMin),
		max: positiveAmount(job.salaryMax ?? job.annualSalaryMax),
		currency: text(job.salaryCurrency),
		period:
			text(job.salaryPeriod) ??
			(job.annualSalaryMin != null || job.annualSalaryMax != null
				? "yearly"
				: null),
	});
	const slug = text(job.jobSlug);
	const description = htmlToText(
		text(job.jobDescription) ?? text(job.jobExcerpt),
	);
	const pay = withPayInText(statedPay, description);
	return Posting.parse({
		source: "jobicy",
		sourcePostingId: id,
		url:
			httpUrl(job.url) ??
			(slug !== null && /^[a-z0-9-]+$/i.test(slug)
				? `https://jobicy.com/jobs/${slug}`
				: "https://jobicy.com/jobs"),
		// Without a paid key the apply link is the posting's page.
		applyUrl: null,
		title: text(job.jobTitle) ?? "",
		company: text(job.companyName) ?? "",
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
 * Pages newest first with the cursor. Stops at the first job older than
 * `since`, at the last page, or after `maxRequests` pages. D72: the worker
 * passes `since` as `now - TTL days`, so every job younger than the TTL is
 * yielded again on every sync.
 */
async function* sync(
	since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const seen = new Set<string>();
	let cursor: string | null = null;
	for (let request = 1; request <= maxRequests; request += 1) {
		if (request > 1) await pause(ctx, PAGE_PAUSE_MS);
		const body = record(await feedJson(NAME, pageUrl(cursor), ctx));
		const jobs = Array.isArray(body?.jobs) ? body.jobs : null;
		if (body === null || jobs === null) {
			throw new Error(`${NAME}: the answer has no jobs list`);
		}
		for (const raw of jobs) {
			const job = record(raw);
			if (job === null) continue;
			if (olderThan(posted(job)?.at ?? null, since)) return;
			const id = jobId(job);
			if (id !== null) {
				if (seen.has(id)) continue;
				seen.add(id);
			}
			yield raw;
		}
		cursor = text(body.nextCursor);
		if (cursor === null || body.hasMore === false) return;
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "jobicy",
	provider: "api",
	kind: "feed",
	appliesInputs: { title: false, location: false, remote: false, age: false },

	// A free public feed: nothing is billed (proposed, PLAN.md after D57).
	// `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	requiredEnv: [],
	volatileFields: [],
	maxRequests: MAX_REQUESTS,
	sync,
	normalize,
};

export default plugin;
