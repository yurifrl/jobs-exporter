// Database functions for CVs: a name, a template, section settings and the
// items it picks. See "Behaviour" in docs/designs/submission-manager-sm8.md.
//
// A CV has no text of its own: it is a list of picks of library items
// (`cv_picks`). By Yuri a change to the picks applies at once. By Claude an
// added pick is stored with the mark `added`, a removed one stays with the
// mark `removed`, and the CV needs Yuri's approval before it can be attached.
// A missing row gives `null` or `false`; a bad input throws one of the errors
// in `library.ts`. Functions that write take the clock; none reads it.
// Nothing here reads another package's tables.

import { and, eq, inArray, max, or, sql } from "drizzle-orm";
import { inCvOrder } from "./cv.ts";
import {
	type Content,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	createItemVersion,
	type Db,
	findItemId,
	type ItemRow,
	type ItemVersionInput,
	type LibraryItem,
	type Ref,
	refNumber,
	toLibraryItems,
	type UsedIn,
} from "./library.ts";
import {
	type Author,
	cvItems,
	cvPicks,
	cvRevisions,
	cvVersions,
	type Kind,
	MAX_WEIGHT,
	MIN_WEIGHT,
	type PendingMark,
	TEMPLATE_NAMES,
	type TemplateName,
} from "./tables.ts";

type VersionRow = typeof cvVersions.$inferSelect;

/** The other wordings of an item: the item it is a version of, and its siblings. */
export type OtherVersion = {
	id: number;
	slug: string;
	title: string | null;
	text: string | null;
};

/** An item a CV picks, with the pick's mark. */
export type VersionItem = Content & {
	/** The library item's number (in a snapshot: the snapshot row's). */
	id: number;
	slug: string;
	kind: Kind;
	/** The experience or project of a bullet; same numbering as `id`. */
	parentId: number | null;
	/** Order among the picks with the same kind and parent. */
	position: number;
	/** The item this is a version of; null for an original. */
	versionOf: { id: number; slug: string } | null;
	/** The item's other wordings. */
	otherVersions: OtherVersion[];
	/** The CVs that pick the item. */
	usedIn: UsedIn[];
	/** Who last wrote the item's content; null in a snapshot. */
	contentBy: Author | null;
	pending: PendingMark | null;
	reason: string | null;
	/** The item's note; null in a snapshot. */
	note: string | null;
};

/** The settings a CV has for its sections. */
export type SectionSettings = {
	skillsTitle: string;
	/** Skills lighter than this are left out of the CV. */
	skillsMinWeight: number;
	projectsTitle: string;
	experienceTitle: string;
};

/** What a snapshot of a CV is, for a `StoredVersion` made from one. */
export type SnapshotInfo = {
	id: number;
	number: number;
	frozenAt: Date;
	note: string | null;
};

export type StoredVersion = SectionSettings & {
	id: number;
	name: string;
	submissionId: number | null;
	brief: string | null;
	fromVersionId: number | null;
	fromVersionName: string | null;
	createdBy: Author;
	template: TemplateName;
	needsApproval: boolean;
	/** The picks Claude changed that Yuri has not settled. */
	pending: number;
	/** Set when this is a snapshot of the CV rather than the CV. */
	snapshot: SnapshotInfo | null;
	createdAt: Date;
	updatedAt: Date;
	/** The picked items in CV order. */
	items: VersionItem[];
};

export type VersionSummary = {
	id: number;
	name: string;
	fromVersionId: number | null;
	fromVersionName: string | null;
	createdBy: Author;
	submissionId: number | null;
	template: TemplateName;
	needsApproval: boolean;
	pending: number;
	/** The picked items, not counting those Claude proposes to remove. */
	itemCount: number;
	/** When the newest snapshot of the CV was taken; null when none was. */
	sentAt: Date | null;
	updatedAt: Date;
};

const blankToNull = (value: string | null | undefined) => {
	const trimmed = value?.trim();
	return trimmed === undefined || trimmed === "" ? null : trimmed;
};

// Reading ---------------------------------------------------------------------

