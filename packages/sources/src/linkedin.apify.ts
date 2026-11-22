// The search plugin `linkedin.apify`: LinkedIn job postings through the Apify
// actor `curious_coder/linkedin-jobs-scraper` (D55: the second LinkedIn
// provider; it runs only when named).
//
// Why this actor (Apify Store, read 2026-11-21): the most used LinkedIn jobs
// actor (about 183,000 users, 13,400 a month, rating 4.5, 99.7% of runs
// succeed), no LinkedIn login or cookies, priced per result event "from
// $1.00 / 1,000 results". Page: https://apify.com/curious_coder/linkedin-jobs-scraper
//
// Input fields used (from the actor's input schema page):
//   urls            LinkedIn job search URLs. The search is given as one URL,
//                   built here and only ever sent to Apify (nothing on this
//                   machine opens it). `keywords`, `location` and
//                   `f_TPR=r<seconds>` (posted within) survive the actor's
//                   "AI search" conversion; `f_WT=2` (remote) is turned into
//                   a keyword, so the remote filter is loose.
//   limitPerSource  the most jobs collected per URL: the record cap.
//   scrapeCompany   false: one request less per job; the company name and
//                   the job fields do not need it.
// Not used: keywords/location fields (ignored when urls is given), geoId,
// splitByLocation.
//
// Output fields (from the actor's README and its example record, which it
// says "might be slightly outdated"): id ("3692563200", the LinkedIn job ID),
// link (the LinkedIn posting URL, with tracking parameters), title,
// companyName, location, salaryInfo (["$17.00", "$19.00"]), postedAt
// ("2023-08-16"), postedAtTimestamp, postedAtRelative, descriptionHtml,
// descriptionText, applyUrl ("" when the job is applied for on LinkedIn),
// applyMethod, applicantsCount, employmentType, seniorityLevel,
// workRemoteAllowed, workplaceTypes, companyLogo, jobPoster*, benefits,
// insights.
//
// What the first real fixture must settle (NO REAL CALL HAS BEEN MADE):
//   * whether postedAtTimestamp is in milliseconds (assumed; `readDate` reads
//     seconds or milliseconds by length);
//   * the shape of workplaceTypes (assumed: strings such as "Remote");
//   * salaryInfo's period: none is given, so the reader's default (yearly)
//     applies unless the text names one; hourly amounts like the example's
//     "$17.00" are then read as yearly and dropped as implausible downstream.
//
// The source posting ID is the numeric LinkedIn job ID, as in
// `linkedin.brightdata`, so the same job fetched through both providers is one
// `postings` row with an origin row per provider (D34).

import {
	htmlToText,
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
	apifyAuth,
	buildRunRequest,
	downloadRun,
	pollRun,
	type RunArgs,
	startRun,
	TOKEN_VARIABLE,
} from "./providers/apify.ts";

const NAME = "linkedin.apify";
export const ACTOR_ID = "curious_coder~linkedin-jobs-scraper";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The age to ask for, in days: back to `since`, never further than the maximum age. */
function ageInDays(search: SearchInput, since: Date | null, now: Date): number {
	if (since === null) return search.maxAgeDays;
	const sinceDays = Math.ceil((now.getTime() - since.getTime()) / DAY_MS);
	return Math.min(search.maxAgeDays, Math.max(1, sinceDays));
}

/**
 * What may differ per filter on LinkedIn: where to look. Empty means
 * "Worldwide". Several places go to the actor in one run, one URL each.
 */
export const customFields = z.strictObject({
	locations: z.array(z.string().trim().min(1)).default([]).meta({
		title: "Locations",
		description: 'Where to look; empty means "Worldwide"',
	}),
});

/**
 * The LinkedIn search URLs handed to the actor, one per location. Never
 * opened here.
 */
export function searchUrls(
	search: SearchInput,
	since: Date | null,
	now: Date,
): string[] {
	const title = search.title.trim();
	if (title === "") throw new Error(`${NAME}: the title is empty`);
	const { locations } = customFields.parse(search.custom);
	return (locations.length === 0 ? ["Worldwide"] : locations).map(
		(location) => {
			const query = new URLSearchParams({
				keywords: title,
				location,
				f_TPR: `r${ageInDays(search, since, now) * 24 * 60 * 60}`,
				sortBy: "DD",
			});
			if (search.remote === "only") query.set("f_WT", "2");
			return `https://www.linkedin.com/jobs/search/?${query}`;
		},
	);
}

function runArgs(
	search: SearchInput,
	cap: number,
	since: Date | null,
	ctx: PluginContext,
): RunArgs {
	return {
		actorId: ACTOR_ID,
		input: {
			urls: searchUrls(search, since, ctx.now?.() ?? new Date()),
			limitPerSource: cap,
			scrapeCompany: false,
		},
		// The cap is the total of the run, whatever the number of URLs.
		maxItems: cap,
	};
}

// ---- normalize ---------------------------------------------------------

