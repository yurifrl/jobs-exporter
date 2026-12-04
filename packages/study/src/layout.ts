// The home layout and the stars (study home). See sections 4 and 5 of
// docs/designs/study-home.md. The component ids repeat the contract's
// `HOME_COMPONENTS`, because packages never import each other;
// `apps/api/src/study-lists.test.ts` is where such lists are kept equal.

import { notInArray, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { StudyNotFound } from "./refusal.ts";
import { studyHomeLayout, studyStars } from "./tables.ts";

/** The home's components, in the default order: the contract's `HOME_COMPONENTS`. */
export const HOME_COMPONENTS = [
	"highlight",
	"upNext",
	"new",
	"hot",
	"starred",
	"byKind",
	"readiness",
	"history",
] as const;
export type HomeComponentId = (typeof HOME_COMPONENTS)[number];

export type HomeLayout = {
	components: { id: HomeComponentId; on: boolean; pinned: boolean }[];
};

export const DEFAULT_LAYOUT: HomeLayout = {
	components: HOME_COMPONENTS.map((id) => ({ id, on: true, pinned: false })),
};

const isComponent = (id: unknown): id is HomeComponentId =>
	typeof id === "string" && (HOME_COMPONENTS as readonly string[]).includes(id);

/**
 * Any value (a stored layout from an older list of ids, garbage) as a layout:
 * unknown ids and duplicates dropped (the first wins), missing ids appended
 * in default order (on, not pinned), pinned ones moved first.
 */
export function normalizeLayout(raw: unknown): HomeLayout {
	const items =
		typeof raw === "object" &&
		raw !== null &&
		Array.isArray((raw as { components?: unknown }).components)
			? ((raw as { components: unknown[] }).components as unknown[])
			: [];
	const seen = new Set<string>();
	const kept: HomeLayout["components"] = [];
	for (const item of items) {
		if (typeof item !== "object" || item === null) continue;
		const { id, on, pinned } = item as Record<string, unknown>;
		if (!isComponent(id) || seen.has(id)) continue;
		seen.add(id);
		kept.push({
			id,
			on: typeof on === "boolean" ? on : true,
			pinned: typeof pinned === "boolean" ? pinned : false,
		});
	}
	for (const id of HOME_COMPONENTS) {
		if (!seen.has(id)) kept.push({ id, on: true, pinned: false });
	}
	return {
		components: [
			...kept.filter((c) => c.pinned),
			...kept.filter((c) => !c.pinned),
		],
	};
}

/** The saved layout, normalised, or the default when none is saved. */
export async function getLayout(db: Db): Promise<HomeLayout> {
	const [row] = await db.select().from(studyHomeLayout).limit(1);
	return row ? normalizeLayout(row.layout) : DEFAULT_LAYOUT;
}

/** Normalises and saves the layout (the one row), and returns what was saved. */
export async function setLayout(
	db: Db,
	input: { components: { id: string; on: boolean; pinned?: boolean }[] },
): Promise<HomeLayout> {
	const layout = normalizeLayout(input);
	await db
		.insert(studyHomeLayout)
		.values({ id: 1, layout })
		.onConflictDoUpdate({
			target: studyHomeLayout.id,
			set: { layout, updatedAt: sql`now()` },
		});
	return layout;
}

/** The starred entry ids and when each was starred. */
export async function listStars(db: Db): Promise<Map<string, Date>> {
	const rows = await db.select().from(studyStars);
	return new Map(rows.map((r) => [r.entryId, r.createdAt]));
}

/**
 * Stars or unstars an entry. `entryIds` are the current entries' ids: an id
 * outside it cannot be starred (`StudyNotFound`), unstarring always works,
 * and stars of entries that no longer exist are deleted by every call.
 */
export async function star(
	db: Db,
	input: { entryId: string; starred: boolean },
	entryIds: ReadonlySet<string>,
): Promise<{ entryId: string; starred: boolean }> {
	if (input.starred && !entryIds.has(input.entryId)) {
		throw new StudyNotFound(`no entry ${input.entryId}`);
	}
	const live = [...entryIds];
	await db.transaction(async (tx) => {
		await tx
			.delete(studyStars)
			.where(
				live.length > 0 ? notInArray(studyStars.entryId, live) : sql`true`,
			);
		if (input.starred) {
			await tx
				.insert(studyStars)
				.values({ entryId: input.entryId })
				.onConflictDoNothing();
		} else {
			await tx
				.delete(studyStars)
				.where(sql`${studyStars.entryId} = ${input.entryId}`);
		}
	});
	return { entryId: input.entryId, starred: input.starred };
}
