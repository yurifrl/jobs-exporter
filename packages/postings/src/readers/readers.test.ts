import { describe, expect, it } from "vitest";
import { readDate } from "./date.ts";
import { readPay } from "./pay.ts";
import { htmlToText } from "./text.ts";
import { readWorkplace } from "./workplace.ts";

const FETCHED_AT = new Date("2026-11-21T12:00:00Z");

describe("readDate", () => {
	it("reads an ISO timestamp as exact", () => {
		expect(readDate("2026-11-20T09:30:00Z", FETCHED_AT)).toEqual({
			at: new Date("2026-11-20T09:30:00Z"),
			precision: "exact",
		});
		expect(readDate("2026-11-20T09:30:00-03:00", FETCHED_AT)?.at).toEqual(
			new Date("2026-11-20T12:30:00Z"),
		);
		// No offset: UTC.
		expect(readDate("2026-11-20 09:30:00", FETCHED_AT)?.at).toEqual(
			new Date("2026-11-20T09:30:00Z"),
		);
	});

	it("reads an ISO date as a day", () => {
		expect(readDate("2026-11-20", FETCHED_AT)).toEqual({
			at: new Date("2026-11-20T00:00:00Z"),
			precision: "day",
		});
	});

	it("reads an epoch in seconds or milliseconds, as a number or digits", () => {
		const expected = {
			at: new Date("2026-11-20T00:00:00Z"),
			precision: "exact",
		};
		expect(readDate(1_795_132_800, FETCHED_AT)).toEqual(expected);
		expect(readDate(1_795_132_800_000, FETCHED_AT)).toEqual(expected);
		expect(readDate("1795132800", FETCHED_AT)).toEqual(expected);
	});

	it("reads an RFC 822 date", () => {
		expect(readDate("Fri, 20 Nov 2026 10:00:00 GMT", FETCHED_AT)).toEqual({
			at: new Date("2026-11-20T10:00:00Z"),
			precision: "exact",
		});
		expect(readDate("20 Nov 2026 10:00:00 +0000", FETCHED_AT)?.at).toEqual(
			new Date("2026-11-20T10:00:00Z"),
		);
	});

	it("reads a relative age back from the fetch time", () => {
		expect(readDate("3 hours ago", FETCHED_AT)).toEqual({
			at: new Date("2026-11-21T09:00:00Z"),
			precision: "relative",
		});
		expect(readDate("an hour ago", FETCHED_AT)?.at).toEqual(
			new Date("2026-11-21T11:00:00Z"),
		);
		expect(readDate("2 days ago", FETCHED_AT)?.at).toEqual(
			new Date("2026-11-19T12:00:00Z"),
		);
		expect(readDate("30+ days ago", FETCHED_AT)?.precision).toBe("relative");
		expect(readDate("Just now", FETCHED_AT)?.at).toEqual(FETCHED_AT);
	});

	it("returns null for anything else", () => {
		for (const value of [null, undefined, "", "soon", "2026-13-45", {}, -1]) {
			expect(readDate(value, FETCHED_AT)).toBeNull();
		}
	});
});

describe("readWorkplace", () => {
	it("reads the location text", () => {
		expect(readWorkplace({ locationText: "Remote" })).toBe("remote");
		expect(readWorkplace({ locationText: "Hybrid" })).toBe("hybrid");
		expect(readWorkplace({ locationText: "São Paulo, Brazil" })).toBe(
			"unknown",
		);
		expect(readWorkplace({ locationText: "Remoto" })).toBe("remote");
	});

	it("reads other English and Portuguese forms", () => {
		expect(readWorkplace({ locationText: "Berlin (On-site)" })).toBe("onsite");
		expect(readWorkplace({ locationText: "São Paulo · Híbrido" })).toBe(
			"hybrid",
		);
		expect(readWorkplace({ locationText: "Presencial - Recife" })).toBe(
			"onsite",
		);
		expect(readWorkplace({ locationText: "Hybrid remote, NYC" })).toBe(
			"hybrid",
		);
	});

	it("prefers structured fields to the location text", () => {
		expect(
			readWorkplace({ label: "On-site", locationText: "Remote friendly" }),
		).toBe("onsite");
		expect(readWorkplace({ remote: true, locationText: "Lisbon" })).toBe(
			"remote",
		);
		// A false flag does not say on-site or hybrid.
		expect(readWorkplace({ remote: false })).toBe("unknown");
	});

	it("is unknown when nothing says", () => {
		expect(readWorkplace({})).toBe("unknown");
		expect(readWorkplace({ locationText: null })).toBe("unknown");
	});
});

