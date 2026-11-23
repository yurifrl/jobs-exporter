// Database functions for CV versions and their revisions. See "Rules" in
// docs/designs/submission-manager-sm3.md.
//
// A version is a list of revisions. Edits change the newest revision in
// place, unless it is frozen: then the edit first copies it into a new
// revision (copy on write). Only `refreshVersion` and that copy create
// revisions. A missing row gives `null` or `false`; a bad input throws one of
// the errors in `pool.ts`. Functions that write take the clock; none reads it.
// Nothing here reads another package's tables.

import { and, asc, desc, eq, max, sql } from "drizzle-orm";
import {
	CONTENT_FIELDS,
	type Content,
	type ContentField,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	checkContent,
	type Db,
	type PoolItem,
} from "./pool.ts";
import {
	cvItems,
	cvRevisionItems,
	cvRevisions,
	cvVersions,
	KINDS,
	type Kind,
	MAX_WEIGHT,
	MIN_WEIGHT,
} from "./tables.ts";

type RevisionRow = typeof cvRevisions.$inferSelect;
type RevisionItemRow = typeof cvRevisionItems.$inferSelect;
type RevisionItemInsert = typeof cvRevisionItems.$inferInsert;

/** An item of a revision, with the values it shows. */
export type VersionItem = {
	id: number;
	/** The pool item; null for one that exists only in this version. */
	itemId: number | null;
	parentId: number | null;
	kind: Kind;
	position: number;
	/** Effective: the override when there is one, else the base. */
	title: string | null;
	text: string | null;
	link: string | null;
	period: string | null;
	weight: number | null;
	/** The fields Yuri edited. */
	overridden: ContentField[];
	/** What the pool said when the revision was made or last updated. */
	base: Content;
	/** The pool's text changed under an edit and the edit was not looked at. */
	baseChanged: boolean;
};

export type RevisionInfo = {
	id: number;
	number: number;
	frozen: boolean;
	frozenAt: Date | null;
	note: string | null;
	skillsTitle: string;
	skillsMinWeight: number;
	projectsTitle: string;
	experienceTitle: string;
	createdAt: Date;
};

export type StoredVersion = {
	id: number;
	name: string;
	submissionId: number | null;
	createdAt: Date;
	updatedAt: Date;
	/** The revision `items` belongs to. */
	revision: RevisionInfo;
	/** Every revision, oldest first. */
	revisions: {
		id: number;
		number: number;
		frozen: boolean;
		note: string | null;
		createdAt: Date;
	}[];
	/** In CV order: by kind, position, with bullets after their parent. */
	items: VersionItem[];
};

export type VersionSummary = {
	id: number;
	name: string;
	submissionId: number | null;
	revisionNumber: number;
	frozen: boolean;
	itemCount: number;
	updatedAt: Date;
};

const effective = (override: unknown, base: unknown) => override ?? base;

function toItem(row: RevisionItemRow): VersionItem {
	const overrides = {
		title: row.overrideTitle,
		text: row.overrideText,
		link: row.overrideLink,
		period: row.overridePeriod,
		weight: row.overrideWeight,
	};
	const base: Content = {
		title: row.baseTitle,
		text: row.baseText,
		link: row.baseLink,
		period: row.basePeriod,
		weight: row.baseWeight,
	};
	return {
		id: row.id,
		itemId: row.itemId,
		parentId: row.parentId,
		kind: row.kind,
		position: row.position,
		title: (effective(overrides.title, base.title) as string | null) ?? null,
		text: (effective(overrides.text, base.text) as string | null) ?? null,
		link: (effective(overrides.link, base.link) as string | null) ?? null,
		period: (effective(overrides.period, base.period) as string | null) ?? null,
		weight: (effective(overrides.weight, base.weight) as number | null) ?? null,
		overridden: CONTENT_FIELDS.filter((field) => overrides[field] !== null),
		base,
		baseChanged: row.baseChanged,
	};
}

/** By kind, then position, then ID; a bullet after its parent. */
function inCvOrder(rows: RevisionItemRow[]): RevisionItemRow[] {
	const byPosition = (a: RevisionItemRow, b: RevisionItemRow) =>
		a.position - b.position || a.id - b.id;
	const top = rows
		.filter((row) => row.parentId === null)
		.sort(
			(a, b) =>
				KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || byPosition(a, b),
		);
	return top.flatMap((row) => [
		row,
		...rows.filter((child) => child.parentId === row.id).sort(byPosition),
	]);
}

