// What the five remote job-board feed plugins share: reading fields, the
// workplace rule, and one direct GET (D57). No network access of its own;
// every request goes through `feedFetch` in `http.ts`.

import {
	type Pay,
	type PayPeriod,
	readPay,
	readWorkplace,
	type Workplace,
} from "@exporter/postings";
import type { PluginContext } from "./contract.ts";
import { feedFetch } from "./http.ts";

/** A trimmed string, or null when empty or not a string. */
export function text(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

/** A finite number from a number or digits; null otherwise. */
export function amount(value: unknown): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	const t = text(value);
	if (t === null) return null;
	const n = Number(t.replace(/,/g, ""));
	return Number.isFinite(n) ? n : null;
}

/** A positive amount; a zero means "not given" on these feeds. */
export function positiveAmount(value: unknown): number | null {
	const n = amount(value);
	return n !== null && n > 0 ? n : null;
}

/** An http(s) address, or null. */
export function httpUrl(value: unknown): string | null {
	const t = text(value);
	if (t === null || !URL.canParse(t)) return null;
	const { protocol } = new URL(t);
	return protocol === "https:" || protocol === "http:" ? t : null;
}

/** A plain object, or null. */
export function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** The non-empty strings of an array. */
export function strings(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.map(text).filter((s): s is string => s !== null);
}

/**
 * These boards list remote jobs, so a posting is remote unless its own fields
 * say hybrid or on-site.
 */
export function remoteUnlessSaid(
	label: string | null,
	locationText: string | null,
): Workplace {
	const read = readWorkplace({ label, locationText });
	return read === "unknown" ? "remote" : read;
}

