// The CV tables and the lists of allowed values. See "Data" in
// docs/designs/submission-manager-sm8.md.

import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	index,
	integer,
	pgTable,
	primaryKey,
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
	"phone",
	"email",
	"linkedin",
	"github",
	"languages",
] as const;
export type HeaderLine = (typeof HEADER_LINES)[number];

/** The skill weights the user may give, from least to most. */
export const MIN_WEIGHT = 1;
export const MAX_WEIGHT = 10;

/** Who wrote an item or a CV: the user, or an AI caller. */
export const AUTHORS = ["user", "claude"] as const;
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

/** The templates a CV can be rendered in. */
export const TEMPLATE_NAMES = ["site", "classic"] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

/** `added` or `removed`: Claude's change to a CV that the user has not settled. */
export const PENDING_MARKS = ["added", "removed"] as const;
export type PendingMark = (typeof PENDING_MARKS)[number];

/**
 * The library: every item a CV can pick. A bullet belongs to an experience or
 * a project; every other kind has no parent. An item has one text, the same in
 * every CV that picks it.
 */
export const cvItems = pgTable(
	"cv_items",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** The readable id, such as `tech-lead-sre-team`; the user may rename it. */
		slug: text("slug").notNull().unique(),
		kind: text("kind").$type<Kind>().notNull(),
		parentId: integer("parent_id").references((): AnyPgColumn => cvItems.id, {
			onDelete: "cascade",
		}),
		/**
		 * The original item this one is a new wording of (always the root, never
		 * a version); null for an original, and when that item is deleted.
		 */
		versionOf: integer("version_of").references((): AnyPgColumn => cvItems.id, {
			onDelete: "set null",
		}),
		title: text("title"),
		text: text("text"),
		link: text("link"),
		/** As written: "02/2024 to Present". */
		period: text("period"),
		/** 1 to 10, for a skill. */
		weight: integer("weight"),
		/**
		 * Who last wrote the content (title, text, link, period, weight): the user,
		 * or an AI caller. Stays `claude` until the user edits it or marks it read.
		 */
		contentBy: text("content_by").$type<Author>().notNull(),
		/** Order among the items of the same kind and parent; ties by `id`. */
		position: integer("position").notNull(),
		/** For example why a draft was declined. */
		note: text("note"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("cv_items_parent_id_idx").on(t.parentId),
		index("cv_items_version_of_idx").on(t.versionOf),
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

/** A named CV: a template, the section settings and the items it picks. */
export const cvVersions = pgTable(
	"cv_versions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** Trimmed, not blank. */
		name: text("name").notNull().unique(),
		/**
		 * Refers to `submissions.id` in `@exporter/submissions`: the submission
		 * this CV was made for. A plain integer, the key is in the store's
		 * migrations.
		 */
		submissionId: integer("submission_id"),
		/** The CV this one was forked from; null when that one is deleted. */
		fromVersionId: integer("from_version_id").references(
			(): AnyPgColumn => cvVersions.id,
			{ onDelete: "set null" },
		),
		createdBy: text("created_by").$type<Author>().notNull(),
		/** What the posting asks for and the gaps, written by the agent. */
		brief: text("brief"),
		/** The template the CV is rendered in unless a call names another. */
		template: text("template").$type<TemplateName>().notNull().default("site"),
		/**
		 * Claude changed this CV and the user has not approved it: it can be
		 * attached to a submission, but the submission is not sent until they
		 * do (S67).
		 */
		needsApproval: boolean("needs_approval").notNull().default(false),
		skillsTitle: text("skills_title").notNull().default("Skills"),
		/** Skills lighter than this are left out of the CV. */
		skillsMinWeight: integer("skills_min_weight").notNull().default(1),
		projectsTitle: text("projects_title").notNull().default("Projects"),
		experienceTitle: text("experience_title")
			.notNull()
			.default("Professional Experience"),
		/**
		 * Where "Export to file" writes this CV's YAML (`cv.exportToFile`): an
		 * absolute path on the API's machine. Not copied by a fork.
		 */
		exportPath: text("export_path"),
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
		check(
			"cv_versions_template_check",
			sql`${t.template} in (${quoted(TEMPLATE_NAMES)})`,
		),
	],
);

/**
 * One item a CV picks. `position` is the order among the picks with the same
 * kind and parent. A bullet's pick is only shown when its parent's is.
 */
export const cvPicks = pgTable(
	"cv_picks",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		versionId: integer("version_id")
			.notNull()
			.references(() => cvVersions.id, { onDelete: "cascade" }),
		itemId: integer("item_id")
			.notNull()
			.references(() => cvItems.id, { onDelete: "cascade" }),
		position: integer("position").notNull(),
		/** Claude's change that the user has not settled; null once settled. */
		pending: text("pending").$type<PendingMark>(),
		/** Claude's one line on why, set with the mark. */
		reason: text("reason"),
	},
	(t) => [
		unique("cv_picks_version_id_item_id_unique").on(t.versionId, t.itemId),
		index("cv_picks_item_id_idx").on(t.itemId),
		check(
			"cv_picks_pending_check",
			sql`${t.pending} is null or ${t.pending} in (${quoted(PENDING_MARKS)})`,
		),
	],
);

