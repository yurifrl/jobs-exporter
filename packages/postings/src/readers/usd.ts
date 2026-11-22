// Yearly pay in US dollars, for sorting and comparing postings in different
// currencies. The rates are a small fixed table (D61, proposed): approximate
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
 * as yearly, a typo) and give no USD figure.
 */
export const MIN_YEARLY_USD = 5_000;
export const MAX_YEARLY_USD = 1_500_000;

/**
 * The middle of the yearly range in USD, rounded: the midpoint when both ends
 * are known, else the one that is. Null when there is no amount, the currency
 * is not in the table, or the result is outside the plausible range.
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
	const usd = Math.round(middle * rate);
	return usd >= MIN_YEARLY_USD && usd <= MAX_YEARLY_USD ? usd : null;
}
