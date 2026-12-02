import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySpecPatch, diffToPatches, type Spec } from "@json-render/core";
import { describe, expect, test } from "vitest";
import { checkPage, type StoredPage } from "./check.ts";
import { loadPage, mergePage, patchPage, savePage } from "./store.ts";

const fixture = new URL("../fixtures/page.json", import.meta.url);
const original = (): StoredPage => {
	const result = checkPage(JSON.parse(readFileSync(fixture, "utf8")));
	if (!result.ok) throw new Error("fixture invalid");
	return result.page;
};

const newBlock = {
	type: "summary",
	props: {
		id: "sum-burn",
		topic: "slo-error-budgets",
		why: {
			kind: "weakness",
			label: "your mastery 40%",
			ref: "topic:slo-error-budgets/mastery",
		},
		lines: ["A burn rate of 14.4 spends 2% of a 30-day budget in one hour."],
	},
	children: [],
};

describe("store and patch", () => {
	test("save, load, patch one card and append one block; the rest is unchanged", async () => {
		const file = join(mkdtempSync(join(tmpdir(), "st0-")), "page.json");
		await savePage(file, original());
		const loaded = await loadPage(file);
		expect(loaded.ok).toBe(true);
		if (!loaded.ok) return;
		const before = structuredClone(loaded.page);

		const result = patchPage(loaded.page, [
			{
				op: "test",
				path: "/elements/deck-promql/props/cards/0/id",
				value: "c-rate-irate",
			},
			{
				op: "replace",
				path: "/elements/deck-promql/props/cards/0/back",
				value: "rate() for alerts, irate() for graphs.",
			},
			{ op: "add", path: "/elements/sum-burn", value: newBlock },
			{ op: "add", path: "/elements/page/children/-", value: "sum-burn" },
		]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		await savePage(file, result.page);
		const after = JSON.parse(readFileSync(file, "utf8")) as StoredPage;

		// the input was not mutated
		expect(loaded.page).toEqual(before);
		// untouched blocks: deep-equal and byte-identical when serialised
		for (const key of ["sum-slo", "chk-budget-9995"]) {
			expect(after.elements[key]).toEqual(before.elements[key]);
			expect(JSON.stringify(after.elements[key])).toBe(
				JSON.stringify(before.elements[key]),
			);
		}
		// the deck: only card 0's back changed
		const deckBefore = structuredClone(before.elements["deck-promql"]);
		// biome-ignore lint/suspicious/noExplicitAny: setting the one expected change
		(deckBefore as any).props.cards[0].back =
			"rate() for alerts, irate() for graphs.";
		expect(after.elements["deck-promql"]).toEqual(deckBefore);
		expect(Object.keys(after.elements)).toEqual([
			...Object.keys(before.elements),
			"sum-burn",
		]);
		// diffToPatches (the library's diff) replaces whole arrays rather than one item
		const diff = diffToPatches(
			before as unknown as Record<string, unknown>,
			after as unknown as Record<string, unknown>,
		);
		expect(diff.map((op) => `${op.op} ${op.path}`)).toEqual([
			"replace /elements/page/children",
			"replace /elements/deck-promql/props/cards",
			"add /elements/sum-burn",
		]);
	});

	test("a patch that breaks the page is refused", () => {
		const result = patchPage(original(), [
			{ op: "remove", path: "/elements/sum-slo/props/why" },
		]);
		expect(result.ok).toBe(false);
	});

	test("a failed test op (someone else changed the card) refuses the whole patch", () => {
		const result = patchPage(original(), [
			{
				op: "test",
				path: "/elements/deck-promql/props/cards/0/id",
				value: "c-other",
			},
			{
				op: "replace",
				path: "/elements/deck-promql/props/cards/0/back",
				value: "x",
			},
		]);
		expect(result.ok).toBe(false);
	});

	test("library quirks: applySpecPatch mutates, replace creates missing paths, bad indexes are ignored", () => {
		const page = original() as Spec;
		const same = applySpecPatch(page, {
			op: "replace",
			path: "/elements/nope/props/x",
			value: 1,
		});
		expect(same).toBe(page);
		expect(page.elements.nope).toEqual({ props: { x: 1 } });
		const copy = original();
		const snapshot = JSON.stringify(copy);
		applySpecPatch(copy as Spec, {
			op: "replace",
			path: "/elements/deck-promql/props/cards/9/back",
			value: "x",
		});
		applySpecPatch(copy as Spec, { op: "remove", path: "/elements/missing" });
		expect(JSON.stringify(copy)).toBe(snapshot);
	});

	test("merge patch: arrays replace, so one card's back means sending the whole cards array", () => {
		const page = original();
		const deck = page.elements["deck-promql"];
		if (deck?.type !== "deck") throw new Error("no deck");
		const cards = deck.props.cards.map((c, i) =>
			i === 0 ? { ...c, back: "merged" } : c,
		);
		const result = mergePage(page, {
			elements: { "deck-promql": { props: { cards } } },
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.page.elements["sum-slo"]).toEqual(page.elements["sum-slo"]);
		const partial = mergePage(page, {
			elements: { "deck-promql": { props: { cards: [{ back: "x" }] } } },
		});
		expect(partial.ok).toBe(false);
	});
});
