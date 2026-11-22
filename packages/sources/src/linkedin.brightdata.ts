// The search plugin `linkedin.brightdata`: LinkedIn job postings through
// Bright Data's dataset gd_lpfll7v5hcqtkxl6l, method "discover by keyword".
//
// Input fields, from
//   https://docs.brightdata.com/api-reference/scrapers/social-media-apis/linkedin-jobs-discover-by-keyword
//   https://docs.brightdata.com/scrapers/gd_lpfll7v5hcqtkxl6l.json
// location (text, REQUIRED), keyword, country (two letters), time_range,
// job_type, experience_level, remote, company, selective_search (boolean:
// drop titles that lack the keywords), jobs_to_not_include (array of job IDs),
// location_radius. All but `location` are optional.
//
// Checked live on 2026-11-22 (runs 5, 14, 15, 16; fixtures under
// fixtures/linkedin.brightdata/):
//   * POST /trigger?dataset_id=...&type=discover_new&discover_by=keyword with
//     the body below is accepted; the snapshot ID looks like
//     "sd_mwr8j8cu2qgq9392xe". A capped run of 50 is ready in about 90 s.
//   * Optional fields may be left out: the echoed `discovery_input` shows
//     them filled with "".
//   * `time_range` "Past week" is accepted and holds: no posting older than
//     "6 days ago" came back.
//   * "Worldwide" is accepted as `location`.
//   * `remote: "Remote"` is accepted but barely filters: most results are
//     on-site or hybrid postings. Discovery by a LinkedIn search URL with
//     f_WT=2 (tried once, 25 records) is no stricter. Remote is therefore
//     not something a LinkedIn search can promise; the workplace of each
//     posting is read from its location and title.
//   * The limit held: 50 asked, 50 delivered (25 for 25).
//
// Output fields, from the same pages: job_posting_id, url, apply_link,
// job_posted_date, job_posted_time, job_title, company_name, job_location,
// job_summary, job_description_formatted, job_employment_type,
// job_seniority_level, job_num_applicants, job_base_pay_range, base_salary.
// What the real records showed (150 records, 3 searches):
//   * Every record also has timestamp (the scrape time, ISO), company_id,
//     company_url, company_logo, country_code (often null), job_industries,
//     job_poster, application_availability, is_easy_apply, salary_standards,
//     title_id, discovery_input and input.
//   * `job_posting_id` is a string of digits on every record.
//   * `apply_link` was null on all 150, Easy Apply or not: the apply link is
//     not delivered by discovery. The LinkedIn `url` is the way in.
//   * `job_posted_date` is an ISO time, usually counted back from the
//     scrape time; see `posted` below.
//   * Pay is rare (4 of 50, US and Canadian postings): `job_base_pay_range`
//     "$92,500.00/yr - $209,500.00/yr" and `base_salary` { min_amount,
//     max_amount, currency: "$" or "CA$" (a symbol), payment_period: "yr" }.
//   * No workplace field. `job_workplace_type` is still read if present.
//     The echoed search input (`discovery_input`) is never read: the remote
//     filter is loose and says nothing about one posting.

import {
	htmlToText,
	type PayPeriod,
	Posting,
	readDate,
	readPay,
	readWorkplace,
} from "@exporter/postings";
import * as z from "zod";
import type {
	PluginContext,
	RawRecord,
	SearchInput,
	SearchPlugin,
	TriggerDescription,
} from "./contract.ts";
import {
	type BrightDataAuth,
	buildTriggerRequest,
	download,
	poll,
	type TriggerArgs,
	trigger,
} from "./providers/brightdata.ts";

const DATASET_ID = "gd_lpfll7v5hcqtkxl6l";
const TOKEN_VARIABLE = "BRIGHTDATA_API_TOKEN";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The widest documented-or-inferred time range that covers `days`. The
 * provider's ranges are coarse, so it may return postings older than asked.
 * Over 30 days there is no filter.
 */
function timeRange(days: number): string | undefined {
	if (days <= 1) return "Past 24 hours";
	if (days <= 7) return "Past week";
	if (days <= 30) return "Past month";
	return undefined;
}

/** The age to ask for: back to `since`, never further than the maximum age. */
function ageInDays(search: SearchInput, since: Date | null, now: Date): number {
	if (since === null) return search.maxAgeDays;
	const sinceDays = Math.ceil((now.getTime() - since.getTime()) / DAY_MS);
	return Math.min(search.maxAgeDays, Math.max(1, sinceDays));
}

/**
 * What may differ per filter on LinkedIn: where to look. Empty means
 * "Worldwide". Several places go to Bright Data in one run, one input each.
 */
