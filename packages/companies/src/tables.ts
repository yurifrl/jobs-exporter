// The `companies` and `company_people` tables. See "Tables" in
// docs/designs/submission-manager-sm1.md.

import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** A company the user keeps a record of. */
export const companies = pgTable(
	"companies",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** As the user wants it shown, trimmed, not blank. */
		name: text("name").notNull(),
		/** The normalised name (`companyNameKey`); unique, never blank. */
		nameKey: text("name_key").notNull(),
		website: text("website"),
		/** The app never fetches it. */
		linkedinUrl: text("linkedin_url"),
		/** What the company does. */
		description: text("description"),
		notes: text("notes"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("companies_name_key_unique").on(t.nameKey),
		check(
			"companies_website_check",
			sql`${t.website} is null or ${t.website} ~* '^https?://'`,
		),
		check(
			"companies_linkedin_url_check",
			sql`${t.linkedinUrl} is null or ${t.linkedinUrl} ~* '^https?://'`,
		),
	],
);

/** A person the user may contact at a company. */
export const companyPeople = pgTable(
	"company_people",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		companyId: integer("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		/** Trimmed, not blank. */
		name: text("name").notNull(),
		/** Recruiter, CTO, engineer on the team. */
		role: text("role"),
		/** The app never fetches it. */
		linkedinUrl: text("linkedin_url"),
		/** Used to find the mail of a submission (SM5). */
		email: text("email"),
		/** The custom message the user may send themself. The app never sends it. */
		message: text("message"),
		notes: text("notes"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("company_people_company_id_idx").on(t.companyId),
		check(
			"company_people_linkedin_url_check",
			sql`${t.linkedinUrl} is null or ${t.linkedinUrl} ~* '^https?://'`,
		),
	],
);
