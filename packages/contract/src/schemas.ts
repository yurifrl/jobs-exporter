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

/** `remote` drops postings labelled on-site or hybrid; `any` drops nothing. */
export const FILTER_WORKPLACES = ["remote", "any"] as const;
export type FilterWorkplace = (typeof FILTER_WORKPLACES)[number];

/** The most a filter's cap may be. */
export const MAX_FILTER_CAP = 500;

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

// Filters ----------------------------------------------------------------

export const Filter = z.object({
	id: Id,
	/**
	 * What to look for: every word must appear in a posting's title. Empty
	 * only for a source's accept-everything filter (`source` set).
	 */
	title: z.string(),
	/**
	 * Null for a global filter, which applies to every source that is on; set
	 * for a filter that exists only on that source (accept everything).
	 */
	source: SourceName.nullable(),
	workplace: z.enum(FILTER_WORKPLACES),
	/** A cron expression, or null for no schedule. */
	schedule: z.string().nullable(),
	/** How far back to ask a paid provider for postings. Not a matching rule. */
	maxAgeDays: z.number().int().positive(),
	/** The most records one run of this filter may bill. */
	cap: z.number().int().positive(),
	/** A disabled filter fetches nothing and its postings are hidden, not unlinked. */
	enabled: z.boolean(),
	createdAt: Timestamp,
});
export type Filter = z.infer<typeof Filter>;

/** The fields a filter is created with; the API fills defaults for those left out. */
const filterFields = {
	title: z.string().trim().min(1),
	workplace: z.enum(FILTER_WORKPLACES),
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
	cap: z.number().int().min(1).max(MAX_FILTER_CAP),
};

export const FilterCreateInput = z.object({
	title: filterFields.title,
	workplace: filterFields.workplace.default("remote"),
	schedule: filterFields.schedule.optional(),
	/** Default from the environment (`DEFAULT_MAX_AGE_DAYS`, 1). */
	maxAgeDays: filterFields.maxAgeDays.optional(),
	/** Default from the environment (`DEFAULT_CAP`, 250), at most 500. */
	cap: filterFields.cap.optional(),
});
export type FilterCreateInput = z.input<typeof FilterCreateInput>;

export const FilterUpdateInput = z.object({
	id: IdInput,
	title: filterFields.title.optional(),
	workplace: filterFields.workplace.optional(),
	/** Null removes the schedule. */
	schedule: filterFields.schedule.nullable().optional(),
	maxAgeDays: filterFields.maxAgeDays.optional(),
	cap: filterFields.cap.optional(),
	enabled: z.boolean().optional(),
});
export type FilterUpdateInput = z.input<typeof FilterUpdateInput>;

export const FiltersListOutput = z.object({ filters: z.array(Filter) });
export type FiltersListOutput = z.infer<typeof FiltersListOutput>;

export const FilterRunInput = z.object({
	id: IdInput,
	/** Run only this source; every source that is on when left out. */
	source: SourceName.optional(),
	/** Run through this plugin instead of the source's primary one. */
	plugin: PluginName.optional(),
});
export type FilterRunInput = z.input<typeof FilterRunInput>;

export const FilterRunOutput = z.object({
	/** One run per plugin, created before the runs start. */
	runIds: z.array(Id),
});
export type FilterRunOutput = z.infer<typeof FilterRunOutput>;

export const FilterRemovePostingsOutput = z.object({
	/** How many postings the filter no longer links to (and will not link again). */
	removed: z.number().int().nonnegative(),
});
export type FilterRemovePostingsOutput = z.infer<
	typeof FilterRemovePostingsOutput
>;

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
	filterId: Id.nullable(),
	/**
	 * The custom set a search run was made for (`sources.list` shows its
	 * values); null when the filter had none on the source, and for every
	 * other run.
	 */
	setId: Id.nullable(),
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
	/** Linked to the filter although the title rule failed (search plugins only). */
	loose: z.number().int().nonnegative(),
	error: z.string().nullable(),
	startedAt: Timestamp,
	finishedAt: Timestamp.nullable(),
});
export type Run = z.infer<typeof Run>;

export const RunsListInput = z.object({
	filterId: IdInput.optional(),
	status: z.enum(RUN_STATUSES).optional(),
	limit: ListLimit,
});
export type RunsListInput = z.input<typeof RunsListInput>;

export const RunsListOutput = z.object({
	/** Newest first. */
	runs: z.array(Run),
});
export type RunsListOutput = z.infer<typeof RunsListOutput>;

// Sources ----------------------------------------------------------------

/** A JSON Schema document, as the plugins' Zod schemas convert to it. */
const JsonSchemaDocument = z.record(z.string(), z.unknown());

