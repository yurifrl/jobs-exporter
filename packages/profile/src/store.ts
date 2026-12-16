// Database functions for the profile entries. See "Functions" in
// docs/designs/submission-manager-sm2.md.
//
// A missing row gives `null` or `false`, never an error the router must
// translate. A bad entry or value throws `FieldInputError`. Functions that
// write take the clock; none reads it. Nothing here reads another package's
// tables: the router joins them.

import {
	and,
	asc,
	eq,
	inArray,
	isNotNull,
	isNull,
	type SQL,
	sql,
} from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type {
	PostgresJsDatabase,
	PostgresJsQueryResultHKT,
} from "drizzle-orm/postgres-js";
import {
	FIELD_TYPES,
	type FieldType,
	type Origin,
	profileEntries,
	profileEntryValues,
} from "./tables.ts";
import {
	FieldInputError,
	type FieldValue,
	fromRows,
	toRows,
	type ValueRow,
} from "./values.ts";

/** A connection or a transaction handle. */
type Db = PgDatabase<PostgresJsQueryResultHKT>;

/** `section.name`; more parts nest further. */
const KEY_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

export type StoredEntry = {
	id: number;
	key: string;
	/** The part of the key before the first dot. */
	section: string;
	label: string;
	type: FieldType;
	position: number;
	value: FieldValue | null;
	origin: Origin;
	originNote: string | null;
	sourceSubmissionId: number | null;
	/** Null until the user reviews it. */
	reviewedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

/** The section of a key: the part before the first dot. */
const sectionOf = (key: string) => key.split(".")[0] ?? key;

const SECTION_SQL = sql`split_part(${profileEntries.key}, '.', 1)`;

/** Entries by section, then position, then ID, with their values. */
async function loadEntries(db: Db, where?: SQL): Promise<StoredEntry[]> {
	const rows = await db
		.select()
		.from(profileEntries)
		.where(where)
		.orderBy(SECTION_SQL, asc(profileEntries.position), asc(profileEntries.id));
	if (rows.length === 0) return [];
	const valueRows = await db
		.select()
		.from(profileEntryValues)
		.where(
			inArray(
				profileEntryValues.entryId,
				rows.map((row) => row.id),
			),
		)
		.orderBy(
			asc(profileEntryValues.entryId),
			asc(profileEntryValues.part),
			asc(profileEntryValues.position),
		);
	return rows.map((row) => ({
		id: row.id,
		key: row.key,
		section: sectionOf(row.key),
		label: row.label,
		type: row.type,
		position: row.position,
		value: fromRows(
			row.type,
			valueRows.filter((v) => v.entryId === row.id),
		),
		origin: row.origin,
		originNote: row.originNote,
		sourceSubmissionId: row.sourceSubmissionId,
		reviewedAt: row.reviewedAt,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	}));
}

export type ListEntriesQuery = {
	/** Keeps the entries whose key starts with this section. */
	section?: string;
	/** True keeps the reviewed entries, false the others. */
	reviewed?: boolean;
};

/** Entries by section, then position, then ID. */
export async function listEntries(
	db: Db,
	query: ListEntriesQuery = {},
): Promise<StoredEntry[]> {
	return loadEntries(
		db,
		and(
			query.section === undefined
				? undefined
				: sql`${SECTION_SQL} = ${query.section}`,
			query.reviewed === undefined
				? undefined
				: query.reviewed
					? isNotNull(profileEntries.reviewedAt)
					: isNull(profileEntries.reviewedAt),
		),
	);
}

export async function getEntry(
	db: Db,
	id: number,
): Promise<StoredEntry | null> {
	const [entry] = await loadEntries(db, eq(profileEntries.id, id));
	return entry ?? null;
}

export async function getEntryByKey(
	db: Db,
	key: string,
): Promise<StoredEntry | null> {
	const [entry] = await loadEntries(db, eq(profileEntries.key, key));
	return entry ?? null;
}

/** One item of `setEntries`. See the rules in "Functions" of the design. */
export type EntryItem = {
	key: string;
	label?: string;
	type?: FieldType;
	position?: number;
	/** Null clears the value; left out leaves it. */
	value?: FieldValue | null;
	originNote?: string | null;
	sourceSubmissionId?: number | null;
	/** Replace a reviewed entry. Without it that entry is skipped. */
	overwrite?: boolean;
};

export type SkippedEntry = { key: string; reason: string };

export type SetEntriesOptions = {
	/** Who wrote what this call changes. */
	origin: Origin;
	/** True for the callers `mcp` and `chat`: keep reviewed entries. */
	protectReviewed: boolean;
	now: Date;
};

const REVIEWED_REASON = "reviewed by the user; pass overwrite to replace";

const rowsKey = (rows: readonly ValueRow[]) =>
	JSON.stringify(
		rows
			.map((r) => [
				r.part,
				r.position,
				r.valueText,
				r.valueNumber,
				r.valueDate,
				r.valueBoolean,
			])
			.sort(),
	);

/** Runs `check`, and names the entry in what it throws. */
function named<T>(key: string, check: () => T): T {
	try {
		return check();
	} catch (error) {
		if (error instanceof FieldInputError) {
			throw new FieldInputError(`Entry "${key}": ${error.message}`);
		}
		throw error;
	}
}

async function replaceValue(db: Db, entryId: number, rows: ValueRow[]) {
	await db
		.delete(profileEntryValues)
		.where(eq(profileEntryValues.entryId, entryId));
	if (rows.length === 0) return;
	await db
		.insert(profileEntryValues)
		.values(rows.map((row) => ({ entryId, ...row })));
}

/** Checks what needs no database: keys, labels, types, repeated keys. */
function checkItems(items: readonly EntryItem[]) {
	const seen = new Set<string>();
	for (const item of items) {
		if (!KEY_PATTERN.test(item.key)) {
			throw new FieldInputError(
				`Entry "${item.key}": a key is lower-case section.name, with letters, digits and underscores.`,
			);
		}
		if (seen.has(item.key)) {
			throw new FieldInputError(
				`Entry "${item.key}": the key appears twice in one call.`,
			);
		}
		seen.add(item.key);
		if (item.label !== undefined && item.label.trim() === "") {
			throw new FieldInputError(
				`Entry "${item.key}": the label must not be blank.`,
			);
		}
		if (item.type !== undefined && !FIELD_TYPES.includes(item.type)) {
			throw new FieldInputError(
				`Entry "${item.key}": unknown type "${item.type}".`,
			);
		}
	}
}

/**
 * A key may not be the start of another: `a.b` and `a.b.c` cannot both exist,
 * so the YAML file can nest every entry. Checks the new keys against all.
 */
function checkNesting(existing: readonly string[], created: readonly string[]) {
	const all = [...existing, ...created];
	for (const key of created) {
		for (const other of all) {
			if (other === key) continue;
			if (other.startsWith(`${key}.`) || key.startsWith(`${other}.`)) {
				throw new FieldInputError(
					`Entry "${key}": it would sit inside or around the entry "${other}"; a key may not start another key.`,
				);
			}
		}
	}
}

/**
 * The rules of `profile.set`, in one transaction: upserts entries by key,
 * never removes one. Returns the entries of the items that were not skipped,
 * in item order, and the items skipped with the reason. Throws
 * `FieldInputError` for any item problem; nothing is written then.
 */
export async function setEntries(
	db: PostgresJsDatabase,
	items: readonly EntryItem[],
	options: SetEntriesOptions,
): Promise<{ entries: StoredEntry[]; skipped: SkippedEntry[] }> {
	const { origin, protectReviewed, now } = options;
	checkItems(items);

	return db.transaction(async (tx) => {
		// Two calls creating the same key would collide; one waits for the other.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('profile_entries'))`,
		);

		const existing = await loadEntries(tx);
		const byKey = new Map(existing.map((entry) => [entry.key, entry]));
		const lastPosition = new Map<string, number>();
		for (const entry of existing) {
			lastPosition.set(
				entry.section,
				Math.max(lastPosition.get(entry.section) ?? -1, entry.position),
			);
		}
		checkNesting(
			existing.map((entry) => entry.key),
			items
				.filter(
					(item) =>
						!byKey.has(item.key) &&
						item.label !== undefined &&
						item.type !== undefined,
				)
				.map((item) => item.key),
		);

		const skipped: SkippedEntry[] = [];
		const ids: number[] = [];
		const writer = { origin, reviewedAt: origin === "user" ? now : null };

		for (const item of items) {
			const target = byKey.get(item.key);

			if (!target) {
				if (item.label === undefined || item.type === undefined) {
					skipped.push({ key: item.key, reason: "missing label or type" });
					continue;
				}
				const { type, value } = item;
				const rows =
					value == null ? [] : named(item.key, () => toRows(type, value));
				const section = sectionOf(item.key);
				const position = item.position ?? (lastPosition.get(section) ?? -1) + 1;
				lastPosition.set(
					section,
					Math.max(lastPosition.get(section) ?? -1, position),
				);
				const [created] = await tx
					.insert(profileEntries)
					.values({
						key: item.key,
						label: item.label.trim(),
						type,
						position,
						...writer,
						originNote: rows.length > 0 ? (item.originNote ?? null) : null,
						sourceSubmissionId: item.sourceSubmissionId ?? null,
						createdAt: now,
						updatedAt: now,
					})
					.returning({ id: profileEntries.id });
				if (!created) throw new Error("The entry was not stored.");
				await replaceValue(tx, created.id, rows);
				ids.push(created.id);
				continue;
			}

			// An existing entry.
			if (item.type !== undefined && item.type !== target.type) {
				skipped.push({ key: item.key, reason: "type cannot change" });
				continue;
			}
			const set: Partial<typeof profileEntries.$inferInsert> = {};
			if (item.label !== undefined && item.label.trim() !== target.label) {
				set.label = item.label.trim();
			}
			if (item.position !== undefined && item.position !== target.position) {
				set.position = item.position;
			}
			if (
				item.sourceSubmissionId !== undefined &&
				item.sourceSubmissionId !== target.sourceSubmissionId
			) {
				set.sourceSubmissionId = item.sourceSubmissionId;
			}

			let newRows: ValueRow[] | null = null;
			let valueChanged = false;
			if (item.value === null) {
				valueChanged = target.value !== null;
				newRows = [];
			} else if (item.value !== undefined) {
				const value = item.value;
				newRows = named(item.key, () => toRows(target.type, value));
				valueChanged =
					target.value === null ||
					rowsKey(newRows) !== rowsKey(toRows(target.type, target.value));
			}
			const hasValue = valueChanged
				? newRows?.length !== 0
				: target.value !== null;
			if (valueChanged) {
				set.originNote = hasValue ? (item.originNote ?? null) : null;
			} else if (
				item.originNote !== undefined &&
				hasValue &&
				item.originNote !== target.originNote
			) {
				set.originNote = item.originNote;
			}

			if (Object.keys(set).length === 0 && !valueChanged) {
				ids.push(target.id);
				continue;
			}
			if (
				protectReviewed &&
				target.reviewedAt !== null &&
				item.overwrite !== true
			) {
				skipped.push({ key: item.key, reason: REVIEWED_REASON });
				continue;
			}
			if (valueChanged && newRows) await replaceValue(tx, target.id, newRows);
			await tx
				.update(profileEntries)
				.set({ ...set, ...writer, updatedAt: now })
				.where(eq(profileEntries.id, target.id));
			ids.push(target.id);
		}

		const stored = await loadEntries(tx, inArray(profileEntries.id, ids));
		const byId = new Map(stored.map((entry) => [entry.id, entry]));
		return {
			entries: ids.flatMap((id) => byId.get(id) ?? []),
			skipped,
		};
	});
}