export const customFields = z.strictObject({
	locations: z.array(z.string().trim().min(1)).default([]).meta({
		title: "Locations",
		description: 'Where to look; empty means "Worldwide"',
	}),
});

function triggerArgs(
	search: SearchInput,
	cap: number,
	since: Date | null,
	ctx: PluginContext,
): TriggerArgs {
	const title = search.title.trim();
	if (title === "") throw new Error("linkedin.brightdata: the title is empty");
	const { locations } = customFields.parse(search.custom);
	const range = timeRange(ageInDays(search, since, ctx.now?.() ?? new Date()));
	// One input per location, all in one provider run; `limitTotal` keeps the
	// cap the total of the run.
	const input = (locations.length === 0 ? ["Worldwide"] : locations).map(
		(location) => {
			const entry: Record<string, unknown> = { location, keyword: title };
			if (range !== undefined) entry.time_range = range;
			if (search.remote === "only") entry.remote = "Remote";
			return entry;
		},
	);
	return {
		datasetId: DATASET_ID,
		discoverBy: "keyword",
		input,
		limitPerInput: cap,
		limitTotal: cap,
	};
}

// ---- normalize ---------------------------------------------------------

const SOURCE = "linkedin";

/**
 * Top-level fields that change between two fetches of an unchanged posting:
 * the scrape time, the applicant count, the age as text ("3 hours ago"), and
 * the company logo, whose LinkedIn media link carries an expiring signature.
 * `discovery_input` and `input` echo the search that found the record, not
 * the posting, so a second search finding it adds no origin row.
 * Seen in real snapshots: `job_posted_date` is usually counted back from the
 * scrape time (it moved on 37 of 50 refetches), and `job_poster` comes and
 * goes between two fetches of the same posting.
 */
export const VOLATILE_FIELDS = [
	"timestamp",
	"job_num_applicants",
	"job_posted_time",
	"job_posted_date",
	"job_poster",
	"company_logo",
	"discovery_input",
	"input",
] as const;

