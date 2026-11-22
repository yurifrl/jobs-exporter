/**
 * A throwaway database for tests, on the Postgres named by
 * `TEST_DATABASE_URL`, for example
 *   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
 * Each caller gets its own database with the tables created from the
 * packages' Drizzle tables (no migration files), and drops it afterwards.
 * Used by tests only.
 */
import { postingClassifications } from "@exporter/classify";
import { companies, companyPeople } from "@exporter/companies";
import {
	cvItems,
	cvRevisionItems,
	cvRevisions,
	cvVersions,
} from "@exporter/cv";
import { mailDrafts, submissionThreads } from "@exporter/mail";
import { jobs, postingOrigins, postings } from "@exporter/postings";
import { profileEntries, profileEntryValues } from "@exporter/profile";
import { plugins, runs } from "@exporter/runs";
import { searches, searchPostings } from "@exporter/searches";
import {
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
	plugins,
	searches,
	searchPostings,
	jobs,
	postings,
	postingOrigins,
	postingClassifications,
	companies,
	companyPeople,
	submissions,
	submissionStages,
	submissionFields,
	submissionFieldOptions,
	submissionFieldValues,
	profileEntries,
	profileEntryValues,
	cvItems,
	cvVersions,
	cvRevisions,
	cvRevisionItems,
	submissionThreads,
	mailDrafts,
};

/** Creates the tables in an empty database. */
export async function createTables(db: PostgresJsDatabase): Promise<void> {
	const statements = await generateMigration(
		generateDrizzleJson({}),
		generateDrizzleJson(TABLES),
	);
	for (const statement of statements) {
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
					"truncate runs, plugins, searches, search_postings, jobs, postings, posting_origins, posting_classifications, companies, company_people, submissions, submission_stages, submission_fields, submission_field_options, submission_field_values, profile_entries, profile_entry_values, cv_items, cv_versions, cv_revisions, cv_revision_items, submission_threads, mail_drafts restart identity cascade",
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
