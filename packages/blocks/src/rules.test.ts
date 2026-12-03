import { describe, expect, test } from "vitest";
import { limits } from "./catalog.ts";
import { checkPage } from "./page.ts";
import { examplePage, pageWritingRules, writingRules } from "./rules.ts";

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

describe("pageWritingRules", () => {
	const text = pageWritingRules();

	test("names every refusal code, the structure codes included", () => {
		for (const code of [
			"unknown_block",
			"invalid_block",
			"root_not_found",
			"missing_child",
			"orphaned_element",
			"shared_element",
			"root_not_page",
			"nested_block",
			"too_many_blocks",
			"duplicate_block",
			"block_topic_mismatch",
			"ref_topic_mismatch",
			"clip_bad_range",
			"clip_too_long",
			"duplicate_options",
			"duplicate_items",
			"duplicate_item",
			"tolerance_too_wide",
			"reference_fails",
			"topic_mismatch",
			"ref_unresolved",
			"source_unknown",
			"source_not_on_page",
			"source_tier",
			"clip_not_youtube",
			"card_unknown",
			"card_retired",
			"card_topic_mismatch",
			"page_cap",
			"version_conflict",
			"unknown_topic",
			"duplicate_card",
			"card_cap",
			"linkedin_refused",
			"tier_not_allowed",
			"source_in_use",
			"submission_unknown",
		]) {
			expect(text, code).toContain(`- ${code}: `);
		}
	});

	test("names the blocks, the ref grammar and the order of calls", () => {
		for (const name of [
			"Page",
			"Summary",
			"Sources",
			"Deck",
			"Check",
			"Clip",
		]) {
			expect(text).toContain(`- ${name} (`);
		}
		expect(text).toContain("topic:<slug>/demand");
		expect(text).toContain("submission:<id>/stage:<id>");
		expect(text).toContain(
			"study.putSources (get source IDs), then study.setDemand",
		);
		expect(text).not.toContain("Actions:");
	});

	test("its example passes checkPage", () => {
		expect(checkPage(examplePage).ok).toBe(true);
		expect(text).toContain(JSON.stringify(examplePage));
	});
});
