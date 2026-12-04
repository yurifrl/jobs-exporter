import { describe, expect, test } from "vitest";
import { dayBounds, startOfDay } from "./day.ts";

describe("startOfDay", () => {
	test("an ordinary day starts at local midnight", () => {
		expect(startOfDay("2026-12-02", "America/Sao_Paulo").toISOString()).toBe(
			"2026-12-02T03:00:00.000Z",
		);
	});

	test("a day whose midnight is skipped by DST starts at the first instant that exists", () => {
		// Brazil, 2018: clocks went from 00:00 to 01:00 (-02:00).
		expect(startOfDay("2018-11-04", "America/Sao_Paulo").toISOString()).toBe(
			"2018-11-04T03:00:00.000Z",
		);
		// Chile, 2024: clocks went from 00:00 to 01:00 (-03:00).
		expect(startOfDay("2024-09-08", "America/Santiago").toISOString()).toBe(
			"2024-09-08T04:00:00.000Z",
		);
	});

	test("the day before a skipped midnight ends where that day starts", () => {
		const { end } = dayBounds(
			new Date("2018-11-03T15:00:00Z"),
			"America/Sao_Paulo",
		);
		expect(end.toISOString()).toBe("2018-11-04T03:00:00.000Z");
	});
});
