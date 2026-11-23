// Database functions for CV versions and their revisions. See "Rules" in
// docs/designs/submission-manager-sm3.md.
//
// A version is a list of revisions. Edits change the newest revision in
// place, unless it is frozen: then the edit first copies it into a new
// revision (copy on write). Only `refreshVersion` and that copy create
// revisions. A missing row gives `null` or `false`; a bad input throws one of
// the errors in `pool.ts`. Functions that write take the clock; none reads it.
// Nothing here reads another package's tables.

import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm";
import {
	type Before,
	type Change,
	type ChangeCounts,
	compareItems,
} from "./compare.ts";
import {
	CONTENT_FIELDS,
	type Content,
	type ContentField,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	checkContent,
	checkSlug,
	type Db,
	freeSlug,
	type PoolItem,
	type Ref,
	refNumber,
	slugFrom,
	usedInCounts,
} from "./pool.ts";
import {
	type Author,
	cvItems,
	cvMerges,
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
/** A row with the readable id of its pool item, when it has one. */
type LoadedRow = RevisionItemRow & {
	poolSlug: string | null;
	/** The pool item's archived flag; null when the entry has none. */
	poolArchived: boolean | null;
	/** Who last wrote the pool item's content; null when the entry has none. */
	poolContentBy: Author | null;
};

/** "Yuri's", "Claude's": the name an author goes by in a revision's note. */
const possessive = (author: Author) =>
	author === "yuri" ? "Yuri's" : "Claude's";

/** An item of a revision, with the values it shows. */
export type VersionItem = {
	id: number;
	/** The pool item; null for one that exists only in this version. */
	itemId: number | null;
	/**
	 * The readable id: the pool item's, else the entry's own. The same in
	 * every copy of the entry unless it was renamed.
	 */
	slug: string;
	/** The same number in every copy of this entry, in every revision. */
	entryKey: number;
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
	/** `pending` while Yuri has not looked at Claude's change. */
	review: "pending" | null;
	/** Claude's one line on why. */
	reason: string | null;
	/** Claude proposes to remove the entry; it is left out of every render. */
	removed: boolean;
	/** For a pending entry: the revision it is compared with; null otherwise, or when that revision is deleted. */
	reviewBaseRevisionId: number | null;
	/** For a pending entry: what Claude changed, against the review base. */
	change: Change | null;
	/** For a pending entry: the review base's entry; null when Claude added it. */
	before: Before | null;
	/**
	 * The entry is archived in this revision: in the CV, but left out of every
	 * output. Every copy keeps it.
	 */
	archived: boolean;
	/** The pool item is archived by default (how an entry starts when added); false for an entry that exists only here. */
	poolArchived: boolean;
	/** Who last wrote the pool item's content; null for an entry that exists only here. */
	poolContentBy: Author | null;
	/** In how many other versions the pool item is in the newest revision. */
	usedIn: number;
};

/** A pool item that a revision does not have. */
export type PoolEntry = Content & {
	id: number;
	slug: string;
	kind: Kind;
	/** The experience or project of a bullet. */
	parent: { id: number; slug: string } | null;
	position: number;
	archived: boolean;
	/** Who last wrote the pool item's content. */
	contentBy: Author;
	/** In how many versions the pool item is in the newest revision. */
	usedIn: number;
};

/** A merge that made a revision. The source may be gone: then there is no record. */
export type RevisionMerge = {
	sourceVersionId: number;
	sourceVersionName: string;
	/** The number of the source revision that was merged; null when it is deleted. */
	sourceRevisionNumber: number | null;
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
	/** Who wrote the revision. */
	author: Author;
	createdAt: Date;
};

/** Where a version came from, and who made it. */
type Origin = {
	/** The version this one was copied from; null when none or deleted. */
	fromVersionId: number | null;
	fromVersionName: string | null;
	/** The number of the revision that was copied, in that version. */
	fromRevisionNumber: number | null;
	createdBy: Author;
};

export type StoredVersion = Origin & {
	id: number;
	name: string;
	/** What the posting asks for and the gaps, written by the agent. */
	brief: string | null;
	/** How many entries of `revision` wait for Yuri's review. */
	pending: number;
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
		author: Author;
		/** What changed against the revision before (the first: the revision the version was made from); null when there is none. */
		counts: ChangeCounts | null;
		/** Set when a merge made the revision: where it came from. */
		merge: RevisionMerge | null;
		createdAt: Date;
	}[];
	/** In CV order: by kind, position, with bullets after their parent. */
	items: VersionItem[];
	/** With the `withPool` option: the pool items this revision does not have. */
	pool?: PoolEntry[];
};

export type VersionSummary = Origin & {
	id: number;
	name: string;
	submissionId: number | null;
	revisionNumber: number;
	revisionCount: number;
	/** Entries of the newest revision that wait for Yuri's review. */
	pending: number;
	/** The newest revision that is frozen (attached to a submission); null when none. */
	sentRevisionNumber: number | null;
	/** Entries of the newest revision whose pool item says something else than the entry's copy. */
	poolNewer: number;
	/** Against the revision the version was made from; null when it has none or it is gone. */
	changes: {
		reworded: number;
		added: number;
		removed: number;
		moved: number;
	} | null;
	frozen: boolean;
	/** Entries of the newest revision that are shown (not archived, not proposed for removal). */
	itemCount: number;
	/** Entries of the newest revision that are archived. */
	archivedCount: number;
	updatedAt: Date;
};

const effective = (override: unknown, base: unknown) => override ?? base;

/** The readable id an entry answers to. */
const slugOf = (row: LoadedRow) =>
	row.slug ?? row.poolSlug ?? `entry-${row.entryKey}`;

function toItem(row: LoadedRow): VersionItem {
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
		slug: slugOf(row),
		entryKey: row.entryKey,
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
		review: row.review,
		reason: row.reason,
		removed: row.removed,
		reviewBaseRevisionId: row.reviewBaseRevisionId,
		change: null,
		before: null,
		archived: row.archived,
		poolArchived: row.poolArchived ?? false,
		poolContentBy: row.poolContentBy,
		usedIn: 0,
	};
}

/** By kind, then position, then ID; a bullet after its parent. */
function inCvOrder<T extends RevisionItemRow>(rows: T[]): T[] {
	const byPosition = (a: T, b: T) => a.position - b.position || a.id - b.id;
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
		author: row.author,
		createdAt: row.createdAt,
	};
}

/** Where a version came from, read from the version and the revision it copied. */
async function originOf(
	db: Db,
	version: typeof cvVersions.$inferSelect,
): Promise<Origin> {
	const [from] =
		version.fromVersionId === null
			? []
			: await db
					.select({ name: cvVersions.name })
					.from(cvVersions)
					.where(eq(cvVersions.id, version.fromVersionId));
	const [copied] =
		version.fromRevisionId === null
			? []
			: await db
					.select({ number: cvRevisions.number })
					.from(cvRevisions)
					.where(eq(cvRevisions.id, version.fromRevisionId));
	return {
		fromVersionId: version.fromVersionId,
		fromVersionName: from?.name ?? null,
		fromRevisionNumber: copied?.number ?? null,
		createdBy: version.createdBy,
	};
}

/**
 * A version with one of its revisions: the newest, or the one with this
 * number. Null when the version or the revision is missing. `withPool` adds
 * the pool items the revision does not have.
 */