function toRevision(row: RevisionRow): RevisionInfo {
	return {
		id: row.id,
		number: row.number,
		frozen: row.frozenAt !== null,
		frozenAt: row.frozenAt,
		note: row.note,
		skillsTitle: row.skillsTitle,
		skillsMinWeight: row.skillsMinWeight,
		projectsTitle: row.projectsTitle,
		experienceTitle: row.experienceTitle,
		createdAt: row.createdAt,
	};
}

/**
 * A version with one of its revisions: the newest, or the one with this
 * number. Null when the version or the revision is missing.
 */
export async function getVersion(
	db: Db,
	id: number,
	revisionNumber?: number,
): Promise<StoredVersion | null> {
	const [version] = await db
		.select()
		.from(cvVersions)
		.where(eq(cvVersions.id, id));
	if (!version) return null;
	const revisions = await db
		.select()
		.from(cvRevisions)
		.where(eq(cvRevisions.versionId, id))
		.orderBy(asc(cvRevisions.number));
	const revision =
		revisionNumber === undefined
			? revisions.at(-1)
			: revisions.find((r) => r.number === revisionNumber);
	if (!revision) return null;
	const rows = await db
		.select()
		.from(cvRevisionItems)
		.where(eq(cvRevisionItems.revisionId, revision.id));
	return {
		id: version.id,
		name: version.name,
		submissionId: version.submissionId,
		createdAt: version.createdAt,
		updatedAt: version.updatedAt,
		revision: toRevision(revision),
		revisions: revisions.map((r) => ({
			id: r.id,
			number: r.number,
			frozen: r.frozenAt !== null,
			note: r.note,
			createdAt: r.createdAt,
		})),
		items: inCvOrder(rows).map(toItem),
	};
}

/** Newest revision first by the version's last change. */
export async function listVersions(db: Db): Promise<VersionSummary[]> {
	const versions = await db
		.select()
		.from(cvVersions)
		.orderBy(desc(cvVersions.updatedAt), desc(cvVersions.id));
	if (versions.length === 0) return [];
	const revisions = await db
		.select()
		.from(cvRevisions)
		.orderBy(asc(cvRevisions.number));
	const counts = await db
		.select({
			revisionId: cvRevisionItems.revisionId,
			count: sql<number>`count(*)::int`,
		})
		.from(cvRevisionItems)
		.groupBy(cvRevisionItems.revisionId);
	return versions.flatMap((version) => {
		const newest = revisions.findLast((r) => r.versionId === version.id);
		if (!newest) return [];
		return [
			{
				id: version.id,
				name: version.name,
				submissionId: version.submissionId,
				revisionNumber: newest.number,
				frozen: newest.frozenAt !== null,
				itemCount: counts.find((c) => c.revisionId === newest.id)?.count ?? 0,
				updatedAt: version.updatedAt,
			},
		];
	});
}

/** The version a revision belongs to, for a submission that points at it. */
export async function versionOfRevision(
	db: Db,
	revisionId: number,
): Promise<{ versionId: number; name: string; number: number } | null> {
	const [row] = await db
		.select({
			versionId: cvVersions.id,
			name: cvVersions.name,
			number: cvRevisions.number,
		})
		.from(cvRevisions)
		.innerJoin(cvVersions, eq(cvVersions.id, cvRevisions.versionId))
		.where(eq(cvRevisions.id, revisionId));
	return row ?? null;
}

/** The IDs of every revision of a version. */
export async function revisionIds(
	db: Db,
	versionId: number,
): Promise<number[]> {
	const rows = await db
		.select({ id: cvRevisions.id })
		.from(cvRevisions)
		.where(eq(cvRevisions.versionId, versionId));
	return rows.map((row) => row.id);
}

// Writing ----------------------------------------------------------------

async function newestRevision(db: Db, versionId: number) {
	const [revision] = await db
		.select()
		.from(cvRevisions)
		.where(eq(cvRevisions.versionId, versionId))
		.orderBy(desc(cvRevisions.number))
		.limit(1);
	if (!revision) throw new Error(`Version ${versionId} has no revision.`);
	return revision;
}

