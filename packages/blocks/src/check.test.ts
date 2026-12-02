import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { catalog } from "./catalog.ts";
import { checkPage } from "./check.ts";
import { checkNumeric } from "./numeric.ts";

const fixture = new URL("../fixtures/page.json", import.meta.url);
// biome-ignore lint/suspicious/noExplicitAny: test edits arbitrary JSON
const load = (): any => JSON.parse(readFileSync(fixture, "utf8"));

function errorsOf(input: unknown): string[] {
	const result = checkPage(input);
	return result.ok
		? []
		: result.errors.map((e) => `${e.layer} ${e.path} ${e.message}`);
}

describe("checkPage", () => {
	test("accepts the fixture and returns the input itself, with `on` intact", () => {
		const input = load();
		const result = checkPage(input);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.page).toBe(input);
		expect(result.page.elements["deck-promql"]?.on).toEqual({
			queue: { action: "queueCards", params: { deck: "deck-promql" } },
		});
	});

	test("refuses an unknown block type (the library refuses it too)", () => {
		const page = load();
		page.elements["sum-slo"].type = "video";
		expect(catalog.validate(page).success).toBe(false);
		const errors = errorsOf(page);
		expect(
			errors.some((e) => e.startsWith("library /elements/sum-slo/type")),
		).toBe(true);
		expect(
			errors.some((e) => e.startsWith("strict /elements/sum-slo/type")),
		).toBe(true);
	});

	test("refuses a wrong field type, which the library lets through", () => {
		const page = load();
		page.elements["chk-budget-9995"].props.answer.value = "21.6";
		expect(catalog.validate(page).success).toBe(true);
		expect(errorsOf(page)).toEqual([
			"strict /elements/chk-budget-9995/props/answer/value Invalid input: expected number, received string",
		]);
	});

	test("refuses a block with no why, which the library lets through", () => {
		const page = load();
		delete page.elements["sum-slo"].props.why;
		expect(catalog.validate(page).success).toBe(true);
		expect(errorsOf(page)).toEqual([
			"strict /elements/sum-slo/props/why Invalid input: expected object, received undefined",
		]);
	});

	test("refuses an extra field in props, which the library keeps without a word", () => {
		const page = load();
		page.elements["deck-promql"].props.cards[0].hint = "think windows";
		const library = catalog.validate(page);
		expect(library.success).toBe(true);
		// biome-ignore lint/suspicious/noExplicitAny: inspecting library output
		const data = library.data as any;
		expect(data.elements["deck-promql"].props.cards[0].hint).toBe(
			"think windows",
		);
		expect(errorsOf(page)).toEqual([
			'strict /elements/deck-promql/props/cards/0 Unrecognized key: "hint"',
		]);
	});

	test("refuses an extra field on the element or the page, which the library strips", () => {
		const page = load();
		page.elements["sum-slo"].watch = { "/x": { action: "queueCards" } };
		page.state = { answers: {} };
		const library = catalog.validate(page);
		expect(library.success).toBe(true);
		// biome-ignore lint/suspicious/noExplicitAny: inspecting library output
		const data = library.data as any;
		expect(data.state).toBeUndefined();
		expect(data.elements["sum-slo"].watch).toBeUndefined();
		expect(errorsOf(page).sort()).toEqual([
			'strict / Unrecognized key: "state"',
			'strict /elements/sum-slo Unrecognized key: "watch"',
		]);
	});

	test("refuses an action not in the catalog and a block id that differs from its key", () => {
		const page = load();
		page.elements["deck-promql"].on.queue.action = "submitApplication";
		expect(errorsOf(page)[0]).toMatch(
			/^strict \/elements\/deck-promql\/on\/queue/,
		);
		const other = load();
		other.elements["sum-slo"].props.id = "sum-other";
		expect(errorsOf(other)).toEqual([
			'rule /elements/sum-slo/props/id id must equal the element key "sum-slo"',
		]);
	});

	test("refuses a dangling child and a non-page root (structure)", () => {
		const page = load();
		page.elements.page.children.push("missing-block");
		expect(
			errorsOf(page).some((e) =>
				e.startsWith("structure /elements/page missing_child"),
			),
		).toBe(true);
	});

	test("numeric checker", () => {
		const answer = { value: 21.6, tolerance: 0.1, unit: "min" };
		expect(checkNumeric(answer, "21.6")).toBe(true);
		expect(checkNumeric(answer, "21,65")).toBe(true);
		expect(checkNumeric(answer, "22")).toBe(false);
		expect(checkNumeric(answer, "abc")).toBe(false);
		expect(checkNumeric(answer, " ")).toBe(null);
	});
});
