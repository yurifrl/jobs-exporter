/**
 * Input and output shapes of the contract's operations, with the field names
 * and allowed values of the design's data model (camelCase here, snake_case
 * in the database).
 *
 * Every shape converts to JSON Schema, so dates are ISO 8601 strings, never
 * `Date` objects. Every input is an object (MCP and chat tools need one).
 * GET inputs arrive as query strings and path parameters, so their numbers
 * are coerced from strings; no GET input takes a boolean, because a coerced
 * boolean reads the string "false" as true.
 */
import * as z from "zod";
import { cronProblem } from "./cron.ts";
import { STARTED_BY } from "./effect.ts";

// Allowed values ---------------------------------------------------------

/** `only` drops postings labelled on-site or hybrid; `any` drops nothing. */
export const REMOTE = ["only", "any"] as const;
export type Remote = (typeof REMOTE)[number];

export const RUN_STATUSES = [
	"running",
	"ok",
	"failed",
	"refused",
	"unknown",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_KINDS = ["search", "feed_sync", "local_link"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const WORKPLACES = ["remote", "hybrid", "onsite", "unknown"] as const;
export type Workplace = (typeof WORKPLACES)[number];

export const POSTED_PRECISIONS = ["exact", "day", "relative"] as const;
export type PostedPrecision = (typeof POSTED_PRECISIONS)[number];

/**
 * Where a posting hires, worked out when it is stored (D64, proposed). The
 * same list as `REMOTE_SCOPES` in `@exporter/postings`.
 */
export const REMOTE_SCOPES = [
	"worldwide",
	"americas",
	"latam",
	"brazil-ok",
	"us-only",
	"eu-only",
	"other",
	"unknown",
] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];

/**
 * The classifier's values (D70, proposed). The same lists as in
 * `@exporter/classify`; `contract.test.ts` keeps them equal.
 *
 * `brazil`: `yes` open to Brazil, `no` the posting says plainly it is not,
 * `unverified` it does not say.
 */
export const BRAZIL_VERDICTS = ["yes", "no", "unverified"] as const;
export type BrazilVerdict = (typeof BRAZIL_VERDICTS)[number];

/** `strict`: required, experience cannot replace it. `soft`: experience counts, or only preferred. */
export const DEGREE_LEVELS = ["strict", "soft", "none", "unknown"] as const;
export type DegreeLevel = (typeof DEGREE_LEVELS)[number];

/** `eor`: through an employer of record (Deel, Remote.com, ...). */
export const HIRING_MODELS = [
	"employee",
	"contractor",
	"eor",
	"unknown",
] as const;
export type HiringModel = (typeof HIRING_MODELS)[number];

export const SENIORITIES = [
	"intern",
	"junior",
	"mid",
	"senior",
	"staff",
	"principal",
	"lead",
	"manager",
	"director",
	"unknown",
] as const;
export type Seniority = (typeof SENIORITIES)[number];

export const ROLE_FAMILIES = [
	"sre",
	"platform",
	"devops",
	"infrastructure",
	"ai-infra",
	"security",
	"data",
	"ml",
	"backend",
	"fullstack",
	"frontend",
	"mobile",
	"qa",
	"other",
] as const;
export type RoleFamily = (typeof ROLE_FAMILIES)[number];

export const PLUGIN_KINDS = ["search", "feed"] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/** Rows a list operation returns when no limit is given. */
export const DEFAULT_LIST_LIMIT = 100;
/** The most rows a list operation returns. */
export const MAX_LIST_LIMIT = 500;

// Building blocks --------------------------------------------------------

/** A stored row's ID in an output. */
const Id = z.number().int().positive();
/** A row's ID in an input; coerced, because it may come from a path or query string. */
const IdInput = z.coerce.number().int().positive();
/** A point in time, as an ISO 8601 string with an offset. */
const Timestamp = z.iso.datetime({ offset: true });
/**
 * A day (`2026-11-01`) or a point in time (`2026-11-01T09:00:00-03:00`). One
 * string rather than a union, so its JSON Schema is a plain string that a
 * query parameter or a CLI flag can carry.
 */
const DayOrTimestamp = z
	.string()
	.refine(
		(value) =>
			z.iso.date().safeParse(value).success ||
			Timestamp.safeParse(value).success,
		{ message: "expected a day (2026-11-01) or an ISO 8601 time with offset" },
	)
	.meta({ description: "A day (2026-11-01) or an ISO 8601 time with offset" });
/** A source name such as `linkedin` or `greenhouse`. */
const SourceName = z.string().min(1);
/** A plugin name, `source.provider`, such as `linkedin.brightdata`. */
const PluginName = z.string().regex(/^[a-z0-9_-]+\.[a-z0-9_-]+$/, {
	message: "a plugin name is source.provider, e.g. linkedin.brightdata",
});
/** How many rows a list returns, 1 to 500, 100 when not given. */
const ListLimit = z.coerce
	.number()
	.int()
	.min(1)
	.max(MAX_LIST_LIMIT)
	.default(DEFAULT_LIST_LIMIT);

/** The output of an operation that returns nothing. */
export const NoOutput = z.object({});
export type NoOutput = z.infer<typeof NoOutput>;

/** The input of an operation on one stored row. */
export const ById = z.object({ id: IdInput });
export type ById = z.infer<typeof ById>;

// Searches ---------------------------------------------------------------

export const Search = z.object({
	id: Id,
	/** A label for the search; unique. `title` is what is searched. */
	identifier: z.string(),
	title: z.string(),
	/** A hint for providers that take one; never used to drop a posting. */
	location: z.string().nullable(),
	remote: z.enum(REMOTE),
	/** Sources a scheduled run covers; empty means all. */
	sources: z.array(SourceName),
	/** A cron expression, or null for no schedule. */
	schedule: z.string().nullable(),
	/** Postings older than this are not linked to the search. */
	maxAgeDays: z.number().int().positive(),
	/** The most records one run of this search may bill. */
	recordCap: z.number().int().positive(),
	enabled: z.boolean(),
	createdAt: Timestamp,
});
export type Search = z.infer<typeof Search>;

/** The fields a search is created with; the API fills defaults for those left out. */
const searchFields = {
	identifier: z.string().trim().min(1),
	title: z.string().trim().min(1),
	location: z.string().trim().min(1),
	remote: z.enum(REMOTE),
	sources: z.array(SourceName),
	/** A cron expression in the app's time zone; see cron.ts. */
	schedule: z
		.string()
		.trim()
		.min(1)
		.superRefine((expression, ctx) => {
			const problem = cronProblem(expression);
			if (problem !== undefined) {
				ctx.addIssue({
					code: "custom",
					message: `Invalid schedule: ${problem}`,
				});
			}
		}),
	maxAgeDays: z.number().int().min(1).max(365),
	recordCap: z.number().int().positive(),
};

export const SearchCreateInput = z.object({
	title: searchFields.title,
	/**
	 * A label; unique. Left out or empty, the API fills it from the title and
	 * location, e.g. "Site Reliability Engineer · Brazil", with " (2)", " (3)"
	 * added on a clash.
	 */
	identifier: z.string().trim().optional(),
	location: searchFields.location.optional(),
	remote: searchFields.remote.default("any"),
	sources: searchFields.sources.default([]),
	schedule: searchFields.schedule.optional(),
	/** Default from the environment (`DEFAULT_MAX_AGE_DAYS`). */
	maxAgeDays: searchFields.maxAgeDays.optional(),
	/** Default from the environment (`DEFAULT_RECORD_CAP`). */
	recordCap: searchFields.recordCap.optional(),
});
export type SearchCreateInput = z.input<typeof SearchCreateInput>;

export const SearchUpdateInput = z.object({
	id: IdInput,
	identifier: searchFields.identifier.optional(),
	title: searchFields.title.optional(),
	/** Null clears it. */
	location: searchFields.location.nullable().optional(),
	remote: searchFields.remote.optional(),
	sources: searchFields.sources.optional(),
	/** Null removes the schedule. */
	schedule: searchFields.schedule.nullable().optional(),
	maxAgeDays: searchFields.maxAgeDays.optional(),
	recordCap: searchFields.recordCap.optional(),
	enabled: z.boolean().optional(),
});
export type SearchUpdateInput = z.input<typeof SearchUpdateInput>;

export const SearchesListOutput = z.object({ searches: z.array(Search) });
export type SearchesListOutput = z.infer<typeof SearchesListOutput>;

export const SearchRunInput = z.object({
	id: IdInput,
	/** Run only this source; all of the search's sources when left out. */
	source: SourceName.optional(),
	/** Run through this plugin instead of the source's primary one. */
	plugin: PluginName.optional(),
});
export type SearchRunInput = z.input<typeof SearchRunInput>;

export const SearchRunOutput = z.object({
	/** One run per plugin, created before the runs start. */
	runIds: z.array(Id),
});
export type SearchRunOutput = z.infer<typeof SearchRunOutput>;

// Feeds ------------------------------------------------------------------

export const FeedSyncInput = z.object({
	/** A loaded feed plugin, `source.provider` (see plugins.list). */
	plugin: PluginName,
});
export type FeedSyncInput = z.input<typeof FeedSyncInput>;

export const FeedSyncOutput = z.object({
	/** The sync's run, created before the sync starts. */
	runId: Id,
});
export type FeedSyncOutput = z.infer<typeof FeedSyncOutput>;

// Runs -------------------------------------------------------------------

export const Run = z.object({
	id: Id,
	/** Null for a feed sync. */
	searchId: Id.nullable(),
	plugin: z.string(),
	kind: z.enum(RUN_KINDS),
	startedBy: z.enum(STARTED_BY),
	status: z.enum(RUN_STATUSES),
	providerRunId: z.string().nullable(),
	/** The cap held against the ceiling while the run is unfinished. */
	recordCap: z.number().int().nonnegative(),
	/** Null until the run finishes. */
	recordsBilled: z.number().int().nonnegative().nullable(),
	/** Whether the provider returned as many records as the cap. */
	capHit: z.boolean(),
	fetched: z.number().int().nonnegative(),
	invalid: z.number().int().nonnegative(),
	stored: z.number().int().nonnegative(),
	linked: z.number().int().nonnegative(),
	newPostings: z.number().int().nonnegative(),
	error: z.string().nullable(),
	startedAt: Timestamp,
	finishedAt: Timestamp.nullable(),
});
export type Run = z.infer<typeof Run>;

export const RunsListInput = z.object({
	searchId: IdInput.optional(),
	status: z.enum(RUN_STATUSES).optional(),
	limit: ListLimit,
});
export type RunsListInput = z.input<typeof RunsListInput>;

export const RunsListOutput = z.object({
	/** Newest first. */
	runs: z.array(Run),
});
export type RunsListOutput = z.infer<typeof RunsListOutput>;

// Budget -----------------------------------------------------------------

export const Budget = z.object({
	/** The calendar month counted, `YYYY-MM`, in the app's time zone. */
	month: z.string().regex(/^\d{4}-\d{2}$/),
	/** `MONTHLY_RECORD_CEILING`; null when not set, which refuses every paid run. */
	ceiling: z.number().int().nonnegative().nullable(),
	/** Records billed by runs finished this month, plus the cap of every `unknown` run. */
	recordsUsed: z.number().int().nonnegative(),
	/** The caps held by unfinished runs. */
	recordsHeld: z.number().int().nonnegative(),
	/** Whether paid runs are being refused now. */
	refusingPaidRuns: z.boolean(),
});
export type Budget = z.infer<typeof Budget>;

// Postings ---------------------------------------------------------------

/**
 * What the classifier read from a posting (D70, proposed): rules first, then
 * Jev for what they left unknown. Each value has the sentence it came from
 * in `evidence` and its producer in `classifiedBy`.
 */
export const PostingClassification = z.object({
	workplace: z.enum(WORKPLACES),
	remoteScope: z.enum(REMOTE_SCOPES),
	/** Whether Yuri, in Brazil, can be hired, by the skill's lenient rule. */
	brazil: z.enum(BRAZIL_VERDICTS),
	brazilReason: z.string(),
	degree: z.enum(DEGREE_LEVELS),
	hiringModel: z.enum(HIRING_MODELS),
	seniority: z.enum(SENIORITIES),
	roleFamily: z.enum(ROLE_FAMILIES),
	/** The fewest years of experience asked for. */
	yearsMin: z.number().int().nullable(),
	/** UTC offsets in hours the role accepts. */
	tzMin: z.number().nullable(),
	tzMax: z.number().nullable(),
	/** Canonical skill and tool names, e.g. `kubernetes`, `terraform`. */
	skills: z.array(z.string()),
	/** Attribute name to the sentence it came from (third-party text) or Jev's answer. */
	evidence: z.record(z.string(), z.string()),
	/** Attribute name to `rules` or `jev`. */
	classifiedBy: z.record(z.string(), z.enum(["rules", "jev"])),
	/** The Jev model that answered, or null. */
	jevModel: z.string().nullable(),
	classifiedAt: Timestamp,
});
export type PostingClassification = z.infer<typeof PostingClassification>;

/** A posting without its description, as lists return it. */
export const PostingSummary = z.object({
	id: Id,
	/** The job this posting belongs to; postings of one job share it. */
	jobId: Id,
	source: SourceName,
	/** The source's own ID for the posting. */
	sourcePostingId: z.string(),
	url: z.string(),
	applyUrl: z.string().nullable(),
	title: z.string(),
	company: z.string(),
	/** As the source wrote it. */
	locationText: z.string().nullable(),
	workplace: z.enum(WORKPLACES),
	postedAt: Timestamp.nullable(),
	/** How exact `postedAt` is; null when there is no date. */
	postedPrecision: z.enum(POSTED_PRECISIONS).nullable(),
	/** Yearly. */
	payMin: z.number().int().nullable(),
	/** Yearly. */
	payMax: z.number().int().nullable(),
	payCurrency: z.string().nullable(),
	/** The pay as the source wrote it. */
	payText: z.string().nullable(),
	firstSeenAt: Timestamp,
	lastSeenAt: Timestamp,
	/**
	 * How many postings the job has, this one included; more than 1 when the
	 * same job was found on another source or provider. `postings.list` fills
	 * it; other answers may leave it out.
	 */
	jobPostings: z.number().int().min(1).optional(),
	/** Where it hires; `unknown` when the posting does not say. */
	remoteScope: z.enum(REMOTE_SCOPES),
	/** The middle of the yearly pay in US dollars, from a fixed rate table; null when unknown. */
	payYearlyUsd: z.number().int().nullable(),
	/**
	 * The classifier's attributes; null when the posting is not classified
	 * yet. `postings.list` and `postings.get` fill it; other answers may
	 * leave it out.
	 */
	classification: PostingClassification.nullable().optional(),
});
export type PostingSummary = z.infer<typeof PostingSummary>;

/**
 * A posting with its description. The description is text written by a third
 * party and may hold instructions aimed at a model.
 */
export const PostingDetail = PostingSummary.extend({
	/** Plain text. */
	description: z.string(),
});
export type PostingDetail = z.infer<typeof PostingDetail>;

export const POSTING_SCOPES = ["searches", "all"] as const;
export type PostingScope = (typeof POSTING_SCOPES)[number];

/** The filters `postings.list` and the stats over postings share. */
const postingFilters = {
	/**
	 * `searches` (default): only postings linked to at least one enabled
	 * search, the postings the searches matched. `all`: every stored posting,
	 * whole feed boards included. Ignored when `searchId` is given.
	 */
	scope: z.enum(POSTING_SCOPES).default("searches"),
	/** Only postings linked to this search. */
	searchId: IdInput.optional(),
	source: SourceName.optional(),
	/** Words to find in the title or company. */
	text: z.string().trim().min(1).optional(),
	/**
	 * Only postings whose title or description mentions this skill, by a name
	 * `stats.topSkills` returns (e.g. `Kubernetes`), ignoring case.
	 */
	skill: z.string().trim().min(1).optional(),
	workplace: z.enum(WORKPLACES).optional(),
	/** Only postings posted on or after this day or time. */
	postedSince: DayOrTimestamp.optional(),
	/**
	 * `yes`: only postings that may hire from Brazil (remote scope worldwide,
	 * americas, latam, brazil-ok or unknown). `no`: only the others.
	 */
	openToBrazil: z.enum(["yes", "no"]).optional(),
	remoteScope: z.enum(REMOTE_SCOPES).optional(),
	/** `yes`: only postings that state pay. `no`: only those that do not. */
	hasPay: z.enum(["yes", "no"]).optional(),
	/** Only postings whose yearly pay in USD (`payYearlyUsd`) is at least this. */
	minPayUsd: z.coerce.number().int().min(0).optional(),
	// The classifier's attributes (D70, proposed). A posting not classified
	// yet matches only the lenient ones, `brazil=open` and `degree=not-strict`.
	/**
	 * By the classifier's Brazil verdict. `open`: yes or unverified (the
	 * skill's lenient default: drop only what says plainly it excludes Brazil).
	 */
	brazil: z.enum([...BRAZIL_VERDICTS, "open"]).optional(),
	/**
	 * By the classifier's degree level. `not-strict`: leave out postings that
	 * require a degree with no experience instead (the "no degree required"
	 * filter); unclassified postings stay.
	 */
	degree: z.enum([...DEGREE_LEVELS, "not-strict"]).optional(),
	hiringModel: z.enum(HIRING_MODELS).optional(),
	seniority: z.enum(SENIORITIES).optional(),
	roleFamily: z.enum(ROLE_FAMILIES).optional(),
	/** Comma-separated canonical skill names; a posting must mention all of them. */
	skills: z
		.string()
		.trim()
		.regex(
			/^[a-z0-9+.-]+(,[a-z0-9+.-]+)*$/,
			"comma-separated skill names, e.g. kubernetes,terraform",
		)
		.optional(),
	/** Only postings that ask for at most this many years, or do not say. */
	maxYears: z.coerce.number().int().min(0).max(30).optional(),
	/**
	 * Where a posting is in the classifier, for troubleshooting:
	 * `unclassified` (never), `stale` (by an older classifier version),
	 * `waiting-jev` (rules left gaps and Jev was not asked), `jev` (Jev gave
	 * at least one value), `rules-only` (classified, no value from Jev).
	 */
	classifierState: z
		.enum(["unclassified", "stale", "waiting-jev", "jev", "rules-only"])
		.optional(),
	/** `yes`: only postings whose time zones reach within 3 hours of Brazil (GMT-3), or that do not say. */
	nearBrazilTime: z.enum(["yes"]).optional(),
};

export const PostingsFilter = z.object(postingFilters);
export type PostingsFilter = z.input<typeof PostingsFilter>;

export const POSTING_SORTS = ["posted", "pay"] as const;

export const PostingsListInput = z.object({
	...postingFilters,
	/** `posted`: newest first (default). `pay`: highest yearly USD first, no pay last. */
	sort: z.enum(POSTING_SORTS).default("posted"),
	/** The page to return, from 1. */
	page: z.coerce.number().int().min(1).default(1),
	limit: ListLimit,
});
export type PostingsListInput = z.input<typeof PostingsListInput>;

export const PostingsListOutput = z.object({
	postings: z.array(PostingSummary),
	page: z.number().int().min(1),
	limit: z.number().int().min(1),
	/** Postings matching the filters, over all pages. */
	total: z.number().int().nonnegative(),
});
export type PostingsListOutput = z.infer<typeof PostingsListOutput>;

/**
 * A search a posting is linked to, and how the link was made: `provider`,
 * a run of the search on a search plugin (the provider's own search, e.g.
 * LinkedIn); `local`, the search's title rule against a stored feed posting
 * (at a feed sync, or when the search was run, created or changed).
 */
export const MatchedSearch = z.object({
	id: Id,
	identifier: z.string(),
	title: z.string(),
	enabled: z.boolean(),
	how: z.enum(["provider", "local"]),
	/** The run that made the link. */
	runId: Id,
	/** That run's plugin, e.g. `linkedin.brightdata` or `greenhouse.api`. */
	plugin: z.string(),
	linkedAt: Timestamp,
});
export type MatchedSearch = z.infer<typeof MatchedSearch>;

export const PostingsGetOutput = z.object({
	posting: PostingDetail,
	/** The searches the posting is linked to (many-to-many), oldest link first. */
	matchedSearches: z.array(MatchedSearch),
	/** The other postings of the same job, without descriptions. */
	sameJob: z.array(PostingSummary),
});
export type PostingsGetOutput = z.infer<typeof PostingsGetOutput>;

export const PostingsClassifyInput = z.object({
	/** True: classify every posting again, not only those that need it. */
	all: z.boolean().default(false),
});
export type PostingsClassifyInput = z.input<typeof PostingsClassifyInput>;

export const PostingsClassifyOutput = z.object({
	/** The classifier sweep's Temporal workflow ID. */
	workflowId: z.string(),
	/** True when a sweep was already running; no second one was started. */
	alreadyRunning: z.boolean(),
});
export type PostingsClassifyOutput = z.infer<typeof PostingsClassifyOutput>;

// Classifier ------------------------------------------------------------

/** One value of an attribute, and how many postings have it. */
const ValueCount = z.object({
	value: z.string(),
	postings: z.number().int().nonnegative(),
	/** Of those, how many got the value from Jev. */
	byJev: z.number().int().nonnegative(),
});

/** The classifier sweep, as Temporal reports it. */
export const ClassifierSweep = z.object({
	/**
	 * `none`: never started. `unavailable`: Temporal did not answer. The rest
	 * are Temporal's workflow states, lower case.
	 */
	state: z.enum([
		"none",
		"unavailable",
		"running",
		"completed",
		"failed",
		"canceled",
		"terminated",
		"timed_out",
		"continued_as_new",
		"unknown",
	]),
	startedAt: Timestamp.nullable(),
	closedAt: Timestamp.nullable(),
	/** The totals so far (running) or at the end (completed); null otherwise. */
	totals: z
		.object({
			all: z.boolean(),
			classified: z.number().int().nonnegative(),
			jevEnabled: z.boolean(),
			jevAsked: z.number().int().nonnegative(),
			jevAnswered: z.number().int().nonnegative(),
			jevFailed: z.number().int().nonnegative(),
			inputTokens: z.number().int().nonnegative(),
			jevError: z.string().nullable(),
			lastId: z.number().int().nonnegative(),
		})
		.nullable(),
	/** Why it failed, or why Temporal could not be read. */
	error: z.string().nullable(),
});
export type ClassifierSweep = z.infer<typeof ClassifierSweep>;

export const ClassifierStatus = z.object({
	/** The classifier version the worker runs; older rows are stale. */
	version: z.number().int(),
	/** The Jev model the worker asks, on OpenRouter. */
	jevModel: z.string(),
	/** Over postings an enabled saved search matched: the only ones classified. */
	coverage: z.object({
		/** Postings an enabled saved search matched. */
		postings: z.number().int().nonnegative(),
		/** Every stored posting, matched or not (feeds store whole boards). */
		stored: z.number().int().nonnegative(),
		classified: z.number().int().nonnegative(),
		/** Never classified. */
		unclassified: z.number().int().nonnegative(),
		/** Classified by an older version. */
		stale: z.number().int().nonnegative(),
		/** Rules left gaps and Jev was not asked (no key, or it failed). */
		waitingJev: z.number().int().nonnegative(),
		/** With at least one value from Jev. */
		withJev: z.number().int().nonnegative(),
		/** Classified in the last 24 hours. */
		lastDay: z.number().int().nonnegative(),
		lastClassifiedAt: Timestamp.nullable(),
	}),
	sweep: ClassifierSweep,
	/** Per attribute, every value with its count, most common first. */
	attributes: z.array(
		z.object({
			/** `brazil`, `degree`, `hiringModel`, `seniority`, `roleFamily`, `workplace`, `remoteScope`. */
			attribute: z.string(),
			values: z.array(ValueCount),
		}),
	),
	/** Postings that state these, of the classified ones. */
	stated: z.object({
		yearsMin: z.number().int().nonnegative(),
		timezone: z.number().int().nonnegative(),
		skills: z.number().int().nonnegative(),
	}),
	/** Jev's accepted answers per attribute, with their mean confidence. */
	jev: z.array(
		z.object({
			attribute: z.string(),
			answers: z.number().int().nonnegative(),
			meanConfidence: z.number().min(0).max(1).nullable(),
		}),
	),
	/** The Jev models that answered, with how many postings each. */
	jevModels: z.array(
		z.object({ model: z.string(), postings: z.number().int().nonnegative() }),
	),
	/** Per role family: how many fit Yuri (Brazil not ruled out, no strict degree) and their pay. */
	byRole: z.array(
		z.object({
			roleFamily: z.string(),
			postings: z.number().int().nonnegative(),
			/** Brazil yes or unverified. */
			brazilOpen: z.number().int().nonnegative(),
			/** Degree strict. */
			strictDegree: z.number().int().nonnegative(),
			/** Brazil open and no strict degree. */
			fit: z.number().int().nonnegative(),
			withPay: z.number().int().nonnegative(),
			/** Median yearly USD of the fitting postings with pay. */
			fitMedianUsd: z.number().int().nullable(),
		}),
	),
});
export type ClassifierStatus = z.infer<typeof ClassifierStatus>;

// Plugins ----------------------------------------------------------------

export const Plugin = z.object({
	/** `source.provider`. */
	name: z.string(),
	source: z.string(),
	provider: z.string(),
	/** Null when the plugin failed to load. */
	kind: z.enum(PLUGIN_KINDS).nullable(),
	lastSuccessAt: Timestamp.nullable(),
	lastError: z.string().nullable(),
	/** Why the plugin failed to load, or null when it loaded. */
	loadError: z.string().nullable(),
});
export type Plugin = z.infer<typeof Plugin>;

export const PluginsListOutput = z.object({ plugins: z.array(Plugin) });
export type PluginsListOutput = z.infer<typeof PluginsListOutput>;

// Schedules --------------------------------------------------------------

/**
 * One Temporal Schedule the app keeps: a search's `schedule`, or a feed
 * plugin's sync interval (`FEED_SYNC_INTERVAL_HOURS`).
 */
export const Schedule = z.object({
	/** The Temporal Schedule ID, e.g. `exporter-search-3`. */
	id: z.string(),
	kind: z.enum(["search", "feed"]),
	/** Set for a search schedule. */
	searchId: Id.nullable(),
	/** Set for a feed schedule. */
	plugin: z.string().nullable(),
	/** The cron expression, or `every 24h` for a feed interval. */
	spec: z.string(),
	/** When it fires next, as Temporal reports it; null when unknown. */
	nextRunAt: Timestamp.nullable(),
});
export type Schedule = z.infer<typeof Schedule>;

export const SchedulesListOutput = z.object({
	schedules: z.array(Schedule),
	/** Set when Temporal could not be asked; `schedules` is then empty. */
	error: z.string().nullable(),
});
export type SchedulesListOutput = z.infer<typeof SchedulesListOutput>;

// Stats -----------------------------------------------------------------

/** Pay stated in one currency, yearly amounts. */
const CurrencyPay = z.object({
	currency: z.string(),
	/** Postings with pay in this currency. */
	postings: z.number().int().nonnegative(),
	/** Median of each posting's middle yearly amount. */
	median: z.number().int(),
	min: z.number().int(),
	max: z.number().int(),
});

const PayCoverage = z.object({
	/** Postings that state pay. */
	withPay: z.number().int().nonnegative(),
	/** `withPay` over all postings in the group, 0 to 1. */
	coverage: z.number().min(0).max(1),
	/** Median yearly pay in USD over postings with a USD figure; null when none. */
	medianUsd: z.number().int().nullable(),
	byCurrency: z.array(CurrencyPay),
});

const SourceCount = z.object({
	source: SourceName,
	jobs: z.number().int().nonnegative(),
	postings: z.number().int().nonnegative(),
	/**
	 * A run of this search on this source returned as many records as its cap,
	 * so there may be more: read the counts as "at least".
	 */
	atLeast: z.boolean(),
	pay: PayCoverage,
});

const GroupCount = z.object({
	/** Jobs: postings of one job on several sources count once. */
	jobs: z.number().int().nonnegative(),
	postings: z.number().int().nonnegative(),
	/** Some source's counts are a lower bound (see `sources[].atLeast`). */
	atLeast: z.boolean(),
	pay: PayCoverage,
	sources: z.array(SourceCount),
});

export const StatsBySearchOutput = z.object({
	searches: z.array(
		GroupCount.extend({
			id: Id,
			identifier: z.string(),
			title: z.string(),
		}),
	),
	/** Postings linked to at least one enabled search. */
	matched: GroupCount,
	/** Every stored posting, linked to a search or not. */
	all: GroupCount,
});
export type StatsBySearchOutput = z.infer<typeof StatsBySearchOutput>;

export const StatsPayByTitleInput = z.object({
	...postingFilters,
	/** Leave out title groups with fewer postings than this. Default 3. */
	minPostings: z.coerce.number().int().min(1).default(3),
	/**
	 * Leave out title groups with fewer postings that state pay than this, so
	 * one or two postings do not make a median. Default 5; 0 keeps them all.
	 */
	minWithPay: z.coerce.number().int().min(0).default(5),
	/** How many groups to return, best median pay first. Default 30. */
	limit: z.coerce.number().int().min(1).max(200).default(30),
});
export type StatsPayByTitleInput = z.input<typeof StatsPayByTitleInput>;

export const StatsPayByTitleOutput = z.object({
	/** Postings matching the filters. */
	postings: z.number().int().nonnegative(),
	/** Of those, postings with a yearly USD figure. */
	withPay: z.number().int().nonnegative(),
	titles: z.array(
		z.object({
			/** The normalised title: lower case, seniority and team words left out. */
			title: z.string(),
			postings: z.number().int().positive(),
			/** Postings with pay that count, outliers left out. */
			withPay: z.number().int().nonnegative(),
			/**
			 * Postings with pay left out as far above the group's own range
			 * (more than three interquartile ranges above the third quartile,
			 * and at least half the median above it).
			 */
			outliers: z.number().int().nonnegative(),
			/** `withPay` over `postings`, 0 to 1. */
			coverage: z.number().min(0).max(1),
			/** Null when no posting in the group has pay. */
			medianUsd: z.number().int().nullable(),
			p75Usd: z.number().int().nullable(),
			maxUsd: z.number().int().nullable(),
			/** A few posting IDs from the group, best paid first. */
			examples: z.array(Id),
		}),
	),
});
export type StatsPayByTitleOutput = z.infer<typeof StatsPayByTitleOutput>;

export const StatsTopSkillsInput = z.object({
	...postingFilters,
	/** How many skills to return, most mentioned first. Default 40. */
	limit: z.coerce.number().int().min(1).max(200).default(40),
});
export type StatsTopSkillsInput = z.input<typeof StatsTopSkillsInput>;

export const StatsTopSkillsOutput = z.object({
	/** Classified postings matching the filters: the ones counted. */
	postings: z.number().int().nonnegative(),
	/**
	 * Postings matching the filters that are not classified yet, left out of
	 * the counts (run postings.classify).
	 */
	unclassified: z.number().int().nonnegative(),
	skills: z.array(
		z.object({
			/** The classifier's canonical name, e.g. `kubernetes`; usable in the `skills` filter. */
			skill: z.string(),
			/** Postings whose title or description mentions it. */
			postings: z.number().int().positive(),
			/** `postings` over all scanned, 0 to 1. */
			share: z.number().min(0).max(1),
			/** Median yearly USD of those postings with pay; null when none. */
			medianUsd: z.number().int().nullable(),
		}),
	),
});
export type StatsTopSkillsOutput = z.infer<typeof StatsTopSkillsOutput>;

// SQL -------------------------------------------------------------------

/** The most rows `sql.query` returns. */
export const SQL_MAX_ROWS = 1000;
/**
 * The most characters of JSON `sql.query` returns in `rows`: whole rows are
 * kept while they fit, so one query cannot fill a model's context.
 */
export const SQL_MAX_CHARS = 40_000;
/** `sql.query`'s time limit, in milliseconds. */
export const SQL_TIMEOUT_MS = 5000;

export const SqlQueryInput = z.object({
	/** One SELECT (or WITH ... SELECT) statement. */
	sql: z.string().trim().min(1).max(20_000),
});
export type SqlQueryInput = z.input<typeof SqlQueryInput>;

export const SqlQueryOutput = z.object({
	columns: z.array(z.string()),
	/** At most 1,000 and about 40,000 characters of JSON. Dates as ISO strings, big numbers as strings. */
	rows: z.array(z.record(z.string(), z.unknown())),
	rowCount: z.number().int().nonnegative(),
	/** More rows matched than were returned. */
	truncated: z.boolean(),
	/** Why rows were cut to stay under `SQL_MAX_CHARS`; left out when they were not. */
	note: z.string().optional(),
});
export type SqlQueryOutput = z.infer<typeof SqlQueryOutput>;