/**
 * What a plugin's custom fields hold for one fetch, or for a whole source:
 * `{ locations: ["Brazil"] }` on LinkedIn. The keys are the plugin's
 * (`customFieldsSchema` in `sources.list`).
 */
const CustomValues = z
	.record(z.string(), z.unknown())
	.meta({ description: "Values of the plugin's custom fields" });

/** One custom set as `sources.putSets` takes it. */
export const SourceSetInput = z.object({
	custom: CustomValues,
	/**
	 * The most records one fetch may bill. Only for a source that bills per
	 * record, and no upper limit here; a spending decision, so only the page
	 * or the CLI may set it.
	 */
	cap: z.number().int().min(1).optional(),
});
export type SourceSetInput = z.infer<typeof SourceSetInput>;

/** A source's plugin, as `sources.list` shows it. */
export const SourcePlugin = z.object({
	name: z.string(),
	/** Why the plugin failed to load, or null when it loaded. */
	loadError: z.string().nullable(),
	lastSuccessAt: Timestamp.nullable(),
	lastError: z.string().nullable(),
});

/** One fetch of a global filter on a source, as its custom sets resolve it. */
export const SourceFetch = z.object({
	/** The set the fetch is made for; null when the filter has none here. */
	setId: Id.nullable(),
	/** The values the fetch uses: the source-wide values under the set's own. */
	custom: CustomValues,
	/** The cap of the fetch: the set's, else the source-wide one, else the filter's. */
	cap: z.number().int().positive(),
	/** The set's own values, before the source-wide ones lie under them; null with no set. */
	own: z
		.object({
			custom: CustomValues,
			cap: z.number().int().positive().nullable(),
		})
		.nullable(),
	/** The latest run of this filter on this source for this set, or null. */
	lastRun: Run.nullable(),
});

export const Source = z.object({
	name: SourceName,
	enabled: z.boolean(),
	/** `search`: takes a title and fetches per filter. `feed`: reads a whole job board. */
	kind: z.enum(PLUGIN_KINDS).nullable(),
	/** The plugin runs use when none is named; null when none is loaded. */
	primaryPlugin: z.string().nullable(),
	/** Whether a run bills provider records against the monthly ceiling. */
	billsPerRecord: z.boolean(),
	plugins: z.array(SourcePlugin),
	/** JSON Schema of what may differ per filter (LinkedIn: locations), or null. */
	customFieldsSchema: JsonSchemaDocument.nullable(),
	/** JSON Schema of the source's own settings (Greenhouse: companies), or null. */
	settingsFieldsSchema: JsonSchemaDocument.nullable(),
	settings: z.record(z.string(), z.unknown()),
	/** Whether the source has its accept-everything filter (feeds only). */
	acceptAll: z.boolean(),
	counts: z.object({
		/** Rows stored for the source (expired ones are not counted), whatever filter links them. */
		raw: z.number().int().nonnegative(),
		/** Of those, the postings an enabled filter links. */
		postings: z.number().int().nonnegative(),
		/** Live, unkept rows already past the TTL by `lastSeenAt`: what the next sweep may expire. */
		expiring: z.number().int().nonnegative(),
	}),
	/** Whether a run of the source would start now. */
	canRun: z.boolean(),
	/** Why not, when `canRun` is false. */
	cannotRunReason: z.string().nullable(),
	/** The source-wide custom set, applied to every global filter, or null. */
	sourceWide: z
		.object({
			id: Id,
			custom: CustomValues,
			cap: z.number().int().positive().nullable(),
		})
		.nullable(),
	/** Every global filter and what it fetches on this source. */
	filters: z.array(
		z.object({
			filterId: Id,
			title: z.string(),
			enabled: z.boolean(),
			fetches: z.array(SourceFetch),
		}),
	),
});
export type Source = z.infer<typeof Source>;

export const SourcesListOutput = z.object({ sources: z.array(Source) });
export type SourcesListOutput = z.infer<typeof SourcesListOutput>;

export const SourceUpdateInput = z.object({
	name: SourceName,
	/** Switch the source on or off. A source that bills per record cannot be switched on without a monthly ceiling. */
	enabled: z.boolean().optional(),
	/**
	 * Replace the source's settings (the plugin's `settingsFieldsSchema`;
	 * `{}` clears them).
	 */
	settings: z
		.record(z.string(), z.unknown())
		.meta({ flag: "json", description: "The source's settings, as JSON" })
		.optional(),
	/** Create or delete the source's accept-everything filter (feeds only). */
	acceptAll: z.boolean().optional(),
});
export type SourceUpdateInput = z.input<typeof SourceUpdateInput>;

