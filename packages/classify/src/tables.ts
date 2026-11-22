// The `posting_classifications` table (D70, proposed). One row per posting,
// replaced each time it is classified. `posting_id` points at
// `raw_postings.id`; the key is in a hand-written migration, because the
// packages never import each other.

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	real,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import type {
	Attribute,
	BrazilVerdict,
	ClassifiedBy,
	DegreeLevel,
	HiringModel,
	RemoteScope,
	RoleFamily,
	Seniority,
	Workplace,
} from "./attributes.ts";

export const postingClassifications = pgTable(
	"posting_classifications",
	{
		postingId: integer("posting_id").primaryKey(),
		/** `CLASSIFIER_VERSION` when it was classified. */
		version: integer("version").notNull(),
		workplace: text("workplace").$type<Workplace>().notNull(),
		remoteScope: text("remote_scope").$type<RemoteScope>().notNull(),
		brazil: text("brazil").$type<BrazilVerdict>().notNull(),
		brazilReason: text("brazil_reason").notNull(),
		degree: text("degree").$type<DegreeLevel>().notNull(),
		hiringModel: text("hiring_model").$type<HiringModel>().notNull(),
		seniority: text("seniority").$type<Seniority>().notNull(),
		roleFamily: text("role_family").$type<RoleFamily>().notNull(),
		yearsMin: integer("years_min"),
		tzMin: real("tz_min"),
		tzMax: real("tz_max"),
		skills: text("skills").array().notNull(),
		evidence: jsonb("evidence")
			.$type<Partial<Record<Attribute, string>>>()
			.notNull(),
		classifiedBy: jsonb("classified_by")
			.$type<Partial<Record<Attribute, ClassifiedBy>>>()
			.notNull(),
		confidence: jsonb("confidence")
			.$type<Partial<Record<Attribute, number>>>()
			.notNull(),
		/** True when the rules left something Jev could answer and Jev was not asked. */
		needsJev: boolean("needs_jev").notNull(),
		/** The Jev model that answered, or null when it was not asked. */
		jevModel: text("jev_model"),
		classifiedAt: timestamp("classified_at", { withTimezone: true }).notNull(),
	},
	(t) => [
		index("posting_classifications_brazil_idx").on(t.brazil),
		index("posting_classifications_role_family_idx").on(t.roleFamily),
		index("posting_classifications_skills_idx").using("gin", t.skills),
		check(
			"posting_classifications_workplace_check",
			sql`${t.workplace} in ('remote', 'hybrid', 'onsite', 'unknown')`,
		),
		check(
			"posting_classifications_remote_scope_check",
			sql`${t.remoteScope} in ('worldwide', 'americas', 'latam', 'brazil-ok', 'us-only', 'eu-only', 'other', 'unknown')`,
		),
		check(
			"posting_classifications_brazil_check",
			sql`${t.brazil} in ('yes', 'no', 'unverified')`,
		),
		check(
			"posting_classifications_degree_check",
			sql`${t.degree} in ('strict', 'soft', 'none', 'unknown')`,
		),
		check(
			"posting_classifications_hiring_model_check",
			sql`${t.hiringModel} in ('employee', 'contractor', 'eor', 'unknown')`,
		),
		check(
			"posting_classifications_seniority_check",
			sql`${t.seniority} in ('intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'lead', 'manager', 'director', 'unknown')`,
		),
		check(
			"posting_classifications_role_family_check",
			sql`${t.roleFamily} in ('sre', 'platform', 'devops', 'infrastructure', 'ai-infra', 'security', 'data', 'ml', 'backend', 'fullstack', 'frontend', 'mobile', 'qa', 'other')`,
		),
	],
);
