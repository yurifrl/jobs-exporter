/**
 * Form fields from a procedure's Zod input shape, read through its JSON
 * Schema form, as the CLI reads its flags (`apps/cli/src/main.ts`), so the
 * page and the CLI accept the same fields. The JSON Schema comes from the
 * shape's Standard JSON Schema converter, which is what
 * `z.toJSONSchema(schema, { io: "input" })` calls, so the page needs no
 * direct `zod` import.
 */

type JsonSchema = {
	type?: string | string[];
	anyOf?: JsonSchema[];
	properties?: Record<string, JsonSchema>;
	required?: string[];
	items?: JsonSchema;
	enum?: unknown[];
	description?: string;
	default?: unknown;
};

type Scalar = "string" | "number" | "integer" | "boolean";

export type Field = {
	key: string;
	label: string;
	/** `list` is an array of text or numbers, typed as comma-separated values. */
	kind: Scalar | "enum" | "list";
	/** For `enum`, the allowed values. */
	choices?: unknown[];
	/** For `list`, the kind of each item. */
	itemKind?: "string" | "number" | "integer";
	required: boolean;
	/** Whether the field may be sent as `null` to clear it. */
	nullable: boolean;
	description?: string;
	default?: unknown;
};

/** Thrown when an input field has a type the page cannot show. */
export class UnsupportedFieldError extends Error {}

/** Values typed into a form: text for most fields, true or false for checkboxes. */
export type FormValues = Record<string, string | boolean>;

const SCALARS: readonly string[] = ["string", "number", "integer", "boolean"];

function isScalar(type: unknown): type is Scalar {
	return typeof type === "string" && SCALARS.includes(type);
}

/** `maxAgeDays` becomes "Max age days"; `searchId` becomes "Search ID". */
export function labelOf(key: string): string {
	const words = key
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replaceAll("_", " ")
		.toLowerCase()
		.split(" ")
		.map((word) => (word === "id" ? "ID" : word));
	const text = words.join(" ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Splits "this or null" into its non-null part and whether null is allowed. */
function withoutNull(property: JsonSchema): {
	schema: JsonSchema;
	nullable: boolean;
} {
	const isNull = (schema: JsonSchema) => schema.type === "null";
	const { anyOf, type } = property;
	if (anyOf?.some(isNull)) {
		const rest = anyOf.filter((schema) => !isNull(schema));
		if (rest.length === 1 && rest[0]) {
			return {
				schema: {
					...rest[0],
					description: property.description ?? rest[0].description,
					default: property.default ?? rest[0].default,
				},
				nullable: true,
			};
		}
	}
	if (Array.isArray(type) && type.includes("null")) {
		const rest = type.filter((t) => t !== "null");
		if (rest.length === 1) {
			return {
				schema: {
					...property,
					type: rest[0],
					enum: property.enum?.filter((value) => value !== null),
				},
				nullable: true,
			};
		}
	}
	return { schema: property, nullable: false };
}

function fieldOf(key: string, property: JsonSchema, required: boolean): Field {
	const { schema, nullable } = withoutNull(property);
	const base = {
		key,
		label: labelOf(key),
		required,
		nullable,
		description: schema.description,
		default: schema.default,
	};
	if (isScalar(schema.type)) {
		if (schema.enum && schema.enum.length > 0) {
			return { ...base, kind: "enum", choices: schema.enum };
		}
		return { ...base, kind: schema.type };
	}
	const item = schema.items;
	if (
		schema.type === "array" &&
		!nullable &&
		item &&
		!item.enum &&
		(item.type === "string" ||
			item.type === "number" ||
			item.type === "integer")
	) {
		return { ...base, kind: "list", itemKind: item.type };
	}
	throw new UnsupportedFieldError(
		`The field "${key}" has a type the page cannot show.`,
	);
}

/** The fields of a procedure's input shape. Throws `UnsupportedFieldError`. */
export function fieldsOf(inputSchema: unknown): Field[] {
	if (inputSchema === undefined) {
		return [];
	}
	const converter = (
		inputSchema as {
			"~standard"?: {
				jsonSchema?: {
					input: (options: {
						target: string;
						libraryOptions?: Record<string, unknown>;
					}) => unknown;
				};
			};
		}
	)["~standard"]?.jsonSchema;
	if (!converter) {
		throw new UnsupportedFieldError("The input shape has no JSON Schema form.");
	}
	const schema = converter.input({
		target: "draft-2020-12",
		libraryOptions: { unrepresentable: "any" },
	}) as JsonSchema;
	if (schema.type !== "object") {
		throw new UnsupportedFieldError("The input shape is not an object.");
	}
	const required = new Set(schema.required ?? []);
	return Object.entries(schema.properties ?? {}).map(([key, property]) =>
		fieldOf(key, property, required.has(key)),
	);
}

/** Text shown in an empty input: the default when there is one. */
export function placeholderOf(field: Field): string {
	if (field.default === undefined) {
		return field.kind === "list" ? "comma-separated" : "";
	}
	const value = Array.isArray(field.default)
		? field.default.join(", ")
		: String(field.default);
	return `default: ${value === "" ? "none" : value}`;
}

function toNumber(field: Field, text: string, kind: string): number {
	const value = Number(text);
	if (text === "" || !Number.isFinite(value)) {
		throw new Error(`${field.label}: "${text}" is not a number.`);
	}
	if (kind === "integer" && !Number.isInteger(value)) {
		throw new Error(`${field.label}: "${text}" is not a whole number.`);
	}
	return value;
}

/**
 * The input object to send. Empty optional fields are left out, cleared
 * fields are `null`, and an optional checkbox is sent only once touched.
 * Throws an `Error` with a plain message when a value is wrong.
 */
export function inputOf(
	fields: Field[],
	values: FormValues,
	cleared: Record<string, boolean>,
	touched: Record<string, boolean>,
): Record<string, unknown> {
	const input: Record<string, unknown> = {};
	for (const field of fields) {
		if (field.nullable && cleared[field.key]) {
			input[field.key] = null;
			continue;
		}
		const raw = values[field.key];
		if (field.kind === "boolean") {
			if (field.required || touched[field.key]) {
				input[field.key] = raw === true;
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
				input[field.key] = raw;
				break;
			case "number":
			case "integer":
				input[field.key] = toNumber(field, text, field.kind);
				break;
			case "enum":
				// The select's value is the index of the choice.
				input[field.key] = field.choices?.[Number(text)];
				break;
			case "list": {
				const items = text
					.split(",")
					.map((item) => item.trim())
					.filter((item) => item !== "");
				input[field.key] =
					field.itemKind === "string"
						? items
						: items.map((item) =>
								toNumber(field, item, field.itemKind ?? "number"),
							);
				break;
			}
		}
	}
	return input;
}
