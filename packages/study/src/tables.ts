// The study tables (ST2). See "2. Data" in docs/designs/study-st2.md.
//
// The callers and the tracker's stages repeat the lists in `@exporter/contract`
// and `@exporter/submissions`, because packages never import each other;
// `apps/api/src/study-lists.test.ts` keeps them equal. The keys to
// `submissions` and `submission_stages` are in the store's hand-written
// migration 0031_study_keys.sql.

import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	date,
	doublePrecision,
	index,
	integer,
	jsonb,
	pgTable,
	smallint,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** Who called an operation: the contract's `STARTED_BY`. */
export const STARTED_BY = [
	"page",
	"cli",
	"chat",
	"mcp",
	"schedule",
	"agent",
] as const;
export type StartedBy = (typeof STARTED_BY)[number];
/** The AI callers, capped per day: the contract's `AI_CALLERS`. */
export const AI_CALLERS: readonly StartedBy[] = ["chat", "mcp", "agent"];
/**
 * The callers that are the user themself, the page and the CLI: the runs
 * package's `ATTENDED`. Only their grades and answers are recorded, so an AI
 * caller cannot make the evidence (mastery, weakness, score) it then cites.
 */
export const ATTENDED: readonly StartedBy[] = ["page", "cli"];

/** The tracker's stages: `STAGES` in `@exporter/submissions`. */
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

export const SOURCE_TIERS = ["primary", "curated", "anecdotal"] as const;
export type SourceTier = (typeof SOURCE_TIERS)[number];

export const ATTEMPT_KINDS = [
	"choice",
	"numeric",
	"order",
	"clip",
	"drill",
	"sql",
	"manifest",
	"shell",
] as const;
export type AttemptKind = (typeof ATTEMPT_KINDS)[number];
/**
 * Kinds the database already allows but the app does not write yet: PromQL
 * checks (ST5 slice 3), so that slice needs no migration of its own.
 */
const RESERVED_ATTEMPT_KINDS = ["promql"] as const;

export const FLAG_RESOLUTIONS = [
	"card_retired",
	"block_changed",
	"block_removed",
] as const;
export type FlagResolution = (typeof FLAG_RESOLUTIONS)[number];

/** One entry of a topic's demand: a submission that asks for it. */
export type DemandEntry = { submissionId: number; quote: string };

/**
 * One CV item that shows a topic (ST6), with the words of its text that do:
 * checked when written, and counted at read time only while still true.
 */
export type CvEvidence = { cvItemId: number; quote: string };

/** The kinds of interview round (ST6): the contract's `ROUND_KINDS`. */
export const ROUND_KINDS = [
	"recruiter_screen",
	"technical",
	"system_design",
	"coding",
	"behavioural",
	"hiring_manager",
	"other",
] as const;
export type RoundKind = (typeof ROUND_KINDS)[number];

