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
/** An answer's duration, 0 to 1,800,000 ms: a drill can take longer than 5 minutes (ST4). */
const AnswerDurationMs = z.number().int().min(0).max(1_800_000);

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
/** A key of a part of a block (ST4): the block key's pattern, at most 32 characters. */
const ItemKey = BlockKey.max(32);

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

// Datasets (ST4) ----------------------------------------------------------

/** `DATASET_KINDS` in `@exporter/blocks`: series (drills, ST4), sql and shell (exercise checks, ST5). */
export const STUDY_DATASET_KINDS = ["series", "sql", "shell"] as const;

const DatasetBase = {
	id: Id,
	name: z.string(),
	title: z.string(),
	kind: z.enum(STUDY_DATASET_KINDS),
	createdBy: z.enum(STARTED_BY),
	createdAt: Timestamp,
	updatedAt: Timestamp,
	/** The topic slugs whose current page has a drill or an exercise check on it. */
	usedBy: z.array(z.string()),
};

/** A drill's or an exercise check's data, as checked (see study.catalog's datasetSchemas). */
export const DatasetView = z.object({
	...DatasetBase,
	data: z.record(z.string(), z.unknown()),
});
export type DatasetView = z.infer<typeof DatasetView>;

export const DatasetSummary = z.object({
	...DatasetBase,
	/** A series dataset: the axis' number of points. */
	points: z.number().int().optional(),
	/** A series dataset: the series keys. */
	series: z.array(z.string()).optional(),
	/** A series dataset: how many log lines it has. */
	logs: z.number().int().optional(),
	/** A sql dataset: the table names. */
	tables: z.array(z.string()).optional(),
	/** A sql dataset: the rows across its tables. */
	rows: z.number().int().optional(),
	/** A shell dataset: how many commands its table answers. */
	commands: z.number().int().optional(),
});
export type DatasetSummary = z.infer<typeof DatasetSummary>;

export const StudyPutDatasetInput = z.object({
	/** The upsert key: lower case, digits and single hyphens, 3 to 60 characters. */
	name: StudySlug,
	title: z.string().trim().min(1).max(120),
	kind: z.enum(STUDY_DATASET_KINDS),
	data: z.record(z.string(), z.unknown()).meta({
		flag: "json",
		description:
			"The dataset, as JSON: { axis, series, markers?, logs? } (see study.catalog's datasetSchema)",
	}),
});
export type StudyPutDatasetInput = z.input<typeof StudyPutDatasetInput>;

export const StudyDatasetOutput = z.object({ dataset: DatasetView });

export const StudyListDatasetsInput = z.object({
	kind: z.enum(STUDY_DATASET_KINDS).optional(),
});
export type StudyListDatasetsInput = z.input<typeof StudyListDatasetsInput>;

export const StudyListDatasetsOutput = z.object({
	datasets: z.array(DatasetSummary),
});

// Pages -------------------------------------------------------------------

/** The most elements a page document holds: `limits.elements` in `@exporter/blocks`. */
export const STUDY_PAGE_ELEMENTS_MAX = 200;
/** The longest JSON pointer a patch op takes. */
export const STUDY_PATCH_PATH_MAX = 512;
/** The most characters a patch op's value takes, as JSON. */
export const STUDY_PATCH_VALUE_MAX = 64_000;

/**
 * A page document, typed loosely: a loose object, so no top-level key is
 * dropped before `checkPage` sees it.
 */
export const PageDocumentInput = z.looseObject({
	root: z.string().max(64),
	elements: z
		.record(z.string().max(64), z.unknown())
		.refine(
			(elements) => Object.keys(elements).length <= STUDY_PAGE_ELEMENTS_MAX,
			{
				message: `a page has at most ${STUDY_PAGE_ELEMENTS_MAX} elements`,
				abort: true,
			},
		)
		.meta({ maxProperties: STUDY_PAGE_ELEMENTS_MAX }),
});

/** One problem a page has: its code (the first word of the message), a JSON pointer and the message. */
export const StudyProblem = z.object({
	code: z.string(),
	path: z.string(),
	message: z.string(),
});
export type StudyProblem = z.infer<typeof StudyProblem>;

/**
 * A clip's FOSDEM video, derived by the app from the talk page and the
 * room: play `webm` (AV1) first and `mp4` (H.264) as the fallback; `vtt` is
 * the subtitle file (read it through study.transcript); attribution links
 * `talkUrl` ("FOSDEM <year> · <speakers> · CC BY 2.0 BE").
 */