/**
 * What was sent: a snapshot of a CV at the time it was attached to a
 * submission. It outlives the CV.
 */
export const cvRevisions = pgTable(
	"cv_revisions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** The CV the snapshot was taken of; null when that CV is deleted. */
		versionId: integer("version_id").references(() => cvVersions.id, {
			onDelete: "set null",
		}),
		/** 1, 2, ... inside the CV. */
		number: integer("number").notNull(),
		skillsTitle: text("skills_title").notNull().default("Skills"),
		skillsMinWeight: integer("skills_min_weight").notNull().default(1),
		projectsTitle: text("projects_title").notNull().default("Projects"),
		experienceTitle: text("experience_title")
			.notNull()
			.default("Professional Experience"),
		template: text("template").$type<TemplateName>().notNull().default("site"),
		/** When the snapshot was taken. */
		frozenAt: at("frozen_at").notNull(),
		note: text("note"),
		/**
		 * The CV waited for the user's review (Claude's changes) when the snapshot
		 * was taken. Such a snapshot is sent only once they reviewed the CV and it
		 * still renders the same (S67).
		 */
		unreviewed: boolean("unreviewed").notNull().default(false),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		unique("cv_revisions_version_id_number_unique").on(t.versionId, t.number),
		check(
			"cv_revisions_template_check",
			sql`${t.template} in (${quoted(TEMPLATE_NAMES)})`,
		),
	],
);

/** An item of a snapshot: a copy of the text at the time. */
export const cvRevisionItems = pgTable(
	"cv_revision_items",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		revisionId: integer("revision_id")
			.notNull()
			.references(() => cvRevisions.id, { onDelete: "cascade" }),
		/** The library item; null when it was deleted since. */
		itemId: integer("item_id").references(() => cvItems.id, {
			onDelete: "set null",
		}),
		/** The parent inside the same snapshot. */
		parentId: integer("parent_id").references(
			(): AnyPgColumn => cvRevisionItems.id,
			{ onDelete: "cascade" },
		),
		kind: text("kind").$type<Kind>().notNull(),
		position: integer("position").notNull(),
		slug: text("slug").notNull(),
		title: text("title"),
		text: text("text"),
		link: text("link"),
		period: text("period"),
		weight: integer("weight"),
	},
	(t) => [
		uniqueIndex("cv_revision_items_revision_id_slug_idx").on(
			t.revisionId,
			t.slug,
		),
		check("cv_revision_items_slug_check", slugCheck(t.slug)),
		index("cv_revision_items_revision_id_idx").on(t.revisionId),
		index("cv_revision_items_item_id_idx").on(t.itemId),
		check("cv_revision_items_kind_check", sql`${t.kind} in (${quoted(KINDS)})`),
		check(
			"cv_revision_items_parent_check",
			sql`(${t.kind} = 'bullet') = (${t.parentId} is not null)`,
		),
	],
);

/** The most tags one item has. */
export const MAX_TAGS = 10;
export const TAG_MAX = 24;
export const TAG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A free label on a library item, such as `leadership` or `sre`. */
export const cvItemTags = pgTable(
	"cv_item_tags",
	{
		itemId: integer("item_id")
			.notNull()
			.references(() => cvItems.id, { onDelete: "cascade" }),
		tag: text("tag").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.itemId, t.tag] }),
		check(
			"cv_item_tags_tag_check",
			sql`${t.tag} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.tag}) between 1 and ${sql.raw(String(TAG_MAX))}`,
		),
	],
);