async function touch(db: Db, versionId: number, now: Date) {
	await db
		.update(cvVersions)
		.set({ updatedAt: now })
		.where(eq(cvVersions.id, versionId));
}

async function insertRevision(
	db: Db,
	versionId: number,
	number: number,
	note: string,
	now: Date,
	from?: RevisionRow,
): Promise<RevisionRow> {
	const [created] = await db
		.insert(cvRevisions)
		.values({
			versionId,
			number,
			note,
			createdAt: now,
			...(from === undefined
				? {}
				: {
						skillsTitle: from.skillsTitle,
						skillsMinWeight: from.skillsMinWeight,
						projectsTitle: from.projectsTitle,
						experienceTitle: from.experienceTitle,
					}),
		})
		.returning();
	if (!created) throw new Error("The CV revision was not stored.");
	return created;
}

/**
 * Copies the items of one revision into another, parents first. `rewrite`
 * may change the values of a row. Returns the new ID of each old one.
 */
async function copyItems(
	db: Db,
	fromRevisionId: number,
	toRevisionId: number,
	rewrite?: (row: RevisionItemRow) => Partial<RevisionItemInsert>,
): Promise<Map<number, number>> {
	const rows = await db
		.select()
		.from(cvRevisionItems)
		.where(eq(cvRevisionItems.revisionId, fromRevisionId))
		.orderBy(asc(cvRevisionItems.id));
	const ids = new Map<number, number>();
	const ordered = [
		...rows.filter((row) => row.parentId === null),
		...rows.filter((row) => row.parentId !== null),
	];
	for (const row of ordered) {
		const { id, revisionId: _revision, parentId, ...rest } = row;
		const parent = parentId === null ? null : ids.get(parentId);
		if (parent === undefined) {
			throw new Error(`Revision item ${id} has no parent in its revision.`);
		}
		const [created] = await db
			.insert(cvRevisionItems)
			.values({
				...rest,
				...rewrite?.(row),
				revisionId: toRevisionId,
				parentId: parent,
			})
			.returning({ id: cvRevisionItems.id });
		if (!created) throw new Error("The CV revision item was not stored.");
		ids.set(id, created.id);
	}
	return ids;
}

/**
 * The revision an edit applies to: the newest, or when it is frozen a copy
 * of it. `ids` maps the item IDs the caller saw (the frozen revision's) to
 * the copy's; it is null when no copy was made.
 */
async function editableRevision(
	db: Db,
	versionId: number,
	now: Date,
): Promise<{ revision: RevisionRow; ids: Map<number, number> | null }> {
	const newest = await newestRevision(db, versionId);
	if (newest.frozenAt === null) return { revision: newest, ids: null };
	const revision = await insertRevision(
		db,
		versionId,
		newest.number + 1,
		`copy of revision ${newest.number} before edit`,
		now,
		newest,
	);
	return { revision, ids: await copyItems(db, newest.id, revision.id) };
}

/** Blank text is no text; the rest is trimmed. */
const trimmed = (value: string | null | undefined) =>
	typeof value === "string" ? value.trim() : value;

const blankToNull = (value: string | null | undefined) =>
	value === undefined
		? undefined
		: value === null || value.trim() === ""
			? null
			: value.trim();

async function lastPosition(
	db: Db,
	revisionId: number,
	kind: Kind,
	parentId: number | null,
): Promise<number> {
	const [last] = await db
		.select({ last: max(cvRevisionItems.position) })
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.revisionId, revisionId),
				eq(cvRevisionItems.kind, kind),
				parentId === null
					? sql`${cvRevisionItems.parentId} is null`
					: eq(cvRevisionItems.parentId, parentId),
			),
		);
	return last?.last ?? -1;
}

/**
 * Adds a pool item to a revision, with its parent when it is a bullet, and
 * returns the row. An item already in the revision is returned as it is.
 */