// `/jobs/view/<slug>-<id>`, `/jobs/view/<id>`, or `currentJobId=<id>`.
const ID_IN_PATH = /\/jobs\/view\/(?:[^/?#]*-)?(\d+)\/?(?:[?#]|$)/;
const ID_IN_QUERY = /[?&]currentJobId=(\d+)(?:&|#|$)/;

const PERIODS: Record<string, PayPeriod> = {
	yr: "year",
	year: "year",
	yearly: "year",
	annual: "year",
	annually: "year",
	mo: "month",
	month: "month",
	monthly: "month",
	hr: "hour",
	hour: "hour",
	hourly: "hour",
};

function text(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function amount(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	const t = text(value);
	if (t === null) return null;
	const n = Number(t.replace(/,/g, ""));
	return Number.isFinite(n) ? n : null;
}

function httpUrl(value: unknown): string | null {
	const t = text(value);
	if (t === null || !URL.canParse(t)) return null;
	const { protocol } = new URL(t);
	return protocol === "https:" || protocol === "http:" ? t : null;
}

/** The LinkedIn job ID: the field, else the number in the posting's URL. */
function postingId(record: Record<string, unknown>): string | null {
	const field = record.job_posting_id;
	const fromField =
		typeof field === "number" && Number.isSafeInteger(field) && field > 0
			? String(field)
			: text(field);
	if (fromField !== null && /^\d+$/.test(fromField)) return fromField;
	const url = text(record.url);
	if (url === null) return null;
	return ID_IN_PATH.exec(url)?.[1] ?? ID_IN_QUERY.exec(url)?.[1] ?? null;
}

type Posted = { at: Date | null; precision: Posting["postedPrecision"] };

/**
 * Within this of the relative age counted back from `timestamp`,
 * `job_posted_date` is Bright Data's own count, not a date LinkedIn gave.
 */
const DERIVED_DATE_SLACK_MS = 60_000;

/**
 * `job_posted_date` when it is a date LinkedIn gave; else the relative
 * `job_posted_time` counted back from `timestamp`.
 *
 * Seen in the first real snapshots (2026-11-22): for most postings Bright
 * Data fills `job_posted_date` by counting "5 days ago" back from the scrape
 * time, to the millisecond, so it moves on every fetch. Such a date is
 * marked `relative`, not `exact`.
 */
function posted(record: Record<string, unknown>): Posted {
	const fetchedAt = readDate(record.timestamp, new Date(0));
	const relative =
		fetchedAt !== null && fetchedAt.precision !== "relative"
			? readDate(record.job_posted_time, fetchedAt.at)
			: null;
	// A relative answer here would be counted from no real time, so it is ignored.
	const precise = readDate(record.job_posted_date, new Date(0));
	if (precise !== null && precise.precision !== "relative") {
		const derived =
			relative !== null &&
			relative.precision === "relative" &&
			Math.abs(precise.at.getTime() - relative.at.getTime()) <=
				DERIVED_DATE_SLACK_MS;
		return derived
			? { at: precise.at, precision: "relative" }
			: { at: precise.at, precision: precise.precision };
	}
	if (relative !== null) {
		return { at: relative.at, precision: relative.precision };
	}
	return { at: null, precision: null };
}

/** Currency symbols seen in `base_salary.currency` ("$", "CA$"), as ISO codes. */
const CURRENCY_SYMBOLS: Record<string, string> = {
	$: "USD",
	US$: "USD",
	CA$: "CAD",
	C$: "CAD",
	A$: "AUD",
	AU$: "AUD",
	R$: "BRL",
	"€": "EUR",
	"£": "GBP",
	"₹": "INR",
};

function currency(value: unknown): string | null {
	const t = text(value)?.toUpperCase();
	if (t === undefined) return null;
	if (/^[A-Z]{3}$/.test(t)) return t;
	return CURRENCY_SYMBOLS[t] ?? null;
}

function pay(record: Record<string, unknown>) {
	const range = text(record.job_base_pay_range);
	const salary =
		typeof record.base_salary === "object" && record.base_salary !== null
			? (record.base_salary as Record<string, unknown>)
			: {};
	const period = text(salary.payment_period)?.toLowerCase();
	const read = readPay({
		text: range,
		min: amount(salary.min_amount),
		max: amount(salary.max_amount),
		currency: currency(salary.currency),
		period: period === undefined ? null : (PERIODS[period] ?? null),
	});
	return read;
}

/**
 * Maps one Bright Data LinkedIn record to a posting. Pure: no network, no
 * clock (a relative posted time is counted back from the record's own
 * `timestamp`). Throws when the record has no job ID in `job_posting_id` or
 * in its URL, or when the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error("linkedin.brightdata: the record is not an object");
	}
	const record = raw as Record<string, unknown>;
	const id = postingId(record);
	if (id === null) {
		throw new Error(
			"linkedin.brightdata: no job ID in job_posting_id or in the URL",
		);
	}
	const locationText = text(record.job_location);
	const title = text(record.job_title) ?? "";
	const date = posted(record);
	const salary = pay(record);
	const html =
		text(record.job_description_formatted) ?? text(record.job_summary);
	// The records carry no workplace field; the location rarely says. A title
	// such as "Platform Engineer (Hybrid)" or "SRE - Remote" is the next hint.
	const fromLocation = readWorkplace({
		label: text(record.job_workplace_type),
		locationText,
	});
	const workplace =
		fromLocation === "unknown"
			? readWorkplace({ locationText: title })
			: fromLocation;
	return Posting.parse({
		source: SOURCE,
		sourcePostingId: id,
		url: httpUrl(record.url) ?? `https://www.linkedin.com/jobs/view/${id}/`,
		applyUrl: httpUrl(record.apply_link),
		title,
		company: text(record.company_name) ?? "",
		locationText,
		workplace,
		postedAt: date.at,
		postedPrecision: date.precision,
		payMin: salary.min,
		payMax: salary.max,
		payCurrency: salary.currency,
		payText: salary.text,
		description: htmlToText(html),
	});
}

function auth(ctx: PluginContext): BrightDataAuth {
	const token = ctx.env[TOKEN_VARIABLE];
	if (token === undefined || token.trim() === "") {
		throw new Error(`linkedin.brightdata: ${TOKEN_VARIABLE} is not set`);
	}
	return ctx.fetch ? { token, fetch: ctx.fetch } : { token };
}

export const plugin: SearchPlugin = {
	name: "linkedin.brightdata",
	source: "linkedin",
	provider: "brightdata",
	kind: "search",
	appliesInputs: { title: true, location: true, remote: true, age: true },
	customFields,
	// Billing is per delivered record (docs), and in the first live runs
	// (2026-11-22) the limit held every time: caps of 50, 50, 50, 50 and 25
	// delivered exactly that many. Not yet checked against the account's
	// usage page.
	enforcesRecordLimit: "yes",
	requiredEnv: [TOKEN_VARIABLE],

	describeTrigger(search, cap, since, ctx): TriggerDescription {
		return buildTriggerRequest(triggerArgs(search, cap, since, ctx));
	},
	async trigger(search, cap, since, ctx) {
		return trigger(triggerArgs(search, cap, since, ctx), auth(ctx));
	},
	async poll(providerRunId, ctx) {
		return poll(providerRunId, auth(ctx));
	},
	async *download(providerRunId, ctx) {
		yield* download(providerRunId, auth(ctx));
	},
	volatileFields: VOLATILE_FIELDS,
	normalize,
};

export default plugin;
