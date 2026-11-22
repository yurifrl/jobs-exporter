// The search plugin `wellfound.apify`: Wellfound (formerly AngelList Talent)
// job postings through the Apify actor `blackfalcondata/wellfound-scraper`
// (D56). Wellfound has no public API and sits behind a bot check, so it is
// reached only through Apify (D57).
//
// Why this actor (Apify Store, read 2026-11-21): the most used Wellfound actor
// (about 2,800 users, 470 a month, rating 5.0, 99.8% of runs succeed), a
// free-text query, a remote switch, a posting-age filter and a total result
// limit as inputs, and salary as numbers. Priced per event: $0.005 per run
// start and $0.003 per job record, plus Apify platform usage.
// Page: https://apify.com/blackfalcondata/wellfound-scraper
//
// Input fields used (from the actor's README):
//   query          free text; a Wellfound category when the phrase is one,
//                  otherwise results are filtered by title words.
//   remote         boolean: "scrapes remote-filtered URLs".
//   maxAgeMinutes  keeps jobs posted within the last N minutes.
//   maxResults     "Maximum total job listings to return across all search
//                  threads (0 = unlimited)": the record cap.
// Not used: location (Wellfound location slugs such as "new-york"; a search's
// free-text location is not a slug, so it is not sent), roles, salaryMin,
// enrichDetail, enrichCompany.
//
// Output fields (from the README's example record): id ("5095010"), title,
// slug, portalUrl and detailUrl (both "https://wellfound.com/jobs/5095010-
// software-engineer"), compensation ("$176k – $204k"), salaryMin, salaryMax,
// salaryCurrency, description (plain text), descriptionMarkdown, jobType,
// postedAt (ISO time), locationNames (["New York"]), remote, wfhFlexible,
// atsSource, companyName, companySlug, company* details, isRepost,
// matchedSearch, source, scrapedAt. `directApply` is named in the README but
// not in the example.
//
// What the first real fixture must settle (NO REAL CALL HAS BEEN MADE):
//   * whether salaryMin and salaryMax are always yearly (assumed; the README
//     says currency and period come from each job's page with enrichDetail);
//   * what `directApply` holds; no apply link is read until it is seen.

import { Posting, readDate, readPay, readWorkplace } from "@exporter/postings";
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

const NAME = "wellfound.apify";
export const ACTOR_ID = "blackfalcondata~wellfound-scraper";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The age to ask for, in days: back to `since`, never further than the maximum age. */
function ageInDays(search: SearchInput, since: Date | null, now: Date): number {
	if (since === null) return search.maxAgeDays;
	const sinceDays = Math.ceil((now.getTime() - since.getTime()) / DAY_MS);
	return Math.min(search.maxAgeDays, Math.max(1, sinceDays));
}

function runArgs(
	search: SearchInput,
	cap: number,
	since: Date | null,
	ctx: PluginContext,
): RunArgs {
	const title = search.title.trim();
	if (title === "") throw new Error(`${NAME}: the title is empty`);
	const days = ageInDays(search, since, ctx.now?.() ?? new Date());
	return {
		actorId: ACTOR_ID,
		input: {
			query: title,
			remote: search.remote === "only",
			maxAgeMinutes: days * 24 * 60,
			maxResults: cap,
		},
		maxItems: cap,
	};
}

// ---- normalize ---------------------------------------------------------

/** Fields that change between two fetches of an unchanged posting. */
export const VOLATILE_FIELDS = [
	"scrapedAt",
	"matchedSearch",
	"companyLogo",
	"companyActivelyHiring",
	"companyGrowingFast",
	"companyBadges",
] as const;

function text(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function amount(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: null;
}

function wellfoundUrl(value: unknown): string | null {
	const t = text(value);
	if (t === null || !URL.canParse(t)) return null;
	const url = new URL(t);
	return url.protocol === "https:" &&
		(url.hostname === "wellfound.com" ||
			url.hostname.endsWith(".wellfound.com"))
		? t
		: null;
}

function postingId(record: Record<string, unknown>): string | null {
	const field = record.id;
	if (typeof field === "number" && Number.isSafeInteger(field) && field > 0) {
		return String(field);
	}
	const fromField = text(field);
	if (fromField !== null && /^\d+$/.test(fromField)) return fromField;
	// `/jobs/<id>-<slug>` in the posting's URL.
	const url = text(record.detailUrl) ?? text(record.portalUrl);
	return url === null
		? null
		: (/\/jobs\/(\d+)(?:-|\/|$|\?)/.exec(url)?.[1] ?? null);
}

/**
 * Maps one actor record to a posting. Pure: no network, no clock. Throws
 * when the record has no Wellfound job ID in `id` or in its URL.
 */
export function normalize(raw: RawRecord): Posting {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error(`${NAME}: the record is not an object`);
	}
	const record = raw as Record<string, unknown>;
	const id = postingId(record);
	if (id === null) {
		throw new Error(`${NAME}: no job ID in id or in the URL`);
	}
	const locations = Array.isArray(record.locationNames)
		? record.locationNames.map(text).filter((t): t is string => t !== null)
		: [];
	const locationText = locations.length > 0 ? locations.join("; ") : null;
	const date = readDate(record.postedAt, new Date(0));
	const exact = date !== null && date.precision !== "relative" ? date : null;
	const pay = readPay({
		text: text(record.compensation),
		min: amount(record.salaryMin),
		max: amount(record.salaryMax),
		currency: text(record.salaryCurrency)?.toUpperCase() ?? null,
		period: "year",
	});
	return Posting.parse({
		source: "wellfound",
		sourcePostingId: id,
		url:
			wellfoundUrl(record.detailUrl) ??
			wellfoundUrl(record.portalUrl) ??
			`https://wellfound.com/jobs/${id}`,
		applyUrl: null,
		title: text(record.title) ?? "",
		company: text(record.companyName) ?? "",
		locationText,
		workplace: readWorkplace({
			label: record.wfhFlexible === true ? "hybrid" : null,
			remote: record.remote === true ? true : null,
			locationText,
		}),
		postedAt: exact?.at ?? null,
		postedPrecision: exact?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.currency,
		payText: pay.text,
		description: text(record.description) ?? "",
	});
}

export const plugin: SearchPlugin = {
	name: NAME,
	source: "wellfound",
	provider: "apify",
	kind: "search",
	appliesInputs: { title: true, location: false, remote: true, age: true },
	// Billed per job record, and `maxResults` caps the records; no page says
	// in so many words that billing stops at the cap (the run-start fee and
	// platform usage come on top). Set after the first real run is checked
	// against the usage page.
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
