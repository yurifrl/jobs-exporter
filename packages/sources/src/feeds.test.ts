import { describe, expect, it } from "vitest";
import { feedGet, payInText, utcOffset, withPayInText } from "./feeds.ts";

describe("payInText", () => {
	it.each([
		[
			"The base salary range for this role is $145,000 - $175,000.",
			145_000,
			175_000,
			"USD",
		],
		[
			"Salary for this role is CAD $146,250 - CAD $195,000.",
			146_250,
			195_000,
			"CAD",
		],
		[
			"United States Salary Range $139,200—$235,200 USD",
			139_200,
			235_200,
			"USD",
		],
		["Compensation: $170k - $200k", 170_000, 200_000, "USD"],
		["Pay rate: $45 – $60 per hour", 93_600, 124_800, "USD"],
		["Annual salary €60.000 - €75.000", 60_000, 75_000, "EUR"],
		// Real descriptions (Greenhouse, 2026-11-22): a code after the range
		// wins over "$", and a heading's period applies.
		[
			"The typical base salary range for this position is $912,000 - $1,254,000 MXN annually.",
			912_000,
			1_254_000,
			"MXN",
		],
		[
			"This role may also be eligible for bonus.\n\nMexico Monthly Pay Range\n\n$147,000—$183,000 MXN\n\nReasonable Accommodations",
			1_764_000,
			2_196_000,
			"MXN",
		],
		[
			"The salary range is SGD $120,000 - $150,000 SGD per year",
			120_000,
			150_000,
			"SGD",
		],
		// A period in an earlier paragraph does not apply.
		[
			"We offer a monthly stipend.\n\nSalary range\n\n$100,000 - $120,000",
			100_000,
			120_000,
			"USD",
		],
	])("reads %s", (text, min, max, currency) => {
		expect(payInText(text)).toMatchObject({ min, max, currency });
	});

	it.each([
		"We grew from $1M to $5M ARR last year.",
		"Raised $20,000,000 - $30,000,000 in funding from great investors.",
		"A $500 - $1,000 home-office stipend.",
		"Earn $45 - $60",
		"No figures here.",
	])("takes nothing from %s", (text) => {
		expect(payInText(text)).toBeNull();
	});

	it("keeps stated pay over the description", () => {
		const stated = { min: 1, max: 2, currency: "USD", text: null };
		expect(withPayInText(stated, "Salary $100,000 - $120,000")).toBe(stated);
		const none = { min: null, max: null, currency: null, text: null };
		expect(withPayInText(none, "Salary $100,000 - $120,000")).toMatchObject({
			min: 100_000,
			max: 120_000,
		});
		expect(withPayInText(none, null)).toBe(none);
	});
});

describe("utcOffset", () => {
	it("writes numbers as UTC offsets and keeps text", () => {
		expect([-3, 0, 5.5, 8.75, "UTC-5", null].map(utcOffset)).toEqual([
			"UTC-3",
			"UTC+0",
			"UTC+5:30",
			"UTC+8:45",
			"UTC-5",
			null,
		]);
	});
});

describe("feedGet", () => {
	it("waits out a 429 and sends the request again, up to three times", async () => {
		let calls = 0;
		const pauses: number[] = [];
		const ctx = {
			env: {},
			sleep: async (ms: number) => {
				pauses.push(ms);
			},
			fetch: async () => {
				calls += 1;
				return calls === 1
					? new Response("slow down", {
							status: 429,
							headers: { "retry-after": "7" },
						})
					: calls === 2
						? new Response("again", { status: 429 })
						: new Response("ok");
			},
		};
		const url = "https://himalayas.app/jobs/api/search";
		expect(await (await feedGet("x", url, "*/*", ctx)).text()).toBe("ok");
		expect(pauses).toEqual([7_000, 30_000]);

		const always429 = {
			...ctx,
			fetch: async () => new Response("", { status: 429 }),
		};
		await expect(feedGet("x", url, "*/*", always429)).rejects.toThrow(
			/HTTP 429/,
		);
	});
});
