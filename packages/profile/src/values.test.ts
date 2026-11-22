import { describe, expect, it } from "vitest";
import type { FieldType } from "./tables.ts";
import {
	FieldInputError,
	type FieldValue,
	fromRows,
	toRows,
	valueText,
} from "./values.ts";

/** Each accepted value, with the rows it must give. */
const accepted: [string, FieldType, FieldValue][] = [
	["text", "text", { text: "Hello" }],
	["long text with a line break", "long_text", { text: "a\nb" }],
	["link", "link", { text: "https://example.com/a" }],
	["choice", "choice", { text: "Brazil" }],
	["multiple choice", "multi_choice", { choices: ["AWS", "GCP"] }],
	["yes", "yes_no", { yesNo: true }],
	["no", "yes_no", { yesNo: false }],
	["date", "date", { date: "2026-12-14" }],
	["money", "money", { amount: 150000.5, currency: "USD", period: "year" }],
	["file with a name", "file", { fileName: "cv.pdf" }],
	[
		"file with a location",
		"file",
		{ fileName: "cv.pdf", fileLocation: "/tmp/cv.pdf" },
	],
];

describe("toRows and fromRows", () => {
	it.each(accepted)("round-trips a %s", (_name, type, value) => {
		const rows = toRows(type, value);
		expect(fromRows(type, rows)).toEqual(value);
	});

	it.each(accepted)(
		"fills exactly one value column in each row of a %s",
		(_name, type, value) => {
			for (const stored of toRows(type, value)) {
				const filled = [
					stored.valueText,
					stored.valueNumber,
					stored.valueDate,
					stored.valueBoolean,
				].filter((column) => column !== null);
				expect(filled).toHaveLength(1);
			}
		},
	);

	it("stores text in one row", () => {
		expect(toRows("text", { text: "Hello" })).toEqual([
			{
				part: "value",
				position: 0,
				valueText: "Hello",
				valueNumber: null,
				valueDate: null,
				valueBoolean: null,
			},
		]);
	});

	it("keeps a line break in long text", () => {
		expect(toRows("long_text", { text: "a\nb" })[0]?.valueText).toBe("a\nb");
	});

	it("refuses a link that is not http or https", () => {
		expect(() => toRows("link", { text: "javascript:alert(1)" })).toThrow(
			FieldInputError,
		);
		expect(() => toRows("link", { text: "ftp://x.test/a" })).toThrow(
			FieldInputError,
		);
		expect(() => toRows("link", { text: "example.com" })).toThrow(
			FieldInputError,
		);
	});

	it("stores one row per chosen option, in order", () => {
		const rows = toRows("multi_choice", { choices: ["AWS", "GCP"] });
		expect(rows.map((r) => [r.part, r.position, r.valueText])).toEqual([
			["value", 0, "AWS"],
			["value", 1, "GCP"],
		]);
		expect(fromRows("multi_choice", [...rows].reverse())).toEqual({
			choices: ["AWS", "GCP"],
		});
	});

	it.each([
		["a repeated choice", { choices: ["AWS", "AWS"] }],
		["no choices", { choices: [] }],
		["a blank choice", { choices: ["AWS", " "] }],
		[
			"101 choices",
			{ choices: Array.from({ length: 101 }, (_, i) => `c${i}`) },
		],
	])("refuses multiple choice with %s", (_name, value) => {
		expect(() => toRows("multi_choice", value)).toThrow(FieldInputError);
	});

	it("keeps false as a value", () => {
		const [stored] = toRows("yes_no", { yesNo: false });
		expect(stored?.valueBoolean).toBe(false);
		expect(fromRows("yes_no", toRows("yes_no", { yesNo: false }))).toEqual({
			yesNo: false,
		});
	});

	it("refuses a date that is not a real calendar date", () => {
		expect(() => toRows("date", { date: "2026-02-30" })).toThrow(
			FieldInputError,
		);
		expect(() => toRows("date", { date: "14/12/2026" })).toThrow(
			FieldInputError,
		);
	});

	it("stores money as three rows, the currency in upper case", () => {
		const rows = toRows("money", {
			amount: 150000,
			currency: "usd",
			period: "year",
		});
		expect(rows.map((r) => [r.part, r.valueNumber, r.valueText])).toEqual([
			["amount", 150000, null],
			["currency", null, "USD"],
			["period", null, "year"],
		]);
		expect(fromRows("money", rows)).toEqual({
			amount: 150000,
			currency: "USD",
			period: "year",
		});
	});

	it.each([
		["no period", { amount: 1, currency: "USD" }, "period"],
		["no amount", { currency: "USD", period: "year" }, "amount"],
		["no currency", { amount: 1, period: "year" }, "currency"],
		[
			"a short currency",
			{ amount: 1, currency: "US", period: "year" },
			"currency",
		],
		[
			"a negative amount",
			{ amount: -1, currency: "USD", period: "year" },
			"amount",
		],
		[
			"three decimal places",
			{ amount: 10.005, currency: "USD", period: "year" },
			"amount",
		],
		[
			"13 digits before the point",
			{ amount: 1e12, currency: "USD", period: "year" },
			"amount",
		],
		[
			"an unknown period",
			{ amount: 1, currency: "USD", period: "week" },
			"period",
		],
	])("refuses money with %s, naming the part", (_name, value, part) => {
		expect(() => toRows("money", value as FieldValue)).toThrow(
			new RegExp(`"${part}"`),
		);
	});

	it("stores a file's name and, when given, its location", () => {
		expect(toRows("file", { fileName: "cv.pdf" }).map((r) => r.part)).toEqual([
			"name",
		]);
		const rows = toRows("file", {
			fileName: "cv.pdf",
			fileLocation: "/tmp/cv.pdf",
		});
		expect(rows.map((r) => [r.part, r.valueText])).toEqual([
			["name", "cv.pdf"],
			["location", "/tmp/cv.pdf"],
		]);
		expect(() => toRows("file", { fileLocation: "/tmp/cv.pdf" })).toThrow(
			FieldInputError,
		);
		expect(() =>
			toRows("file", { fileName: "cv.pdf", fileLocation: " " }),
		).toThrow(FieldInputError);
	});

	it("refuses a part that does not belong, an empty value and blank text", () => {
		expect(() => toRows("text", { yesNo: true })).toThrow(FieldInputError);
		expect(() => toRows("text", { text: "a", yesNo: true })).toThrow(
			FieldInputError,
		);
		expect(() => toRows("text", {})).toThrow(FieldInputError);
		expect(() => toRows("text", { text: "  " })).toThrow(FieldInputError);
		expect(() => toRows("choice", { text: "" })).toThrow(FieldInputError);
	});

	it("gives null for no rows", () => {
		for (const [, type] of accepted) expect(fromRows(type, [])).toBeNull();
	});
});