/** Waits `ms`; replaced by `ctx.sleep` in tests. */
export function pause(ctx: PluginContext, ms: number): Promise<void> {
	if (ctx.sleep) return ctx.sleep(ms);
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One GET to the feed. A 429 (too many requests) is waited out (its
 * `Retry-After`, else 30 seconds) and sent again, up to three times. Throws
 * on any other status that is not 2xx.
 */
export async function feedGet(
	plugin: string,
	url: string,
	accept: string,
	ctx: PluginContext,
): Promise<Response> {
	for (let attempt = 0; ; attempt += 1) {
		const response = await feedFetch(
			url,
			{ method: "GET", headers: { accept } },
			ctx.fetch ? { fetch: ctx.fetch } : {},
		);
		if (response.ok) return response;
		if (response.status === 429 && attempt < RATE_LIMIT_RETRIES) {
			await pause(ctx, retryAfterMs(response.headers.get("retry-after")));
			continue;
		}
		throw new Error(
			`${plugin}: ${new URL(url).hostname} answered HTTP ${response.status}`,
		);
	}
}

/** How many times a request answered 429 (too many requests) is sent again. */
export const RATE_LIMIT_RETRIES = 3;
const DEFAULT_RETRY_AFTER_MS = 30_000;
const MAX_RETRY_AFTER_MS = 120_000;

/** `Retry-After` in seconds, capped at two minutes; 30 seconds when absent. */
function retryAfterMs(header: string | null): number {
	const seconds = Number(header);
	if (header === null || !Number.isFinite(seconds) || seconds < 0) {
		return DEFAULT_RETRY_AFTER_MS;
	}
	return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
}

/** One GET to the feed, read as JSON. */
export async function feedJson(
	plugin: string,
	url: string,
	ctx: PluginContext,
): Promise<unknown> {
	const response = await feedGet(plugin, url, "application/json", ctx);
	try {
		return await response.json();
	} catch {
		throw new Error(`${plugin}: the answer from ${url} is not JSON`);
	}
}

/** Whether a posting's date is known and before `since`. */
export function olderThan(at: Date | null, since: Date): boolean {
	return at !== null && at.getTime() < since.getTime();
}

/** Multipliers to a year for periods `readPay` does not take itself. */
const TO_YEAR: Record<string, number> = {
	week: 52,
	weekly: 52,
	fortnight: 26,
	fortnightly: 26,
	biweekly: 26,
};
const PERIOD_WORDS: Record<string, PayPeriod> = {
	hour: "hour",
	hourly: "hour",
	hr: "hour",
	month: "month",
	monthly: "month",
	year: "year",
	yearly: "year",
	annual: "year",
	annually: "year",
	yr: "year",
};

/**
 * Structured pay through `readPay`. Weekly and fortnightly amounts are made
 * yearly here (52 and 26). A period that is not understood keeps the numbers
 * out and the wording in `text`, so nothing is guessed. No period means
 * yearly.
 */
export function structuredPay(input: {
	min: number | null;
	max: number | null;
	currency: string | null;
	period: string | null;
	text?: string | null;
}): Pay {
	const currency = input.currency?.toUpperCase() ?? null;
	const word = input.period?.trim().toLowerCase() ?? null;
	if (input.min === null && input.max === null) {
		return readPay({ text: input.text ?? null, currency });
	}
	if (word === null || word === "") {
		return readPay({
			min: input.min,
			max: input.max,
			currency,
			text: input.text ?? null,
		});
	}
	const factor = TO_YEAR[word];
	if (factor !== undefined) {
		return readPay({
			min: input.min === null ? null : input.min * factor,
			max: input.max === null ? null : input.max * factor,
			currency,
			period: "year",
			text: input.text ?? null,
		});
	}
	const period = PERIOD_WORDS[word];
	if (period !== undefined) {
		return readPay({
			min: input.min,
			max: input.max,
			currency,
			period,
			text: input.text ?? null,
		});
	}
	const range = [input.min, input.max].filter((n) => n !== null).join("–");
	return {
		min: null,
		max: null,
		currency,
		text:
			input.text ?? `${range} ${currency ?? ""} ${word}`.replace(/\s+/g, " "),
	};
}

const MONEY_SIGN = String.raw`(?:US\$|CA\$|C\$|A\$|R\$|\$|€|£|(?:USD|CAD|EUR|GBP|AUD|BRL)\s?\$?)`;
const MONEY_NUMBER = String.raw`(?:\d{1,3}(?:[,.]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d+)?\s?[kK]\b|\d{2,3}(?:\.\d{1,2})?)`;
const MONEY_RANGE = new RegExp(
	`${MONEY_SIGN}\\s?${MONEY_NUMBER}(?:\\s?(?:USD|CAD|EUR|GBP|AUD|BRL))?\\s*(?:-|–|—|to)\\s*${MONEY_SIGN}?\\s?${MONEY_NUMBER}`,
	"g",
);
const PAY_WORDS =
	/\b(salary|salaries|compensation|pay|paid|range|base|ote|wage|rate|remuneration|earn|annual|hourly|usd|cad|eur|gbp)\b/i;
/** Yearly bounds outside which a range found in prose is not taken as pay. */
const PROSE_PAY_MIN = 10_000;
const PROSE_PAY_MAX = 2_000_000;

/**
 * Pay written in a description, such as "The base salary range is $145,000 -
 * $175,000" or "CAD $146,250 - CAD $195,000" or "$45 – $60 per hour". Only a
 * range with a currency, with a pay word in the 200 characters before it,
 * whose yearly amounts fall from 10,000 to 2,000,000, is taken. Returns null
 * otherwise, so a figure such as "$5M ARR" is not read as pay. `text` is the
 * matched wording.
 */
export function payInText(description: string | null): Pay | null {
	if (description === null) return null;
	for (const match of description.matchAll(MONEY_RANGE)) {
		const before = description.slice(
			Math.max(0, match.index - 200),
			match.index,
		);
		if (!PAY_WORDS.test(before) && !PAY_WORDS.test(match[0])) continue;
		const end = match.index + match[0].length;
		const after = description.slice(end, end + 30);
		const tail =
			/^\s*(?:USD|CAD|EUR|GBP|AUD|BRL)?\s*(?:\/\s*\p{L}+|per\s+\p{L}+|an?\s+(?:hour|year|month)|annually|hourly|yearly|monthly)?/iu.exec(
				after,
			)?.[0] ?? "";
		const wording = `${match[0]}${tail}`.replace(/\s+/g, " ").trim();
		const pay = readPay({ text: wording });
		if (
			pay.min !== null &&
			pay.max !== null &&
			pay.min >= PROSE_PAY_MIN &&
			pay.max <= PROSE_PAY_MAX
		) {
			return pay;
		}
	}
	return null;
}

/** `stated` when it has amounts, else pay found in the description, else `stated`. */
export function withPayInText(stated: Pay, description: string | null): Pay {
	if (stated.min !== null || stated.max !== null) return stated;
	return payInText(description) ?? stated;
}

/** A UTC offset such as -3 or 5.5 as "UTC-3" or "UTC+5:30"; text kept as is. */
export function utcOffset(value: unknown): string | null {
	if (typeof value === "string") return text(value);
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	const sign = value < 0 ? "-" : "+";
	const hours = Math.trunc(Math.abs(value));
	const minutes = Math.round((Math.abs(value) - hours) * 60);
	return `UTC${sign}${hours}${minutes > 0 ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

/** Throws unless `maxRequests` is a positive whole number. */
export function checkMaxRequests(plugin: string, maxRequests: number): void {
	if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) {
		throw new Error(`${plugin}: maxRequests must be a positive whole number`);
	}
}