/** The picked items of a CV in CV order, as `getVersion` shows them. */
async function itemsOf(db: Db, versionId: number): Promise<VersionItem[]> {
	const picks = await db
		.select({
			itemId: cvPicks.itemId,
			position: cvPicks.position,
			pending: cvPicks.pending,
			reason: cvPicks.reason,
			item: cvItems,
		})
		.from(cvPicks)
		.innerJoin(cvItems, eq(cvItems.id, cvPicks.itemId))
		.where(eq(cvPicks.versionId, versionId));
	if (picks.length === 0) return [];

	const libraryItems = await toLibraryItems(
		db,
		picks.map((pick) => pick.item),
	);
	const byId = new Map(libraryItems.map((item) => [item.id, item]));

	// The other wordings: every item that shares a root with a picked one.
	const roots = [
		...new Set(picks.map((pick) => pick.item.versionOf ?? pick.item.id)),
	];
	const family = await db
		.select({
			id: cvItems.id,
			slug: cvItems.slug,
			title: cvItems.title,
			text: cvItems.text,
			root: sql<number>`coalesce(${cvItems.versionOf}, ${cvItems.id})`,
		})
		.from(cvItems)
		.where(or(inArray(cvItems.id, roots), inArray(cvItems.versionOf, roots)));

	const rows = picks.map((pick) => {
		const item = byId.get(pick.itemId) as LibraryItem;
		const root = pick.item.versionOf ?? pick.item.id;
		return {
			id: item.id,
			slug: item.slug,
			kind: item.kind,
			parentId: item.parentId,
			position: pick.position,
			title: item.title,
			text: item.text,
			link: item.link,
			period: item.period,
			weight: item.weight,
			versionOf: item.versionOf,
			otherVersions: family
				.filter((other) => other.root === root && other.id !== item.id)
				.sort((a, b) => a.id - b.id)
				.map(({ id, slug, title, text }) => ({ id, slug, title, text })),
			usedIn: item.usedIn,
			contentBy: item.contentBy,
			pending: pick.pending,
			reason: pick.reason,
			note: item.note,
		} satisfies VersionItem;
	});
	return inCvOrder(rows);
}

/** The CV with its picks, or null when it is missing. */
export async function getVersion(
	db: Db,
	id: number,
): Promise<StoredVersion | null> {
	const [row] = await db.select().from(cvVersions).where(eq(cvVersions.id, id));
	if (!row) return null;
	const [from] =
		row.fromVersionId === null
			? []
			: await db
					.select({ name: cvVersions.name })
					.from(cvVersions)
					.where(eq(cvVersions.id, row.fromVersionId));
	const items = await itemsOf(db, id);
	return {
		...infoOf(row),
		fromVersionName: from?.name ?? null,
		pending: items.filter((item) => item.pending !== null).length,
		snapshot: null,
		items,
	};
}