export async function getVersion(
	db: Db,
	id: number,
	revisionNumber?: number,
	options: { withPool?: boolean } = {},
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
	// Every revision's entries at once, and the revisions compared with: each
	// pending entry has its own review base.
	const pendingBases = await db
		.selectDistinct({ id: cvRevisionItems.reviewBaseRevisionId })
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.revisionId, revision.id),
				eq(cvRevisionItems.review, "pending"),
			),
		)
		.then((rows) => rows.flatMap((row) => (row.id === null ? [] : [row.id])));
	const wanted = [
		...revisions.map((r) => r.id),
		...(version.fromRevisionId === null ? [] : [version.fromRevisionId]),
		...pendingBases,
	];
	const loaded = await loadItemsOf(db, [...new Set(wanted)]);
	const itemsOf = (revisionId: number) => loaded.get(revisionId) ?? [];
	const items = itemsOf(revision.id);

	const pending = items.filter((item) => item.review === "pending");
	for (const base of pendingBases) {
		// What each pending entry changed, against the revision it is reviewed from.
		const { entries } = compareItems(items, itemsOf(base), "review");
		for (const { item, change, before } of entries) {
			if (item.review === "pending" && item.reviewBaseRevisionId === base) {
				Object.assign(item, { change, before });
			}
		}
	}
	// The merges that made a revision of this version.
	const merges = new Map<number, RevisionMerge>();
	for (const row of await db
		.select({
			targetRevisionId: cvMerges.targetRevisionId,
			sourceVersionId: cvMerges.sourceVersionId,
			sourceVersionName: cvVersions.name,
			sourceRevisionNumber: cvRevisions.number,
		})
		.from(cvMerges)
		.innerJoin(cvVersions, eq(cvVersions.id, cvMerges.sourceVersionId))
		.leftJoin(cvRevisions, eq(cvRevisions.id, cvMerges.sourceRevisionId))
		.where(eq(cvMerges.targetVersionId, id))) {
		if (row.targetRevisionId === null) continue;
		merges.set(row.targetRevisionId, {
			sourceVersionId: row.sourceVersionId,
			sourceVersionName: row.sourceVersionName,
			sourceRevisionNumber: row.sourceRevisionNumber,
		});
	}
	const used = await usedInCounts(
		db,
		items.flatMap((item) => (item.itemId === null ? [] : [item.itemId])),
		id,
	);
	for (const item of items) {
		item.usedIn = item.itemId === null ? 0 : (used.get(item.itemId) ?? 0);
	}
	return {
		id: version.id,
		name: version.name,
		brief: version.brief,
		pending: pending.length,
		submissionId: version.submissionId,
		...(await originOf(db, version)),
		createdAt: version.createdAt,
		updatedAt: version.updatedAt,
		revision: toRevision(revision),
		revisions: revisions.map((r, index) => {
			const before =
				index > 0 ? revisions[index - 1]?.id : version.fromRevisionId;
			return {
				id: r.id,
				number: r.number,
				frozen: r.frozenAt !== null,
				note: r.note,
				author: r.author,
				counts:
					before === undefined || before === null
						? null
						: compareItems(itemsOf(r.id), itemsOf(before), "compare").counts,
				merge: merges.get(r.id) ?? null,
				createdAt: r.createdAt,
			};
		}),
		items,
		...(options.withPool ? { pool: await poolNotIn(db, items) } : {}),
	};
}

/** The pool items that none of `items` is a copy of. */
async function poolNotIn(db: Db, items: VersionItem[]): Promise<PoolEntry[]> {
	const have = new Set(
		items.flatMap((item) => (item.itemId === null ? [] : [item.itemId])),
	);
	const pool = await db.select().from(cvItems);
	const bySlug = new Map(pool.map((item) => [item.id, item.slug]));
	const missing = pool.filter((item) => !have.has(item.id));
	const used = await usedInCounts(
		db,
		missing.map((item) => item.id),
	);
	return missing
		.sort(
			(a, b) =>
				KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
				(a.parentId ?? 0) - (b.parentId ?? 0) ||
				a.position - b.position ||
				a.id - b.id,
		)
		.map((item) => ({
			id: item.id,
			slug: item.slug,
			kind: item.kind,
			parent:
				item.parentId === null
					? null
					: { id: item.parentId, slug: bySlug.get(item.parentId) ?? "" },
			title: item.title,
			text: item.text,
			link: item.link,
			period: item.period,
			weight: item.weight,
			position: item.position,
			archived: item.archived,
			contentBy: item.contentBy,
			usedIn: used.get(item.id) ?? 0,
		}));
}

/** The entries of each revision, in CV order. */
/** Shared with merge.ts. */
export async function loadItemsOf(
	db: Db,
	revisionIds: number[],
): Promise<Map<number, VersionItem[]>> {
	if (revisionIds.length === 0) return new Map();
	const rows = await db
		.select({
			row: cvRevisionItems,
			poolSlug: cvItems.slug,
			poolArchived: cvItems.archived,
			poolContentBy: cvItems.contentBy,
		})
		.from(cvRevisionItems)
		.leftJoin(cvItems, eq(cvItems.id, cvRevisionItems.itemId))
		.where(inArray(cvRevisionItems.revisionId, revisionIds));
	const grouped = new Map<number, LoadedRow[]>();
	for (const { row, poolSlug, poolArchived, poolContentBy } of rows) {
		const list = grouped.get(row.revisionId) ?? [];
		list.push({ ...row, poolSlug, poolArchived, poolContentBy });
		grouped.set(row.revisionId, list);
	}
	return new Map(
		revisionIds.map((id) => [id, inCvOrder(grouped.get(id) ?? []).map(toItem)]),
	);
}

/** The rows of a revision with their pool items' readable ids. */
async function loadRows(db: Db, revisionId: number): Promise<LoadedRow[]> {
	const rows = await db
		.select({
			row: cvRevisionItems,
			poolSlug: cvItems.slug,
			poolArchived: cvItems.archived,
			poolContentBy: cvItems.contentBy,
		})
		.from(cvRevisionItems)
		.leftJoin(cvItems, eq(cvItems.id, cvRevisionItems.itemId))
		.where(eq(cvRevisionItems.revisionId, revisionId));
	return rows.map(({ row, poolSlug, poolArchived, poolContentBy }) => ({
		...row,
		poolSlug,
		poolArchived,
		poolContentBy,
	}));
}

/** Two revisions side by side: see `compareRevisions`. */
export type Comparison = {
	shown: { versionId: number; versionName: string; revision: RevisionInfo };
	other: { versionId: number; versionName: string; revision: RevisionInfo };
	/** The shown revision's entries in CV order, with `change` and `before`; the entries only the other side has come back as `removed`, after the sibling they followed. */
	entries: VersionItem[];
	counts: ChangeCounts;
};

/**
 * A revision of a version (the newest unless `revision`) compared with another:
 * `withRevision` of the same version, the newest or `withRevision` of
 * `withVersionId`, or by default the revision before it (the first revision:
 * the one its version was copied from). Throws `CvNotFoundError` for a
 * version or revision that is missing and `CvInputError` when there is
 * nothing to compare with.
 */