export const ClipVideo = z.object({
	year: z.number().int(),
	talkUrl: z.string(),
	webm: z.string(),
	mp4: z.string(),
	vtt: z.string(),
});
export type ClipVideo = z.infer<typeof ClipVideo>;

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
	/** Each block's chip, by block key; a block whose why no longer resolves has none. */
	why: z.record(z.string(), Chip),
	/** The newest answer to each block, by block key (`<block>#<item>` for a part of one); a drill's carries its score. */
	lastAttempts: z.record(
		z.string(),
		z.object({
			correct: z.boolean().nullable(),
			at: Timestamp,
			score: z
				.object({ score: z.number().int(), max: z.number().int() })
				.optional(),
			/** A clip's or plain item's latest tick. */
			watched: z.boolean().optional(),
		}),
	),
	/** The datasets the page's drills use, by ID. */
	datasets: z.record(z.string(), DatasetView),
	/**
	 * Whether this server runs SQL exercises (`SQL_EXERCISES`); when false a
	 * sql check is shown but cannot be run or checked.
	 */
	sqlExercises: z.boolean(),
	/** Block keys added or changed since the previous version. */
	changed: z.array(z.string()),
	/**
	 * Each clip's FOSDEM video, by attempt key: the block key for a Clip,
	 * `<block>#clip` for a stops playlist's clip, `<block>#<item>` for a
	 * per-clip or plain item; null when its source is not a FOSDEM talk page.
	 */
	videos: z.record(z.string(), ClipVideo.nullable()),
	/**
	 * Why the stored page no longer passes its checks; empty when it does.
	 * A page with problems comes without cards, chips or attempts, and is
	 * left out of sessions until it is written again.
	 */
	problems: z.array(StudyProblem),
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
	path: z.string().max(STUDY_PATCH_PATH_MAX),
	value: z
		.unknown()
		.optional()
		.refine(
			(value) =>
				value === undefined ||
				(JSON.stringify(value)?.length ?? 0) <= STUDY_PATCH_VALUE_MAX,
			{
				message: `a value is at most ${STUDY_PATCH_VALUE_MAX} characters of JSON`,
			},
		),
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
	/** The JSON Schema of a series dataset's data (study.putDataset). */
	datasetSchema: z.record(z.string(), z.unknown()),
	/** The JSON Schema of each kind of dataset's data, by kind. */
	datasetSchemas: z.record(z.string(), z.record(z.string(), z.unknown())),
});

// Studying (slice 2) ------------------------------------------------------

export const TopicSummary = TopicView.extend({
	/** Submissions in the topic's demand. */
	demandCount: z.number().int(),
	/** Of those, the ones not rejected or withdrawn: the N of "N of M". */
	inPlay: z.number().int(),
	/** Submissions not rejected or withdrawn: the M of "N of M". */
	activeCount: z.number().int(),
	/** 0 to 1; null before any review or answer. */
	mastery: z.number().nullable(),
	/** demand × gap × urgency, 0 to 3. */
	score: z.number(),
	demandShare: z.number(),
	gap: z.number(),
	urgency: z.number(),
	cards: z.object({
		live: z.number().int(),
		new: z.number().int(),
		due: z.number().int(),
	}),
	nearestInterview: InterviewView.nullable(),
	/** Why its stored page no longer passes its checks (left out of sessions); empty when it does. */
	pageProblems: z.array(StudyProblem),
});
export type TopicSummary = z.infer<typeof TopicSummary>;

export const StudyListTopicsOutput = z.object({
	/** Highest score first. */
	topics: z.array(TopicSummary),
});

export const StudyProgressInput = z.object({ topic: StudySlug.optional() });
export type StudyProgressInput = z.input<typeof StudyProgressInput>;

export const StudyProgressOutput = z.object({
	topics: z.array(
		z.object({
			slug: z.string(),
			mastery: z.number().nullable(),
			cards: z.object({
				live: z.number().int(),
				new: z.number().int(),
				due: z.number().int(),
				lapses: z.number().int(),
			}),
			/** Checks whose latest answer was wrong. */
			failedChecks: z.array(
				z.object({
					block: z.string(),
					/** The part of the block, for a check inside one (playlists, later). */
					item: z.string().optional(),
					/** The check's kind: choice, numeric, order, sql, manifest or shell. */
					kind: z.string(),
					prompt: z.string(),
					lastAt: Timestamp,
				}),
			),
			lastStudiedAt: Timestamp.nullable(),
		}),
	),
});

