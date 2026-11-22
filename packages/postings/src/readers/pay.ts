// The pay reader. See "Readers" in docs/designs/exporter-v1.md.

export type PayPeriod = "hour" | "month" | "year";

export type PayInput = {
	/** The pay as the source wrote it. Parsed when `min` and `max` are not given. */
	text?: string | null;
	/** Structured amounts from the source, per `period`. */
	min?: number | null;
	max?: number | null;
	/** ISO 4217 code. Used when the text names no currency. */
	currency?: string | null;
	/** Used when the text names no period. Defaults to `year`. */
	period?: PayPeriod | null;
};

export type Pay = {
	/** Yearly, rounded to a whole number. */
	min: number | null;
	max: number | null;
	currency: string | null;
	/** The original wording, kept whether or not it was parsed. */
	text: string | null;
};

/** Fixed factors to a year: 2,080 working hours; 12 months. */
const PER_YEAR: Record<PayPeriod, number> = { hour: 2080, month: 12, year: 1 };

// Longest first, so "R$" and "MX$" win over "$".
const SYMBOLS: readonly [string, string][] = [
	["MX$", "MXN"],
	["NZ$", "NZD"],
	["HK$", "HKD"],
	["R$", "BRL"],
	["US$", "USD"],
	["CA$", "CAD"],
	["C$", "CAD"],
	["A$", "AUD"],
	["S$", "SGD"],
	["$", "USD"],
	["€", "EUR"],
	["£", "GBP"],
	["₹", "INR"],
];
// A code named in the text wins over a symbol: "$912,000 - $1,254,000 MXN"
// is in pesos. The codes are those with a rate in `USD_PER_UNIT`.
export const CURRENCY_CODES =
	"USD|BRL|EUR|GBP|CAD|AUD|MXN|SGD|INR|PLN|CHF|JPY|NZD|HKD|COP|CLP|ARS|SEK|NOK|DKK|ZAR|ILS|AED|PHP|CZK|HUF|RON";
// Upper case only, so a word such as "ars" or "cop" is not a code; the
// common ones are also taken in lower case.
const CODES = new RegExp(`\\b(?:${CURRENCY_CODES}|usd|brl|eur|gbp|cad|aud)\\b`);

const PERIODS: readonly [PayPeriod, RegExp][] = [
	[
		"hour",
		/(\/\s*h(ou)?r?\b|\bper hour\b|\bhourly\b|\ban hour\b|\/\s*hora\b|\bpor hora\b)/i,
	],
	[
		"month",
		/(\/\s*mo(nth)?\b|\bper month\b|\bmonthly\b|\ba month\b|\/\s*m[eê]s\b|\bpor m[eê]s\b|\bmensal\b)/i,
	],
	[
		"year",
		/(\/\s*y(ea)?r\b|\bper year\b|\byearly\b|\bannual(ly)?\b|\ba year\b|\/\s*ano\b|\bpor ano\b|\banual\b)/i,
	],
];

// One amount: digits with separators, an optional k or m.
// The suffix must not start a word ("8.000 mês" is not 8 million).
const AMOUNT = /(\d[\d.,]*)\s*([km](?!\p{L}))?/giu;
const RANGE_GAP =
	/^\s*(-|–|—|to|a|até)\s*([A-Z]{3}\s*)?(MX\$|NZ\$|HK\$|R\$|US\$|CA\$|C\$|A\$|S\$|\$|€|£|₹)?\s*$/i;
// A period written after the first amount of a range, as in "$170K/yr -
// $200K/yr" or "R$ 8.000/mês - R$ 10.000/mês". Skipped before the gap is read.
const PERIOD_AFTER_AMOUNT = /^\s*(?:\/\s*\p{L}+\.?|per\s+\p{L}+)/iu;

