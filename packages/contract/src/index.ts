import { oc } from "@orpc/contract";
import * as z from "zod";
import type { OperationMeta } from "./effect.ts";
import {
	Budget,
	ById,
	ClassifierStatus,
	FeedSyncInput,
	FeedSyncOutput,
	NoOutput,
	PluginsListOutput,
	PostingsClassifyInput,
	PostingsClassifyOutput,
	PostingsGetOutput,
	PostingsListInput,
	PostingsListOutput,
	Run,
	RunsListInput,
	RunsListOutput,
	SchedulesListOutput,
	Search,
	SearchCreateInput,
	SearchesListOutput,
	SearchRunInput,
	SearchRunOutput,
	SearchUpdateInput,
	SqlQueryInput,
	SqlQueryOutput,
	StatsBySearchOutput,
	StatsPayByTitleInput,
	StatsPayByTitleOutput,
	StatsTopSkillsInput,
	StatsTopSkillsOutput,
} from "./schemas.ts";

export * from "./cron.ts";
export * from "./effect.ts";
export * from "./procedures.ts";
export * from "./schemas.ts";
export * from "./workflows.ts";

/**
 * Start every procedure from one of these three builders. The builder sets
 * the effect label, so a procedure cannot be declared without one.
 */
export const read = oc.$meta<OperationMeta>({ effect: "read" });
export const write = oc.$meta<OperationMeta>({ effect: "write" });
export const costly = oc.$meta<OperationMeta>({ effect: "costly" });

/**
 * The input of an operation that takes none. Every procedure declares an
 * input shape, because `@orpc/ai-sdk` refuses to make a chat tool from a
 * procedure without one, and MCP tools need an object shape too.
 */
export const NoInput = z.object({});

export const PingOutput = z.object({
	/** The fixed reply. */
	reply: z.string(),
	/** What produced the reply, e.g. the worker's task queue. */
	via: z.string(),
});
export type PingOutput = z.infer<typeof PingOutput>;

