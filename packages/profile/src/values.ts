// How an entry's value maps to rows of `profile_entry_values` and back. The
// same rules as `packages/submissions/src/values.ts` (see "Value shape in the
// API" in docs/designs/submission-manager-sm1.md), repeated because packages
// never import each other, except that a choice or multiple choice value is
// any non-blank text: an entry has no list of options.

import type { ValuePart } from "./tables.ts";
import { type FieldType, MONEY_PERIODS, type MoneyPeriod } from "./tables.ts";

/** The flat value: every part optional, the field's type decides which count. */
export type FieldValue = {
	text?: string;
	choices?: string[];
	yesNo?: boolean;
	date?: string;
	amount?: number;
	currency?: string;
	period?: MoneyPeriod;
	fileName?: string;
	fileLocation?: string;
};

/** One row of `profile_entry_values` before it has an entry. */
export type ValueRow = {
	part: ValuePart;
	position: number;
	valueText: string | null;
	valueNumber: number | null;
	valueDate: string | null;
	valueBoolean: boolean | null;
};

/** A value or an entry does not fit the rules. The message says what is wrong. */
export class FieldInputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FieldInputError";
	}
}

const MAX_CHOICES = 100;
const MAX_AMOUNT = 1e12;

/** The value parts each type accepts. */
const PARTS: Record<FieldType, readonly (keyof FieldValue)[]> = {
	text: ["text"],
	long_text: ["text"],
	link: ["text"],
	choice: ["text"],
	multi_choice: ["choices"],
	yes_no: ["yesNo"],
	date: ["date"],
	money: ["amount", "currency", "period"],
	file: ["fileName", "fileLocation"],
};

const blank = (text: string) => text.trim() === "";

const row = (
	part: ValuePart,
	columns: Partial<Omit<ValueRow, "part">>,
): ValueRow => ({
	part,
	position: 0,
	valueText: null,
	valueNumber: null,
	valueDate: null,
	valueBoolean: null,
	...columns,
});

function requireText(value: FieldValue, key: "text" | "fileName"): string {
	const text = value[key];
	if (text === undefined) throw new FieldInputError(`"${key}" is required.`);
	if (typeof text !== "string" || blank(text)) {
		throw new FieldInputError(`"${key}" must not be blank.`);
	}
	return text;
}

function checkUrl(text: string): string {
	const trimmed = text.trim();
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new FieldInputError(`"text" must be an absolute URL.`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new FieldInputError(`"text" must be an http or https URL.`);
	}
	return trimmed;
}

function checkDate(text: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
	const [year, month, day] = [match?.[1], match?.[2], match?.[3]].map(Number);
	if (year === undefined || month === undefined || day === undefined) {
		throw new FieldInputError(`"date" must be YYYY-MM-DD.`);
	}
	const real = new Date(Date.UTC(year, month - 1, day));
	if (
		real.getUTCFullYear() !== year ||
		real.getUTCMonth() !== month - 1 ||
		real.getUTCDate() !== day
	) {
		throw new FieldInputError(`"date" is not a real calendar date.`);
	}
	return text;
}

function checkAmount(amount: number | undefined): number {
	if (amount === undefined) throw new FieldInputError(`"amount" is required.`);
	if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
		throw new FieldInputError(`"amount" must be a number, 0 or more.`);
	}
	if (amount >= MAX_AMOUNT) {
		throw new FieldInputError(
			`"amount" has more than 12 digits before the point.`,
		);
	}
	if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
		throw new FieldInputError(`"amount" has more than 2 decimal places.`);
	}
	return amount;
}

/**
 * The rows that store a value of this type. Throws `FieldInputError` when the
 * parts given do not fit the type: a part that does not belong, a missing
 * part, a blank text, an empty object.
 */