export const StudyNextSessionInput = z.object({
	/** 1 to 60; 12 when not given. */
	minutes: z.coerce.number().int().min(1).max(60).default(12),
});
export type StudyNextSessionInput = z.input<typeof StudyNextSessionInput>;

/** The due date each grade would give a card. */
const NextDue = z.object({
	again: Timestamp,
	hard: Timestamp,
	good: Timestamp,
	easy: Timestamp,
});

/** A block's props as stored (see study.catalog), typed loosely. */
const BlockProps = z.record(z.string(), z.unknown());

/** The part of a playlist a session offers: the whole stops clip, or one item. */
const PlaylistPart = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("stops") }),
	z.object({ mode: z.enum(["per-clip", "plain"]), item: z.string() }),
]);

export const SessionItem = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("card"),
		card: CardView,
		why: z.array(Chip),
		/** The due date each grade would give. */
		next: NextDue,
	}),
	z.object({
		kind: z.literal("check"),
		topic: z.string(),
		pageVersion: z.number().int(),
		block: z.string(),
		props: BlockProps,
		source: SourceView.nullable(),
		why: z.array(Chip),
		lastCorrect: z.boolean().nullable(),
		/** A sql or shell check's dataset. */
		dataset: z
			.object({
				id: Id,
				name: z.string(),
				title: z.string(),
				kind: z.enum(["sql", "shell"]),
				data: z.record(z.string(), z.unknown()),
			})
			.optional(),
	}),
	z.object({
		kind: z.literal("clip"),
		topic: z.string(),
		pageVersion: z.number().int(),
		block: z.string(),
		props: BlockProps,
		/** Null when its source is not a FOSDEM talk page. */
		video: ClipVideo.nullable(),
		source: SourceView.nullable(),
		why: z.array(Chip),
	}),
	z.object({
		kind: z.literal("playlist"),
		topic: z.string(),
		pageVersion: z.number().int(),
		block: z.string(),
		props: BlockProps,
		part: PlaylistPart,
		/** The part's clip video, by attempt key (`<block>#clip` for stops, `<block>#<item>`). */
		videos: z.record(z.string(), ClipVideo.nullable()),
		/** The sources the part's clip and checks cite. */
		sources: z.array(SourceView),
		why: z.array(Chip),
		/** Stop keys (stops) or item keys (per-clip, plain) already done. */
		done: z.array(z.string()),
	}),
	z.object({
		kind: z.literal("reading"),
		topic: z.string(),
		pageVersion: z.number().int(),
		block: z.string(),
		props: BlockProps,
		source: SourceView.nullable(),
		why: z.array(Chip),
		/** Check keys already answered. */
		done: z.array(z.string()),
	}),
	z.object({
		kind: z.literal("drill"),
		topic: z.string(),
		pageVersion: z.number().int(),
		block: z.string(),
		props: BlockProps,
		/** The series dataset its panels draw. */
		dataset: z.record(z.string(), z.unknown()),
		/** The drill's live cards, listed at the debrief. */
		cards: z.array(CardView),
		source: SourceView.nullable(),
		why: z.array(Chip),
		/** Yuri's latest run; null before the first. */
		last: z
			.object({
				score: z.number().int(),
				max: z.number().int(),
				at: Timestamp,
			})
			.nullable(),
	}),
]);
export type SessionItem = z.infer<typeof SessionItem>;

export const StudySession = z.object({
	minutes: z.number().int(),
	plannedMinutes: z.number(),
	/** Due cards left for another session. */
	moreDue: z.number().int(),
	interview: InterviewView.nullable(),
	/** The topics in the session, with their mastery at the start. */
	topics: z.array(
		z.object({
			slug: z.string(),
			title: z.string(),
			mastery: z.number().nullable(),
		}),
	),
	items: z.array(SessionItem),
});
export type StudySession = z.infer<typeof StudySession>;

export const STUDY_RATINGS = ["again", "hard", "good", "easy"] as const;

export const StudyGradeInput = z.object({
	id: IdInput,
	rating: z.enum(STUDY_RATINGS),
	/** The session's ID: a repeated grade of the same pass in it records nothing new. */
	session: z.uuid().optional(),
	/** Which showing in the session: 0 the first (the default), 1 the re-show after Again. */
	pass: z.number().int().min(0).max(1).optional(),
	durationMs: DurationMs.optional(),
});
export type StudyGradeInput = z.input<typeof StudyGradeInput>;