/** How a question or a practice went (ST6), best first. */
export const OUTCOMES = ["nailed", "shaky", "blanked"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

const SLUG_SQL = "'^[a-z0-9]+(-[a-z0-9]+)*$'";

export const studyTopics = pgTable(
	"study_topics",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		slug: text("slug").notNull().unique(),
		title: text("title").notNull(),
		/** Replaced whole by `study.setDemand`. */
		demand: jsonb("demand").$type<DemandEntry[]>().notNull().default([]),
		/** The CV items that show the topic (ST6); replaced whole by `setDemand` when sent. */
		cvEvidence: jsonb("cv_evidence")
			.$type<CvEvidence[]>()
			.notNull()
			.default([]),
		/** Null until the first `setDemand`. */
		demandSetAt: at("demand_set_at"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check(
			"study_topics_slug_check",
			sql`${t.slug} ~ ${sql.raw(SLUG_SQL)} and char_length(${t.slug}) between 3 and 60`,
		),
		check(
			"study_topics_title_check",
			sql`char_length(${t.title}) between 1 and 120`,
		),
	],
);

/** One upcoming interview per submission (Problem 1). */
export const studyInterviews = pgTable(
	"study_interviews",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** Refers to `submissions.id`; the key is in 0031_study_keys.sql. */
		submissionId: integer("submission_id").notNull().unique(),
		/** Refers to `submission_stages.id`; the key is in 0031_study_keys.sql. */
		stageId: integer("stage_id"),
		at: at("at").notNull(),
		/** The kind of round (ST6); null when not known. */
		kind: text("kind").$type<RoundKind>(),
		/** What they said the round covers (ST6), 1 to 500 characters. */
		covers: text("covers"),
		setBy: text("set_by").$type<StartedBy>().notNull(),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check(
			"study_interviews_set_by_check",
			sql`${t.setBy} in (${quoted(STARTED_BY)})`,
		),
		check(
			"study_interviews_kind_check",
			sql`${t.kind} in (${quoted(ROUND_KINDS)})`,
		),
		check(
			"study_interviews_covers_check",
			sql`char_length(${t.covers}) between 1 and 500`,
		),
	],
);

export const studySources = pgTable(
	"study_sources",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** Normalized (`normalizeUrl`). */
		url: text("url").notNull().unique(),
		title: text("title").notNull(),
		tier: text("tier").$type<SourceTier>().notNull(),
		/** When the skill last read it. */
		readAt: at("read_at"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check("study_sources_url_check", sql`${t.url} ~ '^https?://'`),
		check(
			"study_sources_title_check",
			sql`char_length(${t.title}) between 1 and 200`,
		),
		check(
			"study_sources_tier_check",
			sql`${t.tier} in (${quoted(SOURCE_TIERS)})`,
		),
	],
);

