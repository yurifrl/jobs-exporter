// Merging one CV version (the source) into another (the target). See "Fork and
// merge (S54)" in docs/designs/submission-manager-sm7.md.
//
// The merge brings what the source changed since the merge base into a new
// revision of the target. Every entry it changes is a pending change (whoever
// runs the merge), compared with the target revision the merge started from,
// so reject gives back the target's own state. The planning is pure (entries
// in, a plan out) and the dry run is that plan without the writing.

import { eq } from "drizzle-orm";
import { matchItems } from "./compare.ts";
import {
	CONTENT_FIELDS,
	type ContentField,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	type Db,
	freeSlug,
	slugFrom,
} from "./pool.ts";
import {
	type Author,
	cvItems,
	cvMerges,
	cvRevisionItems,
	cvRevisions,
	cvVersions,
} from "./tables.ts";
import {
	copyItems,
	insertRevision,
	loadItemsOf,
	newestRevision,
	touch,
	type VersionItem,
} from "./versions.ts";

export type MergeInput = {
	/** The version that receives the changes. */
	targetVersionId: number;
	/** The version the changes come from. */
	sourceVersionId: number;
	/** Plan and report, write nothing. */
	dryRun?: boolean;
};

/** One entry the merge changes (or would change). */
export type MergeEntry = {
	/** The readable id of the entry: the target's, or the source's for an added one. */
	slug: string;
	change: "reworded" | "added" | "removed" | "moved" | "archived" | "shown";
	/** The target had its own text for the entry too (both sides changed it). */
	conflict: boolean;
};

export type MergeResult = {
	targetVersionId: number;
	targetVersionName: string;
	sourceVersionId: number;
	sourceVersionName: string;
	/** The source revision the merge reads: its newest. */
	sourceRevisionNumber: number;
	/** What the source's changes were measured from. */
	base: {
		kind: "merge" | "fork" | "ancestor" | "none";
		/** The number of the base revision, in its own version; null for none. */
		revisionNumber: number | null;
		versionName: string | null;
	};
	/** The target's new revision; null for a dry run, and when nothing changes. */
	revisionNumber: number | null;
	dryRun: boolean;
	counts: {
		reworded: number;
		added: number;
		removed: number;
		moved: number;
		archived: number;
		shown: number;
	};
	/** Entries where the target had its own text too. */
	conflicts: number;
	/** Entries left alone: the target dropped them, or has no place for them. */
	skipped: number;
	/** Entries whose only difference is pool text (the source updated from the pool): use "Update from pool". */
	poolOnly: number;
	/** Set when the merge is refused: one side has changes waiting for review. */
	blocked: string | null;
	entries: MergeEntry[];
	/** One sentence saying what happened. */
	message: string;
};

// The merge base ---------------------------------------------------------

type Context = {
	versions: {
		id: number;
		name: string;
		fromVersionId: number | null;
		fromRevisionId: number | null;
	}[];
	revisions: { id: number; versionId: number; number: number }[];
	merges: {
		id: number;
		targetVersionId: number;
		sourceVersionId: number;
		sourceRevisionId: number | null;
		targetRevisionId: number | null;
	}[];
};

/** The small tables a base is decided from, in three queries. */
async function loadContext(db: Db): Promise<Context> {
	return {
		versions: await db
			.select({
				id: cvVersions.id,
				name: cvVersions.name,
				fromVersionId: cvVersions.fromVersionId,
				fromRevisionId: cvVersions.fromRevisionId,
			})
			.from(cvVersions),
		revisions: await db
			.select({
				id: cvRevisions.id,
				versionId: cvRevisions.versionId,
				number: cvRevisions.number,
			})
			.from(cvRevisions),
		merges: await db
			.select({
				id: cvMerges.id,
				targetVersionId: cvMerges.targetVersionId,
				sourceVersionId: cvMerges.sourceVersionId,
				sourceRevisionId: cvMerges.sourceRevisionId,
				targetRevisionId: cvMerges.targetRevisionId,
			})
			.from(cvMerges),
	};
}