export const StudyGradeOutput = z.object({
	card: CardView,
	/** Null when nothing was recorded: an AI caller's grade moves no card. */
	review: z.object({ id: Id, reviewedAt: Timestamp }).nullable(),
	/** False for an AI caller (chat, MCP, an agent): only the page and the CLI record grades. */
	recorded: z.boolean(),
	/** The due date each grade would give the card next (for its re-show). */
	next: NextDue,
});

export const StudyAnswer = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("choice"), choice: z.number().int() }),
	z.object({ kind: z.literal("numeric"), text: z.string().max(100) }),
	z.object({
		kind: z.literal("order"),
		order: z.array(z.number().int()).max(8),
	}),
	z.object({ kind: z.literal("sql"), query: z.string().min(1).max(4000) }),
	z.object({ kind: z.literal("manifest"), yaml: z.string().max(8000) }),
	z.object({
		kind: z.literal("shell"),
		text: z.string().max(200),
		/** The lines typed in the simulated terminal: recorded, not graded. */
		commands: z.array(z.string().max(300)).max(50).optional(),
	}),
	z.object({ kind: z.literal("clip"), watched: z.boolean() }),
	z.object({
		kind: z.literal("drill"),
		/** The option index picked at each step visited, from the first step to the end. */
		choices: z.array(z.number().int()).min(1).max(10),
	}),
]);

/** A value in a SQL result: canonical (numbers, booleans, ISO times as text). */
const SqlCell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const StudyVerdict = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("choice"),
		correct: z.boolean(),
		chosen: z.number().int(),
		right: z.number().int(),
	}),
	z.object({
		kind: z.literal("numeric"),
		correct: z.boolean(),
		value: z.number(),
		expected: z.number(),
		tolerance: z.number(),
	}),
	z.object({
		kind: z.literal("order"),
		correct: z.boolean(),
		inPlace: z.number().int(),
		misplaced: z.array(
			z.object({ position: z.number().int(), belongsAt: z.number().int() }),
		),
	}),
	z.object({
		kind: z.literal("sql"),
		correct: z.boolean(),
		columns: z.object({
			ok: z.boolean(),
			got: z.array(z.string()),
			missing: z.array(z.string()),
			extra: z.array(z.string()),
		}),
		/** Returned column names used more than once ("name them with AS"). */
		duplicateColumns: z.array(z.string()),
		rowCount: z.object({ got: z.number().int(), expected: z.number().int() }),
		/** Per returned row, the first 50. */
		marks: z.array(z.enum(["ok", "unexpected", "differs"])),
		/** Expected values of differing cells, only in rows paired by the check's key. */
		cells: z.array(
			z.object({
				row: z.number().int(),
				column: z.string(),
				expected: SqlCell,
			}),
		),
		missing: z.number().int(),
		orderWrong: z.boolean(),
		/** A pitfall's hint, when Yuri's rows equal that pitfall's. */
		hint: z.string().nullable(),
		result: z.object({
			columns: z.array(z.string()),
			rows: z.array(z.array(SqlCell)),
			truncated: z.boolean(),
		}),
	}),
	z.object({
		kind: z.literal("manifest"),
		correct: z.boolean(),
		results: z.array(
			z.object({
				key: z.string(),
				pass: z.boolean(),
				detail: z.string(),
				line: z.number().int().optional(),
			}),
		),
		passed: z.number().int(),
		of: z.number().int(),
	}),
	z.object({
		kind: z.literal("shell"),
		correct: z.boolean(),
		/** The answer as given, whitespace collapsed; never the accepted one. */
		given: z.string(),
	}),
	z.object({
		kind: z.literal("drill"),
		/** Every rubric rule met. */
		correct: z.boolean(),
		score: z.number().int(),
		max: z.number().int(),
		/** The step keys visited, in order. */
		path: z.array(z.string()),
		/** The grade of each move picked. */
		grades: z.array(z.enum(["good", "meh", "bad"])),
		rubric: z.array(z.object({ key: z.string(), met: z.boolean() })),
	}),
]);

