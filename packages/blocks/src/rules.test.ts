import { describe, expect, test } from "vitest";
import { limits } from "./catalog.ts";
import { writingRules } from "./rules.ts";

describe("writingRules", () => {
	const text = writingRules();

	test("names every component with its fields, from the definitions", () => {
		expect(text).toContain(
			"- Heading (leaf) props { text: string (1 to 200 characters), level?: 1 | 2 | 3 }.",
		);
		expect(text).toContain(
			'- Stack (container) props { direction?: "column" | "row" }.',
		);
		expect(text).toContain(
			"- Table (leaf) props { columns: string (1 to 100 characters)[] (1 to 20 items), rows: { cells: (string (up to 2000 characters) | number | boolean | null)[] (up to 20 items), action?: { label: string (1 to 100 characters), name: string (lower-case snake_case such as open_posting, up to 64 characters), context?: { [key: string]: string (up to 2000 characters) | number | boolean | null } } }[] (up to 200 items) }.",
		);
		for (const name of ["Card", "Text", "List", "Button", "Divider"]) {
			expect(text).toContain(`- ${name} (`);
		}
	});

	test("names the send action and refuses the features the check refuses", () => {
		expect(text).toContain("- send params { name: string");
		expect(text).toContain('no "visible", "repeat" or "watch"');
	});

	test("prints every limit the schemas enforce", () => {
		for (const [name, value] of Object.entries(limits)) {
			expect(text, name).toContain(String(value));
		}
		expect(text).toContain("lower-case snake_case");
		expect(text).toContain("12 levels deep");
		expect(text).toContain("at most 200 elements");
	});

	test("says the document is a tree", () => {
		expect(text).toContain("every element appears exactly once");
	});

	test("stays short, unlike the library's generic prompt", () => {
		expect(text.length).toBeLessThan(5000);
	});
});
