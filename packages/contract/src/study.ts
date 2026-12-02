// The study section's schemas (ST2). See "5. Operations" in
// docs/designs/study-st2.md. A page document is typed loosely here: the
// handler runs `checkPage` from `@exporter/blocks`, so every refusal reaches
// the caller in one shape, and `study.catalog` hands out the full schema
// (L27: no `contract → blocks` edge).
import * as z from "zod";
import { STARTED_BY } from "./effect.ts";
import { STAGES } from "./schemas.ts";

/** A stored row's ID in an output. */
const Id = z.number().int().positive();
/** A row's ID in an input; coerced, because it may come from a path or query string. */
const IdInput = z.coerce.number().int().positive();
/** A point in time, as an ISO 8601 string with an offset. */
const Timestamp = z.iso.datetime({ offset: true });
/** A duration the page measured, 0 to 300,000 ms. */
const DurationMs = z.number().int().min(0).max(300_000);

/** A topic's slug: lower case, digits and single hyphens, 3 to 60 characters. */
export const StudySlug = z
	.string()
	.min(3)
	.max(60)
	.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
		message: "a slug is lower case letters, digits and single hyphens",
	});
/** A block's key on a page. */
const BlockKey = z
	.string()
	.min(1)
	.max(64)
	.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

export const STUDY_SOURCE_TIERS = ["primary", "curated", "anecdotal"] as const;
export type StudySourceTier = (typeof STUDY_SOURCE_TIERS)[number];

export const CARD_STATES = ["new", "learning", "review", "relearning"] as const;
export type CardStateName = (typeof CARD_STATES)[number];

export const WHY_KINDS = ["demand", "source", "weakness", "interview"] as const;

// Sources ----------------------------------------------------------------

