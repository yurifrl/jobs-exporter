// The feed plugin `himalayas.api`: Himalayas' public jobs API, fetched
// directly (`feedFetch`, D57).
//
// From the API docs (https://himalayas.app/api and
// https://himalayas.app/docs/openapi.json, read 2026-11-21; NO REAL CALL HAS
// BEEN MADE yet):
//   * Browse, `GET /jobs/api?limit=20&cursor=...`, walks every job (about
//     118,000) with a cursor, in an order the docs do not state.
//   * Search, `GET /jobs/api/search?sort=recent&page=N`, is documented as
//     newest first with `sort=recent`, 20 jobs a page, 1-based pages, "keep
//     paging until a page comes back empty", and "de-duplicate on guid"
//     because jobs can move between pages. This plugin uses search, so a sync
//     can stop at the first posting older than `since` instead of walking the
//     whole feed.
//   * Job fields: title, excerpt, companyName, companySlug, employmentType,
//     minSalary, maxSalary (number or null), currency, salaryPeriod (hourly,
//     weekly, fortnightly, monthly, annual), locationRestrictions (array of
//     { alpha2, name, slug }; empty means worldwide), timezoneRestrictions
//     (array such as "UTC-3"; empty means none, and some unrestricted jobs
//     list every offset), description (HTML), pubDate (Unix seconds, when the
//     job was LAST UPDATED), expiryDate, applicationLink, guid.
//   * Without a key the rate limit is "lower" with no number given; data
//     refreshes daily. One second is waited between pages.
//
// What the first real sync must settle:
//   * Whether search answers with no filter at all (only `sort` and `page`).
//   * Whether `sort=recent` orders by `pubDate`. If not, the early stop at
//     `since` would cut the sync short.
//   * The `guid` format: the schema's example is a slug, while the single-job
//     endpoint implies a URL. Both are handled.
//   * `pubDate` is the last update, not first publication; it is used as the
//     posted date because it is the only date given.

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
	strings,
	structuredPay,
	text,
} from "./feeds.ts";

const NAME = "himalayas.api";
const SEARCH_URL = "https://himalayas.app/jobs/api/search";
const PAGE_PAUSE_MS = 1_000;
/** 50 pages of 20: 1,000 postings, more than a five-day window holds. */
const MAX_REQUESTS = 50;
/** Above this many offsets a timezone list says "anywhere" and is left out. */
const MANY_TIMEZONES = 12;

export function pageUrl(page: number): string {
	return `${SEARCH_URL}?sort=recent&page=${page}`;
}

function posted(job: Record<string, unknown>) {
	const read = readDate(job.pubDate, new Date(0));
	return read !== null && read.precision !== "relative" ? read : null;
}

/** Countries, else "Worldwide", and a short timezone list when there is one. */
function location(job: Record<string, unknown>): string {
	const restrictions = Array.isArray(job.locationRestrictions)
		? job.locationRestrictions
		: [];
	const countries = restrictions
		.map((entry) => text(record(entry)?.name) ?? text(entry))
		.filter((name): name is string => name !== null);
	const zones = strings(job.timezoneRestrictions);
	const where = countries.length > 0 ? countries.join(", ") : "Worldwide";
	return zones.length > 0 && zones.length <= MANY_TIMEZONES
		? `${where} (${zones.join(", ")})`
		: where;
}

function pageAddress(job: Record<string, unknown>): string {
	const guid = httpUrl(job.guid);
	if (guid !== null) return guid;
	const slug = text(job.companySlug);
	if (slug !== null && /^[a-z0-9-]+$/i.test(slug)) {
		return `https://himalayas.app/companies/${slug}/jobs`;
	}
	return httpUrl(job.applicationLink) ?? "https://himalayas.app/jobs";
}

/**
 * Maps one Himalayas job to a posting. Pure. Throws when the job has no
 * `guid` or the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = text(job.guid);
	if (id === null) throw new Error(`${NAME}: the record has no guid`);
	const locationText = location(job);
	const date = posted(job);
	const pay = structuredPay({
		min: positiveAmount(job.minSalary),
		max: positiveAmount(job.maxSalary),
		currency: text(job.currency),
		period: text(job.salaryPeriod),
	});
	return Posting.parse({
		source: "himalayas",
		sourcePostingId: id,
		url: pageAddress(job),
		applyUrl: httpUrl(job.applicationLink),
		title: text(job.title) ?? "",
		company: text(job.companyName) ?? "",
		locationText,
		workplace: remoteUnlessSaid(null, locationText),
		postedAt: date?.at ?? null,
		postedPrecision: date?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.currency,
		payText: pay.text,
		description: htmlToText(text(job.description) ?? text(job.excerpt)),
	});
}

/**
 * Pages search newest first. Stops at the first job older than `since`, at an
 * empty page, or after `maxRequests` pages. A job seen on an earlier page is
 * not yielded again.
 */
async function* sync(
	since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const seen = new Set<string>();
	for (let page = 1; page <= maxRequests; page += 1) {
		if (page > 1) await pause(ctx, PAGE_PAUSE_MS);
		const body = record(await feedJson(NAME, pageUrl(page), ctx));
		const jobs = Array.isArray(body?.jobs) ? body.jobs : null;
		if (jobs === null) throw new Error(`${NAME}: the answer has no jobs list`);
		if (jobs.length === 0) return;
		for (const raw of jobs) {
			const job = record(raw);
			if (job === null) continue;
			const date = posted(job);
			if (olderThan(date?.at ?? null, since)) return;
			const guid = text(job.guid);
			if (guid !== null) {
				if (seen.has(guid)) continue;
				seen.add(guid);
			}
			yield raw;
		}
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "himalayas",
	provider: "api",
	kind: "feed",
	// A feed takes no search: it returns everything, and linking filters.
	appliesInputs: { title: false, location: false, remote: false, age: false },
	// A free public feed: nothing is billed (proposed, PLAN.md after D57).
	// `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	requiredEnv: [],
	// No per-fetch field is documented on a job record.
	volatileFields: [],
	maxRequests: MAX_REQUESTS,
	sync,
	normalize,
};

export default plugin;
