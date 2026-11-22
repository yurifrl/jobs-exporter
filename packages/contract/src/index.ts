import { oc } from "@orpc/contract";
import * as z from "zod";
import type { OperationMeta } from "./effect.ts";
import {
	AddStageInput,
	Budget,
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
	NoOutput,
	Person,
	PersonCreateInput,
	PersonRefInput,
	PersonUpdateInput,
	PluginsListOutput,
	PostingsClassifyInput,
	PostingsClassifyOutput,
	PostingsGetOutput,
	PostingsListInput,
	PostingsListOutput,
	ProfileEntry,
	ProfileListInput,
	ProfileListOutput,
	ProfileReviewInput,
	ProfileReviewOutput,
	ProfileSetInput,
	ProfileSetOutput,
	ProfileYaml,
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
	SetFieldsInput,
	SetFieldsOutput,
	SqlQueryInput,
	SqlQueryOutput,
	StatsBySearchOutput,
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
	SuggestionsOutput,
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
		suggestions: read
			.route({
				method: "GET",
				path: "/submissions/{id}/suggestions",
				summary:
					"For each field with no value, the reviewed profile entry that fits it (the field already names the entry's key, or the labels are equal); then fill with submissions.setFields and fromProfile",
			})
			.input(ById)
			.output(SuggestionsOutput),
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

	// Yuri's personal data and the answer bank. The delete is open to MCP and
	// the chat as the others are (S39); reviewing is Yuri's alone.
	profile: {
		list: read
			.route({
				method: "GET",
				path: "/profile/entries",
				summary:
					"List Yuri's profile entries (personal data and saved answers) by section and position, optionally one section or only the reviewed (reviewed=yes) or not reviewed (reviewed=no); read this before filling a form",
			})
			.input(ProfileListInput)
			.output(ProfileListOutput),
		get: read
			.route({
				method: "GET",
				path: "/profile/entries/{id}",
				summary: "Get one profile entry by its ID",
			})
			.input(ById)
			.output(ProfileEntry),
		set: write
			.route({
				method: "POST",
				path: "/profile/entries",
				summary:
					"Add or update up to 200 profile entries in one call, found by key (section.name): label, type, position, value (an object with the parts the type uses), originNote, sourceSubmissionId, overwrite. Never removes an entry. An entry written through MCP or the chat stays not reviewed until Yuri reviews it on the Profile page, and a reviewed entry is skipped unless overwrite is true (which makes it not reviewed again)",
			})
			.input(ProfileSetInput)
			.output(ProfileSetOutput),
		delete: write
			.route({
				method: "DELETE",
				path: "/profile/entries/{id}",
				summary:
					"Delete a profile entry; submission fields filled from it keep their values; cannot be undone",
			})
			.input(ById)
			.output(NoOutput),
		// A person decides an entry is right: not a chat or MCP tool.
		review: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/profile/review",
				summary:
					"Mark profile entries as reviewed by Yuri, so they fill form fields",
			})
			.input(ProfileReviewInput)
			.output(ProfileReviewOutput),
		exportYaml: read
			.route({
				method: "GET",
				path: "/profile/yaml",
				summary:
					"Export every profile entry as YAML text, reviewed or not; the review state and the origin are not written",
			})
			.input(NoInput)
			.output(ProfileYaml),
		importYaml: write
			.route({
				method: "POST",
				path: "/profile/yaml",
				summary:
					"Import profile entries from YAML text, as profile.set does: upserts by key, never deletes an entry missing from the file; a file that does not parse refuses the whole import",
			})
			.input(ProfileYaml)
			.output(ProfileSetOutput),
	},
};

export type Contract = typeof contract;