/** Deletes an entry; its value rows go by cascade. */
export async function deleteEntry(db: Db, id: number): Promise<boolean> {
	const deleted = await db
		.delete(profileEntries)
		.where(eq(profileEntries.id, id))
		.returning({ id: profileEntries.id });
	return deleted.length > 0;
}

/**
 * Marks entries as reviewed at `now`; one already reviewed keeps its date.
 * Changes nothing and lists the IDs in `missing` when any ID has no entry.
 */
export async function reviewEntries(
	db: PostgresJsDatabase,
	ids: readonly number[],
	now: Date,
): Promise<{ entries: StoredEntry[]; missing: number[] }> {
	return db.transaction(async (tx) => {
		const found = await tx
			.select({ id: profileEntries.id })
			.from(profileEntries)
			.where(inArray(profileEntries.id, [...ids]));
		const foundIds = new Set(found.map((row) => row.id));
		const missing = ids.filter((id) => !foundIds.has(id));
		if (missing.length > 0) return { entries: [], missing };
		await tx
			.update(profileEntries)
			.set({ reviewedAt: now, updatedAt: now })
			.where(
				and(
					inArray(profileEntries.id, [...ids]),
					isNull(profileEntries.reviewedAt),
				),
			);
		const entries = await loadEntries(tx, inArray(profileEntries.id, [...ids]));
		const byId = new Map(entries.map((entry) => [entry.id, entry]));
		return {
			entries: [...new Set(ids)].flatMap((id) => byId.get(id) ?? []),
			missing: [],
		};
	});
}
