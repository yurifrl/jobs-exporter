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
import { COVER_LETTER_LIMIT } from "./coverLetter.ts";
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
	/**
	 * The most provider records paid sources may bill in a calendar month,
	 * a setting stored in the database; null means no monthly limit.
	 */
	ceiling: z.number().int().nonnegative().nullable(),
	/** Records billed by runs finished this month, plus the cap of every `unknown` run. */
	recordsUsed: z.number().int().nonnegative(),
	/** The caps held by unfinished runs. */
	recordsHeld: z.number().int().nonnegative(),
	/** Whether paid runs are being refused now. */
	refusingPaidRuns: z.boolean(),
});
export type Budget = z.infer<typeof Budget>;

export const BudgetUpdateInput = z.object({
	/** A whole number of 0 or more (at most what the database stores); null removes the monthly limit. */
	ceiling: z.number().int().nonnegative().max(2_147_483_647).nullable(),
});
export type BudgetUpdateInput = z.input<typeof BudgetUpdateInput>;

// Postings ---------------------------------------------------------------

/**
 * What the classifier read from a posting (D70, proposed): rules first, then
 * Jev for what they left unknown. Each value has the sentence it came from
 * in `evidence` and its producer in `classifiedBy`.
 */
export const PostingClassification = z.object({
	workplace: z.enum(WORKPLACES),
	remoteScope: z.enum(REMOTE_SCOPES),
	/** Whether the user, in Brazil, can be hired, by the skill's lenient rule. */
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

/** An address to look up among the stored postings. */
export const PostingsFindByUrlInput = z.object({
	url: z.string().trim().min(1).max(2048),
});
export type PostingsFindByUrlInput = z.input<typeof PostingsFindByUrlInput>;

/** A stored posting found by its address, matched by a filter or not. */
export const PostingMatch = z.object({
	id: Id,
	source: z.string(),
	title: z.string(),
	company: z.string(),
	url: z.string(),
	applyUrl: z.string().nullable(),
	/** `ats` when the address names the same Greenhouse, Lever or Ashby job; `url` for the same page address. */
	matchedBy: z.enum(["ats", "url"]),
	/** Whether an enabled filter matches it (it is in postings.list). */
	matchesFilter: z.boolean(),
	/** True when it expired: its description is gone. */
	expired: z.boolean(),
	/** The submissions that already point at it. */
	submissionIds: z.array(Id),
});
export type PostingMatch = z.infer<typeof PostingMatch>;

export const PostingsFindByUrlOutput = z.object({
	postings: z.array(PostingMatch),
});
export type PostingsFindByUrlOutput = z.infer<typeof PostingsFindByUrlOutput>;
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
	/** Per role family: how many fit the user (Brazil not ruled out, no strict degree) and their pay. */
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
 * plugin's sync interval (`FEED_SYNC_INTERVAL_HOURS`), the daily retention
 * sweep (`exporter-sweep`), or an agent file's `schedule` (sandbox chats,
 * S75).
 */
export const Schedule = z.object({
	/** The Temporal Schedule ID, e.g. `exporter-filter-3`. */
	id: z.string(),
	kind: z.enum(["filter", "feed", "sweep", "agent"]),
	/** Set for a filter schedule. */
	filterId: Id.nullable(),
	/** Set for a feed schedule. */
	plugin: z.string().nullable(),
	/** Set for an agent schedule: the agent file's name. */
	agent: z.string().nullable(),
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

/**
 * Where applying through the app stands: `awaiting_approval` is an AI asking
 * the user to review, `in_progress` an attempt running (SM4, submitting half).
 */
export const APPLY_ACTIONS = [
	"not_started",
	"awaiting_approval",
	"in_progress",
	"submitted",
	"failed",
] as const;
export type ApplyAction = (typeof APPLY_ACTIONS)[number];

/** Who wrote a value, or set a stage. */
export const ORIGINS = ["user", "ai"] as const;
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
	/** file: the file's name, and where it is on the user's machine. */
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
	/** Replace a value the user typed. Without it that value is skipped. */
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

/** A value `submissions.setFields` left alone because the user typed it. */
export const Skipped = z.object({
	id: Id,
	label: z.string(),
	reason: z.string(),
});
export type Skipped = z.infer<typeof Skipped>;

export const CompanySummary = z.object({ id: Id, name: z.string() });
export type CompanySummary = z.infer<typeof CompanySummary>;

/**
 * A cover letter's text: 1 to `COVER_LETTER_LIMIT` characters, never only
 * whitespace (S62). The setter trims before storing.
 */
export const CoverLetterText = z
	.string()
	.max(COVER_LETTER_LIMIT)
	.refine(
		(text) => text.trim() !== "",
		"A cover letter cannot be empty or only whitespace",
	);
export type CoverLetterText = z.infer<typeof CoverLetterText>;

/** Whether the Submit button works for a submission now, and if not, why. */
export const CanSubmit = z.object({
	allowed: z.boolean(),
	reason: z.string().nullable(),
});
export type CanSubmit = z.infer<typeof CanSubmit>;

export const Submission = z.object({
	id: Id,
	postingId: Id.nullable(),
	companyId: Id.nullable(),
	title: z.string(),
	companyName: z.string(),
	formUrl: z.string().nullable(),
	applyAction: z.enum(APPLY_ACTIONS),
	/**
	 * SHA-256 of the form link, every field's ID, label, type and value, and the
	 * attached CV revision: what the user reviewed. `submissions.preview` and
	 * `submissions.submit` take it and refuse when the values have changed.
	 */
	fingerprint: z.string(),
	canSubmit: CanSubmit,
	cvText: z.string().nullable(),
	/** The frozen CV revision attached to the submission. */
	cvRevisionId: Id.nullable(),
	/** The name of the CV version that revision belongs to. */
	cvVersionName: z.string().nullable(),
	/** The ID of the live CV the attached snapshot came from; null when none, or when that CV was deleted. */
	cvVersionId: Id.nullable(),
	/** The letter sent with the application; null when there is none (S62). */
	coverLetter: z.string().nullable(),
	/** When the letter was last set; null exactly when `coverLetter` is. */
	coverLetterUpdatedAt: Timestamp.nullable(),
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

/**
 * What `submissions.create` and `submissions.update` return: the submission,
 * and whether this call linked the stored posting its form link names (a
 * single ATS job match, never a looser one).
 */
export const SubmissionLinked = Submission.extend({
	postingLinked: z.boolean(),
});
export type SubmissionLinked = z.infer<typeof SubmissionLinked>;

export const SubmissionUpdateInput = z.object({
	id: IdInput,
	title: NonBlank.optional(),
	companyName: NonBlank.optional(),
	/** Null clears it. */
	formUrl: HttpUrl.nullable().optional(),
	/** Null removes the link to the company record. */
	companyId: Id.nullable().optional(),
	/**
	 * The stored posting the submission is for, matched by a filter or not
	 * (postings.findByUrl finds it by the form link); null removes the link.
	 * An expired posting is refused.
	 */
	postingId: Id.nullable().optional(),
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
	/** The fields whose value was skipped because the user typed it. */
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
	/** The CV to attach (a snapshot of it is taken and kept); null detaches. */
	versionId: Id.nullable(),
});
export type AttachCvInput = z.input<typeof AttachCvInput>;

export const SetCoverLetterInput = z.object({
	id: IdInput,
	text: CoverLetterText,
});
export type SetCoverLetterInput = z.input<typeof SetCoverLetterInput>;

/**
 * The editor's text, saved or not, and the submission it belongs to. A draft
 * may be empty: the preview prints what has been typed so far.
 */
export const CoverLetterHtmlInput = z.object({
	id: IdInput,
	text: z.string().max(COVER_LETTER_LIMIT),
});
export type CoverLetterHtmlInput = z.input<typeof CoverLetterHtmlInput>;

export const CoverLetterHtmlOutput = z.object({
	/** One HTML document, ready to print as an A4 PDF. */
	html: z.string(),
});
export type CoverLetterHtmlOutput = z.infer<typeof CoverLetterHtmlOutput>;

/** A field the form behind a submission's link asks for, not yet added. */
export const FormReadField = z.object({
	label: z.string(),
	type: z.enum(FIELD_TYPES),
	required: z.boolean(),
	hint: z.string().nullable(),
	/** For choice and multi_choice; empty otherwise. */
	options: z.array(z.string()),
	/** A field with the same label (trimmed, lower case) is already on the submission. */
	exists: z.boolean(),
});
export type FormReadField = z.infer<typeof FormReadField>;

export const FormReadInput = z.object({
	id: IdInput,
	/** The page to read. Default: the submission's form link. */
	url: HttpUrl.optional(),
});
export type FormReadInput = z.input<typeof FormReadInput>;

export const FormReadOutput = z.object({
	/** The page that was read. */
	url: z.string(),
	/** `greenhouse` asks Greenhouse, `html` loads the page in Firecrawl Local, `linkedin` never fetches. */
	reader: z.enum(["greenhouse", "html", "linkedin"]),
	mode: z.enum(["api", "browser", "link_only"]),
	fields: z.array(FormReadField),
	/** Why there are no fields, or what was skipped. */
	note: z.string().nullable(),
});
export type FormReadOutput = z.infer<typeof FormReadOutput>;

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
	/** The message the user may send themself; the app never sends it. */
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
// The user's personal data and the answer bank. The field types and origins are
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
	/** Replace an entry the user reviewed. Without it that entry is skipped. */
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
// The library of CV items, CVs that pick from it, snapshots of what was sent,
// and the renders. See docs/designs/submission-manager-sm8.md.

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
export const CV_TEMPLATES = ["site", "classic"] as const;
export type CvTemplate = (typeof CV_TEMPLATES)[number];

/** The most items one `cv.setItems` call takes. */
export const MAX_CV_ITEMS_PER_CALL = 200;

/**
 * The readable id of a CV item, such as `tech-lead-sre-team`: lower case
 * letters, digits and single hyphens, 3 to 60 characters, at least one
 * letter. The `@exporter/cv` package repeats the rule.
 */
const CvSlug = z
	.string()
	.min(3)
	.max(60)
	.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
		message:
			"an id is lower case letters, digits and single hyphens, 3 to 60 characters",
	})
	.refine((value) => /[a-z]/.test(value), {
		message: "an id needs at least one letter",
	});

/**
 * A CV item named in an input: its number, or its readable id. A number as
 * text (a path or a flag) is the number.
 */
const CvRef = z.union([IdInput, CvSlug]).meta({
	description: "The number, or the readable id such as tech-lead-sre-team",
});

/** Who wrote a CV item or a CV: the user (the page, the CLI), or Claude (chat, MCP, agents). */
export const CV_AUTHORS = ["user", "claude"] as const;
export type CvAuthor = (typeof CV_AUTHORS)[number];

/** Claude's change to a pick that the user has not settled. */
export const CV_PENDING = ["added", "removed"] as const;
export type CvPending = (typeof CV_PENDING)[number];

/** The CVs that pick an item. */
const CvUsedIn = z.array(z.object({ id: Id, name: z.string() }));

/** Free labels on an item. */
const CvTags = z.array(z.string());

export const CvItem = z.object({
	id: Id,
	/** The readable id, such as `tech-lead-sre-team`; it can be used in place of the number. */
	slug: z.string(),
	kind: z.enum(CV_KINDS),
	/** The experience or project of a bullet. */
	parentId: Id.nullable(),
	/** For a header, the line (name, role, location, phone, email, linkedin, github, languages). */
	title: z.string().nullable(),
	text: z.string().nullable(),
	link: z.string().nullable(),
	period: z.string().nullable(),
	/** 1 to 10, for a skill. */
	weight: z.number().int().nullable(),
	position: z.number().int(),
	note: z.string().nullable(),
	/** Who last wrote the content; stays claude until the user edits it or marks it read. */
	contentBy: z.enum(CV_AUTHORS),
	/** The CVs that pick it. */
	usedIn: CvUsedIn,
	/** The item's free tags. */
	tags: CvTags,
	createdAt: Timestamp,
	updatedAt: Timestamp,
});
export type CvItem = z.infer<typeof CvItem>;

/** One item of `cv.setItems`. Unknown keys are refused. */
export const CvItemInput = z.strictObject({
	/** The item to change, by number or readable id; without it one is created. */
	id: CvRef.optional(),
	/**
	 * The readable id: given on a new item, or to rename one. A new item
	 * without one gets an id made from its title or text. A taken id is a
	 * conflict.
	 */
	slug: CvSlug.optional(),
	/** Required to create; never changes after. */
	kind: z.enum(CV_KINDS).optional(),
	/** The experience or project a bullet belongs to, by number or readable id. */
	parentId: CvRef.nullable().optional(),
	title: z.string().nullable().optional(),
	text: z.string().nullable().optional(),
	link: z.string().nullable().optional(),
	period: z.string().nullable().optional(),
	/** 1 to 10; a skill needs one. */
	weight: z.number().int().nullable().optional(),
	/** 0 or more; left out on a new item means last among its siblings. */
	position: z.number().int().min(0).optional(),
	note: z.string().nullable().optional(),
	/**
	 * The item's free tags, replacing its list (up to 10; each is trimmed,
	 * lower-cased, spaces become hyphens; lower case letters, digits and single
	 * hyphens, 1 to 24 characters). Either caller may set them.
	 */
	tags: z.array(z.string()).max(10).optional(),
	/**
	 * `true` on an existing item: the user has read its text, so the content is
	 * theirs from now on. Refused for chat, MCP and agents.
	 */
	reviewed: z.boolean().optional(),
});
export type CvItemInput = z.input<typeof CvItemInput>;

export const CvListItemsInput = z.object({
	kind: z.enum(CV_KINDS).optional(),
	/** Only the items this CV does not pick. */
	notInVersionId: IdInput.optional(),
	/** Only the items with this tag, stored or computed (`v2`). */
	tag: z.string().optional(),
});
export type CvListItemsInput = z.input<typeof CvListItemsInput>;

export const CvTagsOutput = z.object({
	/** Each tag in use, stored or computed, most used first. */
	tags: z.array(z.object({ tag: z.string(), count: z.number().int() })),
});
export type CvTagsOutput = z.infer<typeof CvTagsOutput>;

export const CvItemsOutput = z.object({ items: z.array(CvItem) });
export type CvItemsOutput = z.infer<typeof CvItemsOutput>;

export const CvSetItemsInput = z.object({
	items: z.array(CvItemInput).min(1).max(MAX_CV_ITEMS_PER_CALL).meta({
		flag: "json",
		description:
			'The items, as a JSON list: [{"id":"skill-go","weight":8},{"kind":"skill","title":"Rust","weight":4}]',
	}),
});
export type CvSetItemsInput = z.input<typeof CvSetItemsInput>;

/** Duplicate an item: the copy sits directly above the original. */
export const CvDuplicateItemInput = z.object({
	/** The item to copy, by number or readable id. */
	id: CvRef,
	/** Also pick the copy in this CV, directly above the original, when that CV picks the original. */
	inVersionId: IdInput.optional(),
	/** For an AI's pick: one line on why. */
	reason: z.string().max(500).optional(),
});
export type CvDuplicateItemInput = z.input<typeof CvDuplicateItemInput>;

/** An item a CV picks, in CV order, with the pick's mark. */
export const CvVersionItem = z.object({
	/** The library item's number (in a snapshot: the snapshot row's). */
	id: Id,
	slug: z.string(),
	kind: z.enum(CV_KINDS),
	/** The experience or project of a bullet, same numbering as `id`. */
	parentId: Id.nullable(),
	/** Order among the picks with the same kind and parent. */
	position: z.number().int(),
	title: z.string().nullable(),
	text: z.string().nullable(),
	link: z.string().nullable(),
	period: z.string().nullable(),
	weight: z.number().int().nullable(),
	/** The CVs that pick the item. */
	usedIn: CvUsedIn,
	/** The item's free tags; none in a snapshot. */
	tags: CvTags,
	/** Who last wrote the content; null in a snapshot. */
	contentBy: z.enum(CV_AUTHORS).nullable(),
	/** `added` or `removed`: Claude's change that the user has not settled. */
	pending: z.enum(CV_PENDING).nullable(),
	/** Claude's one line on why. */
	reason: z.string().nullable(),
	note: z.string().nullable(),
});
export type CvVersionItem = z.infer<typeof CvVersionItem>;

export const CvVersion = z.object({
	id: Id,
	name: z.string(),
	/** The submission the CV was made for. */
	submissionId: Id.nullable(),
	/** What the posting asks for and the gaps, written by the agent. */
	brief: z.string().nullable(),
	/** The CV this one was forked from; null for none, or when that one was deleted. */
	fromVersionId: Id.nullable(),
	fromVersionName: z.string().nullable(),
	createdBy: z.enum(CV_AUTHORS),
	template: z.enum(CV_TEMPLATES),
	/** Claude changed the CV and the user has not approved it: it can be attached, but not sent (S67). */
	needsApproval: z.boolean(),
	/** How many picks carry a mark. */
	pending: z.number().int().nonnegative(),
	/** Set when `items` is a snapshot of the CV (what was sent), not the CV. */
	snapshot: z
		.object({
			/** The ID a submission's `cvRevisionId` refers to. */
			id: Id,
			number: z.number().int().min(1),
			frozenAt: Timestamp,
			note: z.string().nullable(),
		})
		.nullable(),
	skillsTitle: z.string(),
	/** Skills lighter than this are left out of the CV. */
	skillsMinWeight: z.number().int(),
	projectsTitle: z.string(),
	experienceTitle: z.string(),
	/** Where "Export to file" writes the CV's YAML (`cv.exportToFile`); null when none is saved. */
	exportPath: z.string().nullable(),
	createdAt: Timestamp,
	updatedAt: Timestamp,
	/** The picked items in CV order, a bullet after its parent. */
	items: z.array(CvVersionItem),
});
export type CvVersion = z.infer<typeof CvVersion>;

export const CvVersionSummary = z.object({
	id: Id,
	name: z.string(),
	fromVersionId: Id.nullable(),
	fromVersionName: z.string().nullable(),
	createdBy: z.enum(CV_AUTHORS),
	submissionId: Id.nullable(),
	template: z.enum(CV_TEMPLATES),
	needsApproval: z.boolean(),
	/** How many picks carry a mark. */
	pending: z.number().int().nonnegative(),
	/** The picked items, not counting those Claude proposes to remove. */
	itemCount: z.number().int().nonnegative(),
	/** When the newest snapshot of the CV was taken; null when none was. */
	sentAt: Timestamp.nullable(),
	updatedAt: Timestamp,
});
export type CvVersionSummary = z.infer<typeof CvVersionSummary>;

export const CvVersionsOutput = z.object({
	versions: z.array(CvVersionSummary),
});
export type CvVersionsOutput = z.infer<typeof CvVersionsOutput>;

export const CvVersionGetInput = z.object({
	id: IdInput,
	/** A snapshot number; left out means the CV itself. */
	snapshot: z.coerce.number().int().min(1).optional(),
});
export type CvVersionGetInput = z.input<typeof CvVersionGetInput>;

export const CvDuplicateItemOutput = z.object({
	item: CvItem,
	/** The CV after the copy was picked; null without inVersionId. */
	version: CvVersion.nullable(),
});
export type CvDuplicateItemOutput = z.infer<typeof CvDuplicateItemOutput>;

export const CvCreateVersionInput = z.object({
	/** Not used by another CV. */
	name: NonBlank,
	/** Fork: copy this CV's picks (marks included), template and section settings. */
	fromVersionId: Id.optional(),
	/** Library items to pick, in this order, by number or readable id. */
	itemIds: z.array(CvRef).max(1000).optional(),
	/** With itemIds: also pick the bullets of a picked experience or project (default yes). */
	withBullets: z.enum(["yes", "no"]).optional(),
	/** The submission the CV is for. */
	submissionId: Id.optional(),
	/** What the posting asks for and the gaps. */
	brief: z.string().optional(),
	/** For an AI's picks: one line on why. */
	reason: z.string().max(500).optional(),
});
export type CvCreateVersionInput = z.input<typeof CvCreateVersionInput>;

export const CvUpdateVersionInput = z.object({
	id: IdInput,
	name: NonBlank.optional(),
	/** Null clears the link. */
	submissionId: Id.nullable().optional(),
	/** What the posting asks for and the gaps; null clears it. */
	brief: z.string().nullable().optional(),
	template: z.enum(CV_TEMPLATES).optional(),
	skillsTitle: NonBlank.optional(),
	/** 1 to 10: lighter skills are left out of the CV. */
	skillsMinWeight: z.number().int().min(1).max(10).optional(),
	projectsTitle: NonBlank.optional(),
	experienceTitle: NonBlank.optional(),
});
export type CvUpdateVersionInput = z.input<typeof CvUpdateVersionInput>;

export const CvSetPicksInput = z.object({
	id: IdInput,
	add: z
		.array(
			z.strictObject({
				/** The library item to pick, by number or readable id. */
				item: CvRef,
				/** A sibling the item goes after; null makes it the first; left out: its natural place. */
				after: CvRef.nullable().optional(),
				/** For an experience or a project: also pick its bullets (default no). */
				withBullets: z.enum(["yes", "no"]).optional(),
			}),
		)
		.max(1000)
		.optional()
		.meta({
			flag: "json",
			description:
				'Items to pick, as a JSON list: [{"item":"skill-go"},{"item":"led-platform","after":"tech-lead","withBullets":"yes"}]',
		}),
	/** Items to unpick; an experience or a project takes its bullets with it. */
	remove: z.array(CvRef).max(1000).optional().meta({
		flag: "json",
		description: 'Items to unpick, as a JSON list: ["skill-perl"]',
	}),
	/** Picks to put in this order among their siblings. */
	order: z.array(CvRef).max(1000).optional().meta({
		flag: "json",
		description:
			'Picks in the order wanted, as a JSON list: ["skill-go","skill-rust"]',
	}),
	/** For an AI's changes: one line on why, kept on each mark. */
	reason: z.string().max(500).optional(),
});
export type CvSetPicksInput = z.input<typeof CvSetPicksInput>;

export const CvReviewInput = z
	.object({
		id: IdInput,
		/** One decision per pick that waits, by item number or readable id. */
		decisions: z
			.array(
				z.strictObject({
					item: CvRef,
					decision: z.enum(["accept", "reject"]),
				}),
			)
			.min(1)
			.max(MAX_CV_ITEMS_PER_CALL)
			.optional()
			.meta({
				flag: "json",
				description:
					'The decisions, as a JSON list: [{"item":"skill-go","decision":"accept"}]',
			}),
		/** Accept every mark, and approve the CV even when no mark is left. */
		all: z.enum(["accept"]).optional(),
	})
	.refine(
		(input) => (input.decisions === undefined) !== (input.all === undefined),
		{
			message: "give decisions or all, not both and not neither",
		},
	);
export type CvReviewInput = z.input<typeof CvReviewInput>;

/** The input of an operation on one CV item of the library, by number or readable id. */
export const CvItemRefInput = z.object({ id: CvRef });
export type CvItemRefInput = z.input<typeof CvItemRefInput>;

export const CvRenderInput = z.object({
	id: IdInput,
	/** A snapshot number of this CV; left out means the CV itself. */
	snapshot: z.coerce.number().int().min(1).optional(),
});
export type CvRenderInput = z.input<typeof CvRenderInput>;

export const CvExportYamlInput = CvRenderInput.extend({
	/**
	 * `yes` writes an `id` on each entry, so the file can be read back with the
	 * same ids, and what the site's template ignores: summaries after the first
	 * (`summaries`), highlights and notes. Not given or `no`: the file the site
	 * reads.
	 */
	withIds: z.enum(["yes", "no"]).optional(),
});
export type CvExportYamlInput = z.input<typeof CvExportYamlInput>;

export const CvExportToFileInput = z
	.object({
		id: IdInput,
		/**
		 * An absolute path ending in `.yml` or `.yaml`, in a folder that exists:
		 * saved on the CV, then written. Left out: the path saved on the CV. `null`
		 * clears the saved path and writes nothing.
		 */
		path: z.string().trim().min(1).max(4096).nullable().optional(),
		/**
		 * `no`: save `path` on the CV and write nothing, after the checks an
		 * export would run (path, folder, an existing file is a CV file this
		 * export can write onto, writable). Needs `path`. Not given or `yes`:
		 * export.
		 */
		write: z.enum(["yes", "no"]).optional(),
	})
	.refine((input) => input.write !== "no" || typeof input.path === "string", {
		message: "write no saves a path without exporting: give the path",
	});
export type CvExportToFileInput = z.input<typeof CvExportToFileInput>;

export const CvExportToFileOutput = z.object({
	/** The file written; null when the saved path was cleared. */
	path: z.string().nullable(),
	/** Whether the file's content changed: false when it already said the same. */
	changed: z.boolean(),
});
export type CvExportToFileOutput = z.infer<typeof CvExportToFileOutput>;

/** A CV, or a snapshot by its ID (it outlives its CV): exactly one of `id` and `snapshotId`. */
const CvRenderTarget = z.object({
	id: IdInput.optional(),
	/** A snapshot number of the CV `id`; left out means the CV itself. */
	snapshot: z.coerce.number().int().min(1).optional(),
	/** The ID of a snapshot (what a submission's `cvRevisionId` holds), instead of `id`. */
	snapshotId: IdInput.optional(),
});
const oneTarget = (input: { id?: unknown; snapshotId?: unknown }) =>
	(input.id === undefined) !== (input.snapshotId === undefined);
const oneTargetMessage = {
	message: "give id or snapshotId, not both and not neither",
};

export const CvHtmlInput = CvRenderTarget.extend({
	/** Left out: the CV's own template (a snapshot's own). */
	template: z.enum(CV_TEMPLATES).optional(),
}).refine(oneTarget, oneTargetMessage);
export type CvHtmlInput = z.input<typeof CvHtmlInput>;

export const CvTextInput = CvRenderTarget.refine(oneTarget, oneTargetMessage);
export type CvTextInput = z.input<typeof CvTextInput>;

export const CvText = z.object({ text: z.string() });
export type CvText = z.infer<typeof CvText>;

export const CV_IMPORT_TARGETS = ["newVersion", "version", "library"] as const;

export const CvImportInput = z.object({
	text: z.string(),
	/** The new CV's name; needed for target newVersion. */
	name: z.string().optional(),
	/**
	 * Where the file goes. `newVersion` (the default): a new CV picks every
	 * piece in the file's order. `version`: the pieces the CV lacks are picked
	 * into the CV `versionId`; nothing is unpicked. `library`: the pieces are
	 * added to the library only.
	 */
	target: z.enum(CV_IMPORT_TARGETS).optional(),
	/** The CV target `version` imports into. */
	versionId: IdInput.optional(),
	/** The file's name, named in the reason of what an AI proposes. */
	fileName: z.string().optional(),
});
export type CvImportInput = z.input<typeof CvImportInput>;

export const CvImportOutput = z.object({
	/** Library items the import created. */
	itemsCreated: z.number().int().nonnegative(),
	/** Library items the file's pieces matched, so none was created. */
	itemsReused: z.number().int().nonnegative(),
	/** Picks the CV got (all of them, for a new CV). */
	picksAdded: z.number().int().nonnegative(),
	/** Section settings the file set. */
	sectionTitlesSet: z.number().int().nonnegative(),
	/** Pieces skipped because their id names an item that says something else. */
	conflicts: z.array(z.object({ id: z.string(), reason: z.string() })),
	/** The CV the file went into; null for target library. */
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
	 * A Gmail search query instead of the one the app builds from the
	 * submission. `mail.search` is for the page and the CLI only.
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

/** `sending`: the send ended without a trusted answer; the user settles it with `mail.resolveDraft`. */
export const DRAFT_STATUSES = ["draft", "sending", "sent"] as const;

/** A message written in the app; it is in Gmail only after the user sends it. */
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
	/** An AI changing a draft the user wrote must send true. */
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

export const MailResolveDraftInput = z.object({
	/** The submission's ID. */
	id: IdInput,
	draftId: IdInput,
	/** What the user found in Gmail: the message went out (`sent`) or it did not (`draft`). */
	outcome: z.enum(["sent", "draft"]),
});
export type MailResolveDraftInput = z.input<typeof MailResolveDraftInput>;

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

// Agents (SM6) -----------------------------------------------------------

export const AGENT_INPUT_TYPES = ["text", "number", "yes_no"] as const;
export const AGENT_RUN_STATUSES = [
	"running",
	"done",
	"failed",
	"cancelled",
] as const;
export const AGENT_STEP_KINDS = ["model", "tool", "agent"] as const;

/** One input an agent file declares. */
export const AgentInput = z.object({
	name: z.string(),
	type: z.enum(AGENT_INPUT_TYPES),
	description: z.string(),
	required: z.boolean(),
});
export type AgentInput = z.infer<typeof AgentInput>;

/** An agent file without its instructions, for lists. */
export const AgentSummary = z.object({
	/** The file's name without `.yaml`. */
	name: z.string(),
	description: z.string(),
	inputs: z.array(AgentInput),
	/** The operations it may call, e.g. `submissions.get`. */
	tools: z.array(z.string()),
	/** The agents it may call. */
	agents: z.array(z.string()),
	/** `default` (the chat's model) or a model ID. */
	model: z.string(),
	maxSteps: z.number().int().positive(),
	/** The harness in a sandbox: `claude-code` or `omp` (ignored by the local runtime). */
	harness: z.enum(["claude-code", "omp"]),
	/** True: the harness's built-in tools (shell, files) in a sandbox. */
	shell: z.boolean(),
	/** The longest a turn may run in a sandbox, in minutes. */
	maxTurnMinutes: z.number().int().positive(),
	/**
	 * Starts a chat on a cron expression (in `APP_TIMEZONE`) with this
	 * message and these inputs, under the substrate runtime only; null: none.
	 */
	schedule: z
		.object({
			cron: z.string(),
			message: z.string(),
			inputs: z.array(z.object({ name: z.string(), value: z.string() })),
		})
		.nullable(),
	/** True: `POST /hooks/agents/<name>` starts a chat, under the substrate runtime only. */
	webhook: z.boolean(),
	/** False when the file does not validate; then `error` says why and it cannot run. */
	valid: z.boolean(),
	error: z.string().nullable(),
});
export type AgentSummary = z.infer<typeof AgentSummary>;

/** Everything in an agent file. */
export const AgentDefinition = AgentSummary.extend({
	instructions: z.string(),
});
export type AgentDefinition = z.infer<typeof AgentDefinition>;

/** Where agents run (S70): SM6's loop on the worker, or ax sandboxes. */
export const AGENTS_RUNTIMES = ["local", "substrate"] as const;

/** What the page says when sandbox chats are off (`agents.list` has no `substrate`). */
export const SUBSTRATE_OFF_MESSAGE =
	"Sandbox chats are off. Set AGENTS_ENABLED=1 and AGENTS_RUNTIME=substrate for the API, then restart with task dev.";

export const SUBSTRATE_STATES = [
	"off",
	"host_down",
	"unreachable",
	"ready",
] as const;

/** Whether sandbox chats can start now, with the page's sentence. */
export const SubstrateStatus = z.object({
	state: z.enum(SUBSTRATE_STATES),
	/** The sentence the page shows for the state. */
	message: z.string(),
	sandboxes: z.object({
		/** Chats holding a sandbox: starting, ready, working or pausing. */
		live: z.number().int().nonnegative(),
		/** `SUBSTRATE_MAX_SANDBOXES`. */
		max: z.number().int().positive(),
	}),
	/**
	 * Set while the state stays `ready` although the newest probe failed
	 * (`unreachable`): one passed a few minutes before, so the failure is
	 * taken for a slow tunnel, not an outage. `error` is the failure's
	 * sentence, `lastReadyAt` when a probe last passed.
	 */
	lastCheck: z
		.object({ error: z.string(), lastReadyAt: z.string() })
		.optional(),
});
export type SubstrateStatus = z.infer<typeof SubstrateStatus>;

export const AgentsListOutput = z.object({
	/** Whether `agents.run` works (`AGENTS_ENABLED`); the rest works either way. */
	enabled: z.boolean(),
	/** By name. */
	agents: z.array(AgentSummary),
	/**
	 * `AGENTS_RUNTIME`: where agents run (S70). Left out under `local`, the
	 * default, so the answer is what it was before sandbox chats; read its
	 * absence as `local` and the substrate as `off` (`SUBSTRATE_OFF_MESSAGE`).
	 */
	runtime: z.enum(AGENTS_RUNTIMES).optional(),
	/** Whether sandbox chats can start now; present under `substrate`. */
	substrate: SubstrateStatus.optional(),
});
export type AgentsListOutput = z.infer<typeof AgentsListOutput>;

export const AgentNameInput = z.object({
	/** The agent's name, as `agents.list` shows it. */
	name: NonBlank,
});
export type AgentNameInput = z.input<typeof AgentNameInput>;

/** One input of a run: its name in the file and its value as text. */
export const AgentRunInputPair = z.object({
	name: NonBlank,
	/** A number as its digits, a yes_no input as yes or no. */
	value: z.string(),
});
export type AgentRunInputPair = z.infer<typeof AgentRunInputPair>;

export const AgentRunInput = z.object({
	/** The agent's name. */
	name: NonBlank,
	inputs: z.array(AgentRunInputPair).max(30).default([]).meta({
		flag: "json",
		description:
			'The inputs, as a JSON list: [{"name":"submissionId","value":"12"}]',
	}),
});
export type AgentRunInput = z.input<typeof AgentRunInput>;

/** One step of a run, with short text summaries (at most 2,000 characters each). */
export const AgentRunStep = z.object({
	/** 1, 2, 3 ... in the order the steps happened. */
	number: z.number().int().positive(),
	kind: z.enum(AGENT_STEP_KINDS),
	/** The operation or agent called; null for a model step. */
	name: z.string().nullable(),
	/** The tool's input as text; empty for a model step. */
	request: z.string(),
	/** The model's text, the tool's outcome, or the error. */
	result: z.string(),
	ok: z.boolean(),
	/** The run of the agent called, for an `agent` step. */
	childRunId: Id.nullable(),
	createdAt: Timestamp,
});
export type AgentRunStep = z.infer<typeof AgentRunStep>;

export const AgentRun = z.object({
	id: Id,
	agent: z.string(),
	status: z.enum(AGENT_RUN_STATUSES),
	/** The model's last text; null while running. */
	answer: z.string().nullable(),
	error: z.string().nullable(),
	/** The run of the agent that called this one. */
	parentRunId: Id.nullable(),
	/** Set when an input is named `submissionId`. */
	submissionId: Id.nullable(),
	startedBy: z.enum(STARTED_BY),
	workflowId: z.string(),
	/** How many times the model was called. */
	stepCount: z.number().int().nonnegative(),
	inputTokens: z.number().int().nonnegative(),
	outputTokens: z.number().int().nonnegative(),
	startedAt: Timestamp,
	finishedAt: Timestamp.nullable(),
	inputs: z.array(AgentRunInputPair),
});
export type AgentRun = z.infer<typeof AgentRun>;

/** A run with its steps, oldest first. */
export const AgentRunDetail = AgentRun.extend({
	steps: z.array(AgentRunStep),
});
export type AgentRunDetail = z.infer<typeof AgentRunDetail>;

export const AgentListRunsInput = z.object({
	/** Only the runs of this agent. */
	agent: NonBlank.optional(),
	/** Only the runs for this submission. */
	submissionId: IdInput.optional(),
	/** 1 to 200, 50 when not given. */
	limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AgentListRunsInput = z.input<typeof AgentListRunsInput>;

export const AgentListRunsOutput = z.object({
	/** Newest first. */
	runs: z.array(AgentRun),
});
export type AgentListRunsOutput = z.infer<typeof AgentListRunsOutput>;

// Sandbox chats (docs/designs/substrate-agents.md) ------------------------
// The lists match `@exporter/agents/chat-rules`; the contract imports no
// feature package.

export const AGENT_HARNESSES = ["claude-code", "omp"] as const;
export const AGENT_CHAT_STATES = [
	"starting",
	"ready",
	"working",
	"pausing",
	"paused",
	"failed",
	"deleting",
	"deleted",
	"ended",
] as const;
export const AGENT_CHAT_DESIRED = ["run", "paused", "deleted"] as const;
export const AGENT_CHAT_MESSAGE_STATES = [
	"queued",
	"running",
	"done",
	"failed",
	"stopped",
] as const;
export const AGENT_CHAT_PART_KINDS = ["thinking", "text", "tool"] as const;
/** Who started a chat or sent a message: the callers, or a webhook. */
export const AGENT_CHAT_STARTERS = [...STARTED_BY, "webhook"] as const;

export const AgentChat = z.object({
	id: Id,
	title: z.string(),
	/** The agent file; null for a blank chat. */
	agent: z.string().nullable(),
	harness: z.enum(AGENT_HARNESSES),
	model: z.string(),
	/** True: the harness's built-in tools (shell, files). */
	shell: z.boolean(),
	maxTurnMinutes: z.number().int().positive(),
	parentChatId: Id.nullable(),
	rootChatId: Id.nullable(),
	/** 1 for a chat the user started. */
	level: z.number().int().positive(),
	state: z.enum(AGENT_CHAT_STATES),
	desired: z.enum(AGENT_CHAT_DESIRED),
	pauseReason: z.enum(["owner", "idle"]).nullable(),
	error: z.string().nullable(),
	/** The ax task; null until the sandbox is first brought up. */
	taskName: z.string().nullable(),
	workflowId: z.string(),
	submissionId: Id.nullable(),
	startedBy: z.enum(AGENT_CHAT_STARTERS),
	/** Messages waiting in its queue. */
	queued: z.number().int().nonnegative(),
	inputTokens: z.number().int().nonnegative(),
	outputTokens: z.number().int().nonnegative(),
	createdAt: Timestamp,
	lastActivityAt: Timestamp,
	/** Its place in the change feed. */
	seq: z.number().int().nonnegative(),
});
export type AgentChat = z.infer<typeof AgentChat>;

/** One piece of a reply: thinking, text, or a tool call and its result. */
export const AgentChatPart = z.object({
	/** The turn attempt it belongs to; earlier attempts are kept. */
	attempt: z.number().int().positive(),
	position: z.number().int().nonnegative(),
	kind: z.enum(AGENT_CHAT_PART_KINDS),
	toolCallId: z.string().nullable(),
	toolName: z.string().nullable(),
	/** The thinking or text, or the tool's input. */
	input: z.string(),
	/** The tool's result; null until there is one. */
	output: z.string().nullable(),
	isError: z.boolean(),
	/** Its place in the change feed. */
	seq: z.number().int().nonnegative(),
});
export type AgentChatPart = z.infer<typeof AgentChatPart>;

export const AgentChatMessage = z.object({
	id: Id,
	chatId: Id,
	position: z.number().int().positive(),
	text: z.string(),
	sentBy: z.enum(AGENT_CHAT_STARTERS),
	/** The chat whose agent sent it. */
	fromChatId: Id.nullable(),
	state: z.enum(AGENT_CHAT_MESSAGE_STATES),
	attempts: z.number().int().nonnegative(),
	/** A short line while it runs, such as "running Bash". */
	activity: z.string().nullable(),
	error: z.string().nullable(),
	inputTokens: z.number().int().nonnegative(),
	outputTokens: z.number().int().nonnegative(),
	queuedAt: Timestamp,
	startedAt: Timestamp.nullable(),
	finishedAt: Timestamp.nullable(),
	/** Every attempt's parts, by attempt and position. */
	parts: z.array(AgentChatPart),
	/** Its place in the change feed. */
	seq: z.number().int().nonnegative(),
});
export type AgentChatMessage = z.infer<typeof AgentChatMessage>;

export const AGENT_CHAT_REQUEST_KINDS = [
	"call",
	"agents_start",
	"agents_send",
	"agents_status",
	"agents_wait",
	"agents_list",
] as const;

/**
 * What a sandboxed agent asked the app (S73), as the host recorded it: an
 * operation call, or a subagent tool. The host's record of what an agent
 * actually ran in the app.
 */
export const AgentChatRequest = z.object({
	/** Made in the sandbox; unique within the chat. */
	requestId: z.string(),
	kind: z.enum(AGENT_CHAT_REQUEST_KINDS),
	/** The tool asked for, for a `call` (e.g. `submissions_get`). */
	name: z.string().nullable(),
	/** Its input as JSON, at most 2,000 characters. */
	request: z.string(),
	state: z.enum(["handling", "answered"]),
	/** Null until answered. */
	ok: z.boolean().nullable(),
	answer: z.string().nullable(),
	createdAt: Timestamp,
	answeredAt: Timestamp.nullable(),
	/** Its place in the change feed. */
	seq: z.number().int().nonnegative(),
});
export type AgentChatRequest = z.infer<typeof AgentChatRequest>;

/**
 * One event of the page's stream, `GET /agents/stream?chat=<id>&after=<seq>`
 * (apps/api/src/agentStream.ts; not an operation). The SSE event name is
 * `kind`. Each carries a row as it is now; the page keeps a row's newest
 * `seq`. A message comes without its parts: they come as `part` events.
 */
export type AgentChatEvent =
	| { kind: "chat"; chat: AgentChat }
	| { kind: "message"; message: AgentChatMessage }
	| { kind: "part"; chatId: number; messageId: number; part: AgentChatPart }
	| { kind: "request"; chatId: number; request: AgentChatRequest };

/** The path of the page's stream of chat changes. */
export const AGENT_STREAM_PATH = "/agents/stream";

/** A chat with its transcript and the chats it started. */
export const AgentChatDetail = AgentChat.extend({
	messages: z.array(AgentChatMessage),
	/** What its agent asked the app, oldest first. */
	requests: z.array(AgentChatRequest),
	children: z.array(AgentChat),
	/** The change feed's end when this was read: stream from here. */
	cursor: z.number().int().nonnegative(),
});
export type AgentChatDetail = z.infer<typeof AgentChatDetail>;

export const AgentChatCreateInput = z.object({
	/** The agent file to run; left out for a blank chat (page and CLI only). */
	agent: NonBlank.optional(),
	/** A blank chat's harness; `claude-code` when not given. */
	harness: z.enum(AGENT_HARNESSES).optional(),
	/** At most 120 characters; the first line of `text` when not given. */
	title: z.string().trim().min(1).max(120).optional(),
	/** The first message. */
	text: z.string().trim().min(1).max(100_000).optional(),
	inputs: z.array(AgentRunInputPair).max(30).optional().meta({
		flag: "json",
		description:
			'The agent file\'s inputs, as a JSON list: [{"name":"submissionId","value":"12"}]',
	}),
});
export type AgentChatCreateInput = z.input<typeof AgentChatCreateInput>;

export const AgentChatSendInput = z.object({
	id: IdInput,
	/** 1 to 100,000 characters. */
	text: z.string().trim().min(1).max(100_000),
});
export type AgentChatSendInput = z.input<typeof AgentChatSendInput>;

export const AgentChatRetryInput = z.object({
	id: IdInput,
	/** A failed or stopped message of this chat. */
	messageId: IdInput,
});
export type AgentChatRetryInput = z.input<typeof AgentChatRetryInput>;

export const AgentChatListInput = z.object({
	agent: NonBlank.optional(),
	submissionId: IdInput.optional(),
	/** Only chats in this state; deleted chats are listed only when asked for. */
	state: z.enum(AGENT_CHAT_STATES).optional(),
	/** 1 to 200, 100 when not given. */
	limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type AgentChatListInput = z.input<typeof AgentChatListInput>;

export const AgentChatListOutput = z.object({
	/** Newest first. */
	chats: z.array(AgentChat),
	/** The change feed's end when this was read. */
	cursor: z.number().int().nonnegative(),
});
export type AgentChatListOutput = z.infer<typeof AgentChatListOutput>;

export const AgentChatDeleteOutput = z.object({
	/** The chats asked to delete: this one and every chat under it. */
	deleted: z.array(Id),
});
export type AgentChatDeleteOutput = z.infer<typeof AgentChatDeleteOutput>;

// Applying through the app (SM4, the submitting half) --------------------

/** What an attempt does: fill and stop, or fill and press submit. */
export const ATTEMPT_KINDS = ["preview", "submit"] as const;
/** The browser driver an attempt used. */
export const ATTEMPT_DRIVERS = ["playwright", "firecrawl"] as const;
/** How an attempt ended; null while it runs. */
export const ATTEMPT_OUTCOMES = ["submitted", "previewed", "failed"] as const;

/** One preview or submit: what happened, with the evidence kept. */
export const SubmissionAttempt = z.object({
	id: Id,
	submissionId: Id,
	kind: z.enum(ATTEMPT_KINDS),
	driver: z.enum(ATTEMPT_DRIVERS),
	/** Null while it runs. */
	outcome: z.enum(ATTEMPT_OUTCOMES).nullable(),
	/** Why it failed, or what was left out of the form. */
	reason: z.string().nullable(),
	finalUrl: z.string().nullable(),
	/** The page's text after the run, at most 20,000 characters. */
	pageText: z.string().nullable(),
	/** Whether a screenshot is kept: `submissions.attemptImage` returns it. */
	hasBefore: z.boolean(),
	hasAfter: z.boolean(),
	fingerprint: z.string(),
	workflowId: z.string(),
	startedAt: Timestamp,
	finishedAt: Timestamp.nullable(),
});
export type SubmissionAttempt = z.infer<typeof SubmissionAttempt>;

export const ApprovalOutput = z.object({
	submission: Submission,
	/** The page's approval screen for this submission: give it to the user. */
	link: z.string(),
});
export type ApprovalOutput = z.infer<typeof ApprovalOutput>;

/** What `submissions.preview` and `submissions.submit` take. */
export const SubmitInput = z.object({
	id: IdInput,
	/** `fingerprint` of the submission as the user saw it. */
	fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SubmitInput = z.input<typeof SubmitInput>;

export const AttemptsOutput = z.object({
	/** The newest first. */
	attempts: z.array(SubmissionAttempt),
});
export type AttemptsOutput = z.infer<typeof AttemptsOutput>;

export const AttemptImageInput = z.object({
	id: IdInput,
	attemptId: IdInput,
	which: z.enum(["before", "after"]),
});
export type AttemptImageInput = z.input<typeof AttemptImageInput>;

export const AttemptImageOutput = z.object({
	mime: z.literal("image/png"),
	base64: z.string(),
});
export type AttemptImageOutput = z.infer<typeof AttemptImageOutput>;
