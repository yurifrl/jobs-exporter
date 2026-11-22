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

// Submissions ------------------------------------------------------------
//
// The lists repeat the ones in `@exporter/submissions`, because packages never
// import each other; `apps/api/src/submissions-lists.test.ts` keeps them equal.
// See "Operations" and "Output shapes" in docs/designs/submission-manager-sm1.md.

/** Where an application stands with the company. */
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

/** What a form field asks for. */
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

/** One allowed value in SM1. */
export const APPLY_ACTIONS = ["not_started"] as const;
export type ApplyAction = (typeof APPLY_ACTIONS)[number];

/** Who wrote a value, or set a stage. */
export const ORIGINS = ["yuri", "ai"] as const;
export type Origin = (typeof ORIGINS)[number];

export const MONEY_PERIODS = ["hour", "month", "year"] as const;
export type MoneyPeriod = (typeof MONEY_PERIODS)[number];

/** The most fields one `submissions.setFields` call takes. */
export const MAX_FIELDS_PER_CALL = 100;
/** The most submissions `companies.get` lists. */
export const COMPANY_SUBMISSIONS_CAP = 50;

/** An absolute `http` or `https` URL, trimmed. */
const HttpUrl = z
	.string()
	.trim()
	.refine(
		(value) => {
			try {
				const { protocol } = new URL(value);
				return protocol === "http:" || protocol === "https:";
			} catch {
				return false;
			}
		},
		{ message: "expected an absolute http or https URL" },
	);

/** An email address, trimmed. */
const Email = z.string().trim().pipe(z.email());

/** A text that is not blank, trimmed. */
const NonBlank = z.string().trim().min(1);

/**
 * A field's value: every part optional; the field's type decides which count.
 * Unknown keys are refused, because a misspelt key would silently drop data.
 */
export const FieldValue = z.strictObject({
	/** text, long_text, link and choice. */
	text: z.string().optional(),
	/** multi_choice: the chosen option labels. */
	choices: z.array(z.string()).max(100).optional(),
	/** yes_no. */
	yesNo: z.boolean().optional(),
	/** date, `YYYY-MM-DD`. */
	date: z.iso.date().optional(),
	/** money: with `currency` and `period`. */
	amount: z.number().optional(),
	/** money: three letters, stored upper-case. */
	currency: z
		.string()
		.regex(/^[A-Za-z]{3}$/)
		.optional(),
	period: z.enum(MONEY_PERIODS).optional(),
	/** file: the file's name, and where it is on Yuri's machine. */
	fileName: z.string().optional(),
	fileLocation: z.string().optional(),
});
export type FieldValue = z.infer<typeof FieldValue>;

/** One item of `submissions.setFields`. Unknown keys are refused. */
export const FieldInput = z.strictObject({
	/** The field to change; without it the item is found by label, or created. */
	id: Id.optional(),
	label: NonBlank.optional(),
	/** Required to create a field; never changes after. */
	type: z.enum(FIELD_TYPES).optional(),
	required: z.boolean().optional(),
	/** 0 or more; left out on a new field means last. */
	position: z.number().int().min(0).optional(),
	/** The form's own help text; null clears it. */
	hint: NonBlank.nullable().optional(),
	/** For choice and multi_choice; replaces the whole list. */
	options: z
		.array(NonBlank)
		.max(100)
		.refine((options) => new Set(options).size === options.length, {
			message: "options must be distinct",
		})
		.optional(),
	/** Null clears the value; left out leaves it. */
	value: FieldValue.nullable().optional(),
	/** For example "from the CV"; null clears it. */
	originNote: z.string().nullable().optional(),
	/** Replace a value Yuri typed. Without it that value is skipped. */
	overwrite: z.boolean().optional(),
	/**
	 * Fill the field from the profile entry with this key, instead of `value`
	 * (the two together are refused). Copies the entry's value if it is
	 * reviewed and fits the field.
	 */
	fromProfile: z.string().optional(),
	/** The key of the profile entry the value came from; null clears it. */
	profileKey: z.string().nullable().optional(),
});
export type FieldInput = z.input<typeof FieldInput>;

export const Field = z.object({
	id: Id,
	label: z.string(),
	type: z.enum(FIELD_TYPES),
	required: z.boolean(),
	position: z.number().int(),
	hint: z.string().nullable(),
	/** Option labels in order; empty for types without options. */
	options: z.array(z.string()),
	value: FieldValue.nullable(),
	valueOrigin: z.enum(ORIGINS).nullable(),
	originNote: z.string().nullable(),
	/** The key of the profile entry the value was copied from. */
	profileKey: z.string().nullable(),
	updatedAt: Timestamp,
});
export type Field = z.infer<typeof Field>;

