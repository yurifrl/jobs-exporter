// The logic of the schema form, apart from React: a plugin's JSON Schema (as
// Zod's `toJSONSchema` writes it) becomes a list of fields, a draft the form
// edits, and the values to send. Pure functions; `schemaForm.test.ts` tests
// them. SchemaForm.tsx draws the fields.

import { labelOf } from "../../fields.ts";

type Json = Record<string, unknown>;

export type FieldKind =
	| "string"
	| "number"
	| "integer"
	| "boolean"
	| "enum"
	| "tags"
	| "multi"
	| "json";

export type SchemaField = {
	key: string;
	label: string;
	description?: string;
	kind: FieldKind;
	required: boolean;
	/** For `enum` and `multi`: the allowed values. */
	choices: unknown[];
	/** For `tags`: what each item is. */
	itemType: "string" | "number" | "integer";
	default?: unknown;
	minimum?: number;
	maximum?: number;
};

/** What the form holds per field: text, a switch, or the chosen items. */
export type FieldDraft = string | boolean | string[];
export type Draft = Record<string, FieldDraft>;

function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `x or null` becomes `x`. */
function withoutNull(schema: Json): Json {
	const { anyOf } = schema;
	if (Array.isArray(anyOf)) {
		const rest = anyOf.filter((s) => !(isObject(s) && s.type === "null"));
		const [only] = rest;
		if (rest.length === 1 && isObject(only)) {
			return { ...only, default: schema.default ?? only.default };
		}
	}
	if (Array.isArray(schema.type)) {
		const rest = schema.type.filter((t) => t !== "null");
		if (rest.length === 1) return { ...schema, type: rest[0] };
	}
	return schema;
}

function numberOf(value: unknown): number | undefined {
	return typeof value === "number" ? value : undefined;
}

function fieldOf(key: string, raw: unknown, required: boolean): SchemaField {
	const property = isObject(raw) ? withoutNull(raw) : {};
	const title = typeof property.title === "string" ? property.title : undefined;
	const base = {
		key,
		label: title ?? labelOf(key),
		description:
			typeof property.description === "string"
				? property.description
				: undefined,
		required,
		choices: [] as unknown[],
		itemType: "string" as const,
		default: property.default,
		minimum: numberOf(property.minimum),
		maximum: numberOf(property.maximum),
	};
	const { type } = property;
	if (Array.isArray(property.enum) && property.enum.length > 0) {
		return { ...base, kind: "enum", choices: property.enum };
	}
	if (type === "string" || type === "number" || type === "integer") {
		return { ...base, kind: type };
	}
	if (type === "boolean") return { ...base, kind: "boolean" };
	if (type === "array" && isObject(property.items)) {
		const items = withoutNull(property.items);
		if (Array.isArray(items.enum) && items.enum.length > 0) {
			return { ...base, kind: "multi", choices: items.enum };
		}
		if (
			items.type === "string" ||
			items.type === "number" ||
			items.type === "integer"
		) {
			return { ...base, kind: "tags", itemType: items.type };
		}
	}
	return { ...base, kind: "json" };
}

/**
 * The fields of an object schema, in its order. A property the form cannot
 * draw becomes a `json` field, so nothing is left out. `[]` for no schema.
 */
export function schemaFields(schema: Json | null): SchemaField[] {
	if (schema === null || !isObject(schema.properties)) return [];
	const required = new Set(
		Array.isArray(schema.required) ? (schema.required as string[]) : [],
	);
	return Object.entries(schema.properties).map(([key, property]) =>
		fieldOf(key, property, required.has(key)),
	);
}

const choiceValue = (choice: unknown) => JSON.stringify(choice);