/** The columns of a CV, as `StoredVersion` has them. */
function infoOf(row: VersionRow) {
	return {
		id: row.id,
		name: row.name,
		submissionId: row.submissionId,
		brief: row.brief,
		fromVersionId: row.fromVersionId,
		createdBy: row.createdBy,
		template: row.template,
		needsApproval: row.needsApproval,
		skillsTitle: row.skillsTitle,
		skillsMinWeight: row.skillsMinWeight,
		projectsTitle: row.projectsTitle,
		experienceTitle: row.experienceTitle,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/** Every CV, by name. */
export async function listVersions(db: Db): Promise<VersionSummary[]> {
	const rows = await db.select().from(cvVersions);
	const names = new Map(rows.map((row) => [row.id, row.name]));
	const picks = await db
		.select({ versionId: cvPicks.versionId, pending: cvPicks.pending })
		.from(cvPicks);
	const sent = await db
		.select({
			versionId: cvRevisions.versionId,
			at: max(cvRevisions.frozenAt),
		})
		.from(cvRevisions)
		.groupBy(cvRevisions.versionId);
	return rows
		.map((row) => {
			const own = picks.filter((pick) => pick.versionId === row.id);
			return {
				id: row.id,
				name: row.name,
				fromVersionId: row.fromVersionId,
				fromVersionName:
					row.fromVersionId === null
						? null
						: (names.get(row.fromVersionId) ?? null),
				createdBy: row.createdBy,
				submissionId: row.submissionId,
				template: row.template,
				needsApproval: row.needsApproval,
				pending: own.filter((pick) => pick.pending !== null).length,
				itemCount: own.filter((pick) => pick.pending !== "removed").length,
				sentAt: sent.find((s) => s.versionId === row.id)?.at ?? null,
				updatedAt: row.updatedAt,
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

// Picks -----------------------------------------------------------------------

/** One pick while a call works on a CV. */
type PickState = {
	itemId: number;
	position: number;
	pending: PendingMark | null;
	reason: string | null;
};

/** The sibling group of an item: the top-level picks of a kind, or the bullets of a parent. */
const groupOf = (item: ItemRow) =>
	item.parentId === null ? item.kind : `parent:${item.parentId}`;

/** What `setPicks` changes. All the items are already numbers. */
type PickEdits = {
	add?: {
		itemId: number;
		/** After this sibling; `null` first; not given: its natural place. */
		after?: number | null;
		withBullets?: boolean;
	}[];
	remove?: number[];
	order?: number[];
	reason?: string | null;
};

/**
 * Applies the edits to the picks of a CV and returns whether anything
 * changed. Works on the picks in memory and writes the difference.
 */
async function applyPicks(
	tx: Db,
	versionId: number,
	edits: PickEdits,
	author: Author,
): Promise<boolean> {
	const items = new Map(
		(await tx.select().from(cvItems)).map((item) => [item.id, item]),
	);
	const item = (id: number) => items.get(id) as ItemRow;
	const stored = await tx
		.select()
		.from(cvPicks)
		.where(eq(cvPicks.versionId, versionId));
	const before = new Map(stored.map((pick) => [pick.itemId, pick]));
	const state = new Map<number, PickState>(
		stored.map((pick) => [
			pick.itemId,
			{
				itemId: pick.itemId,
				position: pick.position,
				pending: pick.pending,
				reason: pick.reason,
			},
		]),
	);
	const claude = author === "claude";
	const reason = blankToNull(edits.reason);

	const siblings = (group: string) =>
		[...state.values()]
			.filter((pick) => groupOf(item(pick.itemId)) === group)
			.sort((a, b) => a.position - b.position || a.itemId - b.itemId);
	const childrenOf = (parentId: number) =>
		[...state.values()].filter(
			(pick) => item(pick.itemId).parentId === parentId,
		);

	/** Inserts a pick at `index` among its siblings and renumbers them. */
	function insert(pick: PickState, index: number) {
		const group = siblings(groupOf(item(pick.itemId)));
		group.splice(index, 0, pick);
		group.forEach((sibling, at) => {
			sibling.position = at;
		});
		state.set(pick.itemId, pick);
	}

	function add(
		itemId: number,
		after: number | null | undefined,
		withBullets: boolean,
	) {
		const wanted = item(itemId);
		const existing = state.get(itemId);
		if (existing) {
			// Adding back what Claude proposed to remove, or settling a mark as
			// Yuri leaves it.
			if (existing.pending === "removed" || (!claude && existing.pending)) {
				existing.pending = null;
				existing.reason = null;
			}
		} else {
			if (wanted.parentId !== null) {
				// A bullet comes with its experience or project.
				add(wanted.parentId, undefined, false);
			}
			const group = siblings(groupOf(wanted));
			let index: number;
			if (after === undefined) {
				// After the last picked sibling that comes before it in the library.
				const preceding = group.filter((sibling) => {
					const other = item(sibling.itemId);
					return (
						other.position < wanted.position ||
						(other.position === wanted.position && other.id < wanted.id)
					);
				});
				const last = preceding[preceding.length - 1];
				index = last === undefined ? 0 : group.indexOf(last) + 1;
			} else if (after === null) {
				index = 0;
			} else {
				const at = group.findIndex((sibling) => sibling.itemId === after);
				if (at < 0) {
					throw new CvInputError(
						`"${item(itemId).slug}" cannot go after "${items.get(after)?.slug ?? after}": it is not a ${wanted.kind === "bullet" ? "bullet of the same experience or project" : `${wanted.kind} this CV picks`}.`,
					);
				}
				index = at + 1;
			}
			insert(
				{
					itemId,
					position: 0,
					pending: claude ? "added" : null,
					reason: claude ? reason : null,
				},
				index,
			);
		}
		if (
			withBullets &&
			(wanted.kind === "experience" || wanted.kind === "project")
		) {
			for (const bullet of [...items.values()]
				.filter((other) => other.parentId === itemId)
				.sort((a, b) => a.position - b.position || a.id - b.id)) {
				add(bullet.id, undefined, false);
			}
		}
	}

	function remove(itemId: number) {
		const pick = state.get(itemId);
		if (!pick) return;
		for (const member of [pick, ...childrenOf(itemId)]) {
			if (!claude || member.pending === "added") {
				// Yuri's removal is final, and Claude's removal of what it added
				// is a take-back.
				state.delete(member.itemId);
			} else if (member.pending === null) {
				member.pending = "removed";
				member.reason = reason;
			}
		}
		// A pick that went away cannot leave bullets behind.
		if (!state.has(itemId)) {
			for (const child of childrenOf(itemId)) state.delete(child.itemId);
		}
	}

	for (const itemId of edits.remove ?? []) remove(itemId);
	for (const entry of edits.add ?? []) {
		add(entry.itemId, entry.after, entry.withBullets === true);
	}

	// Reorder: the named picks take, in the given order, the places the named
	// picks of the same group had.
	for (const group of new Set(
		(edits.order ?? []).flatMap((id) => {
			const pick = state.get(id);
			return pick ? [groupOf(item(id))] : [];
		}),
	)) {
		const named = (edits.order ?? []).filter(
			(id) => state.has(id) && groupOf(item(id)) === group,
		);
		const places = named
			.map((id) => (state.get(id) as PickState).position)
			.sort((a, b) => a - b);
		named.forEach((id, at) => {
			(state.get(id) as PickState).position = places[at] as number;
		});
	}

	// Write the difference.
	let changed = false;
	for (const [itemId, row] of before) {
		if (!state.has(itemId)) {
			await tx.delete(cvPicks).where(eq(cvPicks.id, row.id));
			changed = true;
		}
	}
	for (const pick of state.values()) {
		const row = before.get(pick.itemId);
		if (!row) {
			await tx.insert(cvPicks).values({ versionId, ...pick });
			changed = true;
		} else if (
			row.position !== pick.position ||
			row.pending !== pick.pending ||
			row.reason !== pick.reason
		) {
			await tx
				.update(cvPicks)
				.set({
					position: pick.position,
					pending: pick.pending,
					reason: pick.reason,
				})
				.where(eq(cvPicks.id, row.id));
			changed = true;
		}
	}
	return changed;
}

/** Marks a CV as changed: the time, and Claude's change needs Yuri's approval. */
export async function touchVersion(
	tx: Db,
	versionId: number,
	now: Date,
	author: Author,
) {
	await tx
		.update(cvVersions)
		.set({
			updatedAt: now,
			...(author === "claude" ? { needsApproval: true } : {}),
		})
		.where(eq(cvVersions.id, versionId));
}

async function loadRow(db: Db, id: number): Promise<VersionRow> {
	const [row] = await db
		.select()
		.from(cvVersions)
		.where(eq(cvVersions.id, id))
		.for("update");
	if (!row) throw new CvNotFoundError(`No CV with ID ${id}.`);
	return row;
}

const itemNotFound = (ref: Ref) =>
	new CvNotFoundError(
		typeof ref === "number" || refNumber(ref) !== null
			? `No CV item ${ref}.`
			: `No CV item with the id "${ref}".`,
	);

/** The numbers of items given by number or readable id; one that does not exist is `CvNotFoundError`. */
async function itemNumbers(db: Db, refs: readonly Ref[]): Promise<number[]> {
	if (refs.length === 0) return [];
	const rows = await db
		.select({ id: cvItems.id, slug: cvItems.slug })
		.from(cvItems);
	const ids = new Set(rows.map((row) => row.id));
	const bySlug = new Map(rows.map((row) => [row.slug, row.id]));
	return refs.map((ref) => {
		const number = refNumber(ref);
		const id =
			number !== null
				? ids.has(number)
					? number
					: undefined
				: bySlug.get(ref as string);
		if (id === undefined) throw itemNotFound(ref);
		return id;
	});
}

export type SetPicksInput = {
	/** Library items to pick, each after a sibling it names or at its natural place. */
	add?: {
		item: Ref;
		/** A sibling the item goes after; `null` makes it the first. */
		after?: Ref | null;
		/** For an experience or a project: also pick its bullets. */
		withBullets?: boolean;
	}[];
	/** Items to unpick; an experience or a project takes its bullets with it. */
	remove?: Ref[];
	/** Picks to put in this order among their siblings. */
	order?: Ref[];
	/** Claude's one line on why, kept on each mark. */
	reason?: string | null;
};

/**
 * Adds, removes and reorders the picks of a CV, in that order: removes first,
 * then adds, then the order. By Yuri it applies at once. By Claude an added
 * pick is marked `added`, a removed one stays marked `removed`, and the CV
 * needs approval. Returns the CV, or null when it is missing.
 */
export async function setPicks(
	db: Db,
	versionId: number,
	input: SetPicksInput,
	now: Date,
	author: Author,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!row) return null;
		const adds = await itemNumbers(
			tx,
			(input.add ?? []).map((entry) => entry.item),
		);
		const afters = await itemNumbers(
			tx,
			(input.add ?? []).flatMap((entry) =>
				entry.after === undefined || entry.after === null ? [] : [entry.after],
			),
		);
		let nextAfter = 0;
		const changed = await applyPicks(
			tx,
			versionId,
			{
				add: (input.add ?? []).map((entry, index) => ({
					itemId: adds[index] as number,
					after:
						entry.after === undefined
							? undefined
							: entry.after === null
								? null
								: (afters[nextAfter++] as number),
					withBullets: entry.withBullets,
				})),
				remove: await itemNumbers(tx, input.remove ?? []),
				order: await itemNumbers(tx, input.order ?? []),
				reason: input.reason,
			},
			author,
		);
		if (changed) await touchVersion(tx, versionId, now, author);
		return getVersion(tx, versionId);
	});
}

// Creating, forking, changing, deleting ---------------------------------------

export type CreateVersionInput = {
	/** Trimmed, not blank, not used by another CV. */
	name: string;
	/** Fork: copy this CV's picks (marks included), template and section settings. */
	fromVersionId?: number;
	/** Library items to pick, in this order, by number or readable id. */
	itemIds?: Ref[];
	/** With `itemIds`: also pick the bullets of a picked experience or project. */
	withBullets?: boolean;
	submissionId?: number | null;
	/** What the posting asks for and the gaps, written by the agent. */
	brief?: string | null;
	/** Claude's one line on why, kept on the picks it adds. */
	reason?: string | null;
};

async function checkName(db: Db, name: string, exceptId?: number) {
	if (name === "") throw new CvInputError("The name must not be blank.");
	const [taken] = await db
		.select({ id: cvVersions.id })
		.from(cvVersions)
		.where(eq(cvVersions.name, name));
	if (taken && taken.id !== exceptId) {
		throw new CvConflictError(`A CV is already named "${name}".`);
	}
}

/**
 * Makes a CV: a fork of another (same picks, marks, template and section
 * settings), or one that picks the given items in order, or an empty one. By
 * Claude the new CV needs approval.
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
		const itemIds = await itemNumbers(tx, input.itemIds ?? []);
		const source =
			input.fromVersionId === undefined
				? undefined
				: (
						await tx
							.select()
							.from(cvVersions)
							.where(eq(cvVersions.id, input.fromVersionId))
					)[0];
		if (input.fromVersionId !== undefined && !source) {
			throw new CvNotFoundError(`No CV with ID ${input.fromVersionId}.`);
		}
		const [created] = await tx
			.insert(cvVersions)
			.values({
				name,
				submissionId: input.submissionId ?? null,
				createdBy: author,
				brief: blankToNull(input.brief),
				fromVersionId: source?.id ?? null,
				template: source?.template ?? "site",
				needsApproval: author === "claude" || source?.needsApproval === true,
				skillsTitle: source?.skillsTitle,
				skillsMinWeight: source?.skillsMinWeight,
				projectsTitle: source?.projectsTitle,
				experienceTitle: source?.experienceTitle,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		if (!created) throw new Error("The CV was not stored.");
		if (source) {
			const picks = await tx
				.select()
				.from(cvPicks)
				.where(eq(cvPicks.versionId, source.id));
			if (picks.length > 0) {
				await tx.insert(cvPicks).values(
					picks.map((pick) => ({
						versionId: created.id,
						itemId: pick.itemId,
						position: pick.position,
						pending: pick.pending,
						reason: pick.reason,
					})),
				);
			}
		} else if (itemIds.length > 0) {
			// In the order given: each item goes after the one given before it
			// with the same kind (or the same parent, for a bullet).
			const rows = new Map(
				(
					await tx.select().from(cvItems).where(inArray(cvItems.id, itemIds))
				).map((row) => [row.id, row]),
			);
			const last = new Map<string, number>();
			await applyPicks(
				tx,
				created.id,
				{
					add: [...new Set(itemIds)].map((itemId) => {
						const row = rows.get(itemId) as ItemRow;
						const group = groupOf(row);
						const after = last.get(group) ?? null;
						last.set(group, itemId);
						return { itemId, after, withBullets: input.withBullets };
					}),
					reason: input.reason,
				},
				author,
			);
		}
		const result = await getVersion(tx, created.id);
		if (!result) throw new Error("The CV was not stored.");
		return result;
	});
}

export type VersionChanges = {
	name?: string;
	/** Null clears the link. */
	submissionId?: number | null;
	/** What the posting asks for and the gaps; null or blank clears it. */
	brief?: string | null;
	template?: TemplateName;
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
 * Renames a CV, links it to a submission, changes its brief, its template or
 * its section settings. By Claude a change of the template or the section
 * settings needs Yuri's approval. Returns the CV, or null when it is missing.
 */
export async function updateVersion(
	db: Db,
	versionId: number,
	changes: VersionChanges,
	now: Date,
	author: Author,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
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
			const brief = blankToNull(changes.brief);
			if (brief !== version.brief) set.brief = brief;
		}
		if (
			changes.submissionId !== undefined &&
			changes.submissionId !== version.submissionId
		) {
			set.submissionId = changes.submissionId;
		}
		let needsYuri = false;
		if (
			changes.template !== undefined &&
			changes.template !== version.template
		) {
			if (!TEMPLATE_NAMES.includes(changes.template)) {
				throw new CvInputError(
					`The template is one of ${TEMPLATE_NAMES.join(", ")}.`,
				);
			}
			set.template = changes.template;
			needsYuri = true;
		}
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
			if (next !== version[field]) {
				Object.assign(set, { [field]: next });
				needsYuri = true;
			}
		}
		if (Object.keys(set).length > 0) {
			await tx
				.update(cvVersions)
				.set({
					...set,
					...(needsYuri && author === "claude" ? { needsApproval: true } : {}),
					updatedAt: now,
				})
				.where(eq(cvVersions.id, versionId));
		}
		return getVersion(tx, versionId);
	});
}

