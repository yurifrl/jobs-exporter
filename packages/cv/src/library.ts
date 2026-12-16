// Database functions for the library of CV items. See "The model" and
// "Behaviour" in docs/designs/submission-manager-sm8.md.
//
// A missing row gives `null` or `false`. A bad input throws `CvInputError`;
// a row an input names that does not exist throws `CvNotFoundError`. Functions
// that write take the clock; none reads it. Nothing here reads another
// package's tables.

import {
	and,
	asc,
	eq,
	gte,
	inArray,
	isNull,
	max,
	notInArray,
	sql,
} from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import {
	type Author,
	cvItems,
	cvItemTags,
	cvPicks,
	cvVersions,
	HEADER_LINES,
	KINDS,
	type Kind,
	MAX_TAGS,
	MAX_WEIGHT,
	MIN_WEIGHT,
	SLUG_MAX,
	SLUG_MIN,
	SLUG_PATTERN,
	TAG_MAX,
	TAG_PATTERN,
} from "./tables.ts";

/** A connection or a transaction handle. */
export type Db = PgDatabase<PostgresJsQueryResultHKT>;

/** An input is not allowed: a message for the user or an agent. */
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

/** An input clashes with what is stored: a taken name or id, an item in use. */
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

/** A row of the library. */
export type ItemRow = typeof cvItems.$inferSelect;

const blank = (value: string | null) => value === null || value.trim() === "";

// Readable ids -------------------------------------------------------------

/** A library item, by its number or its readable id. */
export type Ref = number | string;

/** The number a reference holds when it is one: `7` or `"7"`. */
export function refNumber(ref: Ref): number | null {
	if (typeof ref === "number") return ref;
	return /^\d+$/.test(ref) ? Number(ref) : null;
}

/** `entry-12`: kept for the rows a migration gave an id to. */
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
			`${where}: "${slug}" is not a valid id. Use lower case letters, digits and single hyphens, ${SLUG_MIN} to ${SLUG_MAX} characters, with at least one letter; entry-<number> is kept.`,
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

/** The library item a reference names, or null. */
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
export async function itemIdOf(
	db: Db,
	ref: Ref,
	where: string,
): Promise<number> {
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
	/**
	 * The item's free tags, replacing its list. Each is trimmed, lower-cased and
	 * has its spaces turned into hyphens. Either author may set them: a tag is
	 * not content.
	 */
	tags?: string[];
	/**
	 * `true` on an existing item: the user has read its text, so the content is
	 * theirs from now on. Refused for an AI caller.
	 */
	reviewed?: boolean;
};

export type ListItemsQuery = {
	kind?: Kind;
	/** Only the items this CV does not pick. */
	notInVersionId?: number;
	/** Only the items that have this tag. */
	tag?: string;
};

/** The CVs that pick an item. */
export type UsedIn = { id: number; name: string };

/** A library item with the CVs that pick it and its tags. The unused `version_of` column is left out. */
export type LibraryItem = Omit<ItemRow, "versionOf"> & {
	usedIn: UsedIn[];
	tags: string[];
};

// Tags ----------------------------------------------------------------------

/** A tag as typed: trimmed, lower-cased, spaces turned into hyphens. */
export const normalizeTag = (raw: string) =>
	raw.trim().toLowerCase().replace(/\s+/g, "-");

/**
 * The tags of an input, normalised and checked, without duplicates. Throws
 * `CvInputError` naming a malformed tag, or too many.
 */
export function checkTags(raw: readonly string[], where: string): string[] {
	const tags = [...new Set(raw.map(normalizeTag))];
	for (const [index, tag] of tags.entries()) {
		if (!TAG_PATTERN.test(tag) || tag.length > TAG_MAX) {
			throw new CvInputError(
				`${where}: "${raw[index] ?? tag}" is not a valid tag. Use lower case letters, digits and single hyphens, 1 to ${TAG_MAX} characters.`,
			);
		}
	}
	if (tags.length > MAX_TAGS) {
		throw new CvInputError(
			`${where}: an item has at most ${MAX_TAGS} tags, not ${tags.length}.`,
		);
	}
	return tags;
}

