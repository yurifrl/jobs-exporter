import { describe, expect, test } from "vitest";
import { limits } from "./catalog.ts";
import { checkDataset } from "./dataset.ts";
import { drillRules } from "./drill.ts";
import { checkPage } from "./page.ts";
import {
	exampleDataset,
	exampleDrill,
	exampleManifestCheck,
	examplePage,
	exampleShellCheck,
	exampleShellDataset,
	exampleSqlCheck,
	exampleSqlDataset,
	pageWritingRules,
	writingRules,
} from "./rules.ts";
import { shellDatasetRules } from "./shell.ts";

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
			"clip_not_fosdem",
			"clip_no_subtitles",
			"stop_outside_clip",
			"stops_out_of_order",
			"stops_too_close",
			"stop_gap_too_long",
			"playlist_too_long",
			"reading_host",
			"reading_source_overused",
			"too_many_readings",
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
			"duplicate_key",
			"drill_next_unknown",
			"drill_cycle",
			"drill_unreachable",
			"drill_path_too_long",
			"drill_too_many_paths",
			"drill_step_trivial",
			"drill_hit_unknown",
			"drill_rubric_unused",
			"drill_best_not_full",
			"drill_no_worse_path",
			"drill_grade_mismatch",
			"drill_time_order",
			"diagram_edge_unknown",
			"diagram_self_edge",
			"diagram_orphan",
			"diagram_cycle",
			"diagram_back_edge",
			"diagram_zone",
			"diagram_zone_order",
			"diagram_too_deep",
			"diagram_too_wide",
			"diagram_crossings",
			"diagram_steps",
			"invalid_dataset",
			"series_length_mismatch",
			"axis_past_midnight",
			"marker_outside_axis",
			"dataset_too_large",
			"dataset_unknown",
			"series_unknown",
			"dataset_no_logs",
			"dataset_in_use",
			"item_unknown",
			"drill_unfinished",
			"drill_past_end",
			"sql_row_length",
			"sql_value_type",
			"sql_dataset_load_failed",
			"sql_expected_shape",
			"sql_key_not_unique",
			"manifest_unparsable",
			"manifest_too_large",
			"manifest_path_invalid",
			"manifest_starter_passes",
			"shell_pattern_invalid",
			"shell_answer_given",
			"pitfall_duplicate",
			"pitfall_passes",
			"pitfall_error",
			"reference_error",
			"reference_slow",
			"too_many_engine_checks",
			"engine_timeout",
			"engine_unavailable",
			"engine_busy",
			"dataset_changed",
			"query_failed",
			"query_timeout",
			"yaml_invalid",
			"needs_server",
		]) {
			expect(text, code).toContain(`- ${code}: `);
		}
	});

	test("has no PromQL kind or metrics dataset: PromQL is written as choice checks", () => {
		expect(text).not.toContain("metrics_");
		expect(text).not.toContain('kind: "promql"');
		expect(text).toContain("PromQL has no kind of its own");
	});

	test("its hands-on examples pass their checks, and are printed", () => {
		expect(checkDataset("sql", exampleSqlDataset).ok).toBe(true);
		expect(checkDataset("shell", exampleShellDataset).ok).toBe(true);
		expect(shellDatasetRules(exampleShellCheck, exampleShellDataset)).toEqual(
			[],
		);
		for (const props of [
			exampleSqlCheck,
			exampleManifestCheck,
			exampleShellCheck,
		]) {
			const doc = structuredClone(examplePage) as unknown as {
				elements: Record<string, unknown>;
			};
			(doc.elements.page as { children: string[] }).children.push("hands-on");
			doc.elements["hands-on"] = {
				type: "Check",
				props: {
					...structuredClone(props),
					topic: "k8s-networking",
					why: { kind: "weakness", ref: "topic:k8s-networking/mastery" },
				},
			};
			expect(checkPage(doc), props.kind).toMatchObject({ ok: true });
			expect(text).toContain(JSON.stringify(props));
		}
		expect(text).toContain(JSON.stringify(exampleSqlDataset));
		expect(text).toContain(JSON.stringify(exampleShellDataset));
	});

	test("names the blocks, the ref grammar and the order of calls", () => {
		for (const name of [
			"Page",
			"Summary",
			"Sources",
			"Deck",
			"Check",
			"Clip",
			"Drill",
			"Diagram",
		]) {
			expect(text).toContain(`- ${name} (`);
		}
		expect(text).toContain("topic:<slug>/demand");
		expect(text).toContain("submission:<id>/stage:<id>");
		expect(text).toContain(
			"study.putSources (get source IDs), then study.setDemand (creates the topic), then study.putDataset for a drill",
		);
		expect(text).not.toContain("Actions:");
	});

	test("its example passes checkPage, with a diagram", () => {
		expect(checkPage(examplePage).ok).toBe(true);
		expect(
			Object.values(examplePage.elements).some((e) => e.type === "Diagram"),
		).toBe(true);
		expect(text).toContain(JSON.stringify(examplePage));
	});

	test("its drill and dataset examples pass their checks, and are printed", () => {
		expect(checkDataset("series", exampleDataset).ok).toBe(true);
		expect(drillRules("/drill", exampleDrill)).toEqual([]);
		expect(text).toContain(JSON.stringify(exampleDataset));
		expect(text).toContain(JSON.stringify(exampleDrill));
		expect(text).toContain("study.putDataset");
	});
});
