// The feed plugin `weworkremotely.rss`: We Work Remotely's public RSS
// feeds, fetched directly (`feedFetch`, D57) and read with the small
// parser in `rss.ts`.
//
// We Work Remotely's feed documentation page (weworkremotely.com/
// remote-job-rss-feed) refused to be read on 2026-11-21 (HTTP 403), so the
// shape below is from the research ("RSS per category ... `<region>` field",
// read once, directly, 2026-11-19, before the access rule) and from the
// feeds' widely used public format, checked on real answers (2026-11-22).
//   * One RSS 2.0 document per category at
//     `https://weworkremotely.com/categories/<category>.rss`, and one for all
//     jobs at `https://weworkremotely.com/remote-jobs.rss`. No paging. One
//     request per feed; a sync reads the feeds below in order until
//     `maxRequests`, and a job listed in two feeds is yielded once (by guid).
//   * Item elements: title ("Company: Job title"), region ("Anywhere in the
//     World", "USA Only", ...), country, state, skills, category, type
//     ("Full-Time"), description (escaped HTML), pubDate (RFC 822),
//     expires_at, guid and link (the posting's page), media:content@url (the
//     logo).
//   * The order of items is not documented, so a sync keeps the items posted
//     since `since` without stopping early.
//
// Settled by real answers (2026-11-22):
//   * The all-jobs feed holds only 100 items, the 10 newest of each of the
//     ten categories, so every category feed is read too (each about a month
//     of jobs).
//   * `country` starts with a flag emoji ("🇺🇸 United States of America"),
//     which is dropped. There is no salary element; pay is read from the
//     description when it states a range (`payInText`).

import { htmlToText, Posting, readDate } from "@exporter/postings";
import type { FeedPlugin, PluginContext, RawRecord } from "./contract.ts";
import {
	checkMaxRequests,
	feedGet,
	httpUrl,
	olderThan,
	pause,
	record,
	remoteUnlessSaid,
	structuredPay,
	text,
	withPayInText,
} from "./feeds.ts";
import { parseRssItems } from "./rss.ts";

const NAME = "weworkremotely.rss";
const FEED_PAUSE_MS = 1_000;

/** The feeds a sync reads, in order. All-jobs first; categories for coverage. */
export const FEED_URLS: readonly string[] = [
	"https://weworkremotely.com/remote-jobs.rss",
	"https://weworkremotely.com/categories/remote-back-end-programming-jobs.rss",
	"https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss",
	"https://weworkremotely.com/categories/remote-front-end-programming-jobs.rss",
	"https://weworkremotely.com/categories/remote-devops-sysadmin-jobs.rss",
	"https://weworkremotely.com/categories/remote-product-jobs.rss",
	"https://weworkremotely.com/categories/remote-design-jobs.rss",
	"https://weworkremotely.com/categories/remote-customer-support-jobs.rss",
	"https://weworkremotely.com/categories/remote-sales-and-marketing-jobs.rss",
	"https://weworkremotely.com/categories/remote-management-and-finance-jobs.rss",
	"https://weworkremotely.com/categories/all-other-remote-jobs.rss",
];

function posted(item: Record<string, unknown>) {
	const read = readDate(item.pubDate, new Date(0));
	return read !== null && read.precision !== "relative" ? read : null;
}

/** "Company: Job title"; with no colon the whole text is the title. */
function splitTitle(value: string | null): { company: string; title: string } {
	if (value === null) return { company: "", title: "" };
	const at = value.indexOf(": ");
	if (at <= 0) return { company: "", title: value };
	return {
		company: value.slice(0, at).trim(),
		title: value.slice(at + 2).trim(),
	};
}

function itemId(item: Record<string, unknown>): string | null {
	return text(item.guid) ?? text(item.link);
}

/** The text without a leading flag emoji ("🇺🇸 United States" to "United States"). */
function withoutFlag(value: unknown): string | null {
	return text(
		text(value)?.replace(/^(?:\p{Regional_Indicator}{2}\s*)+/u, "") ?? null,
	);
}

/** Region first, then state and country when given. */
function location(item: Record<string, unknown>): string | null {
	const parts = [
		text(item.region),
		text(item.state),
		withoutFlag(item.country),
	];
	const unique = [...new Set(parts.filter((p): p is string => p !== null))];
	return unique.length > 0 ? unique.join(", ") : null;
}

/**
 * Maps one RSS item (as read by `rss.ts`) to a posting. Pure. Throws when the
 * item has no guid or link, or the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const item = record(raw);
	if (item === null) throw new Error(`${NAME}: the record is not an object`);
	const id = itemId(item);
	if (id === null) throw new Error(`${NAME}: the item has no guid or link`);
	const { company, title } = splitTitle(text(item.title));
	const locationText = location(item);
	const date = posted(item);
	const statedPay = structuredPay({
		min: null,
		max: null,
		currency: null,
		period: null,
		text: text(item.salary),
	});
	const description = htmlToText(text(item.description));
	const pay = withPayInText(statedPay, description);
	return Posting.parse({
		source: "weworkremotely",
		sourcePostingId: id,
		url:
			httpUrl(item.link) ?? httpUrl(item.guid) ?? "https://weworkremotely.com/",
		// The apply button is on the posting's page.
		applyUrl: null,
		title,
		company,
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
 * Reads the feeds in order, one request each, until `maxRequests`. Yields the
 * items not older than `since`, each guid once.
 */
async function* sync(
	since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const seen = new Set<string>();
	const feeds = FEED_URLS.slice(0, maxRequests);
	for (const [index, url] of feeds.entries()) {
		if (index > 0) await pause(ctx, FEED_PAUSE_MS);
		const response = await feedGet(
			NAME,
			url,
			"application/rss+xml, application/xml;q=0.9, text/xml;q=0.8",
			ctx,
		);
		const xml = await response.text();
		if (!/<rss\b/i.test(xml)) {
			throw new Error(`${NAME}: the answer from ${url} is not an RSS feed`);
		}
		for (const item of parseRssItems(xml)) {
			const id = itemId(item);
			if (id !== null) {
				if (seen.has(id)) continue;
				seen.add(id);
			}
			if (olderThan(posted(item)?.at ?? null, since)) continue;
			yield item;
		}
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "weworkremotely",
	provider: "rss",
	kind: "feed",
	appliesInputs: { title: false, location: false, remote: false, age: false },

	// A free public feed: nothing is billed (proposed, PLAN.md after D57).
	// `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	requiredEnv: [],
	volatileFields: [],
	maxRequests: FEED_URLS.length,
	sync,
	normalize,
};

export default plugin;