/** The draft of a field holding `value` (undefined: nothing set). */
function fieldDraft(field: SchemaField, value: unknown): FieldDraft {
	switch (field.kind) {
		case "boolean":
			return typeof value === "boolean" ? value : field.default === true;
		case "multi":
			return Array.isArray(value) ? value.map(String) : [];
		case "tags":
			return Array.isArray(value) ? value.join(", ") : "";
		case "enum":
			return value === undefined ? "" : choiceValue(value);
		case "json":
			return value === undefined ? "" : JSON.stringify(value);
		default:
			return value === undefined || value === null ? "" : String(value);
	}
}

/** The draft for values already set (`{}` for none). */
export function draftOf(fields: SchemaField[], values: Json): Draft {
	return Object.fromEntries(
		fields.map((field) => [field.key, fieldDraft(field, values[field.key])]),
	);
}

function numberFrom(field: SchemaField, text: string, integer: boolean) {
	const value = Number(text);
	if (text === "" || !Number.isFinite(value)) {
		throw new Error(`${field.label}: "${text}" is not a number.`);
	}
	if (integer && !Number.isInteger(value)) {
		throw new Error(`${field.label}: "${text}" is not a whole number.`);
	}
	return value;
}

/**
 * The values to send: only what the person set. A field left empty, or a
 * switch left at its default, is left out, so the plugin's default applies.
 * Throws an `Error` with a plain message for a wrong value.
 */
export function valuesOf(fields: SchemaField[], draft: Draft): Json {
	const values: Json = {};
	for (const field of fields) {
		const raw = draft[field.key];
		if (field.kind === "boolean") {
			if ((raw === true) !== (field.default === true))
				values[field.key] = raw === true;
			continue;
		}
		if (field.kind === "multi") {
			const picked = Array.isArray(raw) ? raw : [];
			const chosen = field.choices.filter((choice) =>
				picked.includes(String(choice)),
			);
			if (chosen.length > 0) values[field.key] = chosen;
			else if (field.required && field.default === undefined) {
				throw new Error(`${field.label} is required.`);
			}
			continue;
		}
		const text = typeof raw === "string" ? raw.trim() : "";
		if (text === "") {
			if (field.required && field.default === undefined) {
				throw new Error(`${field.label} is required.`);
			}
			continue;
		}
		switch (field.kind) {
			case "string":
				values[field.key] = text;
				break;
			case "number":
			case "integer": {
				const value = numberFrom(field, text, field.kind === "integer");
				if (field.minimum !== undefined && value < field.minimum) {
					throw new Error(`${field.label}: at least ${field.minimum}.`);
				}
				if (field.maximum !== undefined && value > field.maximum) {
					throw new Error(`${field.label}: at most ${field.maximum}.`);
				}
				values[field.key] = value;
				break;
			}
			case "enum": {
				const choice = field.choices.find((c) => choiceValue(c) === text);
				if (choice === undefined) {
					throw new Error(`${field.label}: "${text}" is not a choice.`);
				}
				values[field.key] = choice;
				break;
			}
			case "tags": {
				const items = text
					.split(/[,\n]/)
					.map((item) => item.trim())
					.filter((item) => item !== "");
				values[field.key] =
					field.itemType === "string"
						? items
						: items.map((item) =>
								numberFrom(field, item, field.itemType === "integer"),
							);
				break;
			}
			case "json":
				try {
					values[field.key] = JSON.parse(text) as unknown;
				} catch {
					throw new Error(`${field.label}: not valid JSON.`);
				}
				break;
		}
	}
	return values;
}

/** One short phrase per value set, "Locations: Brazil, Portugal"; for summaries. */
export function describeValues(fields: SchemaField[], values: Json): string[] {
	const phrases: string[] = [];
	for (const [key, value] of Object.entries(values)) {
		const label = fields.find((f) => f.key === key)?.label ?? labelOf(key);
		const text = Array.isArray(value)
			? value.length === 0
				? "none"
				: value.join(", ")
			: typeof value === "object" && value !== null
				? JSON.stringify(value)
				: String(value);
		phrases.push(`${label}: ${text}`);
	}
	return phrases;
}
