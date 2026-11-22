// The date reader. See "Readers" in docs/designs/exporter-v1.md.

import type { DatePrecision } from "../shape.ts";

export type ReadDate = { at: Date; precision: DatePrecision };

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIME =
	/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// RFC 822 and its successors, as in RSS: "Fri, 20 Nov 2026 10:00:00 GMT".
const RFC_822 =
	/^([A-Za-z]{3},\s*)?\d{1,2}\s+[A-Za-z]{3}\s+\d{2,4}\s+\d{2}:\d{2}(:\d{2})?\s*([A-Za-z]{1,5}|[+-]\d{4})$/;
const RELATIVE =
	/^(\d+|an?|one)\+?\s+(second|minute|min|hour|hr|day|week|month|year)s?\s+ago$/;
const DAY_MS = 86_400_000;
const UNIT_MS: Record<string, number> = {
	second: 1_000,
	minute: 60_000,
	min: 60_000,
	hour: 3_600_000,
	hr: 3_600_000,
	day: DAY_MS,
	week: 7 * DAY_MS,
	month: 30 * DAY_MS,
	year: 365 * DAY_MS,
};

/**
 * Reads an epoch (seconds or milliseconds, number or digits), an ISO date or
 * timestamp, an RFC 822 date, or a relative age such as "3 hours ago", which
 * is counted back from `fetchedAt`. Returns null for anything else.
 *
 * An ISO time with no offset is read as UTC.
 */
export function readDate(value: unknown, fetchedAt: Date): ReadDate | null {
	if (value instanceof Date) {
		return valid(value, "exact");
	}
	if (typeof value === "number") {
		return epoch(value);
	}
	if (typeof value !== "string") {
		return null;
	}
	const text = value.trim();
	if (/^\d{9,13}$/.test(text)) {
		return epoch(Number(text));
	}
	const day = ISO_DAY.exec(text);
	if (day) {
		return valid(new Date(`${text}T00:00:00Z`), "day");
	}
	if (ISO_TIME.test(text)) {
		const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(text);
		return valid(
			new Date(hasOffset ? text : `${text.replace(" ", "T")}Z`),
			"exact",
		);
	}
	if (RFC_822.test(text)) {
		return valid(new Date(text), "exact");
	}
	return relative(text.toLowerCase(), fetchedAt);
}

function epoch(value: number): ReadDate | null {
	if (!Number.isFinite(value) || value <= 0) return null;
	// Below 10^11 it is seconds (until the year 5138); above, milliseconds.
	return valid(new Date(value < 1e11 ? value * 1000 : value), "exact");
}

function relative(text: string, fetchedAt: Date): ReadDate | null {
	const now = fetchedAt.getTime();
	if (text === "just now" || text === "today") {
		return { at: new Date(now), precision: "relative" };
	}
	if (text === "yesterday") {
		return { at: new Date(now - DAY_MS), precision: "relative" };
	}
	const match = RELATIVE.exec(text);
	if (!match) return null;
	const [, count = "", unit = ""] = match;
	const n = /^\d+$/.test(count) ? Number(count) : 1;
	const unitMs = UNIT_MS[unit];
	if (unitMs === undefined) return null;
	return { at: new Date(now - n * unitMs), precision: "relative" };
}

function valid(date: Date, precision: DatePrecision): ReadDate | null {
	return Number.isNaN(date.getTime()) ? null : { at: date, precision };
}
