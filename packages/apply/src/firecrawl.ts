// The Firecrawl driver (S45): the plan as one `/v2/scrape` request with
// `actions`. Written, and off by default. Firecrawl Local ignores `actions`
// (it cannot click or type), so before sending anything the driver asks the
// service's capabilities and, when it cannot act, answers "failed" without
// calling. It is there for the day Firecrawl can.
//
// It makes no connection itself: the worker gives it `http`, which is
// `firecrawlFetch` (packages/sources/src/http.ts, the access rule).

import { parse } from "node-html-parser";
import {
	type BrowserDriver,
	type DriverResult,
	failed,
	type Http,
	PAGE_TEXT_LIMIT,
	PageReadError,
} from "./driver.ts";
import { nonPublicHost, notPublic } from "./hosts.ts";
import type { Plan, PlanStep } from "./plan.ts";

export const CANNOT_ACT = "this Firecrawl cannot click or type";

export type FirecrawlConfig = {
	/** Where Firecrawl is, without a trailing slash. */
	url: string;
	token: string | null;
	http: Http;
	/** What the service can do; the worker reads it from its settings. */
	capabilities: () => Promise<{ actions: boolean }>;
};

type Action =
	| { type: "click"; selector: string }
	| { type: "write"; text: string }
	| { type: "wait"; milliseconds: number }
	| { type: "executeJavascript"; script: string }
	| { type: "screenshot" };

const SETTLE_MS = 5000;
const LOAD_WAIT_MS = 3000;

const LINKEDIN = /(^|\.)(linkedin\.com|lnkd\.in)$/i;
function isLinkedIn(value: string): boolean {
	try {
		return LINKEDIN.test(new URL(value).hostname);
	} catch {
		return false;
	}
}

/** A select's options set by script: Firecrawl has no select action. */
function selectScript(selector: string, options: string[]): string {
	return `(() => {
	const el = document.querySelector(${JSON.stringify(selector)});
	if (!el) throw new Error("missing select");
	const wanted = ${JSON.stringify(options)};
	for (const option of el.options) option.selected = wanted.includes(option.text.trim());
	el.dispatchEvent(new Event("input", { bubbles: true }));
	el.dispatchEvent(new Event("change", { bubbles: true }));
})()`;
}

/** The actions of a step, or the reason Firecrawl's actions cannot say it. */
function actionsFor(step: PlanStep): Action[] | string {
	switch (step.kind) {
		case "fill":
			return [
				{ type: "click", selector: step.selector },
				{ type: "write", text: step.value },
			];
		case "select":
			return [
				{
					type: "executeJavascript",
					script: selectScript(step.selector, step.options),
				},
			];
		case "choose":
			return [{ type: "click", selector: step.selector }];
		case "check":
			// A click changes the state: the plan has a step only where it changes.
			return [{ type: "click", selector: step.selector }];
		case "upload":
			return "a file upload cannot be said in Firecrawl actions";
	}
}

function headers(token: string | null): Record<string, string> {
	const out: Record<string, string> = {
		"content-type": "application/json",
		accept: "application/json",
	};
	if (token) out.authorization = `Bearer ${token}`;
	return out;
}

type ScrapeAnswer = {
	success?: unknown;
	error?: unknown;
	data?: {
		rawHtml?: unknown;
		markdown?: unknown;
		actions?: { screenshots?: unknown };
		metadata?: { url?: unknown; sourceURL?: unknown; statusCode?: unknown };
	};
};

async function scrape(
	config: FirecrawlConfig,
	body: Record<string, unknown>,
): Promise<ScrapeAnswer> {
	const response = await config.http(
		`${config.url.replace(/\/+$/, "")}/v2/scrape`,
		{
			method: "POST",
			headers: headers(config.token),
			body: JSON.stringify(body),
		},
	);
	if (!response.ok) {
		// The service says why in `error`; keep it, short.
		let why = "";
		try {
			const text = (await response.text()).trim();
			let reason = text;
			try {
				const error = (JSON.parse(text) as { error?: unknown } | null)?.error;
				if (typeof error === "string") reason = error.trim();
			} catch {
				// Not JSON: the text itself.
			}
			if (reason !== "") why = `: ${reason.replace(/\s+/g, " ").slice(0, 200)}`;
		} catch {
			// No body to read.
		}
		throw new Error(`Firecrawl answered HTTP ${response.status}${why}`);
	}
	let answer: unknown;
	try {
		answer = await response.json();
	} catch {
		throw new Error("Firecrawl did not answer with JSON");
	}
	const parsed = (answer ?? {}) as ScrapeAnswer;
	if (parsed.success === false) {
		const why = typeof parsed.error === "string" ? `: ${parsed.error}` : "";
		throw new Error(`Firecrawl failed${why}`);
	}
	return parsed;
}

