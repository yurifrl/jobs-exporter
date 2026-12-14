/**
 * A throwaway database for tests, on the Postgres named by
 * `TEST_DATABASE_URL`, for example
 *   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
 * Each caller gets its own database with the tables created from the
 * packages' Drizzle tables and the views from `POSTINGS_VIEWS_SQL` (no
 * migration files; `views.test.ts` in @exporter/store checks the views match
 * the migration), and drops it afterwards.
 * Used by tests only.
 */
import {
	agentChatMessages,
	agentChatParts,
	agentChatRequests,
	agentChatSeq,
	agentChats,
	agentRunInputs,
	agentRunSteps,
	agentRuns,
} from "@exporter/agents";
import { postingClassifications } from "@exporter/classify";
import { companies, companyPeople } from "@exporter/companies";
import {
	cvItems,
	cvItemTags,
	cvPicks,
	cvRevisionItems,
	cvRevisions,
	cvVersions,
} from "@exporter/cv";
import {
	filterDismissals,
	filterPostings,
	filterSourceSets,
	filters,
} from "@exporter/filters";
import { mailDrafts, submissionThreads } from "@exporter/mail";
import {
	jobs,
	postingOrigins,
	rawPostings,
	rawRetention,
} from "@exporter/postings";
import {
	profileEntries,
	profileEntryValues,
	profileStories,
	profileStoryDrafts,
} from "@exporter/profile";
import { plugins, runBudget, runs, sources } from "@exporter/runs";
import { POSTINGS_VIEWS_SQL } from "@exporter/store";
import {
	studyAttempts,
	studyCards,
	studyDatasets,
	studyDebriefQuestions,
	studyDebriefs,
	studyFlags,
	studyHomeLayout,
	studyInterviewStories,
	studyInterviews,
	studyPageRevisions,
	studyPages,
	studyPractice,
	studyProbes,
	studyReviews,
	studySources,
	studyStars,
	studyTopics,
} from "@exporter/study";
import {
	submissionAttempts,
	submissionFieldOptions,
	submissionFields,
	submissionFieldValues,
	submissionStages,
	submissions,
} from "@exporter/submissions";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/** Every table the API reads or writes. */
export const TABLES = {
	runs,
	runBudget,
	plugins,
	filters,
	filterPostings,
	filterDismissals,
	filterSourceSets,
	sources,
	jobs,
	rawPostings,
	rawRetention,
	postingOrigins,
	postingClassifications,
	companies,
	companyPeople,
	submissions,
	submissionStages,
	submissionFields,
	submissionAttempts,
	submissionFieldOptions,
	submissionFieldValues,
	profileEntries,
	profileEntryValues,
	profileStories,
	profileStoryDrafts,
	cvItems,
	cvItemTags,
	cvPicks,
	cvVersions,
	cvRevisions,
	cvRevisionItems,
	submissionThreads,
	mailDrafts,
	agentRuns,
	agentRunInputs,
	agentRunSteps,
	agentChatSeq,
	agentChats,
	agentChatMessages,
	agentChatParts,
	agentChatRequests,
	studyTopics,
	studyInterviews,
	studySources,
	studyPages,
	studyPageRevisions,
	studyCards,
	studyReviews,
	studyAttempts,
	studyFlags,
	studyDatasets,
	studyDebriefs,
	studyDebriefQuestions,
	studyInterviewStories,
	studyProbes,
	studyPractice,
	studyStars,
	studyHomeLayout,
};

/** Creates the tables, then the views over them, in an empty database. */
export async function createTables(db: PostgresJsDatabase): Promise<void> {
	const statements = await generateMigration(
		generateDrizzleJson({}),
		generateDrizzleJson(TABLES),
	);
	for (const statement of statements) {
		await db.execute(sql.raw(statement));
	}
	for (const statement of POSTINGS_VIEWS_SQL) {
		await db.execute(sql.raw(statement));
	}
}

export type TestDatabase = {
	db: PostgresJsDatabase;
	/** Empties every table. */
	reset: () => Promise<void>;
	/** Closes the connection and drops the database. */
	drop: () => Promise<void>;
};

export async function createTestDatabase(
	url: string,
	name: string,
): Promise<TestDatabase> {
	const admin = () => postgres(url, { max: 1, onnotice: () => {} });
	const setup = admin();
	await setup.unsafe(`drop database if exists ${name} with (force)`);
	await setup.unsafe(`create database ${name}`);
	await setup.end();

	const client = postgres(url, {
		max: 4,
		onnotice: () => {},
		database: name,
	});
	const db = drizzle(client);
	await createTables(db);

	return {
		db,
		async reset() {
			await db.execute(
				sql.raw(
					"truncate runs, run_budget, plugins, sources, filter_source_sets, filters, filter_postings, filter_dismissals, jobs, raw_postings, raw_retention, posting_origins, posting_classifications, companies, company_people, submissions, submission_stages, submission_fields, submission_attempts, submission_field_options, submission_field_values, profile_entries, profile_entry_values, cv_items, cv_item_tags, cv_picks, cv_versions, cv_revisions, cv_revision_items, submission_threads, mail_drafts, agent_runs, agent_run_inputs, agent_run_steps, agent_chats, agent_chat_messages, agent_chat_parts, agent_chat_requests, study_topics, study_interviews, study_sources, study_pages, study_page_revisions, study_cards, study_reviews, study_attempts, study_flags, study_datasets, study_debriefs, study_debrief_questions, study_interview_stories, study_probes, study_practice, study_stars, study_home_layout, profile_stories, profile_story_drafts restart identity cascade",
				),
			);
		},
		async drop() {
			await client.end({ timeout: 5 });
			const teardown = admin();
			await teardown.unsafe(`drop database if exists ${name} with (force)`);
			await teardown.end();
		},
	};
}