/**
 * Fields that change between two fetches of an unchanged posting: counts,
 * relative ages, signed media links and LinkedIn's "insights" badges.
 */
export const VOLATILE_FIELDS = [
	"applicantsCount",
	"postedAtRelative",
	"companyLogo",
	"jobPosterPhoto",
	"benefits",
	"insights",
	"companyEmployeesCount",
] as const;

// Same patterns as `linkedin.brightdata`, so both find the same ID.
const ID_IN_PATH = /\/jobs\/view\/(?:[^/?#]*-)?(\d+)\/?(?:[?#]|$)/;
const ID_IN_QUERY = /[?&]currentJobId=(\d+)(?:&|#|$)/;

function text(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function httpUrl(value: unknown): string | null {
	const t = text(value);
	if (t === null || !URL.canParse(t)) return null;
	const { protocol } = new URL(t);
	return protocol === "https:" || protocol === "http:" ? t : null;
}

/** The LinkedIn job ID: the `id` field, else the number in `link`. */
function postingId(record: Record<string, unknown>): string | null {
	const field = record.id;
	const fromField =
		typeof field === "number" && Number.isSafeInteger(field) && field > 0
			? String(field)
			: text(field);
	if (fromField !== null && /^\d+$/.test(fromField)) return fromField;
	const url = text(record.link) ?? text(record.jobUrl);
	if (url === null) return null;
	return ID_IN_PATH.exec(url)?.[1] ?? ID_IN_QUERY.exec(url)?.[1] ?? null;
}

/** `postedAtTimestamp` when present (exact), else `postedAt` (a day). */
function posted(record: Record<string, unknown>) {
	for (const value of [record.postedAtTimestamp, record.postedAt]) {
		// A relative answer would be counted from no real time; ignored.
		const read = readDate(value, new Date(0));
		if (read !== null && read.precision !== "relative") return read;
	}
	return null;
}

function workplaceLabel(record: Record<string, unknown>): string | null {
	const types = record.workplaceTypes;
	if (Array.isArray(types)) {
		const labels = types.map(text).filter((t): t is string => t !== null);
		if (labels.length > 0) return labels.join(", ");
	}
	return text(types);
}

function payText(record: Record<string, unknown>): string | null {
	const info = record.salaryInfo;
	if (Array.isArray(info)) {
		const parts = info.map(text).filter((t): t is string => t !== null);
		return parts.length === 0 ? null : parts.join(" - ");
	}
	return text(info);
}

/**
 * Maps one actor record to a posting. Pure: no network, no clock. Throws
 * when the record has no LinkedIn job ID in `id` or in its link.
 */
export function normalize(raw: RawRecord): Posting {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error(`${NAME}: the record is not an object`);
	}
	const record = raw as Record<string, unknown>;
	const id = postingId(record);
	if (id === null) {
		throw new Error(`${NAME}: no job ID in id or in the link`);
	}
	const locationText = text(record.location);
	const date = posted(record);
	const pay = readPay({ text: payText(record) });
	const html = text(record.descriptionHtml);
	return Posting.parse({
		source: "linkedin",
		sourcePostingId: id,
		url: httpUrl(record.link) ?? `https://www.linkedin.com/jobs/view/${id}/`,
		applyUrl: httpUrl(record.applyUrl),
		title: text(record.title) ?? "",
		company: text(record.companyName) ?? "",
		locationText,
		workplace: readWorkplace({
			label: workplaceLabel(record),
			remote: record.workRemoteAllowed === true ? true : null,
			locationText,
		}),
		postedAt: date?.at ?? null,
		postedPrecision: date?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.currency,
		payText: pay.text,
		description:
			html !== null ? htmlToText(html) : (text(record.descriptionText) ?? ""),
	});
}

export const plugin: SearchPlugin = {
	name: NAME,
	source: "linkedin",
	provider: "apify",
	kind: "search",
	// The keyword, location and age go in the search URL; remote becomes a
	// keyword in the actor's AI search, so it is loose.
	appliesInputs: { title: true, location: true, remote: true, age: true },
	customFields,
	// The actor is priced per result event. Apify's `maxItems` caps billing
	// only for pay-per-result actors, and `limitPerSource` caps the items
	// collected; no page says the two together cap what a per-event actor
	// bills. Set after the first real run is checked against the usage page.
	enforcesRecordLimit: "unknown",
	requiredEnv: [TOKEN_VARIABLE],

	describeTrigger(search, cap, since, ctx): TriggerDescription {
		return buildRunRequest(runArgs(search, cap, since, ctx));
	},
	async trigger(search, cap, since, ctx) {
		return startRun(runArgs(search, cap, since, ctx), apifyAuth(NAME, ctx));
	},
	async poll(providerRunId, ctx) {
		return pollRun(providerRunId, apifyAuth(NAME, ctx));
	},
	async *download(providerRunId, ctx) {
		yield* downloadRun(providerRunId, apifyAuth(NAME, ctx));
	},
	volatileFields: VOLATILE_FIELDS,
	normalize,
};

export default plugin;
