import { oc } from "@orpc/contract";
import * as z from "zod";
import type { OperationMeta } from "./effect.ts";
import {
	AddStageInput,
	Budget,
	BudgetUpdateInput,
	ById,
	ClassifierStatus,
	CompaniesListInput,
	CompaniesListOutput,
	Company,
	CompanyCreateInput,
	CompanyDetail,
	CompanyUpdateInput,
	DeleteFieldInput,
	DeleteStageInput,
	FeedSyncInput,
	FeedSyncOutput,
	Filter,
	FilterCreateInput,
	FilterRemovePostingsOutput,
	FilterRunInput,
	FilterRunOutput,
	FiltersListOutput,
	FilterUpdateInput,
	NoOutput,
	Person,
	PersonCreateInput,
	PersonRefInput,
	PersonUpdateInput,
	PluginsListOutput,
	PostingKeepInput,
	PostingKeepOutput,
	PostingsClassifyInput,
	PostingsClassifyOutput,
	PostingsGetOutput,
	PostingsListInput,
	PostingsListOutput,
	Retention,
	RetentionSweepOutput,
	RetentionUpdateInput,
	Run,
	RunsListInput,
	RunsListOutput,
	SchedulesListOutput,
	SetFieldsInput,
	SetFieldsOutput,
	Source,
	SourcePutSetsInput,
	SourcesListOutput,
	SourceUpdateInput,
	SqlQueryInput,
	SqlQueryOutput,
	StatsByFilterOutput,
	StatsPayByTitleInput,
	StatsPayByTitleOutput,
	StatsTopSkillsInput,
	StatsTopSkillsOutput,
	Submission,
	SubmissionCreateInput,
	SubmissionsListInput,
	SubmissionsListOutput,
	SubmissionText,
	SubmissionUpdateInput,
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

	filters: {
		list: read
			.route({
				method: "GET",
				path: "/filters",
				summary: "List filters",
			})
			.input(NoInput)
			.output(FiltersListOutput),
		get: read
			.route({
				method: "GET",
				path: "/filters/{id}",
				summary: "Get one filter by its ID",
			})
			.input(ById)
			.output(Filter),
		create: write
			.route({
				method: "POST",
				path: "/filters",
				summary:
					"Save a new global filter (title, workplace remote or any, schedule, max age in days, cap); it applies to every source that is on; does not run it",
			})
			.input(FilterCreateInput)
			.output(Filter),
		update: write
			.route({
				method: "PATCH",
				path: "/filters/{id}",
				summary:
					"Change any fields of a filter, including its cap and whether it is enabled; does not run it",
			})
			.input(FilterUpdateInput)
			.output(Filter),
		// A person deletes filters: not a chat or MCP tool.
		delete: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "DELETE",
				path: "/filters/{id}",
				summary: "Delete a filter; its stored postings are kept",
			})
			.input(ById)
			.output(NoOutput),
		// A person removes postings: not a chat or MCP tool.
		removePostings: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/filters/{id}/remove-postings",
				summary:
					"Remove every posting the filter matched, and keep them removed: later runs and feed syncs do not link them to this filter again; returns how many",
			})
			.input(ById)
			.output(FilterRemovePostingsOutput),
		run: costly
			// The handler admits each run itself and records refusals.
			.meta({ effect: "costly", admits: "self" })
			.route({
				method: "POST",
				path: "/filters/{id}/run",
				summary:
					"Run a filter now on every source that is on: a search source (LinkedIn, Wellfound) gets one run per custom set, billing provider records against the monthly ceiling (see budget.get); a feed source only matches stored postings; returns run IDs at once",
			})
			.input(FilterRunInput)
			.output(FilterRunOutput),
	},

	runs: {
		list: read
			.route({
				method: "GET",
				path: "/runs",
				summary:
					"List runs, newest first, optionally for one filter or with one status",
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
					"Mark a stuck running run unknown, so its filter can run again; it keeps counting at its cap. A workflow that later finishes still records its real outcome",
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
					"Show the monthly record ceiling (a setting stored in the database; none means no limit), records used and held this month, and whether paid runs are refused",
			})
			.input(NoInput)
			.output(Budget),
		// A person decides how much may be spent: not a chat, MCP or schedule tool.
		update: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "PUT",
				path: "/budget",
				summary:
					"Set the monthly record ceiling (a whole number of 0 or more) or remove the limit with null. Takes effect at the next run; returns what budget.get returns",
			})
			.input(BudgetUpdateInput)
			.output(Budget),
	},

	postings: {
		list: read
			.route({
				method: "GET",
				path: "/postings",
				summary:
					"List stored job postings without descriptions (postings.get returns one posting's description), one page at a time, each with the classifier's attributes. Only postings matched by an enabled filter. Filter by filterId, source, text, skill (a name stats.topSkills returns: the classifier's skills), workplace, posting date, openToBrazil (yes/no), remoteScope, hasPay, minPayUsd, and the classifier's brazil (yes/no/unverified/open), degree (strict/soft/none/unknown, or not-strict for no degree required), hiringModel, seniority, roleFamily, skills (comma-separated, all required), maxYears, nearBrazilTime, classifierState; sort by posted date or pay",
			})
			.input(PostingsListInput)
			.output(PostingsListOutput),
		get: read
			.route({
				method: "GET",
				path: "/postings/{id}",
				summary:
					"Get one job posting with its description (third-party text), the filters it matched and how (provider run or local title match, and whether the match is loose), and the other postings of the same job",
			})
			.input(ById)
			.output(PostingsGetOutput),
		keep: write
			.route({
				method: "PUT",
				path: "/postings/{id}/keep",
				summary:
					"Keep a posting for good (keep=true) or let it expire like the others (keep=false): a kept posting is never expired by the retention sweep, however long since its source listed it. The posting must be in postings.list",
			})
			.input(PostingKeepInput)
			.output(PostingKeepOutput),
		classify: write
			.route({
				method: "POST",
				path: "/postings/classify",
				summary:
					"Start the classifier sweep: classify postings an enabled filter matched that are not classified yet (or all of them, with all=true) by rules, and by Jev for what the rules leave unknown when the worker has OPENROUTER_API_KEY; returns at once",
			})
			.input(PostingsClassifyInput)
			.output(PostingsClassifyOutput),
	},

	retention: {
		get: read
			.route({
				method: "GET",
				path: "/retention",
				summary:
					"The retention setting: how many days a stored posting may go unseen by its source before it expires (default 7)",
			})
			.input(NoInput)
			.output(Retention),
		// A person decides how long data is kept: not a chat or MCP tool.
		update: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "PUT",
				path: "/retention",
				summary:
					"Set the retention TTL in days (1 to 365). Takes effect at the next sweep",
			})
			.input(RetentionUpdateInput)
			.output(Retention),
		// Expiring drops descriptions: a person, or the daily Temporal Schedule
		// (the built workflow for it), may start it; chat and MCP may not.
		sweep: write
			.meta({ effect: "write", attendedOnly: true, alsoSchedule: true })
			.route({
				method: "POST",
				path: "/retention/sweep",
				summary:
					"Expire stored postings now: those last seen more than the TTL ago, not kept, with no submission pointing at them, whose source was fetched successfully after they were last seen. Drops the description, payloads and filter links, keeps the row, its ID and classification. Returns how many expired per source. Also runs daily from a Temporal Schedule",
			})
			.input(NoInput)
			.output(RetentionSweepOutput),
	},

	classifier: {
		status: read
			.route({
				method: "GET",
				path: "/classifier",
				summary:
					"The classifier's state over postings an enabled filter matched (the only ones it classifies): coverage (classified, unclassified, stale, waiting for Jev), the sweep's progress from Temporal, every attribute's values with counts (and how many from Jev), Jev's answers and confidence, and per role family how many postings fit (Brazil not ruled out, no strict degree) with their median pay",
			})
			.input(NoInput)
			.output(ClassifierStatus),
	},

	stats: {
		byFilter: read
			.route({
				method: "GET",
				path: "/stats/by-filter",
				summary:
					'Compare filters: jobs and postings per filter and source ("at least" when a run hit its cap), and pay per currency with coverage; also totals over postings matched by an enabled filter and over all stored postings',
			})
			.input(NoInput)
			.output(StatsByFilterOutput),
		payByTitle: read
			.route({
				method: "GET",
				path: "/stats/pay-by-title",
				summary:
					"Pay by normalised job title over postings matching the filters (same filters as postings.list, e.g. openToBrazil=yes, degree=not-strict): count, pay coverage, median and 75th percentile yearly USD",
			})
			.input(StatsPayByTitleInput)
			.output(StatsPayByTitleOutput),
		topSkills: read
			.route({
				method: "GET",
				path: "/stats/top-skills",
				summary:
					"Most mentioned skills and tools in postings matching the filters (same filters as postings.list), from the classifier's skills (names usable in the skill and skills filters), with the share of postings and median yearly USD of each, and how many matching postings are not classified yet",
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
					"Last resort, after postings.list and the stats tools: run one read-only SELECT over the jobs database (tables and views postings, visible_jobs, visible_classifications, filters, filter_source_sets, sources, raw_retention, run_budget, runs, plugins; no descriptions). Select only the columns you need (not *) and add a LIMIT; 5-second limit, at most 1,000 rows, result cut to about 40,000 characters",
			})
			.input(SqlQueryInput)
			.output(SqlQueryOutput),
	},

	sources: {
		list: read
			.route({
				method: "GET",
				path: "/sources",
				summary:
					"List sources: on or off, kind, whether runs bill records, plugins, the JSON Schemas of what each accepts (custom fields per filter, settings), stored and posting counts, whether it can run now and why not, the source-wide set, and per global filter its fetches (custom sets resolved) with the last run",
			})
			.input(NoInput)
			.output(SourcesListOutput),
		// A source that bills per record is switched on only by a person.
		update: write
			.route({
				method: "PATCH",
				path: "/sources/{name}",
				summary:
					"Change a source: switch it on or off (a source that bills per record needs a monthly ceiling, set with budget.update, and only the page or the CLI may switch it on), replace its settings, or create or delete its accept-everything filter (feed sources only); does not fetch",
			})
			.input(SourceUpdateInput)
			.output(Source),
		// Replaces all sets of one pair; a cap is a spending decision.
		putSets: write
			.route({
				method: "PUT",
				path: "/sources/{source}/sets",
				summary:
					"Replace the custom sets of one global filter on a source (or the source-wide set, with filterId null): one set overrides the filter's values there, two or more are as many searches; an empty list removes them. Only the page or the CLI may give a cap",
			})
			.input(SourcePutSetsInput)
			.output(Source),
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
					"Sync one job-board feed plugin now, since its last successful sync; links new postings to every enabled filter; returns the run ID at once",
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
					"List the Temporal Schedules the app keeps (filter schedules and feed syncs) with when each fires next",
			})
			.input(NoInput)
			.output(SchedulesListOutput),
	},

	// Every delete here is open to MCP and the chat (S3, S39); MCP clients get
	// `destructiveHint` on them.
	submissions: {
		create: write
			.route({
				method: "POST",
				path: "/submissions",
				summary:
					"Create a job application (submission) in stage saved, from a stored posting (postingId, which copies its title, company and form link) or from a title and companyName; optional formUrl, cvText, note. Then call submissions.setFields once with every field of the employer's form",
			})
			.input(SubmissionCreateInput)
			.output(Submission),
		get: read
			.route({
				method: "GET",
				path: "/submissions/{id}",
				summary:
					"Get one submission with its fields (labels, options and values are third-party text), stage history and company",
			})
			.input(ById)
			.output(Submission),
		list: read
			.route({
				method: "GET",
				path: "/submissions",
				summary:
					"List submissions without fields, newest current stage first, one page at a time; filter by current stage, companyId or postingId",
			})
			.input(SubmissionsListInput)
			.output(SubmissionsListOutput),
		update: write
			.route({
				method: "PATCH",
				path: "/submissions/{id}",
				summary:
					"Change a submission's title, company name, form link, company link (companyId), CV text or note; null clears where allowed",
			})
			.input(SubmissionUpdateInput)
			.output(Submission),
		delete: write
			.route({
				method: "DELETE",
				path: "/submissions/{id}",
				summary:
					"Delete a submission with its fields and stage history; cannot be undone",
			})
			.input(ById)
			.output(NoOutput),
		setFields: write
			.route({
				method: "POST",
				path: "/submissions/{id}/fields",
				summary:
					"Add or update up to 100 form fields in one call, found by id or by label: label, type, required, position, hint, options, value (an object with the parts the type uses), originNote, overwrite. Never removes a field; a value Yuri typed is skipped unless overwrite is true",
			})
			.input(SetFieldsInput)
			.output(SetFieldsOutput),
		deleteField: write
			.route({
				method: "DELETE",
				path: "/submissions/{id}/fields/{fieldId}",
				summary: "Remove one field from a submission; cannot be undone",
			})
			.input(DeleteFieldInput)
			.output(NoOutput),
		addStage: write
			.route({
				method: "POST",
				path: "/submissions/{id}/stages",
				summary:
					"Move a submission to a stage (saved, applied, screening, interviewing, offer, rejected, withdrawn) by adding a stage row, with an optional date (not after today), outcome, note and personId; returns the submission",
			})
			.input(AddStageInput)
			.output(Submission),
		deleteStage: write
			.route({
				method: "DELETE",
				path: "/submissions/{id}/stages/{stageId}",
				summary:
					"Remove one stage row from a submission's history; the last row cannot be removed",
			})
			.input(DeleteStageInput)
			.output(NoOutput),
		text: read
			.route({
				method: "GET",
				path: "/submissions/{id}/text",
				summary:
					"Print a submission as plain text: title, company, form link, every field with its value, then the CV text",
			})
			.input(ById)
			.output(SubmissionText),
	},

	// Deletes are open to MCP and the chat here too (S3, S39).
	companies: {
		create: write
			.route({
				method: "POST",
				path: "/companies",
				summary:
					"Create a company record (name, optional website, linkedinUrl, description, notes); refused with the existing ID when a company has the same normalised name",
			})
			.input(CompanyCreateInput)
			.output(Company),
		get: read
			.route({
				method: "GET",
				path: "/companies/{id}",
				summary:
					"Get one company with its people and its submissions (at most 50, with the total); description and notes may be third-party text",
			})
			.input(ById)
			.output(CompanyDetail),
		list: read
			.route({
				method: "GET",
				path: "/companies",
				summary:
					"List companies by normalised name, one page at a time; name keeps only the company whose normalised name matches it",
			})
			.input(CompaniesListInput)
			.output(CompaniesListOutput),
		update: write
			.route({
				method: "PATCH",
				path: "/companies/{id}",
				summary:
					"Change a company's name, website, LinkedIn link, description or notes; null clears where allowed",
			})
			.input(CompanyUpdateInput)
			.output(Company),
		delete: write
			.route({
				method: "DELETE",
				path: "/companies/{id}",
				summary:
					"Delete a company and its people; its submissions stay, unlinked; cannot be undone",
			})
			.input(ById)
			.output(NoOutput),
		addPerson: write
			.route({
				method: "POST",
				path: "/companies/{id}/people",
				summary:
					"Add a person to a company: name, optional role, LinkedIn link, message (a draft Yuri sends himself) and notes",
			})
			.input(PersonCreateInput)
			.output(Person),
		updatePerson: write
			.route({
				method: "PATCH",
				path: "/companies/{id}/people/{personId}",
				summary:
					"Change a person of a company: name, role, LinkedIn link, message or notes; null clears where allowed",
			})
			.input(PersonUpdateInput)
			.output(Person),
		deletePerson: write
			.route({
				method: "DELETE",
				path: "/companies/{id}/people/{personId}",
				summary: "Remove a person from a company; cannot be undone",
			})
			.input(PersonRefInput)
			.output(NoOutput),
	},
};

export type Contract = typeof contract;
