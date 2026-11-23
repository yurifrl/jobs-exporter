// The CV tables and the lists of allowed values. See "Tables" in
// docs/designs/submission-manager-sm3.md.

import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What a CV item is, in the order a CV shows them. */
export const KINDS = [
	"header",
	"summary",
	"highlight",
	"skill",
	"experience",
	"project",
	"bullet",
] as const;
export type Kind = (typeof KINDS)[number];

/** The lines of a `header` item, in the order the CV shows them. */
export const HEADER_LINES = [
	"name",
	"role",
	"location",
	"email",
	"linkedin",
	"github",
	"languages",
] as const;
export type HeaderLine = (typeof HEADER_LINES)[number];

/** The skill weights Yuri may give, from least to most. */
export const MIN_WEIGHT = 1;
export const MAX_WEIGHT = 10;

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * The pool: one big list of CV items. A bullet belongs to an experience or a
 * project; every other kind has no parent.
 */
export const cvItems = pgTable(
	"cv_items",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		kind: text("kind").$type<Kind>().notNull(),
		parentId: integer("parent_id").references((): AnyPgColumn => cvItems.id, {
			onDelete: "cascade",
		}),
		title: text("title"),
		text: text("text"),
		link: text("link"),
		/** As written: "02/2024 to Present". */
		period: text("period"),
		/** 1 to 10, for a skill. */
		weight: integer("weight"),
		/** Order among the items of the same kind and parent; ties by `id`. */
		position: integer("position").notNull(),
		/** For example why a draft was declined. */
		note: text("note"),
		/** Kept, but hidden from pickers unless asked for. */
		archived: boolean("archived").notNull().default(false),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("cv_items_parent_id_idx").on(t.parentId),
		check("cv_items_kind_check", sql`${t.kind} in (${quoted(KINDS)})`),
		check(
			"cv_items_parent_check",
			sql`(${t.kind} = 'bullet') = (${t.parentId} is not null)`,
		),
	],
);

/** A named CV: a list of revisions, the newest being the one in use. */
export const cvVersions = pgTable(
	"cv_versions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** Trimmed, not blank. */
		name: text("name").notNull().unique(),
		/**
		 * Refers to `submissions.id` in `@exporter/submissions`: the submission
		 * this version was made for. A plain integer, the key is in the store's
		 * migrations.
		 */
		submissionId: integer("submission_id"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check(
			"cv_versions_name_check",
			sql`${t.name} = btrim(${t.name}) and ${t.name} <> ''`,
		),
	],
);

/** One state of a version. A frozen revision never changes. */
export const cvRevisions = pgTable(
	"cv_revisions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		versionId: integer("version_id")
			.notNull()
			.references(() => cvVersions.id, { onDelete: "cascade" }),
		/** 1, 2, ... inside the version. */
		number: integer("number").notNull(),
		skillsTitle: text("skills_title").notNull().default("Skills"),
		/** Skills lighter than this are left out of the CV. */
		skillsMinWeight: integer("skills_min_weight").notNull().default(1),
		projectsTitle: text("projects_title").notNull().default("Projects"),
		experienceTitle: text("experience_title")
			.notNull()
			.default("Professional Experience"),
		/** Set when the revision is attached to a submission. */
		frozenAt: at("frozen_at"),
		/** "created", "update from the pool", "copy of revision 2 before edit". */
		note: text("note"),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		unique("cv_revisions_version_id_number_unique").on(t.versionId, t.number),
	],
);

/**
 * An item in a revision: a copy of the pool's text (`base_*`) and Yuri's
 * edits (`override_*`, null for no edit). The effective value is the override
 * when it is not null, else the base.
 */
export const cvRevisionItems = pgTable(
	"cv_revision_items",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		revisionId: integer("revision_id")
			.notNull()
			.references(() => cvRevisions.id, { onDelete: "cascade" }),
		/** The pool item; null for one that exists only in this version. */
		itemId: integer("item_id").references(() => cvItems.id, {
			onDelete: "set null",
		}),
		/** The parent inside the same revision. */
		parentId: integer("parent_id").references(
			(): AnyPgColumn => cvRevisionItems.id,
			{ onDelete: "cascade" },
		),
		kind: text("kind").$type<Kind>().notNull(),
		position: integer("position").notNull(),
		baseTitle: text("base_title"),
		baseText: text("base_text"),
		baseLink: text("base_link"),
		basePeriod: text("base_period"),
		baseWeight: integer("base_weight"),
		overrideTitle: text("override_title"),
		overrideText: text("override_text"),
		overrideLink: text("override_link"),
		overridePeriod: text("override_period"),
		overrideWeight: integer("override_weight"),
		/** Set by an update when the pool's text changed under an edit. */
		baseChanged: boolean("base_changed").notNull().default(false),
	},
	(t) => [
		index("cv_revision_items_revision_id_idx").on(t.revisionId),
		index("cv_revision_items_item_id_idx").on(t.itemId),
		check("cv_revision_items_kind_check", sql`${t.kind} in (${quoted(KINDS)})`),
		check(
			"cv_revision_items_parent_check",
			sql`(${t.kind} = 'bullet') = (${t.parentId} is not null)`,
		),
	],
);