/** The stored tags of items, sorted. An item with none is not in the map. */
export async function storedTagsOf(
	db: Db,
	itemIds: readonly number[],
): Promise<Map<number, string[]>> {
	const out = new Map<number, string[]>();
	if (itemIds.length === 0) return out;
	const rows = await db
		.select()
		.from(cvItemTags)
		.where(inArray(cvItemTags.itemId, [...itemIds]))
		.orderBy(asc(cvItemTags.tag));
	for (const row of rows) {
		out.set(row.itemId, [...(out.get(row.itemId) ?? []), row.tag]);
	}
	return out;
}

/** Replaces the stored tags of an item; returns whether they changed. */
async function replaceTags(
	db: Db,
	itemId: number,
	tags: readonly string[],
): Promise<void> {
	const current = (await storedTagsOf(db, [itemId])).get(itemId) ?? [];
	const removed = current.filter((tag) => !tags.includes(tag));
	const added = tags.filter((tag) => !current.includes(tag));
	if (removed.length > 0) {
		await db
			.delete(cvItemTags)
			.where(
				and(eq(cvItemTags.itemId, itemId), inArray(cvItemTags.tag, removed)),
			);
	}
	if (added.length > 0) {
		await db.insert(cvItemTags).values(added.map((tag) => ({ itemId, tag })));
	}
}

