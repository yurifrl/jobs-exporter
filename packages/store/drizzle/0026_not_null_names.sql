-- Hand-written (drizzle-kit generate --custom), like 0010_raw_postings.sql.
--
-- Since PostgreSQL 18 every NOT NULL is a named constraint in pg_constraint,
-- named "<table>_<column>_not_null" when it is made. The renames in 0010
-- (`postings` to `raw_postings`) and 0011 (`searches` to `filters`,
-- `search_postings` to `filter_postings`, and their columns) rename every
-- other key, index and sequence, but not these, so on PostgreSQL 18 they kept
-- the old names (`postings_title_not_null` on `raw_postings`,
-- `search_postings_search_id_not_null` on `filter_postings`, ...).
--
-- This gives each NOT NULL constraint in the public schema the name
-- PostgreSQL would give it today. It finds them instead of listing them, so
-- it also runs on a server before 18, which has no such constraints and
-- changes nothing, and it does nothing on a database where the names are
-- already right.
DO $$
DECLARE
	stale record;
BEGIN
	FOR stale IN
		SELECT c.conrelid::regclass AS tbl, c.conname AS old_name,
			cl.relname || '_' || a.attname || '_not_null' AS new_name
		FROM pg_constraint c
		JOIN pg_class cl ON cl.oid = c.conrelid
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
		WHERE c.contype = 'n'
			AND c.connamespace = 'public'::regnamespace
			AND c.conname <> cl.relname || '_' || a.attname || '_not_null'
			AND octet_length(cl.relname || '_' || a.attname || '_not_null') <= 63
	LOOP
		EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I',
			stale.tbl, stale.old_name, stale.new_name);
	END LOOP;
END $$;
