// Runs against a real Postgres when TEST_DATABASE_URL is set, and is skipped
// otherwise. TEST_DATABASE_URL must be a superuser address on a throwaway
// server (any database on it): each run creates its own empty database and
// read-only role (created by `migrate`), and drops both at the end. For
// example, against the database from `bun run db:up`:
//
//   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres bun run test

import { randomBytes } from "node:crypto";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate as applyMigrations } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	migrate,
	READONLY_EXCLUDED,
	READONLY_GRANTS,
	READONLY_HIDDEN,
} from "./migrate.ts";

const TEST_URL = process.env.TEST_DATABASE_URL?.trim();

/** The single row a query returned. */
function one<T>(rows: readonly T[]): T {
	const [row] = rows;
	if (row === undefined) throw new Error("the query returned no row");
	return row;
}

describe.skipIf(!TEST_URL)("migrations on a real database", () => {
	const suffix = randomBytes(4).toString("hex");
	const database = `exporter_test_${suffix}`;
	const role = `exporter_ro_test_${suffix}`;
	// Quotes and a backslash: the password must reach Postgres as a value.
	const rolePassword = `${randomBytes(12).toString("hex")}'";\\x`;

	let admin: postgres.Sql;
	let owner: postgres.Sql;
	let readonly: postgres.Sql;
	let env: Record<string, string>;

	beforeAll(async () => {
		const base = new URL(TEST_URL as string);
		admin = postgres(base.href, { max: 1, onnotice: () => {} });
		await admin`CREATE DATABASE ${admin(database)}`;

		const ownerUrl = new URL(base.href);
		ownerUrl.pathname = `/${database}`;
		const readonlyUrl = new URL(ownerUrl.href);
		readonlyUrl.username = role;
		readonlyUrl.password = rolePassword;

		owner = postgres(ownerUrl.href, { max: 1, onnotice: () => {} });
		// The role's read-only default is switched off for this session, so
		// that a refused write shows the grants hold on their own.
		readonly = postgres(readonlyUrl.href, {
			max: 1,
			onnotice: () => {},
			// As a startup option: postgres.js drops a `false` value.
			connection: { options: "-c default_transaction_read_only=off" },
		});
		env = {
			DATABASE_URL: ownerUrl.href,
			DATABASE_READONLY_URL: readonlyUrl.href,
		};
	});

	afterAll(async () => {
		await readonly?.end({ timeout: 5 });
		await owner?.end({ timeout: 5 });
		if (admin) {
			await admin`DROP DATABASE IF EXISTS ${admin(database)} WITH (FORCE)`;
			await admin`DROP ROLE IF EXISTS ${admin(role)}`;
			await admin.end({ timeout: 5 });
		}
	});

	it("apply on an empty database, and again without change", async () => {
		await migrate(env);
		const tables = await owner<{ table_name: string; table_type: string }[]>`
			SELECT table_name, table_type FROM information_schema.tables
			WHERE table_schema = 'public' ORDER BY table_name`;
		// Sorted on both sides, so the test does not depend on the server's
		// collation.
		expect(tables.map((t) => `${t.table_name} ${t.table_type}`).sort()).toEqual(
			[
				"agent_chat_messages BASE TABLE",
				"agent_chat_parts BASE TABLE",
				"agent_chat_requests BASE TABLE",
				"agent_chats BASE TABLE",
				"agent_run_inputs BASE TABLE",
				"agent_run_steps BASE TABLE",
				"agent_runs BASE TABLE",
				"companies BASE TABLE",
				"company_people BASE TABLE",
				"cv_item_tags BASE TABLE",
				"cv_items BASE TABLE",
				"cv_picks BASE TABLE",
				"cv_revision_items BASE TABLE",
				"cv_revisions BASE TABLE",
				"cv_versions BASE TABLE",
				"filter_dismissals BASE TABLE",
				"filter_postings BASE TABLE",
				"filter_source_sets BASE TABLE",
				"filters BASE TABLE",
				"jobs BASE TABLE",
				"mail_drafts BASE TABLE",
				"plugins BASE TABLE",
				"posting_classifications BASE TABLE",
				"posting_origins BASE TABLE",
				"postings VIEW",
				"profile_entries BASE TABLE",
				"profile_entry_values BASE TABLE",
				"profile_stories BASE TABLE",
				"profile_story_drafts BASE TABLE",
				"raw_postings BASE TABLE",
				"raw_retention BASE TABLE",
				"run_budget BASE TABLE",
				"runs BASE TABLE",
				"sources BASE TABLE",
				"study_attempts BASE TABLE",
				"study_cards BASE TABLE",
				"study_datasets BASE TABLE",
				"study_debrief_questions BASE TABLE",
				"study_debriefs BASE TABLE",
				"study_flags BASE TABLE",
				"study_home_layout BASE TABLE",
				"study_interview_stories BASE TABLE",
				"study_interviews BASE TABLE",
				"study_page_revisions BASE TABLE",
				"study_pages BASE TABLE",
				"study_practice BASE TABLE",
				"study_probes BASE TABLE",
				"study_reviews BASE TABLE",
				"study_sources BASE TABLE",
				"study_stars BASE TABLE",
				"study_topics BASE TABLE",
				"submission_attempts BASE TABLE",
				"submission_field_options BASE TABLE",
				"submission_field_values BASE TABLE",
				"submission_fields BASE TABLE",
				"submission_stages BASE TABLE",
				"submission_threads BASE TABLE",
				"submissions BASE TABLE",
				"visible_classifications VIEW",
				"visible_jobs VIEW",
			].sort(),
		);
		const { count: applied } = one(
			await owner<{ count: number }[]>`
			SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`,
		);

		await migrate(env);
		const { count: again } = one(
			await owner<{ count: number }[]>`
			SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`,
		);
		expect(again).toBe(applied);
	});

	it("create the read-only role with no rights beyond this database", async () => {
		const attributes = one(
			await owner<
				{
					rolcanlogin: boolean;
					rolinherit: boolean;
					rolsuper: boolean;
					rolcreatedb: boolean;
					rolcreaterole: boolean;
					rolconfig: string[] | null;
				}[]
			>`
			SELECT rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolconfig
			FROM pg_roles WHERE rolname = ${role}`,
		);
		expect(attributes).toEqual({
			rolcanlogin: true,
			rolinherit: false,
			rolsuper: false,
			rolcreatedb: false,
			rolcreaterole: false,
			rolconfig: ["default_transaction_read_only=on"],
		});

		const { public_connect } = one(
			await owner<{ public_connect: boolean }[]>`
			SELECT EXISTS (
				SELECT 1 FROM pg_database, aclexplode(datacl) AS acl
				WHERE datname = current_database()
					AND acl.grantee = 0 AND acl.privilege_type = 'CONNECT'
			) AS public_connect`,
		);
		expect(public_connect).toBe(false);
		const { role_connect } = one(
			await owner<{ role_connect: boolean }[]>`
			SELECT has_database_privilege(${role}, current_database(), 'CONNECT')
				AS role_connect`,
		);
		expect(role_connect).toBe(true);
	});

	it("make the read-only role's transactions read-only by default", async () => {
		const plain = postgres(env.DATABASE_READONLY_URL as string, {
			max: 1,
			onnotice: () => {},
		});
		try {
			const { setting } = one(
				await plain<{ setting: string }[]>`
					SELECT current_setting('default_transaction_read_only') AS setting`,
			);
			expect(setting).toBe("on");
		} finally {
			await plain.end({ timeout: 5 });
		}
	});

	it("list every column in READONLY_GRANTS, READONLY_EXCLUDED or a hidden table", async () => {
		const columns = await owner<{ table_name: string; column_name: string }[]>`
			SELECT table_name, column_name FROM information_schema.columns
			WHERE table_schema = 'public'`;
		const listed = (table: string, column: string) =>
			READONLY_HIDDEN.includes(table) ||
			READONLY_GRANTS[table]?.includes(column) ||
			READONLY_EXCLUDED[table]?.includes(column);
		const unlisted = columns
			.filter((c) => !listed(c.table_name, c.column_name))
			.map((c) => `${c.table_name}.${c.column_name}`);
		expect(unlisted).toEqual([]);
	});

	it("let the read-only role read a granted column", async () => {
		const rows =
			await readonly`SELECT id, title, company, filter_ids FROM postings`;
		expect(rows).toEqual([]);
		await readonly`SELECT posting_id, brazil FROM visible_classifications`;
		await readonly`SELECT id FROM visible_jobs`;
		await readonly`SELECT id, enabled, source, title_changed_at FROM filters`;
		await readonly`SELECT name, enabled, settings FROM sources`;
		await readonly`SELECT id, ttl_days FROM raw_retention`;
		await readonly`SELECT id, monthly_record_ceiling FROM run_budget`;
		await readonly`SELECT id, keep FROM postings`;
		await readonly`SELECT id, source, filter_id, custom, cap FROM filter_source_sets`;
	});

	it("refuse the read-only role postings.description", async () => {
		await expect(
			readonly`SELECT description FROM postings`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(readonly`SELECT * FROM postings`).rejects.toMatchObject({
			code: "42501",
		});
	});

	it("refuse the read-only role every table behind the views", async () => {
		for (const table of READONLY_HIDDEN) {
			await expect(
				readonly.unsafe(`SELECT 1 FROM ${table} LIMIT 1`),
			).rejects.toMatchObject({ code: "42501" });
		}
		await expect(
			readonly`SELECT id, plugin FROM posting_origins`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`SELECT filter_id FROM filter_postings`,
		).rejects.toMatchObject({ code: "42501" });
	});

	it("refuse the read-only role every study table and the story bank at the grant level", async () => {
		const study = Object.keys(READONLY_EXCLUDED).filter(
			(t) => t.startsWith("study_") || t.startsWith("profile_stor"),
		);
		expect(study).toHaveLength(17);
		for (const table of study) {
			const [granted] = await owner`
				SELECT has_table_privilege(${role}, ${table}, 'select') AS whole,
				       has_any_column_privilege(${role}, ${table}, 'select') AS any`;
			expect(granted, table).toEqual({ whole: false, any: false });
			await expect(
				readonly.unsafe(`SELECT id FROM ${table} LIMIT 1`),
				table,
			).rejects.toMatchObject({ code: "42501" });
		}
	});

	it("refuse the read-only role the dismissals", async () => {
		await expect(
			readonly`SELECT filter_id FROM filter_dismissals`,
		).rejects.toMatchObject({ code: "42501" });
	});

	it("refuse the read-only role postings.expired_at", async () => {
		await expect(
			readonly`SELECT expired_at FROM postings`,
		).rejects.toMatchObject({ code: "42501" });
	});

	it("refuse the read-only role every write", async () => {
		await expect(
			readonly`INSERT INTO jobs DEFAULT VALUES`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`UPDATE filters SET enabled = false`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(readonly`DELETE FROM runs`).rejects.toMatchObject({
			code: "42501",
		});
		await expect(readonly`CREATE TABLE sneaky (id int)`).rejects.toMatchObject({
			code: "42501",
		});
	});

	it("have the cross-package foreign keys", async () => {
		const keys = await owner<
			{ name: string; from: string; to: string; on_delete: string }[]
		>`
			SELECT conname AS name, conrelid::regclass::text AS from,
				confrelid::regclass::text AS to, confdeltype AS on_delete
			FROM pg_constraint WHERE contype = 'f' ORDER BY conname`;
		expect(keys).toEqual(
			expect.arrayContaining([
				{
					name: "filter_postings_posting_id_raw_postings_id_fk",
					from: "filter_postings",
					to: "raw_postings",
					on_delete: "c",
				},
				{
					name: "filter_postings_first_run_id_runs_id_fk",
					from: "filter_postings",
					to: "runs",
					on_delete: "a",
				},
				{
					name: "posting_origins_run_id_runs_id_fk",
					from: "posting_origins",
					to: "runs",
					on_delete: "a",
				},
				{
					name: "posting_origins_posting_id_raw_postings_id_fk",
					from: "posting_origins",
					to: "raw_postings",
					on_delete: "a",
				},
				{
					name: "runs_filter_id_filters_id_fk",
					from: "runs",
					to: "filters",
					on_delete: "n",
				},
				{
					name: "filter_dismissals_posting_id_raw_postings_id_fk",
					from: "filter_dismissals",
					to: "raw_postings",
					on_delete: "c",
				},
				{
					name: "submissions_posting_id_raw_postings_id_fk",
					from: "submissions",
					to: "raw_postings",
					on_delete: "n",
				},
				{
					name: "submissions_company_id_companies_id_fk",
					from: "submissions",
					to: "companies",
					on_delete: "n",
				},
				{
					name: "submission_stages_person_id_company_people_id_fk",
					from: "submission_stages",
					to: "company_people",
					on_delete: "n",
				},
				{
					name: "profile_entries_source_submission_id_submissions_id_fk",
					from: "profile_entries",
					to: "submissions",
					on_delete: "n",
				},
				{
					name: "cv_versions_submission_id_submissions_id_fk",
					from: "cv_versions",
					to: "submissions",
					on_delete: "n",
				},
				{
					name: "submissions_cv_revision_id_cv_revisions_id_fk",
					from: "submissions",
					to: "cv_revisions",
					on_delete: "r",
				},
				{
					name: "cv_revision_items_item_id_cv_items_id_fk",
					from: "cv_revision_items",
					to: "cv_items",
					on_delete: "n",
				},
				{
					name: "submission_threads_submission_id_submissions_id_fk",
					from: "submission_threads",
					to: "submissions",
					on_delete: "c",
				},
				{
					name: "mail_drafts_submission_id_submissions_id_fk",
					from: "mail_drafts",
					to: "submissions",
					on_delete: "c",
				},
				{
					name: "mail_drafts_thread_id_submission_threads_id_fk",
					from: "mail_drafts",
					to: "submission_threads",
					on_delete: "n",
				},
				{
					name: "agent_runs_submission_id_submissions_id_fk",
					from: "agent_runs",
					to: "submissions",
					on_delete: "n",
				},
				{
					name: "agent_runs_parent_run_id_agent_runs_id_fk",
					from: "agent_runs",
					to: "agent_runs",
					on_delete: "n",
				},
				{
					name: "agent_run_inputs_run_id_agent_runs_id_fk",
					from: "agent_run_inputs",
					to: "agent_runs",
					on_delete: "c",
				},
				{
					name: "agent_run_steps_run_id_agent_runs_id_fk",
					from: "agent_run_steps",
					to: "agent_runs",
					on_delete: "c",
				},
				{
					name: "study_interviews_submission_id_submissions_id_fk",
					from: "study_interviews",
					to: "submissions",
					on_delete: "c",
				},
				{
					name: "study_interviews_stage_id_submission_stages_id_fk",
					from: "study_interviews",
					to: "submission_stages",
					on_delete: "n",
				},
				{
					name: "agent_run_steps_child_run_id_agent_runs_id_fk",
					from: "agent_run_steps",
					to: "agent_runs",
					on_delete: "n",
				},
				{
					name: "study_debriefs_submission_id_submissions_id_fk",
					from: "study_debriefs",
					to: "submissions",
					on_delete: "c",
				},
				{
					name: "study_debriefs_stage_id_submission_stages_id_fk",
					from: "study_debriefs",
					to: "submission_stages",
					on_delete: "n",
				},
				{
					name: "study_interview_stories_story_id_profile_stories_id_fk",
					from: "study_interview_stories",
					to: "profile_stories",
					on_delete: "c",
				},
				{
					name: "study_probes_cv_item_id_cv_items_id_fk",
					from: "study_probes",
					to: "cv_items",
					on_delete: "c",
				},
				{
					name: "profile_stories_cv_item_id_cv_items_id_fk",
					from: "profile_stories",
					to: "cv_items",
					on_delete: "n",
				},
				{
					name: "study_practice_story_id_profile_stories_id_fk",
					from: "study_practice",
					to: "profile_stories",
					on_delete: "c",
				},
				{
					name: "agent_chats_submission_id_submissions_id_fk",
					from: "agent_chats",
					to: "submissions",
					on_delete: "n",
				},
			]),
		);
	});

	it("keep a deleted filter's postings and runs", async () => {
		const filter = one(
			await owner<{ id: number }[]>`
			INSERT INTO filters (title, workplace, max_age_days, cap)
VALUES ('Engineer', 'any', 5, 10) RETURNING id`,
		);
		const run = one(
			await owner<{ id: number }[]>`
			INSERT INTO runs (filter_id, plugin, kind, started_by, status, record_cap)
			VALUES (${filter.id}, 'linkedin.brightdata', 'search', 'cli', 'ok', 10)
			RETURNING id`,
		);
		const job = one(
			await owner<{ id: number }[]>`
			INSERT INTO jobs DEFAULT VALUES RETURNING id`,
		);
		const posting = one(
			await owner<{ id: number }[]>`
			INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
				company, workplace, description, first_seen_at, last_seen_at)
			VALUES ('linkedin', '1', ${job.id}, 'https://example.invalid/1',
				'Engineer', 'Acme', 'remote', 'text', now(), now())
			RETURNING id`,
		);
		await owner`
			INSERT INTO posting_origins (plugin, source_posting_id, content_hash,
				posting_id, run_id, payload, fetched_at)
			VALUES ('linkedin.brightdata', '1', 'h', ${posting.id}, ${run.id},
				'{}'::jsonb, now())`;
		await owner`
			INSERT INTO filter_postings (filter_id, posting_id, first_run_id)
			VALUES (${filter.id}, ${posting.id}, ${run.id})`;

		await owner`DELETE FROM filters WHERE id = ${filter.id}`;

		const postingsLeft =
			await owner`SELECT id FROM raw_postings WHERE id = ${posting.id}`;
		expect(postingsLeft).toHaveLength(1);
		const links =
			await owner`SELECT 1 FROM filter_postings WHERE filter_id = ${filter.id}`;
		expect(links).toHaveLength(0);
		const runLeft = one(
			await owner<{ filter_id: number | null }[]>`
SELECT filter_id FROM runs WHERE id = ${run.id}`,
		);
		expect(runLeft).toEqual({ filter_id: null });
	});

	it("refuse a link to a posting or run that does not exist", async () => {
		const filter = one(
			await owner<{ id: number }[]>`
			INSERT INTO filters (title, workplace, max_age_days, cap)
VALUES ('Engineer', 'any', 5, 10) RETURNING id`,
		);
		await expect(
			owner`INSERT INTO filter_postings (filter_id, posting_id, first_run_id)
				VALUES (${filter.id}, -1, -1)`,
		).rejects.toMatchObject({ code: "23503" });
	});
	it("show in `postings` only the raw rows an enabled filter links, once, with the filter IDs", async () => {
		const [a, b] = await owner<{ id: number }[]>`
			INSERT INTO filters (title, workplace, max_age_days, cap)
VALUES ('Engineer', 'any', 5, 10), ('Engineer', 'any', 5, 10)
			RETURNING id`;
		const run = one(
			await owner<{ id: number }[]>`
			INSERT INTO runs (plugin, kind, started_by, status, record_cap)
			VALUES ('greenhouse.api', 'feed_sync', 'cli', 'ok', 0) RETURNING id`,
		);
		const job = one(
			await owner<
				{ id: number }[]
			>`INSERT INTO jobs DEFAULT VALUES RETURNING id`,
		);
		const rawPostingIds = await owner<{ id: number }[]>`
			INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
				company, workplace, description, first_seen_at, last_seen_at)
			SELECT 'greenhouse', 'view-' || n, ${job.id}, 'https://example.invalid/' || n,
				'Engineer', 'Acme', 'remote', 'text', now(), now()
			FROM generate_series(1, 3) AS n
			RETURNING id`;
		const [both, onlyB, unlinked] = rawPostingIds.map((row) => row.id);
		await owner`
			INSERT INTO filter_postings (filter_id, posting_id, first_run_id)
VALUES (${(b as { id: number }).id}, ${both as number}, ${run.id}),
				(${(a as { id: number }).id}, ${both as number}, ${run.id}),
				(${(b as { id: number }).id}, ${onlyB as number}, ${run.id})`;
		await owner`
			INSERT INTO posting_classifications (posting_id, version, workplace,
				remote_scope, brazil, brazil_reason, degree, hiring_model, seniority,
				role_family, skills, evidence, classified_by, confidence, needs_jev,
				classified_at)
			SELECT id, 1, 'remote', 'unknown', 'unverified', '', 'unknown',
				'unknown', 'unknown', 'other', '{}', '{}', '{}', '{}', false, now()
			FROM raw_postings WHERE source_posting_id LIKE 'view-%'`;

		const listed = () =>
			owner<{ id: number; filter_ids: number[] }[]>`
				SELECT id, filter_ids FROM postings WHERE source_posting_id LIKE 'view-%'
				ORDER BY id`;
		expect(await listed()).toEqual([
			{
				id: both,
				filter_ids: [(a as { id: number }).id, (b as { id: number }).id],
			},
			{ id: onlyB, filter_ids: [(b as { id: number }).id] },
		]);
		const classified = () =>
			owner<{ posting_id: number }[]>`
				SELECT posting_id FROM visible_classifications
				WHERE posting_id IN ${owner(rawPostingIds.map((row) => row.id))}
				ORDER BY posting_id`;
		expect((await classified()).map((row) => row.posting_id)).toEqual([
			both,
			onlyB,
		]);
		expect(
			await owner`SELECT id FROM visible_jobs WHERE id = ${job.id}`,
		).toHaveLength(1);

		// Turning a filter off hides what only it linked; nothing is unlinked.
		await owner`UPDATE filters SET enabled = false WHERE id = ${(b as { id: number }).id}`;
		expect(await listed()).toEqual([
			{ id: both, filter_ids: [(a as { id: number }).id] },
		]);
		expect((await classified()).map((row) => row.posting_id)).toEqual([both]);
		await owner`UPDATE filters SET enabled = false WHERE id = ${(a as { id: number }).id}`;
		expect(await listed()).toEqual([]);
		expect(
			await owner`SELECT id FROM visible_jobs WHERE id = ${job.id}`,
		).toHaveLength(0);
		const links = await owner`
			SELECT 1 FROM filter_postings WHERE posting_id IN ${owner(rawPostingIds.map((row) => row.id))}`;
		expect(links).toHaveLength(3);
		expect(unlinked).toBeDefined();
	});

	it("rename the postings table in place: rows, IDs, links and keys survive 0010", async () => {
		const upgraded = `${database}_up`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0010_raw_postings_and_views");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// The database as it was before: a posting, its job, a search, a link.
			const oldJob = one(
				await up<
					{ id: number }[]
				>`INSERT INTO jobs DEFAULT VALUES RETURNING id`,
			);
			const oldSearch = one(
				await up<{ id: number }[]>`
				INSERT INTO searches (identifier, title, remote, max_age_days, record_cap)
				VALUES ('old', 'Engineer', 'any', 5, 10) RETURNING id`,
			);
			const oldPosting = one(
				await up<{ id: number }[]>`
				INSERT INTO postings (source, source_posting_id, job_id, url, title,
					company, workplace, description, first_seen_at, last_seen_at)
				VALUES ('greenhouse', 'old-1', ${oldJob.id}, 'https://example.invalid/old',
					'Engineer', 'Acme', 'remote', 'text', now(), now()) RETURNING id`,
			);
			const oldRun = one(
				await up<{ id: number }[]>`
				INSERT INTO runs (plugin, kind, started_by, status, record_cap)
				VALUES ('greenhouse.api', 'feed_sync', 'cli', 'ok', 0) RETURNING id`,
			);
			await up`
				INSERT INTO search_postings (search_id, posting_id, first_run_id)
				VALUES (${oldSearch.id}, ${oldPosting.id}, ${oldRun.id})`;
			// A submission (SM1, 0008 and 0009) pointing at the posting.
			const oldSubmission = one(
				await up<{ id: number }[]>`
				INSERT INTO submissions (posting_id, title, company_name)
				VALUES (${oldPosting.id}, 'Engineer', 'Acme') RETURNING id`,
			);

			await apply("0010_raw_postings_and_views");

			const kept = await up<{ id: number; title: string }[]>`
				SELECT id, title FROM raw_postings`;
			expect(kept).toEqual([{ id: oldPosting.id, title: "Engineer" }]);
			// The identity keeps counting where it was.
			const next = one(
				await up<{ id: number }[]>`
				INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
					company, workplace, description, first_seen_at, last_seen_at)
				VALUES ('greenhouse', 'old-2', ${oldJob.id}, 'https://example.invalid/2',
					'Engineer', 'Acme', 'remote', 'text', now(), now()) RETURNING id`,
			);
			expect(next.id).toBeGreaterThan(oldPosting.id);
			// `postings` is now a view over the rows an enabled search links.
			const visible = await up<{ id: number; filter_ids: number[] }[]>`
				SELECT id, filter_ids FROM postings`;
			expect(visible.map((row) => row.id)).toEqual(
				(
					await up<
						{ posting_id: number }[]
					>`SELECT posting_id FROM search_postings`
				).map((row) => row.posting_id),
			);
			// The submission's key follows the rename, under the new name.
			expect(
				await up<{ posting_id: number; key: string; to: string }[]>`
				SELECT s.posting_id, c.conname AS key, c.confrelid::regclass::text AS to
				FROM submissions s, pg_constraint c
				WHERE s.id = ${oldSubmission.id} AND c.conrelid = 'submissions'::regclass
					AND c.contype = 'f' AND c.conname LIKE 'submissions\_posting\_id\_%'`,
			).toEqual([
				{
					posting_id: oldPosting.id,
					key: "submissions_posting_id_raw_postings_id_fk",
					to: "raw_postings",
				},
			]);
			// No constraint, index or sequence keeps the old name. On PostgreSQL
			// 18 each NOT NULL is a named constraint too, which 0010 missed and
			// 0026 renames.
			await apply("0026_not_null_names");
			const stale = await up<{ name: string }[]>`
				SELECT conname AS name FROM pg_constraint
					WHERE connamespace = 'public'::regnamespace
						AND (conname LIKE 'postings\_%' OR conname LIKE '%\_postings\_id\_fk')
						AND conname NOT LIKE '%raw\_postings%'
				UNION ALL SELECT indexname FROM pg_indexes
					WHERE schemaname = 'public' AND indexname LIKE 'postings\_%'
				UNION ALL SELECT sequencename FROM pg_sequences WHERE sequencename LIKE 'postings\_%'`;
			expect(stale).toEqual([]);
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});
	it("rename searches to filters in place: rows, IDs, links and keys survive 0011", async () => {
		const upgraded = `${database}_up9`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0011_filters_and_dismissals");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// The database as it was before: two searches (`only` and `any`), a
			// posting, a run and a link.
			const [onlySearch, anySearch] = await up<{ id: number }[]>`
				INSERT INTO searches (identifier, title, remote, max_age_days, record_cap)
				VALUES ('only', 'Engineer', 'only', 5, 40), ('any', 'Designer', 'any', 7, 60)
				RETURNING id`;
			const job = one(
				await up<
					{ id: number }[]
				>`INSERT INTO jobs DEFAULT VALUES RETURNING id`,
			);
			const posting = one(
				await up<{ id: number }[]>`
				INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
					company, workplace, description, first_seen_at, last_seen_at)
				VALUES ('linkedin', 'old-1', ${job.id}, 'https://example.invalid/old',
					'Engineer', 'Acme', 'remote', 'text', now(), now()) RETURNING id`,
			);
			const run = one(
				await up<{ id: number }[]>`
				INSERT INTO runs (search_id, plugin, kind, started_by, status, record_cap)
				VALUES (${(onlySearch as { id: number }).id}, 'linkedin.brightdata',
					'search', 'cli', 'ok', 40) RETURNING id`,
			);
			await up`
				INSERT INTO search_postings (search_id, posting_id, first_run_id)
				VALUES (${(onlySearch as { id: number }).id}, ${posting.id}, ${run.id})`;

			await apply("0011_filters_and_dismissals");

			const onlyId = (onlySearch as { id: number }).id;
			const anyId = (anySearch as { id: number }).id;
			const filters = await up<
				{ id: number; title: string; workplace: string; cap: number }[]
			>`SELECT id, title, workplace, cap FROM filters ORDER BY id`;
			expect(filters).toEqual([
				{ id: onlyId, title: "Engineer", workplace: "remote", cap: 40 },
				{ id: anyId, title: "Designer", workplace: "any", cap: 60 },
			]);
			const links = await up<
				{
					filter_id: number;
					posting_id: number;
					first_run_id: number;
					loose: boolean;
				}[]
			>`SELECT filter_id, posting_id, first_run_id, loose FROM filter_postings`;
			expect(links).toEqual([
				{
					filter_id: onlyId,
					posting_id: posting.id,
					first_run_id: run.id,
					loose: false,
				},
			]);
			const kept = one(
				await up<
					{ filter_id: number; record_cap: number; loose: number }[]
				>`SELECT filter_id, record_cap, loose FROM runs WHERE id = ${run.id}`,
			);
			expect(kept).toEqual({ filter_id: onlyId, record_cap: 40, loose: 0 });
			// The identity keeps counting where it was.
			const next = one(
				await up<{ id: number }[]>`
				INSERT INTO filters (title, workplace, max_age_days, cap)
				VALUES ('New', 'remote', 1, 250) RETURNING id`,
			);
			expect(next.id).toBeGreaterThan(anyId);
			// The views read the renamed tables.
			const visible = await up<{ id: number; filter_ids: number[] }[]>`
				SELECT id, filter_ids FROM postings`;
			expect(visible).toEqual([{ id: posting.id, filter_ids: [onlyId] }]);
			// A dismissal goes with its filter and with its posting.
			await up`INSERT INTO filter_dismissals (filter_id, posting_id)
				VALUES (${anyId}, ${posting.id}), (${next.id}, ${posting.id})`;
			await up`DELETE FROM filters WHERE id = ${anyId}`;
			expect(
				await up`SELECT 1 FROM filter_dismissals WHERE filter_id = ${anyId}`,
			).toHaveLength(0);
			expect(
				await up`SELECT 1 FROM filter_dismissals WHERE posting_id = ${posting.id}`,
			).toHaveLength(1);
			await up`DELETE FROM filter_postings WHERE posting_id = ${posting.id}`;
			await up`DELETE FROM raw_postings WHERE id = ${posting.id}`;
			expect(await up`SELECT 1 FROM filter_dismissals`).toHaveLength(0);
			// Nothing keeps a name with "search" in it. On PostgreSQL 18 each NOT
			// NULL is a named constraint too, which 0011 missed and 0026 renames.
			await apply("0026_not_null_names");
			const stale = await up<{ name: string }[]>`
				SELECT conname AS name FROM pg_constraint
					WHERE connamespace = 'public'::regnamespace AND conname LIKE '%search%'
				UNION ALL SELECT indexname FROM pg_indexes
					WHERE schemaname = 'public' AND indexname LIKE '%search%'
				UNION ALL SELECT sequencename FROM pg_sequences
					WHERE sequencename LIKE '%search%'
				UNION ALL SELECT table_name || '.' || column_name
					FROM information_schema.columns
					WHERE table_schema = 'public' AND column_name LIKE '%search%'`;
			expect(stale).toEqual([]);
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("name every NOT NULL constraint after its table and column, renamed tables included (0026)", async () => {
		const misnamed = await owner<{ name: string }[]>`
			SELECT c.conname AS name FROM pg_constraint c
			JOIN pg_class cl ON cl.oid = c.conrelid
			JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
			WHERE c.contype = 'n' AND c.connamespace = 'public'::regnamespace
				AND c.conname <> cl.relname || '_' || a.attname || '_not_null'`;
		expect(misnamed).toEqual([]);
	});

	it("turn locations into LinkedIn sets and switch on the sources that run: data survives 0012", async () => {
		const upgraded = `${database}_up10`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0012_sources_and_custom_sets");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// The database as it was before: plugins (loaded, failed to load, and
			// renamed), three filters (a location, none, a restriction to two
			// sources), a posting, runs and a link.
			await up`
				INSERT INTO plugins (name, source, provider, kind, load_error) VALUES
					('linkedin.brightdata', 'linkedin', 'brightdata', 'search', NULL),
					('linkedin.apify', 'linkedin', 'apify', 'search', 'APIFY_TOKEN not set'),
					('wellfound.apify', 'wellfound', 'apify', 'search', 'APIFY_TOKEN not set'),
					('greenhouse.api', 'greenhouse', 'api', 'feed', NULL),
					('himalayas.api', 'himalayas', 'api', 'feed', NULL),
					('fake.local', 'fake', 'local', 'search', 'switched off')`;
			const [located, plain, restricted] = await up<{ id: number }[]>`
				INSERT INTO filters (title, location, workplace, sources, max_age_days, cap, created_at)
				VALUES
					('Engineer', ' Brazil ', 'remote', '{}', 5, 40, '2026-11-01T00:00:00Z'),
					('Designer', NULL, 'any', '{}', 7, 60, '2026-11-02T00:00:00Z'),
					('Analyst', '', 'any', '{linkedin,greenhouse}', 1, 10, '2026-11-03T00:00:00Z')
				RETURNING id`;
			const [locatedId, plainId, restrictedId] = [
				located,
				plain,
				restricted,
			].map((row) => (row as { id: number }).id) as [number, number, number];
			const job = one(
				await up<
					{ id: number }[]
				>`INSERT INTO jobs DEFAULT VALUES RETURNING id`,
			);
			const posting = one(
				await up<{ id: number }[]>`
				INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
					company, workplace, description, first_seen_at, last_seen_at)
				VALUES ('linkedin', 'old-1', ${job.id}, 'https://example.invalid/old',
					'Engineer', 'Acme', 'remote', 'text', now(), now()) RETURNING id`,
			);
			const [locatedRun, plainRun, feedRun] = await up<{ id: number }[]>`
				INSERT INTO runs (filter_id, plugin, kind, started_by, status, record_cap) VALUES
					(${locatedId}, 'linkedin.brightdata', 'search', 'cli', 'ok', 40),
					(${plainId}, 'linkedin.brightdata', 'search', 'cli', 'ok', 60),
					(${locatedId}, 'greenhouse.api', 'local_link', 'cli', 'ok', 0)
				RETURNING id`;
			await up`
				INSERT INTO filter_postings (filter_id, posting_id, first_run_id)
				VALUES (${locatedId}, ${posting.id}, ${(locatedRun as { id: number }).id})`;

			await apply("0012_sources_and_custom_sets");

			// Three shapes of filter data: one location became a set; one
			// restriction in `sources` was dropped (so it is lost).
			const kept = await up<
				{
					id: number;
					title: string;
					workplace: string;
					cap: number;
					source: string | null;
				}[]
			>`SELECT id, title, workplace, cap, source FROM filters ORDER BY id`;
			expect(kept).toEqual([
				{
					id: locatedId,
					title: "Engineer",
					workplace: "remote",
					cap: 40,
					source: null,
				},
				{
					id: plainId,
					title: "Designer",
					workplace: "any",
					cap: 60,
					source: null,
				},
				{
					id: restrictedId,
					title: "Analyst",
					workplace: "any",
					cap: 10,
					source: null,
				},
			]);
			const sets = await up<
				{
					source: string;
					filter_id: number | null;
					custom: unknown;
					cap: number | null;
					changed_at: Date;
				}[]
			>`SELECT source, filter_id, custom, cap, changed_at FROM filter_source_sets`;
			expect(sets).toEqual([
				{
					source: "linkedin",
					filter_id: locatedId,
					custom: { locations: ["Brazil"] },
					cap: null,
					changed_at: new Date("2026-11-01T00:00:00Z"),
				},
			]);
			const set = one(
				await up<{ id: number }[]>`SELECT id FROM filter_source_sets`,
			);
			// The title's age is the filter's age: `since` keeps its history.
			const ages = await up<{ same: boolean }[]>`
				SELECT title_changed_at = created_at AS same FROM filters`;
			expect(ages.every((row) => row.same)).toBe(true);
			// The located filter's LinkedIn run points at its set; the others do not.
			const runs = await up<{ id: number; set_id: number | null }[]>`
				SELECT id, set_id FROM runs ORDER BY id`;
			expect(runs).toEqual([
				{ id: (locatedRun as { id: number }).id, set_id: set.id },
				{ id: (plainRun as { id: number }).id, set_id: null },
				{ id: (feedRun as { id: number }).id, set_id: null },
			]);
			// The link and the view survive; the columns are gone.
			expect(await up`SELECT filter_id FROM filter_postings`).toHaveLength(1);
			expect(await up`SELECT id FROM postings`).toHaveLength(1);
			const dropped = await up`
				SELECT column_name FROM information_schema.columns
				WHERE table_name = 'filters' AND column_name IN ('location', 'sources')`;
			expect(dropped).toHaveLength(0);
			// Every source with a plugin that loaded is on, with no settings;
			// a source only failed or switched-off plugins name has no row.
			const sources = await up<
				{ name: string; enabled: boolean; settings: unknown }[]
			>`SELECT name, enabled, settings FROM sources ORDER BY name`;
			expect(sources).toEqual([
				{ name: "greenhouse", enabled: true, settings: {} },
				{ name: "himalayas", enabled: true, settings: {} },
				{ name: "linkedin", enabled: true, settings: {} },
			]);
			// At most one source-wide row per source; a set goes with its filter.
			await up`INSERT INTO filter_source_sets (source, filter_id) VALUES ('linkedin', NULL)`;
			await expect(
				up`INSERT INTO filter_source_sets (source, filter_id) VALUES ('linkedin', NULL)`,
			).rejects.toMatchObject({ code: "23505" });
			await up`INSERT INTO filter_source_sets (source, filter_id) VALUES ('greenhouse', NULL)`;
			await up`DELETE FROM filters WHERE id = ${locatedId}`;
			expect(
				await up`SELECT 1 FROM filter_source_sets WHERE filter_id = ${locatedId}`,
			).toHaveLength(0);
			// A deleted set leaves run history alone: no foreign key on runs.set_id.
			await up`DELETE FROM filter_source_sets WHERE id = ${set.id}`;
			expect(await up`SELECT 1 FROM runs`).toHaveLength(3);
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("start every raw row's last_seen_at at the upgrade, with keep off and the TTL at 7: data survives 0013", async () => {
		const upgraded = `${database}_up11`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0013_retention");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// The database as it was before: two postings last seen long ago, one
			// a filter links (so the `postings` view shows it).
			const filter = one(
				await up<{ id: number }[]>`
					INSERT INTO filters (title, workplace, max_age_days, cap)
					VALUES ('Engineer', 'any', 5, 10) RETURNING id`,
			);
			const run = one(
				await up<{ id: number }[]>`
					INSERT INTO runs (plugin, kind, started_by, status, record_cap)
					VALUES ('greenhouse.api', 'feed_sync', 'cli', 'ok', 0) RETURNING id`,
			);
			const job = one(
				await up<
					{ id: number }[]
				>`INSERT INTO jobs DEFAULT VALUES RETURNING id`,
			);
			const [a, b] = await up<{ id: number }[]>`
				INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
					company, workplace, description, first_seen_at, last_seen_at)
				SELECT 'greenhouse', 'old-' || n, ${job.id}, 'https://example.invalid/' || n,
					'Engineer', 'Acme', 'remote', 'text', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'
				FROM generate_series(1, 2) AS n
				RETURNING id`;
			const [aId, bId] = [a, b].map((row) => (row as { id: number }).id) as [
				number,
				number,
			];
			await up`
				INSERT INTO filter_postings (filter_id, posting_id, first_run_id)
				VALUES (${filter.id}, ${aId}, ${run.id})`;
			const before = new Date();

			await apply("0013_retention");

			// Every row was last seen at the upgrade; nothing is kept or expired.
			const rows = await up<
				{
					id: number;
					last_seen_at: Date;
					keep: boolean;
					expired_at: Date | null;
					first_seen_at: Date;
				}[]
			>`SELECT id, last_seen_at, keep, expired_at, first_seen_at FROM raw_postings ORDER BY id`;
			expect(rows).toHaveLength(2);
			for (const row of rows) {
				expect(row.last_seen_at.getTime()).toBeGreaterThanOrEqual(
					before.getTime() - 1000,
				);
				expect(row.keep).toBe(false);
				expect(row.expired_at).toBeNull();
				expect(row.first_seen_at).toEqual(new Date("2026-01-01T00:00:00Z"));
			}
			// The retention setting is seeded and kept to one row from 1 to 365.
			expect(await up`SELECT id, ttl_days FROM raw_retention`).toEqual([
				{ id: 1, ttl_days: 7 },
			]);
			await expect(
				up`INSERT INTO raw_retention (id, ttl_days) VALUES (2, 7)`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`UPDATE raw_retention SET ttl_days = 0`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`UPDATE raw_retention SET ttl_days = 366`,
			).rejects.toMatchObject({ code: "23514" });

			// The view has the new columns and leaves out a row once it expired.
			expect(
				await up`SELECT id, keep, expired_at FROM postings ORDER BY id`,
			).toEqual([{ id: aId, keep: false, expired_at: null }]);
			await up`UPDATE raw_postings SET expired_at = now() WHERE id = ${aId}`;
			expect(await up`SELECT id FROM postings`).toHaveLength(0);
			expect(await up`SELECT id FROM visible_jobs`).toHaveLength(0);
			expect(bId).toBeDefined();
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("seed the monthly record ceiling with no limit, kept to one row and 0 or more: data survives 0020", async () => {
		const upgraded = `${database}_up12`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0020_run_budget");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// The database as it was before: a run and a source, no budget table.
			await up`
				INSERT INTO runs (plugin, kind, started_by, status, record_cap)
				VALUES ('linkedin.brightdata', 'search', 'cli', 'ok', 50)`;
			await up`INSERT INTO sources (name, enabled) VALUES ('linkedin', true)`;
			await expect(up`SELECT 1 FROM run_budget`).rejects.toMatchObject({
				code: "42P01",
			});

			await apply("0020_run_budget");

			// One row with no limit, kept to one row and to 0 or more.
			expect(
				await up`SELECT id, monthly_record_ceiling FROM run_budget`,
			).toEqual([{ id: 1, monthly_record_ceiling: null }]);
			await up`UPDATE run_budget SET monthly_record_ceiling = 2000`;
			await up`UPDATE run_budget SET monthly_record_ceiling = 0`;
			await up`UPDATE run_budget SET monthly_record_ceiling = NULL`;
			await expect(
				up`INSERT INTO run_budget (id, monthly_record_ceiling) VALUES (2, 10)`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`UPDATE run_budget SET monthly_record_ceiling = -1`,
			).rejects.toMatchObject({ code: "23514" });

			// Nothing else changed.
			expect(await up`SELECT 1 FROM runs`).toHaveLength(1);
			expect(await up`SELECT 1 FROM sources`).toHaveLength(1);
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("mark every existing CV snapshot as reviewed: data survives 0028", async () => {
		const upgraded = `${database}_up28`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0028_cv_snapshot_unreviewed");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// A snapshot taken before: S60 keeps it sendable whatever the CV does.
			const [version] = await up<{ id: number }[]>`
				INSERT INTO cv_versions (name, created_by, needs_approval)
				VALUES ('Main', 'claude', true) RETURNING id`;
			await up`
				INSERT INTO cv_revisions (version_id, number, frozen_at)
				VALUES (${version?.id ?? 0}, 1, now())`;

			await apply("0028_cv_snapshot_unreviewed");

			expect(await up`SELECT number, unreviewed FROM cv_revisions`).toEqual([
				{ number: 1, unreviewed: false },
			]);
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("give existing study attempts an empty item, key answers by item and allow drill runs: data survives 0032", async () => {
		const upgraded = `${database}_up32`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0032_study_st4");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);
			// The 0031 state with study rows: a page, a card and two answers
			// of one session (the real database has pages and cards).
			const topic = one(
				await up<{ id: number }[]>`
					INSERT INTO study_topics (slug, title) VALUES ('incident-response', 'Incident response')
					RETURNING id`,
			).id;
			const source = one(
				await up<{ id: number }[]>`
					INSERT INTO study_sources (url, title, tier) VALUES ('https://sre.google/sre-book/managing-incidents', 'SRE book ch. 14', 'primary')
					RETURNING id`,
			).id;
			const page = one(
				await up<{ id: number }[]>`
					INSERT INTO study_pages (topic_id, document, version, written_by, created_by)
					VALUES (${topic}, '{"root":"page","elements":{}}', 1, 'cli', 'cli') RETURNING id`,
			).id;
			await up`
				INSERT INTO study_cards (topic_id, source_id, front, back, front_key, due, stability, difficulty,
					elapsed_days, scheduled_days, learning_steps, reps, lapses, state, created_by, created_at)
				VALUES (${topic}, ${source}, 'Q', 'A', 'q', now(), 0, 0, 0, 0, 0, 0, 0, 0, 'cli', now())`;
			const session = "6f1c2a7e-8a4b-4c1e-9d2f-0a1b2c3d4e5f";
			for (const block of ["dns", "mtu"]) {
				await up`
					INSERT INTO study_attempts (page_id, page_version, block_key, topic_id, kind, answer, correct, session_id, started_by, answered_at)
					VALUES (${page}, 1, ${block}, ${topic}, 'choice', '{"kind":"choice","choice":1}', true, ${session}, 'page', now())`;
			}
			await apply("0032_study_st4");
			expect(
				await up`SELECT block_key, item FROM study_attempts ORDER BY id`,
			).toEqual([
				{ block_key: "dns", item: "" },
				{ block_key: "mtu", item: "" },
			]);
			// A part of a block answered in the same session is a row of its own;
			// the same part twice is not.
			const insert = (item: string, kind = "choice", durationMs = 1000) => up`
				INSERT INTO study_attempts (page_id, page_version, block_key, item, topic_id, kind, answer, session_id, duration_ms, started_by, answered_at)
				VALUES (${page}, 1, 'dns', ${item}, ${topic}, ${kind}, '{}', ${session}, ${durationMs}, 'page', now())`;
			await insert("stop-1");
			await expect(insert("stop-1")).rejects.toMatchObject({ code: "23505" });
			await expect(insert("")).rejects.toMatchObject({ code: "23505" });
			await expect(insert("Bad Item")).rejects.toMatchObject({ code: "23514" });
			await expect(insert("x".repeat(33))).rejects.toMatchObject({
				code: "23514",
			});
			// A drill run, which may take up to 30 minutes.
			await up`
				INSERT INTO study_attempts (page_id, page_version, block_key, topic_id, kind, answer, correct, duration_ms, started_by, answered_at)
				VALUES (${page}, 1, 'checkout', ${topic}, 'drill', '{"choices":[0,0,0]}', true, 1800000, 'page', now())`;
			await expect(insert("stop-2", "choice", 1_800_001)).rejects.toMatchObject(
				{ code: "23514" },
			);
			// Datasets: one per name, of a known kind.
			await up`
				INSERT INTO study_datasets (name, title, kind, data, created_by)
				VALUES ('checkout-latency', 'Checkout latency', 'series', '{}', 'mcp')`;
			await expect(
				up`INSERT INTO study_datasets (name, title, kind, data, created_by)
					VALUES ('checkout-latency', 'Again', 'series', '{}', 'mcp')`,
			).rejects.toMatchObject({ code: "23505" });
			await expect(
				up`INSERT INTO study_datasets (name, title, kind, data, created_by)
					VALUES ('db-load', 'DB load', 'sql', '{}', 'mcp')`,
			).rejects.toMatchObject({ code: "23514" });
			expect(
				one(
					await up<{ n: number }[]>`SELECT count(*)::int AS n FROM study_cards`,
				),
			).toEqual({ n: 1 });
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("allow the ST5 kinds of attempt and dataset, PromQL's included, and keep every study row: data survives 0033", async () => {
		const upgraded = `${database}_up33`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0033_study_st5");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);
			// The 0032 state with study rows, as the real database has them: a
			// page, cards, a series dataset, a check answer and a drill run.
			const topic = one(
				await up<{ id: number }[]>`
					INSERT INTO study_topics (slug, title) VALUES ('incident-response', 'Incident response')
					RETURNING id`,
			).id;
			const source = one(
				await up<{ id: number }[]>`
					INSERT INTO study_sources (url, title, tier) VALUES ('https://sre.google/sre-book/managing-incidents', 'SRE book ch. 14', 'primary')
					RETURNING id`,
			).id;
			const page = one(
				await up<{ id: number }[]>`
					INSERT INTO study_pages (topic_id, document, version, written_by, created_by)
					VALUES (${topic}, '{"root":"page","elements":{}}', 1, 'cli', 'cli') RETURNING id`,
			).id;
			for (const front of ["q1", "q2"]) {
				await up`
					INSERT INTO study_cards (topic_id, source_id, front, back, front_key, due, stability, difficulty,
						elapsed_days, scheduled_days, learning_steps, reps, lapses, state, created_by, created_at)
					VALUES (${topic}, ${source}, ${front}, 'A', ${front}, now(), 0, 0, 0, 0, 0, 0, 0, 0, 'cli', now())`;
			}
			await up`
				INSERT INTO study_datasets (name, title, kind, data, created_by)
				VALUES ('checkout-latency', 'Checkout latency', 'series', '{"axis":{}}', 'mcp')`;
			const session = "6f1c2a7e-8a4b-4c1e-9d2f-0a1b2c3d4e5f";
			await up`
				INSERT INTO study_attempts (page_id, page_version, block_key, topic_id, kind, answer, correct, session_id, started_by, answered_at)
				VALUES (${page}, 1, 'dns', ${topic}, 'choice', '{"kind":"choice","choice":1}', true, ${session}, 'page', now())`;
			await up`
				INSERT INTO study_attempts (page_id, page_version, block_key, topic_id, kind, answer, correct, duration_ms, started_by, answered_at)
				VALUES (${page}, 1, 'checkout', ${topic}, 'drill', '{"choices":[0,0]}', false, 1800000, 'page', now())`;
			await apply("0033_study_st5");
			expect(
				await up`SELECT block_key, kind, correct FROM study_attempts ORDER BY id`,
			).toEqual([
				{ block_key: "dns", kind: "choice", correct: true },
				{ block_key: "checkout", kind: "drill", correct: false },
			]);
			expect(
				await up`SELECT name, kind, data FROM study_datasets ORDER BY id`,
			).toEqual([
				{ name: "checkout-latency", kind: "series", data: { axis: {} } },
			]);
			expect(
				one(
					await up<{ n: number }[]>`SELECT count(*)::int AS n FROM study_cards`,
				),
			).toEqual({ n: 2 });
			// The new kinds, and PromQL's ahead of its slice.
			for (const kind of ["sql", "manifest", "shell", "promql"]) {
				await up`
					INSERT INTO study_attempts (page_id, page_version, block_key, topic_id, kind, answer, correct, started_by, answered_at)
					VALUES (${page}, 1, ${`ex-${kind}`}, ${topic}, ${kind}, '{}', true, 'page', now())`;
			}
			await expect(
				up`INSERT INTO study_attempts (page_id, page_version, block_key, topic_id, kind, answer, started_by, answered_at)
					VALUES (${page}, 1, 'x', ${topic}, 'logql', '{}', 'page', now())`,
			).rejects.toMatchObject({ code: "23514" });
			for (const kind of ["sql", "shell", "metrics"]) {
				await up`
					INSERT INTO study_datasets (name, title, kind, data, created_by)
					VALUES (${`ds-${kind}`}, 'A dataset', ${kind}, '{}', 'mcp')`;
			}
			await expect(
				up`INSERT INTO study_datasets (name, title, kind, data, created_by)
					VALUES ('ds-logs', 'Logs', 'logs', '{}', 'mcp')`,
			).rejects.toMatchObject({ code: "23514" });
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("add debriefs, stories, probes and practice, and keep every study, profile and CV row: data survives 0034 and 0035", async () => {
		const upgraded = `${database}_up34`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0034_study_st6");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);
			// The 0033 state, as the real database has it.
			const submission = one(
				await up<{ id: number }[]>`
					INSERT INTO submissions (title, company_name) VALUES ('SRE', 'Acme') RETURNING id`,
			).id;
			const stage = one(
				await up<{ id: number }[]>`
					INSERT INTO submission_stages (submission_id, stage, set_by)
					VALUES (${submission}, 'screening', 'user') RETURNING id`,
			).id;
			const topic = one(
				await up<{ id: number }[]>`
					INSERT INTO study_topics (slug, title, demand)
					VALUES ('incident-response', 'Incident response', '[{"count":2}]'::jsonb)
					RETURNING id`,
			).id;
			const source = one(
				await up<{ id: number }[]>`
					INSERT INTO study_sources (url, title, tier) VALUES ('https://sre.google/sre-book/managing-incidents', 'SRE book ch. 14', 'primary')
					RETURNING id`,
			).id;
			await up`
				INSERT INTO study_pages (topic_id, document, version, written_by, created_by)
				VALUES (${topic}, '{"root":"page","elements":{}}', 1, 'cli', 'cli')`;
			await up`
				INSERT INTO study_cards (topic_id, source_id, front, back, front_key, due, stability, difficulty,
					elapsed_days, scheduled_days, learning_steps, reps, lapses, state, created_by, created_at)
				VALUES (${topic}, ${source}, 'q1', 'A', 'q1', now(), 0, 0, 0, 0, 0, 0, 0, 0, 'cli', now())`;
			const interview = one(
				await up<{ id: number }[]>`
					INSERT INTO study_interviews (submission_id, stage_id, at, set_by)
					VALUES (${submission}, ${stage}, now(), 'page') RETURNING id`,
			).id;
			await up`
				INSERT INTO profile_entries (key, label, type, position, origin, reviewed_at)
				VALUES ('personal.name', 'Name', 'text', 0, 'user', now()),
					('personal.city', 'City', 'text', 1, 'ai', NULL)`;
			const experience = one(
				await up<{ id: number }[]>`
					INSERT INTO cv_items (slug, kind, title, content_by, position)
					VALUES ('tech-lead-sre', 'experience', 'Tech lead', 'user', 0) RETURNING id`,
			).id;
			const bullet = one(
				await up<{ id: number }[]>`
					INSERT INTO cv_items (slug, kind, parent_id, text, content_by, position)
					VALUES ('cut-mttr', 'bullet', ${experience}, 'Cut MTTR by half', 'user', 0) RETURNING id`,
			).id;
			const version = one(
				await up<{ id: number }[]>`
					INSERT INTO cv_versions (name, created_by) VALUES ('main', 'user') RETURNING id`,
			).id;
			await up`INSERT INTO cv_picks (version_id, item_id, position) VALUES (${version}, ${bullet}, 0)`;

			await apply("0034_study_st6");
			await apply("0035_study_st6_keys");

			const count = async (table: string) =>
				one(
					await up<{ n: number }[]>`
						SELECT count(*)::int AS n FROM ${up(table)}`,
				).n;
			expect(await count("submissions")).toBe(1);
			expect(await count("submission_stages")).toBe(1);
			expect(await count("study_topics")).toBe(1);
			expect(await count("study_sources")).toBe(1);
			expect(await count("study_pages")).toBe(1);
			expect(await count("study_cards")).toBe(1);
			expect(await count("study_interviews")).toBe(1);
			expect(await count("profile_entries")).toBe(2);
			expect(await count("cv_items")).toBe(2);
			expect(await count("cv_versions")).toBe(1);
			expect(await count("cv_picks")).toBe(1);
			expect(
				await up`SELECT key, reviewed_at IS NOT NULL AS reviewed FROM profile_entries ORDER BY id`,
			).toEqual([
				{ key: "personal.name", reviewed: true },
				{ key: "personal.city", reviewed: false },
			]);
			expect(
				await up`SELECT slug, kind, parent_id FROM cv_items ORDER BY id`,
			).toEqual([
				{ slug: "tech-lead-sre", kind: "experience", parent_id: null },
				{ slug: "cut-mttr", kind: "bullet", parent_id: experience },
			]);
			expect(
				one(await up`SELECT slug, demand, cv_evidence FROM study_topics`),
			).toEqual({
				slug: "incident-response",
				demand: [{ count: 2 }],
				cv_evidence: [],
			});
			expect(
				one(
					await up`SELECT submission_id, stage_id, kind, covers FROM study_interviews`,
				),
			).toEqual({
				submission_id: submission,
				stage_id: stage,
				kind: null,
				covers: null,
			});

			// What the new tables accept.
			const debrief = one(
				await up<{ id: number }[]>`
					INSERT INTO study_debriefs (submission_id, stage_id, kind, held_on, created_by)
					VALUES (${submission}, ${stage}, 'technical', '2026-12-01', 'page') RETURNING id`,
			).id;
			await up`
				INSERT INTO study_debrief_questions (debrief_id, position, text, topic_id, tagged_by, outcome)
				VALUES (${debrief}, 0, 'How do you run an incident?', ${topic}, 'page', 'shaky')`;
			const story = one(
				await up<{ id: number }[]>`
					INSERT INTO profile_stories (title, situation, task, action, result, competencies, cv_item_id, origin, reviewed_at)
					VALUES ('Outage', 's', 't', 'a', 'r', '{ownership}', ${bullet}, 'user', now()) RETURNING id`,
			).id;
			const probe = one(
				await up<{ id: number }[]>`
					INSERT INTO study_probes (cv_item_id, item_text, question, points, created_by)
					VALUES (${bullet}, 'Cut MTTR by half', 'How?', '["a","b"]'::jsonb, 'agent') RETURNING id`,
			).id;
			await up`
				INSERT INTO study_practice (story_id, outcome, covered, started_by, practiced_at)
				VALUES (${story}, 'nailed', '{0}', 'page', now())`;
			await up`
				INSERT INTO study_practice (probe_id, outcome, covered, started_by, practiced_at)
				VALUES (${probe}, 'shaky', '{0,1}', 'cli', now())`;
			await up`
				INSERT INTO study_interview_stories (interview_id, story_id, position)
				VALUES (${interview}, ${story}, 0)`;

			// What they refuse.
			await expect(
				up`INSERT INTO study_debriefs (submission_id, kind, held_on, created_by)
					VALUES (${submission}, 'technical', '2026-12-01', 'mcp')`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`INSERT INTO study_debriefs (submission_id, kind, held_on, created_by)
					VALUES (${submission + 1000}, 'technical', '2026-12-01', 'page')`,
			).rejects.toMatchObject({ code: "23503" });
			await expect(
				up`INSERT INTO profile_stories (title, situation, task, action, result, competencies, origin)
					VALUES ('T', 's', 't', 'a', 'r', '{ownership}', 'ai')`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`INSERT INTO profile_stories (title, situation, task, action, result, competencies, origin)
					VALUES ('T', 's', 't', 'a', 'r', '{charisma}', 'user')`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`INSERT INTO study_probes (cv_item_id, item_text, question, points, created_by)
					VALUES (${bullet}, 'x', 'q', '["a"]'::jsonb, 'agent')`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`INSERT INTO study_practice (story_id, probe_id, outcome, covered, started_by, practiced_at)
					VALUES (${story}, ${probe}, 'nailed', '{}', 'page', now())`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`INSERT INTO study_practice (story_id, outcome, covered, started_by, practiced_at)
					VALUES (${story}, 'nailed', '{}', 'chat', now())`,
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				up`INSERT INTO study_probes (cv_item_id, item_text, question, points, created_by)
					VALUES (${bullet + 1000}, 'x', 'q', '["a","b"]'::jsonb, 'agent')`,
			).rejects.toMatchObject({ code: "23503" });

			// Deleting the CV bullet: its probe and practice go, the story is untied.
			await up`DELETE FROM cv_items WHERE id = ${bullet}`;
			expect(await count("study_probes")).toBe(0);
			expect(
				await up`SELECT story_id, probe_id FROM study_practice ORDER BY id`,
			).toEqual([{ story_id: story, probe_id: null }]);
			expect(
				one(
					await up`SELECT cv_item_id FROM profile_stories WHERE id = ${story}`,
				),
			).toEqual({ cv_item_id: null });
			// Deleting the submission deletes its debriefs and their questions.
			await up`DELETE FROM submissions WHERE id = ${submission}`;
			expect(await count("study_debriefs")).toBe(0);
			expect(await count("study_debrief_questions")).toBe(0);
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("add the study stars and the home layout, empty, and keep every study row: data survives 0036", async () => {
		const upgraded = `${database}_up36`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string) => {
				const file = readFileSync(`${folder}/${tag}.sql`, "utf8");
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0036_study_home");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag);

			// The 0035 state: topics, a page with two revisions, an interview, a debrief.
			const submission = one(
				await up<{ id: number }[]>`
					INSERT INTO submissions (title, company_name) VALUES ('SRE', 'Acme') RETURNING id`,
			).id;
			const stage = one(
				await up<{ id: number }[]>`
					INSERT INTO submission_stages (submission_id, stage, set_by)
					VALUES (${submission}, 'screening', 'user') RETURNING id`,
			).id;
			const topic = one(
				await up<{ id: number }[]>`
					INSERT INTO study_topics (slug, title) VALUES ('incident-response', 'Incident response')
					RETURNING id`,
			).id;
			await up`INSERT INTO study_topics (slug, title) VALUES ('k8s-networking', 'Kubernetes networking')`;
			const page = one(
				await up<{ id: number }[]>`
					INSERT INTO study_pages (topic_id, document, version, written_by, created_by)
					VALUES (${topic}, '{"root":"page","elements":{}}', 2, 'cli', 'cli') RETURNING id`,
			).id;
			await up`
				INSERT INTO study_page_revisions (page_id, version, document, written_by, written_at)
				VALUES (${page}, 1, '{"root":"page","elements":{}}', 'cli', now()),
				(${page}, 2, '{"root":"page","elements":{"a":1}}', 'cli', now())`;
			await up`
				INSERT INTO study_interviews (submission_id, stage_id, at, set_by)
				VALUES (${submission}, ${stage}, now(), 'page')`;
			await up`
				INSERT INTO study_debriefs (submission_id, stage_id, kind, held_on, created_by)
				VALUES (${submission}, ${stage}, 'technical', '2026-12-01', 'page')`;

			await apply("0036_study_home");

			const count = async (table: string) =>
				one(
					await up<{ n: number }[]>`
						SELECT count(*)::int AS n FROM ${up(table)}`,
				).n;
			expect(await count("study_topics")).toBe(2);
			expect(await count("study_pages")).toBe(1);
			expect(await count("study_page_revisions")).toBe(2);
			expect(await count("study_interviews")).toBe(1);
			expect(await count("study_debriefs")).toBe(1);
			expect(await count("study_stars")).toBe(0);
			expect(await count("study_home_layout")).toBe(0);

			// What the new tables accept and refuse.
			await up`INSERT INTO study_stars (entry_id) VALUES ('incident-response')`;
			await expect(
				up`INSERT INTO study_stars (entry_id) VALUES ('incident-response')`,
			).rejects.toMatchObject({ code: "23505" });
			await up`INSERT INTO study_home_layout (id, layout) VALUES (1, '{"components":[]}'::jsonb)`;
			await expect(
				up`INSERT INTO study_home_layout (id, layout) VALUES (2, '{}'::jsonb)`,
			).rejects.toMatchObject({ code: "23514" });
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("rename the value a person wrote to 'user' in every column and check: data survives 0039", async () => {
		const upgraded = `${database}_up39`;
		await admin`CREATE DATABASE ${admin(upgraded)}`;
		const upUrl = new URL(env.DATABASE_URL as string);
		upUrl.pathname = `/${upgraded}`;
		const up = postgres(upUrl.href, { max: 1, onnotice: () => {} });
		// The value before 0039. The earlier migrations were edited to say
		// 'user'; putting the old value back in their text rebuilds the
		// database as it was migrated before the rename.
		const OLD = "yuri";
		try {
			const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
			const journal = JSON.parse(
				readFileSync(`${folder}/meta/_journal.json`, "utf8"),
			) as { entries: { tag: string }[] };
			const apply = async (tag: string, old = false) => {
				const text = readFileSync(`${folder}/${tag}.sql`, "utf8");
				const file = old ? text.replaceAll("'user'", `'${OLD}'`) : text;
				for (const statement of file.split("--> statement-breakpoint")) {
					if (statement.trim()) await up.unsafe(statement);
				}
			};
			const tags = journal.entries.map((entry) => entry.tag);
			const last = tags.indexOf("0039_origin_user");
			expect(last).toBeGreaterThan(0);
			for (const tag of tags.slice(0, last)) await apply(tag, true);

			// The 0038 state: one row with the old value and one by the AI in
			// every column that holds it.
			const submission = one(
				await up<{ id: number }[]>`
					INSERT INTO submissions (title, company_name) VALUES ('SRE', 'Acme') RETURNING id`,
			).id;
			await up`
				INSERT INTO submission_stages (submission_id, stage, set_by)
				VALUES (${submission}, 'saved', ${OLD}), (${submission}, 'applied', 'ai')`;
			await up`
				INSERT INTO submission_fields (submission_id, label, type, position, value_origin)
				VALUES (${submission}, 'Name', 'text', 0, ${OLD}),
					(${submission}, 'Why', 'long_text', 1, 'ai'),
					(${submission}, 'Empty', 'text', 2, NULL)`;
			await up`
				INSERT INTO mail_drafts (submission_id, origin)
				VALUES (${submission}, ${OLD}), (${submission}, 'ai')`;
			await up`
				INSERT INTO submission_threads (submission_id, gmail_thread_id, linked_by)
				VALUES (${submission}, 't1', ${OLD}), (${submission}, 't2', 'ai')`;
			await up`
				INSERT INTO profile_entries (key, label, type, position, origin, reviewed_at)
				VALUES ('personal.name', 'Name', 'text', 0, ${OLD}, now()),
					('personal.city', 'City', 'text', 1, 'ai', NULL)`;
			// A story by the person may have no note; the AI's must.
			await up`
				INSERT INTO profile_stories (title, situation, task, action, result, competencies, origin, origin_note)
				VALUES ('Outage', 's', 't', 'a', 'r', '{ownership}', ${OLD}, NULL),
					('Migration', 's', 't', 'a', 'r', '{ownership}', 'ai', 'drafted from the CV')`;
			await up`
				INSERT INTO cv_items (slug, kind, title, content_by, position)
				VALUES ('lead', 'experience', 'Lead', ${OLD}, 0),
					('staff', 'experience', 'Staff', 'claude', 1)`;
			await up`
				INSERT INTO cv_versions (name, created_by)
				VALUES ('main', ${OLD}), ('tailored', 'claude')`;
			const columns = [
				["submission_stages", "set_by"],
				["submission_fields", "value_origin"],
				["mail_drafts", "origin"],
				["submission_threads", "linked_by"],
				["profile_entries", "origin"],
				["profile_stories", "origin"],
				["cv_items", "content_by"],
				["cv_versions", "created_by"],
			] as const;
			const values = async (table: string, column: string) =>
				(
					await up<{ value: string | null }[]>`
						SELECT ${up(column)} AS value FROM ${up(table)} ORDER BY id`
				).map((row) => row.value);
			const before = new Map<string, (string | null)[]>();
			for (const [table, column] of columns) {
				before.set(table, await values(table, column));
			}

			await apply("0039_origin_user");

			// Same rows, the old value renamed, every other value left alone.
			for (const [table, column] of columns) {
				expect(await values(table, column)).toEqual(
					before.get(table)?.map((v) => (v === OLD ? "user" : v)),
				);
			}
			// The checks take 'user' and refuse the old value.
			for (const [table, column] of columns) {
				await expect(
					up`UPDATE ${up(table)} SET ${up(column)} = ${OLD}`,
				).rejects.toMatchObject({ code: "23514" });
			}
			await expect(
				up`UPDATE profile_stories SET origin = 'ai', origin_note = NULL`,
			).rejects.toMatchObject({ code: "23514" });
			// The checks read as on a fresh database.
			const checks = async (sql: postgres.Sql) =>
				await sql<{ name: string; definition: string }[]>`
					SELECT conname AS name, pg_get_constraintdef(oid) AS definition
					FROM pg_constraint
					WHERE contype = 'c' AND pg_get_constraintdef(oid) LIKE '%''user''%'
					ORDER BY conname`;
			const upgradedChecks = await checks(up);
			expect(upgradedChecks.map((c) => c.name)).toEqual([
				"cv_items_content_by_check",
				"cv_versions_created_by_check",
				"mail_drafts_origin_check",
				"profile_entries_origin_check",
				"profile_stories_origin_check",
				"profile_stories_origin_note_check",
				"submission_fields_value_origin_check",
				"submission_stages_set_by_check",
				"submission_threads_linked_by_check",
			]);
			expect(upgradedChecks).toEqual(await checks(owner));
		} finally {
			await up.end({ timeout: 5 });
			await admin`DROP DATABASE IF EXISTS ${admin(upgraded)} WITH (FORCE)`;
		}
	});

	it("null the link when a posting, company or person a submission points at is deleted", async () => {
		const job = one(
			await owner<{ id: number }[]>`
			INSERT INTO jobs DEFAULT VALUES RETURNING id`,
		);
		const posting = one(
			await owner<{ id: number }[]>`
			INSERT INTO raw_postings (source, source_posting_id, job_id, url, title,
				company, workplace, description, first_seen_at, last_seen_at)
			VALUES ('linkedin', 'sm1', ${job.id}, 'https://example.invalid/sm1',
				'Engineer', 'Acme', 'remote', 'text', now(), now())
			RETURNING id`,
		);
		const company = one(
			await owner<{ id: number }[]>`
			INSERT INTO companies (name, name_key) VALUES ('Acme', 'acme') RETURNING id`,
		);
		const person = one(
			await owner<{ id: number }[]>`
			INSERT INTO company_people (company_id, name) VALUES (${company.id}, 'Sam')
			RETURNING id`,
		);
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (posting_id, company_id, title, company_name)
			VALUES (${posting.id}, ${company.id}, 'Engineer', 'Acme') RETURNING id`,
		);
		const stage = one(
			await owner<{ id: number }[]>`
			INSERT INTO submission_stages (submission_id, stage, person_id, set_by)
			VALUES (${submission.id}, 'saved', ${person.id}, 'user') RETURNING id`,
		);

		await owner`DELETE FROM company_people WHERE id = ${person.id}`;
		await owner`DELETE FROM companies WHERE id = ${company.id}`;
		await owner`DELETE FROM raw_postings WHERE id = ${posting.id}`;

		expect(
			one(
				await owner<{ posting_id: number | null; company_id: number | null }[]>`
				SELECT posting_id, company_id FROM submissions WHERE id = ${submission.id}`,
			),
		).toEqual({ posting_id: null, company_id: null });
		expect(
			one(
				await owner<{ person_id: number | null }[]>`
				SELECT person_id FROM submission_stages WHERE id = ${stage.id}`,
			),
		).toEqual({ person_id: null });
	});

	it("refuse the read-only role the submission and company tables", async () => {
		await expect(readonly`SELECT id FROM submissions`).rejects.toMatchObject({
			code: "42501",
		});
		await expect(
			readonly`SELECT value_text FROM submission_field_values`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`SELECT name FROM company_people`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(readonly`SELECT * FROM companies`).rejects.toMatchObject({
			code: "42501",
		});
	});

	it("refuse the read-only role the profile tables and a field's profile key", async () => {
		await expect(
			readonly`SELECT id FROM profile_entries`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`SELECT value_text FROM profile_entry_values`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`SELECT profile_key FROM submission_fields`,
		).rejects.toMatchObject({ code: "42501" });
	});

	it("refuse the read-only role the CV tables and a submission's CV revision", async () => {
		for (const [table, column] of [
			["cv_items", "text"],
			["cv_versions", "name"],
			["cv_revisions", "skills_title"],
			["cv_revision_items", "text"],
			["cv_picks", "reason"],
			["cv_item_tags", "tag"],
			["submissions", "cv_revision_id"],
		] as const) {
			await expect(
				readonly.unsafe(`SELECT ${column} FROM ${table}`),
				table,
			).rejects.toMatchObject({ code: "42501" });
		}
	});

	it("null the link of a CV version when its submission is deleted, keep a snapshot when its CV is deleted, and refuse to delete a snapshot a submission uses", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		const version = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_versions (name, submission_id, created_by) VALUES ('Acme CV', ${submission.id}, 'user')
			RETURNING id`,
		);
		const revision = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_revisions (version_id, number, frozen_at) VALUES (${version.id}, 1, now())
			RETURNING id`,
		);
		await owner`UPDATE submissions SET cv_revision_id = ${revision.id}
			WHERE id = ${submission.id}`;
		// The snapshot outlives its CV.
		await owner`DELETE FROM cv_versions WHERE id = ${version.id}`;
		expect(
			one(
				await owner<{ version_id: number | null }[]>`
				SELECT version_id FROM cv_revisions WHERE id = ${revision.id}`,
			),
		).toEqual({ version_id: null });
		// ON DELETE RESTRICT: PostgreSQL 18 reports restrict_violation (23001),
		// earlier versions foreign_key_violation (23503).
		await expect(
			owner`DELETE FROM cv_revisions WHERE id = ${revision.id}`,
		).rejects.toMatchObject({ code: "23001" });
		const linked = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_versions (name, submission_id, created_by) VALUES ('Linked CV', ${submission.id}, 'user')
			RETURNING id`,
		);
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			one(
				await owner<{ submission_id: number | null }[]>`
				SELECT submission_id FROM cv_versions WHERE id = ${linked.id}`,
			),
		).toEqual({ submission_id: null });
	});

	it("refuse a CV bullet with no parent, a parent on anything else, and a blank or untrimmed version name", async () => {
		await expect(
			owner`INSERT INTO cv_items (content_by, slug, kind, text, position) VALUES ('user', 'bullet-x', 'bullet', 'x', 0)`,
		).rejects.toMatchObject({ code: "23514" });
		const item = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_items (content_by, slug, kind, title, position) VALUES ('user', 'a-b', 'experience', 'A - B', 0)
			RETURNING id`,
		);
		await expect(
			owner`INSERT INTO cv_items (content_by, slug, kind, title, parent_id, position)
				VALUES ('user', 'project-p', 'project', 'P', ${item.id}, 0)`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO cv_items (content_by, slug, kind, text, position) VALUES ('user', 'poem-x', 'poem', 'x', 0)`,
		).rejects.toMatchObject({ code: "23514" });
		for (const name of ["", "  ", " Acme"]) {
			await expect(
				owner`INSERT INTO cv_versions (name, created_by) VALUES (${name}, 'user')`,
				name,
			).rejects.toMatchObject({ code: "23514" });
		}
	});

	it("refuse a CV id that is malformed or used twice, an unknown author, template or pick mark, and a pick used twice", async () => {
		for (const slug of [
			"ab",
			"Upper",
			"two--hyphens",
			"-lead",
			"x".repeat(61),
		]) {
			await expect(
				owner`INSERT INTO cv_items (content_by, slug, kind, text, position) VALUES ('user', ${slug}, 'summary', 'x', 0)`,
				slug,
			).rejects.toMatchObject({ code: "23514" });
		}
		const item = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_items (content_by, slug, kind, text, position) VALUES ('user', 'same-id', 'summary', 'x', 0)
			RETURNING id`,
		);
		await expect(
			owner`INSERT INTO cv_items (content_by, slug, kind, text, position) VALUES ('robot', 'by-robot', 'summary', 'x', 0)`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO cv_items (content_by, slug, kind, text, position) VALUES ('user', 'same-id', 'summary', 'y', 1)`,
		).rejects.toMatchObject({ code: "23505" });
		// A version of an item points at it, and goes null when it is deleted.
		const reworded = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_items (content_by, slug, kind, text, position, version_of)
			VALUES ('claude', 'same-id-v2', 'summary', 'z', 2, ${item.id}) RETURNING id`,
		);
		await expect(
			owner`INSERT INTO cv_items (content_by, slug, kind, text, position, version_of)
				VALUES ('user', 'orphan-v2', 'summary', 'z', 3, 999999)`,
		).rejects.toMatchObject({ code: "23503" });
		await expect(
			owner`INSERT INTO cv_versions (name, created_by) VALUES ('Robot', 'robot')`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO cv_versions (name, created_by, template) VALUES ('Plain', 'user', 'plain')`,
		).rejects.toMatchObject({ code: "23514" });
		const version = one(
			await owner<{ id: number; template: string; needs_approval: boolean }[]>`
			INSERT INTO cv_versions (name, created_by) VALUES ('Ids', 'claude')
			RETURNING id, template, needs_approval`,
		);
		expect(version).toMatchObject({ template: "site", needs_approval: false });
		await owner`INSERT INTO cv_picks (version_id, item_id, position) VALUES (${version.id}, ${item.id}, 0)`;
		await expect(
			owner`INSERT INTO cv_picks (version_id, item_id, position) VALUES (${version.id}, ${item.id}, 1)`,
		).rejects.toMatchObject({ code: "23505" });
		await expect(
			owner`INSERT INTO cv_picks (version_id, item_id, position, pending)
				VALUES (${version.id}, ${reworded.id}, 1, 'maybe')`,
		).rejects.toMatchObject({ code: "23514" });
		await owner`INSERT INTO cv_picks (version_id, item_id, position, pending, reason)
			VALUES (${version.id}, ${reworded.id}, 1, 'added', 'fits the posting')`;
		// A tag is a short lower case label, once per item, and goes with its item.
		await owner`INSERT INTO cv_item_tags (item_id, tag) VALUES (${item.id}, 'sre')`;
		await expect(
			owner`INSERT INTO cv_item_tags (item_id, tag) VALUES (${item.id}, 'sre')`,
		).rejects.toMatchObject({ code: "23505" });
		for (const bad of [
			"Upper",
			"two words",
			"a--b",
			"-a",
			"",
			"x".repeat(25),
		]) {
			await expect(
				owner`INSERT INTO cv_item_tags (item_id, tag) VALUES (${item.id}, ${bad})`,
				bad,
			).rejects.toMatchObject({ code: "23514" });
		}
		await owner`INSERT INTO cv_item_tags (item_id, tag) VALUES (${reworded.id}, 'sre')`;
		// A pick goes with its CV and with its item.
		await owner`DELETE FROM cv_items WHERE id = ${reworded.id}`;
		expect(await owner`SELECT item_id FROM cv_item_tags`).toEqual([
			{ item_id: item.id },
		]);
		expect(
			await owner`SELECT item_id FROM cv_picks WHERE version_id = ${version.id}`,
		).toEqual([{ item_id: item.id }]);
		const revision = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_revisions (version_id, number, frozen_at) VALUES (${version.id}, 1, now()) RETURNING id`,
		);
		await expect(
			owner`INSERT INTO cv_revisions (version_id, number, frozen_at, template)
				VALUES (${version.id}, 2, now(), 'plain')`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO cv_revisions (version_id, number) VALUES (${version.id}, 3)`,
		).rejects.toMatchObject({ code: "23502" });
		const entry = (slug: string | null) =>
			owner`INSERT INTO cv_revision_items (revision_id, kind, position, slug, title)
				VALUES (${revision.id}, 'skill', 0, ${slug}, 'Zig')`;
		await expect(entry("Bad Id")).rejects.toMatchObject({ code: "23514" });
		await expect(entry(null)).rejects.toMatchObject({ code: "23502" });
		await entry("zig");
		await expect(entry("zig")).rejects.toMatchObject({ code: "23505" });
		await owner`DELETE FROM cv_versions WHERE id = ${version.id}`;
		expect(
			await owner`SELECT item_id FROM cv_picks WHERE version_id = ${version.id}`,
		).toHaveLength(0);
	});

	it("refuse the read-only role the mail tables and a person's email", async () => {
		for (const [table, column] of [
			["submission_threads", "subject"],
			["mail_drafts", "body"],
			["company_people", "email"],
		] as const) {
			await expect(
				readonly.unsafe(`SELECT ${column} FROM ${table}`),
				table,
			).rejects.toMatchObject({ code: "42501" });
		}
	});

	it("delete a submission's threads and drafts with it, and keep a draft whose thread is unlinked", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		const thread = one(
			await owner<{ id: number }[]>`
			INSERT INTO submission_threads (submission_id, gmail_thread_id, linked_by)
			VALUES (${submission.id}, 't1', 'ai') RETURNING id`,
		);
		await expect(
			owner`INSERT INTO submission_threads (submission_id, gmail_thread_id, linked_by)
				VALUES (${submission.id}, 't1', 'user')`,
		).rejects.toMatchObject({ code: "23505" });
		const draft = one(
			await owner<{ id: number }[]>`
			INSERT INTO mail_drafts (submission_id, thread_id, origin)
			VALUES (${submission.id}, ${thread.id}, 'ai') RETURNING id`,
		);
		await expect(
			owner`UPDATE mail_drafts SET status = 'sent' WHERE id = ${draft.id}`,
		).rejects.toMatchObject({ code: "23514" });
		// Migration 0019: a draft can be sending, and a send settled by hand is
		// sent with a time but no Gmail ID.
		await owner`UPDATE mail_drafts SET status = 'sending' WHERE id = ${draft.id}`;
		await expect(
			owner`UPDATE mail_drafts SET status = 'bogus' WHERE id = ${draft.id}`,
		).rejects.toMatchObject({ code: "23514" });
		await owner`UPDATE mail_drafts SET status = 'sent', sent_at = now() WHERE id = ${draft.id}`;
		await owner`UPDATE mail_drafts SET status = 'draft', sent_at = null WHERE id = ${draft.id}`;
		await owner`DELETE FROM submission_threads WHERE id = ${thread.id}`;
		expect(
			one(
				await owner<{ thread_id: number | null }[]>`
				SELECT thread_id FROM mail_drafts WHERE id = ${draft.id}`,
			),
		).toEqual({ thread_id: null });
		await expect(
			owner`INSERT INTO mail_drafts (submission_id, origin) VALUES (9999999, 'ai')`,
		).rejects.toMatchObject({ code: "23503" });
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			await owner`SELECT id FROM mail_drafts WHERE id = ${draft.id}`,
		).toHaveLength(0);
	});

	it("refuse the read-only role the agent-run tables", async () => {
		for (const [table, column] of [
			["agent_runs", "answer"],
			["agent_run_inputs", "value"],
			["agent_run_steps", "result"],
		] as const) {
			await expect(
				readonly.unsafe(`SELECT ${column} FROM ${table}`),
				table,
			).rejects.toMatchObject({ code: "42501" });
		}
	});

	it("refuse the read-only role the sandbox chat tables, every column", async () => {
		for (const [table, columns] of Object.entries(READONLY_EXCLUDED).filter(
			([table]) => table.startsWith("agent_chat"),
		)) {
			for (const column of columns) {
				await expect(
					readonly.unsafe(`SELECT ${column} FROM ${table}`),
					`${table}.${column}`,
				).rejects.toMatchObject({ code: "42501" });
			}
		}
	});

	it("keep a sandbox chat when its submission is deleted, number its changes, and delete its messages and parts with it", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		const chat = one(
			await owner<{ id: number; seq: string }[]>`
			INSERT INTO agent_chats (title, harness, model, shell, max_turn_minutes, workflow_id, started_by, submission_id)
			VALUES ('Blank', 'claude-code', 'default', true, 30, 'agent-chat-1', 'page', ${submission.id})
			RETURNING id, seq`,
		);
		const message = one(
			await owner<{ id: number; seq: string }[]>`
			INSERT INTO agent_chat_messages (chat_id, position, text, sent_by)
			VALUES (${chat.id}, 1, 'hi', 'page') RETURNING id, seq`,
		);
		expect(Number(message.seq)).toBeGreaterThan(Number(chat.seq));
		await owner`INSERT INTO agent_chat_parts (message_id, attempt, position, kind, input)
			VALUES (${message.id}, 1, 0, 'text', 'hello')`;
		await expect(
			owner`INSERT INTO agent_chat_parts (message_id, attempt, position, kind)
				VALUES (${message.id}, 1, 0, 'text')`,
		).rejects.toMatchObject({ code: "23505" });
		await expect(
			owner`INSERT INTO agent_chat_messages (chat_id, position, text, sent_by)
				VALUES (${chat.id}, 2, 'x', 'nobody')`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO agent_chats (title, harness, model, shell, max_turn_minutes, workflow_id, started_by)
				VALUES ('x', 'pi', 'default', true, 30, 'w', 'page')`,
		).rejects.toMatchObject({ code: "23514" });
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			one(
				await owner<{ submission_id: number | null }[]>`
				SELECT submission_id FROM agent_chats WHERE id = ${chat.id}`,
			),
		).toEqual({ submission_id: null });
		await owner`DELETE FROM agent_chats WHERE id = ${chat.id}`;
		expect(
			await owner`SELECT id FROM agent_chat_messages WHERE chat_id = ${chat.id}`,
		).toHaveLength(0);
		expect(
			await owner`SELECT id FROM agent_chat_parts WHERE message_id = ${message.id}`,
		).toHaveLength(0);
	});

	it("keep an agent run when its submission is deleted, and delete its inputs and steps with it", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		const run = one(
			await owner<{ id: number }[]>`
			INSERT INTO agent_runs (agent, started_by, workflow_id, submission_id)
			VALUES ('field-filler', 'page', 'agent-run-1', ${submission.id})
			RETURNING id`,
		);
		await owner`INSERT INTO agent_run_inputs (run_id, name, value)
			VALUES (${run.id}, 'submissionId', ${String(submission.id)})`;
		await owner`INSERT INTO agent_run_steps (run_id, number, kind, ok)
			VALUES (${run.id}, 1, 'model', true)`;
		await expect(
			owner`INSERT INTO agent_run_steps (run_id, number, kind, ok)
				VALUES (${run.id}, 1, 'model', true)`,
		).rejects.toMatchObject({ code: "23505" });
		await expect(
			owner`INSERT INTO agent_run_steps (run_id, number, kind, ok, child_run_id)
				VALUES (${run.id}, 2, 'tool', true, ${run.id})`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO agent_run_steps (run_id, number, kind, ok, result)
				VALUES (${run.id}, 3, 'model', true, ${"x".repeat(2001)})`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO agent_runs (agent, started_by, workflow_id, submission_id)
				VALUES ('x', 'page', 'w', 9999999)`,
		).rejects.toMatchObject({ code: "23503" });
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			one(
				await owner<{ submission_id: number | null }[]>`
				SELECT submission_id FROM agent_runs WHERE id = ${run.id}`,
			),
		).toEqual({ submission_id: null });
		await owner`DELETE FROM agent_runs WHERE id = ${run.id}`;
		expect(
			await owner`SELECT id FROM agent_run_inputs WHERE run_id = ${run.id}`,
		).toHaveLength(0);
		expect(
			await owner`SELECT id FROM agent_run_steps WHERE run_id = ${run.id}`,
		).toHaveLength(0);
	});

	it("refuse the read-only role the attempts of the submit step, every column", async () => {
		for (const column of [
			"id",
			"submission_id",
			"kind",
			"driver",
			"outcome",
			"reason",
			"final_url",
			"page_text",
			"before_path",
			"after_path",
			"fingerprint",
			"workflow_id",
			"started_at",
			"finished_at",
		]) {
			await expect(
				readonly.unsafe(`SELECT ${column} FROM submission_attempts`),
				column,
			).rejects.toMatchObject({ code: "42501" });
		}
	});

	it("keep the attempts of a submission in order, allow one running, tie the end to the outcome and delete them with the submission", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		for (const state of [
			"awaiting_approval",
			"in_progress",
			"submitted",
			"failed",
			"not_started",
		]) {
			await owner`UPDATE submissions SET apply_action = ${state} WHERE id = ${submission.id}`;
		}
		await expect(
			owner`UPDATE submissions SET apply_action = 'done' WHERE id = ${submission.id}`,
		).rejects.toMatchObject({ code: "23514" });

		await owner`INSERT INTO submission_attempts (submission_id, kind, driver, fingerprint, workflow_id)
			VALUES (${submission.id}, 'submit', 'playwright', 'f', 'apply-run-1')`;
		// A second running attempt for the submission.
		await expect(
			owner`INSERT INTO submission_attempts (submission_id, kind, driver, fingerprint, workflow_id)
				VALUES (${submission.id}, 'preview', 'playwright', 'f', 'apply-run-2')`,
		).rejects.toMatchObject({ code: "23505" });
		// An outcome without an end, an end without an outcome, a text too long.
		await expect(
			owner`UPDATE submission_attempts SET outcome = 'failed' WHERE submission_id = ${submission.id}`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`UPDATE submission_attempts SET finished_at = now() WHERE submission_id = ${submission.id}`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`UPDATE submission_attempts SET outcome = 'failed', finished_at = now(), page_text = ${"x".repeat(20001)} WHERE submission_id = ${submission.id}`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`UPDATE submission_attempts SET outcome = 'done', finished_at = now() WHERE submission_id = ${submission.id}`,
		).rejects.toMatchObject({ code: "23514" });
		await owner`UPDATE submission_attempts SET outcome = 'failed', finished_at = now() WHERE submission_id = ${submission.id}`;
		// Finished: the next may run.
		await owner`INSERT INTO submission_attempts (submission_id, kind, driver, fingerprint, workflow_id)
			VALUES (${submission.id}, 'preview', 'firecrawl', 'f', 'apply-run-2')`;
		await expect(
			owner`INSERT INTO submission_attempts (submission_id, kind, driver, fingerprint, workflow_id)
				VALUES (${submission.id}, 'x', 'playwright', 'f', 'w')`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO submission_attempts (submission_id, kind, driver, fingerprint, workflow_id)
				VALUES (9999999, 'submit', 'playwright', 'f', 'w')`,
		).rejects.toMatchObject({ code: "23503" });
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			await owner`SELECT id FROM submission_attempts WHERE submission_id = ${submission.id}`,
		).toHaveLength(0);
	});

	it("null the source submission of a profile entry when the submission is deleted", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		const entry = one(
			await owner<{ id: number }[]>`
			INSERT INTO profile_entries (key, label, type, position, origin, source_submission_id)
			VALUES ('answers.why', 'Why?', 'long_text', 0, 'ai', ${submission.id})
			RETURNING id`,
		);
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			one(
				await owner<{ source_submission_id: number | null }[]>`
				SELECT source_submission_id FROM profile_entries WHERE id = ${entry.id}`,
			),
		).toEqual({ source_submission_id: null });
	});

	it("refuse a profile entry whose key is not section.name, and a repeated key", async () => {
		for (const key of ["nodot", "Upper.case", "a..b", ".a", "a.", "a b.c"]) {
			await expect(
				owner`INSERT INTO profile_entries (key, label, type, position, origin)
					VALUES (${key}, 'L', 'text', 0, 'user')`,
				key,
			).rejects.toMatchObject({ code: "23514" });
		}
		await owner`INSERT INTO profile_entries (key, label, type, position, origin)
			VALUES ('a.b.c', 'L', 'text', 0, 'user')`;
		await expect(
			owner`INSERT INTO profile_entries (key, label, type, position, origin)
				VALUES ('a.b.c', 'L', 'text', 0, 'user')`,
		).rejects.toMatchObject({ code: "23505" });
	});

	it("refuse a submission whose form_url is not an http or https link", async () => {
		await expect(
			owner`INSERT INTO submissions (title, company_name, form_url)
				VALUES ('T', 'C', 'javascript:x')`,
		).rejects.toMatchObject({ code: "23514" });
	});
});

// The CV ids migration (0021, SM7) on a database that already holds CV rows.
describe.skipIf(!TEST_URL)("migration 0021 on a database with CV rows", () => {
	const database = `exporter_test_${randomBytes(4).toString("hex")}`;
	const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
	const before = mkdtempSync(join(tmpdir(), "exporter-migrations-"));
	const through23 = mkdtempSync(join(tmpdir(), "exporter-migrations-"));
	let admin: postgres.Sql;
	let owner: postgres.Sql;

	beforeAll(async () => {
		const base = new URL(TEST_URL as string);
		admin = postgres(base.href, { max: 1, onnotice: () => {} });
		await admin`CREATE DATABASE ${admin(database)}`;
		const url = new URL(base.href);
		url.pathname = `/${database}`;
		owner = postgres(url.href, { max: 1, onnotice: () => {} });

		// The migrations up to 0020 and up to 0023: copies of the folder, the
		// journal cut.
		for (const [copy, last] of [
			[before, 20],
			[through23, 23],
		] as const) {
			cpSync(folder, copy, { recursive: true });
			const journalPath = join(copy, "meta", "_journal.json");
			const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
				entries: { idx: number }[];
			};
			journal.entries = journal.entries.filter((entry) => entry.idx <= last);
			writeFileSync(journalPath, JSON.stringify(journal));
		}
	});

	afterAll(async () => {
		await owner?.end({ timeout: 5 });
		if (admin) {
			await admin`DROP DATABASE IF EXISTS ${admin(database)} WITH (FORCE)`;
			await admin.end({ timeout: 5 });
		}
		rmSync(before, { recursive: true, force: true });
		rmSync(through23, { recursive: true, force: true });
	});

	it("names each pool item, keys the entries across revisions and sets the author", async () => {
		await applyMigrations(drizzle(owner), { migrationsFolder: before });
		await owner`INSERT INTO cv_items (kind, title, position) VALUES ('skill', 'Go', 0)`;
		await owner`INSERT INTO cv_items (kind, title, position) VALUES ('experience', 'Dev - Acme', 0)`;
		await owner`INSERT INTO cv_items (kind, text, parent_id, position) VALUES ('bullet', 'Did it', 2, 0)`;
		await owner`INSERT INTO cv_versions (name) VALUES ('A'), ('B')`;
		await owner`INSERT INTO cv_revisions (version_id, number) VALUES (1, 1), (1, 2), (1, 3), (2, 1)`;
		// Version A, revision 1 (id 1): the skill, the experience, its bullet,
		// and an entry that exists only here. Revisions 2 and 3 copy them.
		for (const revision of [1, 2, 3]) {
			await owner`INSERT INTO cv_revision_items (revision_id, item_id, kind, position, base_title)
				VALUES (${revision}, 1, 'skill', 0, 'Go')`;
			const [parent] = await owner<{ id: number }[]>`
				INSERT INTO cv_revision_items (revision_id, item_id, kind, position, base_title)
				VALUES (${revision}, 2, 'experience', 0, 'Dev - Acme') RETURNING id`;
			await owner`INSERT INTO cv_revision_items (revision_id, item_id, parent_id, kind, position, base_text)
				VALUES (${revision}, 3, ${parent?.id as number}, 'bullet', 0, 'Did it')`;
			await owner`INSERT INTO cv_revision_items (revision_id, item_id, kind, position, base_title)
				VALUES (${revision}, NULL, 'skill', 1, 'Zig')`;
		}
		await owner`INSERT INTO cv_revision_items (revision_id, item_id, kind, position, base_title)
			VALUES (4, 1, 'skill', 0, 'Go')`;

		await applyMigrations(drizzle(owner), { migrationsFolder: through23 });

		// Every existing entry is shown (0023): no CV's output changes.
		expect(
			await owner`SELECT DISTINCT archived FROM cv_revision_items`,
		).toEqual([{ archived: false }]);
		expect(
			await owner`SELECT id, slug, content_by FROM cv_items ORDER BY id`,
		).toEqual([
			{ id: 1, slug: "skill-1", content_by: "user" },
			{ id: 2, slug: "experience-2", content_by: "user" },
			{ id: 3, slug: "bullet-3", content_by: "user" },
		]);
		expect(
			await owner`SELECT id, created_by FROM cv_versions ORDER BY id`,
		).toEqual([
			{ id: 1, created_by: "user" },
			{ id: 2, created_by: "user" },
		]);
		expect(await owner`SELECT DISTINCT author FROM cv_revisions`).toEqual([
			{ author: "user" },
		]);

		const rows = await owner<
			{
				id: number;
				revision_id: number;
				item_id: number | null;
				entry_key: number;
				slug: string | null;
				removed: boolean;
			}[]
		>`SELECT id, revision_id, item_id, entry_key, slug, removed FROM cv_revision_items ORDER BY id`;
		const keyOf = (revision: number, item: number | null, title?: string) => {
			const found = rows.find(
				(row) => row.revision_id === revision && row.item_id === item,
			);
			expect(found, `${revision}/${item}/${title}`).toBeDefined();
			return found?.entry_key;
		};
		const first = rows.filter((row) => row.revision_id === 1);
		// The oldest revision keys each row by its own id.
		for (const row of first) expect(row.entry_key).toBe(row.id);
		// A later revision takes the key of the same pool item before it.
		for (const item of [1, 2, 3]) {
			expect(keyOf(2, item)).toBe(keyOf(1, item));
			expect(keyOf(3, item)).toBe(keyOf(1, item));
		}
		// Another version's entry for the same pool item has its own key.
		expect(keyOf(4, 1)).not.toBe(keyOf(1, 1));
		// An entry with no pool item cannot be matched: its own id each time.
		const own = rows.filter((row) => row.item_id === null);
		expect(own).toHaveLength(3);
		for (const row of own) expect(row.entry_key).toBe(row.id);
		// Nothing is marked, and no entry has its own id yet.
		expect(rows.every((row) => row.slug === null && !row.removed)).toBe(true);

		// A new entry takes a number after every key in use.
		const [added] = await owner<{ entry_key: number }[]>`
			INSERT INTO cv_revision_items (revision_id, item_id, kind, position, base_title)
			VALUES (4, 2, 'experience', 1, 'Dev - Acme') RETURNING entry_key`;
		expect(added?.entry_key).toBeGreaterThan(
			Math.max(...rows.map((r) => r.entry_key)),
		);
	});
});

// The library and picks migration (0024, SM8) on a database at 0023 that holds
// CVs of every kind the design names.
describe.skipIf(!TEST_URL)("migration 0024 on a database with CVs", () => {
	const database = `exporter_test_${randomBytes(4).toString("hex")}`;
	const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
	const through23 = mkdtempSync(join(tmpdir(), "exporter-migrations-"));
	let admin: postgres.Sql;
	let owner: postgres.Sql;

	beforeAll(async () => {
		const base = new URL(TEST_URL as string);
		admin = postgres(base.href, { max: 1, onnotice: () => {} });
		await admin`CREATE DATABASE ${admin(database)}`;
		const url = new URL(base.href);
		url.pathname = `/${database}`;
		owner = postgres(url.href, { max: 1, onnotice: () => {} });

		cpSync(folder, through23, { recursive: true });
		const journalPath = join(through23, "meta", "_journal.json");
		const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
			entries: { idx: number }[];
		};
		journal.entries = journal.entries.filter((entry) => entry.idx <= 23);
		writeFileSync(journalPath, JSON.stringify(journal));
	});

	afterAll(async () => {
		await owner?.end({ timeout: 5 });
		if (admin) {
			await admin`DROP DATABASE IF EXISTS ${admin(database)} WITH (FORCE)`;
			await admin.end({ timeout: 5 });
		}
		rmSync(through23, { recursive: true, force: true });
	});

	type Shown = {
		id: number;
		parent: number | null;
		kind: string;
		position: number;
		content: string;
	};
	const KIND_ORDER = [
		"header",
		"summary",
		"highlight",
		"skill",
		"experience",
		"project",
		"bullet",
	];
	/** What a render shows: top-level entries by kind and position, each parent followed by its bullets. */
	function shown(rows: Shown[]): string[] {
		const out: string[] = [];
		const tops = rows
			.filter((row) => row.parent === null)
			.sort(
				(a, b) =>
					KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
					a.position - b.position ||
					a.id - b.id,
			);
		for (const top of tops) {
			out.push(`${top.kind}: ${top.content}`);
			for (const bullet of rows
				.filter((row) => row.parent === top.id)
				.sort((a, b) => a.position - b.position || a.id - b.id)) {
				out.push(`  ${bullet.kind}: ${bullet.content}`);
			}
		}
		return out;
	}

	it("turns revisions into picks, versions and snapshots", async () => {
		await applyMigrations(drizzle(owner), { migrationsFolder: through23 });

		// The pool.
		const item = async (
			slug: string,
			kind: string,
			fields: {
				title?: string;
				text?: string;
				link?: string;
				period?: string;
				weight?: number;
				parent?: number;
				position?: number;
				archived?: boolean;
			},
		) =>
			one(
				await owner<{ id: number }[]>`
				INSERT INTO cv_items (slug, kind, title, text, link, period, weight, parent_id, position, archived, content_by)
				VALUES (${slug}, ${kind}, ${fields.title ?? null}, ${fields.text ?? null}, ${fields.link ?? null},
					${fields.period ?? null}, ${fields.weight ?? null}, ${fields.parent ?? null},
					${fields.position ?? 0}, ${fields.archived ?? false}, 'user')
				RETURNING id`,
			).id;
		const name = await item("name-line", "header", {
			title: "name",
			text: "Sam Rivers",
		});
		const summary = await item("summary-main", "summary", {
			text: "Builds platforms.",
		});
		const go = await item("skill-go", "skill", { title: "Go", weight: 9 });
		const perl = await item("skill-perl", "skill", {
			title: "Perl",
			weight: 2,
			archived: true,
		});
		const staff = await item("staff-brightloom", "experience", {
			title: "Staff Engineer - Brightloom",
			period: "11/2022 to Present",
			text: "A made-up maker of lamps.",
		});
		const cut = await item("cut-pipeline", "bullet", {
			text: "Cut the pipeline",
			parent: staff,
			position: 0,
		});
		const lamp = await item("lamp-ctl-cli", "bullet", {
			text: "Wrote lamp-ctl",
			parent: staff,
			position: 1,
		});
		const mentor = await item("mentoring", "bullet", {
			text: "Mentored",
			parent: staff,
			position: 2,
		});
		const anvil = await item("anvil-cli", "project", {
			title: "Anvil CLI",
			link: "https://example.invalid/anvil",
		});
		await item("summary-main-v2", "summary", { text: "Taken." });

		// The submission a snapshot was attached to.
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme') RETURNING id`,
		).id;

		const cv = async (name: string, by: string, from?: number) =>
			one(
				await owner<{ id: number }[]>`
				INSERT INTO cv_versions (name, created_by, from_version_id)
				VALUES (${name}, ${by}, ${from ?? null}) RETURNING id`,
			).id;
		const revision = async (
			versionId: number,
			number: number,
			by: string,
			frozen: boolean,
			settings: { skills?: string; min?: number; experience?: string } = {},
		) =>
			one(
				await owner<{ id: number }[]>`
				INSERT INTO cv_revisions (version_id, number, author, frozen_at,
					skills_title, skills_min_weight, experience_title)
				VALUES (${versionId}, ${number}, ${by}, ${frozen ? new Date().toISOString() : null},
					${settings.skills ?? "Skills"}, ${settings.min ?? 1},
					${settings.experience ?? "Professional Experience"})
				RETURNING id`,
			).id;
		const entry = async (
			revisionId: number,
			kind: string,
			position: number,
			fields: {
				item?: number;
				parent?: number;
				base?: Record<string, string | number | null>;
				override?: Record<string, string | number | null>;
				slug?: string;
				review?: string;
				reason?: string;
				removed?: boolean;
				archived?: boolean;
			},
		) => {
			const row: Record<string, unknown> = {
				revision_id: revisionId,
				kind,
				position,
				item_id: fields.item ?? null,
				parent_id: fields.parent ?? null,
				slug: fields.slug ?? null,
				review: fields.review ?? null,
				reason: fields.reason ?? null,
				removed: fields.removed ?? false,
				archived: fields.archived ?? false,
			};
			for (const [key, value] of Object.entries(fields.base ?? {})) {
				row[`base_${key}`] = value;
			}
			for (const [key, value] of Object.entries(fields.override ?? {})) {
				row[`override_${key}`] = value;
			}
			return one(
				await owner<{ id: number }[]>`
				INSERT INTO cv_revision_items ${owner(row as never)} RETURNING id`,
			).id;
		};

		// CV "Main": an old frozen revision that was sent, and a newer one in use.
		const main = await cv("Main", "user");
		const sent = await revision(main, 1, "user", true);
		await owner`UPDATE submissions SET cv_revision_id = ${sent} WHERE id = ${submission}`;
		await entry(sent, "header", 0, {
			item: name,
			base: { title: "name", text: "Sam Rivers" },
		});
		await entry(sent, "summary", 0, {
			item: summary,
			base: { text: "Builds platforms." },
			override: { text: "Old wording" },
		});
		const sentStaff = await entry(sent, "experience", 0, {
			item: staff,
			base: {
				title: "Staff Engineer - Brightloom",
				period: "11/2022 to Present",
				text: "A made-up maker of lamps.",
			},
		});
		await entry(sent, "bullet", 0, {
			item: cut,
			parent: sentStaff,
			base: { text: "Cut the pipeline" },
			override: { text: "Edited bullet" },
		});
		await entry(sent, "skill", 0, {
			item: perl,
			base: { title: "Perl", weight: 2 },
			archived: true,
		});
		await entry(sent, "skill", 1, { base: { title: "Zig", weight: 6 } });

		const mainNow = await revision(main, 2, "user", false);
		await entry(mainNow, "header", 0, {
			item: name,
			base: { title: "name", text: "Sam Rivers" },
		});
		await entry(mainNow, "summary", 0, {
			item: summary,
			base: { text: "Builds platforms." },
			override: { text: "Builds great platforms." },
		});
		await entry(mainNow, "skill", 0, {
			item: go,
			base: { title: "Go", weight: 9 },
		});
		await entry(mainNow, "skill", 1, { base: { title: "Zig", weight: 6 } });
		await entry(mainNow, "skill", 2, {
			item: perl,
			base: { title: "Perl", weight: 2 },
			archived: true,
		});
		const nowStaff = await entry(mainNow, "experience", 0, {
			item: staff,
			base: {
				title: "Staff Engineer - Brightloom",
				period: "11/2022 to Present",
				text: "A made-up maker of lamps.",
			},
		});
		await entry(mainNow, "bullet", 0, {
			item: lamp,
			parent: nowStaff,
			base: { text: "Wrote lamp-ctl" },
		});
		await entry(mainNow, "bullet", 1, {
			item: cut,
			parent: nowStaff,
			base: { text: "Cut the pipeline" },
		});
		await entry(mainNow, "bullet", 2, {
			item: mentor,
			parent: nowStaff,
			base: { text: "Mentored" },
			override: { text: "Mentored engineers" },
		});
		await entry(mainNow, "bullet", 3, {
			parent: nowStaff,
			base: { text: "Own bullet" },
		});
		const nowFree = await entry(mainNow, "experience", 1, {
			slug: "freelance-self",
			base: { title: "Freelance - Self", period: "2020 to 2022" },
		});
		await entry(mainNow, "bullet", 0, {
			parent: nowFree,
			base: { text: "Did things" },
		});

		// CV "Fork": forked from Main, with other section settings.
		const fork = await cv("Fork", "user", main);
		const forkRev = await revision(fork, 1, "user", false, {
			skills: "Core skills",
			min: 3,
			experience: "Work",
		});
		await entry(forkRev, "header", 0, {
			item: name,
			base: { title: "name", text: "Sam Rivers" },
		});
		await entry(forkRev, "summary", 0, {
			item: summary,
			base: { text: "Builds platforms." },
			override: { text: "Builds great platforms." },
		});
		await entry(forkRev, "skill", 0, {
			item: go,
			base: { title: "Go", weight: 9 },
		});
		const forkFree = await entry(forkRev, "experience", 0, {
			slug: "freelance-self",
			base: { title: "Freelance - Self", period: "2020 to 2022" },
		});
		await entry(forkRev, "bullet", 0, {
			parent: forkFree,
			base: { text: "Did things" },
		});

		// CV "Claude": Claude's revision, with a proposed addition, a proposed
		// removal and a proposed rewording.
		const claude = await cv("Claude", "claude", main);
		const claudeRev = await revision(claude, 1, "claude", false);
		await entry(claudeRev, "header", 0, {
			item: name,
			base: { title: "name", text: "Sam Rivers" },
		});
		await entry(claudeRev, "summary", 0, {
			item: summary,
			base: { text: "Builds platforms." },
			override: { text: "Claude summary" },
			review: "pending",
			reason: "fits the posting",
		});
		await entry(claudeRev, "skill", 0, {
			base: { title: "Rust", weight: 8 },
			review: "pending",
			reason: "the posting asks for Rust",
		});
		await entry(claudeRev, "project", 0, {
			item: anvil,
			base: { title: "Anvil CLI", link: "https://example.invalid/anvil" },
			review: "pending",
			removed: true,
			reason: "not relevant",
		});
		await owner`INSERT INTO cv_merges (target_version_id, source_version_id) VALUES (${main}, ${fork})`;

		// What the CVs without pending entries show before the move.
		const before = async (revisionId: number) =>
			shown(
				(
					await owner<
						{
							id: number;
							parent_id: number | null;
							kind: string;
							position: number;
							content: string;
						}[]
					>`
					SELECT id, parent_id, kind, position,
						concat_ws('|', coalesce(override_title, base_title),
							coalesce(override_text, base_text), coalesce(override_link, base_link),
							coalesce(override_period, base_period), coalesce(override_weight, base_weight)) AS content
					FROM cv_revision_items
					WHERE revision_id = ${revisionId} AND NOT archived AND NOT removed`
				).map((row) => ({ ...row, parent: row.parent_id })),
			);
		const mainBefore = await before(mainNow);
		const forkBefore = await before(forkRev);
		expect(mainBefore).toHaveLength(11);

		await applyMigrations(drizzle(owner), { migrationsFolder: folder });

		// New library items, with their versions, authors and parents.
		expect(
			await owner`
			SELECT i.slug, i.kind, o.slug AS version_of, p.slug AS parent, i.content_by, i.text, i.title
			FROM cv_items i LEFT JOIN cv_items o ON o.id = i.version_of
				LEFT JOIN cv_items p ON p.id = i.parent_id
			WHERE i.id > ${anvil + 1} ORDER BY i.id`,
		).toEqual([
			{
				slug: "summary-main-v3",
				kind: "summary",
				version_of: "summary-main",
				parent: null,
				content_by: "user",
				text: "Builds great platforms.",
				title: null,
			},
			{
				slug: "zig",
				kind: "skill",
				version_of: null,
				parent: null,
				content_by: "user",
				text: null,
				title: "Zig",
			},
			{
				slug: "freelance-self",
				kind: "experience",
				version_of: null,
				parent: null,
				content_by: "user",
				text: null,
				title: "Freelance - Self",
			},
			{
				slug: "did-things",
				kind: "bullet",
				version_of: null,
				parent: "freelance-self",
				content_by: "user",
				text: "Did things",
				title: null,
			},
			{
				slug: "mentoring-v2",
				kind: "bullet",
				version_of: "mentoring",
				parent: "staff-brightloom",
				content_by: "user",
				text: "Mentored engineers",
				title: null,
			},
			{
				slug: "own-bullet",
				kind: "bullet",
				version_of: null,
				parent: "staff-brightloom",
				content_by: "user",
				text: "Own bullet",
				title: null,
			},
			{
				slug: "summary-main-v4",
				kind: "summary",
				version_of: "summary-main",
				parent: null,
				content_by: "claude",
				text: "Claude summary",
				title: null,
			},
			{
				slug: "rust",
				kind: "skill",
				version_of: null,
				parent: null,
				content_by: "claude",
				text: null,
				title: "Rust",
			},
		]);

		// The picks, in each CV's order. An archived entry is not picked.
		const picks = async (versionId: number) =>
			(
				await owner<
					{
						slug: string;
						kind: string;
						parent: string | null;
						position: number;
					}[]
				>`
				SELECT i.slug, i.kind, p.slug AS parent, k.position
				FROM cv_picks k JOIN cv_items i ON i.id = k.item_id
					LEFT JOIN cv_items p ON p.id = i.parent_id
				WHERE k.version_id = ${versionId}
				ORDER BY array_position(
					ARRAY['header','summary','highlight','skill','experience','project','bullet'], i.kind),
					p.slug NULLS FIRST, k.position`
			).map(
				(row) => `${row.kind} ${row.parent ?? "-"} ${row.position} ${row.slug}`,
			);
		expect(await picks(main)).toEqual([
			"header - 0 name-line",
			"summary - 0 summary-main-v3",
			"skill - 0 skill-go",
			"skill - 1 zig",
			"experience - 0 staff-brightloom",
			"experience - 1 freelance-self",
			"bullet freelance-self 0 did-things",
			"bullet staff-brightloom 0 lamp-ctl-cli",
			"bullet staff-brightloom 1 cut-pipeline",
			"bullet staff-brightloom 2 mentoring-v2",
			"bullet staff-brightloom 3 own-bullet",
		]);
		// A fork's copies of the same wording are the same items.
		expect(await picks(fork)).toEqual([
			"header - 0 name-line",
			"summary - 0 summary-main-v3",
			"skill - 0 skill-go",
			"experience - 0 freelance-self",
			"bullet freelance-self 0 did-things",
		]);
		expect(await picks(claude)).toEqual([
			"header - 0 name-line",
			"summary - 0 summary-main-v4",
			"skill - 0 rust",
		]);
		// No pick carries a mark, and the removal Claude proposed is simply not picked.
		expect(
			await owner`SELECT count(*)::int AS n FROM cv_picks WHERE pending IS NOT NULL OR reason IS NOT NULL`,
		).toEqual([{ n: 0 }]);

		// Approval and section settings, and the fork link.
		expect(
			await owner`
			SELECT name, needs_approval, template, skills_title, skills_min_weight,
				projects_title, experience_title, created_by, from_version_id
			FROM cv_versions ORDER BY id`,
		).toEqual([
			{
				name: "Main",
				needs_approval: false,
				template: "site",
				skills_title: "Skills",
				skills_min_weight: 1,
				projects_title: "Projects",
				experience_title: "Professional Experience",
				created_by: "user",
				from_version_id: null,
			},
			{
				name: "Fork",
				needs_approval: false,
				template: "site",
				skills_title: "Core skills",
				skills_min_weight: 3,
				projects_title: "Projects",
				experience_title: "Work",
				created_by: "user",
				from_version_id: main,
			},
			{
				name: "Claude",
				needs_approval: true,
				template: "site",
				skills_title: "Skills",
				skills_min_weight: 1,
				projects_title: "Projects",
				experience_title: "Professional Experience",
				created_by: "claude",
				from_version_id: main,
			},
		]);

		// A CV with no pending entries shows the same after as before.
		const after = async (versionId: number) =>
			shown(
				(
					await owner<
						{
							id: number;
							parent_id: number | null;
							kind: string;
							position: number;
							content: string;
						}[]
					>`
					SELECT i.id, i.parent_id, i.kind, k.position,
						concat_ws('|', i.title, i.text, i.link, i.period, i.weight) AS content
					FROM cv_picks k JOIN cv_items i ON i.id = k.item_id
					WHERE k.version_id = ${versionId}`
				).map((row) => ({ ...row, parent: row.parent_id })),
			);
		expect(await after(main)).toEqual(mainBefore);
		expect(await after(fork)).toEqual(forkBefore);

		// What was sent: the one frozen revision, kept, with its content and
		// ids, still attached; the rest of the revisions are gone.
		expect(
			await owner`SELECT id, version_id, number, template FROM cv_revisions ORDER BY id`,
		).toEqual([{ id: sent, version_id: main, number: 1, template: "site" }]);
		expect(
			one(
				await owner<{ cv_revision_id: number }[]>`
				SELECT cv_revision_id FROM submissions WHERE id = ${submission}`,
			),
		).toEqual({ cv_revision_id: sent });
		const snapshot = await owner<
			{
				slug: string;
				kind: string;
				parent_slug: string | null;
				item_id: number | null;
				title: string | null;
				text: string | null;
				period: string | null;
				weight: number | null;
			}[]
		>`
			SELECT r.slug, r.kind, p.slug AS parent_slug, r.item_id, r.title, r.text, r.period, r.weight
			FROM cv_revision_items r LEFT JOIN cv_revision_items p ON p.id = r.parent_id
			WHERE r.revision_id = ${sent} ORDER BY r.id`;
		// The archived skill is not in what was sent; the entry with no library
		// item has an id of its own.
		expect(snapshot.map((row) => row.slug)).toEqual([
			"name-line",
			"summary-main",
			"staff-brightloom",
			"cut-pipeline",
			expect.stringMatching(/^entry-\d+$/),
		]);
		expect(snapshot[0]).toMatchObject({ title: "name", text: "Sam Rivers" });
		expect(snapshot[1]).toMatchObject({
			text: "Old wording",
			item_id: summary,
		});
		expect(snapshot[2]).toMatchObject({
			title: "Staff Engineer - Brightloom",
			period: "11/2022 to Present",
		});
		expect(snapshot[3]).toMatchObject({
			text: "Edited bullet",
			parent_slug: "staff-brightloom",
			kind: "bullet",
		});
		expect(snapshot[4]).toMatchObject({
			title: "Zig",
			weight: 6,
			item_id: null,
		});

		// The old shape is gone.
		expect(
			one(
				await owner<
					{ merges: string | null }[]
				>`SELECT to_regclass('cv_merges')::text AS merges`,
			),
		).toEqual({ merges: null });
		const columns = async (table: string) =>
			(
				await owner<{ column_name: string }[]>`
				SELECT column_name FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = ${table}`
			).map((row) => row.column_name);
		expect(await columns("cv_items")).not.toContain("archived");
		expect(await columns("cv_items")).toContain("version_of");
		expect(await columns("cv_versions")).not.toContain("from_revision_id");
		expect(await columns("cv_revisions")).not.toContain("author");
		expect((await columns("cv_revision_items")).sort()).toEqual(
			[
				"id",
				"revision_id",
				"item_id",
				"parent_id",
				"kind",
				"position",
				"slug",
				"title",
				"text",
				"link",
				"period",
				"weight",
			].sort(),
		);

		// Deleting a CV keeps what it sent.
		await owner`DELETE FROM cv_versions WHERE id = ${main}`;
		expect(
			one(
				await owner<{ version_id: number | null }[]>`
				SELECT version_id FROM cv_revisions WHERE id = ${sent}`,
			),
		).toEqual({ version_id: null });
	});
});
