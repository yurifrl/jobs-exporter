import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate as applyMigrations } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import {
	ConfigError,
	type Env,
	parseDatabaseUrl,
	requiredVariable,
} from "./env.ts";

const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

/**
 * What the read-only role may SELECT: table or view name to column names. A
 * table, view or column that is not listed cannot be read through
 * `DATABASE_READONLY_URL`. Add each table or view here in the change that adds
 * its migration.
 *
 * The AI reads postings through views (D72): `postings` (the raw rows an
 * enabled filter links to) and the views of classifications and jobs that
 * hold rows of those postings only (`views.ts`). Every column of every
 * granted table or view, except `postings.description` and
 * `postings.expired_at` (see `sql.query` in docs/designs/exporter-v1.md), and
 * the seven submission and company tables, the two profile tables, the five
 * CV tables and the two mail tables, which hold the user's answers on employers'
 * forms, their contacts, their personal data, their CV and their mail threads and
 * drafts, the three agent-run tables (what an agent was asked, did and
 * answered), and the nine study tables (what the user studies, how they answered
 * and which applications ask for it), and are listed in `READONLY_EXCLUDED`
 * with every column (docs/designs/submission-manager-sm1.md, -sm2.md,
 * -sm3.md, -sm5.md, -sm6.md and -sm8.md, S25; docs/designs/study-st2.md).
 * `migrate.test.ts` fails when a column in the database is in none of
 * `READONLY_GRANTS`, `READONLY_EXCLUDED` and `READONLY_HIDDEN`.
 */
export const READONLY_GRANTS: Record<string, readonly string[]> = {
	visible_jobs: ["id", "created_at"],
	postings: [
		"id",
		"source",
		"source_posting_id",
		"job_id",
		"url",
		"apply_url",
		"title",
		"company",
		"location_text",
		"workplace",
		"posted_at",
		"posted_precision",
		"pay_min",
		"pay_max",
		"pay_currency",
		"pay_text",
		"first_seen_at",
		"last_seen_at",
		"remote_scope",
		"pay_yearly_usd",
		"keep",
		"filter_ids",
	],
	runs: [
		"id",
		"filter_id",
		"set_id",
		"plugin",
		"kind",
		"started_by",
		"status",
		"provider_run_id",
		"record_cap",
		"records_billed",
		"cap_hit",
		"cap_exceeded",
		"fetched",
		"invalid",
		"stored",
		"linked",
		"new_postings",
		"loose",
		"error",
		"started_at",
		"finished_at",
	],
	plugins: [
		"name",
		"source",
		"provider",
		"kind",
		"load_error",
		"last_success_at",
		"last_error",
		"enforces_record_limit",
		"cap_exceeded_run_id",
		"custom_fields_schema",
		"settings_fields_schema",
	],
	filters: [
		"id",
		"title",
		"title_changed_at",
		"source",
		"workplace",
		"schedule",
		"max_age_days",
		"cap",
		"enabled",
		"created_at",
	],
	// The retention setting: days a raw row may go unseen before it expires (D72).
	raw_retention: ["id", "ttl_days"],
	// The monthly record ceiling; null is no limit (D72).
	run_budget: ["id", "monthly_record_ceiling"],
	// Which sources are on, and their settings (D72).
	sources: ["name", "enabled", "settings"],
	// What differs per filter on a source (D72).
	filter_source_sets: [
		"id",
		"source",
		"filter_id",
		"custom",
		"cap",
		"changed_at",
	],
	// The classifier's answers (D70, proposed) for the postings in the view.
	// `evidence` holds short quotes from descriptions, cut to 240 characters
	// each.
	visible_classifications: [
		"posting_id",
		"version",
		"workplace",
		"remote_scope",
		"brazil",
		"brazil_reason",
		"degree",
		"hiring_model",
		"seniority",
		"role_family",
		"years_min",
		"tz_min",
		"tz_max",
		"skills",
		"evidence",
		"classified_by",
		"confidence",
		"needs_jev",
		"jev_model",
		"classified_at",
	],
};