/** Deletes a CV with its picks. Snapshots of it stay. Returns false when it is missing. */
export async function deleteVersion(db: Db, id: number): Promise<boolean> {
	const deleted = await db
		.delete(cvVersions)
		.where(eq(cvVersions.id, id))
		.returning({ id: cvVersions.id });
	return deleted.length > 0;
}

// A new wording of an item -----------------------------------------------------

/**
 * Puts `newId` in the place of `oldId` among the picks of a CV. By Claude the
 * old pick is marked `removed` and the new one `added` (a pick Claude had
 * added itself is simply replaced). Returns false when the CV does not pick
 * `oldId`. Does not mark the CV as changed.
 */
export async function swapPick(
	tx: Db,
	versionId: number,
	oldId: number,
	newId: number,
	reason: string | null,
	author: Author,
): Promise<boolean> {
	const [oldPick] = await tx
		.select()
		.from(cvPicks)
		.where(and(eq(cvPicks.versionId, versionId), eq(cvPicks.itemId, oldId)));
	if (!oldPick) return false;
	const [already] = await tx
		.select({ id: cvPicks.id })
		.from(cvPicks)
		.where(and(eq(cvPicks.versionId, versionId), eq(cvPicks.itemId, newId)));
	if (author === "claude" && oldPick.pending !== "added") {
		if (oldPick.pending === null) {
			await tx
				.update(cvPicks)
				.set({ pending: "removed", reason })
				.where(eq(cvPicks.id, oldPick.id));
		}
	} else {
		// Yuri's swap, or Claude's swap of a pick it had added itself.
		await tx.delete(cvPicks).where(eq(cvPicks.id, oldPick.id));
	}
	if (!already) {
		await tx.insert(cvPicks).values({
			versionId,
			itemId: newId,
			position: oldPick.position,
			pending: author === "claude" ? "added" : null,
			reason: author === "claude" ? reason : null,
		});
	}
	return true;
}