async function addPoolItem(
	db: Db,
	revisionId: number,
	item: PoolItem,
	pool: Map<number, PoolItem>,
	position?: number,
): Promise<{ id: number; created: boolean }> {
	const [existing] = await db
		.select({ id: cvRevisionItems.id })
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.revisionId, revisionId),
				eq(cvRevisionItems.itemId, item.id),
			),
		);
	if (existing) return { id: existing.id, created: false };

	let parentRow: number | null = null;
	if (item.parentId !== null) {
		const parent = pool.get(item.parentId);
		if (!parent) throw new CvNotFoundError(`No CV item ${item.parentId}.`);
		parentRow = (await addPoolItem(db, revisionId, parent, pool)).id;
	}
	const [created] = await db
		.insert(cvRevisionItems)
		.values({
			revisionId,
			itemId: item.id,
			parentId: parentRow,
			kind: item.kind,
			position:
				position ??
				(await lastPosition(db, revisionId, item.kind, parentRow)) + 1,
			baseTitle: item.title,
			baseText: item.text,
			baseLink: item.link,
			basePeriod: item.period,
			baseWeight: item.weight,
		})
		.returning({ id: cvRevisionItems.id });
	if (!created) throw new Error("The CV revision item was not stored.");
	return { id: created.id, created: true };
}

async function loadPool(db: Db): Promise<Map<number, PoolItem>> {
	const items = await db.select().from(cvItems);
	return new Map(items.map((item) => [item.id, item]));
}

export type CreateVersionInput = {
	/** Trimmed, not blank, not used by another version. */
	name: string;
	/** Pool items to pick, in this order. */
	itemIds?: number[];
	/** Also pick the bullets of a picked experience or project. Default true. */
	withBullets?: boolean;
	/** Copy the newest revision of this version instead of picking. */
	fromVersionId?: number;
	submissionId?: number | null;
};

async function checkName(db: Db, name: string, exceptId?: number) {
	if (name === "") throw new CvInputError("The name must not be blank.");
	const [taken] = await db
		.select({ id: cvVersions.id })
		.from(cvVersions)
		.where(eq(cvVersions.name, name));
	if (taken && taken.id !== exceptId) {
		throw new CvConflictError(`A CV version is already named "${name}".`);
	}
}

/**
 * Creates a version with its first revision, not frozen: by picking pool
 * items (a bullet's parent comes with it), or as a copy of another version's
 * newest revision, bases and overrides included.
 */