type Base = {
	kind: MergeResult["base"]["kind"];
	revisionId: number | null;
};

/**
 * The revision the source's changes are measured from: the revision the last
 * merge between the two versions, in either direction, brought in (the
 * source's own when it went into the target, the target's when it went into
 * the source: either way the state both had then), so a change merged one way
 * is not proposed back the other way and nothing the other side never saw is
 * passed over; else the revision at which one was forked from the other; else
 * the nearest common ancestor, through "made from"; else none. A recorded
 * revision that no longer exists is none.
 */
function baseOf(ctx: Context, targetId: number, sourceId: number): Base {
	const none: Base = { kind: "none", revisionId: null };
	const revisionOf = new Map(ctx.revisions.map((r) => [r.id, r]));
	const last = ctx.merges
		.filter(
			(m) =>
				(m.targetVersionId === targetId && m.sourceVersionId === sourceId) ||
				(m.targetVersionId === sourceId && m.sourceVersionId === targetId),
		)
		.sort((a, b) => b.id - a.id)[0];
	if (last) {
		return last.sourceRevisionId !== null &&
			revisionOf.has(last.sourceRevisionId)
			? { kind: "merge", revisionId: last.sourceRevisionId }
			: none;
	}

	// A version and the versions it was made from, nearest first; `via` is the
	// revision of that version the one before it in the chain copied.
	const byId = new Map(ctx.versions.map((v) => [v.id, v]));
	const chain = (id: number) => {
		const found: { versionId: number; via: number | null }[] = [
			{ versionId: id, via: null },
		];
		const seen = new Set([id]);
		for (let v = byId.get(id); v && v.fromVersionId !== null; ) {
			if (seen.has(v.fromVersionId)) break;
			seen.add(v.fromVersionId);
			found.push({ versionId: v.fromVersionId, via: v.fromRevisionId });
			v = byId.get(v.fromVersionId);
		}
		return found;
	};
	const targetChain = chain(targetId);
	const sourceChain = chain(sourceId);
	for (const [i, node] of targetChain.entries()) {
		const j = sourceChain.findIndex((s) => s.versionId === node.versionId);
		if (j < 0) continue;
		// Each side forked from the ancestor at some revision; the older one
		// leaves nothing out.
		const candidates = [node.via, sourceChain[j]?.via ?? null]
			.flatMap((id) => (id === null ? [] : [revisionOf.get(id)]))
			.flatMap((r) => (r === undefined ? [] : [r]))
			.sort((a, b) => a.number - b.number);
		const oldest = candidates[0];
		if (oldest === undefined) return none;
		return {
			kind: i + j === 1 ? "fork" : "ancestor",
			revisionId: oldest.id,
		};
	}
	return none;
}

// The plan ---------------------------------------------------------------

type Values = Partial<Record<ContentField, string | number | null>>;

type Plan = {
	entries: MergeEntry[];
	counts: MergeResult["counts"];
	skipped: number;
	poolOnly: number;
	/** The target's entries as they end up, and the new ones (negative IDs). */
	work: VersionItem[];
	/** Effective values to give an existing entry, by its ID in the target. */
	edits: Map<number, Values>;
	/** The setting (archived or shown) to give an existing entry, by its ID in the target. */
	settings: Map<number, boolean>;
	/** Entries that become pending, by ID in `work`, with whether both sides changed them. */
	marks: Map<number, { removed: boolean; conflict: boolean }>;
	/** The new entries, in the order they were added. */
	created: { work: VersionItem; freshKey: boolean }[];
};

/** A blank text and none are the same. */
const same = (a: string | number | null, b: string | number | null) =>
	a === b || ((a === null || a === "") && (b === null || b === ""));