/** A PNG from a data address; null for a link (it cannot be fetched here). */
function pngOf(value: unknown): Uint8Array | null {
	if (typeof value !== "string") return null;
	const match = /^data:image\/png;base64,(.+)$/.exec(value);
	return match?.[1] ? Uint8Array.from(Buffer.from(match[1], "base64")) : null;
}

export function createFirecrawlDriver(config: FirecrawlConfig): BrowserDriver {
	return {
		name: "firecrawl",

		async readPage(url, { timeoutMs }) {
			if (isLinkedIn(url)) {
				throw new PageReadError("LinkedIn is never opened by the app");
			}
			const refused = nonPublicHost(url);
			if (refused !== null) throw new PageReadError(notPublic(refused));
			let answer: ScrapeAnswer;
			try {
				answer = await scrape(config, {
					url,
					formats: ["rawHtml"],
					waitFor: LOAD_WAIT_MS,
					timeout: timeoutMs,
				});
			} catch (error) {
				throw new PageReadError(
					error instanceof Error ? error.message : String(error),
				);
			}
			const html = answer.data?.rawHtml;
			if (typeof html !== "string") {
				throw new PageReadError("Firecrawl returned no page");
			}
			const finalUrl = answer.data?.metadata?.url;
			// Firecrawl follows redirects itself: where it ended is checked, and
			// the page is dropped when that is LinkedIn or not a public address.
			if (typeof finalUrl === "string") {
				if (isLinkedIn(finalUrl)) {
					throw new PageReadError("the page redirects to LinkedIn");
				}
				if (nonPublicHost(finalUrl) !== null) {
					throw new PageReadError(
						"the page redirects to an address that is not public",
					);
				}
			}
			return {
				html,
				finalUrl: typeof finalUrl === "string" ? finalUrl : url,
			};
		},

		async run(plan, options): Promise<DriverResult> {
			if (isLinkedIn(plan.url)) {
				return failed("LinkedIn is never opened by the app; apply by hand");
			}
			const refused = nonPublicHost(plan.url);
			if (refused !== null) return failed(notPublic(refused));
			if (!plan.submitSelector) return failed("the plan has no submit button");
			let capabilities: { actions: boolean };
			try {
				capabilities = await config.capabilities();
			} catch (error) {
				return failed(
					`could not ask Firecrawl what it can do: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
			if (!capabilities.actions) return failed(CANNOT_ACT);

			const actions: Action[] = [];
			for (const step of plan.steps) {
				const made = actionsFor(step);
				if (typeof made === "string") return failed(made);
				actions.push(...made);
			}
			actions.push({ type: "screenshot" });
			if (!options.preview) {
				actions.push(
					{ type: "click", selector: plan.submitSelector },
					{ type: "wait", milliseconds: SETTLE_MS },
					{ type: "screenshot" },
				);
			}

			let answer: ScrapeAnswer;
			try {
				answer = await scrape(config, {
					url: plan.url,
					formats: ["markdown", "rawHtml"],
					actions,
					timeout: options.timeoutMs,
				});
			} catch (error) {
				return failed(error instanceof Error ? error.message : String(error));
			}
			return result(plan, answer, options.preview);
		},
	};
}

function result(
	plan: Plan,
	answer: ScrapeAnswer,
	preview: boolean,
): DriverResult {
	const data = answer.data ?? {};
	const shots = Array.isArray(data.actions?.screenshots)
		? (data.actions?.screenshots as unknown[])
		: [];
	const before = pngOf(shots[0]);
	const after = preview ? null : pngOf(shots[1]);
	const markdown = typeof data.markdown === "string" ? data.markdown : null;
	const finalUrl =
		typeof data.metadata?.url === "string"
			? data.metadata.url
			: typeof data.metadata?.sourceURL === "string"
				? data.metadata.sourceURL
				: null;
	const base = {
		finalUrl,
		pageText: markdown === null ? null : markdown.slice(0, PAGE_TEXT_LIMIT),
		before,
		after,
	};
	if (preview) return { outcome: "previewed", reason: null, ...base };

	// Firecrawl cannot say whether the server accepted the form: it was sent
	// when the form's submit button is gone, or the address changed.
	const html = typeof data.rawHtml === "string" ? data.rawHtml : null;
	const stillThere =
		html !== null && plan.submitSelector
			? parse(html).querySelector(plan.submitSelector) !== null
			: true;
	if (stillThere && (finalUrl === null || finalUrl === plan.url)) {
		return {
			outcome: "failed",
			reason:
				"the form was still on the page after the click, so it is not known whether it was sent",
			...base,
		};
	}
	return { outcome: "submitted", reason: null, ...base };
}
