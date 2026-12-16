// The submission tables and the lists of allowed values. See "Tables" in
// docs/designs/submission-manager-sm1.md.

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	index,
	integer,
	numeric,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** Where an application stands with the company (S31). */
export const STAGES = [
	"saved",
	"applied",
	"screening",
	"interviewing",
	"offer",
	"rejected",
	"withdrawn",
] as const;
export type Stage = (typeof STAGES)[number];

/** What a form field asks for (S28). */
export const FIELD_TYPES = [
	"text",
	"long_text",
	"choice",
	"multi_choice",
	"yes_no",
	"date",
	"link",
	"file",
	"money",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/**
 * Where applying through the app stands (S15, S36): `not_started` (SM1), and
 * from SM4's submitting half `awaiting_approval` (an AI asked the user to review),
 * `in_progress` (an attempt is running), `submitted` and `failed`.
 */
export const APPLY_ACTIONS = [
	"not_started",
	"awaiting_approval",
	"in_progress",
	"submitted",
	"failed",
] as const;
export type ApplyAction = (typeof APPLY_ACTIONS)[number];

/** What an attempt does: fill and stop, or fill and press submit. */
export const ATTEMPT_KINDS = ["preview", "submit"] as const;
export type AttemptKind = (typeof ATTEMPT_KINDS)[number];

/** The browser driver of an attempt (S45). */
export const ATTEMPT_DRIVERS = ["playwright", "firecrawl"] as const;
export type AttemptDriver = (typeof ATTEMPT_DRIVERS)[number];

/** How an attempt ended; null while it runs. */
export const ATTEMPT_OUTCOMES = ["submitted", "previewed", "failed"] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

/** Who wrote a value, or set a stage. */
export const ORIGINS = ["user", "ai"] as const;
export type Origin = (typeof ORIGINS)[number];

export const MONEY_PERIODS = ["hour", "month", "year"] as const;
export type MoneyPeriod = (typeof MONEY_PERIODS)[number];

/** Which part of a value a `submission_field_values` row holds. */
export const VALUE_PARTS = [
	"value",
	"amount",
	"currency",
	"period",
	"name",
	"location",
] as const;
export type ValuePart = (typeof VALUE_PARTS)[number];

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/** One job application. */
export const submissions = pgTable(
	"submissions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/**
		 * Refers to `postings.id` in `@exporter/postings`; null for a job with
		 * no stored posting (S24). A plain integer: the key is in the store's
		 * migrations.
		 */
		postingId: integer("posting_id"),
		/** Refers to `companies.id` in `@exporter/companies`; same reason. */
		companyId: integer("company_id"),
		/** Own copy, trimmed. */
		title: text("title").notNull(),
		/** Own copy, as written on the posting or by the user. */
		companyName: text("company_name").notNull(),
		/** Where the employer's form is. */
		formUrl: text("form_url"),
		applyAction: text("apply_action")
			.$type<ApplyAction>()
			.notNull()
			.default("not_started"),
		/** The CV as plain text (S30). */
		cvText: text("cv_text"),
		/**
		 * Refers to `cv_revisions.id` in `@exporter/cv`: the frozen revision
		 * attached to this submission. A plain integer, the key is in the
		 * store's migrations.
		 */
		cvRevisionId: integer("cv_revision_id"),
		/** The letter sent with the application (S62); null when there is none. */
		coverLetter: text("cover_letter"),
		/** When the letter was last set; null exactly when `coverLetter` is. */
		coverLetterUpdatedAt: at("cover_letter_updated_at"),
		note: text("note"),
		/** Never changed. */
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("submissions_posting_id_idx").on(t.postingId),
		index("submissions_company_id_idx").on(t.companyId),
		check("submissions_form_url_check", sql`${t.formUrl} ~* '^https?://'`),
		check(
			"submissions_apply_action_check",
			sql`${t.applyAction} in (${quoted(APPLY_ACTIONS)})`,
		),
		// The letter and its time are both set or both null (the design's check).
		check(
			"submissions_cover_letter_check",
			sql`(${t.coverLetter} is null) = (${t.coverLetterUpdatedAt} is null)`,
		),
	],
);

/**
 * One row each time a submission enters a stage (S16). The current stage is
 * the row with the newest `entered_at`, then the highest `id`.
 */
export const submissionStages = pgTable(
	"submission_stages",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		submissionId: integer("submission_id")
			.notNull()
			.references(() => submissions.id, { onDelete: "cascade" }),
		stage: text("stage").$type<Stage>().notNull(),
		enteredAt: at("entered_at").notNull().defaultNow(),
		/** Free text for how the stage ended ("passed", "no reply"). */
		outcome: text("outcome"),
		note: text("note"),
		/**
		 * Refers to `company_people.id` in `@exporter/companies`; a plain
		 * integer, the key is in the store's migrations.
		 */
		personId: integer("person_id"),
		setBy: text("set_by").$type<Origin>().notNull(),
	},
	(t) => [
		index("submission_stages_submission_id_entered_at_idx").on(
			t.submissionId,
			t.enteredAt,
		),
		check(
			"submission_stages_stage_check",
			sql`${t.stage} in (${quoted(STAGES)})`,
		),
		check(
			"submission_stages_set_by_check",
			sql`${t.setBy} in (${quoted(ORIGINS)})`,
		),
	],
);