const differs = (a: VersionItem, b: VersionItem, field: ContentField) =>
	!same(a[field], b[field]);

/**
 * The entries that share a parent and a kind with `item`, in the order they
 * are stored (position, then ID). A skill's weight does not count: the merge
 * moves what was moved, not what a weight change reorders in a render.
 */
function siblingsOf(items: VersionItem[], item: VersionItem): VersionItem[] {
	return items
		.filter((o) => o.kind === item.kind && o.parentId === item.parentId)
		.sort((a, b) => a.position - b.position || a.id - b.id);
}

/**
 * Whether `a` stands where `b` stands, as far as the entries both lists have
 * go: under the mate of its parent, and after the mate of the nearest earlier
 * sibling that has one.
 */
function sameSpot(
	a: VersionItem,
	aItems: VersionItem[],
	aToB: ReadonlyMap<VersionItem, VersionItem>,
	b: VersionItem,
	bItems: VersionItem[],
): boolean {
	const parentA =
		a.parentId === null
			? null
			: (aItems.find((o) => o.id === a.parentId) ?? null);
	const parentB =
		b.parentId === null
			? null
			: (bItems.find((o) => o.id === b.parentId) ?? null);
	if (parentA !== null) {
		const mapped = aToB.get(parentA);
		// Its parent has no mate: there is nothing to compare with.
		if (mapped === undefined) return true;
		if (mapped !== parentB) return false;
	} else if (parentB !== null) {
		return false;
	}
	const mates = new Set(aToB.values());
	const sibsA = siblingsOf(aItems, a);
	const earlierA = sibsA
		.slice(0, sibsA.indexOf(a))
		.reverse()
		.find((o) => {
			const mate = aToB.get(o);
			return (
				mate !== undefined &&
				mate.kind === b.kind &&
				mate.parentId === b.parentId
			);
		});
	const sibsB = siblingsOf(bItems, b);
	const earlierB = sibsB
		.slice(0, sibsB.indexOf(b))
		.reverse()
		.find((o) => mates.has(o));
	return (
		(earlierA === undefined ? null : aToB.get(earlierA)) === (earlierB ?? null)
	);
}

/**
 * Puts `item` (already in `work`) under `parentId` after `anchor`, or first,
 * and numbers the group again from 0.
 */
function place(
	work: VersionItem[],
	item: VersionItem,
	parentId: number | null,
	anchor: VersionItem | null,
) {
	item.parentId = parentId;
	const group = siblingsOf(work, item).filter((o) => o !== item);
	const at = anchor === null ? 0 : group.indexOf(anchor) + 1;
	group.splice(at, 0, item);
	group.forEach((o, index) => {
		o.position = index;
	});
}

