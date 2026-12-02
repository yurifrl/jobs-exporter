import { describe, expect, test } from "vitest";
import { actionMessage, catalog } from "./catalog.ts";
import { check } from "./check.ts";
import { exampleDocument } from "./rules.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

/** A chat answer: a heading, a table with a row action, a button. */
function answer(): Json {
	return {
		root: "main",
		elements: {
			main: {
				type: "Stack",
				props: {},
				children: ["title", "roles", "more"],
			},
			title: { type: "Heading", props: { text: "Top roles", level: 2 } },
			roles: {
				type: "Table",
				props: {
					columns: ["Title", "Pay"],
					rows: [
						{
							cells: ["Staff SRE", "$210k"],
							action: {
								label: "Open",
								name: "open_posting",
								context: { id: 7 },
							},
						},
					],
				},
			},
			more: {
				type: "Button",
				props: { label: "Show more" },
				on: {
					press: {
						action: "send",
						params: { name: "show_more", context: { offset: 10 } },
					},
				},
			},
		},
	};
}

function errorsOf(input: unknown): string[] {
	const result = check(input);
	return result.ok ? [] : result.errors.map((e) => `${e.path} ${e.message}`);
}

describe("check", () => {
	test("accepts a valid document and returns the input itself, `on` intact", () => {
		const input = answer();
		const result = check(input);
		expect(result).toEqual({ ok: true, document: input });
		if (!result.ok) return;
		expect(result.document).toBe(input);
		const more = result.document.elements.more;
		expect(more?.type === "Button" && more.on).toEqual({
			press: {
				action: "send",
				params: { name: "show_more", context: { offset: 10 } },
			},
		});
	});

	test("accepts the example the writing rules show the model", () => {
		expect(errorsOf(exampleDocument)).toEqual([]);
	});

	test("refuses an unknown component type", () => {
		const doc = answer();
		doc.elements.title.type = "Chart";
		const errors = errorsOf(doc);
		expect(errors.length).toBeGreaterThan(0);
		expect(errors.every((e) => e.startsWith("/elements/title"))).toBe(true);
	});

	test("refuses a wrong field type, which the library lets through", () => {
		const doc = answer();
		doc.elements.title.props.text = 42;
		expect(catalog.validate(doc).success).toBe(true);
		expect(errorsOf(doc)).toEqual([
			"/elements/title/props/text Invalid input: expected string, received number",
		]);
	});

	test("refuses an extra field in props, which the library keeps without a word", () => {
		const doc = answer();
		doc.elements.title.props.colour = "red";
		const library = catalog.validate(doc);
		expect(library.success).toBe(true);
		expect((library.data as Json).elements.title.props.colour).toBe("red");
		expect(errorsOf(doc)).toEqual([
			'/elements/title/props Unrecognized key: "colour"',
		]);
	});

	test("refuses the fields the library drops without a word (watch, state)", () => {
		const doc = answer();
		doc.elements.more.watch = { "/x": { action: "send" } };
		doc.state = { offset: 0 };
		const library = catalog.validate(doc);
		expect(library.success).toBe(true);
		const data = library.data as Json;
		expect(data.state).toBeUndefined();
		expect(data.elements.more.watch).toBeUndefined();
		expect(errorsOf(doc).sort()).toEqual([
			'/ Unrecognized key: "state"',
			'/elements/more Unrecognized key: "watch"',
		]);
	});

	test("refuses the features the chat does not support (visible, repeat, $state)", () => {
		const doc = answer();
		doc.elements.roles.visible = { $state: "/show" };
		doc.elements.main.repeat = { statePath: "/items" };
		doc.elements.title.props.text = { $state: "/title" };
		expect(errorsOf(doc).sort()).toEqual([
			'/elements/main Unrecognized key: "repeat"',
			'/elements/roles Unrecognized key: "visible"',
			"/elements/title/props/text Invalid input: expected string, received object",
		]);
	});

	test("refuses an action outside the catalog and a button with no action", () => {
		const doc = answer();
		doc.elements.more.on.press.action = "setState";
		expect(errorsOf(doc)[0]).toMatch(/^\/elements\/more\/on\/press\/action /);
		const bare = answer();
		delete bare.elements.more.on;
		expect(errorsOf(bare)).toEqual([
			"/elements/more/on Invalid input: expected object, received undefined",
		]);
	});

	test("refuses `on` on a component that has no events", () => {
		const doc = answer();
		doc.elements.title.on = doc.elements.more.on;
		expect(errorsOf(doc)).toEqual(['/elements/title Unrecognized key: "on"']);
	});

	test("refuses children on a leaf and a container with none", () => {
		const doc = answer();
		doc.elements.title.children = ["roles"];
		expect(errorsOf(doc)).toContain(
			"/elements/title/children Too big: expected array to have <=0 items",
		);
		const empty = answer();
		empty.elements.main.children = [];
		expect(errorsOf(empty)).toContain(
			"/elements/main/children Too small: expected array to have >=1 items",
		);
	});

	test("refuses a missing child, an orphan and a missing root (structure)", () => {
		const doc = answer();
		doc.elements.main.children.push("gone");
		expect(errorsOf(doc).some((e) => e.includes("missing_child"))).toBe(true);
		const orphan = answer();
		orphan.elements.extra = { type: "Divider", props: {} };
		expect(errorsOf(orphan).some((e) => e.includes("orphaned_element"))).toBe(
			true,
		);
		const rootless = answer();
		rootless.root = "nope";
		expect(errorsOf(rootless).some((e) => e.includes("root_not_found"))).toBe(
			true,
		);
	});

	test("refuses a table row whose cells do not match the columns", () => {
		const doc = answer();
		doc.elements.roles.props.rows[0].cells.push("extra");
		expect(errorsOf(doc)).toEqual([
			"/elements/roles/props/rows/0/cells a row has 3 cells but the table has 2 columns",
		]);
	});

	test("refuses what is not a document at all", () => {
		expect(errorsOf('root = Text("hi")').length).toBeGreaterThan(0);
		expect(errorsOf(null).length).toBeGreaterThan(0);
	});
});

describe("actionMessage", () => {
	test("is the chat message a send action becomes", () => {
		expect(actionMessage({ name: "open_posting", context: { id: 7 } })).toBe(
			'UI action "open_posting": {"id":7}',
		);
		expect(actionMessage({ name: "show_more" })).toBe(
			'UI action "show_more": {}',
		);
	});
});
