// The views over the raw layer (D72). They join tables of several packages,
// so their SQL lives here with the migrations, not in a feature package.
//
// Two places hold these statements, because a migration is history and must
// not change when a view does: the latest migration that defines the views,
// `drizzle/0013_retention.sql` (what the real database gets; it drops and
// creates them again after adding the columns `r.*` must now include), and this
// list (what the test databases get, after their tables are created from the
// Drizzle tables). `views.test.ts` fails when the two differ. When a later
// migration changes a view, change it here too and update the test's
// expectation of which migration holds it.

/**
 * `postings`: every `raw_postings` row that at least one enabled filter links
 * to (`filter_postings`), once, with the IDs of those filters in
 * `filter_ids`, ascending, and has not expired (`expired_at` is null: an
 * expired row keeps its ID and classification but is no posting). A plain view, so nothing is stored twice and a
 * filter turned off hides its postings at once. The lateral subquery runs
 * once per raw row, by the index on `filter_postings.posting_id`, so a read
 * of a few rows stays cheap whatever the size of the raw table.
 */
const POSTINGS_VIEW = `CREATE VIEW "postings" AS
SELECT r.*, f."filter_ids"
FROM "raw_postings" r
CROSS JOIN LATERAL (
	SELECT array_agg(fp."filter_id" ORDER BY fp."filter_id") AS "filter_ids"
	FROM "filter_postings" fp
	JOIN "filters" fl ON fl."id" = fp."filter_id"
	WHERE fp."posting_id" = r."id" AND fl."enabled"
) f
WHERE r."expired_at" IS NULL AND f."filter_ids" IS NOT NULL`;

/** The classifications of postings in the `postings` view only. */
const VISIBLE_CLASSIFICATIONS_VIEW = `CREATE VIEW "visible_classifications" AS
SELECT c.*
FROM "posting_classifications" c
WHERE EXISTS (SELECT 1 FROM "postings" p WHERE p."id" = c."posting_id")`;

/** The jobs that have at least one posting in the `postings` view. */
const VISIBLE_JOBS_VIEW = `CREATE VIEW "visible_jobs" AS
SELECT j.*
FROM "jobs" j
WHERE EXISTS (SELECT 1 FROM "postings" p WHERE p."job_id" = j."id")`;

/** The CREATE VIEW statements, in the order they can be run. */
export const POSTINGS_VIEWS_SQL: readonly string[] = [
	POSTINGS_VIEW,
	VISIBLE_CLASSIFICATIONS_VIEW,
	VISIBLE_JOBS_VIEW,
];