export async function compareRevisions(
	db: Db,
	versionId: number,
	options: {
		revision?: number;
		withRevision?: number;
		withVersionId?: number;
	} = {},
): Promise<Comparison> {
	const sideOf = async (id: number, number?: number) => {
		const [version] = await db
			.select()
			.from(cvVersions)
			.where(eq(cvVersions.id, id));
		if (!version) throw new CvNotFoundError(`No CV version ${id}.`);
		const revisions = await db
			.select()
			.from(cvRevisions)
			.where(eq(cvRevisions.versionId, id))
			.orderBy(asc(cvRevisions.number));
		const found =
			number === undefined
				? revisions.at(-1)
				: revisions.find((r) => r.number === number);
		if (!found) {
			throw new CvNotFoundError(`No revision ${number} of CV version ${id}.`);
		}
		return { version, revisions, revision: found };
	};
	const shown = await sideOf(versionId, options.revision);
	let other: { versionName: string; versionId: number; revision: RevisionRow };
	if (options.withVersionId !== undefined) {
		const side = await sideOf(options.withVersionId, options.withRevision);
		other = {
			versionId: side.version.id,
			versionName: side.version.name,
			revision: side.revision,
		};
	} else if (options.withRevision !== undefined) {
		const side = await sideOf(versionId, options.withRevision);
		other = {
			versionId: side.version.id,
			versionName: side.version.name,
			revision: side.revision,
		};
	} else {
		const previous = shown.revisions.findLast(
			(r) => r.number < shown.revision.number,
		);
		const [copied] =
			previous || shown.version.fromRevisionId === null
				? []
				: await db
						.select()
						.from(cvRevisions)
						.where(eq(cvRevisions.id, shown.version.fromRevisionId));
		const revision = previous ?? copied;
		if (!revision) {
			throw new CvInputError(
				`Revision ${shown.revision.number} of CV version ${versionId} has no earlier revision to compare with: name one with withRevision or withVersionId.`,
			);
		}
		const [owner] = await db
			.select({ id: cvVersions.id, name: cvVersions.name })
			.from(cvVersions)
			.where(eq(cvVersions.id, revision.versionId));
		other = {
			versionId: owner?.id ?? versionId,
			versionName: owner?.name ?? shown.version.name,
			revision,
		};
	}
	const loaded = await loadItemsOf(db, [
		...new Set([shown.revision.id, other.revision.id]),
	]);
	const { entries, counts } = compareItems(
		loaded.get(shown.revision.id) ?? [],
		loaded.get(other.revision.id) ?? [],
		"compare",
	);
	return {
		shown: {
			versionId,
			versionName: shown.version.name,
			revision: toRevision(shown.revision),
		},
		other: {
			versionId: other.versionId,
			versionName: other.versionName,
			revision: toRevision(other.revision),
		},
		entries: entries.map(({ item, change, before }) => ({
			...item,
			change,
			before,
		})),
		counts,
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
		.where(
			and(
				eq(cvRevisionItems.removed, false),
				eq(cvRevisionItems.archived, false),
			),
		)
		.groupBy(cvRevisionItems.revisionId);
	const archivedCounts = await db
		.select({
			revisionId: cvRevisionItems.revisionId,
			count: sql<number>`count(*)::int`,
		})
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.removed, false),
				eq(cvRevisionItems.archived, true),
			),
		)
		.groupBy(cvRevisionItems.revisionId);
	// Entries proposed for removal are not in the CV, but they wait for review.
	const waiting = await db
		.select({
			revisionId: cvRevisionItems.revisionId,
			count: sql<number>`count(*)::int`,
		})
		.from(cvRevisionItems)
		.where(eq(cvRevisionItems.review, "pending"))
		.groupBy(cvRevisionItems.revisionId);
	// Entries whose pool item says something else than the entry's copy does.
	const newer = await db
		.select({
			revisionId: cvRevisionItems.revisionId,
			count: sql<number>`count(*)::int`,
		})
		.from(cvRevisionItems)
		.innerJoin(cvItems, eq(cvItems.id, cvRevisionItems.itemId))
		.where(
			and(
				eq(cvRevisionItems.removed, false),
				sql`(${cvRevisionItems.baseTitle}, ${cvRevisionItems.baseText}, ${cvRevisionItems.baseLink}, ${cvRevisionItems.basePeriod}, ${cvRevisionItems.baseWeight}) is distinct from (${cvItems.title}, ${cvItems.text}, ${cvItems.link}, ${cvItems.period}, ${cvItems.weight})`,
			),
		)
		.groupBy(cvRevisionItems.revisionId);
	// What changed since the version was made, against the revision it was
	// copied from.
	const origins = versions.flatMap((version) => {
		const newest = revisions.findLast((r) => r.versionId === version.id);
		return newest && version.fromRevisionId !== null
			? [[newest.id, version.fromRevisionId] as const]
			: [];
	});
	const loaded = await loadItemsOf(db, [...new Set(origins.flat())]);
	return versions.flatMap((version) => {
		const newest = revisions.findLast((r) => r.versionId === version.id);
		if (!newest) return [];
		const frozen = revisions.findLast(
			(r) => r.versionId === version.id && r.frozenAt !== null,
		);
		const origin =
			version.fromRevisionId === null
				? undefined
				: loaded.get(version.fromRevisionId);
		const against =
			origin === undefined
				? null
				: compareItems(loaded.get(newest.id) ?? [], origin, "compare").counts;
		return [
			{
				id: version.id,
				name: version.name,
				submissionId: version.submissionId,
				fromVersionId: version.fromVersionId,
				fromVersionName:
					versions.find((v) => v.id === version.fromVersionId)?.name ?? null,
				fromRevisionNumber:
					revisions.find((r) => r.id === version.fromRevisionId)?.number ??
					null,
				createdBy: version.createdBy,
				revisionNumber: newest.number,
				revisionCount: revisions.filter((r) => r.versionId === version.id)
					.length,
				frozen: newest.frozenAt !== null,
				itemCount: counts.find((c) => c.revisionId === newest.id)?.count ?? 0,
				archivedCount:
					archivedCounts.find((c) => c.revisionId === newest.id)?.count ?? 0,
				pending: waiting.find((c) => c.revisionId === newest.id)?.count ?? 0,
				sentRevisionNumber: frozen?.number ?? null,
				poolNewer: newer.find((c) => c.revisionId === newest.id)?.count ?? 0,
				changes:
					against === null
						? null
						: {
								reworded: against.reworded,
								added: against.added,
								removed: against.removed,
								moved: against.moved,
							},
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

/** Shared with merge.ts. */
export async function newestRevision(db: Db, versionId: number) {
	const [revision] = await db
		.select()
		.from(cvRevisions)
		.where(eq(cvRevisions.versionId, versionId))
		.orderBy(desc(cvRevisions.number))
		.limit(1);
	if (!revision) throw new Error(`Version ${versionId} has no revision.`);
	return revision;
}

/** Shared with merge.ts. */
export async function touch(db: Db, versionId: number, now: Date) {
	await db
		.update(cvVersions)
		.set({ updatedAt: now })
		.where(eq(cvVersions.id, versionId));
}

/** Shared with merge.ts. */
export async function insertRevision(
	db: Db,
	revision: {
		versionId: number;
		number: number;
		note: string;
		author: Author;
		now: Date;
		/** The revision copied: its section titles come along. */
		from?: RevisionRow;
		/** The revision pending changes are compared with, when it carries them. */
		reviewBaseRevisionId?: number | null;
	},
): Promise<RevisionRow> {
	const { from } = revision;
	const [created] = await db
		.insert(cvRevisions)
		.values({
			versionId: revision.versionId,
			number: revision.number,
			note: revision.note,
			author: revision.author,
			reviewBaseRevisionId: revision.reviewBaseRevisionId ?? null,
			createdAt: revision.now,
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
 * Copies the items of one revision into another, a level of the tree at a
 * time (one insert for the entries with no parent, one for the bullets under
 * them). `rewrite` may change the values of a row. Returns the new ID of each
 * old one.
 */
/** Shared with merge.ts. */
export async function copyItems(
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
	let level = rows.filter((row) => row.parentId === null);
	let waiting = rows.filter((row) => row.parentId !== null);
	while (level.length > 0) {
		const created = await db
			.insert(cvRevisionItems)
			.values(
				level.map((row) => {
					const { id: _id, revisionId: _revision, parentId, ...rest } = row;
					return {
						...rest,
						...rewrite?.(row),
						revisionId: toRevisionId,
						parentId: parentId === null ? null : (ids.get(parentId) ?? null),
					};
				}),
			)
			.returning({ id: cvRevisionItems.id });
		if (created.length !== level.length) {
			throw new Error("The CV revision items were not stored.");
		}
		level.forEach((row, index) => {
			ids.set(row.id, (created[index] as { id: number }).id);
		});
		level = waiting.filter((row) => ids.has(row.parentId as number));
		waiting = waiting.filter((row) => !ids.has(row.parentId as number));
	}
	if (waiting.length > 0) {
		throw new Error(
			`Revision item ${waiting[0]?.id} has no parent in its revision.`,
		);
	}
	return ids;
}

/** A revision some version was forked from, or that a merge brought in. */
async function isPinned(db: Db, revisionId: number): Promise<boolean> {
	const [forked] = await db
		.select({ id: cvVersions.id })
		.from(cvVersions)
		.where(eq(cvVersions.fromRevisionId, revisionId))
		.limit(1);
	if (forked) return true;
	const [merged] = await db
		.select({ id: cvMerges.id })
		.from(cvMerges)
		.where(eq(cvMerges.sourceRevisionId, revisionId))
		.limit(1);
	return merged !== undefined;
}

/**
 * The revision an edit applies to. The newest, when it is not frozen, not
 * pinned (forked from, or merged into another version) and was written by the
 * same author as the edit; else a copy of it, written by the
 * author of the edit, with the keys, review marks and review bases of its
 * entries. A revision of Claude's records the revision it was copied from.
 * `ids` maps the item IDs the caller saw (the old revision's) to the copy's;
 * it is null when no copy was made.
 */
async function editableRevision(
	db: Db,
	versionId: number,
	now: Date,
	author: Author,
	/** Always make a new revision, with this note (an import is one step). */
	newRevisionNote?: string,
): Promise<{ revision: RevisionRow; ids: Map<number, number> | null }> {
	const newest = await newestRevision(db, versionId);
	// A revision another version was forked from, or that was merged into
	// another, is what a later merge measures from: it does not change.
	const pinned = await isPinned(db, newest.id);
	// Claude's changes are measured against a revision, so a revision of
	// Claude's that was not copied from one (it picked items) is not changed in
	// place either.
	const inPlace =
		newRevisionNote === undefined &&
		newest.frozenAt === null &&
		!pinned &&
		newest.author === author &&
		(author === "yuri" || newest.reviewBaseRevisionId !== null);
	if (inPlace) return { revision: newest, ids: null };
	const revision = await insertRevision(db, {
		versionId,
		number: newest.number + 1,
		note:
			newRevisionNote ??
			(newest.frozenAt !== null || (pinned && newest.author === author)
				? `copy of revision ${newest.number} before edit`
				: `${possessive(author)} edit of revision ${newest.number}`),
		author,
		now,
		from: newest,
		reviewBaseRevisionId: author === "claude" ? newest.id : null,
	});
	return { revision, ids: await copyItems(db, newest.id, revision.id) };
}

/** How many entries of a revision wait for Yuri's review. */
async function pendingCount(db: Db, revisionId: number): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.revisionId, revisionId),
				eq(cvRevisionItems.review, "pending"),
			),
		);
	return row?.count ?? 0;
}

/** The entry keys of a revision, for "was it there before". */
async function entryKeys(
	db: Db,
	revisionId: number | null,
): Promise<Set<number>> {
	if (revisionId === null) return new Set();
	const rows = await db
		.select({ key: cvRevisionItems.entryKey })
		.from(cvRevisionItems)
		.where(eq(cvRevisionItems.revisionId, revisionId));
	return new Set(rows.map((row) => row.key));
}

/**
 * A pending entry that says again what the entry it is compared with says is
 * no change: its mark, reason and review base are cleared.
 */
async function clearUnchanged(db: Db, revisionId: number) {
	const items = (await loadItemsOf(db, [revisionId])).get(revisionId) ?? [];
	const bases = [
		...new Set(
			items.flatMap((item) =>
				item.review === "pending" &&
				!item.removed &&
				item.reviewBaseRevisionId !== null
					? [item.reviewBaseRevisionId]
					: [],
			),
		),
	];
	if (bases.length === 0) return;
	const loaded = await loadItemsOf(db, bases);
	const byId = new Map(items.map((item) => [item.id, item]));
	const same: number[] = [];
	for (const base of bases) {
		const { entries } = compareItems(items, loaded.get(base) ?? [], "review");
		for (const { item, change, before } of entries) {
			if (
				item.review === "pending" &&
				item.reviewBaseRevisionId === base &&
				change === null &&
				before !== null &&
				// Where it stands is part of what it says: the same position and parent.
				before.position === item.position &&
				before.archived === item.archived &&
				before.parentKey ===
					(item.parentId === null
						? null
						: (byId.get(item.parentId)?.entryKey ?? null))
			) {
				same.push(item.id);
			}
		}
	}
	if (same.length === 0) return;
	await db
		.update(cvRevisionItems)
		.set({ review: null, reason: null, reviewBaseRevisionId: null })
		.where(inArray(cvRevisionItems.id, same));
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
	/** Set for a change of Claude's: the new row waits for review. */
	pending?: { reason?: string; base: number | null },
	/** How the new row starts: the pool item's flag unless given. */
	archived?: boolean,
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
		parentRow = (
			await addPoolItem(
				db,
				revisionId,
				parent,
				pool,
				undefined,
				pending && { base: pending.base },
				archived,
			)
		).id;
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
			archived: archived ?? item.archived,
			...(pending
				? {
						review: "pending" as const,
						reason: pending.reason ?? null,
						reviewBaseRevisionId: pending.base,
					}
				: {}),
		})
		.returning({ id: cvRevisionItems.id });
	if (!created) throw new Error("The CV revision item was not stored.");
	return { id: created.id, created: true };
}

async function loadPool(db: Db): Promise<Map<number, PoolItem>> {
	const items = await db.select().from(cvItems);
	return new Map(items.map((item) => [item.id, item]));
}

/** A pool item by number or readable id. */
function findPoolItem(
	pool: ReadonlyMap<number, PoolItem>,
	ref: Ref,
): PoolItem | undefined {
	const number = refNumber(ref);
	if (number !== null) return pool.get(number);
	return [...pool.values()].find((item) => item.slug === ref);
}

/** The readable id of each entry of a revision, mapped to its rows (one, unless the ids clash). */
async function entriesNamed(
	db: Db,
	revisionId: number,
): Promise<Map<string, number[]>> {
	const named = new Map<string, number[]>();
	for (const row of await loadRows(db, revisionId)) {
		named.set(slugOf(row), [...(named.get(slugOf(row)) ?? []), row.id]);
	}
	return named;
}

/**
 * The row a readable id names, or undefined for none. An id that names two
 * entries is an input error that names both, so nothing is changed by guess.
 */
function entryNamed(
	named: ReadonlyMap<string, number[]>,
	slug: string,
	where: string,
): number | undefined {
	const rows = named.get(slug);
	if (rows === undefined) return undefined;
	if (rows.length > 1) {
		throw new CvInputError(
			`${where}: the id "${slug}" names ${rows.length} entries of this revision (${rows.join(" and ")}); name one by its number.`,
		);
	}
	return rows[0];
}

/** The id a new or renamed entry may take: free in the revision and in the pool. */
async function checkEntrySlug(
	db: Db,
	revisionId: number,
	slug: string,
	where: string,
	exceptRowId?: number,
) {
	checkSlug(slug, where);
	const taken = (await entriesNamed(db, revisionId)).get(slug) ?? [];
	if (taken.some((row) => row !== exceptRowId)) {
		throw new CvConflictError(
			`${where}: the id "${slug}" is already used by another entry of this revision.`,
		);
	}
	// An id is one namespace: a pool item has it too.
	const [pooled] = await db
		.select({ id: cvItems.id })
		.from(cvItems)
		.where(eq(cvItems.slug, slug));
	if (pooled) {
		throw new CvConflictError(
			`${where}: the id "${slug}" is already used by CV item ${pooled.id} of the pool.`,
		);
	}
}

export type CreateVersionInput = {
	/** Trimmed, not blank, not used by another version. */
	name: string;
	/** Pool items to pick, in this order, by number or readable id. */
	itemIds?: Ref[];
	/** Also pick the bullets of a picked experience or project. Default true. */
	withBullets?: boolean;
	/** Copy the newest revision of this version instead of picking. */
	fromVersionId?: number;
	submissionId?: number | null;
	/** What the posting asks for and the gaps, written by the agent. */
	brief?: string | null;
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
	author: Author,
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
		const ids = [
			...new Set(
				(input.itemIds ?? []).map((ref) => {
					const found = findPoolItem(pool, ref);
					if (!found) {
						throw new CvNotFoundError(
							typeof ref === "number" || refNumber(ref) !== null
								? `No CV item ${ref}.`
								: `No CV item with the id "${ref}".`,
						);
					}
					return found.id;
				}),
			),
		];

		const [version] = await tx
			.insert(cvVersions)
			.values({
				name,
				submissionId: input.submissionId ?? null,
				createdBy: author,
				brief: blankToNull(input.brief) ?? null,
				fromVersionId: source ? source.versionId : null,
				fromRevisionId: source?.id ?? null,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		if (!version) throw new Error("The CV version was not stored.");
		const revision = await insertRevision(tx, {
			versionId: version.id,
			number: 1,
			note,
			author,
			now,
			from: source,
			// What Claude changes in its copy is reviewed against the revision copied.
			reviewBaseRevisionId: author === "claude" && source ? source.id : null,
		});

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
	/** A revision item to change, by number or readable id. */
	id?: Ref;
	/** A pool item to add, by number or readable id. */
	itemId?: Ref;
	/** The kind of an item that exists only in this version. */
	kind?: Kind;
	/** For such a bullet: the revision item (an experience or a project). */
	parentId?: Ref;
	/**
	 * The readable id of an item that exists only in this version: given on a
	 * new one, or to rename (`id`). One with a pool item has the pool's id.
	 */
	slug?: string;
	/**
	 * Claude's one line on why it makes this change. Kept only on a change of
	 * Claude's.
	 */
	reason?: string;
	/**
	 * Archive the entry in this version (true) or show it (false): it stays in
	 * the CV and leaves every output. On a new entry it is how it starts.
	 */
	archived?: boolean;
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
	revision: RevisionRow,
	rowId: number,
	input: VersionItemInput,
	where: string,
	author: Author,
) {
	const [row] = await db
		.select()
		.from(cvRevisionItems)
		.where(
			and(
				eq(cvRevisionItems.id, rowId),
				eq(cvRevisionItems.revisionId, revision.id),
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
	if (input.slug !== undefined) {
		if (!alone) {
			throw new CvInputError(
				`${where}: this entry comes from the pool and has the pool item's id; rename it with cv.setItems.`,
			);
		}
		if (input.slug !== row.slug) {
			await checkEntrySlug(db, revision.id, input.slug, where, row.id);
			set.slug = input.slug;
		}
	}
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
	if (input.archived !== undefined) set.archived = input.archived;
	if (touched) set.baseChanged = false;
	const before = toItem({
		...row,
		poolSlug: null,
		poolArchived: null,
		poolContentBy: null,
	});
	const after = toItem({
		...row,
		...set,
		poolSlug: null,
		poolArchived: null,
		poolContentBy: null,
	});
	if (author === "claude") {
		// A change of Claude's waits for Yuri, with the reason it was sent with;
		// the entry is compared with the revision Claude's revision was copied
		// from, unless it already waits against another.
		const differs =
			CONTENT_FIELDS.some((field) => before[field] !== after[field]) ||
			after.position !== before.position ||
			after.archived !== before.archived;
		if (differs) {
			set.review = "pending";
			set.reviewBaseRevisionId =
				row.reviewBaseRevisionId ?? revision.reviewBaseRevisionId;
			if (input.reason !== undefined) set.reason = input.reason;
		}
	} else if (
		row.review === "pending" &&
		CONTENT_FIELDS.some((field) => before[field] !== after[field])
	) {
		// Yuri changing what a pending entry says keeps it, with his text. A
		// move, or a value that stays what it is, leaves the mark.
		Object.assign(set, {
			review: null,
			reason: null,
			removed: false,
			reviewBaseRevisionId: null,
		});
	}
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
 * With `newRevisionNote` the edit always goes into a new revision with that
 * note, a copy of the newest.
 */
export async function setVersionItems(
	db: Db,
	versionId: number,
	items: readonly VersionItemInput[],
	now: Date,
	author: Author,
	options: { newRevisionNote?: string } = {},
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const { revision, ids } = await editableRevision(
			tx,
			versionId,
			now,
			author,
			options.newRevisionNote,
		);
		/**
		 * The ID in the revision being edited of an entry the caller named: a
		 * number as the caller read it, or a readable id as the revision has it
		 * now, so an entry added earlier in the same call can be named later.
		 */
		const resolve = async (ref: Ref, where: string) => {
			const number = refNumber(ref);
			const found =
				number === null
					? entryNamed(
							await entriesNamed(tx, revision.id),
							ref as string,
							where,
						)
					: ids === null
						? number
						: ids.get(number);
			if (found === undefined) {
				throw new CvNotFoundError(
					number !== null
						? `${where}: no item ${ref} in the newest revision.`
						: `${where}: no item with the id "${ref}" in the newest revision.`,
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
				await editRow(
					tx,
					revision,
					await resolve(item.id, where),
					item,
					where,
					author,
				);
			} else if (item.itemId !== undefined) {
				if (item.slug !== undefined) {
					throw new CvInputError(
						`${where}: a pool item has its own id; slug goes with id or kind.`,
					);
				}
				const poolItem = findPoolItem(pool, item.itemId);
				if (!poolItem) {
					throw new CvNotFoundError(
						refNumber(item.itemId) === null
							? `${where}: no CV item with the id "${item.itemId}".`
							: `${where}: no CV item ${item.itemId}.`,
					);
				}
				const added = await addPoolItem(
					tx,
					revision.id,
					poolItem,
					pool,
					item.position,
					author === "claude"
						? { reason: item.reason, base: revision.reviewBaseRevisionId }
						: undefined,
				);
				const { id: _id, itemId: _itemId, ...edits } = item;
				let again = false;
				if (!added.created) {
					// Adding back an entry proposed for removal keeps it: for Yuri that
					// settles it, for Claude it stays pending, with what it was sent with.
					const back = await tx
						.update(cvRevisionItems)
						.set(
							author === "yuri"
								? {
										removed: false,
										review: null,
										reason: null,
										reviewBaseRevisionId: null,
									}
								: { removed: false },
						)
						.where(
							and(
								eq(cvRevisionItems.id, added.id),
								eq(cvRevisionItems.removed, true),
							),
						)
						.returning({ id: cvRevisionItems.id });
					again = back.length > 0;
				}
				if (added.created || again) {
					await editRow(tx, revision, added.id, { ...edits }, where, author);
				} else if (item.archived !== undefined) {
					// Already in the revision: only the setting is asked for.
					await editRow(
						tx,
						revision,
						added.id,
						{ archived: item.archived, reason: item.reason },
						where,
						author,
					);
				}
			} else if (item.kind !== undefined) {
				await addOwnItem(
					tx,
					revision,
					item,
					item.kind,
					where,
					(id) => resolve(id, where),
					author,
				);
			}
		}
		// A change that leaves an entry as it was is no change.
		if (author === "claude") await clearUnchanged(tx, revision.id);
		await touch(tx, versionId, now);
		const result = await getVersion(tx, versionId);
		if (!result) throw new Error("The CV version vanished.");
		return result;
	});
}

/** Adds an item that exists only in a revision. */
async function addOwnItem(
	db: Db,
	revision: RevisionRow,
	input: VersionItemInput,
	kind: Kind,
	where: string,
	resolveParent: (ref: Ref) => Promise<number>,
	author: Author,
) {
	const revisionId = revision.id;
	if (!KINDS.includes(kind)) {
		throw new CvInputError(`${where}: unknown kind "${kind}".`);
	}
	let parentId: number | null = null;
	if (kind === "bullet") {
		if (input.parentId === undefined) {
			throw new CvInputError(`${where}: a bullet needs a parentId.`);
		}
		parentId = await resolveParent(input.parentId);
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
	let slug = input.slug;
	if (slug === undefined) {
		const taken = new Set([
			...(await entriesNamed(db, revisionId)).keys(),
			...(await db.select({ slug: cvItems.slug }).from(cvItems)).map(
				(row) => row.slug,
			),
		]);
		slug = freeSlug(slugFrom(kind, content.title, content.text), taken);
	} else {
		await checkEntrySlug(db, revisionId, slug, where);
	}
	await db.insert(cvRevisionItems).values({
		revisionId,
		itemId: null,
		slug,
		...(author === "claude"
			? {
					review: "pending" as const,
					reason: input.reason ?? null,
					reviewBaseRevisionId: revision.reviewBaseRevisionId,
				}
			: {}),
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
		archived: input.archived ?? false,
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
	ref: Ref,
	now: Date,
	author: Author,
	/** Claude's one line on why; kept only on a change of Claude's. */
	reason?: string,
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
		const rowId =
			refNumber(ref) ??
			entryNamed(
				await entriesNamed(tx, newest.id),
				ref as string,
				`Entry "${ref}"`,
			);
		if (rowId === undefined) return null;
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
		const { revision, ids } = await editableRevision(
			tx,
			versionId,
			now,
			author,
		);
		const target = ids?.get(rowId) ?? rowId;
		if (author === "yuri") {
			await tx.delete(cvRevisionItems).where(eq(cvRevisionItems.id, target));
		} else {
			// Claude proposes the removal: the entry and its bullets stay, marked,
			// unless Claude added them (still pending, and not in the revision it
			// is compared with), and then they just go.
			const rows = await tx
				.select()
				.from(cvRevisionItems)
				.where(eq(cvRevisionItems.revisionId, revision.id));
			const marked = rows.filter(
				(candidate) => candidate.id === target || candidate.parentId === target,
			);
			const keysOf = new Map<number, Set<number>>();
			for (const candidate of marked) {
				const base = candidate.reviewBaseRevisionId;
				if (base !== null && !keysOf.has(base)) {
					keysOf.set(base, await entryKeys(tx, base));
				}
			}
			for (const candidate of marked) {
				const base = candidate.reviewBaseRevisionId;
				const addedByClaude =
					candidate.review === "pending" &&
					base !== null &&
					!keysOf.get(base)?.has(candidate.entryKey);
				if (addedByClaude) {
					await tx
						.delete(cvRevisionItems)
						.where(eq(cvRevisionItems.id, candidate.id));
				} else {
					await tx
						.update(cvRevisionItems)
						.set({
							removed: true,
							review: "pending",
							reviewBaseRevisionId:
								candidate.reviewBaseRevisionId ?? revision.reviewBaseRevisionId,
							reason:
								candidate.id === target
									? (reason ?? candidate.reason)
									: candidate.reason,
						})
						.where(eq(cvRevisionItems.id, candidate.id));
				}
			}
		}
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
	/** What the posting asks for and the gaps; null or blank clears it. */
	brief?: string | null;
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
	author: Author,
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
		if (changes.brief !== undefined) {
			const brief = blankToNull(changes.brief) ?? null;
			if (brief !== version.brief) set.brief = brief;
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
			if (author === "claude") {
				throw new CvInputError(
					"Only Yuri changes the section titles and the minimum skill weight; you may change the name, the submission link and the brief.",
				);
			}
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
			const { revision } = await editableRevision(tx, versionId, now, author);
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
	author: Author,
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
		const revision = await insertRevision(tx, {
			versionId,
			number: newest.number + 1,
			note: "update from the pool",
			author,
			now,
			from: newest,
			reviewBaseRevisionId: author === "claude" ? newest.id : null,
		});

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
			// Claude's text taken from the pool is a change to review, unless an
			// edit of the entry hides it or the entry already waits.
			const shown = BASE_COLUMNS.some(
				([column, field], index) =>
					row[column] !== item[field] &&
					row[OVERRIDE_COLUMNS[index] as (typeof OVERRIDE_COLUMNS)[number]] ===
						null,
			);
			const wait =
				item.contentBy === "claude" &&
				shown &&
				!row.removed &&
				row.review !== "pending";
			return {
				...bases,
				baseChanged: row.baseChanged || (differs && edited),
				...(wait
					? {
							review: "pending" as const,
							reason: "Claude changed this pool entry.",
							reviewBaseRevisionId: newest.id,
						}
					: {}),
			};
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
 * "Bring in the rest of the pool": every pool entry the newest revision lacks
 * is added, archived, in one new revision with the note "brought in the rest
 * of the pool" (parents before bullets, a bullet under its parent even when
 * the parent is already there, in pool order). The CV the version generates
 * does not change. By Claude each one is a pending "added" as usual. With
 * nothing to bring in no revision is made. Returns null when the version is
 * missing.
 */
export async function addRestOfPool(
	db: Db,
	versionId: number,
	now: Date,
	author: Author,
): Promise<{ version: StoredVersion; added: number } | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const newest = await newestRevision(tx, versionId);
		const have = new Set(
			(
				await tx
					.select({ itemId: cvRevisionItems.itemId })
					.from(cvRevisionItems)
					.where(eq(cvRevisionItems.revisionId, newest.id))
			).flatMap((row) => (row.itemId === null ? [] : [row.itemId])),
		);
		const pool = await loadPool(tx);
		// Pool order: by kind, then the entries without a parent before the
		// bullets, each group by position.
		const missing = [...pool.values()]
			.filter((item) => !have.has(item.id))
			.sort(
				(a, b) =>
					Number(a.parentId !== null) - Number(b.parentId !== null) ||
					KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
					(a.parentId ?? 0) - (b.parentId ?? 0) ||
					a.position - b.position ||
					a.id - b.id,
			);
		if (missing.length === 0) {
			const unchanged = await getVersion(tx, versionId);
			if (!unchanged) throw new Error("The CV version vanished.");
			return { version: unchanged, added: 0 };
		}
		const { revision } = await editableRevision(
			tx,
			versionId,
			now,
			author,
			"brought in the rest of the pool",
		);
		for (const item of missing) {
			await addPoolItem(
				tx,
				revision.id,
				item,
				pool,
				undefined,
				author === "claude"
					? {
							reason: "Brought in the rest of the pool, archived.",
							base: revision.reviewBaseRevisionId,
						}
					: undefined,
				true,
			);
		}
		await touch(tx, versionId, now);
		const result = await getVersion(tx, versionId);
		if (!result) throw new Error("The CV version vanished.");
		return { version: result, added: missing.length };
	});
}

/**
 * Copies a revision (any, a frozen one too) into a new newest revision,
 * exactly: the keys, the review marks, the reasons, the entries proposed for
 * removal and each entry's review base all come along, so nothing is accepted
 * by a restore. Written by `author`, with the note "restored from revision
 * N". Returns null when the version or the revision is missing.
 */
export async function restoreRevision(
	db: Db,
	versionId: number,
	revisionNumber: number,
	now: Date,
	author: Author,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		// The row lock: an edit and a freeze of this version do not interleave.
		const [version] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!version) return null;
		const [source] = await tx
			.select()
			.from(cvRevisions)
			.where(
				and(
					eq(cvRevisions.versionId, versionId),
					eq(cvRevisions.number, revisionNumber),
				),
			);
		if (!source) return null;
		const newest = await newestRevision(tx, versionId);
		const revision = await insertRevision(tx, {
			versionId,
			number: newest.number + 1,
			note: `restored from revision ${source.number}`,
			author,
			now,
			from: source,
			reviewBaseRevisionId: author === "claude" ? source.id : null,
		});
		await copyItems(tx, source.id, revision.id);
		await touch(tx, versionId, now);
		return getVersion(tx, versionId);
	});
}

/**
 * Puts a row back where it stood in `baseRows` (the revision it is compared
 * with), by order: after the nearest earlier sibling of the base that is
 * still a sibling of the row (found by entry key), or first. The group is
 * numbered again from 0.
 */
async function restoreOrder(
	db: Db,
	revisionId: number,
	rowId: number,
	was: RevisionItemRow,
	baseRows: readonly RevisionItemRow[],
	parentId: number | null,
) {
	const byOrder = (a: RevisionItemRow, b: RevisionItemRow) =>
		a.position - b.position || a.id - b.id;
	const group = (
		await db
			.select()
			.from(cvRevisionItems)
			.where(eq(cvRevisionItems.revisionId, revisionId))
	)
		.filter((o) => o.kind === was.kind && o.parentId === parentId)
		.sort(byOrder);
	const others = group.filter((o) => o.id !== rowId);
	const earlier = baseRows
		.filter((b) => b.kind === was.kind && b.parentId === was.parentId)
		.sort(byOrder)
		.filter((b) => byOrder(b, was) < 0)
		.reverse();
	let at = 0;
	for (const before of earlier) {
		const found = others.findIndex((o) => o.entryKey === before.entryKey);
		if (found >= 0) {
			at = found + 1;
			break;
		}
	}
	const row = group.find((o) => o.id === rowId);
	if (!row) return;
	others.splice(at, 0, row);
	for (const [index, o] of others.entries()) {
		if (o.position !== index) {
			await db
				.update(cvRevisionItems)
				.set({ position: index })
				.where(eq(cvRevisionItems.id, o.id));
		}
	}
}

/** What Yuri decides about an entry of Claude's that waits for him. */
export type ReviewInput =
	| { decisions: { entry: Ref; decision: "accept" | "reject" }[] }
	| { all: "accept" };

/**
 * Yuri's review of the changes waiting in the newest revision. Accepting
 * keeps an entry as it is (a removal deletes it); rejecting puts it back as
 * it is in the review base, found by entry key (an entry Claude added is
 * deleted). It follows the author rule, so the first decision on a revision of
 * Claude's makes a revision of Yuri's and leaves Claude's as it was. When no
 * entry waits any more the review base is cleared. An entry that does not
 * wait is `CvInputError`; a reject without a review base is
 * `CvConflictError`. Nothing waiting and `all` is no change. Returns null when
 * the version is missing.
 */
export async function reviewVersion(
	db: Db,
	versionId: number,
	input: ReviewInput,
	now: Date,
	author: Author,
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
		const rows = await loadRows(tx, newest.id);

		/** The decision for each entry, by its row in the newest revision. */
		const decisions = new Map<number, "accept" | "reject">();
		if ("all" in input) {
			for (const row of rows) {
				if (row.review === "pending") decisions.set(row.id, "accept");
			}
		} else {
			const named = new Map<string, number[]>();
			for (const row of rows) {
				named.set(slugOf(row), [...(named.get(slugOf(row)) ?? []), row.id]);
			}
			for (const { entry, decision } of input.decisions) {
				const rowId =
					refNumber(entry) === null
						? entryNamed(named, entry as string, `Entry "${entry}"`)
						: refNumber(entry);
				const found = rows.find((row) => row.id === rowId);
				if (!found) {
					throw new CvNotFoundError(
						`No entry ${entry} in the newest revision of CV version ${versionId}.`,
					);
				}
				if (found.review !== "pending") {
					throw new CvInputError(
						`Entry ${slugOf(found)} is not waiting for review.`,
					);
				}
				decisions.set(found.id, decision);
			}
		}
		// Approving ("all") a revision of Claude's with nothing waiting is still
		// Yuri's decision: it makes a revision of his.
		const approval = "all" in input && newest.author === "claude";
		if (decisions.size === 0 && !approval) return getVersion(tx, versionId);

		// Each pending entry is compared with its own base.
		const bases = new Map<number, LoadedRow[]>();
		for (const base of new Set(
			rows.flatMap((row) =>
				row.review === "pending" && row.reviewBaseRevisionId !== null
					? [row.reviewBaseRevisionId]
					: [],
			),
		)) {
			bases.set(base, await loadRows(tx, base));
		}
		const wasOf = (row: RevisionItemRow) =>
			row.reviewBaseRevisionId === null
				? undefined
				: bases
						.get(row.reviewBaseRevisionId)
						?.find((b) => b.entryKey === row.entryKey);
		/** Claude added it: pending, and not in the revision it is compared with. */
		const addedByClaude = (row: RevisionItemRow) =>
			row.review === "pending" &&
			row.reviewBaseRevisionId !== null &&
			bases.has(row.reviewBaseRevisionId) &&
			wasOf(row) === undefined;
		const byId = new Map(rows.map((row) => [row.id, row]));
		for (const [id, decision] of decisions) {
			const row = byId.get(id) as LoadedRow;
			if (decision === "reject" && row.reviewBaseRevisionId === null) {
				throw new CvConflictError(
					"The revision these changes were compared with is gone, so they cannot be rejected: accept them, or edit the entries instead.",
				);
			}
			// A weight that was empty cannot be given back as an edit.
			const wasThen = wasOf(row);
			if (
				decision === "reject" &&
				wasThen &&
				row.itemId !== null &&
				wasThen.overrideWeight === null &&
				wasThen.baseWeight === null &&
				row.baseWeight !== null
			) {
				throw new CvConflictError(
					`Entry ${slugOf(row)} had no weight and the pool gives it one now: edit the weight instead of rejecting it.`,
				);
			}
			// An entry that goes takes its bullets with it: not the ones Yuri added.
			const goes = decision === "accept" ? row.removed : addedByClaude(row);
			if (goes) {
				const kept = rows.filter(
					(child) =>
						child.parentId === row.id &&
						!(
							child.review === "pending" &&
							(child.removed || addedByClaude(child))
						),
				);
				if (kept.length > 0) {
					throw new CvConflictError(
						`Entry ${slugOf(row)} cannot go: it has entries of Yuri's under it (${kept.map(slugOf).join(", ")}). Decide about those first, or accept the entry.`,
					);
				}
			}
		}

		const { revision, ids } = await editableRevision(
			tx,
			versionId,
			now,
			author,
		);
		const keyToRow = new Map(
			(
				await tx
					.select({ id: cvRevisionItems.id, key: cvRevisionItems.entryKey })
					.from(cvRevisionItems)
					.where(eq(cvRevisionItems.revisionId, revision.id))
			).map((row) => [row.key, row.id]),
		);

		for (const [id, decision] of decisions) {
			const rowId = ids?.get(id) ?? id;
			// An earlier decision may have deleted it, with its parent.
			const [row] = await tx
				.select()
				.from(cvRevisionItems)
				.where(eq(cvRevisionItems.id, rowId));
			if (!row) continue;
			const was = wasOf(row);
			const settled = {
				review: null,
				reason: null,
				reviewBaseRevisionId: null,
			};
			if (decision === "accept" ? row.removed : addedByClaude(row)) {
				await tx.delete(cvRevisionItems).where(eq(cvRevisionItems.id, rowId));
			} else if (decision === "accept" || was === undefined) {
				await tx
					.update(cvRevisionItems)
					.set(settled)
					.where(eq(cvRevisionItems.id, rowId));
				if (decision === "accept" && row.itemId !== null) {
					// Yuri has read what the pool says now, so another version that
					// updates from the pool later is not marked for it.
					const [item] = await tx
						.select()
						.from(cvItems)
						.where(eq(cvItems.id, row.itemId));
					if (
						item?.contentBy === "claude" &&
						BASE_COLUMNS.every(([column, field]) => row[column] === item[field])
					) {
						await tx
							.update(cvItems)
							.set({ contentBy: "yuri" })
							.where(eq(cvItems.id, item.id));
					}
				}
			} else {
				const parentKey =
					was.parentId === null
						? undefined
						: bases
								.get(row.reviewBaseRevisionId as number)
								?.find((b) => b.id === was.parentId)?.entryKey;
				const parent =
					parentKey === undefined ? undefined : keyToRow.get(parentKey);
				// The pool may say something else now (an update took Claude's text):
				// what the entry showed then is kept as an edit, and the page shows the
				// pool's text beside it.
				const kept: Partial<RevisionItemInsert> = {};
				if (row.itemId !== null) {
					BASE_COLUMNS.forEach(([baseColumn], index) => {
						const column = OVERRIDE_COLUMNS[
							index
						] as (typeof OVERRIDE_COLUMNS)[number];
						if (was[column] !== null || row[baseColumn] === was[baseColumn]) {
							return;
						}
						// A text that was blank then stays blank, as an empty edit. (A
						// weight cannot be: that case was refused above.)
						Object.assign(kept, {
							[column]: was[baseColumn] ?? "",
							baseChanged: true,
						});
					});
				}
				await tx
					.update(cvRevisionItems)
					.set({
						overrideTitle: was.overrideTitle,
						overrideText: was.overrideText,
						overrideLink: was.overrideLink,
						overridePeriod: was.overridePeriod,
						overrideWeight: was.overrideWeight,
						...kept,
						// An entry that exists only here keeps its text in the base columns.
						...(row.itemId === null
							? {
									baseTitle: was.baseTitle,
									baseText: was.baseText,
									baseLink: was.baseLink,
									basePeriod: was.basePeriod,
									baseWeight: was.baseWeight,
								}
							: {}),
						archived: was.archived,
						...(parent === undefined ? {} : { parentId: parent }),
						...settled,
						removed: false,
					})
					.where(eq(cvRevisionItems.id, rowId));
				// Back in its old place among its siblings. A number would not do: a
				// merge or an edit may have numbered them again since.
				if (
					row.position !== was.position ||
					row.parentId !== (parent ?? row.parentId)
				) {
					await restoreOrder(
						tx,
						revision.id,
						rowId,
						was,
						bases.get(row.reviewBaseRevisionId as number) ?? [],
						parent ?? row.parentId,
					);
				}
			}
		}
		await touch(tx, versionId, now);
		return getVersion(tx, versionId);
	});
}

/**
 * Freezes the newest revision, if it is not frozen yet, so it never changes.
 * Refused (`CvConflictError`) while entries of it wait for review, and while
 * it was written by Claude: Yuri's approval makes a revision of his.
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
			const waiting = await pendingCount(tx, newest.id);
			if (waiting > 0) {
				throw new CvConflictError(
					`${waiting} ${waiting === 1 ? "change waits" : "changes wait"} for review in CV version ${versionId}: Yuri reviews them on the CV page (#cvversion/${versionId}) before it can be attached.`,
				);
			}
			if (newest.author === "claude") {
				throw new CvConflictError(
					`Claude made the newest revision of CV version ${versionId}: Yuri approves it on the CV page (#cvversion/${versionId}) before it can be attached.`,
				);
			}
			await tx
				.update(cvRevisions)
				.set({ frozenAt: now })
				.where(eq(cvRevisions.id, newest.id));
		}
		return getVersion(tx, versionId);
	});
}
