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
// What the docs do not settle (NO REAL CALL HAS BEEN MADE):
//   * `time_range`: the only value shown is "Past month". "Past week" and
//     "Past 24 hours" below are INFERRED from LinkedIn's own filter labels.
//   * `remote`: documented values are "Remote", "On-site", "Hybrid".
//   * `location` is required, but a search may have none. "Worldwide" is sent
//     then; the research run through the MCP tool used it and got results.
//   * Whether optional fields may be left out. The docs' examples send them as
//     empty strings; the schema marks them optional. They are left out here.
//   * The docs' example calls the synchronous /scrape endpoint. The same
//     query (type=discover_new, discover_by=keyword) on /trigger is what the
//     generic trigger page documents, and is what this plugin uses.
//   * The research found `location` and `remote` to be loose filters.
//
// Output fields, from the same pages: job_posting_id, url, apply_link,
// job_posted_date, job_posted_time, job_title, company_name, job_location,
// job_summary, job_description_formatted, job_employment_type,
// job_seniority_level, job_num_applicants, job_base_pay_range, base_salary.
// `normalize` is written from that list and tested over SYNTHETIC records in
// `test-fixtures/`. What the first real fixture must settle:
//   * `timestamp` (the scrape time) is ASSUMED, as on other Bright Data
//     datasets. It is the only fetch time `normalize` can see, so without it a
//     relative `job_posted_time` gives no posted date.
//   * The inner shape of `base_salary` is ASSUMED: { min_amount, max_amount,
//     currency, payment_period }, with periods such as "yr", "mo", "hr".
//   * No structured workplace field is documented. `job_workplace_type` is
//     read if present (a guess); otherwise the location text decides. The
//     echoed search input (`discovery_input`) is never read: the remote filter
//     is loose and says nothing about one posting.
//   * Whether `job_posting_id` is a string or a number; both are accepted.

import {
	htmlToText,
	type PayPeriod,
	Posting,
	readDate,
	readPay,
	readWorkplace,
} from "@exporter/postings";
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

function triggerArgs(
	search: SearchInput,
	cap: number,
	since: Date | null,
	ctx: PluginContext,
): TriggerArgs {
	const title = search.title.trim();
	if (title === "") throw new Error("linkedin.brightdata: the title is empty");
	const location = search.location?.trim();
	const range = timeRange(ageInDays(search, since, ctx.now?.() ?? new Date()));
	const input: Record<string, unknown> = {
		location:
			location === undefined || location === "" ? "Worldwide" : location,
		keyword: title,
	};
	if (range !== undefined) input.time_range = range;
	if (search.remote === "only") input.remote = "Remote";
	return {
		datasetId: DATASET_ID,
		discoverBy: "keyword",
		input: [input],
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
 */
export const VOLATILE_FIELDS = [
	"timestamp",
	"job_num_applicants",
	"job_posted_time",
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

/** `job_posted_date` when it reads as a date; else the relative `job_posted_time` back from `timestamp`. */
function posted(record: Record<string, unknown>): Posted {
	// A relative answer here would be counted from no real time, so it is ignored.
	const precise = readDate(record.job_posted_date, new Date(0));
	if (precise !== null && precise.precision !== "relative") {
		return { at: precise.at, precision: precise.precision };
	}
	const fetchedAt = readDate(record.timestamp, new Date(0));
	if (fetchedAt !== null && fetchedAt.precision !== "relative") {
		const relative = readDate(record.job_posted_time, fetchedAt.at);
		if (relative !== null) {
			return { at: relative.at, precision: relative.precision };
		}
	}
	return { at: null, precision: null };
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
		currency: text(salary.currency)?.toUpperCase() ?? null,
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
	const date = posted(record);
	const salary = pay(record);
	const html =
		text(record.job_description_formatted) ?? text(record.job_summary);
	return Posting.parse({
		source: SOURCE,
		sourcePostingId: id,
		url: httpUrl(record.url) ?? `https://www.linkedin.com/jobs/view/${id}/`,
		applyUrl: httpUrl(record.apply_link),
		title: text(record.job_title) ?? "",
		company: text(record.company_name) ?? "",
		locationText,
		workplace: readWorkplace({
			label: text(record.job_workplace_type),
			locationText,
		}),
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
	// The docs say the limit caps the records returned and that billing is per
	// delivered record; no page says the limit caps billing. Set after the
	// first real call is checked against the account's usage.
	enforcesRecordLimit: "unknown",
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
