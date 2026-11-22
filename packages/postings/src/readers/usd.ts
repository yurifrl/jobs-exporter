// Yearly pay in US dollars, for sorting and comparing postings in different
// currencies. The rates are a small fixed table (D65, proposed): approximate
// USD per unit, November 2026. Good enough to rank roles; not for accounting.

/** US dollars per one unit of the currency. */
export const USD_PER_UNIT: Readonly<Record<string, number>> = {
	USD: 1,
	EUR: 1.08,
	GBP: 1.27,
	CHF: 1.13,
	CAD: 0.72,
	AUD: 0.65,
	NZD: 0.6,
	SGD: 0.75,
	HKD: 0.128,
	JPY: 0.0066,
	INR: 0.012,
	PHP: 0.017,
	BRL: 0.18,
	MXN: 0.055,
	ARS: 0.001,
	COP: 0.00025,
	CLP: 0.00105,
	PLN: 0.25,
	CZK: 0.043,
	HUF: 0.0027,
	RON: 0.22,
	SEK: 0.095,
	NOK: 0.092,
	DKK: 0.145,
	ZAR: 0.055,
	ILS: 0.27,
	AED: 0.272,
};

/**
 * Yearly amounts outside this range are taken as misread (an hourly rate read
 * as yearly, a typo, pesos labelled dollars) and give no USD figure. The top
 * is below a million: the best paid real ranges seen are about $850,000
 * (frontier AI labs), while every figure seen at a million or more was wrong
 * or not a salary (live data, 2026-11-22: "$600,000 - $2,000,000",
 * "$1,167,000 - $1,400,000" for a Mexico City role marked USD).
 */
export const MIN_YEARLY_USD = 5_000;
export const MAX_YEARLY_USD = 999_999;
/**
 * A range whose top is more than this many times its bottom ("$50 - $500K",
 * "$600 - $12,000") says too little to rank by, and gives no USD figure.
 */
export const MAX_RANGE_RATIO = 4;

/**
 * The middle of the yearly range in USD, rounded: the midpoint when both ends
 * are known, else the one that is. Null when there is no amount, the currency
 * is not in the table, the range is wider than `MAX_RANGE_RATIO`, or the
 * result is outside the plausible range.
 */
export function yearlyUsd(pay: {
	payMin: number | null;
	payMax: number | null;
	payCurrency: string | null;
}): number | null {
	const { payMin, payMax } = pay;
	const rate = USD_PER_UNIT[pay.payCurrency ?? "USD"];
	if (rate === undefined) return null;
	const middle =
		payMin !== null && payMax !== null
			? (payMin + payMax) / 2
			: (payMin ?? payMax);
	if (middle === null || middle <= 0) return null;
	if (
		payMin !== null &&
		payMax !== null &&
		payMin > 0 &&
		Math.max(payMin, payMax) > MAX_RANGE_RATIO * Math.min(payMin, payMax)
	) {
		return null;
	}
	const usd = Math.round(middle * rate);
	return usd >= MIN_YEARLY_USD && usd <= MAX_YEARLY_USD ? usd : null;
}
