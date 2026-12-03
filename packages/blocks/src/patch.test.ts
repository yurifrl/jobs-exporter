import { describe, expect, test } from "vitest";
import { applyPagePatch } from "./patch.ts";
import { examplePage } from "./rules.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any;

const codes = (result: ReturnType<typeof applyPagePatch>) =>
	result.ok ? [] : result.problems.map((p) => p.code);

describe("applyPagePatch", () => {
	test("replacing a missing path is refused (no path is created)", () => {
		const result = applyPagePatch(examplePage, [
			{ op: "replace", path: "/elements/nope/props/title", value: "x" },
		]);
		expect(codes(result)).toEqual(["patch_path_missing"]);
		expect(
			codes(
				applyPagePatch(examplePage, [
					{ op: "replace", path: "/elements/summary/props/title", value: "x" },
				]),
			),
		).toEqual(["patch_path_missing"]);
	});

	test("an index out of range is refused", () => {
		const result = applyPagePatch(examplePage, [
			{ op: "add", path: "/elements/page/children/99", value: "x" },
		]);
		expect(codes(result)).toEqual(["patch_path_missing"]);
		expect(
			codes(
				applyPagePatch(examplePage, [
					{ op: "remove", path: "/elements/cards/props/cards/2" },
				]),
			),
		).toEqual(["patch_path_missing"]);
	});

	test("a failed test refuses the whole patch", () => {
		const result = applyPagePatch(examplePage, [
			{ op: "replace", path: "/elements/cards/props/cards/0", value: 31 },
			{ op: "test", path: "/elements/cards/props/cards/1", value: 99 },
		]);
		expect(codes(result)).toEqual(["patch_test_failed"]);
	});

	test("a path outside /elements/ is refused", () => {
		expect(
			codes(
				applyPagePatch(examplePage, [
					{ op: "replace", path: "/root", value: "x" },
				]),
			),
		).toEqual(["patch_invalid"]);
	});

	test("an applied patch leaves the other blocks byte-identical and the input unchanged", () => {
		const before = JSON.stringify(examplePage);
		const result = applyPagePatch(examplePage, [
			{ op: "test", path: "/elements/cards/props/cards/0", value: 11 },
			{ op: "replace", path: "/elements/cards/props/cards/0", value: 31 },
			{ op: "add", path: "/elements/cards/props/cards/-", value: 32 },
			{ op: "add", path: "/elements/summary/props/title", value: "Say this" },
		]);
		expect(result.ok).toBe(true);
		expect(JSON.stringify(examplePage)).toBe(before);
		if (!result.ok) return;
		const doc = result.document as Json;
		expect(doc.elements.cards.props.cards).toEqual([31, 12, 32]);
		expect(doc.elements.summary.props.title).toBe("Say this");
		for (const key of Object.keys(examplePage.elements)) {
			if (key === "cards" || key === "summary") continue;
			expect(JSON.stringify(doc.elements[key])).toBe(
				JSON.stringify((examplePage.elements as Json)[key]),
			);
		}
	});

	test("removes a block and its listing", () => {
		const result = applyPagePatch(examplePage, [
			{ op: "remove", path: "/elements/mtu" },
			{ op: "remove", path: "/elements/page/children/3" },
		]);
		expect(result.ok).toBe(true);
		if (result.ok) {
			const doc = result.document as Json;
			expect(doc.elements.mtu).toBeUndefined();
			expect(doc.elements.page.children).not.toContain("mtu");
		}
	});

	test("more than 50 ops is refused", () => {
		const ops = Array.from({ length: 51 }, () => ({
			op: "test" as const,
			path: "/elements/sources/props/items/0",
			value: 1,
		}));
		expect(codes(applyPagePatch(examplePage, ops))).toEqual(["patch_invalid"]);
	});

	test("a path through __proto__, constructor or prototype is refused, never followed or set", () => {
		const why = { kind: "source", ref: "source:1" };
		for (const token of ["__proto__", "constructor", "prototype"]) {
			const result = applyPagePatch(examplePage, [
				{ op: "remove", path: "/elements/summary/props/why" },
				{ op: "add", path: `/elements/summary/props/${token}`, value: { why } },
			]);
			expect(codes(result), token).toEqual(["patch_invalid"]);
			expect(
				codes(
					applyPagePatch(examplePage, [
						{ op: "replace", path: `/elements/${token}/props`, value: {} },
					]),
				),
				token,
			).toEqual(["patch_invalid"]);
		}
		expect(Object.prototype).not.toHaveProperty("why");
	});
});