/** What the merge would do, from the entries of the three revisions. Pure. */
function planMerge(input: {
	source: VersionItem[];
	/** The base revision's entries; null when there is no base. */
	base: VersionItem[] | null;
	target: VersionItem[];
	/** The ids an added entry that exists only in a version must not take. */
	taken: ReadonlySet<string>;
	/** The target revision the merge starts from. */
	targetRevisionId: number;
}): Plan {
	// An entry proposed for removal is still there as far as the merge goes.
	const present = (items: VersionItem[]) =>
		items.map((item) => (item.removed ? { ...item, removed: false } : item));
	const source = present(input.source);
	const work = input.target.map((item) => ({ ...item }));
	const noBase = input.base === null;
	// With no base every difference is the source's: the base is the target.
	const base = noBase
		? input.target.map((item) => ({ ...item, removed: false }))
		: present(input.base as VersionItem[]);

	const plan: Plan = {
		entries: [],
		counts: {
			reworded: 0,
			added: 0,
			removed: 0,
			moved: 0,
			archived: 0,
			shown: 0,
		},
		skipped: 0,
		poolOnly: 0,
		work,
		edits: new Map(),
		settings: new Map(),
		marks: new Map(),
		created: [],
	};
	const baseMates = matchItems(source, base);
	const workOf = new Map(matchItems(source, work));
	const keys = new Set(work.map((item) => item.entryKey));
	const taken = new Set([...input.taken, ...work.map((item) => item.slug)]);
	let temporary = 0;

	const note = (
		slug: string,
		change: MergeEntry["change"],
		conflict: boolean,
	) => {
		plan.entries.push({ slug, change, conflict });
		plan.counts[change] += 1;
	};
	const mark = (item: VersionItem, removed: boolean, conflict: boolean) => {
		const before = plan.marks.get(item.id);
		plan.marks.set(item.id, {
			removed: removed || (before?.removed ?? false),
			conflict: conflict || (before?.conflict ?? false),
		});
	};
	/** The entry of `work` the source's nearest earlier sibling is, for a place under `parentId`. */
	const anchorFor = (entry: VersionItem, parentId: number | null) => {
		const siblings = siblingsOf(source, entry);
		return (
			siblings
				.slice(0, siblings.indexOf(entry))
				.reverse()
				.map((o) => workOf.get(o))
				.find(
					(w): w is VersionItem =>
						w !== undefined && w.kind === entry.kind && w.parentId === parentId,
				) ?? null
		);
	};
	const parentOf = (entry: VersionItem) =>
		entry.parentId === null
			? null
			: (source.find((o) => o.id === entry.parentId) ?? null);

	// What the source removed: in the base, and not in the source any more. An
	// entry goes with its bullets, the target's own ones too. This comes first,
	// so that nothing else the merge does touches an entry that goes.
	if (!noBase) {
		const inSource = new Set(baseMates.values());
		const removedByBase = matchItems(
			base.filter((item) => !inSource.has(item)),
			work,
		);
		for (const [was, mate] of removedByBase) {
			if (mate.review === "pending") {
				plan.skipped += 1;
				continue;
			}
			const conflict = CONTENT_FIELDS.some((field) =>
				differs(mate, was, field),
			);
			for (const row of [mate, ...work.filter((o) => o.parentId === mate.id)]) {
				if (row.review === "pending" || plan.marks.has(row.id)) continue;
				mark(row, true, row === mate && conflict);
				note(row.slug, "removed", row === mate && conflict);
			}
		}
	}

	for (const entry of source) {
		const was = baseMates.get(entry);
		const mate = workOf.get(entry);
		const changed = CONTENT_FIELDS.filter((field) =>
			was === undefined ? true : differs(entry, was, field),
		);
		// A field the source has no edit of and that differs from the base's only
		// by pool text came from its "Update from pool": the target takes pool
		// text from its own update. Where the base had an edit and the source
		// has none, the source reverted to the pool.
		const ownText = (field: ContentField) =>
			entry.itemId === null || entry.overridden.includes(field);
		const poolFields =
			was === undefined
				? []
				: changed.filter(
						(field) => !ownText(field) && !was.overridden.includes(field),
					);
		const fields = changed.filter((field) => !poolFields.includes(field));
		const moved =
			was !== undefined &&
			fields.length === 0 &&
			!sameSpot(entry, source, baseMates, was, base);
		// The source archived or showed the entry since the base.
		const setting = was !== undefined && entry.archived !== was.archived;
		if (was !== undefined && fields.length === 0 && !moved && !setting) {
			if (poolFields.length > 0) plan.poolOnly += 1;
			continue;
		}
		// Unreviewed text does not travel (only a count of what is to come meets it).
		if (entry.review === "pending") {
			plan.skipped += 1;
			continue;
		}

		if (mate === undefined) {
			// The target dropped an entry both had: left alone.
			if (was !== undefined) {
				plan.skipped += 1;
				continue;
			}
			// Only the source has it: it is added.
			const parent = parentOf(entry);
			const parentWork = parent === null ? null : workOf.get(parent);
			if (
				parent !== null &&
				(parentWork === undefined ||
					parentWork === null ||
					plan.marks.get(parentWork.id)?.removed)
			) {
				plan.skipped += 1;
				continue;
			}
			temporary -= 1;
			let slug = entry.slug;
			if (entry.itemId === null && taken.has(slug)) {
				slug = freeSlug(slugFrom(entry.kind, entry.title, entry.text), taken);
			}
			if (entry.itemId === null) taken.add(slug);
			const created: VersionItem = {
				...entry,
				id: temporary,
				slug,
				parentId: null,
				position: 0,
				review: "pending",
				reason: null,
				removed: false,
				baseChanged: false,
				reviewBaseRevisionId: input.targetRevisionId,
				change: null,
				before: null,
				usedIn: 0,
			};
			const freshKey = keys.has(entry.entryKey);
			keys.add(entry.entryKey);
			work.push(created);
			place(
				work,
				created,
				parentWork?.id ?? null,
				anchorFor(entry, parentWork?.id ?? null),
			);
			workOf.set(entry, created);
			plan.created.push({ work: created, freshKey });
			mark(created, false, false);
			note(entry.slug, "added", false);
			continue;
		}

		// The target has the entry. One that goes, or already waits, is left.
		if (plan.marks.get(mate.id)?.removed) continue;
		if (mate.review === "pending") {
			plan.skipped += 1;
			continue;
		}
		// Without a base the target's own text is the only thing to compare with:
		// every rewording is a conflict.
		const conflict =
			noBase ||
			was === undefined ||
			CONTENT_FIELDS.some((field) => differs(mate, was, field));
		const values: Values = {};
		let unwritable = 0;
		for (const field of fields) {
			// The source reverted to the pool where the base had an edit: so does the target.
			// An entry both added: only text the source wrote itself counts.
			if (was === undefined && !ownText(field)) continue;
			const revert = !ownText(field);
			const value = revert ? mate.base[field] : entry[field];
			if (same(value, mate[field])) continue;
			// A weight that is none cannot be an edit over a base that has one.
			if (field === "weight" && value === null && mate.base.weight !== null) {
				unwritable += 1;
				continue;
			}
			values[field] = value;
		}
		const edited = Object.keys(values) as ContentField[];
		if (edited.length > 0) {
			for (const field of edited) {
				Object.assign(mate, { [field]: values[field] });
			}
			plan.edits.set(mate.id, { ...plan.edits.get(mate.id), ...values });
			mark(mate, false, conflict);
			note(mate.slug, "reworded", conflict);
		} else if (unwritable > 0) {
			plan.skipped += 1;
		}
		if (setting && mate.archived !== entry.archived) {
			// Archiving is two-valued: both sides cannot have changed it to
			// different values, so only a merge with no base can tell nothing about
			// who did.
			const clash = noBase;
			mark(mate, false, clash);
			if (edited.length === 0 && !moved) {
				note(mate.slug, entry.archived ? "archived" : "shown", clash);
			}
			mate.archived = entry.archived;
			plan.settings.set(mate.id, entry.archived);
		}
		if (moved && was !== undefined) {
			const parent = parentOf(entry);
			const parentWork = parent === null ? null : workOf.get(parent);
			if (parent !== null && parentWork === undefined) continue;
			if (sameSpot(entry, source, workOf, mate, work)) continue;
			// Both sides moved it when the target's own place is not the base's.
			const own = input.target.find((o) => o.id === mate.id) as VersionItem;
			const both = !sameSpot(
				own,
				input.target,
				matchItems(input.target, base),
				was,
				base,
			);
			place(
				work,
				mate,
				parentWork?.id ?? null,
				anchorFor(entry, parentWork?.id ?? null),
			);
			mark(mate, false, both);
			note(mate.slug, "moved", both);
		}
	}
	return plan;
}