export type NewItemVersionInput = ItemVersionInput & {
	/** The item to copy, by number or readable id. */
	id: Ref;
	/** Swap the pick in this CV: the new item takes the old one's place. */
	inVersionId?: number;
	/** Claude's one line on why, for the swap. */
	reason?: string | null;
};

/**
 * Makes a new version of an item (`cv.newItemVersion`); with `inVersionId`,
 * the CV picks the new one in the old one's place. By Claude the old pick is
 * marked `removed` and the new one `added`, and the CV needs approval.
 */
export async function newItemVersion(
	db: Db,
	input: NewItemVersionInput,
	now: Date,
	author: Author,
): Promise<{ item: LibraryItem; version: StoredVersion | null }> {
	const { id, inVersionId, reason, ...changes } = input;
	return db.transaction(async (tx) => {
		if (inVersionId !== undefined) await loadRow(tx, inVersionId);
		const created = await createItemVersion(tx, id, changes, now, author);
		const [item] = await toLibraryItems(tx, [created]);
		if (!item) throw new Error("The CV item was not stored.");
		if (inVersionId === undefined) return { item, version: null };

		const oldId = await findItemId(tx, id);
		if (oldId === null) throw itemNotFound(id);
		const swapped = await swapPick(
			tx,
			inVersionId,
			oldId,
			created.id,
			blankToNull(reason),
			author,
		);
		if (!swapped) {
			throw new CvInputError(
				`"${id}" is not picked by that CV, so there is no pick to swap; use cv.setPicks to add "${created.slug}".`,
			);
		}
		await touchVersion(tx, inVersionId, now, author);
		return { item, version: await getVersion(tx, inVersionId) };
	});
}

