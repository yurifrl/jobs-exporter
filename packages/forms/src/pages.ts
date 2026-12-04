// `readPage` (L13): one public web page as markdown, for the study update
// skill, through Firecrawl Local. The same refusals as the form readers:
// LinkedIn is never read (not even sent to Firecrawl), nor an address that
// is not http or https or not a public host. The text is capped so one page
// cannot flood an AI caller's context.

import { scrape } from "./firecrawl.ts";
import { FormReadError, type ReaderDeps } from "./reader.ts";

/** The most characters of page text one read returns. */
export const PAGE_TEXT_LIMIT = 60_000;

export type PageRead = {
	/** The address asked for. */
	url: string;
	/** Where Firecrawl ended after redirects (the asked address when it did not say). */
	finalUrl: string;
	title: string | null;
	/** The page's own HTTP status; null when Firecrawl did not say. */
	status: number | null;
	/** The page as markdown, at most `limit` characters. */
	text: string;
	/** True when the text was cut at `limit`. */
	truncated: boolean;
	/** The length of the whole text before any cut. */
	length: number;
};

/**
 * Reads `link` through Firecrawl as markdown. Throws `FormReadError`:
 * `refused` (LinkedIn, before or after a redirect; not http or https; not a
 * public host), `not_configured`, or `failed` (Firecrawl down or answering
 * in another shape, or the page answered an error status).
 */
export async function readPage(
	link: string,
	deps: ReaderDeps,
	limit: number = PAGE_TEXT_LIMIT,
): Promise<PageRead> {
	if (!URL.canParse(link)) {
		throw new FormReadError("refused", `"${link}" is not an address`);
	}
	const url = new URL(link);
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new FormReadError(
			"refused",
			`only http and https pages are read, not ${url.protocol}`,
		);
	}
	if (url.username !== "" || url.password !== "") {
		throw new FormReadError(
			"refused",
			"an address with credentials is not read",
		);
	}
	const scraped = await scrape(url, ["markdown"], deps);
	if (scraped.endedOnLinkedIn) {
		throw new FormReadError(
			"refused",
			"The page redirected to LinkedIn, which is never read; it was dropped unread",
		);
	}
	if (scraped.status !== null && scraped.status >= 400) {
		throw new FormReadError(
			"page_status",
			`The page answered HTTP ${scraped.status}`,
		);
	}
	const whole = (scraped.data.markdown as string).trim();
	const truncated = whole.length > limit;
	// Never cut between the two halves of a surrogate pair.
	const end =
		truncated && /[\uD800-\uDBFF]/.test(whole.charAt(limit - 1))
			? limit - 1
			: limit;
	return {
		url: url.href,
		finalUrl: (scraped.finalUrl ?? url).href,
		title: scraped.title,
		status: scraped.status,
		text: truncated ? whole.slice(0, end) : whole,
		truncated,
		length: whole.length,
	};
}