describe("readPay", () => {
	it("reads MX$ and a trailing code as pesos, not dollars", () => {
		expect(readPay({ text: "MX$826K - MX$1M" })).toMatchObject({
			min: 826_000,
			max: 1_000_000,
			currency: "MXN",
		});
		expect(
			readPay({ text: "$912,000 - $1,254,000 MXN annually" }),
		).toMatchObject({ min: 912_000, max: 1_254_000, currency: "MXN" });
	});

	it("keeps a structured currency over a symbol in the text", () => {
		expect(
			readPay({
				min: 826_000,
				max: 1_000_000,
				currency: "MXN",
				text: "$826K - $1M",
			}),
		).toMatchObject({ currency: "MXN" });
	});

	it("does not take a lower-case word as a rare currency code", () => {
		expect(readPay({ text: "$90k - $120k, cop shop" }).currency).toBe("USD");
	});

	it("reads a yearly range with k", () => {
		expect(readPay({ text: "$170k - $200k" })).toEqual({
			min: 170_000,
			max: 200_000,
			currency: "USD",
			text: "$170k - $200k",
		});
		expect(readPay({ text: "$170 - 200K/yr" })).toMatchObject({
			min: 170_000,
			max: 200_000,
		});
		expect(readPay({ text: "USD 120,000 to 150,000 per year" })).toMatchObject({
			min: 120_000,
			max: 150_000,
			currency: "USD",
		});
	});

	it("converts an hourly rate with 2,080 hours", () => {
		expect(readPay({ text: "$45.50/hr" })).toMatchObject({
			min: 94_640,
			max: 94_640,
			currency: "USD",
		});
		expect(readPay({ text: "€40 - €50 per hour" })).toMatchObject({
			min: 83_200,
			max: 104_000,
			currency: "EUR",
		});
	});

	it("converts a monthly BRL amount with 12 months", () => {
		expect(readPay({ text: "R$ 8.000 - R$ 10.000 / mês" })).toEqual({
			min: 96_000,
			max: 120_000,
			currency: "BRL",
			text: "R$ 8.000 - R$ 10.000 / mês",
		});
		expect(readPay({ text: "R$ 12.500,50 mensal" })).toMatchObject({
			min: 150_006,
			max: 150_006,
			currency: "BRL",
		});
	});

	it.each([
		["$170K/yr - $200K/yr", 170_000, 200_000, "USD"],
		["$170K/yr – $200K/yr", 170_000, 200_000, "USD"],
		["$170K/yr to $200K/yr", 170_000, 200_000, "USD"],
		["$170,000.00/yr - $200,000.00/yr", 170_000, 200_000, "USD"],
		["$45.00/hr - $55.00/hr", 93_600, 114_400, "USD"],
		["R$ 8.000/mês - R$ 10.000/mês", 96_000, 120_000, "BRL"],
		["R$ 8.000/mês a R$ 10.000/mês", 96_000, 120_000, "BRL"],
		["€60k per year – €80k per year", 60_000, 80_000, "EUR"],
	])(
		"reads %s, where each amount carries its own period",
		(text, min, max, currency) => {
			expect(readPay({ text })).toEqual({ min, max, currency, text });
		},
	);

	it("reads ranges with the period or currency written once", () => {
		expect(readPay({ text: "€60k–€80k per year" })).toEqual({
			min: 60_000,
			max: 80_000,
			currency: "EUR",
			text: "€60k–€80k per year",
		});
		expect(readPay({ text: "USD 120,000 - 150,000 / year" })).toMatchObject({
			min: 120_000,
			max: 150_000,
			currency: "USD",
		});
	});

	it("does not guess a currency for a range with periods", () => {
		expect(readPay({ text: "170K/yr - 200K/yr" })).toMatchObject({
			min: null,
			max: null,
			currency: null,
			text: "170K/yr - 200K/yr",
		});
	});

	it("keeps text with no numbers and leaves the numbers empty", () => {
		expect(readPay({ text: "Competitive salary and equity" })).toEqual({
			min: null,
			max: null,
			currency: null,
			text: "Competitive salary and equity",
		});
	});

	it("leaves the numbers empty when no currency is known", () => {
		expect(readPay({ text: "120000 - 150000" })).toMatchObject({
			min: null,
			max: null,
		});
		expect(readPay({ text: "120000 - 150000", currency: "GBP" })).toMatchObject(
			{ min: 120_000, max: 150_000, currency: "GBP" },
		);
	});

	it("uses structured amounts with their period", () => {
		expect(
			readPay({ min: 30, max: 40, currency: "usd", period: "hour" }),
		).toEqual({ min: 62_400, max: 83_200, currency: "USD", text: null });
		expect(readPay({ max: 9000, currency: "BRL", period: "month" })).toEqual({
			min: 108_000,
			max: 108_000,
			currency: "BRL",
			text: null,
		});
	});

	it("is empty for nothing", () => {
		expect(readPay({})).toEqual({
			min: null,
			max: null,
			currency: null,
			text: null,
		});
	});
});

describe("htmlToText", () => {
	it("decodes entities and removes tags, scripts and images", () => {
		const html = [
			"<h2>About&nbsp;the role</h2>",
			"<p>Salary: &pound;50k &ndash; &#163;60k. Tom &amp; Jerry&#39;s &quot;team&quot; &#x2014; S&atilde;o Paulo.</p>",
			"<script>alert('x')</script>",
			'<img src="https://example.com/track.gif" alt="tracker">',
			"<ul><li>TypeScript</li><li>Postgres</li></ul>",
			"<style>p { color: red }</style><p>Bye<br>now</p>",
		].join("");
		const text = htmlToText(html);
		expect(text).toBe(
			[
				"About the role",
				"",
				'Salary: £50k – £60k. Tom & Jerry\'s "team" — São Paulo.',
				"",
				"- TypeScript",
				"- Postgres",
				"",
				"Bye",
				"now",
			].join("\n"),
		);
		expect(text).not.toMatch(/<|alert|track\.gif|color: red/);
	});

	it("strips HTML that arrives escaped once more", () => {
		const text = htmlToText(
			"&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;script&gt;steal()&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;",
		);
		expect(text).toBe("Hello & welcome");
	});

	it("drops an unclosed script and a tag cut off at the end", () => {
		expect(htmlToText("Hi <script>evil()")).toBe("Hi");
		expect(htmlToText('Hi <img src="x')).toBe("Hi");
	});

	it("keeps a lone less-than sign that is not a tag", () => {
		expect(htmlToText("3 &lt; 5 and 5 > 3")).toBe("3 < 5 and 5 > 3");
	});

	it("is empty for nothing", () => {
		expect(htmlToText(null)).toBe("");
		expect(htmlToText("")).toBe("");
	});
});
