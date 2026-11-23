import { describe, expect, it } from "vitest";
import {
	copyValue,
	type MatchEntry,
	type MatchField,
	normaliseLabel,
	suggestFor,
} from "./match.ts";

const REVIEWED = new Date("2026-11-22T10:00:00Z");

describe("normaliseLabel", () => {
	it.each([
		["Full name", "full name"],
		["  Full   NAME  ", "full name"],
		["Full name *", "full name"],
		["Full name:", "full name"],
		["Why SRE?", "why sre"],
		["Full name * :", "full name"],
		["Salary (USD)", "salary (usd)"],
	])("turns %j into %j", (label, expected) => {
		expect(normaliseLabel(label)).toBe(expected);
	});
});

describe("copyValue", () => {
	const text = { type: "text", options: [] } as const;

	it("copies a value of the same type as is", () => {
		expect(
			copyValue(
				{ type: "money", options: [] },
				{
					type: "money",
					value: { amount: 7000, currency: "EUR", period: "month" },
				},
			),
		).toEqual({
			ok: true,
			value: { amount: 7000, currency: "EUR", period: "month" },
		});
		expect(
			copyValue(
				{ type: "yes_no", options: [] },
				{ type: "yes_no", value: { yesNo: false } },
			),
		).toEqual({ ok: true, value: { yesNo: false } });
	});

	it("refuses an entry with no value", () => {
		expect(copyValue(text, { type: "text", value: null })).toEqual({
			ok: false,
			reason: "entry has no value",
		});
	});

	it("matches a choice to an option ignoring case, in the option's spelling", () => {
		expect(
			copyValue(
				{ type: "choice", options: ["Brazil", "Chile"] },
				{ type: "choice", value: { text: " brazil " } },
			),
		).toEqual({ ok: true, value: { text: "Brazil" } });
		expect(
			copyValue(
				{ type: "choice", options: ["Brazil", "Chile"] },
				{ type: "choice", value: { text: "Peru" } },
			),
		).toEqual({ ok: false, reason: "no matching option" });
	});

	it("matches every text of a multiple choice, and one miss refuses all", () => {
		const field = { type: "multi_choice", options: ["AWS", "GCP"] } as const;
		expect(
			copyValue(field, {
				type: "multi_choice",
				value: { choices: ["aws", "GCP"] },
			}),
		).toEqual({ ok: true, value: { choices: ["AWS", "GCP"] } });
		expect(
			copyValue(field, {
				type: "multi_choice",
				value: { choices: ["AWS", "Azure"] },
			}),
		).toEqual({ ok: false, reason: "no matching option" });
	});

	it("takes any text for a choice that lists no options", () => {
		expect(
			copyValue(
				{ type: "choice", options: [] },
				{ type: "choice", value: { text: "Anything" } },
			),
		).toEqual({ ok: true, value: { text: "Anything" } });
	});

	it("gives a text or long text field the text form of another type", () => {
		expect(
			copyValue(text, {
				type: "money",
				value: { amount: 7000, currency: "eur", period: "month" },
			}),
		).toEqual({ ok: true, value: { text: "7000 EUR per month" } });
		expect(
			copyValue(
				{ type: "long_text", options: [] },
				{ type: "multi_choice", value: { choices: ["a", "b"] } },
			),
		).toEqual({ ok: true, value: { text: "a, b" } });
		expect(
			copyValue(text, { type: "long_text", value: { text: "a\nb" } }),
		).toEqual({ ok: true, value: { text: "a\nb" } });
	});

	it("calls any other pair a mismatch", () => {
		expect(
			copyValue(
				{ type: "date", options: [] },
				{ type: "text", value: { text: "2026-12-14" } },
			),
		).toEqual({ ok: false, reason: "type mismatch" });
		expect(
			copyValue(
				{ type: "link", options: [] },
				{ type: "text", value: { text: "https://x.test" } },
			),
		).toEqual({ ok: false, reason: "type mismatch" });
	});
});

describe("suggestFor", () => {
	const field = (over: Partial<MatchField> & { id: number }): MatchField => ({
		label: "Full name",
		type: "text",
		options: [],
		value: null,
		profileKey: null,
		...over,
	});
	const entry = (over: Partial<MatchEntry> & { id: number }): MatchEntry => ({
		key: `identity.e${over.id}`,
		label: "Full name",
		type: "text",
		position: 0,
		value: { text: "Alex" },
		reviewedAt: REVIEWED,
		...over,
	});

	it("matches by label after normalising", () => {
		const matches = suggestFor(
			[field({ id: 1, label: "Full Name *" })],
			[entry({ id: 10, label: "full name" })],
		);
		expect(matches).toEqual([
			{
				fieldId: 1,
				entry: expect.objectContaining({ id: 10 }),
				matchedBy: "label",
			},
		]);
	});

	it("matches by the key the field already names, and a key match wins", () => {
		const matches = suggestFor(
			[field({ id: 1, label: "Full name", profileKey: "identity.legal_name" })],
			[
				entry({ id: 10, label: "Full name", position: 0 }),
				entry({ id: 11, key: "identity.legal_name", label: "Legal name" }),
			],
		);
		expect(matches).toHaveLength(1);
		expect(matches[0]).toMatchObject({
			matchedBy: "key",
			entry: { id: 11 },
		});
	});

	it("takes the lowest position among label matches, then the lowest ID", () => {
		const entries = [
			entry({ id: 12, position: 2 }),
			entry({ id: 11, position: 1 }),
			entry({ id: 10, position: 1 }),
		];
		expect(suggestFor([field({ id: 1 })], entries)[0]?.entry.id).toBe(10);
	});

	it("leaves out fields with a value, unreviewed entries and entries without a value", () => {
		const fields = [
			field({ id: 1, value: { text: "typed" } }),
			field({ id: 2, label: "Phone" }),
			field({ id: 3, label: "Email" }),
		];
		const entries = [
			entry({ id: 10 }),
			entry({ id: 11, label: "Phone", reviewedAt: null }),
			entry({ id: 12, label: "Email", value: null }),
		];
		expect(suggestFor(fields, entries)).toEqual([]);
	});

	it("leaves out an entry whose value cannot be copied into the field", () => {
		const fields = [
			field({ id: 1, label: "Start date", type: "date" }),
			field({ id: 2, label: "Country", type: "choice", options: ["Chile"] }),
		];
		const entries = [
			entry({ id: 10, label: "Start date", type: "text" }),
			entry({
				id: 11,
				label: "Country",
				type: "choice",
				value: { text: "Brazil" },
			}),
		];
		expect(suggestFor(fields, entries)).toEqual([]);
	});

	it("falls back to a label match when the named key's value does not fit", () => {
		const matches = suggestFor(
			[
				field({
					id: 1,
					label: "Country",
					type: "choice",
					options: ["Brazil"],
					profileKey: "identity.old",
				}),
			],
			[
				entry({
					id: 10,
					key: "identity.old",
					label: "Old",
					type: "choice",
					value: { text: "Peru" },
				}),
				entry({
					id: 11,
					label: "Country",
					type: "choice",
					value: { text: "brazil" },
				}),
			],
		);
		expect(matches[0]).toMatchObject({ matchedBy: "label", entry: { id: 11 } });
	});

	it("never matches a label that normalises to nothing", () => {
		expect(
			suggestFor(
				[field({ id: 1, label: "?" })],
				[entry({ id: 10, label: "*" })],
			),
		).toEqual([]);
	});
});