/** Columns the read-only role must never read: table or view name to column names. */
export const READONLY_EXCLUDED: Record<string, readonly string[]> = {
	// `expired_at` is always null in the view (expired rows are left out).
	postings: ["description", "expired_at"],
	// Submission manager (SM1, S25): whole tables, no column readable.
	companies: [
		"id",
		"name",
		"name_key",
		"website",
		"linkedin_url",
		"description",
		"notes",
		"created_at",
		"updated_at",
	],
	company_people: [
		"id",
		"company_id",
		"name",
		"role",
		"linkedin_url",
		"email",
		"message",
		"notes",
		"created_at",
		"updated_at",
	],
	// Personal data and the answer bank (SM2, S25): whole tables.
	profile_entries: [
		"id",
		"key",
		"label",
		"type",
		"position",
		"origin",
		"origin_note",
		"source_submission_id",
		"reviewed_at",
		"created_at",
		"updated_at",
	],
	profile_entry_values: [
		"id",
		"entry_id",
		"part",
		"position",
		"value_text",
		"value_number",
		"value_date",
		"value_boolean",
	],
	// The CV library, CVs, their picks and what was sent (SM3, S25; SM7 adds ids
	// and authors; SM8 makes the library, the picks and snapshots): whole tables.
	cv_items: [
		"id",
		"slug",
		"content_by",
		"kind",
		"parent_id",
		"version_of",
		"title",
		"text",
		"link",
		"period",
		"weight",
		"position",
		"note",
		"created_at",
		"updated_at",
	],
	cv_versions: [
		"id",
		"name",
		"submission_id",
		"from_version_id",
		"created_by",
		"brief",
		"template",
		"needs_approval",
		"skills_title",
		"skills_min_weight",
		"projects_title",
		"experience_title",
		// A path on the user's disk, where "Export to file" writes the CV.
		"export_path",
		"created_at",
		"updated_at",
	],
	cv_item_tags: ["item_id", "tag"],
	cv_picks: ["id", "version_id", "item_id", "position", "pending", "reason"],
	cv_revisions: [
		"id",
		"version_id",
		"number",
		"skills_title",
		"skills_min_weight",
		"projects_title",
		"experience_title",
		"template",
		"frozen_at",
		"note",
		"unreviewed",
		"created_at",
	],
	cv_revision_items: [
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
	],
	// Linked Gmail threads and drafts (SM5, S25): whole tables.
	submission_threads: [
		"id",
		"submission_id",
		"gmail_thread_id",
		"subject",
		"participants",
		"last_message_at",
		"snippet",
		"linked_by",
		"created_at",
	],
	mail_drafts: [
		"id",
		"submission_id",
		"thread_id",
		"to_addresses",
		"cc_addresses",
		"subject",
		"body",
		"origin",
		"status",
		"gmail_message_id",
		"sent_at",
		"created_at",
		"updated_at",
	],
	// Agent runs (SM6, S25): whole tables. What an agent was asked and
	// answered holds the same personal data as the tables it read.
	agent_runs: [
		"id",
		"agent",
		"status",
		"answer",
		"error",
		"parent_run_id",
		"submission_id",
		"started_by",
		"workflow_id",
		"steps",
		"input_tokens",
		"output_tokens",
		"started_at",
		"finished_at",
	],
	agent_run_inputs: ["id", "run_id", "name", "value"],
	agent_run_steps: [
		"id",
		"run_id",
		"number",
		"kind",
		"name",
		"request",
		"result",
		"ok",
		"child_run_id",
		"created_at",
	],
	// Sandbox chats (docs/designs/substrate-agents.md): the transcripts of
	// agents in ax sandboxes, whole tables, as for the agent runs.
	agent_chats: [
		"id",
		"title",
		"agent",
		"harness",
		"model",
		"shell",
		"max_turn_minutes",
		"tools",
		"agents",
		"instructions",
		"parent_chat_id",
		"root_chat_id",
		"level",
		"state",
		"desired",
		"pause_reason",
		"error",
		"task_name",
		"workflow_id",
		"session_id",
		"session_at",
		"submission_id",
		"started_by",
		"started_by_request",
		"input_tokens",
		"output_tokens",
		"created_at",
		"last_activity_at",
		"seq",
	],
	agent_chat_messages: [
		"id",
		"chat_id",
		"position",
		"text",
		"sent_by",
		"from_chat_id",
		"request_id",
		"state",
		"attempts",
		"activity",
		"error",
		"input_tokens",
		"output_tokens",
		"queued_at",
		"started_at",
		"finished_at",
		"seq",
	],
	agent_chat_parts: [
		"id",
		"message_id",
		"attempt",
		"position",
		"kind",
		"tool_call_id",
		"tool_name",
		"input",
		"output",
		"is_error",
		"seq",
	],
	agent_chat_requests: [
		"id",
		"chat_id",
		"request_id",
		"kind",
		"name",
		"request",
		"state",
		"ok",
		"answer",
		"created_at",
		"answered_at",
		"seq",
	],
	// What the submit step did and saw (SM4, S20): the pages' text and the
	// paths of the screenshots hold the personal data of applications.
	submission_attempts: [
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
	],
	submission_field_options: ["id", "field_id", "label", "position"],
	submission_field_values: [
		"id",
		"field_id",
		"part",
		"position",
		"value_text",
		"value_number",
		"value_date",
		"value_boolean",
	],
	submission_fields: [
		"id",
		"submission_id",
		"label",
		"type",
		"required",
		"position",
		"hint",
		"value_origin",
		"origin_note",
		"profile_key",
		"updated_at",
	],
	submission_stages: [
		"id",
		"submission_id",
		"stage",
		"entered_at",
		"outcome",
		"note",
		"person_id",
		"set_by",
	],
	submissions: [
		"id",
		"posting_id",
		"company_id",
		"title",
		"company_name",
		"form_url",
		"apply_action",
		"cv_text",
		"cv_revision_id",
		"note",
		"created_at",
		"updated_at",
		"cover_letter",
		"cover_letter_updated_at",
	],
	// The study section (ST2): whole tables, per user like the CV and the
	// profile; demand and interviews name the user's applications.
	study_topics: [
		"id",
		"slug",
		"title",
		"demand",
		"cv_evidence",
		"demand_set_at",
		"created_at",
		"updated_at",
	],
	study_interviews: [
		"id",
		"submission_id",
		"stage_id",
		"at",
		"kind",
		"covers",
		"set_by",
		"created_at",
		"updated_at",
	],
	study_sources: [
		"id",
		"url",
		"title",
		"tier",
		"read_at",
		"created_at",
		"updated_at",
	],
	study_pages: [
		"id",
		"topic_id",
		"document",
		"version",
		"written_by",
		"created_by",
		"created_at",
		"updated_at",
	],
	study_page_revisions: [
		"id",
		"page_id",
		"version",
		"document",
		"written_by",
		"written_at",
		"note",
	],
	study_cards: [
		"id",
		"topic_id",
		"source_id",
		"front",
		"back",
		"front_key",
		"due",
		"stability",
		"difficulty",
		"elapsed_days",
		"scheduled_days",
		"learning_steps",
		"reps",
		"lapses",
		"state",
		"last_review",
		"retired_at",
		"replaced_by",
		"created_by",
		"created_at",
	],
	study_reviews: [
		"id",
		"card_id",
		"rating",
		"state",
		"due",
		"stability",
		"difficulty",
		"elapsed_days",
		"last_elapsed_days",
		"scheduled_days",
		"learning_steps",
		"reviewed_at",
		"session_id",
		"pass",
		"duration_ms",
		"started_by",
	],
	study_attempts: [
		"id",
		"page_id",
		"page_version",
		"block_key",
		"item",
		"topic_id",
		"kind",
		"answer",
		"correct",
		"detail",
		"session_id",
		"duration_ms",
		"started_by",
		"answered_at",
	],
	// ST4: a drill's scenario data.
	study_datasets: [
		"id",
		"name",
		"title",
		"kind",
		"data",
		"created_by",
		"created_at",
		"updated_at",
	],
	study_flags: [
		"id",
		"card_id",
		"page_id",
		"block_key",
		"note",
		"started_by",
		"created_at",
		"resolved_at",
		"resolution",
	],
	// ST6: debriefs, story picks, probes and practice name the user's
	// applications, their CV and their own words; the story bank is profile data.
	study_debriefs: [
		"id",
		"submission_id",
		"stage_id",
		"kind",
		"held_on",
		"note",
		"created_by",
		"created_at",
		"updated_at",
	],
	study_debrief_questions: [
		"id",
		"debrief_id",
		"position",
		"text",
		"topic_id",
		"tagged_by",
		"outcome",
	],
	study_interview_stories: ["id", "interview_id", "story_id", "position"],
	study_probes: [
		"id",
		"cv_item_id",
		"item_text",
		"question",
		"points",
		"created_by",
		"retired_at",
		"created_at",
	],
	study_practice: [
		"id",
		"story_id",
		"probe_id",
		"outcome",
		"covered",
		"session_id",
		"duration_ms",
		"started_by",
		"practiced_at",
	],
	profile_stories: [
		"id",
		"title",
		"situation",
		"task",
		"action",
		"result",
		"competencies",
		"cv_item_id",
		"origin",
		"origin_note",
		"reviewed_at",
		"created_at",
		"updated_at",
	],
	profile_story_drafts: ["id", "created_at"],
};