export const SourcePutSetsInput = z.object({
	source: SourceName,
	/**
	 * The global filter the sets are for; null (or left out) for the
	 * source-wide set, which applies to every filter.
	 */
	filterId: IdInput.nullable().default(null),
	/**
	 * All the sets for that pair, replacing the ones there. Empty removes them;
	 * for the source-wide set at most one. For one filter, two or more sets
	 * are as many searches.
	 */
	sets: z
		.array(SourceSetInput)
		.meta({ flag: "json", description: "The sets, as a JSON list" }),
});
export type SourcePutSetsInput = z.input<typeof SourcePutSetsInput>;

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
	/** Kept by hand (`postings.keep`): never expires, however long since it was seen. */
	keep: z.boolean(),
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

/** The filters `postings.list` and the stats over postings share. */
const postingFilters = {
	/** Only postings linked to this filter (and so to an enabled one: others are not postings). */
	filterId: IdInput.optional(),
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
	/** `yes`: only postings kept by hand (`postings.keep`). `no`: only those that are not. */
	keep: z.enum(["yes", "no"]).optional(),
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
 * A filter a posting is linked to, and how the link was made: `provider`,
 * a run of the filter on a search plugin (the provider's own search, e.g.
 * LinkedIn); `local`, the filter's title rule against a stored feed posting
 * (at a feed sync, or when the filter was run, created or changed).
 */
export const MatchedFilter = z.object({
	id: Id,
	title: z.string(),
	/** Set for a source's accept-everything filter. */
	source: SourceName.nullable(),
	enabled: z.boolean(),
	how: z.enum(["provider", "local"]),
	/** True when the title rule failed: a search plugin returned it for the filter anyway. */
	loose: z.boolean(),
	/** The run that made the link. */
	runId: Id,
	/** That run's plugin, e.g. `linkedin.brightdata` or `greenhouse.api`. */
	plugin: z.string(),
	linkedAt: Timestamp,
});
export type MatchedFilter = z.infer<typeof MatchedFilter>;

export const PostingsGetOutput = z.object({
	posting: PostingDetail,
	/** The filters the posting is linked to (many-to-many), oldest link first. */
	matchedFilters: z.array(MatchedFilter),
	/** The other postings of the same job, without descriptions. */
	sameJob: z.array(PostingSummary),
});
export type PostingsGetOutput = z.infer<typeof PostingsGetOutput>;

export const PostingKeepInput = z.object({
	id: IdInput,
	/** True: never expire this posting. False: let it expire like any other. */
	keep: z.boolean(),
});
export type PostingKeepInput = z.input<typeof PostingKeepInput>;

export const PostingKeepOutput = z.object({ id: Id, keep: z.boolean() });
export type PostingKeepOutput = z.infer<typeof PostingKeepOutput>;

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
	/** Over postings an enabled filter matched: the only ones classified. */
	coverage: z.object({
		/** Postings an enabled filter matched. */
		postings: z.number().int().nonnegative(),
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
 * One Temporal Schedule the app keeps: a filter's `schedule`, a feed
 * plugin's sync interval (`FEED_SYNC_INTERVAL_HOURS`), or the daily retention
 * sweep (`exporter-sweep`).
 */
export const Schedule = z.object({
	/** The Temporal Schedule ID, e.g. `exporter-filter-3`. */
	id: z.string(),
	kind: z.enum(["filter", "feed", "sweep"]),
	/** Set for a filter schedule. */
	filterId: Id.nullable(),
	/** Set for a feed schedule. */
	plugin: z.string().nullable(),
	/** The cron expression, or `every 24h` for a feed interval or the daily retention sweep. */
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

// Retention ---------------------------------------------------------------

/** The days a raw row may go unseen before it expires. */
const TtlDays = z.number().int().min(1).max(365);

export const Retention = z.object({
	/** A raw row not seen for this many days expires, unless it is kept. */
	ttlDays: TtlDays,
});
export type Retention = z.infer<typeof Retention>;

export const RetentionUpdateInput = z.object({ ttlDays: TtlDays });
export type RetentionUpdateInput = z.input<typeof RetentionUpdateInput>;

export const RetentionSweepOutput = z.object({
	ttlDays: TtlDays,
	/** Rows expired by this sweep, over all sources. */
	total: z.number().int().nonnegative(),
	/** Rows expired per source (only sources that lost one). */
	bySource: z.array(
		z.object({ source: SourceName, expired: z.number().int().positive() }),
	),
});
export type RetentionSweepOutput = z.infer<typeof RetentionSweepOutput>;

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
	 * A run of this filter on this source returned as many records as its cap,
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

export const StatsByFilterOutput = z.object({
	filters: z.array(
		GroupCount.extend({
			id: Id,
			title: z.string(),
			/** Set for a source's accept-everything filter. */
			source: SourceName.nullable(),
		}),
	),
	/** Postings linked to at least one enabled filter. */
	matched: GroupCount,
});
export type StatsByFilterOutput = z.infer<typeof StatsByFilterOutput>;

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
