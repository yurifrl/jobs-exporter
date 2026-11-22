// The feed plugin `himalayas.api`: Himalayas' public jobs API, fetched
// directly (`feedFetch`, D57).
//
// From the API docs (https://himalayas.app/api and
// https://himalayas.app/docs/openapi.json) and real answers (2026-11-22):
//   * Search, `GET /jobs/api/search?country=BR&sort=recent&page=N`, 20 jobs
//     a page, 1-based pages. `country=BR` keeps the jobs open to Brazil,
//     worldwide-friendly ones included (about 5,900 of Himalayas' 120,000),
//     the jobs this app is for (proposed, PLAN.md). Without a filter the
//     feed takes a new job every minute or so, mostly unreachable from
//     Brazil, and the unfiltered search repeated page 2 at page 10.
//   * `sort=recent` is newest first by `pubDate`, EXCEPT that page 1 opens
//     with up to ten featured jobs of any age. So a job older than `since` is
//     skipped, and the sync stops at the first page whose jobs are all older
//     (the first sync stopped at the first old featured job and kept 4).
//   * Browse, `GET /jobs/api?cursor=...`, walks all 120,000 jobs, 20 at a
//     time; not used.
//   * Job fields: title, excerpt, companyName, companySlug, employmentType,
//     seniority, minSalary, maxSalary (number or null), currency,
//     salaryPeriod (hourly, weekly, fortnightly, monthly, annual),
//     locationRestrictions (array of country names, or of { name }; empty
//     means worldwide), timezoneRestrictions (array of NUMBERS such as -3 or
//     5.5; empty means none, and unrestricted jobs list every offset),
//     description (HTML), pubDate (Unix seconds, when the job was LAST
//     UPDATED), expiryDate, applicationLink, guid (the job's page URL).
//   * Without a key the rate limit is "lower" with no number given. About
//     30 requests in a minute were answered 429, so 2.5 seconds are waited
//     between pages, and a 429 is waited out and sent again (`feedGet`).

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
	utcOffset,
} from "./feeds.ts";

const NAME = "himalayas.api";
const SEARCH_URL = "https://himalayas.app/jobs/api/search";
/** Jobs open to people in this country, worldwide ones included. */
const COUNTRY = "BR";
/** About 30 requests in a minute were answered 429 (2026-11-22). */
const PAGE_PAUSE_MS = 2_500;
/** 320 pages of 20: every job open to Brazil (about 5,900 in November 2026). */
const MAX_REQUESTS = 320;
/** Above this many countries the list is shortened (`shortList`). */
const MANY_COUNTRIES = 8;
/** Above this many offsets a timezone list says "anywhere" and is left out. */
const MANY_TIMEZONES = 12;

export function pageUrl(page: number): string {
	return `${SEARCH_URL}?country=${COUNTRY}&sort=recent&page=${page}`;
}

function posted(job: Record<string, unknown>) {
	const read = readDate(job.pubDate, new Date(0));
	return read !== null && read.precision !== "relative" ? read : null;
}

/**
 * A long country list (the Americas, Europe, ...) as its first countries,
 * Brazil first when it is on it, and how many more.
 */
function shortList(countries: string[]): string {
	const brazil = countries.filter((c) => /^bra[sz]il$/i.test(c));
	const others = countries.filter((c) => !/^bra[sz]il$/i.test(c));
	const shown = [...brazil, ...others].slice(0, MANY_COUNTRIES);
	return `${shown.join(", ")} and ${countries.length - shown.length} more countries`;
}

/** Countries, else "Worldwide", and a short timezone list when there is one. */
function location(job: Record<string, unknown>): string {
	const restrictions = Array.isArray(job.locationRestrictions)
		? job.locationRestrictions
		: [];
	const countries = restrictions
		.map((entry) => text(record(entry)?.name) ?? text(entry))
		.filter((name): name is string => name !== null);
	const zones = (
		Array.isArray(job.timezoneRestrictions) ? job.timezoneRestrictions : []
	)
		.map(utcOffset)
		.filter((zone): zone is string => zone !== null);
	const where =
		countries.length === 0
			? "Worldwide"
			: countries.length <= MANY_COUNTRIES
				? countries.join(", ")
				: shortList(countries);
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

/** Currencies in which a yearly salary is always more than 10,000 units. */
const STRONG_CURRENCIES = new Set(["USD", "EUR", "GBP", "CAD", "AUD", "CHF"]);
/** Below this, an "annual" amount in a strong currency is a monthly one. */
const MONTHLY_AS_ANNUAL_BELOW = 10_000;

/**
 * The salary period, corrected where Himalayas is known to be wrong: some
 * jobs give a monthly salary marked "annual", such as a Senior DevOps
 * Engineer at 5,000 to 7,000 USD "annual" (live data, 2026-11-22). Such an
 * amount is read as monthly.
 */
export function salaryPeriod(
	period: string | null,
	top: number | null,
	currency: string | null,
): string | null {
	if (
		period?.toLowerCase() === "annual" &&
		top !== null &&
		top < MONTHLY_AS_ANNUAL_BELOW &&
		STRONG_CURRENCIES.has(currency?.toUpperCase() ?? "")
	) {
		return "monthly";
	}
	return period;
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
	const min = positiveAmount(job.minSalary);
	const max = positiveAmount(job.maxSalary);
	const currency = text(job.currency);
	const pay = structuredPay({
		min,
		max,
		currency,
		period: salaryPeriod(text(job.salaryPeriod), max ?? min, currency),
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
 * Pages search newest first. Skips a job older than `since` (featured jobs
 * of any age open page 1) and stops at the first page with no job since
 * then, at an empty page, or after `maxRequests` pages. A job seen on an
 * earlier page is not yielded again. D72: the worker passes `since` as
 * `now - TTL days`, so every job younger than the TTL is yielded again on
 * every sync (and its `last_seen_at` moves); reading all 320 pages every
 * time is what this window avoids.
 */
async function* sync(
	since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const seen = new Set<string>();
	// A resumed sync starts at the page it had reached (`ctx.checkpoint`).
	const resumed = record(ctx.resumeFrom)?.page;
	const first =
		typeof resumed === "number" && Number.isSafeInteger(resumed) && resumed > 1
			? resumed
			: 1;
	for (let page = first; page <= maxRequests; page += 1) {
		// Every record of the pages before this one has been yielded.
		ctx.checkpoint?.({ page });
		if (page > first) await pause(ctx, PAGE_PAUSE_MS);
		const body = record(await feedJson(NAME, pageUrl(page), ctx));
		const jobs = Array.isArray(body?.jobs) ? body.jobs : null;
		if (jobs === null) throw new Error(`${NAME}: the answer has no jobs list`);
		if (jobs.length === 0) return;
		let recent = 0;
		for (const raw of jobs) {
			const job = record(raw);
			if (job === null) continue;
			if (olderThan(posted(job)?.at ?? null, since)) continue;
			recent += 1;
			const guid = text(job.guid);
			if (guid !== null) {
				if (seen.has(guid)) continue;
				seen.add(guid);
			}
			yield raw;
		}
		if (recent === 0) return;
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
