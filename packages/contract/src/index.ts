import { oc } from "@orpc/contract";
import * as z from "zod";
import type { OperationMeta } from "./effect.ts";
import {
	AddStageInput,
	AgentChat,
	AgentChatCreateInput,
	AgentChatDeleteOutput,
	AgentChatDetail,
	AgentChatListInput,
	AgentChatListOutput,
	AgentChatMessage,
	AgentChatRetryInput,
	AgentChatSendInput,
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
	CoverLetterHtmlInput,
	CoverLetterHtmlOutput,
	CvCreateVersionInput,
	CvDuplicateItemInput,
	CvDuplicateItemOutput,
	CvExportToFileInput,
	CvExportToFileOutput,
	CvExportYamlInput,
	CvHtmlInput,
	CvImportInput,
	CvImportOutput,
	CvItemRefInput,
	CvItemsOutput,
	CvListItemsInput,
	CvReviewInput,
	CvSetItemsInput,
	CvSetPicksInput,
	CvTagsOutput,
	CvText,
	CvTextInput,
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
	PostingsFindByUrlInput,
	PostingsFindByUrlOutput,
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
	SetCoverLetterInput,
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
	SubmissionLinked,
	SubmissionsListInput,
	SubmissionsListOutput,
	SubmissionText,
	SubmissionUpdateInput,
	SubmitInput,
	SuggestionsOutput,
} from "./schemas.ts";
import {
	FlagView,
	HomeLayout,
	PagesReadInput,
	PagesReadOutput,
	ProfileListStoriesInput,
	ProfileReviewStoryInput,
	ProfileSetStoryInput,
	ProfileStoriesOutput,
	ProfileStoryOutput,
	StudyAddCardsInput,
	StudyAddProbesInput,
	StudyAnswerInput,
	StudyAnswerOutput,
	StudyCardsOutput,
	StudyCatalogOutput,
	StudyCompany,
	StudyCompanyInput,
	StudyDatasetOutput,
	StudyDebriefInput,
	StudyDebriefOutput,
	StudyFlagInput,
	StudyFlagsOutput,
	StudyGetPageInput,
	StudyGradeInput,
	StudyGradeOutput,
	StudyHome,
	StudyLibraryInput,
	StudyLibraryOutput,
	StudyListCardsInput,
	StudyListDatasetsInput,
	StudyListDatasetsOutput,
	StudyListDebriefsInput,
	StudyListDebriefsOutput,
	StudyListFlagsInput,
	StudyListProbesInput,
	StudyListSourcesInput,
	StudyListTopicsOutput,
	StudyNextSessionInput,
	StudyPage,
	StudyPatchPageInput,
	StudyPickStoriesInput,
	StudyPickStoriesOutput,
	StudyPracticeInput,
	StudyPracticeOutput,
	StudyProbeOutput,
	StudyProbesOutput,
	StudyProgressInput,
	StudyProgressOutput,
	StudyPutDatasetInput,
	StudyPutPageInput,
	StudyPutSourcesInput,
	StudyResetProgressInput,
	StudyResetProgressOutput,
	StudyRetireCardInput,
	StudyRetireCardOutput,
	StudyRunExerciseInput,
	StudyRunExerciseOutput,
	StudySession,
	StudySetDemandInput,
	StudySetHomeLayoutInput,
	StudySetInterviewInput,
	StudySetInterviewOutput,
	StudySourcesOutput,
	StudyStarInput,
	StudyStarOutput,
	StudySuggestTopicsInput,
	StudySuggestTopicsOutput,
	StudyTagQuestionInput,
	StudyTagQuestionOutput,
	StudyTopicInput,
	StudyTopicsOutput,
	StudyTranscriptInput,
	StudyTranscriptOutput,
	StudyUpdateDebriefInput,
} from "./study.ts";