describe("valueText", () => {
	it.each([
		["text", "text", { text: "Hello" }, "Hello"],
		[
			"multiple choice",
			"multi_choice",
			{ choices: ["AWS", "GCP"] },
			"AWS, GCP",
		],
		["yes", "yes_no", { yesNo: true }, "Yes"],
		["no", "yes_no", { yesNo: false }, "No"],
		["date", "date", { date: "2026-12-14" }, "2026-12-14"],
		[
			"money",
			"money",
			{ amount: 7000, currency: "EUR", period: "month" },
			"7000 EUR per month",
		],
		["file", "file", { fileName: "cv.pdf" }, "cv.pdf"],
		[
			"file with a location",
			"file",
			{ fileName: "cv.pdf", fileLocation: "/tmp/cv.pdf" },
			"cv.pdf (/tmp/cv.pdf)",
		],
	] as [string, FieldType, FieldValue, string][])(
		"writes a %s",
		(_name, type, value, expected) => {
			expect(valueText(type, value)).toBe(expected);
		},
	);

	it("gives null when there is no value", () => {
		expect(valueText("text", null)).toBeNull();
	});
});

describe("choice values have no options to check", () => {
	it("accepts any non-blank text for a choice and a multiple choice", () => {
		expect(toRows("choice", { text: "Anything" })).toHaveLength(1);
		expect(toRows("multi_choice", { choices: ["x", "y"] })).toHaveLength(2);
		expect(() => toRows("choice", { text: " " })).toThrow(FieldInputError);
	});
});