export function toRows(type: FieldType, value: FieldValue): ValueRow[] {
	const given = (Object.keys(value) as (keyof FieldValue)[]).filter(
		(key) => value[key] !== undefined,
	);
	if (given.length === 0) {
		throw new FieldInputError("A value needs at least one part.");
	}
	const allowed = PARTS[type];
	for (const key of given) {
		if (!allowed.includes(key)) {
			throw new FieldInputError(
				`"${key}" does not belong to a ${type} field; use ${allowed.map((part) => `"${part}"`).join(", ")}.`,
			);
		}
	}

	switch (type) {
		case "text":
		case "long_text":
			return [row("value", { valueText: requireText(value, "text") })];
		case "link":
			return [
				row("value", { valueText: checkUrl(requireText(value, "text")) }),
			];
		case "choice":
			return [row("value", { valueText: requireText(value, "text") })];
		case "multi_choice": {
			const choices = value.choices;
			if (choices === undefined) {
				throw new FieldInputError(`"choices" is required.`);
			}
			if (choices.length < 1 || choices.length > MAX_CHOICES) {
				throw new FieldInputError(
					`"choices" must have 1 to ${MAX_CHOICES} entries.`,
				);
			}
			if (choices.some(blank)) {
				throw new FieldInputError(`"choices" must not hold a blank entry.`);
			}
			if (new Set(choices).size !== choices.length) {
				throw new FieldInputError(`"choices" must not repeat an entry.`);
			}
			return choices.map((choice, position) =>
				row("value", { position, valueText: choice }),
			);
		}
		case "yes_no": {
			if (typeof value.yesNo !== "boolean") {
				throw new FieldInputError(`"yesNo" must be true or false.`);
			}
			return [row("value", { valueBoolean: value.yesNo })];
		}
		case "date": {
			if (value.date === undefined) {
				throw new FieldInputError(`"date" is required.`);
			}
			return [row("value", { valueDate: checkDate(value.date) })];
		}
		case "money": {
			const amount = checkAmount(value.amount);
			const currency = value.currency;
			if (currency === undefined) {
				throw new FieldInputError(`"currency" is required.`);
			}
			if (!/^[A-Za-z]{3}$/.test(currency)) {
				throw new FieldInputError(`"currency" must be 3 letters.`);
			}
			const period = value.period;
			if (period === undefined) {
				throw new FieldInputError(`"period" is required.`);
			}
			if (!MONEY_PERIODS.includes(period)) {
				throw new FieldInputError(
					`"period" must be one of ${MONEY_PERIODS.join(", ")}.`,
				);
			}
			return [
				row("amount", { valueNumber: amount }),
				row("currency", { valueText: currency.toUpperCase() }),
				row("period", { valueText: period }),
			];
		}
		case "file": {
			const rows = [row("name", { valueText: requireText(value, "fileName") })];
			if (value.fileLocation !== undefined) {
				if (blank(value.fileLocation)) {
					throw new FieldInputError(`"fileLocation" must not be blank.`);
				}
				rows.push(row("location", { valueText: value.fileLocation }));
			}
			return rows;
		}
	}
}

/** The value those rows store, or `null` when there are none. */
export function fromRows(
	type: FieldType,
	rows: readonly ValueRow[],
): FieldValue | null {
	if (rows.length === 0) return null;
	const part = (name: ValuePart) => rows.find((r) => r.part === name);

	let value: FieldValue = {};
	switch (type) {
		case "text":
		case "long_text":
		case "link":
		case "choice": {
			const text = part("value")?.valueText;
			if (text != null) value = { text };
			break;
		}
		case "multi_choice": {
			const choices = rows
				.filter((r) => r.part === "value" && r.valueText != null)
				.sort((a, b) => a.position - b.position)
				.map((r) => r.valueText as string);
			if (choices.length > 0) value = { choices };
			break;
		}
		case "yes_no": {
			const yesNo = part("value")?.valueBoolean;
			if (yesNo != null) value = { yesNo };
			break;
		}
		case "date": {
			const date = part("value")?.valueDate;
			if (date != null) value = { date };
			break;
		}
		case "money": {
			const amount = part("amount")?.valueNumber;
			const currency = part("currency")?.valueText;
			const period = part("period")?.valueText;
			if (amount != null && currency != null && period != null) {
				value = { amount, currency, period: period as MoneyPeriod };
			}
			break;
		}
		case "file": {
			const fileName = part("name")?.valueText;
			const fileLocation = part("location")?.valueText;
			if (fileName != null) {
				value =
					fileLocation != null ? { fileName, fileLocation } : { fileName };
			}
			break;
		}
	}
	return Object.keys(value).length === 0 ? null : value;
}

/**
 * The value as one piece of text, the form a text field takes when an entry
 * of another type is copied into it. A multiple choice value is joined with
 * commas. `null` when there is no value.
 */
export function valueText(
	type: FieldType,
	value: FieldValue | null,
): string | null {
	if (value === null) return null;
	switch (type) {
		case "text":
		case "long_text":
		case "link":
		case "choice":
			return value.text ?? null;
		case "multi_choice":
			return value.choices?.join(", ") ?? null;
		case "yes_no":
			return value.yesNo === undefined ? null : value.yesNo ? "Yes" : "No";
		case "date":
			return value.date ?? null;
		case "money":
			if (
				value.amount === undefined ||
				value.currency === undefined ||
				value.period === undefined
			) {
				return null;
			}
			return `${value.amount} ${value.currency.toUpperCase()} per ${value.period}`;
		case "file":
			if (value.fileName === undefined) return null;
			return value.fileLocation === undefined
				? value.fileName
				: `${value.fileName} (${value.fileLocation})`;
	}
}