// The merge --------------------------------------------------------------

const sentence = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

/**
 * Merges the source version into the target. Writes one new revision of the
 * target (even when the author and frozen rules would have edited in place),
 * with the note "merge of <source> r<n>" and the caller as author, every
 * changed entry pending; and a `cv_merges` row. With nothing to bring it
 * writes neither, and says so. `dryRun` writes nothing. Throws
 * `CvNotFoundError` for a missing version and `CvInputError` for a merge of a
 * version into itself.
 */
export async function merge(
	db: Db,
	input: MergeInput,
	now: Date,
	author: Author,
): Promise<MergeResult> {
	const { targetVersionId, sourceVersionId } = input;
	if (targetVersionId === sourceVersionId) {
		throw new CvInputError("A version cannot be merged into itself.");
	}
	return db.transaction(async (tx) => {
		// The row lock: a merge, an edit and a freeze of the target do not interleave.
		const [target] = await tx
			.select()
			.from(cvVersions)
			.where(eq(cvVersions.id, targetVersionId))
			.for("update");
		if (!target) {
			throw new CvNotFoundError(`No CV version ${targetVersionId}.`);
		}
		const [source] = await tx
			.select()
			.from(cvVersions)
			.where(eq(cvVersions.id, sourceVersionId));
		if (!source) throw new CvNotFoundError(`No CV version ${sourceVersionId}.`);

		const ctx = await loadContext(tx);
		const base = baseOf(ctx, targetVersionId, sourceVersionId);
		const newest = await newestRevision(tx, targetVersionId);
		const sourceNewest = await newestRevision(tx, sourceVersionId);
		const loaded = await loadItemsOf(tx, [
			...new Set([
				newest.id,
				sourceNewest.id,
				...(base.revisionId === null ? [] : [base.revisionId]),
			]),
		]);
		const waiting = (id: number) =>
			(loaded.get(id) ?? []).filter((item) => item.review === "pending").length;
		const blockedBy = [
			{ name: target.name, count: waiting(newest.id) },
			{ name: source.name, count: waiting(sourceNewest.id) },
		].find((side) => side.count > 0);
		const blocked =
			blockedBy === undefined
				? null
				: `Review the ${blockedBy.count} ${blockedBy.count === 1 ? "change" : "changes"} waiting in ${blockedBy.name} first.`;
		// Nothing is left out for waiting: changes that wait would be passed over
		// for good, since the next merge starts after this one.
		if (blocked !== null && input.dryRun !== true) {
			throw new CvConflictError(blocked);
		}
		const taken = new Set(
			(await tx.select({ slug: cvItems.slug }).from(cvItems)).map(
				(row) => row.slug,
			),
		);
		const plan = planMerge({
			source: loaded.get(sourceNewest.id) ?? [],
			base:
				base.revisionId === null ? null : (loaded.get(base.revisionId) ?? []),
			target: loaded.get(newest.id) ?? [],
			taken,
			targetRevisionId: newest.id,
		});

		const conflicts = plan.entries.filter((e) => e.conflict).length;
		const baseRevision = ctx.revisions.find((r) => r.id === base.revisionId);
		const result: MergeResult = {
			targetVersionId,
			targetVersionName: target.name,
			sourceVersionId,
			sourceVersionName: source.name,
			sourceRevisionNumber: sourceNewest.number,
			base: {
				kind: base.kind,
				revisionNumber: baseRevision?.number ?? null,
				versionName:
					ctx.versions.find((v) => v.id === baseRevision?.versionId)?.name ??
					null,
			},
			revisionNumber: null,
			dryRun: input.dryRun === true,
			counts: plan.counts,
			conflicts,
			skipped: plan.skipped,
			poolOnly: plan.poolOnly,
			blocked,
			entries: plan.entries,
			message: "",
		};
		if (blocked !== null) {
			// A dry run only says so.
			return {
				...result,
				counts: {
					reworded: 0,
					added: 0,
					removed: 0,
					moved: 0,
					archived: 0,
					shown: 0,
				},
				conflicts: 0,
				skipped: 0,
				poolOnly: 0,
				entries: [],
				message: blocked,
			};
		}
		const total = plan.entries.length;
		if (total === 0) {
			result.message = `Nothing to merge: "${source.name}" r${sourceNewest.number} has no change that "${target.name}" lacks${plan.skipped > 0 ? ` (${sentence(plan.skipped, "entry was", "entries were")} left alone: ${target.name} dropped it or has no place for it)` : ""}${plan.poolOnly > 0 ? `; ${sentence(plan.poolOnly, "entry differs", "entries differ")} only by pool text: use Update from pool` : ""}.`;
			return result;
		}
		if (input.dryRun === true) {
			result.message = `Merging "${source.name}" r${sourceNewest.number} into "${target.name}" would change ${sentence(total, "entry", "entries")}${conflicts > 0 ? `, ${conflicts} of them with text of its own here` : ""}.`;
			return result;
		}

		const revision = await insertRevision(tx, {
			versionId: targetVersionId,
			number: newest.number + 1,
			note: `merge of ${source.name} r${sourceNewest.number}`,
			author,
			now,
			from: newest,
			reviewBaseRevisionId: author === "claude" ? newest.id : null,
		});
		const ids = await copyItems(tx, newest.id, revision.id);
		const rowOf = (workId: number) => ids.get(workId);

		const reasonOf = (conflict: boolean) =>
			`From ${source.name}.${conflict ? " This version had its own text." : ""}`;
		const pendingFor = (mark: { removed: boolean; conflict: boolean }) => ({
			review: "pending" as const,
			reason: reasonOf(mark.conflict),
			reviewBaseRevisionId: newest.id,
			...(mark.removed ? { removed: true } : {}),
		});

		// New entries first: a moved entry may go under one.
		const createdRow = new Map<number, number>();
		const parentRow = (parentId: number | null) =>
			parentId === null
				? null
				: parentId > 0
					? (rowOf(parentId) ?? null)
					: (createdRow.get(parentId) ?? null);
		for (const { work, freshKey } of plan.created) {
			const mark = plan.marks.get(work.id) as {
				removed: boolean;
				conflict: boolean;
			};
			const overrides = (field: ContentField) =>
				work.overridden.includes(field) ? work[field] : null;
			const [row] = await tx
				.insert(cvRevisionItems)
				.values({
					revisionId: revision.id,
					itemId: work.itemId,
					parentId: parentRow(work.parentId),
					kind: work.kind,
					position: work.position,
					baseTitle: work.base.title,
					baseText: work.base.text,
					baseLink: work.base.link,
					basePeriod: work.base.period,
					baseWeight: work.base.weight,
					overrideTitle: overrides("title") as string | null,
					overrideText: overrides("text") as string | null,
					overrideLink: overrides("link") as string | null,
					overridePeriod: overrides("period") as string | null,
					overrideWeight: overrides("weight") as number | null,
					archived: work.archived,
					...(freshKey ? {} : { entryKey: work.entryKey }),
					slug: work.itemId === null ? work.slug : null,
					...pendingFor(mark),
				})
				.returning({ id: cvRevisionItems.id });
			if (!row) throw new Error("The merged CV entry was not stored.");
			createdRow.set(work.id, row.id);
		}

		for (const item of plan.work) {
			if (item.id < 0) continue;
			const row = rowOf(item.id) as number;
			const original = loaded.get(newest.id)?.find((o) => o.id === item.id);
			const set: Partial<typeof cvRevisionItems.$inferInsert> = {};
			const edit = plan.edits.get(item.id);
			if (edit !== undefined && original) {
				for (const field of CONTENT_FIELDS) {
					if (!(field in edit)) continue;
					const value = edit[field] ?? null;
					const column = `${original.itemId === null ? "base" : "override"}${field[0]?.toUpperCase()}${field.slice(1)}`;
					if (original.itemId === null) {
						Object.assign(set, { [column]: value === "" ? null : value });
					} else if (field === "weight") {
						// A weight that is none cannot be an edit.
						if (value !== null) {
							Object.assign(set, {
								[column]: same(value, original.base.weight) ? null : value,
							});
						}
					} else {
						Object.assign(set, {
							[column]: same(value, original.base[field])
								? null
								: (value ?? ""),
						});
					}
				}
			}
			const setting = plan.settings.get(item.id);
			if (setting !== undefined) set.archived = setting;
			if (original && item.position !== original.position) {
				set.position = item.position;
			}
			if (original && item.parentId !== original.parentId) {
				set.parentId = parentRow(item.parentId);
			}
			const mark = plan.marks.get(item.id);
			if (mark) Object.assign(set, pendingFor(mark));
			if (Object.keys(set).length > 0) {
				await tx
					.update(cvRevisionItems)
					.set(set)
					.where(eq(cvRevisionItems.id, row));
			}
		}

		await tx.insert(cvMerges).values({
			targetVersionId,
			sourceVersionId,
			sourceRevisionId: sourceNewest.id,
			targetRevisionId: revision.id,
			createdAt: now,
		});
		await touch(tx, targetVersionId, now);
		result.revisionNumber = revision.number;
		result.message = `Merged "${source.name}" r${sourceNewest.number} into "${target.name}" as revision ${revision.number}: ${sentence(total, "change waits", "changes wait")} for Yuri's review.`;
		return result;
	});
}