// Review ------------------------------------------------------------------------

export type ReviewInput =
	| { decisions: { item: Ref; decision: "accept" | "reject" }[] }
	| { all: "accept" };

/**
 * Yuri settles the marks Claude left. Accept keeps an added pick and deletes a
 * removed one; reject does the reverse. A deleted pick takes its bullets with
 * it. When no mark is left the CV no longer needs approval; `all: "accept"`
 * settles every mark and clears the approval even when no mark is left (an
 * order or a template Claude changed). Returns the CV, or null when missing.
 */
export async function reviewVersion(
	db: Db,
	versionId: number,
	input: ReviewInput,
	now: Date,
): Promise<StoredVersion | null> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ id: cvVersions.id })
			.from(cvVersions)
			.where(eq(cvVersions.id, versionId))
			.for("update");
		if (!row) return null;
		const picks = await tx
			.select({ pick: cvPicks, parentId: cvItems.parentId, slug: cvItems.slug })
			.from(cvPicks)
			.innerJoin(cvItems, eq(cvItems.id, cvPicks.itemId))
			.where(eq(cvPicks.versionId, versionId));

		const decisions =
			"all" in input
				? picks.flatMap(({ pick }) =>
						pick.pending === null
							? []
							: [
									{
										itemId: pick.itemId,
										decision: "accept" as const,
									},
								],
					)
				: await Promise.all(
						input.decisions.map(async (entry) => ({
							itemId: (await itemNumbers(tx, [entry.item]))[0] as number,
							decision: entry.decision,
						})),
					);

		const doomed = new Set<number>();
		const settled = new Set<number>();
		for (const { itemId, decision } of decisions) {
			const found = picks.find(({ pick }) => pick.itemId === itemId);
			if (!found || found.pick.pending === null) {
				throw new CvInputError(
					`"${found?.slug ?? itemId}" has nothing to review: it is not marked as added or removed by Claude.`,
				);
			}
			const keep = (decision === "accept") === (found.pick.pending === "added");
			if (keep) settled.add(found.pick.id);
			else doomed.add(itemId);
		}
		// A deleted pick takes its bullets with it.
		for (const { pick, parentId } of picks) {
			if (parentId !== null && doomed.has(parentId)) doomed.add(pick.itemId);
		}
		const doomedIds = picks
			.filter(({ pick }) => doomed.has(pick.itemId))
			.map(({ pick }) => pick.id);
		if (doomedIds.length > 0) {
			await tx.delete(cvPicks).where(inArray(cvPicks.id, doomedIds));
		}
		const cleared = [...settled].filter((id) => !doomedIds.includes(id));
		if (cleared.length > 0) {
			await tx
				.update(cvPicks)
				.set({ pending: null, reason: null })
				.where(inArray(cvPicks.id, cleared));
		}
		const left = picks.filter(
			({ pick }) =>
				pick.pending !== null &&
				!settled.has(pick.id) &&
				!doomedIds.includes(pick.id),
		).length;
		await tx
			.update(cvVersions)
			.set({
				updatedAt: now,
				...("all" in input || left === 0 ? { needsApproval: false } : {}),
			})
			.where(eq(cvVersions.id, versionId));
		return getVersion(tx, versionId);
	});
}
