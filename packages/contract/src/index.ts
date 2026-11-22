import { oc } from "@orpc/contract";
import * as z from "zod";
import type { OperationMeta } from "./effect.ts";
import {
	AddStageInput,
	AttachCvInput,
	Budget,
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
	CvCreateVersionInput,
	CvHtmlInput,
	CvImportInput,
	CvImportOutput,
	CvItemsOutput,
	CvListItemsInput,
	CvRefreshOutput,
	CvRemoveVersionItemInput,
	CvRenderInput,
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
	LinkedThread,
	MailDraft,
	MailDraftRefInput,
	MailDraftsOutput,
	MailLinkInput,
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
					"List the pool of CV items (header lines, summaries, skills, experiences, projects, bullets, highlights), optionally one kind; archived items are hidden unless archived is yes or all",
			})
			.input(CvListItemsInput)
			.output(CvItemsOutput),
		setItems: write
			.route({
				method: "POST",
				path: "/cv/items",
				summary:
					"Add or change up to 200 items of the CV pool: an item with id is changed, one without is created (kind required; a bullet needs parentId, an experience or project). Do not edit the pool unless Yuri asked; edit a version instead",
			})
			.input(CvSetItemsInput)
			.output(CvItemsOutput),
		deleteItem: write
			.route({
				method: "DELETE",
				path: "/cv/items/{id}",
				summary:
					"Delete an item of the CV pool, and its bullets; versions keep their copies; cannot be undone",
			})
			.input(ById)
			.output(NoOutput),
		listVersions: read
			.route({
				method: "GET",
				path: "/cv/versions",
				summary:
					"List the CV versions with their newest revision, whether it is frozen and the linked submission",
			})
			.input(NoInput)
			.output(CvVersionsOutput),
		getVersion: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}",
				summary:
					"Get a CV version with the items of its newest revision, or of the revision number asked for; each item has its effective values, the fields Yuri edited and the pool's base text",
			})
			.input(CvVersionGetInput)
			.output(CvVersion),
		createVersion: write
			.route({
				method: "POST",
				path: "/cv/versions",
				summary:
					"Make a CV version by picking pool items (itemIds, in order; bullets of a picked experience or project come too unless withBullets is false), or as a copy of another version's newest revision (fromVersionId). To tailor a CV for a submission, copy a version with fromVersionId and submissionId, edit the copy with cv.setVersionItems and tell Yuri to review it on the page",
			})
			.input(CvCreateVersionInput)
			.output(CvVersion),
		updateVersion: write
			.route({
				method: "PATCH",
				path: "/cv/versions/{id}",
				summary:
					"Rename a CV version, link it to a submission (null clears), or change the section titles and the minimum skill weight of its newest revision",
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
					"Change a CV version's newest revision (a frozen one is copied first): per entry, id edits an item (a value is an edit, null removes the edit), itemId adds a pool item, kind adds an item that exists only in this version. Up to 200 entries; exactly one of id, itemId, kind each",
			})
			.input(CvSetVersionItemsInput)
			.output(CvVersion),
		removeVersionItem: write
			.route({
				method: "DELETE",
				path: "/cv/versions/{id}/items/{itemId}",
				summary:
					"Remove an item, and its bullets, from a CV version's newest revision (a frozen one is copied first); itemId is the item's ID in that revision; the pool keeps it",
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
		exportYaml: read
			.route({
				method: "GET",
				path: "/cv/versions/{id}/yaml",
				summary:
					"Export a CV version's revision (the newest by default) as YAML in the shape of the site's cv.yml, with the effective values",
			})
			.input(CvRenderInput)
			.output(CvText),
		importYaml: write
			.route({
				method: "POST",
				path: "/cv/yaml",
				summary:
					"Import YAML text into the CV pool. The shape of the site's cv.yml (needs name) adds its pieces to the pool and makes a version of them; the shape of cv_archive.yml only adds to the pool. A piece already in the pool is not added again; a file that does not parse refuses the whole import",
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

	// Gmail through gws (SM5). An AI cannot send: `mail.send` is attended only
	// and an AI cannot run a free search of the mailbox (S43).
	mail: {
		search: read
			.route({
				method: "POST",
				path: "/submissions/{id}/mail/search",
				summary:
					"Find the Gmail threads of a submission, with the search the app builds from the company name and the people's email addresses (POST because it calls Gmail). Each result says whether it is already linked; link the ones that belong with mail.link. A custom query is for the page and the CLI only",
			})
			.input(MailSearchInput)
			.output(MailSearchOutput),
		link: write
			.route({
				method: "POST",
				path: "/submissions/{id}/threads",
				summary:
					"Link a Gmail thread (gmailThreadId, from mail.search) to a submission; a thread already linked is returned as it is. Say which threads you linked",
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
					"Delete a draft that was not sent; cannot be undone. A sent draft stays as the record",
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
};

export type Contract = typeof contract;