export const SourceView = z.object({
	id: Id,
	/** Normalized: lower-case host, no fragment, no utm_*, no trailing slash. */
	url: z.string(),
	title: z.string(),
	tier: z.enum(STUDY_SOURCE_TIERS),
	readAt: Timestamp.nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type SourceView = z.infer<typeof SourceView>;

export const StudyListSourcesInput = z.object({
	tier: z.enum(STUDY_SOURCE_TIERS).optional(),
});
export type StudyListSourcesInput = z.input<typeof StudyListSourcesInput>;

export const StudyPutSourcesInput = z.object({
	sources: z
		.array(
			z.object({
				url: z.string().min(1).max(2000),
				title: z.string().trim().min(1).max(200),
				tier: z.enum(STUDY_SOURCE_TIERS),
				/** When you read it. */
				readAt: Timestamp.nullable().optional(),
			}),
		)
		.min(1)
		.max(50)
		.meta({ flag: "json", description: "The sources, as a JSON list" }),
});
export type StudyPutSourcesInput = z.input<typeof StudyPutSourcesInput>;

export const StudySourcesOutput = z.object({ sources: z.array(SourceView) });
export type StudySourcesOutput = z.infer<typeof StudySourcesOutput>;

// Topics, demand, interviews ---------------------------------------------

export const DemandEntryView = z.object({
	submissionId: Id,
	quote: z.string(),
});

export const TopicView = z.object({
	id: Id,
	slug: z.string(),
	title: z.string(),
	/** The submissions that ask for this topic, with the line that does. */
	demand: z.array(DemandEntryView),
	demandSetAt: Timestamp.nullable(),
	/** Null while the topic has no page. */
	pageVersion: z.number().int().nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type TopicView = z.infer<typeof TopicView>;

export const StudySetDemandInput = z.object({
	topics: z
		.array(
			z.object({
				slug: StudySlug,
				title: z.string().trim().min(1).max(120),
				demand: z
					.array(
						z.object({
							submissionId: Id,
							quote: z.string().trim().min(1).max(300),
						}),
					)
					.max(50),
			}),
		)
		.min(1)
		.max(50)
		.meta({ flag: "json", description: "The topics, as a JSON list" }),
});
export type StudySetDemandInput = z.input<typeof StudySetDemandInput>;

export const StudyTopicsOutput = z.object({ topics: z.array(TopicView) });
export type StudyTopicsOutput = z.infer<typeof StudyTopicsOutput>;

export const InterviewView = z.object({
	submissionId: Id,
	stageId: Id.nullable(),
	at: Timestamp,
	setBy: z.enum(STARTED_BY),
	title: z.string(),
	companyName: z.string(),
	stage: z.enum(STAGES),
});
export type InterviewView = z.infer<typeof InterviewView>;

export const StudySetInterviewInput = z.object({
	submissionId: Id,
	/** The tracker's stage row the interview belongs to. */
	stageId: Id.nullable().optional(),
	/** When the interview is; null clears it. */
	at: Timestamp.nullable(),
});
export type StudySetInterviewInput = z.input<typeof StudySetInterviewInput>;

export const StudySetInterviewOutput = z.object({
	interview: InterviewView.nullable(),
});

// Cards -------------------------------------------------------------------

export const CardView = z.object({
	id: Id,
	topic: z.string(),
	sourceId: Id,
	front: z.string(),
	back: z.string(),
	state: z.enum(CARD_STATES),
	due: Timestamp,
	stability: z.number(),
	difficulty: z.number(),
	reps: z.number().int(),
	lapses: z.number().int(),
	lastReview: Timestamp.nullable(),
	retiredAt: Timestamp.nullable(),
	replacedBy: Id.nullable(),
	createdBy: z.enum(STARTED_BY),
	createdAt: Timestamp,
});
export type CardView = z.infer<typeof CardView>;

export const StudyListCardsInput = z.object({
	topic: StudySlug.optional(),
	/** `no` (the default) lists live cards, `yes` retired ones, `all` both. */
	retired: z.enum(["yes", "no", "all"]).default("no"),
});
export type StudyListCardsInput = z.input<typeof StudyListCardsInput>;

export const StudyAddCardsInput = z.object({
	cards: z
		.array(
			z.object({
				topic: StudySlug,
				front: z.string().trim().min(1).max(500),
				back: z.string().trim().min(1).max(1500),
				/** A primary study source. */
				source: Id,
			}),
		)
		.min(1)
		.max(20)
		.meta({ flag: "json", description: "The cards, as a JSON list" }),
});
export type StudyAddCardsInput = z.input<typeof StudyAddCardsInput>;

export const StudyCardsOutput = z.object({ cards: z.array(CardView) });
export type StudyCardsOutput = z.infer<typeof StudyCardsOutput>;

export const StudyRetireCardInput = z.object({
	id: IdInput,
	/** A live card of the same topic that takes this one's place in every deck. */
	replacedBy: Id.optional(),
});
export type StudyRetireCardInput = z.input<typeof StudyRetireCardInput>;

export const StudyRetireCardOutput = z.object({
	card: CardView,
	/** The topics whose page got a new version. */
	pagesChanged: z.array(z.string()),
});

// Pages -------------------------------------------------------------------

/**
 * A page document, typed loosely: a loose object, so no top-level key is
 * dropped before `checkPage` sees it.
 */
export const PageDocumentInput = z.looseObject({
	root: z.string(),
	elements: z.record(z.string(), z.unknown()),
});

export const Chip = z.object({
	kind: z.enum(WHY_KINDS),
	/** Written by the app from the data, e.g. "in 7 of 11 of your postings". */
	text: z.string(),
});
export type Chip = z.infer<typeof Chip>;

export const StudyPage = z.object({
	topic: TopicView,
	version: z.number().int(),
	writtenBy: z.enum(STARTED_BY),
	updatedAt: Timestamp,
	document: PageDocumentInput,
	/** The decks' cards by ID. */
	cards: z.record(z.string(), CardView),
	/** Every source the page names, by ID. */
	sources: z.record(z.string(), SourceView),
	/** Each block's chip, by block key. */
	why: z.record(z.string(), Chip),
	lastAttempts: z.record(
		z.string(),
		z.object({ correct: z.boolean().nullable(), at: Timestamp }),
	),
	/** Block keys added or changed since the previous version. */
	changed: z.array(z.string()),
});
export type StudyPage = z.infer<typeof StudyPage>;

export const StudyGetPageInput = z.object({
	topic: StudySlug,
	/** An earlier version; left out means the current one. */
	version: z.coerce.number().int().min(1).optional(),
});
export type StudyGetPageInput = z.input<typeof StudyGetPageInput>;

export const StudyPutPageInput = z.object({
	topic: StudySlug,
	document: PageDocumentInput.meta({
		flag: "json",
		description: "The page document, as JSON (see study.catalog)",
	}),
	/** The version you read; null: the page must be new; left out: no check. */
	expectedVersion: z.number().int().min(1).nullable().optional(),
});
export type StudyPutPageInput = z.input<typeof StudyPutPageInput>;

export const StudyPatchOp = z.object({
	op: z.enum(["add", "remove", "replace", "test"]),
	/** A JSON pointer under /elements/, e.g. /elements/dns/props/explain. */
	path: z.string(),
	value: z.unknown().optional(),
});

export const StudyPatchPageInput = z.object({
	topic: StudySlug,
	ops: z
		.array(StudyPatchOp)
		.min(1)
		.max(50)
		.meta({ flag: "json", description: "The JSON Patch ops, as a JSON list" }),
	expectedVersion: z.number().int().min(1).optional(),
});
export type StudyPatchPageInput = z.input<typeof StudyPatchPageInput>;

export const StudyTopicInput = z.object({ topic: StudySlug });

export const StudyCatalogOutput = z.object({
	/** How to write a page: shape, blocks, order of calls, refusals, example. */
	rules: z.string(),
	/** The JSON Schema of a stored page. */
	schema: z.record(z.string(), z.unknown()),
});

export { BlockKey as StudyBlockKey, DurationMs as StudyDurationMs };
