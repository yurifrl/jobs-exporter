// Calendar days in the configured time zone (`settings.timeZone`): the caps
// count per local day, and the session's "due today" ends at local midnight.

/** One formatter per time zone: building one costs far more than using it. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
	let format = formatters.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-CA", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		formatters.set(timeZone, format);
	}
	return format;
}

function partsIn(timeZone: string, at: Date) {
	const parts = formatterOf(timeZone).formatToParts(at);
	const get = (type: string) =>
		Number(parts.find((p) => p.type === type)?.value ?? "0");
	return {
		year: get("year"),
		month: get("month"),
		day: get("day"),
		hour: get("hour"),
		minute: get("minute"),
		second: get("second"),
	};
}

/** The zone's offset from UTC at an instant, in milliseconds. */
function offsetAt(timeZone: string, at: Date): number {
	const p = partsIn(timeZone, at);
	const local = Date.UTC(
		p.year,
		p.month - 1,
		p.day,
		p.hour,
		p.minute,
		p.second,
	);
	return local - Math.floor(at.getTime() / 1000) * 1000;
}

/** The local date of an instant, `YYYY-MM-DD`. */
export function dayOf(at: Date, timeZone: string): string {
	const p = partsIn(timeZone, at);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The instant a local date (`YYYY-MM-DD`) starts in the zone. */
export function startOfDay(day: string, timeZone: string): Date {
	const [y, m, d] = day.split("-").map(Number) as [number, number, number];
	const midnightUtc = Date.UTC(y, m - 1, d);
	// Two passes: the offset at the guess, then at the corrected instant (DST).
	let start = midnightUtc - offsetAt(timeZone, new Date(midnightUtc));
	start = midnightUtc - offsetAt(timeZone, new Date(start));
	if (dayOf(new Date(start), timeZone) === day) return new Date(start);
	// Local midnight does not exist (DST starts at 00:00, as in Brazil until
	// 2019 or Chile): the day starts at the jump, the first second that is on
	// `day`. `start` is still the day before; three hours later is on `day`.
	let before = start;
	let on = start + 3 * 3_600_000;
	while (on - before > 1000) {
		const mid = before + Math.floor((on - before) / 2000) * 1000;
		if (dayOf(new Date(mid), timeZone) === day) on = mid;
		else before = mid;
	}
	return new Date(on);
}

/** The local date `n` days after `day`. */
export function addDays(day: string, n: number): string {
	const [y, m, d] = day.split("-").map(Number) as [number, number, number];
	return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Where the local day of `at` starts and ends (the next day's start). */
export function dayBounds(
	at: Date,
	timeZone: string,
): { start: Date; end: Date } {
	const day = dayOf(at, timeZone);
	return {
		start: startOfDay(day, timeZone),
		end: startOfDay(addDays(day, 1), timeZone),
	};
}

/** Whole local days from `from`'s date to `to`'s date (negative when before). */
export function daysBetween(from: Date, to: Date, timeZone: string): number {
	const a = Date.parse(`${dayOf(from, timeZone)}T00:00:00Z`);
	const b = Date.parse(`${dayOf(to, timeZone)}T00:00:00Z`);
	return Math.round((b - a) / 86_400_000);
}