/** Every tag in use with the number of items that have it: most used first, then by name. */
export async function listTags(
	db: Db,
): Promise<{ tag: string; count: number }[]> {
	const rows = await db
		.select({ tag: cvItemTags.tag, count: sql<number>`count(*)::int` })
		.from(cvItemTags)
		.groupBy(cvItemTags.tag);
	return rows.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** For each item, the CVs that pick it (by name). An item no CV picks is not in the map. */
export async function usedInOf(
	db: Db,
	itemIds?: readonly number[],
): Promise<Map<number, UsedIn[]>> {
	if (itemIds?.length === 0) return new Map();
	const rows = await db
		.select({
			itemId: cvPicks.itemId,
			id: cvVersions.id,
			name: cvVersions.name,
		})
		.from(cvPicks)
		.innerJoin(cvVersions, eq(cvVersions.id, cvPicks.versionId))
		.where(
			itemIds === undefined ? undefined : inArray(cvPicks.itemId, [...itemIds]),
		)
		.orderBy(asc(cvVersions.name));
	const used = new Map<number, UsedIn[]>();
	for (const row of rows) {
		used.set(row.itemId, [
			...(used.get(row.itemId) ?? []),
			{ id: row.id, name: row.name },
		]);
	}
	return used;
}

/** The library's order: by kind, then parent, then position, then ID. */
export const inLibraryOrder = (a: ItemRow, b: ItemRow) =>
	KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
	(a.parentId ?? 0) - (b.parentId ?? 0) ||
	a.position - b.position ||
	a.id - b.id;

/** Rows as the library lists them: with the CVs that pick each and its tags. */
export async function toLibraryItems(
	db: Db,
	rows: readonly ItemRow[],
): Promise<LibraryItem[]> {
	const ids = rows.map((row) => row.id);
	const used = await usedInOf(db, ids);
	const stored = await storedTagsOf(db, ids);
	return rows.map(({ versionOf: _unused, ...row }) => ({
		...row,
		usedIn: used.get(row.id) ?? [],
		tags: stored.get(row.id) ?? [],
	}));
}

/** Items by kind, then parent, then position, then ID. */
export async function listItems(
	db: Db,
	query: ListItemsQuery = {},
): Promise<LibraryItem[]> {
	const picked =
		query.notInVersionId === undefined
			? []
			: (
					await db
						.select({ id: cvPicks.itemId })
						.from(cvPicks)
						.where(eq(cvPicks.versionId, query.notInVersionId))
				).map((row) => row.id);
	const rows = await db
		.select()
		.from(cvItems)
		.where(
			and(
				query.kind === undefined ? undefined : eq(cvItems.kind, query.kind),
				picked.length === 0 ? undefined : notInArray(cvItems.id, picked),
			),
		);
	const items = await toLibraryItems(db, rows.sort(inLibraryOrder));
	if (query.tag === undefined) return items;
	const tag = normalizeTag(query.tag);
	return items.filter((item) => item.tags.includes(tag));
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
	return freeSlug(
		slugFrom(kind, content.title, content.text),
		new Set(rows.map((row) => row.slug)),
	);
}

const REFUSED_CONTENT =
	"An AI caller does not change what an item of the user's says: duplicate it with cv.duplicateItem, change the copy with cv.setItems (allowed on an item you wrote), then pick the copy and unpick the original.";
const REFUSED_PLACE =
	"An AI caller does not rename an item or move a bullet to another experience or project.";

async function setOne(
	tx: Db,
	input: ItemInput,
	now: Date,
	where: string,
	author: Author,
): Promise<ItemRow> {
	if (input.reviewed !== undefined && author === "claude") {
		throw new CvInputError(
			`${where}: only the user marks the text of an item as read (reviewed).`,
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
		if (position === undefined)
			position = await nextPosition(tx, kind, parentId);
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
		if (author === "claude")
			throw new CvInputError(`${where}: ${REFUSED_PLACE}`);
		if (current.kind !== "bullet" || parentId === null) {
			throw new CvInputError(`${where}: only a bullet has a parent.`);
		}
		await checkParent(tx, parentId, where);
	}
	let slug = current.slug;
	if (input.slug !== undefined && input.slug !== current.slug) {
		if (author === "claude")
			throw new CvInputError(`${where}: ${REFUSED_PLACE}`);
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
	};
	checkContent(current.kind, merged, where);
	// The last to write the content: whoever changes it, or the user when they say
	// they have read it. A rename, a note or a position leaves it.
	const contentChanged = CONTENT_FIELDS.some(
		(field) => merged[field] !== current[field],
	);
	if (contentChanged && author === "claude" && current.contentBy === "user") {
		throw new CvInputError(`${where}: ${REFUSED_CONTENT}`);
	}
	const contentBy = contentChanged
		? author
		: input.reviewed === true
			? "user"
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
	// Claude's new text changes every CV that picks the item: each needs
	// The user's approval again before a submission it is attached to is sent (S67).
	if (contentChanged && author === "claude") {
		const pickedBy = tx
			.select({ versionId: cvPicks.versionId })
			.from(cvPicks)
			.where(eq(cvPicks.itemId, id));
		await tx
			.update(cvVersions)
			.set({ needsApproval: true, updatedAt: now })
			.where(inArray(cvVersions.id, pickedBy));
	}
	return updated ?? current;
}

/** The position after the last of the items of this kind and parent. */
async function nextPosition(
	db: Db,
	kind: Kind,
	parentId: number | null,
): Promise<number> {
	const [last] = await db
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
	return (last?.last ?? -1) + 1;
}

/**
 * Creates the items that have no `id` and changes the others, in one
 * transaction, and returns them in input order. Writes nothing to an item
 * that does not differ. `author` is who writes: it becomes `contentBy` of
 * an item it creates or whose content it changes. An AI caller creates items
 * and changes `note` and `position`; it never changes what an existing item
 * says, its id or its parent.
 */
export async function setItems(
	db: Db,
	inputs: readonly ItemInput[],
	now: Date,
	author: Author,
): Promise<LibraryItem[]> {
	return db.transaction(async (tx) => {
		const rows: ItemRow[] = [];
		for (const [index, input] of inputs.entries()) {
			const where = `Item ${index + 1}`;
			const tags =
				input.tags === undefined ? undefined : checkTags(input.tags, where);
			const row = await setOne(tx, input, now, where, author);
			if (tags !== undefined) await replaceTags(tx, row.id, tags);
			rows.push(row);
		}
		return toLibraryItems(tx, rows);
	});
}

/**
 * Copies an item exactly (kind, parent, every content field, note and stored
 * tags; `contentBy` is the caller's) as `<its id>-v2`, or `-v3`, the smallest
 * free number, the original part cut at a hyphen when the id would be too
 * long. The copy sits directly above the original among its siblings: the
 * siblings from the original's position on move down one. An experience or a
 * project is copied without its bullets.
 */
export async function duplicateItem(
	tx: Db,
	ref: Ref,
	now: Date,
	author: Author,
): Promise<ItemRow> {
	const id = await itemIdOf(tx, ref, "Duplicate");
	const [original] = await tx.select().from(cvItems).where(eq(cvItems.id, id));
	if (!original) throw new CvNotFoundError(`Duplicate: no CV item ${ref}.`);
	const taken = new Set(
		(await tx.select({ slug: cvItems.slug }).from(cvItems)).map(
			(row) => row.slug,
		),
	);
	let slug = "";
	for (let n = 2; slug === ""; n++) {
		const suffix = `-v${n}`;
		const candidate = cutSlug(original.slug, SLUG_MAX - suffix.length) + suffix;
		if (!taken.has(candidate)) slug = candidate;
	}
	await tx
		.update(cvItems)
		.set({ position: sql`${cvItems.position} + 1` })
		.where(
			and(
				eq(cvItems.kind, original.kind),
				original.parentId === null
					? isNull(cvItems.parentId)
					: eq(cvItems.parentId, original.parentId),
				gte(cvItems.position, original.position),
			),
		);
	const [copy] = await tx
		.insert(cvItems)
		.values({
			slug,
			kind: original.kind,
			parentId: original.parentId,
			title: original.title,
			text: original.text,
			link: original.link,
			period: original.period,
			weight: original.weight,
			contentBy: author,
			position: original.position,
			note: original.note,
			createdAt: now,
			updatedAt: now,
		})
		.returning();
	if (!copy) throw new Error("The CV item was not stored.");
	const own = (await storedTagsOf(tx, [original.id])).get(original.id) ?? [];
	if (own.length > 0) await replaceTags(tx, copy.id, own);
	return copy;
}

/**
 * Deletes an item and its bullets. Refused (`CvConflictError`, naming the CVs)
 * while a CV picks the item or one of its bullets. Snapshots keep their
 * copies. Returns false when the item is missing.
 */
export async function deleteItem(db: Db, ref: Ref): Promise<boolean> {
	return db.transaction(async (tx) => {
		const id = await findItemId(tx, ref);
		if (id === null) return false;
		const [found] = await tx.select().from(cvItems).where(eq(cvItems.id, id));
		if (!found) return false;
		const family = [
			id,
			...(
				await tx
					.select({ id: cvItems.id })
					.from(cvItems)
					.where(eq(cvItems.parentId, id))
			).map((row) => row.id),
		];
		const used = await usedInOf(tx, family);
		const names = [
			...new Set([...used.values()].flatMap((cvs) => cvs.map((cv) => cv.name))),
		].sort();
		if (names.length > 0) {
			throw new CvConflictError(
				`CV item "${found.slug}" (or one of its bullets) is picked by ${names.map((name) => `"${name}"`).join(", ")}; remove it from ${names.length === 1 ? "that CV" : "those CVs"} first.`,
			);
		}
		const deleted = await tx
			.delete(cvItems)
			.where(eq(cvItems.id, id))
			.returning({ id: cvItems.id });
		return deleted.length > 0;
	});
}
