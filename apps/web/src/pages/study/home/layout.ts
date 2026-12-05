// The home's layout as pure functions: every change returns the whole new
// list, which the page sends to `study.setHomeLayout`. Pinned components stay
// first in their relative order, as the server normalises them.

import type { HomeComponentId, HomeLayout } from "@exporter/contract";

export type Slot = HomeLayout["components"][number];

export const COMPONENT_NAME: Record<HomeComponentId, string> = {
	highlight: "Highlight",
	upNext: "Continue and up next",
	new: "New",
	hot: "Hot",
	topics: "Topics",
	starred: "Starred",
	byKind: "By kind",
	readiness: "Readiness by application",
	history: "Last 14 days",
};

export const COMPONENT_REASON: Record<HomeComponentId, string> = {
	highlight: "The one thing worth the most right now.",
	upNext: "What you left half done, what is due, and what you have not tried.",
	new: "Added or changed on the latest update day.",
	hot: "Ranked by how many applications ask for the topic and how weak you are in it.",
	topics: "Every topic with its mastery, the ones to study first at the top.",
	starred: "What you starred, kept here until you unstar it.",
	byKind: "Everything the update runs have written, by what it is.",
	readiness: "The weakest topic under each of your applications.",
	history: "Minutes studied each day.",
};

/** Pinned first, each group keeping its order. */
export function normalise(slots: readonly Slot[]): Slot[] {
	return [...slots.filter((s) => s.pinned), ...slots.filter((s) => !s.pinned)];
}

export function togglePin(slots: readonly Slot[], id: HomeComponentId): Slot[] {
	return normalise(
		slots.map((s) => (s.id === id ? { ...s, pinned: !s.pinned } : s)),
	);
}

export function setOn(
	slots: readonly Slot[],
	id: HomeComponentId,
	on: boolean,
): Slot[] {
	return slots.map((s) => (s.id === id ? { ...s, on } : s));
}

export function showAll(slots: readonly Slot[]): Slot[] {
	return slots.map((s) => ({ ...s, on: true }));
}

/**
 * The index a component would swap with: the next one in that direction, of
 * the same pin group (skipping hidden ones when `visibleOnly`); -1 for none.
 */
function neighbour(
	slots: readonly Slot[],
	id: HomeComponentId,
	dir: -1 | 1,
	visibleOnly: boolean,
): number {
	const i = slots.findIndex((s) => s.id === id);
	const self = slots[i];
	if (!self) return -1;
	for (let j = i + dir; j >= 0 && j < slots.length; j += dir) {
		const other = slots[j] as Slot;
		if (visibleOnly && !other.on) continue;
		return other.pinned === self.pinned ? j : -1;
	}
	return -1;
}

export function canMove(
	slots: readonly Slot[],
	id: HomeComponentId,
	dir: -1 | 1,
	visibleOnly: boolean,
): boolean {
	return neighbour(slots, id, dir, visibleOnly) !== -1;
}

/** Swaps with the neighbour; the menu moves among the visible ones, the sheet among all. */
export function move(
	slots: readonly Slot[],
	id: HomeComponentId,
	dir: -1 | 1,
	visibleOnly: boolean,
): Slot[] {
	const j = neighbour(slots, id, dir, visibleOnly);
	if (j === -1) return [...slots];
	const next = [...slots];
	const i = slots.findIndex((s) => s.id === id);
	[next[i], next[j]] = [next[j] as Slot, next[i] as Slot];
	return next;
}
