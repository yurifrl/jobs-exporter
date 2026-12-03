import { describe, expect, test } from "vitest";
import { actionMessage, catalog, studyRefsOf } from "./catalog.ts";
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

/** A Stack element over the given child keys. */
function stack(...children: string[]): Json {
	return { type: "Stack", props: {}, children };
}
const divider: Json = { type: "Divider", props: {} };

/** A chain `e0 > e1 > ... > e{depth}` whose last element is a Divider; depth counts the levels below the root. */
function chain(depth: number): Json {
	const elements: Record<string, Json> = {};
	for (let i = 0; i < depth; i++) elements[`e${i}`] = stack(`e${i + 1}`);
	elements[`e${depth}`] = divider;
	return { root: "e0", elements };
}

describe("check: the document is a tree", () => {
	test("refuses a two-element cycle", () => {
		const doc = {
			root: "a",
			elements: { a: stack("b"), b: stack("a") },
		};
		expect(errorsOf(doc).length).toBeGreaterThan(0);
	});

	test("refuses an element that is its own child", () => {
		const doc = { root: "a", elements: { a: stack("a") } };
		expect(errorsOf(doc).length).toBeGreaterThan(0);
	});

	test("refuses the root listed as a child", () => {
		const doc = {
			root: "a",
			elements: { a: stack("b"), b: stack("a", "c"), c: divider },
		};
		expect(errorsOf(doc).length).toBeGreaterThan(0);
	});

	test("refuses a child under two parents", () => {
		const doc = {
			root: "a",
			elements: {
				a: stack("b", "c"),
				b: stack("d"),
				c: stack("d"),
				d: divider,
			},
		};
		expect(errorsOf(doc).some((e) => e.includes("d"))).toBe(true);
	});

	test("refuses a child listed twice under one parent", () => {
		const doc = { root: "a", elements: { a: stack("b", "b"), b: divider } };
		expect(errorsOf(doc).length).toBeGreaterThan(0);
	});

	test("refuses 31 stacks that each list the next one twice (exponential drawing)", () => {
		const elements: Record<string, Json> = {};
		for (let i = 0; i < 31; i++)
			elements[`e${i}`] = stack(`e${i + 1}`, `e${i + 1}`);
		elements.e31 = divider;
		expect(errorsOf({ root: "e0", elements }).length).toBeGreaterThan(0);
	});

	test("accepts a chain 12 levels deep and refuses one 13 deep", () => {
		expect(errorsOf(chain(12))).toEqual([]);
		const errors = errorsOf(chain(13));
		expect(errors.some((e) => e.includes("deep"))).toBe(true);
	});

	test.each(["toString", "__proto__", "constructor"])(
		"treats the child key %s as a missing child",
		(key) => {
			const doc = { root: "a", elements: { a: stack(key) } };
			expect(errorsOf(doc).some((e) => e.includes("missing_child"))).toBe(true);
		},
	);
});

describe("check: size limits and crash safety", () => {
	test("a 20,000-deep chain comes back as errors, not a throw", () => {
		const result = check(chain(20000));
		expect(result.ok).toBe(false);
	});

	test("refuses more than 200 elements", () => {
		const elements: Record<string, Json> = {
			r: stack(...Array.from({ length: 201 }, (_, i) => `d${i}`)),
		};
		for (let i = 0; i < 201; i++) elements[`d${i}`] = divider;
		expect(errorsOf({ root: "r", elements }).length).toBeGreaterThan(0);
		const ok: Record<string, Json> = {
			r: stack(...Array.from({ length: 199 }, (_, i) => `d${i}`)),
		};
		for (let i = 0; i < 199; i++) ok[`d${i}`] = divider;
		expect(errorsOf({ root: "r", elements: ok })).toEqual([]);
	});

	test("refuses a table of 201 rows", () => {
		const doc = answer();
		doc.elements.roles.props.rows = Array.from({ length: 201 }, () => ({
			cells: ["a", "b"],
		}));
		expect(errorsOf(doc).some((e) => e.includes("rows"))).toBe(true);
	});

	test("refuses 21 columns, 101 list items and a 2,001-character text", () => {
		const wide = answer();
		wide.elements.roles.props = {
			columns: Array.from({ length: 21 }, () => "c"),
			rows: [],
		};
		expect(errorsOf(wide).some((e) => e.includes("columns"))).toBe(true);
		const long = answer();
		long.elements.title.props.text = "x".repeat(2001);
		expect(errorsOf(long).length).toBeGreaterThan(0);
		const list = {
			root: "l",
			elements: {
				l: {
					type: "List",
					props: { items: Array.from({ length: 101 }, () => "i") },
				},
			},
		};
		expect(errorsOf(list).some((e) => e.includes("items"))).toBe(true);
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

describe("StudyRef (L19)", () => {
	const doc = (props: Json): Json => ({
		root: "root",
		elements: {
			root: { type: "Stack", props: {}, children: ["ref"] },
			ref: { type: "StudyRef", props },
		},
	});

	test("names a page, a block on it or a card", () => {
		for (const props of [
			{ topic: "k8s-networking" },
			{ topic: "k8s-networking", block: "dns-choice" },
			{ topic: "k8s-networking", card: 12 },
		]) {
			expect(check(doc(props)).ok, JSON.stringify(props)).toBe(true);
		}
		expect(
			studyRefsOf(doc({ topic: "k8s-networking", card: 12 }) as never),
		).toEqual([{ key: "ref", ref: { topic: "k8s-networking", card: 12 } }]);
	});

	test("refuses both a block and a card, a bad slug, and any other field", () => {
		expect(
			errorsOf(doc({ topic: "k8s-networking", block: "a", card: 1 })),
		).toEqual([
			"/elements/ref/props study_ref_both: a StudyRef names a block or a card, never both",
		]);
		for (const props of [
			{ topic: "K8s Networking" },
			{ topic: "k8s", card: 0 },
			{ topic: "k8s-networking", front: "What is a Pod?" },
			{},
		]) {
			expect(check(doc(props)).ok, JSON.stringify(props)).toBe(false);
		}
	});

	test("is in the catalog the writing rules print", () => {
		expect(Object.keys(catalog.data.components)).toContain("StudyRef");
	});
});
