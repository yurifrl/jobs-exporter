/**
 * The cron expressions a filter's `schedule` accepts: what Temporal
 * Schedules run (`cronExpressions`), narrowed to the common form so a typo
 * is refused when the filter is saved, not when the schedule is written.
 *
 * Accepted: five fields, `minute hour day-of-month month day-of-week`, each
 * `*`, a number, a range `a-b`, a step `* /n` or `a-b/n`, or a list of those
 * joined by commas; month and weekday names (`JAN`, `MON`); and the macros
 * `@hourly`, `@daily`, `@midnight`, `@weekly`, `@monthly`, `@yearly`,
 * `@annually`. Times are in the app's time zone (`TIMEZONE`).
 *
 * Plain values only: safe to import in Temporal's workflow sandbox.
 */

export const CRON_MACROS = [
	"@hourly",
	"@daily",
	"@midnight",
	"@weekly",
	"@monthly",
	"@yearly",
	"@annually",
] as const;

const MONTHS = [
	"JAN",
	"FEB",
	"MAR",
	"APR",
	"MAY",
	"JUN",
	"JUL",
	"AUG",
	"SEP",
	"OCT",
	"NOV",
	"DEC",
];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

type Field = {
	name: string;
	min: number;
	max: number;
	/** Names for the values from `min` up, e.g. JAN for 1. */
	names?: string[];
};

const FIELDS: Field[] = [
	{ name: "minute", min: 0, max: 59 },
	{ name: "hour", min: 0, max: 23 },
	{ name: "day of month", min: 1, max: 31 },
	{ name: "month", min: 1, max: 12, names: MONTHS },
	{ name: "day of week", min: 0, max: 6, names: DAYS },
];

/** The number a field value stands for, or undefined when it is not one. */
function value(field: Field, text: string): number | undefined {
	if (/^\d+$/.test(text)) {
		const n = Number(text);
		return n >= field.min && n <= field.max ? n : undefined;
	}
	const index = field.names?.indexOf(text.toUpperCase()) ?? -1;
	return index >= 0 ? field.min + index : undefined;
}

/** What is wrong with one comma-separated part of a field, if anything. */
function partProblem(field: Field, part: string): string | undefined {
	const [range, step, extra] = part.split("/");
	if (range === undefined || extra !== undefined) {
		return `"${part}" in the ${field.name} field has more than one "/"`;
	}
	if (step !== undefined && !/^[1-9]\d*$/.test(step)) {
		return `the step "${step}" in the ${field.name} field is not a whole number above 0`;
	}
	if (range === "*") return undefined;
	const [from, to, more] = range.split("-");
	if (from === undefined || more !== undefined) {
		return `"${range}" in the ${field.name} field is not a value or a range`;
	}
	const start = value(field, from);
	const bounds = `${field.min} to ${field.max}`;
	if (start === undefined) {
		return `"${from}" is not a valid ${field.name} (${bounds})`;
	}
	if (to === undefined) return undefined;
	const end = value(field, to);
	if (end === undefined) {
		return `"${to}" is not a valid ${field.name} (${bounds})`;
	}
	if (end < start) {
		return `the range "${range}" in the ${field.name} field runs backwards`;
	}
	return undefined;
}

/**
 * What is wrong with `expression` as a schedule, in words a person can act
 * on, or undefined when it is a valid cron expression.
 */
export function cronProblem(expression: string): string | undefined {
	const text = expression.trim();
	if (text.startsWith("@")) {
		return (CRON_MACROS as readonly string[]).includes(text.toLowerCase())
			? undefined
			: `"${text}" is not a known macro (${CRON_MACROS.join(", ")})`;
	}
	const fields = text.split(/\s+/).filter((f) => f !== "");
	if (fields.length !== FIELDS.length) {
		return `a cron expression has 5 fields (minute hour day-of-month month day-of-week), "${text}" has ${fields.length}`;
	}
	for (const [i, field] of FIELDS.entries()) {
		for (const part of (fields[i] as string).split(",")) {
			const problem = partProblem(field, part);
			if (problem !== undefined) return problem;
		}
	}
	return undefined;
}