/**
 * Tables the read-only role must not read at all (D72): the raw layer, the
 * origins of its rows, the links and dismissals between filters and postings, and the
 * tables the `postings`, `visible_classifications` and `visible_jobs` views
 * stand in for.
 */
export const READONLY_HIDDEN: readonly string[] = [
	"raw_postings",
	"posting_origins",
	"filter_postings",
	"filter_dismissals",
	"posting_classifications",
	"jobs",
	"study_stars",
	"study_home_layout",
];

/**
 * Applies pending migrations, creates or updates the read-only role (from
 * `DATABASE_READONLY_URL`), then sets its rights to exactly `READONLY_GRANTS`.
 * Safe to run again.
 */
export async function migrate(env: Env = process.env): Promise<void> {
	const url = requiredVariable(env, "DATABASE_URL");
	const readonlyUrl = requiredVariable(env, "DATABASE_READONLY_URL");
	const owner = decodeURIComponent(
		parseDatabaseUrl("DATABASE_URL", url).username,
	);
	const parsedReadonly = parseDatabaseUrl("DATABASE_READONLY_URL", readonlyUrl);
	const readonlyRole = decodeURIComponent(parsedReadonly.username);
	if (!readonlyRole) {
		throw new ConfigError(
			"Invalid environment variable DATABASE_READONLY_URL: it has no user name",
		);
	}
	if (readonlyRole === owner) {
		throw new ConfigError(
			"Invalid environment variable DATABASE_READONLY_URL: its user is the DATABASE_URL user",
		);
	}
	const readonlyPassword =
		decodeURIComponent(parsedReadonly.password) ||
		env.EXPORTER_READONLY_PASSWORD?.trim();
	if (!readonlyPassword) {
		throw new ConfigError(
			"Invalid environment variable DATABASE_READONLY_URL: it has no password, and EXPORTER_READONLY_PASSWORD is not set",
		);
	}

	const client = postgres(url, { max: 1, onnotice: () => {} });
	try {
		await applyMigrations(drizzle(client), {
			migrationsFolder: MIGRATIONS_FOLDER,
		});
		await ensureReadOnlyRole(client, readonlyRole, readonlyPassword);
		await grantReadOnly(client, readonlyRole, READONLY_GRANTS);
	} finally {
		await client.end({ timeout: 5 });
	}
}

