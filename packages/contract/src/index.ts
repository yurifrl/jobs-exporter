import { oc } from "@orpc/contract";
import * as z from "zod";
import type { OperationMeta } from "./effect.ts";
import {
	AddStageInput,
	AgentDefinition,
	AgentListRunsInput,
	AgentListRunsOutput,
	AgentNameInput,
	AgentRun,
	AgentRunDetail,
	AgentRunInput,
	AgentsListOutput,
	ApprovalOutput,
	AttachCvInput,
	AttemptImageInput,
	AttemptImageOutput,
	AttemptsOutput,
	Budget,
	BudgetUpdateInput,
	ById,
	CalendarUpcomingInput,
	CalendarUpcomingOutput,
	ClassifierStatus,
	CompaniesListInput,
	CompaniesListOutput,
	Company,
	CompanyCreateInput,
	CompanyDetail,
	CompanyUpdateInput,
	CvAddRestOfPoolOutput,
	CvCompareInput,
	CvComparison,
	CvCreateVersionInput,
	CvExportYamlInput,
	CvHtmlInput,
	CvImportInput,
	CvImportOutput,
	CvItemRefInput,
	CvItemsOutput,
	CvListItemsInput,
	CvMergeInput,
	CvMergeOutput,
	CvRefreshOutput,
	CvRemoveVersionItemInput,
	CvRenderInput,
	CvRestoreRevisionInput,
	CvReviewInput,
	CvSetItemsInput,
	CvSetVersionItemsInput,
	CvText,
	CvUpdateVersionInput,
	CvVersion,
	CvVersionGetInput,
	CvVersionsOutput,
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
	FormReadInput,
	FormReadOutput,
	LinkedThread,
	MailDraft,
	MailDraftRefInput,
	MailDraftsOutput,
	MailLinkInput,
	MailResolveDraftInput,
	MailSearchInput,
	MailSearchOutput,
	MailSetDraftInput,
	MailThreadRead,
	MailThreadRefInput,
	MailThreadsOutput,
	NoOutput,
	Person,
	PersonCreateInput,
	PersonRefInput,
	PersonUpdateInput,
	Pipeline,
	PluginsListOutput,
	PostingKeepInput,
	PostingKeepOutput,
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
	SubmissionAttempt,
	SubmissionCreateInput,
	SubmissionsListInput,
	SubmissionsListOutput,
	SubmissionText,
	SubmissionUpdateInput,
	SubmitInput,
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
		suggestions: read
			.route({
				method: "GET",
				path: "/submissions/{id}/suggestions",
				summary:
					"For each field with no value, the reviewed profile entry that fits it (the field already names the entry's key, or the labels are equal); then fill with submissions.setFields and fromProfile",
			})
			.input(ById)
			.output(SuggestionsOutput),
		attachCv: write
			.route({
				method: "POST",
				path: "/submissions/{id}/cv",
				summary:
					"Attach a CV version to a submission, or detach it with versionId null: the version's newest revision is frozen (it never changes after) and its plain text is written to the submission's cvText. Attach only when Yuri says the version is ready; detaching leaves the text",
			})
			.input(AttachCvInput)
			.output(Submission),
		pipeline: read
			.route({
				method: "GET",
				path: "/submissions/pipeline",
				summary:
					"The pipeline of all submissions: for each stage how many are in it now, how many ever reached it and the median days they stayed; conversion from applied to reply, interview and offer; replies by CV version; and the submissions waiting in applied or screening for over 14 days",
			})
			.input(NoInput)
			.output(Pipeline),
		requestApproval: write
			.route({
				method: "POST",
				path: "/submissions/{id}/approval",
				summary:
					"Ask Yuri to review a submission and send it through the app: sets its state to awaiting approval and returns the link of the page's approval screen. Give him the link; you cannot submit, preview or see screenshots yourself. Refused when the form link is on LinkedIn (he applies by hand), when there is no form link, when sending through the app is turned off (SUBMIT_DRIVER; use the copy-and-paste page), and when the submission is submitted or being submitted. A later change to any value takes it back out of awaiting approval",
			})
			.input(ById)
			.output(ApprovalOutput),
		// Only a person previews or submits, on the page: not a chat, MCP or agent tool.
		preview: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/preview",
				summary:
					"Open the employer's form in a browser, fill it from the submission's fields and stop before the submit button; keeps a screenshot and lists what could not be filled. Needs the fingerprint of the values as reviewed",
			})
			.input(SubmitInput)
			.output(SubmissionAttempt),
		submit: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/submit",
				summary:
					"Fill the employer's form in a browser and press its submit button, keeping evidence (the final address, the page text and two screenshots). Started by Yuri's click on the page; cannot be undone. Needs the fingerprint of the values as reviewed",
			})
			.input(SubmitInput)
			.output(SubmissionAttempt),
		listAttempts: read
			.route({
				method: "GET",
				path: "/submissions/{id}/attempts",
				summary:
					"List the previews and submits of a submission, the newest first: outcome, reason, final address and page text (the screenshots are for Yuri only)",
			})
			.input(ById)
			.output(AttemptsOutput),
		attemptImage: read
			.meta({ effect: "read", attendedOnly: true })
			.route({
				method: "GET",
				path: "/submissions/{id}/attempts/{attemptId}/image",
				summary:
					"One screenshot of an attempt (before or after the click), as base64 PNG; for the page only, because a screenshot shows personal data",
			})
			.input(AttemptImageInput)
			.output(AttemptImageOutput),
		readForm: read
			.route({
				method: "POST",
				path: "/submissions/{id}/form/read",
				summary:
					"Read the application form behind a submission's form link (or a url you give) and list the fields it asks for, each marked with whether the submission already has it (POST because it calls out). Greenhouse links are read through Greenhouse's public API, other pages through Firecrawl Local, LinkedIn links never (link only: Yuri opens the page himself). Nothing is saved: add the fields with submissions.setFields. One page per call",
			})
			.input(FormReadInput)
			.output(FormReadOutput),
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

	// The CV: a pool of items, named versions made of them, and the renders.
	// The deletes are open to MCP and the chat as the others are (S39).
	cv: {
		listItems: read
			.route({
				method: "GET",
				path: "/cv/items",
				summary:
					"List the pool of CV items (header lines, summaries, skills, experiences, projects, bullets, highlights), optionally one kind; archived items are hidden unless archived is yes or all. Each item has a readable id (slug) such as tech-lead-sre-team, which can be used in place of its number",
			})
			.input(CvListItemsInput)
			.output(CvItemsOutput),
		setItems: write
			.route({
				method: "POST",
				path: "/cv/items",
				summary:
					"Add or change up to 200 items of the CV pool: an item with id (its number or readable id) is changed, one without is created (kind required; a bullet needs parentId, an experience or project). slug names a new item or renames one: lower case letters, digits and single hyphens, 3 to 60 characters, with a letter; a taken one is refused, and a new item without one gets an id made from its title or text. Do not edit the pool unless Yuri asked; edit a version instead. A text you change in the pool shows in each version that updates from the pool as a change for Yuri to review; reviewed: true (Yuri marking text as read) is for a person only",
			})
			.input(CvSetItemsInput)
			.output(CvItemsOutput),
		deleteItem: write
			.route({
				method: "DELETE",
				path: "/cv/items/{id}",
				summary:
					"Delete an item of the CV pool (by number or readable id), and its bullets; versions keep their copies; cannot be undone",
			})
			.input(CvItemRefInput)
			.output(NoOutput),
		listVersions: read
			.route({
				method: "GET",
				path: "/cv/versions",
				summary:
					"List the CV versions with their newest revision, whether it is frozen, the linked submission, who made each and from which version and revision, how many changes wait for Yuri's review (pending), the newest revision attached to a submission (sentRevisionNumber), how many entries the pool has newer text for (poolNewer), what changed since it was copied (changes), and how many entries are shown (itemCount) and archived (archivedCount)",
			})
			.input(NoInput)
			.output(CvVersionsOutput),
		getVersion: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}",
				summary:
					"Get a CV version with the items of its newest revision, or of the revision number asked for; each item has its effective values, the fields Yuri edited, the pool's base text, its readable id (slug, usable in place of its number) and an entryKey that stays the same in every copy of the entry. A pending entry (review pending: an AI changed it and Yuri has not looked yet) has its reason, its change and what it was; removed entries are not in the CV. Each revision has its author and what it changed against the one before. each item has archived (the setting in this version) and poolArchived (the pool item's default); withPool yes adds the pool items the revision does not have",
			})
			.input(CvVersionGetInput)
			.output(CvVersion),
		createVersion: write
			.route({
				method: "POST",
				path: "/cv/versions",
				summary:
					"Make a CV version by picking pool items (itemIds, in order, numbers or readable ids; bullets of a picked experience or project come too unless withBullets is false), or as a copy of another version's newest revision (fromVersionId). To tailor a CV for a submission, copy a version with fromVersionId and submissionId, edit the copy with cv.setVersionItems and tell Yuri to review it on the page",
			})
			.input(CvCreateVersionInput)
			.output(CvVersion),
		updateVersion: write
			.route({
				method: "PATCH",
				path: "/cv/versions/{id}",
				summary:
					"Rename a CV version, link it to a submission (null clears), set its brief (what the posting asks for and the gaps; null clears), or change the section titles and the minimum skill weight of its newest revision",
			})
			.input(CvUpdateVersionInput)
			.output(CvVersion),
		deleteVersion: write
			.route({
				method: "DELETE",
				path: "/cv/versions/{id}",
				summary:
					"Delete a CV version with all its revisions; refused while a submission has one of them attached; cannot be undone",
			})
			.input(ById)
			.output(NoOutput),
		setVersionItems: write
			.route({
				method: "POST",
				path: "/cv/versions/{id}/items",
				summary:
					"Change a CV version's newest revision (a frozen one is copied first, and so is one written by the other author: Yuri's and Claude's edits never share a revision): per entry, id edits an item (a value is an edit, null removes the edit), itemId adds a pool item, kind adds an item that exists only in this version. id, itemId and parentId take a number or a readable id (slug). slug names an item that exists only here (with kind) or renames one (with id); an item from the pool has the pool's id. archived true archives the entry in this version (it stays in the CV, and no output has it: HTML, text, YAML and the text sent with a submission leave it out, with the bullets of an archived parent); false shows it. To leave an entry out for a job, archive it rather than remove it. Up to 200 entries; exactly one of id, itemId, kind each",
			})
			.input(CvSetVersionItemsInput)
			.output(CvVersion),
		removeVersionItem: write
			.route({
				method: "DELETE",
				path: "/cv/versions/{id}/items/{itemId}",
				summary:
					"Remove an item, and its bullets, from a CV version's newest revision (a frozen one is copied first); itemId is the item's ID in that revision or its readable id; the pool keeps it",
			})
			.input(CvRemoveVersionItemInput)
			.output(CvVersion),
		refreshVersion: write
			.route({
				method: "POST",
				path: "/cv/versions/{id}/refresh",
				summary:
					"Update a CV version from the pool: a new revision with the pool's current text under Yuri's edits; says which edited items had their pool text change; earlier revisions are kept",
			})
			.input(ById)
			.output(CvRefreshOutput),
		compare: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}/compare",
				summary:
					"Compare a revision of a CV version (the newest by default) with the one before it, with another revision (withRevision), or with another version (withVersionId, its newest revision or withRevision). Entries are matched across revisions; each entry of the shown revision has its change (added, reworded, moved, removed, fromPool: the pool's text changed, editKept: Yuri's edit was kept over a pool change, archived or shown: only the setting differs) and what it was; entries only the other side has come back as removed. Counts per change are included",
			})
			.input(CvCompareInput)
			.output(CvComparison),
		review: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/cv/versions/{id}/review",
				summary:
					"Accept or reject the changes an AI made to a CV version, one decision per entry (decisions) or all of them (all: accept). Page and CLI only: an AI cannot accept its own changes. The first decision on an AI's revision makes a revision of Yuri's",
			})
			.input(CvReviewInput)
			.output(CvVersion),
		restoreRevision: write
			.route({
				method: "POST",
				path: "/cv/versions/{id}/restore",
				summary:
					'Copy an earlier revision of a CV version (revision is its number; a frozen one too) into a new newest revision, with the note "restored from revision N" and the caller as its author; nothing is lost, the revisions in between are kept',
			})
			.input(CvRestoreRevisionInput)
			.output(CvVersion),
		addRestOfPool: write
			.route({
				method: "POST",
				path: "/cv/versions/{id}/pool",
				summary:
					'Bring in the rest of the pool: add every pool entry the version\'s newest revision lacks, each archived (in the version, but left out of every output, so the CV it generates does not change), in one new revision with the note "brought in the rest of the pool". Parents come before their bullets. By an AI the entries are pending changes for Yuri. Returns how many were added; with none missing no revision is made',
			})
			.input(ById)
			.output(CvAddRestOfPoolOutput),
		merge: write
			.route({
				method: "POST",
				path: "/cv/versions/{id}/merge",
				summary:
					'Merge another CV version (fromVersionId, the source) into this one (id, the target): the changes the source made since the merge base (the source revision of the last merge between the two; else the revision one was forked from the other at; else their nearest common ancestor; else every difference) arrive as one new revision of the target with the note "merge of <source> r<n>" and the caller as author. Every entry it changes is a pending change for Yuri, with the reason "From <source>.", whoever runs the merge; nobody accepts it but Yuri, on the CV page. Refused (CONFLICT) while either version has changes waiting for review, so nothing is passed over; dryRun yes reports the entries without writing, or says what blocks it (blocked). Text that differs only by pool text is not brought (poolOnly counts it: use cv.refreshVersion). Returns the new revision number (null when nothing changes), the counts by change, the conflicts (entries both sides changed) and the entries',
			})
			.input(CvMergeInput)
			.output(CvMergeOutput),
		exportYaml: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}/yaml",
				summary:
					"Export a CV version's revision (the newest by default) as YAML in the format of the site's cv.yml, with the effective values; withIds yes writes an id on each entry, so the file reads back with the same ids, and also what the site ignores: summaries after the first, highlights and notes",
			})
			.input(CvExportYamlInput)
			.output(CvText),
		importYaml: write
			.route({
				method: "POST",
				path: "/cv/yaml",
				summary:
					"Import YAML text in the one CV format (the site's cv.yml, which also accepts summaries, highlights, and a note on a project, an experience or a bullet written as text and note). target newVersion (the default, needs name) adds its pieces to the pool and makes a new version of them, with no parent; target version (with versionId) adds the file to that version as one new revision, additively: what the version lacks is added in the file's place, what the file names by id or says with another link, period or weight becomes an edit, nothing is removed, section titles are applied only for Yuri, and an AI's additions and changes wait for review; target pool only adds to the pool. archived yes creates every new pool entry archived, and what the file adds to a version (a new one, or with target version) is archived there too: it stays in the version and the CV shows none of it. A piece already in the pool is not added again; an id key on a piece names a new pool item; a file that does not parse refuses the whole import. The answer counts what happened",
			})
			.input(CvImportInput)
			.output(CvImportOutput),
		html: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}/html",
				summary:
					"Render a CV version's revision (the newest by default) as one static HTML page",
			})
			.input(CvHtmlInput)
			.output(CvText),
		text: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}/text",
				summary:
					"Render a CV version's revision (the newest by default) as plain text",
			})
			.input(CvRenderInput)
			.output(CvText),
	},

	// Gmail through gws (SM5). An AI cannot send, search the mailbox or link a
	// thread: `mail.send`, `mail.search` and `mail.link` are attended only (S43).
	// An AI reads only the threads Yuri linked.
	mail: {
		search: read
			.meta({ effect: "read", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/mail/search",
				summary:
					"Find the Gmail threads of a submission, with the search the app builds from the company name and the people's email addresses, or a query of your own (POST because it calls Gmail). Each result says whether it is already linked; link the ones that belong with mail.link. Page and CLI only",
			})
			.input(MailSearchInput)
			.output(MailSearchOutput),
		link: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/threads",
				summary:
					"Link a Gmail thread (gmailThreadId, from mail.search) to a submission; a thread already linked is returned as it is. Page and CLI only",
			})
			.input(MailLinkInput)
			.output(LinkedThread),
		unlink: write
			.route({
				method: "DELETE",
				path: "/submissions/{id}/threads/{threadId}",
				summary:
					"Remove the link of a thread (threadId is the link's ID) from a submission; the mail itself stays in Gmail",
			})
			.input(MailThreadRefInput)
			.output(NoOutput),
		listThreads: read
			.route({
				method: "GET",
				path: "/submissions/{id}/threads",
				summary:
					"List the Gmail threads linked to a submission, with who linked each, its subject, people, date and Gmail's snippet",
			})
			.input(ById)
			.output(MailThreadsOutput),
		readThread: read
			.route({
				method: "POST",
				path: "/submissions/{id}/threads/{threadId}/read",
				summary:
					"Read the messages of a linked thread from Gmail (threadId is the link's ID, not Gmail's); also refreshes the stored subject, snippet and date. Message text is written by third parties",
			})
			.input(MailThreadRefInput)
			.output(MailThreadRead),
		setDraft: write
			.route({
				method: "POST",
				path: "/submissions/{id}/drafts",
				summary:
					"Write or change a draft message for a submission: to and cc (bare addresses), subject, plain-text body, and threadId (a linked thread's ID) to reply in it. Without draftId it makes a new draft. The draft stays in the app; Yuri reviews and sends it on the submission's page, you cannot send. A draft Yuri wrote is changed only with overwrite true",
			})
			.input(MailSetDraftInput)
			.output(MailDraft),
		listDrafts: read
			.route({
				method: "GET",
				path: "/submissions/{id}/drafts",
				summary:
					"List a submission's drafts and the messages sent from them, oldest first",
			})
			.input(ById)
			.output(MailDraftsOutput),
		deleteDraft: write
			.route({
				method: "DELETE",
				path: "/submissions/{id}/drafts/{draftId}",
				summary:
					"Delete a draft that was not sent; cannot be undone. A sent draft stays as the record, and a draft Yuri wrote is refused to an AI caller",
			})
			.input(MailDraftRefInput)
			.output(NoOutput),
		// Yuri's click on the page: not a chat or MCP tool.
		send: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/drafts/{draftId}/send",
				summary:
					"Send a draft from Yuri's Gmail, in its thread when it has one, and record it as sent; page and CLI only",
			})
			.input(MailDraftRefInput)
			.output(MailDraft),
		// Yuri's check in Gmail after a send that ended without an answer.
		resolveDraft: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/drafts/{draftId}/resolve",
				summary:
					"Settle a draft left in the sending state (a send that timed out or got no trusted answer) after checking Gmail: outcome sent records it as sent, outcome draft makes it a draft again; page and CLI only",
			})
			.input(MailResolveDraftInput)
			.output(MailDraft),
	},

	// Google Calendar through gws, read only (SM5).
	calendar: {
		upcoming: read
			.route({
				method: "GET",
				path: "/calendar/upcoming",
				summary:
					"List the next days' calendar events (30 by default, 90 at most) that belong to a submission still in play: the title, location or attendees name its company or one of its people",
			})
			.input(CalendarUpcomingInput)
			.output(CalendarUpcomingOutput),
	},
	// Agents (SM6): YAML files in `agents/` run on the worker, calling these
	// same operations as an AI caller. `agents.run` is for the page, the CLI,
	// MCP and chat; an agent starts another only through its agents list.
	agents: {
		list: read
			.route({
				method: "GET",
				path: "/agents",
				summary:
					"List the agent files with their description, inputs, tools and the agents each may call; says whether running agents is turned on (AGENTS_ENABLED). A file that does not validate is listed with its error and cannot run",
			})
			.input(NoInput)
			.output(AgentsListOutput),
		get: read
			.route({
				method: "GET",
				path: "/agents/{name}",
				summary:
					"Read one agent file: its instructions, inputs, tools and agents. Works with running agents turned off, so you can do the task yourself from the same instructions, using only its tools",
			})
			.input(AgentNameInput)
			.output(AgentDefinition),
		run: write
			.route({
				method: "POST",
				path: "/agents/{name}/runs",
				summary:
					"Start an agent run with its inputs (a list of name and value, as text). It runs on the worker in the background; this returns the run at once, in status running. Tell Yuri to watch it on the Agents tab of the page (#agents). Refused when running agents is turned off",
			})
			.input(AgentRunInput)
			.output(AgentRun),
		getRun: read
			.route({
				method: "GET",
				path: "/agents/runs/{id}",
				summary:
					"Read an agent run: its status, inputs, answer or error, and every step in order (model text, each call with a short request and result, the runs of agents it called)",
			})
			.input(ById)
			.output(AgentRunDetail),
		listRuns: read
			.route({
				method: "GET",
				path: "/agents/runs",
				summary:
					"List agent runs, newest first, of one agent or one submission or all of them, without their steps",
			})
			.input(AgentListRunsInput)
			.output(AgentListRunsOutput),
		cancelRun: write
			.route({
				method: "POST",
				path: "/agents/runs/{id}/cancel",
				summary:
					"Stop a running agent run (and the agents it called); what it already wrote stays. A run that has ended is returned as it is",
			})
			.input(ById)
			.output(AgentRun),
	},
};

export type Contract = typeof contract;
