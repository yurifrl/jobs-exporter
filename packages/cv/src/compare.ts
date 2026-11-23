// What changed between two lists of entries. Pure: no database. See "What
// kind of change" and "Comparing" in docs/designs/submission-manager-sm7.md.
//
// Entries are matched by `entryKey`; when the two lists share no key at all
// (two versions made apart) by the pool item. A change is computed, never
// stored.

import { CONTENT_FIELDS, type Content } from "./pool.ts";
import { KINDS } from "./tables.ts";
import type { VersionItem } from "./versions.ts";

export type Change =
	| "added"
	| "removed"
	| "reworded"
	| "moved"
	| "fromPool"
	| "editKept"
	/** The entry is archived here and was shown there. */
	| "archived"
	/** The entry is shown here and was archived there. */
	| "shown";

/** The other side's entry: what it showed, where it stood, and the pool's text. */
export type Before = Content & {
	position: number;
	/** Whether the other side's entry was archived. */
	archived: boolean;
	/** The `entryKey` of the entry's parent; null for a top-level entry. */
	parentKey: number | null;
	/** What the pool said on the other side. */
	base: Content;
};

export type Compared = {
	/** The entry; for one only in the other side, that side's entry. */
	item: VersionItem;
	change: Change | null;
	/** The other side's entry; null for an added one. */
	before: Before | null;
};

export type ChangeCounts = Record<Change, number>;

const emptyCounts = (): ChangeCounts => ({
	added: 0,
	removed: 0,
	reworded: 0,
	moved: 0,
	fromPool: 0,
	editKept: 0,
	archived: 0,
	shown: 0,
});

/**
 * `review` compares an entry with the revision pending changes are measured
 * against and knows four changes. `compare` compares any two revisions and
 * knows all six.
 */
export type Mode = "review" | "compare";

const parentKeyOf = (item: VersionItem, byId: Map<number, VersionItem>) =>
	item.parentId === null ? null : (byId.get(item.parentId)?.entryKey ?? null);

function beforeOf(item: VersionItem, byId: Map<number, VersionItem>): Before {
	return {
		title: item.title,
		text: item.text,
		link: item.link,
		period: item.period,
		weight: item.weight,
		position: item.position,
		archived: item.archived,
		parentKey: parentKeyOf(item, byId),
		base: item.base,
	};
}

/**
 * How the entries of the two sides find each other: by entry key first, then
 * what is left on both sides by pool item. Every entry gets an id; two that
 * are a pair share it.
 */
function pairUp(shown: VersionItem[], other: VersionItem[]) {
	const ids = new Map<VersionItem, string>();
	const mates = new Map<VersionItem, VersionItem>();
	const taken = new Set<VersionItem>();
	const pair = (a: VersionItem, b: VersionItem) => {
		const id = `p${mates.size}`;
		ids.set(a, id);
		ids.set(b, id);
		mates.set(a, b);
		taken.add(b);
	};
	const byKey = new Map(other.map((item) => [item.entryKey, item]));
	for (const item of shown) {
		const mate = byKey.get(item.entryKey);
		if (mate && !taken.has(mate)) pair(item, mate);
	}
	for (const item of shown) {
		if (mates.has(item) || item.itemId === null) continue;
		const mate = other.find((o) => !taken.has(o) && o.itemId === item.itemId);
		if (mate) pair(item, mate);
	}
	for (const item of shown) if (!ids.has(item)) ids.set(item, `s${item.id}`);
	for (const item of other) if (!ids.has(item)) ids.set(item, `o${item.id}`);
	return { ids, mates, idOf: (item: VersionItem) => ids.get(item) as string };
}

/**
 * The entries of `shown` that have a match in `other`, found the way
 * `compareItems` finds them: by entry key, then by pool item. Maps each
 * matched entry to its mate.
 */
export function matchItems(
	shown: VersionItem[],
	other: VersionItem[],
): Map<VersionItem, VersionItem> {
	return pairUp(shown, other).mates;
}

/**
 * The place of each entry among the entries both sides have: its group (kind
 * and parent) and its index there. Skills are in order of weight, then
 * position.
 */
function places(
	items: VersionItem[],
	common: ReadonlySet<string>,
	idOf: (item: VersionItem) => string,
) {
	const byId = new Map(items.map((item) => [item.id, item]));
	const groups = new Map<string, VersionItem[]>();
	for (const item of items) {
		const id = idOf(item);
		if (!common.has(id)) continue;
		const parent = item.parentId === null ? null : byId.get(item.parentId);
		const group = `${item.kind}/${parent ? idOf(parent) : "top"}`;
		groups.set(group, [...(groups.get(group) ?? []), item]);
	}
	const found = new Map<string, { group: string; index: number }>();
	for (const [group, members] of groups) {
		members
			.sort((a, b) =>
				a.kind === "skill"
					? (b.weight ?? 0) - (a.weight ?? 0) ||
						a.position - b.position ||
						a.id - b.id
					: a.position - b.position || a.id - b.id,
			)
			.forEach((item, index) => {
				found.set(idOf(item), { group, index });
			});
	}
	return found;
}

