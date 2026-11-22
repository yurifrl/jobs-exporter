import { describe, expect, it } from "vitest";
import { cronProblem } from "./cron.ts";
import { FilterCreateInput, FilterUpdateInput } from "./schemas.ts";

describe("cronProblem", () => {
	it("accepts the presets the page offers and common expressions", () => {
		for (const ok of [
			"0 8 * * *",
			"0 */12 * * *",
			"0 8 * * MON",
			"0 8 * * 1-5",
			"*/15 9-18 * * mon-fri",
			"0 0 1,15 * *",
			"30 6 * JAN-MAR 0",
			"@daily",
			"@Weekly",
			" 0 8 * * * ",
		]) {
			expect(cronProblem(ok), ok).toBeUndefined();
		}
	});

	it("names what is wrong", () => {
		expect(cronProblem("0 8 * *")).toBe(
			'a cron expression has 5 fields (minute hour day-of-month month day-of-week), "0 8 * *" has 4',
		);
		expect(cronProblem("60 8 * * *")).toBe(
			'"60" is not a valid minute (0 to 59)',
		);
		expect(cronProblem("0 25 * * *")).toBe(
			'"25" is not a valid hour (0 to 23)',
		);
		expect(cronProblem("0 8 * * FUNDAY")).toBe(
			'"FUNDAY" is not a valid day of week (0 to 6)',
		);
		expect(cronProblem("0 8 * * 5-1")).toBe(
			'the range "5-1" in the day of week field runs backwards',
		);
		expect(cronProblem("*/0 * * * *")).toBe(
			'the step "0" in the minute field is not a whole number above 0',
		);
		expect(cronProblem("@sometimes")).toMatch(
			/^"@sometimes" is not a known macro/,
		);
		expect(cronProblem("daily")).toMatch(/has 1$/);
	});
});

describe("a filter's schedule", () => {
	it("is checked on create and update, with the problem in the message", () => {
		const bad = FilterCreateInput.safeParse({
			title: "SRE",
			schedule: "0 8 *",
		});
		expect(bad.success).toBe(false);
		expect(bad.error?.issues[0]?.message).toMatch(
			/^Invalid schedule: a cron expression has 5 fields/,
		);
		expect(
			FilterUpdateInput.safeParse({ id: 1, schedule: "99 * * * *" }).success,
		).toBe(false);
		expect(
			FilterCreateInput.parse({ title: "SRE", schedule: " 0 8 * * * " })
				.schedule,
		).toBe("0 8 * * *");
		// Null still removes it.
		expect(FilterUpdateInput.parse({ id: 1, schedule: null }).schedule).toBe(
			null,
		);
	});
});