/** One question on the employer's form (S37). Its type never changes. */
export const submissionFields = pgTable(
	"submission_fields",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		submissionId: integer("submission_id")
			.notNull()
			.references(() => submissions.id, { onDelete: "cascade" }),
		/** The question as the form words it, trimmed, not blank. Not unique. */
		label: text("label").notNull(),
		type: text("type").$type<FieldType>().notNull(),
		required: boolean("required").notNull().default(false),
		/** Order on the page. Not unique; ties are ordered by `id`. */
		position: integer("position").notNull(),
		/** The form's own help text. */
		hint: text("hint"),
		/** Who wrote the current value; null while the field has no value. */
		valueOrigin: text("value_origin").$type<Origin>(),
		/** For example "from the CV"; null while the field has no value. */
		originNote: text("origin_note"),
		/**
		 * The key of the profile entry the value was copied from (S17). A plain
		 * text, not a foreign key: deleting or renaming an entry leaves it.
		 */
		profileKey: text("profile_key"),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("submission_fields_submission_id_position_idx").on(
			t.submissionId,
			t.position,
		),
		check(
			"submission_fields_type_check",
			sql`${t.type} in (${quoted(FIELD_TYPES)})`,
		),
		check(
			"submission_fields_value_origin_check",
			sql`${t.valueOrigin} is null or ${t.valueOrigin} in (${quoted(ORIGINS)})`,
		),
	],
);

/** The choices a `choice` or `multi_choice` field offers. */
export const submissionFieldOptions = pgTable(
	"submission_field_options",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		fieldId: integer("field_id")
			.notNull()
			.references(() => submissionFields.id, { onDelete: "cascade" }),
		/** Trimmed, not blank. */
		label: text("label").notNull(),
		/** The option's place in the list: 0, 1, 2, ... */
		position: integer("position").notNull(),
	},
	(t) => [
		index("submission_field_options_field_id_idx").on(t.fieldId, t.position),
		unique("submission_field_options_field_id_label_unique").on(
			t.fieldId,
			t.label,
		),
	],
);

/**
 * The value of a field, one plain value per row (S37). A field with no value
 * has no rows. `values.ts` maps a value to rows and back.
 */
export const submissionFieldValues = pgTable(
	"submission_field_values",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		fieldId: integer("field_id")
			.notNull()
			.references(() => submissionFields.id, { onDelete: "cascade" }),
		part: text("part").$type<ValuePart>().notNull(),
		/** Order, for multiple choice. 0 otherwise. */
		position: integer("position").notNull().default(0),
		valueText: text("value_text"),
		/** At most 12 digits before the point and 2 after. */
		valueNumber: numeric("value_number", {
			precision: 14,
			scale: 2,
			mode: "number",
		}),
		/** `YYYY-MM-DD`, with no time zone shift. */
		valueDate: date("value_date", { mode: "string" }),
		valueBoolean: boolean("value_boolean"),
	},
	(t) => [
		unique("submission_field_values_field_id_part_position_unique").on(
			t.fieldId,
			t.part,
			t.position,
		),
		check(
			"submission_field_values_part_check",
			sql`${t.part} in (${quoted(VALUE_PARTS)})`,
		),
		check(
			"submission_field_values_one_value_check",
			sql`num_nonnulls(${t.valueText}, ${t.valueNumber}, ${t.valueDate}, ${t.valueBoolean}) = 1`,
		),
	],
);

/**
 * One preview or submit through a browser driver, with the evidence of what
 * happened (S20). The screenshots are files under `EVIDENCE_DIR`; the row
 * keeps their paths, relative to that folder. A row with no `finished_at` is
 * running: at most one for each submission.
 */
export const submissionAttempts = pgTable(
	"submission_attempts",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		submissionId: integer("submission_id")
			.notNull()
			.references(() => submissions.id, { onDelete: "cascade" }),
		kind: text("kind").$type<AttemptKind>().notNull(),
		driver: text("driver").$type<AttemptDriver>().notNull(),
		/** Null while the attempt runs. */
		outcome: text("outcome").$type<AttemptOutcome>(),
		/** Why it failed, or what was left out of the form. */
		reason: text("reason"),
		finalUrl: text("final_url"),
		/** The page's text after the run, at most 20,000 characters. */
		pageText: text("page_text"),
		/** Paths under `EVIDENCE_DIR`; null when there is none. */
		beforePath: text("before_path"),
		afterPath: text("after_path"),
		/** `valuesFingerprint` of what the user reviewed. */
		fingerprint: text("fingerprint").notNull(),
		workflowId: text("workflow_id").notNull(),
		startedAt: at("started_at").notNull().defaultNow(),
		finishedAt: at("finished_at"),
	},
	(t) => [
		index("submission_attempts_submission_id_idx").on(t.submissionId, t.id),
		uniqueIndex("submission_attempts_one_running_idx")
			.on(t.submissionId)
			.where(sql`${t.finishedAt} is null`),
		check(
			"submission_attempts_kind_check",
			sql`${t.kind} in (${quoted(ATTEMPT_KINDS)})`,
		),
		check(
			"submission_attempts_driver_check",
			sql`${t.driver} in (${quoted(ATTEMPT_DRIVERS)})`,
		),
		check(
			"submission_attempts_outcome_check",
			sql`${t.outcome} is null or ${t.outcome} in (${quoted(ATTEMPT_OUTCOMES)})`,
		),
		check(
			"submission_attempts_finished_check",
			sql`(${t.outcome} is null) = (${t.finishedAt} is null)`,
		),
		check(
			"submission_attempts_page_text_check",
			sql`${t.pageText} is null or length(${t.pageText}) <= 20000`,
		),
	],
);
