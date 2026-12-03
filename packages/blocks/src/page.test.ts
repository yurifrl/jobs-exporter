import type { InferComponentProps } from "@json-render/core";
import { describe, expect, expectTypeOf, test } from "vitest";
import { type CheckProps, checkPage, pageCatalog } from "./page.ts";
import { examplePage } from "./rules.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const page = (): Json => structuredClone(examplePage);

function codes(input: unknown): string[] {
	const result = checkPage(input);
	return result.ok ? [] : result.problems.map((p) => p.code);
}

const T = "k8s-networking";
const demand = { kind: "demand", ref: `topic:${T}/demand` };

describe("checkPage", () => {
	test("accepts the example page and returns the input itself", () => {
		const input = page();
		const result = checkPage(input);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.document).toBe(input);
	});

	test("the catalog takes Check's props as one union (no CheckChoice split needed)", () => {
		expectTypeOf<
			InferComponentProps<typeof pageCatalog, "Check">
		>().toEqualTypeOf<CheckProps>();
		expect(pageCatalog.validate(page()).success).toBe(true);
	});

	test("every message starts with its code", () => {
		const doc = page();
		doc.elements.summary.props.topic = "other-topic";
		const result = checkPage(doc);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			for (const p of result.problems)
				expect(p.message.startsWith(`${p.code}: `)).toBe(true);
		}
	});

	test("unknown_block: a type outside the page catalog, a chat component included", () => {
		const doc = page();
		doc.elements.summary.type = "Heading";
		expect(codes(doc)).toEqual(["unknown_block"]);
	});

	test("invalid_block: an element key that is constructor or prototype", () => {
		for (const key of ["constructor", "prototype"]) {
			const doc = page();
			doc.elements[key] = doc.elements.summary;
			delete doc.elements.summary;
			doc.elements.page.children = doc.elements.page.children.map(
				(child: string) => (child === "summary" ? key : child),
			);
			expect(codes(doc), key).toContain("invalid_block");
		}
	});

	test("invalid_block: a why whose kind does not match its ref", () => {
		const doc = page();
		doc.elements.summary.props.why = {
			kind: "source",
			ref: `topic:${T}/demand`,
		};
		expect(codes(doc)).toEqual(["invalid_block"]);
	});

	test("root_not_page", () => {
		const doc = page();
		doc.elements.top = doc.elements.page;
		delete doc.elements.page;
		doc.root = "top";
		expect(codes(doc)).toContain("root_not_page");
	});

	test("nested_block", () => {
		const doc = page();
		doc.elements.summary.children = ["sources"];
		doc.elements.page.children = doc.elements.page.children.filter(
			(k: string) => k !== "sources",
		);
		expect(codes(doc)).toContain("nested_block");
	});

	test("too_many_blocks: 25 refused, 24 accepted", () => {
		const build = (n: number) => {
			const doc = page();
			doc.elements.page.children = [];
			for (const key of Object.keys(doc.elements))
				if (key !== "page") delete doc.elements[key];
			for (let i = 0; i < n; i++) {
				doc.elements[`s${i}`] = {
					type: "Deck",
					props: { topic: T, why: demand, cards: [i + 1] },
				};
				doc.elements.page.children.push(`s${i}`);
			}
			return doc;
		};
		expect(codes(build(24))).toEqual([]);
		expect(codes(build(25))).toEqual(["too_many_blocks"]);
	});

	test("duplicate_block: a second Summary", () => {
		const doc = page();
		doc.elements.summary2 = structuredClone(doc.elements.summary);
		doc.elements.page.children.push("summary2");
		expect(codes(doc)).toEqual(["duplicate_block"]);
	});

	test("block_topic_mismatch", () => {
		const doc = page();
		doc.elements.cards.props.topic = "other-topic";
		expect(codes(doc)).toEqual(["block_topic_mismatch"]);
	});

	test("ref_topic_mismatch", () => {
		const doc = page();
		doc.elements.summary.props.why = {
			kind: "demand",
			ref: "topic:other-topic/demand",
		};
		expect(codes(doc)).toEqual(["ref_topic_mismatch"]);
	});

	test("clip_bad_range", () => {
		const doc = page();
		doc.elements["kube-proxy-clip"].props.end = 752;
		expect(codes(doc)).toEqual(["clip_bad_range"]);
	});

	test("clip_too_long: 361 seconds refused, 360 accepted", () => {
		const doc = page();
		doc.elements["kube-proxy-clip"].props.end = 752 + 360;
		expect(codes(doc)).toEqual([]);
		doc.elements["kube-proxy-clip"].props.end = 752 + 361;
		expect(codes(doc)).toEqual(["clip_too_long"]);
	});

	test("duplicate_options: the same after trim and lower case", () => {
		const doc = page();
		doc.elements["dns-choice"].props.options = [
			"CoreDNS ",
			"coredns",
			"kubelet",
		];
		doc.elements["dns-choice"].props.correct = 0;
		expect(codes(doc)).toEqual(["duplicate_options"]);
	});

	test("duplicate_items", () => {
		const doc = page();
		doc.elements["packet-path"].props.items = ["a step", "A step", "last"];
		expect(codes(doc)).toEqual(["duplicate_items"]);
	});

	test("duplicate_item: a source or a card listed twice", () => {
		const doc = page();
		doc.elements.sources.props.items = [1, 2, 1];
		expect(codes(doc)).toEqual(["duplicate_item"]);
		const deck = page();
		deck.elements.cards.props.cards = [11, 11];
		expect(codes(deck)).toEqual(["duplicate_item"]);
	});

	test("tolerance_too_wide: over 10% of the value, or over 0.01 at zero", () => {
		const doc = page();
		doc.elements.mtu.props.answer = { value: 1450, tolerance: 145 };
		expect(codes(doc)).toEqual([]);
		doc.elements.mtu.props.answer = { value: 1450, tolerance: 146 };
		expect(codes(doc)).toEqual(["tolerance_too_wide"]);
		doc.elements.mtu.props.answer = { value: 0, tolerance: 0.02 };
		expect(codes(doc)).toEqual(["tolerance_too_wide"]);
	});

	test("reference_fails: choice correct 4 with four options", () => {
		const doc = page();
		doc.elements["dns-choice"].props.options = ["a", "b", "c", "d"];
		doc.elements["dns-choice"].props.correct = 4;
		expect(codes(doc)).toEqual(["reference_fails"]);
	});

	test("structure codes from ST1's walk: missing_child and orphaned_element", () => {
		const doc = page();
		doc.elements.page.children.push("gone");
		expect(codes(doc)).toContain("missing_child");
		const orphan = page();
		orphan.elements.extra = structuredClone(orphan.elements.cards);
		expect(codes(orphan)).toEqual(["orphaned_element"]);
	});

	test("collects every problem at once", () => {
		const doc = page();
		doc.elements.cards.props.topic = "other-topic";
		doc.elements["kube-proxy-clip"].props.end = 1;
		expect(codes(doc).sort()).toEqual([
			"block_topic_mismatch",
			"clip_bad_range",
		]);
	});

	test("refuses what is not a page and never throws", () => {
		expect(codes(null).length).toBeGreaterThan(0);
		expect(codes("page").length).toBeGreaterThan(0);
	});
});