export async function createVersion(
	db: Db,
	input: CreateVersionInput,
	now: Date,
): Promise<StoredVersion> {
	const name = input.name.trim();
	if (input.itemIds !== undefined && input.fromVersionId !== undefined) {
		throw new CvInputError("Give itemIds or fromVersionId, not both.");
	}
	return db.transaction(async (tx) => {
		await checkName(tx, name);
		let source: RevisionRow | undefined;
		let note = "created";
		if (input.fromVersionId !== undefined) {
			const [from] = await tx
				.select()
				.from(cvVersions)
				.where(eq(cvVersions.id, input.fromVersionId));
			if (!from) {
				throw new CvNotFoundError(`No CV version ${input.fromVersionId}.`);
			}
			source = await newestRevision(tx, from.id);
			note = `copy of "${from.name}" revision ${source.number}`;
		}
		const pool = await loadPool(tx);
		const ids = [...new Set(input.itemIds ?? [])];
		for (const id of ids) {
			if (!pool.has(id)) throw new CvNotFoundError(`No CV item ${id}.`);
		}

		const [version] = await tx
			.insert(cvVersions)
			.values({
				name,
				submissionId: input.submissionId ?? null,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		if (!version) throw new Error("The CV version was not stored.");
		const revision = await insertRevision(tx, version.id, 1, note, now, source);

		if (source) {
			await copyItems(tx, source.id, revision.id);
		} else {
			for (const id of ids) {
				const item = pool.get(id) as PoolItem;
				await addPoolItem(tx, revision.id, item, pool);
				if (
					(input.withBullets ?? true) &&
					(item.kind === "experience" || item.kind === "project")
				) {
					const bullets = [...pool.values()]
						.filter((b) => b.parentId === item.id && !b.archived)
						.sort((a, b) => a.position - b.position || a.id - b.id);
					for (const bullet of bullets) {
						await addPoolItem(tx, revision.id, bullet, pool);
					}
				}
			}
		}
		const created = await getVersion(tx, version.id);
		if (!created) throw new Error("The CV version was not stored.");
		return created;
	});
}

/** One entry of `setVersionItems`. Exactly one of `id`, `itemId`, `kind`. */
export type VersionItemInput = {
	/** A revision item to change. */
	id?: number;
	/** A pool item to add. */
	itemId?: number;
	/** The kind of an item that exists only in this version. */
	kind?: Kind;
	/** For such a bullet: the revision item (an experience or a project). */
	parentId?: number;
	position?: number;
	title?: string | null;
	text?: string | null;
	link?: string | null;
	period?: string | null;
	weight?: number | null;
};

const PARENT_KINDS: readonly Kind[] = ["experience", "project"];

/** Changes the content fields of a row: overrides, or the base of a row with no pool item. */
async function editRow(
	db: Db,
	revisionId: number,
	rowId: number,
	input: VersionItemInput,
	where: string,
) {
	const [row] = await db
		.select()
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.id, rowId),
				eq(cvRevisionItems.revisionId, revisionId),
			),
		);
	if (!row) {
		throw new CvNotFoundError(
			`${where}: no item ${rowId} in the newest revision.`,
		);
	}
	const alone = row.itemId === null;
	const set: Partial<RevisionItemInsert> = {};
	let touched = false;
	for (const field of CONTENT_FIELDS) {
		const given = input[field];
		if (given === undefined) continue;
		touched = true;
		const value =
			field === "weight"
				? (given as number | null)
				: alone
					? blankToNull(given as string | null)
					: trimmed(given as string | null);
		const column = `${alone ? "base" : "override"}${field[0]?.toUpperCase()}${field.slice(1)}`;
		Object.assign(set, { [column]: value });
	}
	if (input.position !== undefined) set.position = input.position;
	if (touched) set.baseChanged = false;
	const after = toItem({ ...row, ...set });
	checkContent(
		row.kind,
		{
			title: after.title,
			text: after.text,
			link: after.link,
			period: after.period,
			weight: after.weight,
		},
		where,
	);
	if (Object.keys(set).length > 0) {
		await db
			.update(cvRevisionItems)
			.set(set)
			.where(eq(cvRevisionItems.id, rowId));
	}
}

/**
 * Adds, changes and edits items of a version's newest revision (a copy of it
 * when frozen), in one transaction. Item IDs are those of the newest revision
 * as the caller read it. Returns the version, or null when it is missing.
 */
export async function setVersionItems(
	db: Db,
	versionId: number,
	items: readonly VersionItemInput[],
	now: Date,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const { revision, ids } = await editableRevision(tx, versionId, now);
		/** The ID in the revision being edited of one the caller read. */
		const resolve = (id: number, where: string) => {
			const found = ids === null ? id : ids.get(id);
			if (found === undefined) {
				throw new CvNotFoundError(
					`${where}: no item ${id} in the newest revision.`,
				);
			}
			return found;
		};
		const pool = items.some((item) => item.itemId !== undefined)
			? await loadPool(tx)
			: new Map<number, PoolItem>();

		for (const [index, item] of items.entries()) {
			const where = `Item ${index + 1}`;
			const identifiers = [item.id, item.itemId, item.kind].filter(
				(value) => value !== undefined,
			);
			if (identifiers.length !== 1) {
				throw new CvInputError(
					`${where}: give exactly one of id (change an item), itemId (add a pool item) or kind (add an item that exists only here).`,
				);
			}
			if (item.kind === undefined && item.parentId !== undefined) {
				throw new CvInputError(
					`${where}: parentId goes with kind, for a bullet that exists only here.`,
				);
			}

			if (item.id !== undefined) {
				await editRow(tx, revision.id, resolve(item.id, where), item, where);
			} else if (item.itemId !== undefined) {
				const poolItem = pool.get(item.itemId);
				if (!poolItem)
					throw new CvNotFoundError(`${where}: no CV item ${item.itemId}.`);
				const added = await addPoolItem(
					tx,
					revision.id,
					poolItem,
					pool,
					item.position,
				);
				const { id: _id, itemId: _itemId, ...edits } = item;
				if (added.created) {
					await editRow(tx, revision.id, added.id, { ...edits }, where);
				}
			} else if (item.kind !== undefined) {
				await addOwnItem(tx, revision.id, item, item.kind, where, (id) =>
					resolve(id, where),
				);
			}
		}
		await touch(tx, versionId, now);
		const result = await getVersion(tx, versionId);
		if (!result) throw new Error("The CV version vanished.");
		return result;
	});
}

