// Database functions for the pool of CV items. See "Package packages/cv" in
// docs/designs/submission-manager-sm3.md.
//
// A missing row gives `null` or `false`. A bad input throws `CvInputError`;
// a row an input names that does not exist throws `CvNotFoundError`. Functions
// that write take the clock; none reads it. Nothing here reads another
// package's tables.

import { and, eq, inArray, isNotNull, isNull, max, ne, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import {
	type Author,
	cvItems,
	cvRevisionItems,
	cvRevisions,
	HEADER_LINES,
	KINDS,
	type Kind,
	MAX_WEIGHT,
	MIN_WEIGHT,
	SLUG_MAX,
	SLUG_MIN,
	SLUG_PATTERN,
} from "./tables.ts";

/** A connection or a transaction handle. */
export type Db = PgDatabase<PostgresJsQueryResultHKT>;

/** An input is not allowed: a message for Yuri or an agent. */
export class CvInputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CvInputError";
	}
}

/** An input names a row that does not exist. */
export class CvNotFoundError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CvNotFoundError";
	}
}

/** An input clashes with what is stored: a taken name, a version in use. */
export class CvConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CvConflictError";
	}
}

/** The five columns every kind draws from. */
export type Content = {
	title: string | null;
	text: string | null;
	link: string | null;
	period: string | null;
	weight: number | null;
};

export const CONTENT_FIELDS = [
	"title",
	"text",
	"link",
	"period",
	"weight",
] as const;
export type ContentField = (typeof CONTENT_FIELDS)[number];

export type PoolItem = typeof cvItems.$inferSelect;

const blank = (value: string | null) => value === null || value.trim() === "";

// Readable ids -------------------------------------------------------------

/** A pool item or an entry of a version, by its number or its readable id. */
export type Ref = number | string;

/** The number a reference holds when it is one: `7` or `"7"`. */
export function refNumber(ref: Ref): number | null {
	if (typeof ref === "number") return ref;
	return /^\d+$/.test(ref) ? Number(ref) : null;
}

/** `entry-12`: what an entry is called when it has no other id. */
export const RESERVED_SLUG = /^entry-\d+$/;

/**
 * Throws `CvInputError` when `slug` is not a valid readable id. A slug of
 * digits only is refused too, so it can never be taken for a number.
 */
export function checkSlug(slug: string, where: string) {
	const fits =
		SLUG_PATTERN.test(slug) &&
		slug.length >= SLUG_MIN &&
		slug.length <= SLUG_MAX &&
		/[a-z]/.test(slug) &&
		!RESERVED_SLUG.test(slug);
	if (!fits) {
		throw new CvInputError(
			`${where}: "${slug}" is not a valid id. Use lower case letters, digits and single hyphens, ${SLUG_MIN} to ${SLUG_MAX} characters, with at least one letter; entry-<number> is kept for entries with no id.`,
		);
	}
}

/** Cuts a slug to `max` characters at a hyphen when it can. */
function cutSlug(slug: string, max: number): string {
	if (slug.length <= max) return slug;
	const head = slug.slice(0, max);
	const at = head.lastIndexOf("-");
	const cut = slug[max] === "-" || at <= 0 ? head : head.slice(0, at);
	return cut.replace(/-+$/, "");
}

/** Words an id does without. */
const STOP_WORDS = new Set([
	"a",
	"an",
	"the",
	"of",
	"and",
	"or",
	"to",
	"in",
	"on",
	"for",
	"with",
	"by",
	"at",
	"from",
	"as",
	"is",
	"was",
	"that",
	"this",
	"it",
	"its",
	"their",
	"our",
	"my",
]);

/** The most words of an id, and the most characters it is cut to. */
const SLUG_WORDS = 4;
const SLUG_LENGTH = 32;

/**
 * An id for something with a title or a text: the first four meaningful
 * words of the title, else of the text (common words left out, numbers
 * kept), else the kind, in lower case with hyphens and without accents, cut
 * to 32 characters at a hyphen. Not checked for a clash.
 */
export function slugFrom(
	kind: Kind,
	title: string | null,
	text: string | null,
): string {
	const wordsOf = (source: string | null) =>
		(source ?? "")
			.normalize("NFKD")
			.replace(/\p{M}/gu, "")
			.toLowerCase()
			.split(/[^a-z0-9]+/)
			.filter((word) => word !== "");
	const all = wordsOf(title).length > 0 ? wordsOf(title) : wordsOf(text);
	const meaningful = all.filter((word) => !STOP_WORDS.has(word));
	const words = (meaningful.length > 0 ? meaningful : all).slice(0, SLUG_WORDS);
	const base = cutSlug(words.join("-"), SLUG_LENGTH);
	// Too short, or only digits: the kind goes in front.
	if (
		base.length >= SLUG_MIN &&
		/[a-z]/.test(base) &&
		!RESERVED_SLUG.test(base)
	) {
		return base;
	}
	return cutSlug(base === "" ? kind : `${kind}-${base}`, SLUG_MAX);
}

