// Reading a stored page document. Every write passes `checkPage`, but a
// stored page can still fail it later (an older rule, a hand edit), so each
// document is checked once when read and a failing one reads as no blocks:
// one broken page never takes down the reads of the others.
import {
	checkPage,
	type PageDocument,
	type PageElement,
	type PageProblem,
	pageElementSchema,
} from "@exporter/blocks";

export type Block = Exclude<PageElement, { type: "Page" }>;

const checked = new WeakMap<object, PageProblem[]>();

/** What is wrong with a stored document; empty when it passes `checkPage`. */
export function documentProblems(document: unknown): PageProblem[] {
	const cacheable = typeof document === "object" && document !== null;
	const cached = cacheable ? checked.get(document) : undefined;
	if (cached) return cached;
	const result = checkPage(document);
	const problems = result.ok ? [] : result.problems;
	if (cacheable) checked.set(document, problems);
	return problems;
}

/** The page's blocks in page order, with their keys; none when the document does not pass `checkPage`. */
export function orderedBlocks(
	document: unknown,
): [key: string, block: Block][] {
	if (documentProblems(document).length > 0) return [];
	return shapedBlocks(document as PageDocument);
}

/**
 * The blocks of a document whose strict shape holds, even when a page rule
 * failed: the write gates read them to report data problems with structure
 * ones in one refusal.
 */
export function shapedBlocks(doc: PageDocument): [key: string, block: Block][] {
	const root = doc.elements[doc.root];
	if (root?.type !== "Page") return [];
	return root.children.flatMap((key) => {
		const block = doc.elements[key];
		return block && block.type !== "Page"
			? [[key, block] as [string, Block]]
			: [];
	});
}

/**
 * The blocks of a stored document that each have their own shape, in page
 * order, whatever is wrong with the rest: one out-of-shape sibling, or a
 * page rule that fails, does not hide them. For what must hold even on a
 * broken page, such as a drill protecting its dataset.
 */
export function blocksEachShaped(
	document: unknown,
): [key: string, block: Block][] {
	if (typeof document !== "object" || document === null) return [];
	const { root, elements } = document as { root?: unknown; elements?: unknown };
	if (typeof root !== "string" || typeof elements !== "object" || !elements)
		return [];
	const byKey = elements as Record<string, unknown>;
	const page = byKey[root] as
		| { type?: unknown; children?: unknown }
		| undefined;
	if (page?.type !== "Page" || !Array.isArray(page.children)) return [];
	return page.children.flatMap((key) => {
		if (typeof key !== "string") return [];
		const parsed = pageElementSchema.safeParse(byKey[key]);
		return parsed.success && parsed.data.type !== "Page"
			? [[key, parsed.data] as [string, Block]]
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

/** Every card ID the page lists: its decks' and its drills'. */
export function pageCards(document: unknown): number[] {
	return pageCardsOf(orderedBlocks(document));
}

export function pageCardsOf(blocks: [string, Block][]): number[] {
	return blocks.flatMap(([, block]) =>
		block.type === "Deck"
			? block.props.cards
			: block.type === "Drill"
				? (block.props.cards ?? [])
				: [],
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

/** The dataset IDs a page's drills and exercise checks name. */
export function blockDatasets(blocks: [string, Block][]): number[] {
	return blocks.flatMap(([, b]) => {
		if (b.type === "Drill") return [b.props.dataset];
		if (b.type !== "Check") return [];
		const props = b.props;
		return props.kind === "sql" || props.kind === "shell"
			? [props.dataset]
			: [];
	});
}