export const StageRow = z.object({
	id: Id,
	stage: z.enum(STAGES),
	enteredAt: Timestamp,
	outcome: z.string().nullable(),
	note: z.string().nullable(),
	personId: Id.nullable(),
	setBy: z.enum(ORIGINS),
});
export type StageRow = z.infer<typeof StageRow>;

/** A value `submissions.setFields` left alone because Yuri typed it. */
export const Skipped = z.object({
	id: Id,
	label: z.string(),
	reason: z.string(),
});
export type Skipped = z.infer<typeof Skipped>;

export const CompanySummary = z.object({ id: Id, name: z.string() });
export type CompanySummary = z.infer<typeof CompanySummary>;

export const Submission = z.object({
	id: Id,
	postingId: Id.nullable(),
	companyId: Id.nullable(),
	title: z.string(),
	companyName: z.string(),
	formUrl: z.string().nullable(),
	applyAction: z.enum(APPLY_ACTIONS),
	cvText: z.string().nullable(),
	/** The frozen CV revision attached to the submission. */
	cvRevisionId: Id.nullable(),
	/** The name of the CV version that revision belongs to. */
	cvVersionName: z.string().nullable(),
	note: z.string().nullable(),
	/** Null when `companyId` is null. */
	company: CompanySummary.nullable(),
	currentStage: z.enum(STAGES),
	/** By position, then ID. */
	fields: z.array(Field),
	/** Oldest first: by `enteredAt`, then ID. */
	stages: z.array(StageRow),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type Submission = z.infer<typeof Submission>;

export const SubmissionSummary = z.object({
	id: Id,
	postingId: Id.nullable(),
	companyId: Id.nullable(),
	title: z.string(),
	companyName: z.string(),
	formUrl: z.string().nullable(),
	currentStage: z.enum(STAGES),
	/** When the current stage was entered. */
	stageEnteredAt: Timestamp,
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type SubmissionSummary = z.infer<typeof SubmissionSummary>;

export const SubmissionCreateInput = z.object({
	/** The posting to copy title, company and form link from. */
	postingId: Id.optional(),
	/** Required without `postingId`. */
	title: NonBlank.optional(),
	/** Required without `postingId`. */
	companyName: NonBlank.optional(),
	formUrl: HttpUrl.optional(),
	cvText: z.string().optional(),
	note: z.string().optional(),
});
export type SubmissionCreateInput = z.input<typeof SubmissionCreateInput>;

export const SubmissionsListInput = z.object({
	/** Keeps submissions whose current stage is this one. */
	stage: z.enum(STAGES).optional(),
	companyId: IdInput.optional(),
	postingId: IdInput.optional(),
	/** The page to return, from 1. */
	page: z.coerce.number().int().min(1).default(1),
	limit: ListLimit,
});
export type SubmissionsListInput = z.input<typeof SubmissionsListInput>;

export const SubmissionsListOutput = z.object({
	/** The newest current stage first. */
	submissions: z.array(SubmissionSummary),
	page: z.number().int().min(1),
	limit: z.number().int().min(1),
	/** Submissions matching the filters, over all pages. */
	total: z.number().int().nonnegative(),
});
export type SubmissionsListOutput = z.infer<typeof SubmissionsListOutput>;

export const SubmissionUpdateInput = z.object({
	id: IdInput,
	title: NonBlank.optional(),
	companyName: NonBlank.optional(),
	/** Null clears it. */
	formUrl: HttpUrl.nullable().optional(),
	/** Null removes the link to the company record. */
	companyId: Id.nullable().optional(),
	cvText: z.string().nullable().optional(),
	note: z.string().nullable().optional(),
});
export type SubmissionUpdateInput = z.input<typeof SubmissionUpdateInput>;

export const SetFieldsInput = z.object({
	id: IdInput,
	fields: z.array(FieldInput).min(1).max(MAX_FIELDS_PER_CALL),
});
export type SetFieldsInput = z.input<typeof SetFieldsInput>;

export const SetFieldsOutput = z.object({
	/** The submission's whole field list after the call. */
	fields: z.array(Field),
	/** The fields whose value was skipped because Yuri typed it. */
	skipped: z.array(Skipped),
});
export type SetFieldsOutput = z.infer<typeof SetFieldsOutput>;

export const DeleteFieldInput = z.object({ id: IdInput, fieldId: IdInput });
export type DeleteFieldInput = z.input<typeof DeleteFieldInput>;

export const AddStageInput = z.object({
	id: IdInput,
	stage: z.enum(STAGES),
	/** `YYYY-MM-DD`, not after today; without it the stage is entered now. */
	date: z.iso.date().optional(),
	outcome: z.string().optional(),
	note: z.string().optional(),
	/** The interviewer or contact, a person from a company record. */
	personId: Id.optional(),
});
export type AddStageInput = z.input<typeof AddStageInput>;

export const DeleteStageInput = z.object({ id: IdInput, stageId: IdInput });
export type DeleteStageInput = z.input<typeof DeleteStageInput>;

export const SubmissionText = z.object({ text: z.string() });
export type SubmissionText = z.infer<typeof SubmissionText>;

/** A profile entry that fits a field with no value. */
export const Suggestion = z.object({
	fieldId: Id,
	fieldLabel: z.string(),
	entryId: Id,
	entryKey: z.string(),
	entryLabel: z.string(),
	/** The entry's value as text. */
	valueText: z.string(),
	/** The field already names the entry's key, or the labels are equal. */
	matchedBy: z.enum(["key", "label"]),
});
export type Suggestion = z.infer<typeof Suggestion>;

export const SuggestionsOutput = z.object({
	/** One for each field at most. */
	suggestions: z.array(Suggestion),
});
export type SuggestionsOutput = z.infer<typeof SuggestionsOutput>;

export const AttachCvInput = z.object({
	id: IdInput,
	/** The version to attach (its newest revision is frozen); null detaches. */
	versionId: Id.nullable(),
});
export type AttachCvInput = z.input<typeof AttachCvInput>;

/** One stage of the pipeline view. */
export const PipelineStage = z.object({
	stage: z.enum(STAGES),
	/** Submissions whose newest stage it is. */
	current: z.number().int().nonnegative(),
	/** Submissions that ever entered it. */
	reached: z.number().int().nonnegative(),
	/**
	 * Median days from entering it to entering the next row, over the
	 * submissions that left it; null when none did.
	 */
	medianDays: z.number().nonnegative().nullable(),
});
export type PipelineStage = z.infer<typeof PipelineStage>;

/** Over the submissions that ever entered `applied`. */
export const PipelineConversion = z.object({
	applied: z.number().int().nonnegative(),
	/** Ever entered screening, interviewing or offer. */
	replied: z.number().int().nonnegative(),
	/** Ever entered interviewing or offer. */
	interviewed: z.number().int().nonnegative(),
	offers: z.number().int().nonnegative(),
	rejected: z.number().int().nonnegative(),
	withdrawn: z.number().int().nonnegative(),
});
export type PipelineConversion = z.infer<typeof PipelineConversion>;

export const PipelineCv = z.object({
	/** Null for the submissions with no CV version. */
	versionId: Id.nullable(),
	versionName: z.string().nullable(),
	/** Submissions with this version, whatever their stage. */
	submissions: z.number().int().nonnegative(),
	/** Of those, the ones that ever entered `applied`, and how far they went. */
	applied: z.number().int().nonnegative(),
	replied: z.number().int().nonnegative(),
	interviewed: z.number().int().nonnegative(),
	offers: z.number().int().nonnegative(),
});
export type PipelineCv = z.infer<typeof PipelineCv>;

export const PipelineStale = z.object({
	id: Id,
	title: z.string(),
	company: z.string(),
	stage: z.enum(STAGES),
	/** Whole days in the current stage. */
	days: z.number().int().nonnegative(),
});
export type PipelineStale = z.infer<typeof PipelineStale>;

export const Pipeline = z.object({
	/** The seven stages, in order. */
	stages: z.array(PipelineStage),
	conversion: PipelineConversion,
	/** By version ID, then the submissions with no version. */
	byCv: z.array(PipelineCv),
	/** In applied or screening for over 14 days: oldest first, at most 50. */
	stale: z.array(PipelineStale),
});
export type Pipeline = z.infer<typeof Pipeline>;

// Companies --------------------------------------------------------------
//
// See "Operations" and "Output shapes" in docs/designs/submission-manager-sm1.md.

export const Company = z.object({
	id: Id,
	name: z.string(),
	website: z.string().nullable(),
	linkedinUrl: z.string().nullable(),
	description: z.string().nullable(),
	notes: z.string().nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type Company = z.infer<typeof Company>;

export const Person = z.object({
	id: Id,
	companyId: Id,
	name: z.string(),
	role: z.string().nullable(),
	linkedinUrl: z.string().nullable(),
	/** Used to find the mail of a submission. */
	email: z.string().nullable(),
	/** The message Yuri may send himself; the app never sends it. */
	message: z.string().nullable(),
	notes: z.string().nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type Person = z.infer<typeof Person>;

export const CompanyDetail = Company.extend({
	/** By ID. */
	people: z.array(Person),
	/** The company's submissions as `submissions.list` orders them, at most 50. */
	submissions: z.array(SubmissionSummary),
	/** All of the company's submissions. */
	submissionsTotal: z.number().int().nonnegative(),
});
export type CompanyDetail = z.infer<typeof CompanyDetail>;

export const CompaniesListInput = z.object({
	/** Keeps the company whose normalised name equals this name's. */
	name: z.string().optional(),
	/** The page to return, from 1. */
	page: z.coerce.number().int().min(1).default(1),
	limit: ListLimit,
});
export type CompaniesListInput = z.input<typeof CompaniesListInput>;

export const CompaniesListOutput = z.object({
	/** By normalised name. */
	companies: z.array(Company),
	page: z.number().int().min(1),
	limit: z.number().int().min(1),
	/** Companies matching the filter, over all pages. */
	total: z.number().int().nonnegative(),
});
export type CompaniesListOutput = z.infer<typeof CompaniesListOutput>;

export const CompanyCreateInput = z.object({
	name: NonBlank,
	website: HttpUrl.optional(),
	linkedinUrl: HttpUrl.optional(),
	/** What the company does. */
	description: z.string().optional(),
	notes: z.string().optional(),
});
export type CompanyCreateInput = z.input<typeof CompanyCreateInput>;

export const CompanyUpdateInput = z.object({
	id: IdInput,
	name: NonBlank.optional(),
	/** Null clears it. */
	website: HttpUrl.nullable().optional(),
	linkedinUrl: HttpUrl.nullable().optional(),
	description: z.string().nullable().optional(),
	notes: z.string().nullable().optional(),
});
export type CompanyUpdateInput = z.input<typeof CompanyUpdateInput>;

export const PersonCreateInput = z.object({
	/** The company's ID. */
	id: IdInput,
	name: NonBlank,
	/** Recruiter, CTO, engineer on the team. */
	role: z.string().optional(),
	linkedinUrl: HttpUrl.optional(),
	email: Email.optional(),
	message: z.string().optional(),
	notes: z.string().optional(),
});
export type PersonCreateInput = z.input<typeof PersonCreateInput>;

export const PersonUpdateInput = z.object({
	/** The company's ID. */
	id: IdInput,
	personId: IdInput,
	name: NonBlank.optional(),
	/** Null clears it. */
	role: z.string().nullable().optional(),
	linkedinUrl: HttpUrl.nullable().optional(),
	email: Email.nullable().optional(),
	message: z.string().nullable().optional(),
	notes: z.string().nullable().optional(),
});
export type PersonUpdateInput = z.input<typeof PersonUpdateInput>;

export const PersonRefInput = z.object({ id: IdInput, personId: IdInput });
export type PersonRefInput = z.input<typeof PersonRefInput>;

// Profile ----------------------------------------------------------------
//
// Yuri's personal data and the answer bank. The field types and origins are
// the ones above. See "Operations" in docs/designs/submission-manager-sm2.md.

/** The most entries one `profile.set` call takes. */
export const MAX_ENTRIES_PER_CALL = 200;
/** The most entries one `profile.review` call takes. */
export const MAX_REVIEW_IDS = 1000;

/** `section.name`; more parts nest further. */
const ProfileKey = z.string().regex(/^[a-z0-9_]+(\.[a-z0-9_]+)+$/, {
	message: "expected a key like section.name: a-z, 0-9 and _",
});

export const ProfileEntry = z.object({
	id: Id,
	key: z.string(),
	/** The part of the key before the first dot. */
	section: z.string(),
	label: z.string(),
	type: z.enum(FIELD_TYPES),
	/** The order inside the section. */
	position: z.number().int(),
	value: FieldValue.nullable(),
	/** The value as one piece of text; null when there is none. */
	valueText: z.string().nullable(),
	/** Who wrote the current value. */
	origin: z.enum(ORIGINS),
	originNote: z.string().nullable(),
	/** The submission it was saved from. */
	sourceSubmissionId: Id.nullable(),
	/** Only a reviewed entry fills fields. */
	reviewed: z.boolean(),
	reviewedAt: Timestamp.nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type ProfileEntry = z.infer<typeof ProfileEntry>;

/** One item of `profile.set`. Unknown keys are refused. */
export const ProfileEntryInput = z.strictObject({
	/** Found by key, or created. */
	key: ProfileKey,
	/** Required to create an entry. */
	label: NonBlank.optional(),
	/** Required to create an entry; never changes after. */
	type: z.enum(FIELD_TYPES).optional(),
	/** 0 or more; left out on a new entry means last in its section. */
	position: z.number().int().min(0).optional(),
	/** Null clears the value; left out leaves it. */
	value: FieldValue.nullable().optional(),
	/** For example "typed on the Acme form". */
	originNote: z.string().nullable().optional(),
	/** The submission the entry was saved from; null clears it. */
	sourceSubmissionId: Id.nullable().optional(),
	/** Replace an entry Yuri reviewed. Without it that entry is skipped. */
	overwrite: z.boolean().optional(),
});
export type ProfileEntryInput = z.input<typeof ProfileEntryInput>;

export const ProfileListInput = z.object({
	/** Keeps the entries whose key starts with this section. */
	section: z.string().optional(),
	/** `yes` keeps the reviewed entries, `no` the others. */
	reviewed: z.enum(["yes", "no"]).optional(),
});
export type ProfileListInput = z.input<typeof ProfileListInput>;

export const ProfileListOutput = z.object({
	/** By section, then position. */
	entries: z.array(ProfileEntry),
});
export type ProfileListOutput = z.infer<typeof ProfileListOutput>;

export const ProfileSetInput = z.object({
	entries: z.array(ProfileEntryInput).min(1).max(MAX_ENTRIES_PER_CALL),
});
export type ProfileSetInput = z.input<typeof ProfileSetInput>;

/** An entry `profile.set` or `profile.importYaml` left alone, and why. */
export const SkippedEntry = z.object({ key: z.string(), reason: z.string() });
export type SkippedEntry = z.infer<typeof SkippedEntry>;

export const ProfileSetOutput = z.object({
	/** The entries of the items that were not skipped, in item order. */
	entries: z.array(ProfileEntry),
	skipped: z.array(SkippedEntry),
});
export type ProfileSetOutput = z.infer<typeof ProfileSetOutput>;

export const ProfileReviewInput = z.object({
	ids: z.array(Id).min(1).max(MAX_REVIEW_IDS),
});
export type ProfileReviewInput = z.input<typeof ProfileReviewInput>;

export const ProfileReviewOutput = z.object({ entries: z.array(ProfileEntry) });
export type ProfileReviewOutput = z.infer<typeof ProfileReviewOutput>;

export const ProfileYaml = z.object({ text: z.string() });
export type ProfileYaml = z.infer<typeof ProfileYaml>;

// CV ----------------------------------------------------------------------
//
// The pool of CV items, named versions made of them, and the renders. See
// "Operations" in docs/designs/submission-manager-sm3.md.

/** What a CV item is. The `@exporter/cv` package repeats this list. */
export const CV_KINDS = [
	"header",
	"summary",
	"highlight",
	"skill",
	"experience",
	"project",
	"bullet",
] as const;
export type CvKind = (typeof CV_KINDS)[number];

/** The page templates. The `@exporter/cv` package repeats this list. */
export const CV_TEMPLATES = ["site"] as const;
export type CvTemplate = (typeof CV_TEMPLATES)[number];

/** The most items one `cv.setItems` or `cv.setVersionItems` call takes. */
export const MAX_CV_ITEMS_PER_CALL = 200;

export const CvItem = z.object({
	id: Id,
	kind: z.enum(CV_KINDS),
	/** The experience or project of a bullet. */
	parentId: Id.nullable(),
	/** For a header, the line (name, role, location, email, linkedin, github, languages). */
	title: z.string().nullable(),
	text: z.string().nullable(),
	link: z.string().nullable(),
	period: z.string().nullable(),
	/** 1 to 10, for a skill. */
	weight: z.number().int().nullable(),
	position: z.number().int(),
	note: z.string().nullable(),
	archived: z.boolean(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type CvItem = z.infer<typeof CvItem>;

/** One item of `cv.setItems`. Unknown keys are refused. */
export const CvItemInput = z.strictObject({
	/** The item to change; without it one is created. */
	id: Id.optional(),
	/** Required to create; never changes after. */
	kind: z.enum(CV_KINDS).optional(),
	/** The experience or project a bullet belongs to. */
	parentId: Id.nullable().optional(),
	title: z.string().nullable().optional(),
	text: z.string().nullable().optional(),
	link: z.string().nullable().optional(),
	period: z.string().nullable().optional(),
	/** 1 to 10; a skill needs one. */
	weight: z.number().int().nullable().optional(),
	/** 0 or more; left out on a new item means last among its siblings. */
	position: z.number().int().min(0).optional(),
	note: z.string().nullable().optional(),
	archived: z.boolean().optional(),
});
export type CvItemInput = z.input<typeof CvItemInput>;

export const CvListItemsInput = z.object({
	kind: z.enum(CV_KINDS).optional(),
	/** `no` (the default) hides archived items, `yes` shows only them. */
	archived: z.enum(["yes", "no", "all"]).optional(),
});
export type CvListItemsInput = z.input<typeof CvListItemsInput>;

export const CvItemsOutput = z.object({ items: z.array(CvItem) });
export type CvItemsOutput = z.infer<typeof CvItemsOutput>;

export const CvSetItemsInput = z.object({
	items: z.array(CvItemInput).min(1).max(MAX_CV_ITEMS_PER_CALL),
});
export type CvSetItemsInput = z.input<typeof CvSetItemsInput>;

const CvContent = z.object({
	title: z.string().nullable(),
	text: z.string().nullable(),
	link: z.string().nullable(),
	period: z.string().nullable(),
	weight: z.number().int().nullable(),
});

export const CvVersionItem = z.object({
	/** The ID in this revision; a new revision has new IDs. */
	id: Id,
	/** The pool item; null for one that exists only in this version. */
	itemId: Id.nullable(),
	parentId: Id.nullable(),
	kind: z.enum(CV_KINDS),
	position: z.number().int(),
	/** The values the CV shows: the edit when there is one, else the base. */
	title: z.string().nullable(),
	text: z.string().nullable(),
	link: z.string().nullable(),
	period: z.string().nullable(),
	weight: z.number().int().nullable(),
	/** The names of the fields Yuri edited. */
	overridden: z.array(z.enum(["title", "text", "link", "period", "weight"])),
	/** What the pool said when the revision was made or last updated. */
	base: CvContent,
	/** The pool's text changed under an edit and nobody looked at it yet. */
	baseChanged: z.boolean(),
});
export type CvVersionItem = z.infer<typeof CvVersionItem>;

export const CvRevision = z.object({
	id: Id,
	number: z.number().int().min(1),
	frozen: z.boolean(),
	frozenAt: Timestamp.nullable(),
	note: z.string().nullable(),
	skillsTitle: z.string(),
	skillsMinWeight: z.number().int(),
	projectsTitle: z.string(),
	experienceTitle: z.string(),
	createdAt: Timestamp,
});
export type CvRevision = z.infer<typeof CvRevision>;

export const CvVersion = z.object({
	id: Id,
	name: z.string(),
	/** The submission the version was made for. */
	submissionId: Id.nullable(),
	/** The revision `items` belongs to: the newest unless asked for another. */
	revision: CvRevision,
	/** Every revision, oldest first. */
	revisions: z.array(
		z.object({
			/** The ID a submission's `cvRevisionId` refers to. */
			id: Id,
			number: z.number().int().min(1),
			frozen: z.boolean(),
			note: z.string().nullable(),
			createdAt: Timestamp,
		}),
	),
	/** In CV order, a bullet after its parent. */
	items: z.array(CvVersionItem),
});
export type CvVersion = z.infer<typeof CvVersion>;

export const CvVersionSummary = z.object({
	id: Id,
	name: z.string(),
	submissionId: Id.nullable(),
	/** The newest revision's number. */
	revisionNumber: z.number().int().min(1),
	frozen: z.boolean(),
	itemCount: z.number().int().nonnegative(),
	updatedAt: Timestamp,
});
export type CvVersionSummary = z.infer<typeof CvVersionSummary>;

export const CvVersionsOutput = z.object({
	versions: z.array(CvVersionSummary),
});
export type CvVersionsOutput = z.infer<typeof CvVersionsOutput>;

export const CvVersionGetInput = z.object({
	id: IdInput,
	/** A revision number; left out means the newest. */
	revision: z.coerce.number().int().min(1).optional(),
});
export type CvVersionGetInput = z.input<typeof CvVersionGetInput>;

export const CvCreateVersionInput = z.object({
	/** Not used by another version. */
	name: NonBlank,
	/** Pool items to pick, in this order. */
	itemIds: z.array(Id).max(1000).optional(),
	/** Also pick the bullets of a picked experience or project. Default true. */
	withBullets: z.boolean().optional(),
	/** Copy the newest revision of this version instead of picking items. */
	fromVersionId: Id.optional(),
	/** The submission the version is for. */
	submissionId: Id.optional(),
});
export type CvCreateVersionInput = z.input<typeof CvCreateVersionInput>;

export const CvUpdateVersionInput = z.object({
	id: IdInput,
	name: NonBlank.optional(),
	/** Null clears the link. */
	submissionId: Id.nullable().optional(),
	skillsTitle: NonBlank.optional(),
	/** 1 to 10: lighter skills are left out of the CV. */
	skillsMinWeight: z.number().int().min(1).max(10).optional(),
	projectsTitle: NonBlank.optional(),
	experienceTitle: NonBlank.optional(),
});
export type CvUpdateVersionInput = z.input<typeof CvUpdateVersionInput>;

/**
 * One entry of `cv.setVersionItems`. Exactly one of `id`, `itemId` or `kind`
 * says what it does: change an item of the revision, add a pool item, or add
 * an item that exists only in this version.
 */
export const CvVersionItemInput = z.strictObject({
	/** A revision item to change: an edit, or for an item only here its text. */
	id: Id.optional(),
	/** A pool item to add. */
	itemId: Id.optional(),
	/** The kind of an item that exists only in this version. */
	kind: z.enum(CV_KINDS).optional(),
	/** For a bullet only here: the revision item of its experience or project. */
	parentId: Id.optional(),
	position: z.number().int().min(0).optional(),
	/** A value is an edit; null removes the edit. */
	title: z.string().nullable().optional(),
	text: z.string().nullable().optional(),
	link: z.string().nullable().optional(),
	period: z.string().nullable().optional(),
	weight: z.number().int().nullable().optional(),
});
export type CvVersionItemInput = z.input<typeof CvVersionItemInput>;

export const CvSetVersionItemsInput = z.object({
	id: IdInput,
	items: z.array(CvVersionItemInput).min(1).max(MAX_CV_ITEMS_PER_CALL),
});
export type CvSetVersionItemsInput = z.input<typeof CvSetVersionItemsInput>;

export const CvRemoveVersionItemInput = z.object({
	id: IdInput,
	/** The revision item to remove (its ID in the newest revision). */
	itemId: IdInput,
});
export type CvRemoveVersionItemInput = z.input<typeof CvRemoveVersionItemInput>;

export const CvRefreshOutput = z.object({
	version: CvVersion,
	/** Items whose base text changed to the pool's. */
	refreshed: z.number().int().nonnegative(),
	/** Items of the new revision with an edit whose base text changed. */
	changedUnderOverride: z.array(Id),
});
export type CvRefreshOutput = z.infer<typeof CvRefreshOutput>;

export const CvRenderInput = z.object({
	id: IdInput,
	/** A revision number; left out means the newest. */
	revision: z.coerce.number().int().min(1).optional(),
});
export type CvRenderInput = z.input<typeof CvRenderInput>;

export const CvHtmlInput = CvRenderInput.extend({
	template: z.enum(CV_TEMPLATES).optional(),
});
export type CvHtmlInput = z.input<typeof CvHtmlInput>;

export const CvText = z.object({ text: z.string() });
export type CvText = z.infer<typeof CvText>;

export const CvImportInput = z.object({
	text: z.string(),
	/** The new version's name; required for the CV shape, ignored for the archive. */
	name: z.string().optional(),
});
export type CvImportInput = z.input<typeof CvImportInput>;

export const CvImportOutput = z.object({
	itemsAdded: z.number().int().nonnegative(),
	/** The version the CV shape made; null for the archive shape. */
	version: CvVersion.nullable(),
});
export type CvImportOutput = z.infer<typeof CvImportOutput>;

// Mail and calendar -------------------------------------------------------
//
// Gmail and Google Calendar through `gws`. See "Operations" in
// docs/designs/submission-manager-sm5.md.

/** Threads a search returns at most. */
export const MAX_MAIL_SEARCH_LIMIT = 25;
/** Days ahead `calendar.upcoming` looks at most. */
export const MAX_CALENDAR_DAYS = 90;

/** A thread Gmail found, not yet linked or already linked. */
export const FoundThread = z.object({
	gmailThreadId: z.string(),
	subject: z.string(),
	/** The newest message's From header as written. */
	from: z.string(),
	/** The newest message's To header as written. */
	to: z.string(),
	lastMessageAt: Timestamp.nullable(),
	snippet: z.string(),
	messageCount: z.number().int().nonnegative(),
	/** Every address in the thread's From, To and Cc, lower case. */
	participants: z.array(z.string()),
	/** True when the submission already has the thread linked. */
	linked: z.boolean(),
});
export type FoundThread = z.infer<typeof FoundThread>;

export const MailSearchInput = z.object({
	/** The submission's ID. */
	id: IdInput,
	/**
	 * A Gmail search query. Only the page and the CLI may send it; MCP and the
	 * chat get the query the app builds from the submission.
	 */
	query: NonBlank.optional(),
	/** 1 to 25, 10 when not given. */
	limit: z.coerce.number().int().min(1).max(MAX_MAIL_SEARCH_LIMIT).default(10),
});
export type MailSearchInput = z.input<typeof MailSearchInput>;

export const MailSearchOutput = z.object({
	/** The query that was run. */
	query: z.string(),
	/** Newest first. */
	threads: z.array(FoundThread),
});
export type MailSearchOutput = z.infer<typeof MailSearchOutput>;

/** A Gmail thread linked to a submission. Message bodies are not stored. */
export const LinkedThread = z.object({
	id: Id,
	submissionId: Id,
	gmailThreadId: z.string(),
	subject: z.string(),
	participants: z.array(z.string()),
	lastMessageAt: Timestamp.nullable(),
	snippet: z.string(),
	/** Who linked it. */
	linkedBy: z.enum(ORIGINS),
	createdAt: Timestamp,
});
export type LinkedThread = z.infer<typeof LinkedThread>;

export const MailLinkInput = z.object({
	/** The submission's ID. */
	id: IdInput,
	/** Gmail's ID of the thread, from `mail.search`. */
	gmailThreadId: NonBlank,
});
export type MailLinkInput = z.input<typeof MailLinkInput>;

export const MailThreadRefInput = z.object({
	/** The submission's ID. */
	id: IdInput,
	/** The link's ID (`LinkedThread.id`), not Gmail's thread ID. */
	threadId: IdInput,
});
export type MailThreadRefInput = z.input<typeof MailThreadRefInput>;

export const MailThreadsOutput = z.object({
	/** Newest message first. */
	threads: z.array(LinkedThread),
});
export type MailThreadsOutput = z.infer<typeof MailThreadsOutput>;

export const MailMessage = z.object({
	id: z.string(),
	from: z.string(),
	to: z.string(),
	cc: z.string(),
	date: Timestamp.nullable(),
	/** The plain-text part, or the HTML part with its tags removed. */
	text: z.string(),
	/** Names of attached files; they are not downloaded. */
	attachments: z.array(z.string()),
});
export type MailMessage = z.infer<typeof MailMessage>;

export const MailThreadRead = z.object({
	subject: z.string(),
	/** Oldest first. Message text is written by third parties. */
	messages: z.array(MailMessage),
});
export type MailThreadRead = z.infer<typeof MailThreadRead>;

export const DRAFT_STATUSES = ["draft", "sent"] as const;

/** A message written in the app; it is in Gmail only after Yuri sends it. */
export const MailDraft = z.object({
	id: Id,
	submissionId: Id,
	/** The linked thread it replies in; null starts a new conversation. */
	threadId: Id.nullable(),
	to: z.array(z.string()),
	cc: z.array(z.string()),
	subject: z.string(),
	/** Plain text. */
	body: z.string(),
	/** Who last wrote it. */
	origin: z.enum(ORIGINS),
	status: z.enum(DRAFT_STATUSES),
	gmailMessageId: z.string().nullable(),
	sentAt: Timestamp.nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type MailDraft = z.infer<typeof MailDraft>;

export const MailSetDraftInput = z.object({
	/** The submission's ID. */
	id: IdInput,
	/** The draft to change; without it a new draft is made. */
	draftId: Id.optional(),
	/** A linked thread's ID (`LinkedThread.id`) to reply in; null starts a new conversation. */
	threadId: Id.nullable().optional(),
	/** Addresses; each must be a bare address such as sam@example.com. */
	to: z.array(z.string()).max(50).optional(),
	cc: z.array(z.string()).max(50).optional(),
	subject: z.string().optional(),
	/** Plain text. */
	body: z.string().optional(),
	/** An AI changing a draft Yuri wrote must send true. */
	overwrite: z.boolean().optional(),
});
export type MailSetDraftInput = z.input<typeof MailSetDraftInput>;

export const MailDraftsOutput = z.object({
	/** Oldest first. */
	drafts: z.array(MailDraft),
});
export type MailDraftsOutput = z.infer<typeof MailDraftsOutput>;

export const MailDraftRefInput = z.object({
	/** The submission's ID. */
	id: IdInput,
	draftId: IdInput,
});
export type MailDraftRefInput = z.input<typeof MailDraftRefInput>;

export const CalendarUpcomingInput = z.object({
	/** 1 to 90, 30 when not given. */
	days: z.coerce.number().int().min(1).max(MAX_CALENDAR_DAYS).default(30),
});
export type CalendarUpcomingInput = z.input<typeof CalendarUpcomingInput>;

export const CalendarEvent = z.object({
	id: z.string(),
	title: z.string(),
	/** A time with an offset, or a day for an all-day event. */
	start: z.string(),
	end: z.string(),
	attendees: z.array(z.string()),
	link: z.string().nullable(),
	location: z.string(),
	/** The submission the event belongs to. */
	submissionId: Id,
	submissionTitle: z.string(),
	company: z.string(),
});
export type CalendarEvent = z.infer<typeof CalendarEvent>;

export const CalendarUpcomingOutput = z.object({
	/** In start order. */
	events: z.array(CalendarEvent),
});
export type CalendarUpcomingOutput = z.infer<typeof CalendarUpcomingOutput>;