/** `base`, or `base-2`, `base-3`, ... the first that is not in `taken`. */
export function freeSlug(base: string, taken: ReadonlySet<string>): string {
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const suffix = `-${n}`;
		const candidate = cutSlug(base, SLUG_MAX - suffix.length) + suffix;
		if (!taken.has(candidate)) return candidate;
	}
}

/** The pool item a reference names, or null. */
export async function findItemId(db: Db, ref: Ref): Promise<number | null> {
	const number = refNumber(ref);
	if (number !== null) return number;
	const [found] = await db
		.select({ id: cvItems.id })
		.from(cvItems)
		.where(eq(cvItems.slug, ref as string));
	return found?.id ?? null;
}

/** Like `findItemId`, for an input: an unknown id is `CvNotFoundError`. */
async function itemIdOf(db: Db, ref: Ref, where: string): Promise<number> {
	const id = await findItemId(db, ref);
	if (id === null) {
		throw new CvNotFoundError(`${where}: no CV item with the id "${ref}".`);
	}
	return id;
}

/** The kinds a bullet may belong to. */
const PARENT_KINDS: readonly Kind[] = ["experience", "project"];

/**
 * Checks the content a kind needs: header lines have a known title and a
 * value, a skill has a title and a weight, and so on.
 */
export function checkContent(kind: Kind, content: Content, where: string) {
	const need = (ok: boolean, what: string) => {
		if (!ok) throw new CvInputError(`${where}: a ${kind} needs ${what}.`);
	};
	switch (kind) {
		case "header":
			need(
				content.title !== null &&
					(HEADER_LINES as readonly string[]).includes(content.title),
				`a title that is one of ${HEADER_LINES.join(", ")}`,
			);
			need(!blank(content.text), "a text");
			break;
		case "summary":
		case "bullet":
			need(!blank(content.text), "a text");
			break;
		case "highlight":
		case "experience":
		case "project":
			need(!blank(content.title), "a title");
			break;
		case "skill":
			need(!blank(content.title), "a title");
			need(content.weight !== null, "a weight");
			break;
	}
	if (
		content.weight !== null &&
		(!Number.isInteger(content.weight) ||
			content.weight < MIN_WEIGHT ||
			content.weight > MAX_WEIGHT)
	) {
		throw new CvInputError(
			`${where}: the weight is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}.`,
		);
	}
}

/** An item as an input: all optional, `null` clears a nullable field. */
export type ItemInput = {
	/** The item to change, by number or readable id; without it, one is created. */
	id?: Ref;
	/**
	 * The readable id: given on a new item, or to rename an item. A new item
	 * without one gets an id made from its title or text.
	 */
	slug?: string;
	/** Required to create. Never changes. */
	kind?: Kind;
	/** The experience or project of a bullet, by number or readable id. */
	parentId?: Ref | null;
	title?: string | null;
	text?: string | null;
	link?: string | null;
	period?: string | null;
	weight?: number | null;
	position?: number;
	note?: string | null;
	archived?: boolean;
	/**
	 * `true` on an existing item: Yuri has read its text, so the content is
	 * his from now on. Refused for an AI caller.
	 */
	reviewed?: boolean;
};

export type ListItemsQuery = {
	kind?: Kind;
	/** `no` (the default) hides archived items, `yes` shows only them. */
	archived?: "yes" | "no" | "all";
};

/** A pool item with the number of versions that have it. */
export type PoolListItem = PoolItem & { usedIn: number };

/**
 * For each pool item, in how many versions its newest revision has it (an
 * entry proposed for removal does not count), except the version
 * `exceptVersionId`. An item no version has is not in the map.
 */
export async function usedInCounts(
	db: Db,
	itemIds: readonly number[],
	exceptVersionId?: number,
): Promise<Map<number, number>> {
	if (itemIds.length === 0) return new Map();
	const rows = await db
		.select({
			id: cvRevisionItems.itemId,
			count: sql<number>`count(distinct ${cvRevisions.versionId})::int`,
		})
		.from(cvRevisionItems)
		.innerJoin(cvRevisions, eq(cvRevisions.id, cvRevisionItems.revisionId))
		.where(
			and(
				inArray(cvRevisionItems.itemId, [...itemIds]),
				eq(cvRevisionItems.removed, false),
				sql`${cvRevisions.number} = (select max(newer.number) from cv_revisions newer where newer.version_id = ${cvRevisions.versionId})`,
				exceptVersionId === undefined
					? undefined
					: ne(cvRevisions.versionId, exceptVersionId),
			),
		)
		.groupBy(cvRevisionItems.itemId);
	return new Map(
		rows.flatMap((row) => (row.id === null ? [] : [[row.id, row.count]])),
	);
}

