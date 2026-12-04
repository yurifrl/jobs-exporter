import type { InferComponentProps } from "@json-render/core";
import { describe, expect, expectTypeOf, test } from "vitest";
import { type CheckProps, checkPage, pageCatalog, readPage } from "./page.ts";
import { exampleDrill, examplePage } from "./rules.ts";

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

	test("a debrief ref is a why of its own kind, and names the block's topic (ST6)", () => {
		const doc = page();
		const topic = doc.elements.summary.props.topic;
		doc.elements.summary.props.why = {
			kind: "debrief",
			ref: `debrief:3/topic:${topic}`,
		};
		expect(codes(doc)).toEqual([]);
		doc.elements.summary.props.why.ref = "debrief:3/topic:other-topic";
		expect(codes(doc)).toEqual(["ref_topic_mismatch"]);
		// A debrief ref under another kind breaks the schema.
		doc.elements.summary.props.why = {
			kind: "interview",
			ref: `debrief:3/topic:${topic}`,
		};
		expect(codes(doc)).toEqual(["invalid_block"]);
	});

	test("clip_bad_range", () => {
		const doc = page();
		doc.elements["otel-clip"].props.end = 490;
		expect(codes(doc)).toEqual(["clip_bad_range"]);
	});

	test("clip_too_long: 361 seconds refused, 360 accepted", () => {
		const doc = page();
		doc.elements["otel-clip"].props.end = 490 + 360;
		expect(codes(doc)).toEqual([]);
		doc.elements["otel-clip"].props.end = 490 + 361;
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
		doc.elements["otel-clip"].props.end = 1;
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

describe("checkPage with drills and diagrams (ST4)", () => {
	/** The example page with the example drill added as "checkout". */
	const withDrill = (): Json => {
		const doc = page();
		doc.elements.checkout = {
			type: "Drill",
			props: {
				...structuredClone(exampleDrill),
				topic: T,
				why: demand,
				source: 1,
				cards: [11],
			},
		};
		doc.elements.page.children.splice(1, 0, "checkout");
		return doc;
	};

	test("accepts a page with a drill and a diagram, and returns the input itself", () => {
		const input = withDrill();
		expect(Object.values(input.elements).map((e: Json) => e.type)).toEqual(
			expect.arrayContaining(["Drill", "Diagram"]),
		);
		const result = checkPage(input);
		expect(result.ok ? [] : result.problems).toEqual([]);
		if (result.ok) expect(result.document).toBe(input);
	});

	test("the drill and diagram rules run inside the page, with paths under the block", () => {
		const doc = withDrill();
		doc.elements.checkout.props.steps[2].options[2].next = "triage";
		doc.elements["pod-to-pod"].props.edges[0].to = "pod-a";
		const result = checkPage(doc);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.problems).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						code: "drill_cycle",
						path: "/elements/checkout/props/steps",
					}),
					expect.objectContaining({ code: "diagram_self_edge" }),
				]),
			);
		}
	});

	test("block_topic_mismatch and ref_topic_mismatch reach the new blocks", () => {
		const doc = withDrill();
		doc.elements.checkout.props.topic = "other-topic";
		doc.elements["pod-to-pod"].props.why = {
			kind: "demand",
			ref: "topic:other-topic/demand",
		};
		// The drill's own why still names the page's topic, so it mismatches too.
		expect(codes(doc).sort()).toEqual([
			"block_topic_mismatch",
			"ref_topic_mismatch",
			"ref_topic_mismatch",
		]);
	});

	test("invalid_block: a drill option field the schema does not know", () => {
		const doc = withDrill();
		doc.elements.checkout.props.steps[0].options[0].points = 3;
		expect(codes(doc)).toEqual(["invalid_block"]);
	});
});

describe("readPage", () => {
	test("returns a stored page's document by its shape alone, without the gates", () => {
		const doc = page();
		// A gate problem (a block of another topic) that the shape allows.
		doc.elements.summary.props.topic = "other-topic";
		expect(checkPage(doc).ok).toBe(false);
		const read = readPage(doc);
		expect(read.ok).toBe(true);
		if (read.ok) expect(read.document).toBe(doc);
	});

	test("a broken shape gives the same problems as checkPage", () => {
		const doc = page();
		doc.elements.summary.type = "Nope";
		const read = readPage(doc);
		expect(read).toEqual(checkPage(doc));
		expect(read.ok).toBe(false);
	});
});