export const StudyAnswerInput = z.object({
	topic: StudySlug,
	block: BlockKey,
	/**
	 * The part of the block the answer is for: a stops playlist's stop key, a
	 * per-clip playlist's check key, a plain playlist's item key (with a clip
	 * answer), or a reading's check key. Left out for a Check, Clip or Drill.
	 */
	item: ItemKey.optional(),
	answer: StudyAnswer.meta({
		flag: "json",
		description:
			'The answer, as JSON: { "kind": "choice", "choice": 1 }, { "kind": "numeric", "text": "14.4" }, { "kind": "order", "order": [2, 0, 1] } (a check, a stop, a per-clip or reading check), { "kind": "sql", "query": "SELECT ..." }, { "kind": "manifest", "yaml": "..." }, { "kind": "shell", "text": "OOMKilled", "commands": ["kubectl get pods"] } (exercise checks), { "kind": "clip", "watched": true } (a clip or a plain playlist item) or { "kind": "drill", "choices": [0, 0, 0] }',
	}),
	/** The page version the answer was given on; left out: the current one. */
	version: z.number().int().min(1).optional(),
	/** The session's ID: a check or drill answered again in it records nothing new; a clip's tick replaces its earlier tick. */
	session: z.uuid().optional(),
	durationMs: AnswerDurationMs.optional(),
});
export type StudyAnswerInput = z.input<typeof StudyAnswerInput>;

export const StudyAnswerOutput = z.object({
	/** Null for a clip. */
	verdict: StudyVerdict.nullable(),
	/** Null when nothing was recorded (an AI caller). */
	attemptId: Id.nullable(),
	/** False for an AI caller (chat, MCP, an agent): only the page and the CLI record answers. */
	recorded: z.boolean(),
});

export const StudyRunExerciseInput = z.object({
	topic: StudySlug,
	/** A sql Check block's key. */
	block: BlockKey,
	/** The page version; left out: the current one. */
	version: z.number().int().min(1).optional(),
	query: z.string().min(1).max(4000),
});
export type StudyRunExerciseInput = z.input<typeof StudyRunExerciseInput>;

export const StudyRunExerciseOutput = z.object({
	/** Yuri's own rows, not compared; null when the query failed. */
	result: z
		.object({
			columns: z.array(z.string()),
			/** At most 50. */
			rows: z.array(z.array(SqlCell)),
			/** Rows the query returned, up to 1,000. */
			rowCount: z.number().int(),
			truncated: z.boolean(),
		})
		.nullable(),
	error: z
		.object({
			code: z.enum(["query_failed", "query_timeout"]),
			message: z.string(),
			/** 1-based character position in the query. */
			position: z.number().int().optional(),
		})
		.nullable(),
	ms: z.number().int(),
});

export const FLAG_RESOLUTIONS = [
	"card_retired",
	"block_changed",
	"block_removed",
] as const;

export const FlagView = z.object({
	id: Id,
	cardId: Id.nullable(),
	topic: z.string(),
	block: z.string().nullable(),
	note: z.string().nullable(),
	startedBy: z.enum(STARTED_BY),
	createdAt: Timestamp,
	resolvedAt: Timestamp.nullable(),
	resolution: z.enum(FLAG_RESOLUTIONS).nullable(),
});
export type FlagView = z.infer<typeof FlagView>;

/** Either a card, or a topic and one of its page's blocks. One object, so its JSON Schema is an object. */
export const StudyFlagInput = z
	.object({
		cardId: Id.optional(),
		topic: StudySlug.optional(),
		block: BlockKey.optional(),
		note: z.string().trim().max(500).optional(),
	})
	.refine(
		(v) =>
			v.cardId !== undefined
				? v.topic === undefined && v.block === undefined
				: v.topic !== undefined && v.block !== undefined,
		{ message: "flag either a card (cardId) or a block (topic and block)" },
	);
export type StudyFlagInput = z.input<typeof StudyFlagInput>;

export const StudyListFlagsInput = z.object({
	/** `yes` (the default) lists open flags, `no` resolved ones, `all` both. */
	open: z.enum(["yes", "no", "all"]).default("yes"),
});

export const StudyFlagsOutput = z.object({ flags: z.array(FlagView) });

const Preview = z.object({
	cards: z.number().int(),
	/** Video items: clips and playlist parts. */
	clips: z.number().int(),
	/** Quick checks (choice, numeric, order). */
	checks: z.number().int(),
	/** Hands-on checks (sql, manifest, shell). */
	handsOn: z.number().int(),
	drills: z.number().int(),
	readings: z.number().int(),
	minutes: z.number(),
});

