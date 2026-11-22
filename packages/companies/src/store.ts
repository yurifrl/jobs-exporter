// Database functions for companies and the people under them. See
// "Tables" and `packages/companies` in docs/designs/submission-manager-sm1.md.
//
// A missing row gives `null` or `false`, never an error the router must
// translate. Functions that write take the clock; none reads it.

import { and, asc, count, eq, ne } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import { companyNameKey } from "./name.ts";
import { companies, companyPeople } from "./tables.ts";

/** A connection or a transaction handle. */
type Db = PgDatabase<PostgresJsQueryResultHKT>;

export type Company = typeof companies.$inferSelect;
export type Person = typeof companyPeople.$inferSelect;

export type CompanyInput = {
	name: string;
	website?: string | null;
	linkedinUrl?: string | null;
	description?: string | null;
	notes?: string | null;
};

/** An omitted key leaves the value; `null` clears it where allowed. */
export type CompanyChanges = Partial<CompanyInput>;

export type PersonInput = {
	name: string;
	role?: string | null;
	linkedinUrl?: string | null;
	/** Where mail from this person comes from (SM5). */
	email?: string | null;
	message?: string | null;
	notes?: string | null;
};

export type PersonChanges = Partial<PersonInput>;

/** Another company already has the key. */
export type NameTaken = { existingId: number };

/**
 * Creates a company. Gives `{ existingId }` when a company already has the
 * name's key (a race gives the same answer: the insert does nothing and the
 * existing row is looked up). Throws `EmptyCompanyNameError` when the name
 * has no key.
 */
export async function createCompany(
	db: Db,
	input: CompanyInput,
	now: Date,
): Promise<{ company: Company } | NameTaken> {
	const name = input.name.trim();
	const nameKey = companyNameKey(name);
	const [created] = await db
		.insert(companies)
		.values({
			name,
			nameKey,
			website: input.website ?? null,
			linkedinUrl: input.linkedinUrl ?? null,
			description: input.description ?? null,
			notes: input.notes ?? null,
			createdAt: now,
			updatedAt: now,
		})
		.onConflictDoNothing({ target: companies.nameKey })
		.returning();
	if (created) return { company: created };

	const existing = await findCompanyByKey(db, nameKey);
	if (!existing) throw new Error("A company vanished while it was created.");
	return { existingId: existing.id };
}

export async function getCompany(db: Db, id: number): Promise<Company | null> {
	const [row] = await db.select().from(companies).where(eq(companies.id, id));
	return row ?? null;
}

export async function findCompanyByKey(
	db: Db,
	key: string,
): Promise<Company | null> {
	const [row] = await db
		.select()
		.from(companies)
		.where(eq(companies.nameKey, key));
	return row ?? null;
}

/** Companies by key, then ID. `key` keeps only the company with that key. */
export async function listCompanies(
	db: Db,
	query: { key?: string; page: number; limit: number },
): Promise<{ companies: Company[]; total: number }> {
	const where =
		query.key === undefined ? undefined : eq(companies.nameKey, query.key);
	const rows = await db
		.select()
		.from(companies)
		.where(where)
		.orderBy(asc(companies.nameKey), asc(companies.id))
		.limit(query.limit)
		.offset((query.page - 1) * query.limit);
	const [counted] = await db
		.select({ n: count() })
		.from(companies)
		.where(where);
	return { companies: rows, total: counted?.n ?? 0 };
}

/**
 * Changes a company. `null` when it does not exist. A new name recomputes the
 * key; `{ existingId }` when another company has that key. Writes nothing,
 * `updated_at` included, when no value differs.
 */
export async function updateCompany(
	db: Db,
	id: number,
	changes: CompanyChanges,
	now: Date,
): Promise<{ company: Company } | NameTaken | null> {
	const current = await getCompany(db, id);
	if (!current) return null;

	const set: Partial<typeof companies.$inferInsert> = {};
	if (changes.name !== undefined) {
		const name = changes.name.trim();
		if (name !== current.name) {
			const nameKey = companyNameKey(name);
			const [other] = await db
				.select({ id: companies.id })
				.from(companies)
				.where(and(eq(companies.nameKey, nameKey), ne(companies.id, id)));
			if (other) return { existingId: other.id };
			set.name = name;
			set.nameKey = nameKey;
		}
	}
	for (const key of [
		"website",
		"linkedinUrl",
		"description",
		"notes",
	] as const) {
		const value = changes[key];
		if (value !== undefined && value !== current[key]) set[key] = value;
	}
	if (Object.keys(set).length === 0) return { company: current };

	const [updated] = await db
		.update(companies)
		.set({ ...set, updatedAt: now })
		.where(eq(companies.id, id))
		.returning();
	return { company: updated ?? current };
}

/** Deletes a company; its people go by cascade. `false` when it is missing. */
export async function deleteCompany(db: Db, id: number): Promise<boolean> {
	const deleted = await db
		.delete(companies)
		.where(eq(companies.id, id))
		.returning({ id: companies.id });
	return deleted.length > 0;
}

/** The people of a company, by ID. */
export async function listPeople(db: Db, companyId: number): Promise<Person[]> {
	return db
		.select()
		.from(companyPeople)
		.where(eq(companyPeople.companyId, companyId))
		.orderBy(asc(companyPeople.id));
}

export async function getPerson(db: Db, id: number): Promise<Person | null> {
	const [row] = await db
		.select()
		.from(companyPeople)
		.where(eq(companyPeople.id, id));
	return row ?? null;
}

/** Adds a person. The company must exist. */
export async function addPerson(
	db: Db,
	companyId: number,
	input: PersonInput,
	now: Date,
): Promise<Person> {
	const [row] = await db
		.insert(companyPeople)
		.values({
			companyId,
			name: input.name.trim(),
			role: input.role ?? null,
			linkedinUrl: input.linkedinUrl ?? null,
			email: input.email ?? null,
			message: input.message ?? null,
			notes: input.notes ?? null,
			createdAt: now,
			updatedAt: now,
		})
		.returning();
	if (!row) throw new Error("The person was not stored.");
	return row;
}

/**
 * Changes a person of the company. `null` when the person does not exist or
 * belongs to another company. Writes nothing when no value differs.
 */
export async function updatePerson(
	db: Db,
	companyId: number,
	personId: number,
	changes: PersonChanges,
	now: Date,
): Promise<Person | null> {
	const [current] = await db
		.select()
		.from(companyPeople)
		.where(
			and(
				eq(companyPeople.id, personId),
				eq(companyPeople.companyId, companyId),
			),
		);
	if (!current) return null;

	const set: Partial<typeof companyPeople.$inferInsert> = {};
	if (changes.name !== undefined && changes.name.trim() !== current.name) {
		set.name = changes.name.trim();
	}
	for (const key of [
		"role",
		"linkedinUrl",
		"email",
		"message",
		"notes",
	] as const) {
		const value = changes[key];
		if (value !== undefined && value !== current[key]) set[key] = value;
	}
	if (Object.keys(set).length === 0) return current;

	const [updated] = await db
		.update(companyPeople)
		.set({ ...set, updatedAt: now })
		.where(eq(companyPeople.id, personId))
		.returning();
	return updated ?? current;
}

/** `false` when the person does not exist or belongs to another company. */
export async function deletePerson(
	db: Db,
	companyId: number,
	personId: number,
): Promise<boolean> {
	const deleted = await db
		.delete(companyPeople)
		.where(
			and(
				eq(companyPeople.id, personId),
				eq(companyPeople.companyId, companyId),
			),
		)
		.returning({ id: companyPeople.id });
	return deleted.length > 0;
}
