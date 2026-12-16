// What was sent: a snapshot of a CV taken when it is attached to a submission.
// A snapshot holds copies of the texts, so a later edit of an item, the
// deletion of an item or of the CV does not change it. See "Attach" in
// docs/designs/submission-manager-sm8.md.

import { and, eq, max } from "drizzle-orm";
import { type CvSource, type CvSourceItem, inCvOrder } from "./cv.ts";
import type { Db } from "./library.ts";
import {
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
 * returns it with the CV as it was taken. A CV that needs the user's approval is
 * not refused: the snapshot is marked `unreviewed`, and the approval gates
 * sending, not attaching (S67, `snapshotSendable`). Returns null when the CV
 * is missing.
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
				unreviewed: version.needsApproval || version.pending > 0,
				createdAt: now,
			})
			.returning({ id: cvRevisions.id });
		if (!revision) throw new Error("The snapshot was not stored.");

		// Parents first: a bullet follows its experience or project.
		const copies = new Map<number, number>();
		for (const item of renderedItems(version.items)) {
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

/**
 * The items a snapshot copies, in order: the CV as it renders, a pick Claude
 * removed left out and a bullet whose parent is.
 */
function renderedItems(items: readonly VersionItem[]): VersionItem[] {
	const kept = new Set<number>();
	return items.filter((item) => {
		if (item.pending === "removed") return false;
		if (item.parentId !== null && !kept.has(item.parentId)) return false;
		kept.add(item.id);
		return true;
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

/** The CV a snapshot was taken of, or null when it is deleted or the snapshot is missing. */
export async function versionOfRevision(
	db: Db,
	revisionId: number,
): Promise<{ versionId: number; name: string } | null> {
	const [found] = await db
		.select({ versionId: cvVersions.id, name: cvVersions.name })
		.from(cvRevisions)
		.innerJoin(cvVersions, eq(cvVersions.id, cvRevisions.versionId))
		.where(eq(cvRevisions.id, revisionId));
	return found ?? null;
}

/**
 * Whether a snapshot may be sent (S67). A snapshot taken while the CV waited
 * for the user's review (`unreviewed`) may be sent only when the CV still exists,
 * no longer waits for them, and renders today exactly what the snapshot holds.
 * Any other snapshot is what was attached and is sent as it is (S60).
 */
export async function snapshotSendable(
	db: Db,
	revisionId: number,
): Promise<
	| { ok: true }
	| { ok: false; reason: "deleted" }
	| {
			ok: false;
			reason: "waiting" | "changed";
			versionId: number;
			name: string;
	  }
> {
	const [revision] = await db
		.select({
			versionId: cvRevisions.versionId,
			unreviewed: cvRevisions.unreviewed,
		})
		.from(cvRevisions)
		.where(eq(cvRevisions.id, revisionId));
	if (!revision?.unreviewed) return { ok: true };
	const live =
		revision.versionId === null
			? null
			: await getVersion(db, revision.versionId);
	if (!live) return { ok: false, reason: "deleted" };
	const named = { versionId: live.id, name: live.name };
	if (live.needsApproval || live.pending > 0) {
		return { ok: false, reason: "waiting", ...named };
	}
	const snapshot = await getSnapshotById(db, revisionId);
	if (!snapshot) return { ok: true };
	const libraryIds = new Map(
		snapshot.items.map((item) => [item.id, item.itemId]),
	);
	const sent = contentOf(
		snapshot,
		snapshot.items.map((item) => ({
			...item,
			parentItemId:
				item.parentId === null ? null : (libraryIds.get(item.parentId) ?? null),
		})),
	);
	const now = contentOf(
		live,
		renderedItems(live.items).map((item) => ({
			...item,
			itemId: item.id,
			parentItemId: item.parentId,
		})),
	);
	return sent === now
		? { ok: true }
		: { ok: false, reason: "changed", ...named };
}

/** What a snapshot holds, as one string to compare: settings, then items in order. */
function contentOf(
	settings: Pick<
		CvSource,
		"skillsTitle" | "skillsMinWeight" | "projectsTitle" | "experienceTitle"
	> & { template: TemplateName },
	items: (CvSourceItem & {
		slug: string;
		itemId: number | null;
		parentItemId: number | null;
	})[],
): string {
	return JSON.stringify([
		settings.template,
		settings.skillsTitle,
		settings.skillsMinWeight,
		settings.projectsTitle,
		settings.experienceTitle,
		items.map((item) => [
			item.itemId,
			item.parentItemId,
			item.kind,
			item.slug,
			item.title,
			item.text,
			item.link,
			item.period,
			item.weight,
		]),
	]);
}
