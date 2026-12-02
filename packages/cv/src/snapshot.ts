// What was sent: a snapshot of a CV taken when it is attached to a submission.
// A snapshot holds copies of the texts, so a later edit of an item, the
// deletion of an item or of the CV does not change it. See "Attach" in
// docs/designs/submission-manager-sm8.md.

import { and, count, eq, isNotNull, max } from "drizzle-orm";
import { type CvSource, type CvSourceItem, inCvOrder } from "./cv.ts";
import type { Db } from "./library.ts";
import {
	cvPicks,
	cvRevisionItems,
	cvRevisions,
	cvVersions,
	type TemplateName,
} from "./tables.ts";
import {
	getVersion,
	type StoredVersion,
	type VersionItem,
} from "./versions.ts";

/**
 * Takes a snapshot of a CV as it renders today, as it would be if every mark
 * were accepted (picks Claude added are in, picks it removed are out), and
 * returns it with the CV as it was taken. A CV that needs Yuri's approval is
 * not refused: the approval gates sending, not attaching (S67). Returns null
 * when the CV is missing.
 */
export async function snapshotVersion(
	db: Db,
	versionId: number,
	now: Date,
	note?: string,
): Promise<{
	revisionId: number;
	number: number;
	version: StoredVersion;
} | null> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!row) return null;
		const version = await getVersion(tx, versionId);
		if (!version) return null;
		const [last] = await tx
			.select({ number: max(cvRevisions.number) })
			.from(cvRevisions)
			.where(eq(cvRevisions.versionId, versionId));
		const number = (last?.number ?? 0) + 1;
		const [revision] = await tx
			.insert(cvRevisions)
			.values({
				versionId,
				number,
				skillsTitle: version.skillsTitle,
				skillsMinWeight: version.skillsMinWeight,
				projectsTitle: version.projectsTitle,
				experienceTitle: version.experienceTitle,
				template: version.template,
				frozenAt: now,
				note: note ?? null,
				createdAt: now,
			})
			.returning({ id: cvRevisions.id });
		if (!revision) throw new Error("The snapshot was not stored.");

		// Parents first: a bullet follows its experience or project. A pick
		// Claude removed is left out, and so is a bullet whose parent is.
		const copies = new Map<number, number>();
		for (const item of version.items) {
			if (item.pending === "removed") continue;
			if (item.parentId !== null && !copies.has(item.parentId)) continue;
			const [copy] = await tx
				.insert(cvRevisionItems)
				.values({
					revisionId: revision.id,
					itemId: item.id,
					parentId:
						item.parentId === null ? null : (copies.get(item.parentId) ?? null),
					kind: item.kind,
					position: item.position,
					slug: item.slug,
					title: item.title,
					text: item.text,
					link: item.link,
					period: item.period,
					weight: item.weight,
				})
				.returning({ id: cvRevisionItems.id });
			if (!copy) throw new Error("The snapshot was not stored.");
			copies.set(item.id, copy.id);
		}
		return { revisionId: revision.id, number, version };
	});
}

/** An item of a snapshot. */
export type SnapshotItem = CvSourceItem & {
	position: number;
	slug: string;
	/** The library item it was copied from; null when that item is deleted. */
	itemId: number | null;
};

/** A snapshot as the renders need it. */
export type SnapshotContent = Omit<CvSource, "items"> & {
	items: SnapshotItem[];
	template: TemplateName;
	/** Null when the CV it was taken of is deleted. */
	versionId: number | null;
	versionName: string | null;
	number: number;
	frozenAt: Date;
	note: string | null;
};

