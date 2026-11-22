// Runs against a real Postgres when TEST_DATABASE_URL is set, and is skipped
// otherwise. TEST_DATABASE_URL must be a superuser address on a throwaway
// server (any database on it): each run creates its own empty database and
// read-only role (created by `migrate`), and drops both at the end. For
// example, against the database from `bun run db:up`:
//
//   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres bun run test

import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, READONLY_EXCLUDED, READONLY_GRANTS } from "./migrate.ts";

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
		const tables = await owner<{ table_name: string }[]>`
			SELECT table_name FROM information_schema.tables
			WHERE table_schema = 'public' ORDER BY table_name`;
		// Sorted on both sides, so the test does not depend on the server's
		// collation.
		expect(tables.map((t) => t.table_name).sort()).toEqual(
			[
				"companies",
				"company_people",
				"cv_items",
				"cv_revision_items",
				"cv_revisions",
				"cv_versions",
				"jobs",
				"mail_drafts",
				"plugins",
				"posting_classifications",
				"posting_origins",
				"postings",
				"profile_entries",
				"profile_entry_values",
				"runs",
				"search_postings",
				"searches",
				"submission_field_options",
				"submission_field_values",
				"submission_fields",
				"submission_stages",
				"submission_threads",
				"submissions",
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

	it("list every column in READONLY_GRANTS or READONLY_EXCLUDED", async () => {
		const columns = await owner<{ table_name: string; column_name: string }[]>`
			SELECT table_name, column_name FROM information_schema.columns
			WHERE table_schema = 'public'`;
		const listed = (table: string, column: string) =>
			READONLY_GRANTS[table]?.includes(column) ||
			READONLY_EXCLUDED[table]?.includes(column);
		const unlisted = columns
			.filter((c) => !listed(c.table_name, c.column_name))
			.map((c) => `${c.table_name}.${c.column_name}`);
		expect(unlisted).toEqual([]);
	});

	it("let the read-only role read a granted column", async () => {
		const rows = await readonly`SELECT id, title, company FROM postings`;
		expect(rows).toEqual([]);
		await readonly`SELECT id, plugin, run_id FROM posting_origins`;
	});

	it("refuse the read-only role postings.description and posting_origins.payload", async () => {
		await expect(
			readonly`SELECT description FROM postings`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`SELECT payload FROM posting_origins`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(readonly`SELECT * FROM postings`).rejects.toMatchObject({
			code: "42501",
		});
	});

	it("refuse the read-only role every write", async () => {
		await expect(
			readonly`INSERT INTO jobs DEFAULT VALUES`,
		).rejects.toMatchObject({ code: "42501" });
		await expect(
			readonly`UPDATE searches SET enabled = false`,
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
					name: "search_postings_posting_id_postings_id_fk",
					from: "search_postings",
					to: "postings",
					on_delete: "c",
				},
				{
					name: "search_postings_first_run_id_runs_id_fk",
					from: "search_postings",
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
					name: "posting_origins_posting_id_postings_id_fk",
					from: "posting_origins",
					to: "postings",
					on_delete: "a",
				},
				{
					name: "runs_search_id_searches_id_fk",
					from: "runs",
					to: "searches",
					on_delete: "n",
				},
				{
					name: "submissions_posting_id_postings_id_fk",
					from: "submissions",
					to: "postings",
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
			]),
		);
	});

	it("keep a deleted search's postings and runs", async () => {
		const search = one(
			await owner<{ id: number }[]>`
			INSERT INTO searches (identifier, title, remote, max_age_days, record_cap)
			VALUES ('test', 'Engineer', 'any', 5, 10) RETURNING id`,
		);
		const run = one(
			await owner<{ id: number }[]>`
			INSERT INTO runs (search_id, plugin, kind, started_by, status, record_cap)
			VALUES (${search.id}, 'linkedin.brightdata', 'search', 'cli', 'ok', 10)
			RETURNING id`,
		);
		const job = one(
			await owner<{ id: number }[]>`
			INSERT INTO jobs DEFAULT VALUES RETURNING id`,
		);
		const posting = one(
			await owner<{ id: number }[]>`
			INSERT INTO postings (source, source_posting_id, job_id, url, title,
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
			INSERT INTO search_postings (search_id, posting_id, first_run_id)
			VALUES (${search.id}, ${posting.id}, ${run.id})`;

		await owner`DELETE FROM searches WHERE id = ${search.id}`;

		const postingsLeft =
			await owner`SELECT id FROM postings WHERE id = ${posting.id}`;
		expect(postingsLeft).toHaveLength(1);
		const links =
			await owner`SELECT 1 FROM search_postings WHERE search_id = ${search.id}`;
		expect(links).toHaveLength(0);
		const runLeft = one(
			await owner<{ search_id: number | null }[]>`
			SELECT search_id FROM runs WHERE id = ${run.id}`,
		);
		expect(runLeft).toEqual({ search_id: null });
	});

	it("refuse a link to a posting or run that does not exist", async () => {
		const search = one(
			await owner<{ id: number }[]>`
			INSERT INTO searches (identifier, title, remote, max_age_days, record_cap)
			VALUES ('orphans', 'Engineer', 'any', 5, 10) RETURNING id`,
		);
		await expect(
			owner`INSERT INTO search_postings (search_id, posting_id, first_run_id)
				VALUES (${search.id}, -1, -1)`,
		).rejects.toMatchObject({ code: "23503" });
	});

	it("null the link when a posting, company or person a submission points at is deleted", async () => {
		const job = one(
			await owner<{ id: number }[]>`
			INSERT INTO jobs DEFAULT VALUES RETURNING id`,
		);
		const posting = one(
			await owner<{ id: number }[]>`
			INSERT INTO postings (source, source_posting_id, job_id, url, title,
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
			VALUES (${submission.id}, 'saved', ${person.id}, 'yuri') RETURNING id`,
		);

		await owner`DELETE FROM company_people WHERE id = ${person.id}`;
		await owner`DELETE FROM companies WHERE id = ${company.id}`;
		await owner`DELETE FROM postings WHERE id = ${posting.id}`;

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
			["cv_revision_items", "override_text"],
			["submissions", "cv_revision_id"],
		] as const) {
			await expect(
				readonly.unsafe(`SELECT ${column} FROM ${table}`),
				table,
			).rejects.toMatchObject({ code: "42501" });
		}
	});

	it("null the link of a CV version when its submission is deleted, and refuse to delete a revision a submission uses", async () => {
		const submission = one(
			await owner<{ id: number }[]>`
			INSERT INTO submissions (title, company_name) VALUES ('Engineer', 'Acme')
			RETURNING id`,
		);
		const version = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_versions (name, submission_id) VALUES ('Acme CV', ${submission.id})
			RETURNING id`,
		);
		const revision = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_revisions (version_id, number) VALUES (${version.id}, 1)
			RETURNING id`,
		);
		await owner`UPDATE submissions SET cv_revision_id = ${revision.id}
			WHERE id = ${submission.id}`;
		await expect(
			owner`DELETE FROM cv_versions WHERE id = ${version.id}`,
		).rejects.toMatchObject({ code: "23503" });
		await expect(
			owner`DELETE FROM cv_revisions WHERE id = ${revision.id}`,
		).rejects.toMatchObject({ code: "23503" });
		await owner`DELETE FROM submissions WHERE id = ${submission.id}`;
		expect(
			one(
				await owner<{ submission_id: number | null }[]>`
				SELECT submission_id FROM cv_versions WHERE id = ${version.id}`,
			),
		).toEqual({ submission_id: null });
	});

	it("refuse a CV bullet with no parent, a parent on anything else, and a blank or untrimmed version name", async () => {
		await expect(
			owner`INSERT INTO cv_items (kind, text, position) VALUES ('bullet', 'x', 0)`,
		).rejects.toMatchObject({ code: "23514" });
		const item = one(
			await owner<{ id: number }[]>`
			INSERT INTO cv_items (kind, title, position) VALUES ('experience', 'A - B', 0)
			RETURNING id`,
		);
		await expect(
			owner`INSERT INTO cv_items (kind, title, parent_id, position)
				VALUES ('project', 'P', ${item.id}, 0)`,
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			owner`INSERT INTO cv_items (kind, text, position) VALUES ('poem', 'x', 0)`,
		).rejects.toMatchObject({ code: "23514" });
		for (const name of ["", "  ", " Acme"]) {
			await expect(
				owner`INSERT INTO cv_versions (name) VALUES (${name})`,
				name,
			).rejects.toMatchObject({ code: "23514" });
		}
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
				VALUES (${submission.id}, 't1', 'yuri')`,
		).rejects.toMatchObject({ code: "23505" });
		const draft = one(
			await owner<{ id: number }[]>`
			INSERT INTO mail_drafts (submission_id, thread_id, origin)
			VALUES (${submission.id}, ${thread.id}, 'ai') RETURNING id`,
		);
		await expect(
			owner`UPDATE mail_drafts SET status = 'sent' WHERE id = ${draft.id}`,
		).rejects.toMatchObject({ code: "23514" });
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
					VALUES (${key}, 'L', 'text', 0, 'yuri')`,
				key,
			).rejects.toMatchObject({ code: "23514" });
		}
		await owner`INSERT INTO profile_entries (key, label, type, position, origin)
			VALUES ('a.b.c', 'L', 'text', 0, 'yuri')`;
		await expect(
			owner`INSERT INTO profile_entries (key, label, type, position, origin)
				VALUES ('a.b.c', 'L', 'text', 0, 'yuri')`,
		).rejects.toMatchObject({ code: "23505" });
	});

	it("refuse a submission whose form_url is not an http or https link", async () => {
		await expect(
			owner`INSERT INTO submissions (title, company_name, form_url)
				VALUES ('T', 'C', 'javascript:x')`,
		).rejects.toMatchObject({ code: "23514" });
	});
});