/**
 * Creates the role when missing and sets its password and attributes every
 * time. It may connect to this database only (CONNECT is taken from PUBLIC
 * here), cannot create anything in the public schema, and its transactions
 * are read-only by default, a second barrier beside the grants.
 */
async function ensureReadOnlyRole(
	client: postgres.Sql,
	role: string,
	password: string,
): Promise<void> {
	await client.begin(async (tx) => {
		const [existing] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
		if (!existing) await tx`CREATE ROLE ${tx(role)}`;
		// In the cluster, migrate runs as the database owner with CREATEROLE,
		// not a superuser. Postgres 16 then refuses NOSUPERUSER, NOCREATEDB,
		// NOREPLICATION and NOBYPASSRLS (attributes it lacks), and refuses any
		// ALTER ROLE without ADMIN on the role. The owner gets ADMIN when it
		// creates the role, but CloudNativePG reconciles the owner's
		// memberships and takes it away again. So: alter what is allowed,
		// and when ALTER is not allowed at all, check the role is already
		// safe instead (its password stays as first set).
		const [me] = await tx<{ superuser: boolean; admin: boolean }[]>`
			SELECT r.rolsuper AS superuser,
				EXISTS (
					SELECT 1 FROM pg_auth_members m
					WHERE m.roleid = (SELECT oid FROM pg_roles WHERE rolname = ${role})
					AND m.member = r.oid AND m.admin_option
				) AS admin
			FROM pg_roles r WHERE r.rolname = current_user`;
		if (me?.superuser || me?.admin) {
			const attributes = me.superuser
				? "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT"
				: "NOCREATEROLE NOINHERIT";
			// ALTER ROLE takes no bind parameters, so the server quotes the values
			// with format(): %I for the name, %L for the password.
			const [statement] = await tx<{ sql: string }[]>`
				SELECT format(
					'ALTER ROLE %I WITH LOGIN PASSWORD %L ' || ${attributes}::text,
					${role}::text, ${password}::text
				) AS sql`;
			if (!statement) throw new Error("format() returned no row");
			await tx.unsafe(statement.sql);
			await tx`ALTER ROLE ${tx(role)} SET default_transaction_read_only = on`;
		}
		const [state] = await tx<{ safe: boolean; readOnly: boolean }[]>`
			SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
					AND rolcanlogin AND NOT rolinherit AS safe,
				coalesce('default_transaction_read_only=on' = ANY (rolconfig), false) AS "readOnly"
			FROM pg_roles WHERE rolname = ${role}`;
		if (!state?.safe || !state.readOnly) {
			throw new Error(
				`role ${role} must be LOGIN NOINHERIT with no SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS, and default_transaction_read_only=on; migrate cannot alter it (no ADMIN on it), so fix it as a superuser`,
			);
		}

		const [current] = await tx<
			{ database: string }[]
		>`SELECT current_database() AS database`;
		if (!current) throw new Error("current_database() returned no row");
		const { database } = current;
		await tx`REVOKE CONNECT ON DATABASE ${tx(database)} FROM PUBLIC`;
		await tx`GRANT CONNECT ON DATABASE ${tx(database)} TO ${tx(role)}`;
		// Postgres 15 and later already do this; stated so it does not depend on the version.
		await tx`REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
		await tx`GRANT USAGE ON SCHEMA public TO ${tx(role)}`;
	});
}

/** Revokes everything the role has on the public schema's tables and views, then grants the list. */
async function grantReadOnly(
	client: postgres.Sql,
	role: string,
	grants: Record<string, readonly string[]>,
): Promise<void> {
	for (const [table, columns] of Object.entries(READONLY_EXCLUDED)) {
		const leaked = columns.filter((c) => grants[table]?.includes(c));
		if (leaked.length > 0) {
			throw new Error(
				`READONLY_GRANTS must not include ${leaked.map((c) => `${table}.${c}`).join(", ")}`,
			);
		}
	}
	const hidden = READONLY_HIDDEN.filter((table) => table in grants);
	if (hidden.length > 0) {
		throw new Error(`READONLY_GRANTS must not include ${hidden.join(", ")}`);
	}
	await client.begin(async (tx) => {
		// Revoking on a table also revokes its column grants, so a column
		// removed from the list loses its grant too.
		await tx`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${tx(role)}`;
		for (const [table, columns] of Object.entries(grants)) {
			await tx`GRANT SELECT (${tx(columns as string[])}) ON ${tx(table)} TO ${tx(role)}`;
		}
	});
}

if (import.meta.main) {
	try {
		await migrate();
		console.log("migrations applied");
	} catch (error) {
		// One line, no stack trace and no error object: an error from a
		// library may carry the address (and its password) in a property.
		console.error(
			`migrate: ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