/** A snapshot by its number (`id`), or null. */
export async function getSnapshotById(
	db: Db,
	revisionId: number,
): Promise<(SnapshotContent & { id: number }) | null> {
	const [revision] = await db
		.select({ revision: cvRevisions, name: cvVersions.name })
		.from(cvRevisions)
		.leftJoin(cvVersions, eq(cvVersions.id, cvRevisions.versionId))
		.where(eq(cvRevisions.id, revisionId));
	if (!revision) return null;
	const rows = await db
		.select()
		.from(cvRevisionItems)
		.where(eq(cvRevisionItems.revisionId, revisionId));
	const { revision: r } = revision;
	return {
		id: r.id,
		versionId: r.versionId,
		versionName: revision.name,
		number: r.number,
		frozenAt: r.frozenAt,
		note: r.note,
		template: r.template,
		skillsTitle: r.skillsTitle,
		skillsMinWeight: r.skillsMinWeight,
		projectsTitle: r.projectsTitle,
		experienceTitle: r.experienceTitle,
		items: inCvOrder(rows).map((row) => ({
			id: row.id,
			parentId: row.parentId,
			kind: row.kind,
			position: row.position,
			slug: row.slug,
			title: row.title,
			text: row.text,
			link: row.link,
			period: row.period,
			weight: row.weight,
			itemId: row.itemId,
		})),
	};
}

/** The id of the snapshot a CV has with this number, or null. */
export async function snapshotId(
	db: Db,
	versionId: number,
	number: number,
): Promise<number | null> {
	const [found] = await db
		.select({ id: cvRevisions.id })
		.from(cvRevisions)
		.where(
			and(eq(cvRevisions.versionId, versionId), eq(cvRevisions.number, number)),
		);
	return found?.id ?? null;
}

/**
 * A snapshot of a CV in the shape of `getVersion` (read only: no marks, no
 * other wordings). `id` and `parentId` of its items are the snapshot rows'.
 * Null when the CV or the snapshot is missing.
 */
export async function getSnapshot(
	db: Db,
	versionId: number,
	number: number,
): Promise<StoredVersion | null> {
	const live = await getVersion(db, versionId);
	if (!live) return null;
	const id = await snapshotId(db, versionId, number);
	if (id === null) return null;
	const snapshot = await getSnapshotById(db, id);
	if (!snapshot) return null;
	return {
		...live,
		template: snapshot.template,
		skillsTitle: snapshot.skillsTitle,
		skillsMinWeight: snapshot.skillsMinWeight,
		projectsTitle: snapshot.projectsTitle,
		experienceTitle: snapshot.experienceTitle,
		needsApproval: false,
		pending: 0,
		snapshot: {
			id: snapshot.id,
			number: snapshot.number,
			frozenAt: snapshot.frozenAt,
			note: snapshot.note,
		},
		items: snapshot.items.map(
			(item): VersionItem => ({
				id: item.id,
				slug: item.slug,
				kind: item.kind,
				parentId: item.parentId,
				position: item.position,
				title: item.title,
				text: item.text,
				link: item.link,
				period: item.period,
				weight: item.weight,
				usedIn: [],
				contentBy: null,
				pending: null,
				reason: null,
				note: null,
				tags: [],
			}),
		),
	};
}

/**
 * The CV a snapshot was taken of, or null when it is deleted or the snapshot
 * is missing. With what sending checks (S67): whether the CV still waits for
 * Yuri's review (`needsApproval`, `pending` marks), when the snapshot was
 * taken and when the CV last changed.
 */
export async function versionOfRevision(
	db: Db,
	revisionId: number,
): Promise<{
	versionId: number;
	name: string;
	needsApproval: boolean;
	pending: number;
	frozenAt: Date;
	updatedAt: Date;
} | null> {
	const [found] = await db
		.select({
			versionId: cvVersions.id,
			name: cvVersions.name,
			needsApproval: cvVersions.needsApproval,
			frozenAt: cvRevisions.frozenAt,
			updatedAt: cvVersions.updatedAt,
		})
		.from(cvRevisions)
		.innerJoin(cvVersions, eq(cvVersions.id, cvRevisions.versionId))
		.where(eq(cvRevisions.id, revisionId));
	if (!found) return null;
	const [marks] = await db
		.select({ pending: count() })
		.from(cvPicks)
		.where(
			and(eq(cvPicks.versionId, found.versionId), isNotNull(cvPicks.pending)),
		);
	return { ...found, pending: marks?.pending ?? 0 };
}
