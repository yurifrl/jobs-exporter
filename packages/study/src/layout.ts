// The home layout and the stars (study home). See sections 4 and 5 of
// docs/designs/study-home.md. The component ids repeat the contract's
// `HOME_COMPONENTS`, because packages never import each other;
// `apps/api/src/study-lists.test.ts` is where such lists are kept equal.

import { problem } from "@exporter/blocks";
import { count, eq, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import { studyHomeLayout, studyStars } from "./tables.ts";

/** The home's components, in the default order: the contract's `HOME_COMPONENTS`. */
export const HOME_COMPONENTS = [
	"highlight",
	"upNext",
	"new",
	"hot",
	"topics",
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
 * unknown ids and duplicates dropped (the first wins), a missing id (on, not
 * pinned) placed right after the one before it in the default order when
 * that one was given, else at the end in default order, so a layout saved
 * before Topics existed gains it after Hot; pinned ones moved first.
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
	HOME_COMPONENTS.forEach((id, i) => {
		if (seen.has(id)) return;
		const before = HOME_COMPONENTS[i - 1];
		const after =
			before && seen.has(before) ? kept.findIndex((c) => c.id === before) : -1;
		kept.splice(after === -1 ? kept.length : after + 1, 0, {
			id,
			on: true,
			pinned: false,
		});
	});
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

/** At most this many stars are kept; a new one beyond it is refused `star_cap`. */
export const STARS_MAX = 2000;

/**
 * Stars or unstars an entry. `entryIds` are the current entries' ids: an id
 * outside it cannot be starred (`StudyNotFound`), and unstarring always
 * works. Nothing else is deleted: a star whose entry is missing now (a page
 * broken for a while, a block removed) is ignored by reads and comes back
 * when its entry does. A new star beyond `STARS_MAX` is refused `star_cap`.
 */
export async function star(
	db: Db,
	input: { entryId: string; starred: boolean },
	entryIds: ReadonlySet<string>,
): Promise<{ entryId: string; starred: boolean }> {
	if (!input.starred) {
		await db.delete(studyStars).where(eq(studyStars.entryId, input.entryId));
		return { entryId: input.entryId, starred: false };
	}
	if (!entryIds.has(input.entryId)) {
		throw new StudyNotFound(`no entry ${input.entryId}`);
	}
	await db.transaction(async (tx) => {
		// One writer at a time, so two calls cannot both take the last place.
		await tx.execute(sql`lock table ${studyStars} in share row exclusive mode`);
		const [had] = await tx
			.select({ id: studyStars.entryId })
			.from(studyStars)
			.where(eq(studyStars.entryId, input.entryId));
		if (had) return;
		const [row] = await tx.select({ n: count() }).from(studyStars);
		if ((row?.n ?? 0) >= STARS_MAX)
			throw new StudyRefusal("star_cap", [
				problem(
					"star_cap",
					"/entryId",
					`${STARS_MAX} entries are starred already; unstar some before starring another`,
				),
			]);
		await tx
			.insert(studyStars)
			.values({ entryId: input.entryId })
			.onConflictDoNothing();
	});
	return { entryId: input.entryId, starred: true };
}
