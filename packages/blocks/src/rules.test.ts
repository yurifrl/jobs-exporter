import { describe, expect, test } from "vitest";
import { writingRules } from "./rules.ts";

describe("writingRules", () => {
	const text = writingRules();

	test("names every component with its fields, from the definitions", () => {
		expect(text).toContain(
			"- Heading (leaf) props { text: string, level?: 1 | 2 | 3 }.",
		);
		expect(text).toContain(
			'- Stack (container) props { direction?: "column" | "row" }.',
		);
		expect(text).toContain(
			"- Table (leaf) props { columns: string[], rows: { cells: (string | number | boolean | null)[], action?: { label: string, name: string, context?: { [key: string]: string | number | boolean | null } } }[] }.",
		);
		for (const name of ["Card", "Text", "List", "Button", "Divider"]) {
			expect(text).toContain(`- ${name} (`);
		}
	});

	test("names the send action and refuses the features the check refuses", () => {
		expect(text).toContain("- send params { name: string");
		expect(text).toContain('no "visible", "repeat" or "watch"');
	});

	test("stays short, unlike the library's generic prompt", () => {
		expect(text.length).toBeLessThan(4000);
	});
});
