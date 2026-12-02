/**
 * How to write a document, for a model's prompt. Written from our own
 * definitions: the fields come from each component's Zod schema and the
 * descriptions from the catalog, so the text cannot drift from the check.
 * The library's own prompt (`catalog.prompt()`, about 13 KB) teaches state,
 * repeat and streaming patches, which the check refuses.
 */
import { z } from "zod";
import { catalog, limits } from "./catalog.ts";
import type { Document } from "./check.ts";

/** A worked example, shown to the model; a test checks it passes `check`. */
export const exampleDocument: Document = {
	root: "main",
	elements: {
		main: { type: "Stack", props: {}, children: ["title", "roles", "more"] },
		title: { type: "Heading", props: { text: "Best-paid SRE roles" } },
		roles: {
			type: "Table",
			props: {
				columns: ["Title", "Company", "Pay (USD/yr)"],
				rows: [
					{
						cells: ["Staff SRE", "Acme", 210000],
						action: { label: "Open", name: "open_posting", context: { id: 7 } },
					},
				],
			},
		},
		more: {
			type: "Button",
			props: { label: "Show the next ten" },
			on: {
				press: {
					action: "send",
					params: { name: "show_more", context: { offset: 10 } },
				},
			},
		},
	},
};

type JsonSchema = {
	type?: string | string[];
	enum?: unknown[];
	const?: unknown;
	anyOf?: JsonSchema[];
	items?: JsonSchema;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	additionalProperties?: JsonSchema | boolean;
	minLength?: number;
	maxLength?: number;
	minItems?: number;
	maxItems?: number;
	pattern?: string;
};

/** "1 to 20", "up to 20" or "at least 2" for a pair of limits; empty when there are none. */
function range(min: number | undefined, max: number | undefined): string {
	if (min !== undefined && max !== undefined) return `${min} to ${max}`;
	if (max !== undefined) return `up to ${max}`;
	if (min !== undefined && min > 0) return `at least ${min}`;
	return "";
}

/** A string's limits in words. The one pattern we use is named; any other is printed. */
function stringNote(schema: JsonSchema): string {
	const notes: string[] = [];
	if (schema.pattern === "^[a-z][a-z0-9_]*$") {
		notes.push("lower-case snake_case such as open_posting");
	} else if (schema.pattern) {
		notes.push(`matching ${schema.pattern}`);
	}
	const length = range(schema.minLength, schema.maxLength);
	if (length) notes.push(`${length} characters`);
	return notes.length > 0 ? ` (${notes.join(", ")})` : "";
}

/** A JSON Schema as a short TypeScript-like type. */
function typeOf(schema: JsonSchema): string {
	if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
	if (schema.const !== undefined) return JSON.stringify(schema.const);
	if (schema.anyOf) return schema.anyOf.map(typeOf).join(" | ");
	if (schema.type === "array" && schema.items) {
		const { items } = schema;
		const union = items.anyOf || items.enum || Array.isArray(items.type);
		const count = range(schema.minItems, schema.maxItems);
		const note = count ? ` (${count} items)` : "";
		return `${union ? `(${typeOf(items)})` : typeOf(items)}[]${note}`;
	}
	if (schema.type === "object") {
		if (schema.properties) return fieldsOf(schema);
		if (typeof schema.additionalProperties === "object") {
			return `{ [key: string]: ${typeOf(schema.additionalProperties)} }`;
		}
		return "{}";
	}
	if (Array.isArray(schema.type)) return schema.type.join(" | ");
	if (schema.type === "string") return `string${stringNote(schema)}`;
	return schema.type ?? "unknown";
}

function fieldsOf(schema: JsonSchema): string {
	const required = new Set(schema.required ?? []);
	const fields = Object.entries(schema.properties ?? {}).map(
		([name, field]) =>
			`${name}${required.has(name) ? "" : "?"}: ${typeOf(field)}`,
	);
	return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
}

/** The components and actions, one line each: name, props, description. */
function reference(): string {
	const { components, actions } = catalog.data;
	const lines = Object.entries(components).map(([name, def]) => {
		const props = typeOf(z.toJSONSchema(def.props) as JsonSchema);
		const kind = def.slots.length > 0 ? "container" : "leaf";
		return `- ${name} (${kind}) props ${props}. ${def.description}`;
	});
	const sends = Object.entries(actions).map(
		([name, def]) =>
			`- ${name} params ${typeOf(z.toJSONSchema(def.params) as JsonSchema)}. ${def.description}`,
	);
	return `Components:\n${lines.join("\n")}\n\nActions:\n${sends.join("\n")}`;
}

/** The writing rules for a document: its shape, the components, an example. */
export function writingRules(): string {
	return `A document is JSON of the form { "root": "<key>", "elements": { "<key>": element, ... } }. The elements are a flat map: each key names one element, and a container lists its children's keys in order in "children". "root" is the key of the top element, usually a Stack.

An element is { "type": "<component>", "props": {...}, "children": ["<key>", ...] }. A leaf leaves "children" out; a container has at least one child. Only a Button has "on", next to "props", never inside it. The elements form a tree: every element must be reachable from the root, every child key must exist, and every element appears exactly once, as the root or as the child of one container (never listed twice, never under two parents, never an ancestor of itself). The tree is at most ${limits.depth} levels deep (the root is level 0) and has at most ${limits.elements} elements; a container has at most ${limits.children} children.

Write only the components and fields below, with values of the stated types: no other fields, no state, no "$state" or other expressions, no "visible", "repeat" or "watch". A field marked ? may be left out.

${reference()}

Example:
${JSON.stringify(exampleDocument)}`;
}