/** Adds an item that exists only in a revision. */
async function addOwnItem(
	db: Db,
	revisionId: number,
	input: VersionItemInput,
	kind: Kind,
	where: string,
	resolveParent: (id: number) => number,
) {
	if (!KINDS.includes(kind)) {
		throw new CvInputError(`${where}: unknown kind "${kind}".`);
	}
	let parentId: number | null = null;
	if (kind === "bullet") {
		if (input.parentId === undefined) {
			throw new CvInputError(`${where}: a bullet needs a parentId.`);
		}
		parentId = resolveParent(input.parentId);
		const [parent] = await db
			.select({ kind: cvRevisionItems.kind })
			.from(cvRevisionItems)
			.where(
				and(
					eq(cvRevisionItems.id, parentId),
					eq(cvRevisionItems.revisionId, revisionId),
				),
			);
		if (!parent || !PARENT_KINDS.includes(parent.kind)) {
			throw new CvInputError(
				`${where}: a bullet belongs to an experience or a project of this version.`,
			);
		}
	} else if (input.parentId !== undefined) {
		throw new CvInputError(`${where}: only a bullet has a parent.`);
	}
	const content: Content = {
		title: blankToNull(input.title) ?? null,
		text: blankToNull(input.text) ?? null,
		link: blankToNull(input.link) ?? null,
		period: blankToNull(input.period) ?? null,
		weight: input.weight ?? null,
	};
	checkContent(kind, content, where);
	await db.insert(cvRevisionItems).values({
		revisionId,
		itemId: null,
		parentId,
		kind,
		position:
			input.position ??
			(await lastPosition(db, revisionId, kind, parentId)) + 1,
		baseTitle: content.title,
		baseText: content.text,
		baseLink: content.link,
		basePeriod: content.period,
		baseWeight: content.weight,
	});
}

/**
 * Removes an item, and its bullets, from the newest revision (a copy of it
 * when frozen). Returns the version, or null when the version or the item is
 * missing.
 */
export async function removeVersionItem(
	db: Db,
	versionId: number,
	rowId: number,
	now: Date,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const newest = await newestRevision(tx, versionId);
		const [row] = await tx
			.select({ id: cvRevisionItems.id })
			.from(cvRevisionItems)
			.where(
				and(
					eq(cvRevisionItems.id, rowId),
					eq(cvRevisionItems.revisionId, newest.id),
				),
			);
		if (!row) return null;
		const { ids } = await editableRevision(tx, versionId, now);
		await tx
			.delete(cvRevisionItems)
			.where(eq(cvRevisionItems.id, ids?.get(rowId) ?? rowId));
		await touch(tx, versionId, now);
		return getVersion(tx, versionId);
	});
}

export type VersionChanges = {
	name?: string;
	/** Null clears the link. */
	submissionId?: number | null;
	skillsTitle?: string;
	skillsMinWeight?: number;
	projectsTitle?: string;
	experienceTitle?: string;
};

const SECTION_FIELDS = [
	"skillsTitle",
	"skillsMinWeight",
	"projectsTitle",
	"experienceTitle",
] as const;

/**
 * Renames a version, links it to a submission, or changes the section titles
 * of its newest revision (a copy of it when frozen and a title differs).
 * Returns the version, or null when it is missing.
 */
