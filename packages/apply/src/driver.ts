// The browser driver contract (docs/designs/submission-manager-sm4-submit.md,
// S45). One file per driver: `playwright.ts` and `firecrawl.ts`. A driver
// executes a plan; it decides nothing. It never opens LinkedIn.

import type { Plan } from "./plan.ts";

/** Sends one request. The worker gives the firecrawl driver its checked one. */
export type Http = (
	input: string | URL,
	init?: RequestInit,
) => Promise<Response>;

/** The most characters of page text kept as evidence. */
export const PAGE_TEXT_LIMIT = 20_000;

export type DriverResult = {
	outcome: "submitted" | "previewed" | "failed";
	reason: string | null;
	finalUrl: string | null;
	/** At most `PAGE_TEXT_LIMIT` characters. */
	pageText: string | null;
	/** PNG: the filled form before the click. */
	before: Uint8Array | null;
	/** PNG: the page after the click. */
	after: Uint8Array | null;
};

/** What a driver needs besides the plan. */
export type DriverDeps = {
	/** The attached CV as HTML, printed to a PDF when the plan uploads it. */
	cvHtml: string | null;
	/** The cover letter as HTML, printed the same way; null when none. */
	coverLetterHtml: string | null;
};

export type DriverOptions = {
	/** Fill the form and stop before the click. */
	preview: boolean;
	timeoutMs: number;
};

/** A page as the driver loaded it, for building the plan. */
export type PageRead = {
	html: string;
	finalUrl: string;
};

/**
 * A page could not be read for a plan: a redirect to LinkedIn, a login page,
 * a captcha, or the browser not answering. The message says which.
 */
export class PageReadError extends Error {
	override name = "PageReadError";
}

export type BrowserDriver = {
	name: "playwright" | "firecrawl";
	/** Loads the page and returns its HTML after load; the plan is built from it. */
	readPage(url: string, options: { timeoutMs: number }): Promise<PageRead>;
	run(
		plan: Plan,
		options: DriverOptions,
		deps: DriverDeps,
	): Promise<DriverResult>;
};

/** A failed result with no evidence: the run stopped before the page opened. */
export function failed(reason: string): DriverResult {
	return {
		outcome: "failed",
		reason,
		finalUrl: null,
		pageText: null,
		before: null,
		after: null,
	};
}