/** Items by kind, then parent, then position, then ID. */
export async function listItems(
	db: Db,
	query: ListItemsQuery = {},
): Promise<PoolListItem[]> {
	const archived = query.archived ?? "no";
	const rows = await db
		.select()
		.from(cvItems)
		.where(
			and(
				query.kind === undefined ? undefined : eq(cvItems.kind, query.kind),
				archived === "all"
					? undefined
					: eq(cvItems.archived, archived === "yes"),
			),
		);
	const used = await usedInCounts(
		db,
		rows.map((row) => row.id),
	);
	return rows
		.map((row) => ({ ...row, usedIn: used.get(row.id) ?? 0 }))
		.sort(
			(a, b) =>
				KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
				(a.parentId ?? 0) - (b.parentId ?? 0) ||
				a.position - b.position ||
				a.id - b.id,
		);
}

/** Blank text is no text; the rest is trimmed. */
function clean(value: string | null | undefined): string | null | undefined {
	if (value === undefined || value === null) return value;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

async function checkParent(db: Db, parentId: number, where: string) {
	const [parent] = await db
		.select({ kind: cvItems.kind })
		.from(cvItems)
		.where(eq(cvItems.id, parentId));
	if (!parent) throw new CvNotFoundError(`${where}: no CV item ${parentId}.`);
	if (!PARENT_KINDS.includes(parent.kind)) {
		throw new CvInputError(
			`${where}: a bullet belongs to an experience or a project, not a ${parent.kind}.`,
		);
	}
}

/** A given id must be free: another item has it when this throws. */
async function checkSlugFree(db: Db, slug: string, where: string) {
	const [taken] = await db
		.select({ id: cvItems.id })
		.from(cvItems)
		.where(eq(cvItems.slug, slug));
	if (taken) {
		throw new CvConflictError(
			`${where}: the id "${slug}" is already used by CV item ${taken.id}.`,
		);
	}
	// An id is one namespace: an entry that exists only in a version has it too.
	const [entry] = await db
		.select({ id: cvRevisionItems.id })
		.from(cvRevisionItems)
		.where(eq(cvRevisionItems.slug, slug))
		.limit(1);
	if (entry) {
		throw new CvConflictError(
			`${where}: the id "${slug}" is already used by an entry of a CV version.`,
		);
	}
}

/** The id of a new item: the one given, or one made from its content. */
async function newSlug(
	db: Db,
	given: string | undefined,
	kind: Kind,
	content: Content,
	where: string,
): Promise<string> {
	if (given !== undefined) {
		checkSlug(given, where);
		await checkSlugFree(db, given, where);
		return given;
	}
	const rows = await db.select({ slug: cvItems.slug }).from(cvItems);
	const entries = await db
		.selectDistinct({ slug: cvRevisionItems.slug })
		.from(cvRevisionItems)
		.where(isNotNull(cvRevisionItems.slug));
	return freeSlug(
		slugFrom(kind, content.title, content.text),
		new Set([
			...rows.map((row) => row.slug),
			...entries.flatMap((row) => (row.slug === null ? [] : [row.slug])),
		]),
	);
}

async function setOne(
	tx: Db,
	input: ItemInput,
	now: Date,
	where: string,
	author: Author,
): Promise<PoolItem> {
	if (input.reviewed !== undefined && author === "claude") {
		throw new CvInputError(
			`${where}: only Yuri marks the text of a pool entry as read (reviewed).`,
		);
	}
	const given = {
		title: clean(input.title),
		text: clean(input.text),
		link: clean(input.link),
		period: clean(input.period),
		weight: input.weight,
	};

	if (input.id === undefined) {
		const { kind } = input;
		if (kind === undefined) {
			throw new CvInputError(`${where}: a new item needs a kind.`);
		}
		if (!KINDS.includes(kind)) {
			throw new CvInputError(`${where}: unknown kind "${kind}".`);
		}
		const parentId =
			input.parentId === undefined || input.parentId === null
				? null
				: await itemIdOf(tx, input.parentId, where);
		if (kind === "bullet") {
			if (parentId === null) {
				throw new CvInputError(`${where}: a bullet needs a parentId.`);
			}
			await checkParent(tx, parentId, where);
		} else if (parentId !== null) {
			throw new CvInputError(`${where}: only a bullet has a parent.`);
		}
		const content: Content = {
			title: given.title ?? null,
			text: given.text ?? null,
			link: given.link ?? null,
			period: given.period ?? null,
			weight: given.weight ?? null,
		};
		checkContent(kind, content, where);
		let { position } = input;
		if (position === undefined) {
			const [last] = await tx
				.select({ last: max(cvItems.position) })
				.from(cvItems)
				.where(
					and(
						eq(cvItems.kind, kind),
						parentId === null
							? isNull(cvItems.parentId)
							: eq(cvItems.parentId, parentId),
					),
				);
			position = (last?.last ?? -1) + 1;
		}
		const slug = await newSlug(tx, input.slug, kind, content, where);
		const [created] = await tx
			.insert(cvItems)
			.values({
				slug,
				kind,
				parentId,
				...content,
				contentBy: author,
				position,
				note: input.note ?? null,
				archived: input.archived ?? false,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		if (!created) throw new Error("The CV item was not stored.");
		return created;
	}

	const id = await itemIdOf(tx, input.id, where);
	const [current] = await tx.select().from(cvItems).where(eq(cvItems.id, id));
	if (!current) {
		throw new CvNotFoundError(`${where}: no CV item ${input.id}.`);
	}
	if (input.kind !== undefined && input.kind !== current.kind) {
		throw new CvInputError(`${where}: the kind of an item never changes.`);
	}
	const parentId =
		input.parentId === undefined || input.parentId === null
			? input.parentId
			: await itemIdOf(tx, input.parentId, where);
	if (parentId !== undefined && parentId !== current.parentId) {
		if (current.kind !== "bullet" || parentId === null) {
			throw new CvInputError(`${where}: only a bullet has a parent.`);
		}
		await checkParent(tx, parentId, where);
	}
	let slug = current.slug;
	if (input.slug !== undefined && input.slug !== current.slug) {
		checkSlug(input.slug, where);
		await checkSlugFree(tx, input.slug, where);
		slug = input.slug;
	}
	const merged = {
		slug,
		parentId: parentId ?? current.parentId,
		title: given.title === undefined ? current.title : given.title,
		text: given.text === undefined ? current.text : given.text,
		link: given.link === undefined ? current.link : given.link,
		period: given.period === undefined ? current.period : given.period,
		weight: given.weight === undefined ? current.weight : given.weight,
		position: input.position ?? current.position,
		note: input.note === undefined ? current.note : input.note,
		archived: input.archived ?? current.archived,
	};
	checkContent(current.kind, merged, where);
	// The last to write the content: whoever changes it, or Yuri when he says
	// he has read it. A rename, an archive, a note or a position leaves it.
	const contentChanged = CONTENT_FIELDS.some(
		(field) => merged[field] !== current[field],
	);
	const contentBy = contentChanged
		? author
		: input.reviewed === true
			? "yuri"
			: current.contentBy;
	const changed =
		(Object.keys(merged) as (keyof typeof merged)[]).some(
			(key) => merged[key] !== current[key],
		) || contentBy !== current.contentBy;
	if (!changed) return current;
	const [updated] = await tx
		.update(cvItems)
		.set({ ...merged, contentBy, updatedAt: now })
		.where(eq(cvItems.id, id))
		.returning();
	return updated ?? current;
}

/**
 * Creates the items that have no `id` and changes the others, in one
 * transaction, and returns them in input order. Writes nothing to an item
 * that does not differ. `author` is who writes: it becomes `contentBy` of
 * an item it creates or whose content it changes.
 */
export async function setItems(
	db: Db,
	inputs: readonly ItemInput[],
	now: Date,
	author: Author,
): Promise<PoolItem[]> {
	return db.transaction(async (tx) => {
		const items: PoolItem[] = [];
		for (const [index, input] of inputs.entries()) {
			items.push(await setOne(tx, input, now, `Item ${index + 1}`, author));
		}
		return items;
	});
}

/**
 * Deletes an item and its bullets. Revision items keep their copies. Returns
 * false when the item is missing.
 */
export async function deleteItem(db: Db, ref: Ref): Promise<boolean> {
	return db.transaction(async (tx) => {
		const id = await findItemId(tx, ref);
		if (id === null) return false;
		// The entries that copied the item (and its bullets) keep its id.
		await tx.execute(sql`
			update cv_revision_items ri set slug = i.slug
			from cv_items i
			where ri.item_id = i.id and ri.slug is null
				and (i.id = ${id} or i.parent_id = ${id})
				and not exists (
					select 1 from cv_revision_items o
					where o.revision_id = ri.revision_id and o.slug = i.slug
				)
		`);
		const deleted = await tx
			.delete(cvItems)
			.where(eq(cvItems.id, id))
			.returning({ id: cvItems.id });
		return deleted.length > 0;
	});
}