/**
 * For each version that has a parent: how many changes merging the parent into
 * it would bring (`behindParent`) and merging it into the parent would bring
 * (`aheadOfParent`). Four queries and no more, whatever the number of
 * versions; the planning is in memory.
 */
export async function mergeDistances(
	db: Db,
): Promise<Map<number, { behindParent: number; aheadOfParent: number }>> {
	const ctx = await loadContext(db);
	const newest = new Map<number, number>();
	for (const r of [...ctx.revisions].sort((a, b) => a.number - b.number)) {
		newest.set(r.versionId, r.id);
	}
	const known = new Set(ctx.versions.map((v) => v.id));
	const pairs = ctx.versions.flatMap((child) =>
		child.fromVersionId !== null && known.has(child.fromVersionId)
			? [{ child: child.id, parent: child.fromVersionId }]
			: [],
	);
	const bases = new Map<string, Base>();
	const wanted = new Set<number>();
	for (const { child, parent } of pairs) {
		for (const [target, source] of [
			[child, parent],
			[parent, child],
		] as const) {
			const base = baseOf(ctx, target, source);
			bases.set(`${target}/${source}`, base);
			if (base.revisionId !== null) wanted.add(base.revisionId);
		}
		for (const id of [newest.get(child), newest.get(parent)]) {
			if (id !== undefined) wanted.add(id);
		}
	}
	const loaded = await loadItemsOf(db, [...wanted]);
	const total = (target: number, source: number) => {
		const base = bases.get(`${target}/${source}`) as Base;
		// Changes that wait count as what would come once they are reviewed.
		const unmarked = (items: VersionItem[] | undefined) =>
			(items ?? []).map((item) => ({ ...item, review: null }));
		const plan = planMerge({
			source: unmarked(loaded.get(newest.get(source) as number)),
			base:
				base.revisionId === null ? null : unmarked(loaded.get(base.revisionId)),
			target: unmarked(loaded.get(newest.get(target) as number)),
			taken: new Set(),
			targetRevisionId: newest.get(target) as number,
		});
		return plan.entries.length;
	};
	return new Map(
		pairs.map(({ child, parent }) => [
			child,
			{
				behindParent: total(child, parent),
				aheadOfParent: total(parent, child),
			},
		]),
	);
}