export async function updateVersion(
	db: Db,
	versionId: number,
	changes: VersionChanges,
	now: Date,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select()
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;

		const set: Partial<typeof cvVersions.$inferInsert> = {};
		const name = changes.name?.trim();
		if (name !== undefined && name !== version.name) {
			await checkName(tx, name, versionId);
			set.name = name;
		}
		if (
			changes.submissionId !== undefined &&
			changes.submissionId !== version.submissionId
		) {
			set.submissionId = changes.submissionId;
		}

		const newest = await newestRevision(tx, versionId);
		const sections: Partial<typeof cvRevisions.$inferInsert> = {};
		for (const field of SECTION_FIELDS) {
			const value = changes[field];
			if (value === undefined) continue;
			if (field === "skillsMinWeight") {
				if (
					typeof value !== "number" ||
					!Number.isInteger(value) ||
					value < MIN_WEIGHT ||
					value > MAX_WEIGHT
				) {
					throw new CvInputError(
						`skillsMinWeight is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}.`,
					);
				}
			} else if (typeof value !== "string" || value.trim() === "") {
				throw new CvInputError(`${field} must not be blank.`);
			}
			const next = typeof value === "string" ? value.trim() : value;
			if (next !== newest[field]) Object.assign(sections, { [field]: next });
		}
		if (Object.keys(sections).length > 0) {
			const { revision } = await editableRevision(tx, versionId, now);
			await tx
				.update(cvRevisions)
				.set(sections)
				.where(eq(cvRevisions.id, revision.id));
			set.updatedAt = now;
		}
		if (Object.keys(set).length > 0) {
			await tx
				.update(cvVersions)
				.set({ ...set, updatedAt: now })
				.where(eq(cvVersions.id, versionId));
		}
		return getVersion(tx, versionId);
	});
}

/** Deletes a version with its revisions. Returns false when it is missing. */
export async function deleteVersion(db: Db, id: number): Promise<boolean> {
	const deleted = await db
		.delete(cvVersions)
		.where(eq(cvVersions.id, id))
		.returning({ id: cvVersions.id });
	return deleted.length > 0;
}

export type Refreshed = {
	version: StoredVersion;
	/** Items whose base text changed to the pool's. */
	refreshed: number;
	/** The new revision's items that have an edit and whose base changed. */
	changedUnderOverride: number[];
};

const BASE_COLUMNS = [
	["baseTitle", "title"],
	["baseText", "text"],
	["baseLink", "link"],
	["basePeriod", "period"],
	["baseWeight", "weight"],
] as const;

const OVERRIDE_COLUMNS = [
	"overrideTitle",
	"overrideText",
	"overrideLink",
	"overridePeriod",
	"overrideWeight",
] as const;

/**
 * Makes a new revision from the newest: every item copied, the base text of
 * an item whose pool item still exists taken from the pool now, the edits
 * kept. An item with an edit whose base changed is marked. Bullets added to
 * the pool since are not added. Returns null when the version is missing.
 */
export async function refreshVersion(
	db: Db,
	versionId: number,
	now: Date,
): Promise<Refreshed | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const newest = await newestRevision(tx, versionId);
		const pool = await loadPool(tx);
		const revision = await insertRevision(
			tx,
			versionId,
			newest.number + 1,
			"update from the pool",
			now,
			newest,
		);

		let refreshed = 0;
		const changed: number[] = [];
		const ids = await copyItems(tx, newest.id, revision.id, (row) => {
			const item = row.itemId === null ? undefined : pool.get(row.itemId);
			if (!item) return {};
			const bases = Object.fromEntries(
				BASE_COLUMNS.map(([column, field]) => [column, item[field]]),
			);
			const differs = BASE_COLUMNS.some(
				([column, field]) => row[column] !== item[field],
			);
			if (differs) refreshed += 1;
			const edited = OVERRIDE_COLUMNS.some((column) => row[column] !== null);
			if (differs && edited) changed.push(row.id);
			return { ...bases, baseChanged: row.baseChanged || (differs && edited) };
		});

		await touch(tx, versionId, now);
		const result = await getVersion(tx, versionId);
		if (!result) throw new Error("The CV version vanished.");
		return {
			version: result,
			refreshed,
			changedUnderOverride: changed.flatMap((id) => {
				const copied = ids.get(id);
				return copied === undefined ? [] : [copied];
			}),
		};
	});
}

/**
 * Freezes the newest revision, if it is not frozen yet, so it never changes.
 * Returns the version with that revision, or null when it is missing. It locks
 * the version's row, in a transaction of its own unless the caller has one, so
 * an edit that has begun finishes first and one that begins later waits.
 */
export async function freezeVersion(
	db: Db,
	versionId: number,
	now: Date,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const newest = await newestRevision(tx, versionId);
		if (newest.frozenAt === null) {
			await tx
				.update(cvRevisions)
				.set({ frozenAt: now })
				.where(eq(cvRevisions.id, newest.id));
		}
		return getVersion(tx, versionId);
	});
}