export const contract = {
	ping: read
		.route({
			method: "GET",
			path: "/ping",
			summary: "Check that the API can reach the worker",
		})
		.input(NoInput)
		.output(PingOutput),

	searches: {
		list: read
			.route({
				method: "GET",
				path: "/searches",
				summary: "List saved job searches",
			})
			.input(NoInput)
			.output(SearchesListOutput),
		get: read
			.route({
				method: "GET",
				path: "/searches/{id}",
				summary: "Get one saved job search by its ID",
			})
			.input(ById)
			.output(Search),
		create: write
			.route({
				method: "POST",
				path: "/searches",
				summary:
					"Save a new job search (title, optional identifier, location, remote, sources, schedule, max age, record cap); does not run it. A left-out identifier is filled from title and location",
			})
			.input(SearchCreateInput)
			.output(Search),
		update: write
			.route({
				method: "PATCH",
				path: "/searches/{id}",
				summary:
					"Change any fields of a saved job search, including its record cap; does not run it",
			})
			.input(SearchUpdateInput)
			.output(Search),
		// A person deletes searches: not a chat or MCP tool.
		delete: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "DELETE",
				path: "/searches/{id}",
				summary: "Delete a saved job search; its stored postings are kept",
			})
			.input(ById)
			.output(NoOutput),
		run: costly
			// The handler admits each run itself and records refusals.
			.meta({ effect: "costly", admits: "self" })
			.route({
				method: "POST",
				path: "/searches/{id}/run",
				summary:
					"Run a saved search now, one run per plugin; may bill provider records against the monthly ceiling; returns run IDs at once",
			})
			.input(SearchRunInput)
			.output(SearchRunOutput),
	},

	runs: {
		list: read
			.route({
				method: "GET",
				path: "/runs",
				summary:
					"List runs, newest first, optionally for one search or with one status",
			})
			.input(RunsListInput)
			.output(RunsListOutput),
		get: read
			.route({
				method: "GET",
				path: "/runs/{id}",
				summary:
					"Get one run by its ID, with its status, records billed and counts",
			})
			.input(ById)
			.output(Run),
		// A person decides a run is stuck: not a chat or MCP tool.
		abandon: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/runs/{id}/abandon",
				summary:
					"Mark a stuck running run unknown, so its search can run again; it keeps counting at its cap. A workflow that later finishes still records its real outcome",
			})
			.input(ById)
			.output(Run),
	},

	budget: {
		get: read
			.route({
				method: "GET",
				path: "/budget",
				summary:
					"Show the monthly record ceiling, records used and held this month, and whether paid runs are refused",
			})
			.input(NoInput)
			.output(Budget),
	},

	postings: {
		list: read
			.route({
				method: "GET",
				path: "/postings",
				summary:
					"List stored job postings without descriptions (postings.get returns one posting's description), one page at a time, each with the classifier's attributes. By default only postings matched by an enabled saved search (scope=searches); scope=all includes every stored posting (whole job boards). Filter by search, source, text, skill (a name stats.topSkills returns: the classifier's skills), workplace, posting date, openToBrazil (yes/no), remoteScope, hasPay, minPayUsd, and the classifier's brazil (yes/no/unverified/open), degree (strict/soft/none/unknown, or not-strict for no degree required), hiringModel, seniority, roleFamily, skills (comma-separated, all required), maxYears, nearBrazilTime, classifierState; sort by posted date or pay",
			})
			.input(PostingsListInput)
			.output(PostingsListOutput),
		get: read
			.route({
				method: "GET",
				path: "/postings/{id}",
				summary:
					"Get one job posting with its description (third-party text), the saved searches it matched and how (provider run or local title match), and the other postings of the same job",
			})
			.input(ById)
			.output(PostingsGetOutput),
		classify: write
			.route({
				method: "POST",
				path: "/postings/classify",
				summary:
					"Start the classifier sweep: classify postings an enabled saved search matched that are not classified yet (or all of them, with all=true) by rules, and by Jev for what the rules leave unknown when the worker has OPENROUTER_API_KEY; returns at once",
			})
			.input(PostingsClassifyInput)
			.output(PostingsClassifyOutput),
	},

	classifier: {
		status: read
			.route({
				method: "GET",
				path: "/classifier",
				summary:
					"The classifier's state over postings an enabled saved search matched (the only ones it classifies): coverage (classified, unclassified, stale, waiting for Jev), the sweep's progress from Temporal, every attribute's values with counts (and how many from Jev), Jev's answers and confidence, and per role family how many postings fit (Brazil not ruled out, no strict degree) with their median pay",
			})
			.input(NoInput)
			.output(ClassifierStatus),
	},

	stats: {
		bySearch: read
			.route({
				method: "GET",
				path: "/stats/by-search",
				summary:
					'Compare saved searches: jobs and postings per search and source ("at least" when a run hit its cap), and pay per currency with coverage; also totals over postings matched by an enabled search and over all stored postings',
			})
			.input(NoInput)
			.output(StatsBySearchOutput),
		payByTitle: read
			.route({
				method: "GET",
				path: "/stats/pay-by-title",
				summary:
					"Pay by normalised job title over postings matching the filters (same filters as postings.list, e.g. scope=searches by default, openToBrazil=yes, degree=not-strict): count, pay coverage, median and 75th percentile yearly USD",
			})
			.input(StatsPayByTitleInput)
			.output(StatsPayByTitleOutput),
		topSkills: read
			.route({
				method: "GET",
				path: "/stats/top-skills",
				summary:
					"Most mentioned skills and tools in postings matching the filters (same filters as postings.list, scope=searches by default), from the classifier's skills (names usable in the skill and skills filters), with the share of postings and median yearly USD of each, and how many matching postings are not classified yet",
			})
			.input(StatsTopSkillsInput)
			.output(StatsTopSkillsOutput),
	},

	sql: {
		query: read
			.route({
				method: "POST",
				path: "/sql",
				summary:
					"Last resort, after postings.list and the stats tools: run one read-only SELECT over the jobs database (tables postings, jobs, searches, search_postings, runs, plugins, posting_origins, posting_classifications; no descriptions or payloads). Select only the columns you need (not *) and add a LIMIT; 5-second limit, at most 1,000 rows, result cut to about 40,000 characters",
			})
			.input(SqlQueryInput)
			.output(SqlQueryOutput),
	},

	plugins: {
		list: read
			.route({
				method: "GET",
				path: "/plugins",
				summary:
					"List source plugins with their kind, last success, last error and load error",
			})
			.input(NoInput)
			.output(PluginsListOutput),
	},

	feeds: {
		// Free public feeds: costly (it fetches), but billed by no one per record.
		sync: costly
			.meta({ effect: "costly", billsRecords: false })
			.route({
				method: "POST",
				path: "/feeds/{plugin}/sync",
				summary:
					"Sync one job-board feed plugin now, since its last successful sync; links new postings to every enabled search; returns the run ID at once",
			})
			.input(FeedSyncInput)
			.output(FeedSyncOutput),
	},

	schedules: {
		list: read
			.route({
				method: "GET",
				path: "/schedules",
				summary:
					"List the Temporal Schedules the app keeps (search schedules and feed syncs) with when each fires next",
			})
			.input(NoInput)
			.output(SchedulesListOutput),
	},
};

export type Contract = typeof contract;
