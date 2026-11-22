import { describe, expect, test } from "bun:test";
import {
	describeValues,
	draftOf,
	schemaFields,
	valuesOf,
} from "./schemaForm.ts";

/** What `z.toJSONSchema` writes for linkedin's custom fields and greenhouse's settings. */
const LOCATIONS = {
	type: "object",
	properties: {
		locations: {
			default: [],
			title: "Locations",
			description: 'Where to look; empty means "Worldwide"',
			type: "array",
			items: { type: "string", minLength: 1 },
		},
	},
	additionalProperties: false,
};

const COMPANIES = {
	type: "object",
	properties: {
		companies: {
			default: [],
			title: "Companies",
			type: "array",
			items: { type: "string", enum: ["a16z", "adyen", "stripe"] },
		},
	},
	additionalProperties: false,
};

describe("schemaFields", () => {
	test("reads title, description and kind", () => {
		const [field] = schemaFields(LOCATIONS);
		expect(field).toMatchObject({
			key: "locations",
			label: "Locations",
			kind: "tags",
			required: false,
		});
		expect(field?.description).toContain("Worldwide");
	});

	test("an array of enum is a multi-select", () => {
		const [field] = schemaFields(COMPANIES);
		expect(field?.kind).toBe("multi");
		expect(field?.choices).toEqual(["a16z", "adyen", "stripe"]);
	});

	test("no schema or no properties gives no fields", () => {
		expect(schemaFields(null)).toEqual([]);
		expect(schemaFields({ type: "string" })).toEqual([]);
	});

	test("scalars, enums, nullable and unknown types", () => {
		const fields = schemaFields({
			type: "object",
			required: ["name"],
			properties: {
				name: { type: "string" },
				maxPages: { type: "integer", minimum: 1, maximum: 5 },
				ratio: { anyOf: [{ type: "number" }, { type: "null" }] },
				strict: { type: "boolean", default: true },
				mode: { type: "string", enum: ["fast", "slow"] },
				weird: { oneOf: [{ type: "string" }, { type: "number" }] },
			},
		});
		expect(fields.map((f) => [f.key, f.kind])).toEqual([
			["name", "string"],
			["maxPages", "integer"],
			["ratio", "number"],
			["strict", "boolean"],
			["mode", "enum"],
			["weird", "json"],
		]);
		expect(fields[0]?.required).toBe(true);
		expect(fields[1]?.label).toBe("Max pages");
	});
});

describe("valuesOf", () => {
	test("comma-separated text becomes a list; empty is left out", () => {
		const fields = schemaFields(LOCATIONS);
		expect(valuesOf(fields, { locations: "Brazil, Portugal ,," })).toEqual({
			locations: ["Brazil", "Portugal"],
		});
		expect(valuesOf(fields, { locations: "  " })).toEqual({});
	});

	test("multi-select keeps the schema's order; none selected is left out", () => {
		const fields = schemaFields(COMPANIES);
		expect(valuesOf(fields, { companies: ["stripe", "a16z"] })).toEqual({
			companies: ["a16z", "stripe"],
		});
		expect(valuesOf(fields, { companies: [] })).toEqual({});
	});

	test("numbers are checked", () => {
		const fields = schemaFields({
			type: "object",
			properties: { pages: { type: "integer", minimum: 1, maximum: 5 } },
		});
		expect(valuesOf(fields, { pages: "3" })).toEqual({ pages: 3 });
		expect(() => valuesOf(fields, { pages: "2.5" })).toThrow("whole number");
		expect(() => valuesOf(fields, { pages: "x" })).toThrow("not a number");
		expect(() => valuesOf(fields, { pages: "9" })).toThrow("at most 5");
		expect(() => valuesOf(fields, { pages: "0" })).toThrow("at least 1");
	});

	test("a switch is sent only when it differs from the default", () => {
		const fields = schemaFields({
			type: "object",
			properties: {
				a: { type: "boolean" },
				b: { type: "boolean", default: true },
			},
		});
		expect(valuesOf(fields, { a: false, b: true })).toEqual({});
		expect(valuesOf(fields, { a: true, b: false })).toEqual({
			a: true,
			b: false,
		});
	});

	test("an enum reads back the original choice; a required field is checked", () => {
		const fields = schemaFields({
			type: "object",
			required: ["mode"],
			properties: { mode: { enum: ["fast", 2] } },
		});
		expect(valuesOf(fields, { mode: "2" })).toEqual({ mode: 2 });
		expect(valuesOf(fields, { mode: '"fast"' })).toEqual({ mode: "fast" });
		expect(() => valuesOf(fields, { mode: "" })).toThrow("required");
	});

	test("a type the form cannot draw is a JSON field", () => {
		const fields = schemaFields({
			type: "object",
			properties: {
				weird: { oneOf: [{ type: "string" }, { type: "number" }] },
			},
		});
		expect(valuesOf(fields, { weird: '{"a":1}' })).toEqual({ weird: { a: 1 } });
		expect(() => valuesOf(fields, { weird: "{" })).toThrow("not valid JSON");
	});
});

describe("draftOf and describeValues", () => {
	test("a draft round trips through valuesOf", () => {
		const fields = [...schemaFields(LOCATIONS), ...schemaFields(COMPANIES)];
		const values = { locations: ["Brazil"], companies: ["adyen"] };
		expect(valuesOf(fields, draftOf(fields, values))).toEqual(values);
		expect(valuesOf(fields, draftOf(fields, {}))).toEqual({});
	});

	test("values read as short phrases", () => {
		const fields = schemaFields(LOCATIONS);
		expect(
			describeValues(fields, { locations: ["Brazil", "Portugal"] }),
		).toEqual(["Locations: Brazil, Portugal"]);
		expect(describeValues(fields, {})).toEqual([]);
	});
});
