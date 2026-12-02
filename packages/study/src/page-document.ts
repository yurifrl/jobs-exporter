// Reading a stored page document. A stored page always passed `checkPage`,
// so its shape is trusted here.
import type { PageDocument, PageElement } from "@exporter/blocks";

export type Block = Exclude<PageElement, { type: "Page" }>;

/** The page's blocks in page order, with their keys. */
export function orderedBlocks(
	document: unknown,
): [key: string, block: Block][] {
	const doc = document as PageDocument;
	const root = doc.elements[doc.root];
	if (root?.type !== "Page") return [];
	return root.children.flatMap((key) => {
		const block = doc.elements[key];
		return block && block.type !== "Page"
			? [[key, block] as [string, Block]]
			: [];
	});
}

/** The source IDs listed in the page's `Sources` block. */
export function citedSources(document: unknown): Set<number> {
	for (const [, block] of orderedBlocks(document)) {
		if (block.type === "Sources") return new Set(block.props.items);
	}
	return new Set();
}

/** Every card ID the page's decks list. */
export function deckCards(document: unknown): number[] {
	return orderedBlocks(document).flatMap(([, block]) =>
		block.type === "Deck" ? block.props.cards : [],
	);
}

/** Deep equality of two JSON values; key order does not matter (jsonb reorders keys). */
export function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	)
		return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	if (keysA.length !== keysB.length) return false;
	return keysA.every(
		(key) =>
			Object.hasOwn(b, key) &&
			sameJson(
				(a as Record<string, unknown>)[key],
				(b as Record<string, unknown>)[key],
			),
	);
}

/** The block keys added or changed from `before` to `after`. */
export function changedBlocks(before: unknown, after: unknown): string[] {
	const old = new Map(orderedBlocks(before));
	return orderedBlocks(after)
		.filter(([key, block]) => !sameJson(old.get(key), block))
		.map(([key]) => key);
}