/**
 * Turns structured amounts, or text such as "$170k - $200k", "R$ 8.000 /
 * mês", "$45/hr" or "$170K/yr - $200K/yr", into a yearly minimum and
 * maximum with a currency. Hourly and monthly amounts are multiplied by
 * fixed factors. Nothing is converted between currencies. When there is no
 * currency or no amount, the numbers are null and the text is kept.
 */
export function readPay(input: PayInput): Pay {
	const text = input.text?.trim() || null;
	const structured = input.min != null || input.max != null;
	// With structured amounts, the source's own currency code wins over a
	// symbol in its summary text ("MX$826K" holds a "$" but is MXN).
	const currency = structured
		? (input.currency ?? (text ? currencyIn(text) : null) ?? null)
		: ((text ? currencyIn(text) : null) ?? input.currency ?? null);
	const period: PayPeriod =
		(text ? periodIn(text) : null) ?? input.period ?? "year";
	const empty: Pay = { min: null, max: null, currency, text };

	let low: number | null;
	let high: number | null;
	if (structured) {
		low = input.min ?? input.max ?? null;
		high = input.max ?? input.min ?? null;
	} else {
		const range = text ? amountsIn(text) : null;
		if (!range) return empty;
		[low, high] = range;
	}
	if (!currency || low === null || high === null) return empty;
	if (low > high) [low, high] = [high, low];
	const factor = PER_YEAR[period];
	return {
		min: Math.round(low * factor),
		max: Math.round(high * factor),
		currency: currency.toUpperCase(),
		text,
	};
}

function currencyIn(text: string): string | null {
	const code = CODES.exec(text);
	if (code) return code[0].toUpperCase();
	for (const [symbol, iso] of SYMBOLS) {
		if (text.includes(symbol)) return iso;
	}
	return null;
}

function periodIn(text: string): PayPeriod | null {
	for (const [period, pattern] of PERIODS) {
		if (pattern.test(text)) return period;
	}
	return null;
}

/** The first amount, and the second when a range joins them. */
function amountsIn(text: string): [number, number] | null {
	const [first, second] = text.matchAll(AMOUNT);
	if (!first) return null;
	const low = amount(first[1], first[2]);
	if (low === null) return null;
	if (!second) return [low, low];
	const gap = text
		.slice(first.index + first[0].length, second.index)
		.replace(PERIOD_AFTER_AMOUNT, "");
	if (!RANGE_GAP.test(gap)) return [low, low];
	const high = amount(second[1], second[2]);
	if (high === null) return [low, low];
	// "$170 - 200k": the suffix on the second applies to the first.
	if (!first[2] && second[2] && low < 1000) {
		return [amount(first[1], second[2]) ?? low, high];
	}
	return [low, high];
}

/**
 * "170", "170,000", "8.000", "45.50", "1.234,56", with an optional k or m.
 * A separator followed by exactly three digits is a thousands separator;
 * otherwise it is the decimal point.
 */
function amount(
	digits: string | undefined,
	suffix: string | undefined,
): number | null {
	if (digits === undefined) return null;
	const cleaned = digits.replace(/[.,]+$/, "");
	const lastDot = cleaned.lastIndexOf(".");
	const lastComma = cleaned.lastIndexOf(",");
	const last = Math.max(lastDot, lastComma);
	const bothKinds = lastDot >= 0 && lastComma >= 0;
	let normal: string;
	if (last === -1) {
		normal = cleaned;
	} else if (!bothKinds && cleaned.length - last - 1 === 3) {
		normal = cleaned.replace(/[.,]/g, "");
	} else {
		const whole = cleaned.slice(0, last).replace(/[.,]/g, "");
		normal = `${whole}.${cleaned.slice(last + 1)}`;
	}
	const value = Number(normal);
	if (!Number.isFinite(value)) return null;
	const multiplier =
		suffix?.toLowerCase() === "k"
			? 1_000
			: suffix?.toLowerCase() === "m"
				? 1_000_000
				: 1;
	return value * multiplier;
}