/**
 * Compares the entries of one side (`shown`) with the other. Every entry of
 * `shown` comes back with its change, in its order; in `compare` mode the
 * entries only the other side has come back too, as `removed`, placed after
 * the sibling they followed there.
 */
export function compareItems(
	shown: VersionItem[],
	other: VersionItem[],
	mode: Mode,
): { entries: Compared[]; counts: ChangeCounts } {
	const { idOf, mates } = pairUp(shown, other);
	const shownById = new Map(shown.map((item) => [item.id, item]));
	const otherById = new Map(other.map((item) => [item.id, item]));
	const common = new Set([...mates.keys()].map((item) => idOf(item)));
	const shownPlaces = places(shown, common, idOf);
	const otherPlaces = places(other, common, idOf);

	const counts = emptyCounts();
	const entries: Compared[] = shown.map((item) => {
		const id = idOf(item);
		const mate = mates.get(item);
		const before = mate ? beforeOf(mate, otherById) : null;
		let change: Change | null = null;
		if (item.removed) {
			change = "removed";
		} else if (!mate) {
			change = "added";
		} else {
			// A blank text and none are the same.
			const same = (a: string | number | null, b: string | number | null) =>
				a === b || ((a === null || a === "") && (b === null || b === ""));
			const differing = CONTENT_FIELDS.filter(
				(field) => !same(item[field], mate[field]),
			);
			const edited = differing.some(
				(field) =>
					mode === "review" ||
					item.overridden.includes(field) ||
					mate.overridden.includes(field),
			);
			const here = shownPlaces.get(id);
			const there = otherPlaces.get(id);
			const moved =
				here !== undefined &&
				there !== undefined &&
				(here.group !== there.group || here.index !== there.index);
			if (mode === "compare" && item.baseChanged) change = "editKept";
			else if (edited) change = "reworded";
			else if (differing.length > 0) change = "fromPool";
			else if (moved) change = "moved";
			// The setting alone: an entry whose text also differs says that first,
			// and the card reads the setting from `before.archived`.
			else if (item.archived !== mate.archived) {
				change = item.archived ? "archived" : "shown";
			}
		}
		if (change !== null) counts[change] += 1;
		return { item, change, before };
	});
	if (mode === "review") return { entries, counts };

	// The entries only the other side has, each after the sibling it followed
	// there. A row knows its own id and its parent's, in the matching's terms.
	type Row = { entry: Compared; id: string; parent: string | null };
	const rows: Row[] = entries.map((entry) => ({
		entry,
		id: idOf(entry.item),
		parent: (() => {
			const parent =
				entry.item.parentId === null
					? undefined
					: shownById.get(entry.item.parentId);
			return parent ? idOf(parent) : null;
		})(),
	}));
	const find = (id: string | null) =>
		id === null ? -1 : rows.findIndex((row) => row.id === id);
	/** One past the entry at `index` and the entries under it. */
	const afterSubtree = (index: number) => {
		let end = index + 1;
		const { id } = rows[index] as Row;
		while (rows[end]?.parent === id) end += 1;
		return end;
	};
	for (const item of other) {
		const id = idOf(item);
		if (item.removed || common.has(id)) continue;
		const parentItem =
			item.parentId === null ? undefined : otherById.get(item.parentId);
		const parent = parentItem ? idOf(parentItem) : null;
		const siblings = other.filter(
			(o) => o.kind === item.kind && o.parentId === item.parentId,
		);
		const previous = siblings
			.slice(0, siblings.indexOf(item))
			.reverse()
			.map((o) => find(idOf(o)))
			.find((index) => index >= 0);
		let at: number;
		if (previous !== undefined) {
			at = afterSubtree(previous);
		} else if (find(parent) >= 0) {
			at = find(parent) + 1;
		} else {
			const sameKind = rows.findIndex(
				(row) => row.entry.item.kind === item.kind && row.parent === null,
			);
			if (sameKind >= 0 && parent === null) {
				at = sameKind;
			} else {
				const earlier = rows.findLastIndex(
					(row) =>
						KINDS.indexOf(row.entry.item.kind) < KINDS.indexOf(item.kind) &&
						row.parent === null,
				);
				at = earlier >= 0 ? afterSubtree(earlier) : 0;
			}
		}
		rows.splice(at, 0, {
			entry: { item, change: "removed", before: beforeOf(item, otherById) },
			id,
			parent,
		});
		counts.removed += 1;
	}
	return { entries: rows.map((row) => row.entry), counts };
}
