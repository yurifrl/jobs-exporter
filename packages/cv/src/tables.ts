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
	uniqueIndex,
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

/** Who wrote a version or a revision: Yuri, or an AI caller. */
export const AUTHORS = ["yuri", "claude"] as const;
export type Author = (typeof AUTHORS)[number];

/**
 * The readable id of an item: lower case letters, digits and single hyphens,
 * 3 to 60 characters. The same rule is a check constraint on the two `slug`
 * columns.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SLUG_MIN = 3;
export const SLUG_MAX = 60;

const slugCheck = (slug: AnyPgColumn) =>
	sql`${slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${slug}) between ${sql.raw(String(SLUG_MIN))} and ${sql.raw(String(SLUG_MAX))}`;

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
		/** The readable id, such as `tech-lead-sre-team`; Yuri may rename it. */
		slug: text("slug").notNull().unique(),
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
		/**
		 * Who last wrote the content (title, text, link, period, weight): Yuri,
		 * or an AI caller. A version that takes Claude's text when it updates from
		 * the pool shows it as a change to review.
		 */
		contentBy: text("content_by").$type<Author>().notNull(),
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
		check("cv_items_slug_check", slugCheck(t.slug)),
		check(
			"cv_items_content_by_check",
			sql`${t.contentBy} in (${quoted(AUTHORS)})`,
		),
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
		/** The version this one was copied from; null when that one is deleted. */
		fromVersionId: integer("from_version_id").references(
			(): AnyPgColumn => cvVersions.id,
			{ onDelete: "set null" },
		),
		/** The revision that was copied; null with its version. */
		fromRevisionId: integer("from_revision_id").references(
			(): AnyPgColumn => cvRevisions.id,
			{ onDelete: "set null" },
		),
		createdBy: text("created_by").$type<Author>().notNull(),
		/** What the posting asks for and the gaps, written by the agent. */
		brief: text("brief"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check(
			"cv_versions_name_check",
			sql`${t.name} = btrim(${t.name}) and ${t.name} <> ''`,
		),
		check(
			"cv_versions_created_by_check",
			sql`${t.createdBy} in (${quoted(AUTHORS)})`,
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
		/** Who wrote the revision: one author each. */
		author: text("author").$type<Author>().notNull(),
		/**
		 * For a revision written by Claude: the revision it was copied from, set
		 * on every such revision. May point into another version. Null for
		 * Yuri's revisions. Where each pending entry is compared with is on the
		 * entry (`cv_revision_items.review_base_revision_id`).
		 */
		reviewBaseRevisionId: integer("review_base_revision_id").references(
			(): AnyPgColumn => cvRevisions.id,
			{ onDelete: "set null" },
		),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		unique("cv_revisions_version_id_number_unique").on(t.versionId, t.number),
		check(
			"cv_revisions_author_check",
			sql`${t.author} in (${quoted(AUTHORS)})`,
		),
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
		/**
		 * The same number in every copy of this entry, so revisions and versions
		 * of one family can be matched. A new entry takes the next number; a
		 * copy gives its own number explicitly.
		 */
		entryKey: integer("entry_key").notNull().generatedByDefaultAsIdentity(),
		/**
		 * The readable id of an entry that has no pool item; an entry with one
		 * shows the pool's id. Unique inside a revision.
		 */
		slug: text("slug"),
		/** `pending` while Yuri has not looked at Claude's change; else null. */
		review: text("review").$type<"pending">(),
		/**
		 * For a pending entry: the revision it is compared with, the one Claude's
		 * revision was copied from when the entry first became pending. Kept
		 * through every copy while the entry stays pending; null otherwise (and
		 * when that revision is deleted).
		 */
		reviewBaseRevisionId: integer("review_base_revision_id").references(
			(): AnyPgColumn => cvRevisions.id,
			{ onDelete: "set null" },
		),
		/** Claude's one line on why, set with the change. */
		reason: text("reason"),
		/** Claude proposes to remove this entry. Only with `review = 'pending'`. */
		removed: boolean("removed").notNull().default(false),
		/**
		 * The entry is in the CV but archived: the page shows it faded, and no
		 * output (HTML, text, YAML, the text sent with a submission) has it. Every
		 * copy keeps it. The pool's own flag only says how an entry starts when
		 * it is added to a version.
		 */
		archived: boolean("archived").notNull().default(false),
	},
	(t) => [
		uniqueIndex("cv_revision_items_revision_id_entry_key_idx").on(
			t.revisionId,
			t.entryKey,
		),
		uniqueIndex("cv_revision_items_revision_id_slug_idx")
			.on(t.revisionId, t.slug)
			.where(sql`${t.slug} is not null`),
		check(
			"cv_revision_items_slug_check",
			sql`${t.slug} is null or (${slugCheck(t.slug)})`,
		),
		check("cv_revision_items_review_check", sql`${t.review} = 'pending'`),
		check(
			"cv_revision_items_review_base_check",
			sql`${t.reviewBaseRevisionId} is null or ${t.review} is not null`,
		),
		check(
			"cv_revision_items_removed_check",
			sql`not ${t.removed} or ${t.review} is not null`,
		),
		index("cv_revision_items_revision_id_idx").on(t.revisionId),
		index("cv_revision_items_item_id_idx").on(t.itemId),
		check("cv_revision_items_kind_check", sql`${t.kind} in (${quoted(KINDS)})`),
		check(
			"cv_revision_items_parent_check",
			sql`(${t.kind} = 'bullet') = (${t.parentId} is not null)`,
		),
	],
);

/**
 * A merge of one version (the source) into another (the target): one row per
 * merge that changed anything. It gives the next merge of the same pair its
 * base (`source_revision_id`) and lets History name the target's revision as
 * a merge. A row goes with either version.
 */
export const cvMerges = pgTable(
	"cv_merges",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		targetVersionId: integer("target_version_id")
			.notNull()
			.references(() => cvVersions.id, { onDelete: "cascade" }),
		sourceVersionId: integer("source_version_id")
			.notNull()
			.references(() => cvVersions.id, { onDelete: "cascade" }),
		/** The source's newest revision when it was merged; null when that revision is deleted. */
		sourceRevisionId: integer("source_revision_id").references(
			() => cvRevisions.id,
			{ onDelete: "set null" },
		),
		/** The target's revision the merge made; null when that revision is deleted. */
		targetRevisionId: integer("target_revision_id").references(
			() => cvRevisions.id,
			{ onDelete: "set null" },
		),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("cv_merges_pair_idx").on(t.targetVersionId, t.sourceVersionId),
		index("cv_merges_target_revision_id_idx").on(t.targetRevisionId),
	],
);
