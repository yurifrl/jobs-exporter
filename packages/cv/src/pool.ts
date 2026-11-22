// Database functions for the pool of CV items. See "Package packages/cv" in
// docs/designs/submission-manager-sm3.md.
//
// A missing row gives `null` or `false`. A bad input throws `CvInputError`;
// a row an input names that does not exist throws `CvNotFoundError`. Functions
// that write take the clock; none reads it. Nothing here reads another
// package's tables.

import { and, eq, isNull, max } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import {
	cvItems,
	HEADER_LINES,
	KINDS,
	type Kind,
	MAX_WEIGHT,
	MIN_WEIGHT,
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
	/** The item to change; without it, one is created. */
	id?: number;
	/** Required to create. Never changes. */
	kind?: Kind;
	/** The experience or project of a bullet. */
	parentId?: number | null;
	title?: string | null;
	text?: string | null;
	link?: string | null;
	period?: string | null;
	weight?: number | null;
	position?: number;
	note?: string | null;
	archived?: boolean;
};

export type ListItemsQuery = {
	kind?: Kind;
	/** `no` (the default) hides archived items, `yes` shows only them. */
	archived?: "yes" | "no" | "all";
};

/** Items by kind, then parent, then position, then ID. */
export async function listItems(
	db: Db,
	query: ListItemsQuery = {},
): Promise<PoolItem[]> {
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
	return rows.sort(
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

async function setOne(
	tx: Db,
	input: ItemInput,
	now: Date,
	where: string,
): Promise<PoolItem> {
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
		const parentId = input.parentId ?? null;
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
		const [created] = await tx
			.insert(cvItems)
			.values({
				kind,
				parentId,
				...content,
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

	const [current] = await tx
		.select()
		.from(cvItems)
		.where(eq(cvItems.id, input.id));
	if (!current) {
		throw new CvNotFoundError(`${where}: no CV item ${input.id}.`);
	}
	if (input.kind !== undefined && input.kind !== current.kind) {
		throw new CvInputError(`${where}: the kind of an item never changes.`);
	}
	if (input.parentId !== undefined && input.parentId !== current.parentId) {
		if (current.kind !== "bullet" || input.parentId === null) {
			throw new CvInputError(`${where}: only a bullet has a parent.`);
		}
		await checkParent(tx, input.parentId, where);
	}
	const merged = {
		parentId: input.parentId ?? current.parentId,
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
	const changed = (Object.keys(merged) as (keyof typeof merged)[]).some(
		(key) => merged[key] !== current[key],
	);
	if (!changed) return current;
	const [updated] = await tx
		.update(cvItems)
		.set({ ...merged, updatedAt: now })
		.where(eq(cvItems.id, input.id))
		.returning();
	return updated ?? current;
}

/**
 * Creates the items that have no `id` and changes the others, in one
 * transaction, and returns them in input order. Writes nothing to an item
 * that does not differ.
 */
export async function setItems(
	db: Db,
	inputs: readonly ItemInput[],
	now: Date,
): Promise<PoolItem[]> {
	return db.transaction(async (tx) => {
		const items: PoolItem[] = [];
		for (const [index, input] of inputs.entries()) {
			items.push(await setOne(tx, input, now, `Item ${index + 1}`));
		}
		return items;
	});
}

/**
 * Deletes an item and its bullets. Revision items keep their copies. Returns
 * false when the item is missing.
 */
export async function deleteItem(db: Db, id: number): Promise<boolean> {
	const deleted = await db
		.delete(cvItems)
		.where(eq(cvItems.id, id))
		.returning({ id: cvItems.id });
	return deleted.length > 0;
}