/** One page per topic in ST2. */
export const studyPages = pgTable(
	"study_pages",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		topicId: integer("topic_id")
			.notNull()
			.unique()
			.references(() => studyTopics.id, { onDelete: "cascade" }),
		/** The checked `{ root, elements }`, stored exactly as sent. */
		document: jsonb("document").$type<unknown>().notNull(),
		/** 1 on the first write, +1 on every write. */
		version: integer("version").notNull(),
		writtenBy: text("written_by").$type<StartedBy>().notNull(),
		/** Who wrote the first version; the page cap counts it. */
		createdBy: text("created_by").$type<StartedBy>().notNull(),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check(
			"study_pages_written_by_check",
			sql`${t.writtenBy} in (${quoted(STARTED_BY)})`,
		),
		check(
			"study_pages_created_by_check",
			sql`${t.createdBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/** Every version of a page, the current one included. */
export const studyPageRevisions = pgTable(
	"study_page_revisions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		pageId: integer("page_id")
			.notNull()
			.references(() => studyPages.id, { onDelete: "cascade" }),
		version: integer("version").notNull(),
		document: jsonb("document").$type<unknown>().notNull(),
		writtenBy: text("written_by").$type<StartedBy>().notNull(),
		writtenAt: at("written_at").notNull(),
		/** For example "card 12 replaced by 31" on a server-made revision. */
		note: text("note"),
	},
	(t) => [
		unique("study_page_revisions_page_id_version_unique").on(
			t.pageId,
			t.version,
		),
		check(
			"study_page_revisions_written_by_check",
			sql`${t.writtenBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/** A flash card and its FSRS state (`ts-fsrs` 5.x `Card`). Never edited. */
export const studyCards = pgTable(
	"study_cards",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		topicId: integer("topic_id")
			.notNull()
			.references(() => studyTopics.id, { onDelete: "cascade" }),
		sourceId: integer("source_id")
			.notNull()
			.references(() => studySources.id, { onDelete: "restrict" }),
		front: text("front").notNull(),
		back: text("back").notNull(),
		/** Lower case, whitespace collapsed: finds duplicates. */
		frontKey: text("front_key").notNull(),
		due: at("due").notNull(),
		stability: doublePrecision("stability").notNull(),
		difficulty: doublePrecision("difficulty").notNull(),
		/** Deprecated in ts-fsrs 5.x, kept so the card round-trips. */
		elapsedDays: integer("elapsed_days").notNull(),
		scheduledDays: integer("scheduled_days").notNull(),
		learningSteps: integer("learning_steps").notNull(),
		reps: integer("reps").notNull(),
		lapses: integer("lapses").notNull(),
		/** 0 New, 1 Learning, 2 Review, 3 Relearning. */
		state: smallint("state").notNull(),
		lastReview: at("last_review"),
		/** Set once; never cleared. */
		retiredAt: at("retired_at"),
		replacedBy: integer("replaced_by").references(
			(): AnyPgColumn => studyCards.id,
			{ onDelete: "set null" },
		),
		/** The card cap counts it. */
		createdBy: text("created_by").$type<StartedBy>().notNull(),
		createdAt: at("created_at").notNull(),
	},
	(t) => [
		uniqueIndex("study_cards_topic_id_front_key_live_idx")
			.on(t.topicId, t.frontKey)
			.where(sql`${t.retiredAt} is null`),
		index("study_cards_due_live_idx")
			.on(t.due)
			.where(sql`${t.retiredAt} is null`),
		index("study_cards_topic_id_idx").on(t.topicId),
		check(
			"study_cards_front_check",
			sql`char_length(${t.front}) between 1 and 500`,
		),
		check(
			"study_cards_back_check",
			sql`char_length(${t.back}) between 1 and 1500`,
		),
		check("study_cards_state_check", sql`${t.state} between 0 and 3`),
		check(
			"study_cards_created_by_check",
			sql`${t.createdBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/** One grade of a card: the `ReviewLog` `f.next()` returned. */
export const studyReviews = pgTable(
	"study_reviews",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		cardId: integer("card_id")
			.notNull()
			.references(() => studyCards.id, { onDelete: "cascade" }),
		/** 1 Again, 2 Hard, 3 Good, 4 Easy. */
		rating: smallint("rating").notNull(),
		state: smallint("state").notNull(),
		due: at("due").notNull(),
		stability: doublePrecision("stability").notNull(),
		difficulty: doublePrecision("difficulty").notNull(),
		elapsedDays: integer("elapsed_days").notNull(),
		lastElapsedDays: integer("last_elapsed_days").notNull(),
		scheduledDays: integer("scheduled_days").notNull(),
		learningSteps: integer("learning_steps").notNull(),
		/** `ReviewLog.review`. */
		reviewedAt: at("reviewed_at").notNull(),
		sessionId: uuid("session_id"),
		/**
		 * Which showing of the card in the session: 0 the first, 1 the re-show
		 * after Again. A retry repeats it; a re-show does not.
		 */
		pass: smallint("pass").notNull().default(0),
		durationMs: integer("duration_ms"),
		startedBy: text("started_by").$type<StartedBy>().notNull(),
	},
	(t) => [
		index("study_reviews_card_id_reviewed_at_idx").on(t.cardId, t.reviewedAt),
		uniqueIndex("study_reviews_session_id_card_id_pass_idx")
			.on(t.sessionId, t.cardId, t.pass)
			.where(sql`${t.sessionId} is not null`),
		check("study_reviews_rating_check", sql`${t.rating} between 1 and 4`),
		check("study_reviews_pass_check", sql`${t.pass} between 0 and 1`),
		check(
			"study_reviews_duration_ms_check",
			sql`${t.durationMs} between 0 and 300000`,
		),
		check(
			"study_reviews_started_by_check",
			sql`${t.startedBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/** The kinds of dataset: `DATASET_KINDS` in `@exporter/blocks`. */
export const DATASET_KINDS = ["series", "sql", "shell"] as const;
export type DatasetKind = (typeof DATASET_KINDS)[number];
/** A kind the database already allows for ST5 slice 3 (PromQL's `metrics`), so it needs no migration. */
const RESERVED_DATASET_KINDS = ["metrics"] as const;

/** A drill's scenario data (ST4): checked by `checkDataset`, stored as sent. */
export const studyDatasets = pgTable(
	"study_datasets",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** The upsert key. */
		name: text("name").notNull().unique(),
		title: text("title").notNull(),
		kind: text("kind").$type<DatasetKind>().notNull(),
		data: jsonb("data").$type<unknown>().notNull(),
		createdBy: text("created_by").$type<StartedBy>().notNull(),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check(
			"study_datasets_name_check",
			sql`${t.name} ~ ${sql.raw(SLUG_SQL)} and char_length(${t.name}) between 3 and 60`,
		),
		check(
			"study_datasets_title_check",
			sql`char_length(${t.title}) between 1 and 120`,
		),
		check(
			"study_datasets_kind_check",
			sql`${t.kind} in (${quoted([...DATASET_KINDS, ...RESERVED_DATASET_KINDS])})`,
		),
		check(
			"study_datasets_created_by_check",
			sql`${t.createdBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/**
 * One answer to a check, a clip watched or skipped, or a drill run. `item`
 * names a part of the block (a playlist's stop or check, ST4); '' for a
 * block answered whole.
 */
export const studyAttempts = pgTable(
	"study_attempts",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		pageId: integer("page_id")
			.notNull()
			.references(() => studyPages.id, { onDelete: "cascade" }),
		/** The version the answer was graded against. */
		pageVersion: integer("page_version").notNull(),
		blockKey: text("block_key").notNull(),
		/** A part of the block; '' when the block is answered whole. */
		item: text("item").notNull().default(""),
		topicId: integer("topic_id")
			.notNull()
			.references(() => studyTopics.id, { onDelete: "cascade" }),
		kind: text("kind").$type<AttemptKind>().notNull(),
		/** The `Answer`, `{ watched }` for a clip, `{ choices }` for a drill. */
		answer: jsonb("answer").$type<unknown>().notNull(),
		/** Null for a clip; for a drill, whether the run scored full. */
		correct: boolean("correct"),
		/** The `Verdict` or `DrillVerdict`. */
		detail: jsonb("detail").$type<unknown>(),
		sessionId: uuid("session_id"),
		durationMs: integer("duration_ms"),
		startedBy: text("started_by").$type<StartedBy>().notNull(),
		answeredAt: at("answered_at").notNull(),
	},
	(t) => [
		index("study_attempts_page_id_block_key_answered_at_idx").on(
			t.pageId,
			t.blockKey,
			t.answeredAt,
		),
		index("study_attempts_topic_id_idx").on(t.topicId),
		uniqueIndex("study_attempts_session_id_page_id_block_key_item_idx")
			.on(t.sessionId, t.pageId, t.blockKey, t.item)
			.where(sql`${t.sessionId} is not null`),
		check(
			"study_attempts_item_check",
			sql`${t.item} = '' or (${t.item} ~ ${sql.raw(SLUG_SQL)} and char_length(${t.item}) <= 32)`,
		),
		check(
			"study_attempts_kind_check",
			sql`${t.kind} in (${quoted([...ATTEMPT_KINDS, ...RESERVED_ATTEMPT_KINDS])})`,
		),
		check(
			"study_attempts_duration_ms_check",
			sql`${t.durationMs} between 0 and 1800000`,
		),
		check(
			"study_attempts_started_by_check",
			sql`${t.startedBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/** The user's "this is wrong" on a card or a block; resolves itself. */
export const studyFlags = pgTable(
	"study_flags",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		cardId: integer("card_id").references(() => studyCards.id, {
			onDelete: "cascade",
		}),
		pageId: integer("page_id").references(() => studyPages.id, {
			onDelete: "cascade",
		}),
		blockKey: text("block_key"),
		note: text("note"),
		startedBy: text("started_by").$type<StartedBy>().notNull(),
		createdAt: at("created_at").notNull(),
		resolvedAt: at("resolved_at"),
		resolution: text("resolution").$type<FlagResolution>(),
	},
	(t) => [
		index("study_flags_card_id_idx").on(t.cardId),
		index("study_flags_page_id_idx").on(t.pageId),
		check(
			"study_flags_target_check",
			sql`(${t.cardId} is not null and ${t.pageId} is null and ${t.blockKey} is null) or (${t.cardId} is null and ${t.pageId} is not null and ${t.blockKey} is not null)`,
		),
		check("study_flags_note_check", sql`char_length(${t.note}) <= 500`),
		check(
			"study_flags_resolution_check",
			sql`${t.resolution} in (${quoted(FLAG_RESOLUTIONS)})`,
		),
		check(
			"study_flags_started_by_check",
			sql`${t.startedBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/**
 * What the user was asked in an interview round, and how it went (ST6): their own
 * data, written only by the page and the CLI. The keys to `submissions` and
 * `submission_stages` are in the store's hand-written migration.
 */
export const studyDebriefs = pgTable(
	"study_debriefs",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** Refers to `submissions.id` (on delete cascade). */
		submissionId: integer("submission_id").notNull(),
		/** Refers to `submission_stages.id` (on delete set null). */
		stageId: integer("stage_id"),
		kind: text("kind").$type<RoundKind>().notNull(),
		/** The day the round was held, not after today. */
		heldOn: date("held_on", { mode: "string" }).notNull(),
		note: text("note"),
		createdBy: text("created_by").$type<StartedBy>().notNull(),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("study_debriefs_submission_id_idx").on(t.submissionId),
		check(
			"study_debriefs_kind_check",
			sql`${t.kind} in (${quoted(ROUND_KINDS)})`,
		),
		check(
			"study_debriefs_note_check",
			sql`char_length(${t.note}) between 1 and 2000`,
		),
		check(
			"study_debriefs_created_by_check",
			sql`${t.createdBy} in (${quoted(ATTENDED)})`,
		),
	],
);

/** One question of a debrief, its topic (null: untagged) and how it went. */
export const studyDebriefQuestions = pgTable(
	"study_debrief_questions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		debriefId: integer("debrief_id")
			.notNull()
			.references(() => studyDebriefs.id, { onDelete: "cascade" }),
		position: smallint("position").notNull(),
		text: text("text").notNull(),
		topicId: integer("topic_id").references(() => studyTopics.id, {
			onDelete: "set null",
		}),
		/** Who set the tag. */
		taggedBy: text("tagged_by").$type<StartedBy>(),
		outcome: text("outcome").$type<Outcome>().notNull(),
	},
	(t) => [
		unique("study_debrief_questions_debrief_id_position_unique").on(
			t.debriefId,
			t.position,
		),
		index("study_debrief_questions_topic_id_idx").on(t.topicId),
		check(
			"study_debrief_questions_text_check",
			sql`char_length(${t.text}) between 1 and 500`,
		),
		check(
			"study_debrief_questions_outcome_check",
			sql`${t.outcome} in (${quoted(OUTCOMES)})`,
		),
		check(
			"study_debrief_questions_tagged_by_check",
			sql`${t.taggedBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/**
 * The stories picked for an interview (ST6), at most 3. `story_id` refers to
 * `profile_stories.id` (on delete cascade), the key in the store's
 * hand-written migration.
 */
export const studyInterviewStories = pgTable(
	"study_interview_stories",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		interviewId: integer("interview_id")
			.notNull()
			.references(() => studyInterviews.id, { onDelete: "cascade" }),
		storyId: integer("story_id").notNull(),
		position: smallint("position").notNull(),
	},
	(t) => [
		unique("study_interview_stories_interview_id_story_id_unique").on(
			t.interviewId,
			t.storyId,
		),
		index("study_interview_stories_story_id_idx").on(t.storyId),
		check(
			"study_interview_stories_position_check",
			sql`${t.position} between 0 and 2`,
		),
	],
);

/**
 * A question an interviewer may ask about one of the user's CV lines (ST6), with
 * what a strong answer covers. `cv_item_id` refers to `cv_items.id` (on
 * delete cascade), the key in the store's hand-written migration.
 */
export const studyProbes = pgTable(
	"study_probes",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		cvItemId: integer("cv_item_id").notNull(),
		/** The item's title and text when written: a change makes the probe stale. */
		itemText: text("item_text").notNull(),
		question: text("question").notNull(),
		/** 2 to 5 strings of 1 to 160 characters. */
		points: jsonb("points").$type<string[]>().notNull(),
		createdBy: text("created_by").$type<StartedBy>().notNull(),
		retiredAt: at("retired_at"),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("study_probes_cv_item_id_idx").on(t.cvItemId),
		check(
			"study_probes_question_check",
			sql`char_length(${t.question}) between 1 and 300`,
		),
		check(
			"study_probes_points_check",
			sql`jsonb_typeof(${t.points}) = 'array' and jsonb_array_length(${t.points}) between 2 and 5`,
		),
		check(
			"study_probes_created_by_check",
			sql`${t.createdBy} in (${quoted(STARTED_BY)})`,
		),
	],
);

/**
 * One telling of a story or answer to a probe (ST6), self-graded by the user.
 * `story_id` refers to `profile_stories.id` (on delete cascade), the key in
 * the store's hand-written migration. Only the page and the CLI record.
 */
export const studyPractice = pgTable(
	"study_practice",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		storyId: integer("story_id"),
		probeId: integer("probe_id").references(() => studyProbes.id, {
			onDelete: "cascade",
		}),
		outcome: text("outcome").$type<Outcome>().notNull(),
		/** Indices of the points ticked (a story's STAR parts are 0 to 3). */
		covered: smallint("covered").array().notNull(),
		sessionId: uuid("session_id"),
		durationMs: integer("duration_ms"),
		startedBy: text("started_by").$type<StartedBy>().notNull(),
		practicedAt: at("practiced_at").notNull(),
	},
	(t) => [
		index("study_practice_story_id_idx").on(t.storyId),
		index("study_practice_probe_id_idx").on(t.probeId),
		uniqueIndex("study_practice_session_id_story_id_idx")
			.on(t.sessionId, t.storyId)
			.where(sql`${t.sessionId} is not null and ${t.storyId} is not null`),
		uniqueIndex("study_practice_session_id_probe_id_idx")
			.on(t.sessionId, t.probeId)
			.where(sql`${t.sessionId} is not null and ${t.probeId} is not null`),
		check(
			"study_practice_target_check",
			sql`num_nonnulls(${t.storyId}, ${t.probeId}) = 1`,
		),
		check(
			"study_practice_outcome_check",
			sql`${t.outcome} in (${quoted(OUTCOMES)})`,
		),
		check(
			"study_practice_duration_ms_check",
			sql`${t.durationMs} between 0 and 1800000`,
		),
		check(
			"study_practice_started_by_check",
			sql`${t.startedBy} in (${quoted(ATTENDED)})`,
		),
	],
);

/** The entries the user starred (study home); stale ids are cleaned up by `study.star`. */
export const studyStars = pgTable("study_stars", {
	entryId: text("entry_id").primaryKey(),
	createdAt: at("created_at").notNull().defaultNow(),
});

/** The home layout: one row (`id = 1`), the same on every device. */
export const studyHomeLayout = pgTable(
	"study_home_layout",
	{
		id: smallint("id").primaryKey(),
		layout: jsonb("layout").notNull(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [check("study_home_layout_id_check", sql`${t.id} = 1`)],
);