export const StudyHome = z.object({
	/** Today's date in the app's time zone. */
	today: z.string(),
	/** The nearest interview in the next 14 days. */
	interview: InterviewView.nullable(),
	/** What a session of 5, 12 and 30 minutes would hold. */
	previews: z.object({ "5": Preview, "12": Preview, "30": Preview }),
	readiness: z.array(
		z.object({
			submissionId: Id,
			title: z.string(),
			companyName: z.string(),
			/** Mean mastery of its demanded topics, null counted as 0. */
			readiness: z.number(),
			weakest: z.string(),
			interviewAt: Timestamp.nullable(),
		}),
	),
	topics: z.array(TopicSummary),
	/** The last 14 days, oldest first. */
	minutesByDay: z.array(z.object({ day: z.string(), minutes: z.number() })),
	counts: z.object({
		topics: z.number().int(),
		pages: z.number().int(),
		cards: z.number().int(),
		due: z.number().int(),
	}),
	/** The earliest due date of the live reviewed cards; null when none was reviewed. */
	nextDueAt: Timestamp.nullable(),
});
export type StudyHome = z.infer<typeof StudyHome>;

export const StudyResetProgressInput = z.object({
	topic: StudySlug.optional(),
});

export const StudyResetProgressOutput = z.object({
	cards: z.number().int(),
	reviews: z.number().int(),
	attempts: z.number().int(),
});

export {
	AnswerDurationMs as StudyAnswerDurationMs,
	BlockKey as StudyBlockKey,
	DurationMs as StudyDurationMs,
	ItemKey as StudyItemKey,
};

// `pages.read` (L13, ST3): one public web page as text, through Firecrawl.

export const PagesReadInput = z.object({
	url: z.string().trim().min(1).max(2048),
});
export type PagesReadInput = z.input<typeof PagesReadInput>;

export const PagesReadOutput = z.object({
	/** The address asked for. */
	url: z.string(),
	/** Where the page ended after redirects. */
	finalUrl: z.string(),
	title: z.string().nullable(),
	/** The page's own HTTP status; null when Firecrawl did not say. */
	status: z.number().int().nullable(),
	/** The page as markdown, at most 60,000 characters. */
	text: z.string(),
	/** True when the text was cut. */
	truncated: z.boolean(),
	/** The whole text's length before any cut. */
	length: z.number().int().nonnegative(),
});
export type PagesReadOutput = z.infer<typeof PagesReadOutput>;

/** study.transcript: a FOSDEM talk's subtitles as cues, in a window (L34). */
export const StudyTranscriptInput = z.object({
	/**
	 * A talk's file on video.fosdem.org, copied from its talk page:
	 * https://video.fosdem.org/<year>/<room>/<slug>.av1.webm, .mp4 or .vtt
	 * (2025 or later).
	 */
	url: z.string().max(400),
	/** Whole seconds; only cues that start in [from, to) come back (a cue running at `from` came back in the window before). Left out: the whole talk. */
	from: z.number().int().min(0).max(86_400).optional(),
	to: z.number().int().min(1).max(86_400).optional(),
});
export type StudyTranscriptInput = z.input<typeof StudyTranscriptInput>;

export const StudyTranscriptOutput = z.object({
	talk: z.object({
		year: z.number().int(),
		/** Copy it into the clip's room. */
		room: z.string(),
		slug: z.string(),
		/** The talk page: the source to put with study.putSources (curated). */
		talkUrl: z.string(),
	}),
	/** Whether video.fosdem.org has each video file (a HEAD each); write no clip when both are false. */
	media: z.object({ webm: z.boolean(), mp4: z.boolean() }),
	/** Seconds rounded to 0.1. Machine-made subtitles: they choose a span, they are not quoted as fact. */
	cues: z.array(
		z.object({ start: z.number(), end: z.number(), text: z.string() }),
	),
	from: z.number(),
	to: z.number(),
	/**
	 * True when the answer was cut at 1,500 cues or 60,000 characters; call
	 * again with `from: nextFrom` and the same `to`. Paging returns every cue
	 * once. A single cue longer than the cap comes back cut, ending " [cut]".
	 */
	truncated: z.boolean(),
	/** Whole seconds, where the next call starts; null when nothing is left before `to`. */
	nextFrom: z.number().int().nullable(),
	total: z.object({ cues: z.number().int(), seconds: z.number() }),
});
export type StudyTranscriptOutput = z.infer<typeof StudyTranscriptOutput>;
