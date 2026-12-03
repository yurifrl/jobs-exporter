// The one call to Firecrawl Local (S41, S42) that the readers share: the
// `html` form reader asks for the raw HTML, `readPage` (L13) for markdown.
//
//   POST {FIRECRAWL_URL}/v2/scrape
//   { url, formats: [...], waitFor: 3000 }
//   -> { success: true, data: { rawHtml?, markdown?, metadata: { statusCode, url, title } } }
//
// No connection is made here: `http` is the API's checked request function
// (the access rule in `packages/sources/src/http.ts`), which refuses LinkedIn and
// non-public pages a second time.

import { isLinkedIn } from "./linkedin.ts";
import { FormReadError, type ReaderDeps } from "./reader.ts";

/** How long Firecrawl waits after the page loads, for script-built pages. */
const WAIT_FOR_MS = 3000;

/**
 * Whether a host is not a public name: an IP address, `localhost` in any
 * spelling, a name with no dot (a service of the compose network), `.local` or
 * `.internal`. The same rule as `isNonPublicPageHost` in `@exporter/sources`,
 * which the access rule applies to the address sent to Firecrawl; copied here
 * because packages do not import each other, and used on the address Firecrawl
 * says it ended on after any redirect.
 */
export function isNonPublicHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/\.+$/, "");
	return (
		host === "" ||
		hostname.includes("..") ||
		host.startsWith("[") ||
		/^[0-9.]+$/.test(host) ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		!host.includes(".") ||
		host.endsWith(".local") ||
		host.endsWith(".internal")
	);
}

export type Scraped = {
	/** Firecrawl's `data`: the formats asked for, and `metadata`. */
	data: Record<string, unknown>;
	/** Where Firecrawl ended after redirects; null when it did not say. */
	finalUrl: URL | null;
	/** The page's own HTTP status; null when Firecrawl did not say. */
	status: number | null;
	/** The page's title from Firecrawl's metadata; null when it has none. */
	title: string | null;
	/** True when Firecrawl followed a redirect to LinkedIn: the page is not read. */
	endedOnLinkedIn: boolean;
};

/**
 * Scrapes one public page through Firecrawl. Throws `FormReadError`:
 * `refused` for a LinkedIn or non-public address (nothing is sent),
 * `not_configured` without Firecrawl (nothing is sent), `failed` when
 * Firecrawl did not answer as expected or ended on a non-public address.
 * A redirect to LinkedIn is not an error: `endedOnLinkedIn` is set and the
 * caller drops `data` unread.
 */
export async function scrape(
	url: URL,
	formats: readonly string[],
	{ http, firecrawl }: ReaderDeps,
): Promise<Scraped> {
	if (isLinkedIn(url)) {
		throw new FormReadError("refused", "LinkedIn is never fetched");
	}
	if (isNonPublicHost(url.hostname)) {
		throw new FormReadError(
			"refused",
			`${url.hostname} is not a public address, so it is not read`,
		);
	}
	if (firecrawl === null) {
		throw new FormReadError("not_configured", "Firecrawl is not configured");
	}
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: "application/json",
	};
	if (firecrawl.token) headers.authorization = `Bearer ${firecrawl.token}`;
	const response = await http(endpoint(firecrawl.url), {
		method: "POST",
		headers,
		body: JSON.stringify({ url: url.href, formats, waitFor: WAIT_FOR_MS }),
	});
	if (!response.ok) {
		throw new FormReadError(
			"failed",
			`Firecrawl answered HTTP ${response.status}${await serviceReason(response)}`,
		);
	}
	let answer: unknown;
	try {
		answer = await response.json();
	} catch {
		throw new FormReadError("failed", "Firecrawl did not answer with JSON");
	}
	const body = (answer ?? {}) as {
		success?: unknown;
		error?: unknown;
		data?: unknown;
	};
	const data = body.data;
	if (
		body.success === false ||
		typeof data !== "object" ||
		data === null ||
		formats.some(
			(format) => typeof (data as Record<string, unknown>)[format] !== "string",
		)
	) {
		const why = typeof body.error === "string" ? `: ${body.error}` : "";
		throw new FormReadError("failed", `Firecrawl returned no page${why}`);
	}
	const record = data as Record<string, unknown>;
	const metadata = (record.metadata ?? {}) as {
		statusCode?: unknown;
		url?: unknown;
		title?: unknown;
	};
	// Firecrawl follows redirects itself: `metadata.url` is where it ended
	// (`metadata.sourceURL` is the address it was asked for). A page that
	// ended on LinkedIn or on a non-public address is thrown away unread.
	let finalUrl: URL | null = null;
	if (typeof metadata.url === "string" && URL.canParse(metadata.url)) {
		finalUrl = new URL(metadata.url);
	}
	if (
		finalUrl !== null &&
		isNonPublicHost(finalUrl.hostname) &&
		!isLinkedIn(finalUrl)
	) {
		throw new FormReadError(
			"refused",
			`The page redirected to ${finalUrl.hostname}, which is not a public address, so it was not read`,
		);
	}
	const title =
		typeof metadata.title === "string" && metadata.title.trim() !== ""
			? metadata.title.trim()
			: null;
	return {
		data: record,
		finalUrl,
		status:
			typeof metadata.statusCode === "number" ? metadata.statusCode : null,
		title,
		endedOnLinkedIn: finalUrl !== null && isLinkedIn(finalUrl),
	};
}

/** The service's own words about a failure: its `error`, or a short plain body. */
async function serviceReason(response: Response): Promise<string> {
	let text = "";
	try {
		text = (await response.text()).trim();
	} catch {
		return "";
	}
	let reason = text;
	try {
		const error = (JSON.parse(text) as { error?: unknown } | null)?.error;
		if (typeof error === "string") reason = error.trim();
	} catch {
		// Not JSON: the text itself, cut below.
	}
	if (reason === "") return "";
	return `: ${reason.replace(/\s+/g, " ").slice(0, 200)}`;
}

function endpoint(base: string): string {
	return `${base.replace(/\/+$/, "")}/v2/scrape`;
}