export * from "./coverLetter.ts";
export * from "./cron.ts";
export * from "./effect.ts";
export * from "./procedures.ts";
export * from "./schemas.ts";
export * from "./study.ts";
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
		findByUrl: read
			.route({
				method: "GET",
				path: "/postings/by-url",
				summary:
					"Find stored postings by an address (a submission's form link, a job page): the same Greenhouse, Lever or Ashby job, or the same page address, whether or not an enabled filter matches them (so also postings that are not in postings.list). Each with its source, title, company, whether a filter matches it, whether it expired and the submissions that point at it. Link one to a submission with submissions.update postingId; postings.get then reads its description. Nothing is fetched",
			})
			.input(PostingsFindByUrlInput)
			.output(PostingsFindByUrlOutput),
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
					"Create a job application (submission) in stage saved, from a stored posting (postingId, which copies its title, company and form link) or from a title and companyName; optional formUrl, cvText, note. With a formUrl and no postingId, links the stored posting that names the same Greenhouse, Lever or Ashby job when exactly one (postingLinked says so). Then call submissions.setFields once with every field of the employer's form",
			})
			.input(SubmissionCreateInput)
			.output(SubmissionLinked),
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
					"Change a submission's title, company name, form link, company link (companyId), stored posting (postingId: one postings.findByUrl found, matched by a filter or not; a posting with a submission never expires), CV text or note; null clears where allowed. A new formUrl on a submission with no posting links the stored posting for that ATS job when exactly one (postingLinked says so)",
			})
			.input(SubmissionUpdateInput)
			.output(SubmissionLinked),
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
					"Add or update up to 100 form fields in one call, found by id or by label: label, type, required, position, hint, options, value (an object with the parts the type uses), originNote, overwrite. Never removes a field; a value the user typed is skipped unless overwrite is true",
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
					"Attach a CV to a submission, or detach it with versionId null: a snapshot of the CV (a copy of its texts, which later edits do not change) is stored and its plain text is written to the submission's cvText. A CV that needs the user's approval (Claude changed it) can be attached: the snapshot is the CV as it renders now, picks an AI added in and picks it removed out; the submission cannot be sent until the user reviews the CV, and attached again if their review changed it. Detaching leaves the text",
			})
			.input(AttachCvInput)
			.output(Submission),
		setCoverLetter: write
			.route({
				method: "POST",
				path: "/submissions/{id}/cover-letter",
				summary:
					"Write the cover letter of a submission (1 to 20000 characters): the one text sent with the application, which fills a field that asks for a cover letter. Editing the letter after the user was asked to approve the submission takes it out of awaiting approval. Send the letter to the user to review; it goes out only through the page",
			})
			.input(SetCoverLetterInput)
			.output(Submission),
		deleteCoverLetter: write
			.route({
				method: "DELETE",
				path: "/submissions/{id}/cover-letter",
				summary:
					"Delete a submission's cover letter (already having none is not an error) and return the submission",
			})
			.input(ById)
			.output(Submission),
		coverLetterHtml: read
			.route({
				method: "POST",
				path: "/submissions/{id}/cover-letter/html",
				summary:
					"Render a cover letter's text (the text given, not the stored one) as one HTML document ready to print as an A4 PDF: what the page prints and what the driver uploads when the form asks for the letter as a file",
			})
			.input(CoverLetterHtmlInput)
			.output(CoverLetterHtmlOutput),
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
					"Ask the user to review a submission and send it through the app: sets its state to awaiting approval and returns the link of the page's approval screen. Give them the link; you cannot submit, preview or see screenshots yourself. Refused when the form link is on LinkedIn (they apply by hand), when there is no form link, when sending through the app is turned off (SUBMIT_DRIVER; use the copy-and-paste page), when the attached CV was attached before the user reviewed it and still waits for their review (they review it on its CV page), was deleted, or no longer renders what was attached (attach it again), and when the submission is submitted or being submitted. A later change to any value takes it back out of awaiting approval",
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
					"Fill the employer's form in a browser and press its submit button, keeping evidence (the final address, the page text and two screenshots). Started by the user's click on the page; cannot be undone. Needs the fingerprint of the values as reviewed",
			})
			.input(SubmitInput)
			.output(SubmissionAttempt),
		listAttempts: read
			.route({
				method: "GET",
				path: "/submissions/{id}/attempts",
				summary:
					"List the previews and submits of a submission, the newest first: outcome, reason, final address and page text (the screenshots are for the user only)",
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
					"Read the application form behind a submission's form link (or a url you give) and list the fields it asks for, each marked with whether the submission already has it (POST because it calls out). Greenhouse links are read through Greenhouse's public API, other pages through Firecrawl Local, LinkedIn links never (link only: the user opens the page themself). Nothing is saved: add the fields with submissions.setFields. One page per call",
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
					"Add a person to a company: name, optional role, LinkedIn link, message (a draft the user sends themself) and notes",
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

	// The user's personal data and the answer bank. The delete is open to MCP and
	// the chat as the others are (S39); reviewing is the user's alone.
	profile: {
		list: read
			.route({
				method: "GET",
				path: "/profile/entries",
				summary:
					"List the user's profile entries (personal data and saved answers) by section and position, optionally one section or only the reviewed (reviewed=yes) or not reviewed (reviewed=no); read this before filling a form",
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
					"Add or update up to 200 profile entries in one call, found by key (section.name): label, type, position, value (an object with the parts the type uses), originNote, sourceSubmissionId, overwrite. Never removes an entry. An entry written through MCP or the chat stays not reviewed until the user reviews it on the Profile page, and a reviewed entry is skipped unless overwrite is true (which makes it not reviewed again)",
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
					"Mark profile entries as reviewed by the user, so they fill form fields",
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
		// The story bank (ST6): the user's STAR stories. An AI caller writes only
		// unreviewed drafts; reviewing is the user's alone.
		listStories: read
			.route({
				method: "GET",
				path: "/profile/stories",
				summary:
					"List the story bank: the user's STAR stories (title, situation, task, action, result, competencies, CV item), each with reviewed and origin; reviewed=yes only their reviewed stories, reviewed=no only drafts waiting for their review. A draft is not theirs until they review it: never present it as their",
			})
			.input(ProfileListStoriesInput)
			.output(ProfileStoriesOutput),
		setStory: write
			.route({
				method: "POST",
				path: "/profile/stories",
				summary:
					"Write a STAR story (id left out creates one; given, replaces it whole). From the page or the CLI it is the user's and reviewed. From MCP, chat or an agent it is an unreviewed draft that needs originNote (where the words came from: the user's own words in the conversation or a debrief note; never invent a story); at most 5 drafts a day and 20 waiting in all (draft_cap), and only an unreviewed AI draft can be replaced (story_not_draft). Refusals list every problem",
			})
			.input(ProfileSetStoryInput)
			.output(ProfileStoryOutput),
		deleteStory: write
			.route({
				method: "DELETE",
				path: "/profile/stories/{id}",
				summary:
					"Delete a story; its picks and practice go with it. MCP, chat and agents may delete only an unreviewed AI draft (story_not_draft)",
			})
			.input(ById)
			.output(NoOutput),
		// A person decides a story is theirs: not a chat or MCP tool.
		reviewStory: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/profile/stories/review",
				summary:
					"Mark stories as reviewed by the user, so sessions, picks and the war room use them; page and CLI only",
			})
			.input(ProfileReviewStoryInput)
			.output(ProfileStoriesOutput),
	},

	// The CV: a library of items, CVs that pick from it, snapshots of what was
	// sent, and the renders (SM8). The deletes are open to MCP and the chat as
	// the others are (S39).
	cv: {
		listItems: read
			.route({
				method: "GET",
				path: "/cv/items",
				summary:
					"List the library of CV items (header lines, summaries, skills, experiences, projects, bullets, highlights), optionally one kind, or only those a CV does not pick (notInVersionId), or only those with a tag (tag). Each item has a readable id (slug) such as tech-lead-sre-team, which can be used in place of its number, the CVs that pick it (usedIn), who wrote it (contentBy) and its tags",
			})
			.input(CvListItemsInput)
			.output(CvItemsOutput),
		listTags: read
			.route({
				method: "GET",
				path: "/cv/tags",
				summary:
					"List every tag in use on the library's items, with how many items have it, most used first. Versions carry the computed tags v2, v3, ...; the others are free labels set with cv.setItems (tags)",
			})
			.input(NoInput)
			.output(CvTagsOutput),
		setItems: write
			.route({
				method: "POST",
				path: "/cv/items",
				summary:
					"Add or change up to 200 library items: an item with id (its number or readable id) is changed in every CV that picks it, one without is created (kind required; a bullet needs parentId, an experience or project). slug names a new item or renames one: lower case letters, digits and single hyphens, 3 to 60 characters, with a letter. An AI may create items, change note and position, and change the text, title, link, period and weight of an item it wrote itself (contentBy claude; every CV that picks it then needs the user's approval again), but never those of the user's, nor any item's id or parent: to reword one of the user's, duplicate it with cv.duplicateItem, change the copy here, pick the copy and unpick the original. tags replaces an item's tags (up to 10 short labels; either caller may set them, on an existing item too). reviewed: true (The user marking text as read) is for a person only",
			})
			.input(CvSetItemsInput)
			.output(CvItemsOutput),
		duplicateItem: write
			.route({
				method: "POST",
				path: "/cv/items/{id}/duplicate",
				summary:
					"Duplicate an item: an exact copy (kind, parent, every field, note and tags; contentBy is the caller) with the id of the original plus -v2 (-v3 when that is taken, and so on), placed directly above the original in the library. An experience or a project is copied without its bullets. With inVersionId, when that CV picks the original the copy is picked directly above it (the original stays picked; by an AI the new pick is marked added, with reason, for the user to approve); a CV that does not pick the original is left as it is. To reword one of the user's items as an AI: duplicate it, change the copy with cv.setItems, pick the copy and unpick the original with cv.setPicks",
			})
			.input(CvDuplicateItemInput)
			.output(CvDuplicateItemOutput),
		deleteItem: write
			.route({
				method: "DELETE",
				path: "/cv/items/{id}",
				summary:
					"Delete a library item (by number or readable id) and its bullets; refused while a CV picks it (the message names them); snapshots are not affected; cannot be undone",
			})
			.input(CvItemRefInput)
			.output(NoOutput),
		listVersions: read
			.route({
				method: "GET",
				path: "/cv/versions",
				summary:
					"List the CVs with the CV each was forked from, who made it, its template, the linked submission, whether it needs the user's approval (needsApproval), how many picks carry a mark (pending), how many items it picks (itemCount) and when it was last sent (sentAt)",
			})
			.input(NoInput)
			.output(CvVersionsOutput),
		getVersion: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}",
				summary:
					"Get a CV with its section settings and the items it picks, in CV order, each with its text, readable id (slug), the item it is a version of, its other versions, the CVs that pick it, who wrote it, and the mark on the pick (pending added or removed by Claude, with its reason). snapshot returns what was sent as a snapshot of that number instead",
			})
			.input(CvVersionGetInput)
			.output(CvVersion),
		createVersion: write
			.route({
				method: "POST",
				path: "/cv/versions",
				summary:
					"Make a CV: a fork of another (fromVersionId: the same picks, template and section settings), or one that picks library items (itemIds, in order, numbers or readable ids; the bullets of a picked experience or project come too unless withBullets is no), or an empty one. To tailor a CV for a submission, fork a CV with fromVersionId and submissionId, change its picks with cv.setPicks, write the brief and tell the user to approve it on the page. A CV an AI makes needs the user's approval before a submission it is attached to can be sent",
			})
			.input(CvCreateVersionInput)
			.output(CvVersion),
		updateVersion: write
			.route({
				method: "PATCH",
				path: "/cv/versions/{id}",
				summary:
					"Rename a CV, link it to a submission (null clears), set its brief (what the posting asks for and the gaps; null clears), or change its template (site or classic), its section titles or the minimum skill weight. An AI's change of the template or the section settings needs the user's approval",
			})
			.input(CvUpdateVersionInput)
			.output(CvVersion),
		deleteVersion: write
			.route({
				method: "DELETE",
				path: "/cv/versions/{id}",
				summary:
					"Delete a CV with its picks; what was sent with a submission stays as a snapshot; cannot be undone",
			})
			.input(ById)
			.output(NoOutput),
		setPicks: write
			.route({
				method: "POST",
				path: "/cv/versions/{id}/picks",
				summary:
					"Change which library items a CV picks: remove (items to unpick; an experience or project takes its bullets), add ({item, after?, withBullets?}: after names a sibling, left out the item goes to its natural place; adding a bullet also picks its parent; an experience or project comes without its bullets unless withBullets is yes) and order (picks to put in this order among their siblings), applied in that order. By the user it applies at once. By an AI an added pick is marked added and a removed one stays marked removed, each with your reason (one line naming what the posting asks for), and the CV needs the user's approval before a submission it is attached to can be sent; adding back a pick you removed, or removing one you added, clears the mark",
			})
			.input(CvSetPicksInput)
			.output(CvVersion),
		review: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/cv/versions/{id}/review",
				summary:
					"Settle the marks an AI left on a CV, one decision per item (decisions: accept keeps an added pick and drops a removed one, reject does the reverse) or all of them (all: accept, which also approves the CV when no mark is left, as for an order or template change). When no mark is left the CV no longer needs approval. Page and CLI only: an AI cannot approve its own changes",
			})
			.input(CvReviewInput)
			.output(CvVersion),
		exportYaml: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}/yaml",
				summary:
					"Export a CV (or a snapshot of it) as YAML in the format of the site's cv.yml, with the picked items as the CV shows them; withIds yes writes an id on each entry, so the file reads back with the same ids, and also what the site ignores: summaries after the first, highlights and notes",
			})
			.input(CvExportYamlInput)
			.output(CvText),
		exportToFile: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/cv/versions/{id}/file",
				summary:
					"Write a CV as YAML (the site's format, without ids) to a file on the machine the API runs on. path (absolute, ending in .yml or .yaml, in a folder that exists) is saved on the CV and written; left out, the saved path is written; null clears the saved path. write no with a path saves it after the same checks and writes nothing. An existing file must be a CV file and is written onto, keeping the formatting of what did not change; changed is false when the file already said the same. Page and CLI only: an AI cannot write a file on this machine",
			})
			.input(CvExportToFileInput)
			.output(CvExportToFileOutput),
		importYaml: write
			.route({
				method: "POST",
				path: "/cv/yaml",
				summary:
					"Import YAML text in the one CV format (the site's cv.yml, which also accepts summaries, highlights, and a note on a project, an experience or a bullet written as text and note). Every piece is found in the library (by its id, else by its content) or created there. target newVersion (the default, needs name) makes a new CV that picks them all in the file's order; target version (with versionId) picks into that CV what it lacks, skips a piece whose id exists in the library with other text (reported in conflicts) and unpicks nothing; target library only adds to the library. An AI's picks wait for the user's approval and an AI never changes an existing item's text. A file that does not parse refuses the whole import. The answer counts what happened",
			})
			.input(CvImportInput)
			.output(CvImportOutput),
		html: read
			.route({
				method: "GET",
				path: "/cv/html",
				summary:
					"Render a CV (id; or a snapshot of it with snapshot, or by snapshotId) as one static HTML page, in the template asked for (site or classic) or the CV's own. Picks an AI added are in and picks it removed are out, as if the user had approved them",
			})
			.input(CvHtmlInput)
			.output(CvText),
		text: read
			.route({
				method: "GET",
				path: "/cv/text",
				summary:
					"Render a CV (id; or a snapshot of it with snapshot, or by snapshotId) as plain text",
			})
			.input(CvTextInput)
			.output(CvText),
	},

	// Gmail through gws (SM5). An AI cannot send, search the mailbox or link a
	// thread: `mail.send`, `mail.search` and `mail.link` are attended only (S43).
	// An AI reads only the threads the user linked.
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
					"Write or change a draft message for a submission: to and cc (bare addresses), subject, plain-text body, and threadId (a linked thread's ID) to reply in it. Without draftId it makes a new draft. The draft stays in the app; the user reviews and sends it on the submission's page, you cannot send. A draft the user wrote is changed only with overwrite true",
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
					"Delete a draft that was not sent; cannot be undone. A sent draft stays as the record, and a draft the user wrote is refused to an AI caller",
			})
			.input(MailDraftRefInput)
			.output(NoOutput),
		// The user's click on the page: not a chat or MCP tool.
		send: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/submissions/{id}/drafts/{draftId}/send",
				summary:
					"Send a draft from the user's Gmail, in its thread when it has one, and record it as sent; page and CLI only",
			})
			.input(MailDraftRefInput)
			.output(MailDraft),
		// The user's check in Gmail after a send that ended without an answer.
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
					"Start an agent run with its inputs (a list of name and value, as text). It runs on the worker in the background; this returns the run at once, in status running. Tell the user to watch it on the Agents tab of the page (#agents). Refused when running agents is turned off",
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
		// Sandbox chats (docs/designs/substrate-agents.md): one agent per ax
		// sandbox, under AGENTS_RUNTIME=substrate. An agent in a sandbox uses
		// none of these; it has only its MCP tools.
		chats: {
			create: write
				.route({
					method: "POST",
					path: "/agents/chats",
					summary:
						"Start a sandbox chat: an agent in its own ax sandbox (AGENTS_RUNTIME=substrate), with a first message. Without agent it is a blank chat with only a harness (page and CLI only). Returns the chat at once, in state starting; tell the user to watch it at #agents/<id>",
				})
				.input(AgentChatCreateInput)
				.output(AgentChat),
			send: write
				.route({
					method: "POST",
					path: "/agents/chats/{id}/messages",
					summary:
						"Queue a message to a sandbox chat; it runs after the messages before it. Refused for a chat that is deleted or being deleted",
				})
				.input(AgentChatSendInput)
				.output(AgentChatMessage),
			// A retry may do again what the failed attempt did (files, commands,
			// app writes): a person decides, not chat or MCP (S74).
			retry: write
				.meta({ effect: "write", attendedOnly: true })
				.route({
					method: "POST",
					path: "/agents/chats/{id}/messages/{messageId}/retry",
					summary:
						"Run a failed or stopped message of a sandbox chat again, as a new attempt at the end of the queue. What the failed attempt did in the sandbox or the app stays; a retry may do it again",
				})
				.input(AgentChatRetryInput)
				.output(AgentChatMessage),
			stop: write
				.route({
					method: "POST",
					path: "/agents/chats/{id}/stop",
					summary:
						"Stop the turn a sandbox chat is running: the agent's process ends, the message is stopped and the agent forgets it; what it did stays, and queued messages run after it",
				})
				.input(ById)
				.output(AgentChat),
			pause: write
				.route({
					method: "POST",
					path: "/agents/chats/{id}/pause",
					summary:
						"Pause a sandbox chat: a running turn is stopped and the sandbox is suspended, freeing its place; its files and memory stay. Messages sent meanwhile wait until Continue",
				})
				.input(ById)
				.output(AgentChat),
			continue: write
				.route({
					method: "POST",
					path: "/agents/chats/{id}/continue",
					summary:
						"Bring a paused or failed sandbox chat back up (refused when the sandboxes are all in use); its queued messages then run",
				})
				.input(ById)
				.output(AgentChat),
			list: read
				.route({
					method: "GET",
					path: "/agents/chats",
					summary:
						"List sandbox chats, newest first, of one agent, one submission or one state, or all but the deleted ones; with the change feed's cursor",
				})
				.input(AgentChatListInput)
				.output(AgentChatListOutput),
			get: read
				.route({
					method: "GET",
					path: "/agents/chats/{id}",
					summary:
						"Read a sandbox chat: its state, every message in order with each reply's thinking, text and tool calls, and the chats it started",
				})
				.input(ById)
				.output(AgentChatDetail),
			// Destroys the sandbox's files and the agents under it, which the
			// app cannot restore: a person deletes, not chat or MCP.
			delete: write
				.meta({ effect: "write", attendedOnly: true })
				.route({
					method: "DELETE",
					path: "/agents/chats/{id}",
					summary:
						"Delete a sandbox chat, its sandbox and every chat it started; the transcript goes too and a tombstone stays",
				})
				.input(ById)
				.output(AgentChatDeleteOutput),
		},
	},

	// The study section (ST2): topic pages of study blocks, sources, cards
	// with FSRS, demand from the tracker and interview dates. Open to MCP and
	// the chat (L16) except the deletes and the progress reset.
	study: {
		catalog: read
			.route({
				method: "GET",
				path: "/study/catalog",
				summary:
					"How to write a study page: the page shape, the blocks (Summary, Sources, Deck, Check, Clip, Playlist, Reading, Drill, Diagram) and their fields, the why.ref grammar, the order of calls (study.putSources, study.setDemand, study.putDataset for a drill, study.addCards, study.putPage), every refusal code and examples; with the JSON Schema of a stored page and of a drill's dataset. Read it before writing a page",
			})
			.input(NoInput)
			.output(StudyCatalogOutput),
		listSources: read
			.route({
				method: "GET",
				path: "/study/sources",
				summary:
					"List the study sources (the citations of pages, checks, clips and cards), optionally of one tier: primary (official docs, specs), curated (talks, books, good blogs) or anecdotal (forums)",
			})
			.input(StudyListSourcesInput)
			.output(StudySourcesOutput),
		putSources: write
			.route({
				method: "POST",
				path: "/study/sources",
				summary:
					"Add or update up to 50 study sources by URL (normalized: lower-case host, no fragment, no utm_*, no trailing slash), all or nothing; returns them with their IDs. LinkedIn is refused; reddit, glassdoor and blind can only be anecdotal; a FOSDEM talk page (fosdem.org is stored as archive.fosdem.org) or an InfoQ presentation is curated at most; a source that live cards or a stored page need keeps its tier",
			})
			.input(StudyPutSourcesInput)
			.output(StudySourcesOutput),
		putDataset: write
			.route({
				method: "POST",
				path: "/study/datasets",
				summary:
					"Add a drill's scenario data (kind series: a time axis on the scenario's own clock, up to 8 series, markers and log lines; see study.catalog's datasetSchema), or replace the title and data of one by name. A dataset a stored page's drill uses is refused (dataset_in_use: put it under a new name and point the drill at it), and a dataset's kind never changes. All or nothing; a refusal lists every problem",
			})
			.input(StudyPutDatasetInput)
			.output(StudyDatasetOutput),
		listDatasets: read
			.route({
				method: "GET",
				path: "/study/datasets",
				summary:
					"List the drill datasets without their data: name, title, kind, the axis' points, the series keys, how many log lines, and usedBy (the topics whose current page has a drill on it)",
			})
			.input(StudyListDatasetsInput)
			.output(StudyListDatasetsOutput),
		transcript: read
			.route({
				method: "POST",
				path: "/study/transcript",
				summary:
					"Read a FOSDEM talk's subtitles (2025 or later) to cut a clip: give the talk's .av1.webm, .mp4 or .vtt address on video.fosdem.org as its talk page links it, and optionally a window from and to in whole seconds. Returns the talk (year, room to copy into the clip, slug, talkUrl to put in study.putSources as curated), whether the video files exist (write no clip when both are false), and the cues that start in the window (seconds to 0.1), cut at 1,500 cues or 60,000 characters (truncated; call again with from: nextFrom, whole seconds, and every cue comes back once; a single cue longer than the cap comes back cut). The subtitles are machine-made: they choose the span and are never quoted as fact. POST because it calls out: one talk at a time, at least 1 s between requests to FOSDEM, simultaneous calls on one talk share its fetch, cached for 30 minutes. NOT_FOUND no_subtitles when the talk has no subtitle file (no clip from it), BAD_REQUEST transcript_refused for any other address, a year before 2025 or from not before to, BAD_GATEWAY transcript_failed when FOSDEM does not answer as expected, TOO_MANY_REQUESTS transcript_busy after 30 distinct talks fetched in the last hour (a talk already read still answers)",
			})
			.input(StudyTranscriptInput)
			.output(StudyTranscriptOutput),
		setDemand: write
			.route({
				method: "POST",
				path: "/study/demand",
				summary:
					"Create study topics that do not exist and replace each listed topic's demand: the submissions (tracker IDs) that ask for it, each with the line of the posting that does (quote). Up to 50 topics, all or nothing; an unknown submission is refused",
			})
			.input(StudySetDemandInput)
			.output(StudyTopicsOutput),
		setInterview: write
			.route({
				method: "POST",
				path: "/study/interviews",
				summary:
					"Set when a submission's next interview is (at, an ISO time with offset), optionally tied to one of its tracker stages; at null clears it. One upcoming interview per submission; the session puts its topics first in the 14 days before it",
			})
			.input(StudySetInterviewInput)
			.output(StudySetInterviewOutput),
		company: read
			.route({
				method: "GET",
				path: "/study/companies/{companyId}",
				summary:
					"The company war room: the company, its linked applications (at most 50) with their real stage rows, interview (kind, covers, picked stories), debriefs, readiness and the company-brief note section; the topics the open roles share, every question asked in the user's debriefs, reviewed stories for the next round, what a 12-minute session scoped to the company holds, and the people. Only what the data holds: no predicted stage, nothing filled in when missing. With no linked application, candidates lists the unlinked ones with the same company name",
			})
			.input(StudyCompanyInput)
			.output(StudyCompany),
		// The user's own report of an interview: page and CLI only.
		debrief: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/study/debriefs",
				summary:
					"Record what the user was asked in an interview round (kind, the day held, not after today) and how each question went (nailed, shaky, blanked), each optionally tagged with a topic; advanceStage also moves the application to the stage the round implies, dated that day. Page and CLI only",
			})
			.input(StudyDebriefInput)
			.output(StudyDebriefOutput),
		updateDebrief: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "PUT",
				path: "/study/debriefs/{id}",
				summary:
					"Replace a debrief whole, its questions included; page and CLI only",
			})
			.input(StudyUpdateDebriefInput)
			.output(StudyDebriefOutput),
		deleteDebrief: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "DELETE",
				path: "/study/debriefs/{id}",
				summary: "Delete a debrief and its questions; page and CLI only",
			})
			.input(ById)
			.output(NoOutput),
		listDebriefs: read
			.route({
				method: "GET",
				path: "/study/debriefs",
				summary:
					"List the user's debriefs (newest round first), of one submission or of a company's applications, or all: kind, the day held, the note and each question with its outcome and topic slug (null when untagged). A question asked in an interview outranks a posting as demand evidence",
			})
			.input(StudyListDebriefsInput)
			.output(StudyListDebriefsOutput),
		tagQuestion: write
			.route({
				method: "POST",
				path: "/study/debriefs/questions/{questionId}/tag",
				summary:
					"Tag a debrief question with a study topic. MCP, chat and agents may tag only an untagged question (already_tagged); the text and the outcome never change",
			})
			.input(StudyTagQuestionInput)
			.output(StudyTagQuestionOutput),
		suggestTopics: read
			.route({
				method: "GET",
				path: "/study/suggest",
				summary:
					"Suggest up to 3 study topics for a question asked in an interview, by the words it shares with each topic's slug, title and demand quotes (no AI), each with the words matched",
			})
			.input(StudySuggestTopicsInput)
			.output(StudySuggestTopicsOutput),
		pickStories: write
			.route({
				method: "POST",
				path: "/study/interviews/stories",
				summary:
					"Pick 0 to 3 reviewed stories for a submission's interview, in order, replacing the picks; the interview must be set (interview_unknown) and a draft is refused (story_unreviewed)",
			})
			.input(StudyPickStoriesInput)
			.output(StudyPickStoriesOutput),
		addProbes: write
			.route({
				method: "POST",
				path: "/study/probes",
				summary:
					"Add up to 15 probes, all or nothing: a question an interviewer may ask about one of the user's own CV lines (a bullet, experience, project, highlight or summary that a CV picks and that the user wrote or accepted), with 2 to 5 points a strong answer covers (what to say, never facts about the user). At most 5 live probes per item, no repeated question; AI callers may add 15 a day in all",
			})
			.input(StudyAddProbesInput)
			.output(StudyProbesOutput),
		listProbes: read
			.route({
				method: "GET",
				path: "/study/probes",
				summary:
					"List the live probes with their CV lines as they are now, of one CV item or all; stale=yes lists those whose CV line changed since they were written (rewrite: add a new probe, then study.retireProbe)",
			})
			.input(StudyListProbesInput)
			.output(StudyProbesOutput),
		retireProbe: write
			.route({
				method: "POST",
				path: "/study/probes/{id}/retire",
				summary:
					"Retire a probe: it leaves sessions and lists; its practice stays",
			})
			.input(ById)
			.output(StudyProbeOutput),
		practice: write
			.route({
				method: "POST",
				path: "/study/practice",
				summary:
					"Record a practice of a reviewed story or a live probe: the points said (covered: a story's STAR parts 0 to 3, a probe's points) and the user's own grade (nailed, shaky, blanked). Only the page and the CLI record it: MCP, chat and agents are answered with recorded false",
			})
			.input(StudyPracticeInput)
			.output(StudyPracticeOutput),
		listCards: read
			.route({
				method: "GET",
				path: "/study/cards",
				summary:
					"List study cards with their FSRS state, of one topic or all; live cards by default (retired: yes for retired ones, all for both)",
			})
			.input(StudyListCardsInput)
			.output(StudyCardsOutput),
		addCards: write
			.route({
				method: "POST",
				path: "/study/cards",
				summary:
					"Create up to 20 flash cards (topic, front, back, a primary source), all or nothing; returns their IDs for a Deck block. A card is never edited: to change one, add a new card and call study.retireCard with replacedBy. AI callers may add 20 cards a day in all",
			})
			.input(StudyAddCardsInput)
			.output(StudyCardsOutput),
		retireCard: write
			.route({
				method: "POST",
				path: "/study/cards/{id}/retire",
				summary:
					"Retire a card. With replacedBy (a live card of the same topic) the new card takes its place in every deck; without it the card leaves its decks (an emptied deck leaves the page). Each changed page gets a new version",
			})
			.input(StudyRetireCardInput)
			.output(StudyRetireCardOutput),
		deleteCard: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "DELETE",
				path: "/study/cards/{id}",
				summary:
					"Delete a card with its reviews, taking it out of its decks with a new page version; page and CLI only",
			})
			.input(ById)
			.output(NoOutput),
		getPage: read
			.route({
				method: "GET",
				path: "/study/topics/{topic}/page",
				summary:
					"Read a topic's page (or an earlier version) with its cards, sources, the chip each block shows, the last answer to each block and the blocks changed since the previous version",
			})
			.input(StudyGetPageInput)
			.output(StudyPage),
		putPage: write
			.route({
				method: "PUT",
				path: "/study/topics/{topic}/page",
				summary:
					"Write a topic's whole page (see study.catalog). Every rule is checked; a refusal lists every problem at once and the page keeps its last good version. expectedVersion: the version you read (null: the page must be new). AI callers may create 3 new pages a day in all",
			})
			.input(StudyPutPageInput)
			.output(StudyPage),
		patchPage: write
			.route({
				method: "PATCH",
				path: "/study/topics/{topic}/page",
				summary:
					"Change part of a topic's page with JSON Patch ops (add, remove, replace, test) on paths under /elements/, then check the whole page as study.putPage does. A missing path or an index past the end is refused",
			})
			.input(StudyPatchPageInput)
			.output(StudyPage),
		deletePage: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "DELETE",
				path: "/study/topics/{topic}/page",
				summary:
					"Delete a topic's page with its versions, answers and block flags; page and CLI only",
			})
			.input(StudyTopicInput)
			.output(NoOutput),
		listTopics: read
			.route({
				method: "GET",
				path: "/study/topics",
				summary:
					"List the study topics, highest score first: demand (how many applications in play ask for it, as N of M), mastery (0 to 1, null before any study), score (demand × gap × urgency), page version, live, new and due cards, and the nearest interview",
			})
			.input(NoInput)
			.output(StudyListTopicsOutput),
		progress: read
			.route({
				method: "GET",
				path: "/study/progress",
				summary:
					"Study progress per topic (or one): mastery, live, new and due cards and lapses, the checks whose latest answer was wrong, and when the topic was last studied",
			})
			.input(StudyProgressInput)
			.output(StudyProgressOutput),
		nextSession: read
			.route({
				method: "GET",
				path: "/study/session",
				summary:
					"The next study session for a number of minutes (1 to 60, 12 by default): due cards first (at most 60% of the time when new cards, a clip or checks would fill the rest), then the topics of the nearest interview in 14 days (those a debrief marked blanked, then shaky, first), weakest first, then the rest by score: new cards, a clip, checks, and with an interview within 7 days one story or CV probe per 12 minutes. companyId or submissionId scope it to those applications' topics and interview; preset mock (20 minutes by default) is a mock interview: no flash cards, the mix of the round kind (round, else the interview's). Nothing is stored; the same data and clock give the same items",
			})
			.input(StudyNextSessionInput)
			.output(StudySession),
		grade: write
			.route({
				method: "POST",
				path: "/study/cards/{id}/grade",
				summary:
					"Grade a card again, hard, good or easy; FSRS sets its next due date. With session, a repeated grade of the same pass (0 the first showing, 1 the re-show after Again) records nothing new. Returns next, the due date of each grade for the card as graded. A retired card is refused. An AI caller's grade (chat, MCP, an agent) is not recorded: the card does not move and recorded is false",
			})
			.input(StudyGradeInput)
			.output(StudyGradeOutput),
		answer: write
			.route({
				method: "POST",
				path: "/study/topics/{topic}/page/blocks/{block}/answers",
				summary:
					"Answer a check (choice, numeric, order, or an exercise: sql with a query, manifest with YAML, shell with the answer text and the lines typed), mark a clip watched or skipped, or send a drill run (choices: the option picked at each step, start to end; the verdict scores it against the rubric); the verdict comes from the block's own checker, against the page version given (or the current one). A sql query runs on the check's dataset in the server's sandboxed SQL engine; when it is wrong, the check's pitfalls run too and a matching one gives a hint. An answer the check cannot grade is refused as bad_answer and not recorded (a query that fails or times out: query_failed, query_timeout; YAML that does not parse: yaml_invalid). TOO_MANY_REQUESTS engine_busy when the SQL engine's queue is full or the caller's budget is used up (60 queries a minute for the user; 30 for AI callers together, who also hold at most half the queue); SERVICE_UNAVAILABLE engine_unavailable when the server runs no SQL engine, or (with retry: true, nothing recorded) when the engine did not start within 30 s; try again then. An AI caller's answer (chat, MCP, an agent) gets its verdict but is not recorded (recorded is false): it never counts toward mastery, evidence or the score",
			})
			.input(StudyAnswerInput)
			.output(StudyAnswerOutput),
		runExercise: read
			.route({
				method: "POST",
				path: "/study/run",
				summary:
					"Run a query on a sql check's dataset and see its own rows (at most 50 of up to 1,000), not compared with the expected result and not recorded: as often as you like, within the engine's budget (60 queries a minute for the user; 30 for AI callers together). One SELECT, WITH … SELECT, VALUES or TABLE, read only, in a fresh in-memory Postgres holding only the dataset; stopped after 4 s. A query that fails comes back as error (query_failed with Postgres's message and position, or query_timeout), not as a refusal. BAD_REQUEST wrong_kind for a block that is not a sql check; TOO_MANY_REQUESTS engine_busy; SERVICE_UNAVAILABLE engine_unavailable (with retry: true when the engine did not start within 30 s; the 4 s starts once it has)",
			})
			.input(StudyRunExerciseInput)
			.output(StudyRunExerciseOutput),
		flag: write
			.route({
				method: "POST",
				path: "/study/flags",
				summary:
					"Flag a card (cardId) or a page block (topic and block) as wrong, with an optional note. A flag resolves itself when the card is retired or the block changes",
			})
			.input(StudyFlagInput)
			.output(z.object({ flag: FlagView })),
		listFlags: read
			.route({
				method: "GET",
				path: "/study/flags",
				summary:
					"List study flags: open ones by default (open: no for resolved ones, all for both), each with its topic, card or block, note and how it was resolved",
			})
			.input(StudyListFlagsInput)
			.output(StudyFlagsOutput),
		home: read
			.route({
				method: "GET",
				path: "/study/home",
				summary:
					"The study home screen: today, the nearest interview, what 5, 12 and 30 minutes would hold, readiness per application, the ranked topics, minutes studied in the last 14 days and the counts",
			})
			.input(NoInput)
			.output(StudyHome),
		library: read
			.route({
				method: "GET",
				path: "/study/library",
				summary:
					"Every entry of the study section, like blog posts: each topic page and each piece on it (deck, check, exercise, drill, diagram, clip, playlist, reading), and the war rooms and night-before sheets, with kind, a one-line summary from the block's own text, topic, chip, when it was added and last changed (from the page's revisions), minutes, state (new, notTried, inProgress, due, done), score, starred and where Start goes. Filters kind (a group), topic, starred, new, since (a local day), q; sort newest, hot, due or shortest; limit and offset. counts are for the unfiltered set",
			})
			.input(StudyLibraryInput)
			.output(StudyLibraryOutput),
		star: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/study/stars",
				summary:
					"Star or unstar a study entry (its id from study.library); a starred entry stays on the home's Starred list. Starring an id that is not an entry is NOT_FOUND. Page and CLI only",
			})
			.input(StudyStarInput)
			.output(StudyStarOutput),
		setHomeLayout: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "PUT",
				path: "/study/home/layout",
				summary:
					"Save which components the study home shows, in which order, and which are pinned to the top: highlight, upNext, new, hot, starred, byKind, readiness, history. Unknown ids and duplicates are dropped, missing ones appended (on), pinned ones moved first. Page and CLI only",
			})
			.input(StudySetHomeLayoutInput)
			.output(HomeLayout),
		resetProgress: write
			.meta({ effect: "write", attendedOnly: true })
			.route({
				method: "POST",
				path: "/study/progress/reset",
				summary:
					"Delete the reviews and answers of a topic (or of all) and put its cards back to new; page and CLI only",
			})
			.input(StudyResetProgressInput)
			.output(StudyResetProgressOutput),
	},

	// Reading one web page through Firecrawl Local (L13, ST3), for the study
	// update skill. Open to MCP, chat and agents; LinkedIn is never read.
	pages: {
		read: read
			.route({
				method: "POST",
				path: "/pages/read",
				summary:
					"Read one public web page (official docs, a talk's page, an engineering blog) through Firecrawl Local and return it as markdown with its title and final address, cut at 60,000 characters (truncated: true). POST because it calls out. Refuses LinkedIn addresses (linkedin.com, lnkd.in) without any connection, and addresses that are not http or https or not public (localhost, private and loopback addresses, names with no dot). Answers PRECONDITION_FAILED when Firecrawl is not configured and BAD_GATEWAY when it does not answer. One page per call; nothing is saved",
			})
			.input(PagesReadInput)
			.output(PagesReadOutput),
	},
};

export type Contract = typeof contract;
