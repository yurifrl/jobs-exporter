-- Hand-written, like 0021_cv_ids_and_review.sql. SM8
-- (docs/designs/submission-manager-sm8.md): the CV is a library of items and
-- CVs that pick from it. The tables are declared in @exporter/cv.
--
-- Before this, each CV had revisions holding its own copy of every text, with
-- The user's edits on top. Now an item has one text, and a CV is a list of picks.
-- The data moves in four steps:
--
-- 1. The new columns and `cv_picks`.
-- 2. For each CV, its newest revision becomes its picks (the DO block below).
--    - an entry that is archived or that Claude proposed to remove is not
--      picked, and neither is a bullet whose parent is not picked;
--    - an entry that says what its library item says: pick the item;
--    - an entry that says something else (an edit of the user's, or a pool text
--      that changed under it): a new item, `<root>-v<n>`, a version of that
--      item, with the entry's content; a bullet's new item has the parent the
--      entry's parent resolved to (not always the original item's parent);
--      the same new wording in two CVs is one item;
--    - an entry with no library item: a new library item from it, with its own
--      id when that is free; the same entry in two CVs (a fork) is one item;
--    - the author of every new item is Claude when the newest revision was
--      Claude's, else the user;
--    - positions are the order among the picks of the same kind and parent;
--    - the CV needs approval when the newest revision was Claude's or had
--      entries waiting for review; the marks themselves are not carried;
--    - the section titles and the minimum skill weight come from that
--      revision; the template is `site`.
-- 3. Frozen revisions stay as snapshots of what was sent: the effective
--    content of each entry goes in single content columns, every entry has an
--    id, and entries that never rendered (archived) are dropped. A revision
--    that is not frozen but is attached to a submission is frozen first, so
--    what was sent is not lost. Every other revision is deleted.
-- 4. What is no longer used is dropped: `cv_merges`, `cv_items.archived`, the
--    base and override columns, the review marks, entry keys and the rest.
ALTER TABLE "cv_items" ADD COLUMN "version_of" integer;--> statement-breakpoint
ALTER TABLE "cv_versions" ADD COLUMN "template" text DEFAULT 'site' NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_versions" ADD COLUMN "needs_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_versions" ADD COLUMN "skills_title" text DEFAULT 'Skills' NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_versions" ADD COLUMN "skills_min_weight" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_versions" ADD COLUMN "projects_title" text DEFAULT 'Projects' NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_versions" ADD COLUMN "experience_title" text DEFAULT 'Professional Experience' NOT NULL;--> statement-breakpoint
CREATE TABLE "cv_picks" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cv_picks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"version_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"position" integer NOT NULL,
	"pending" text,
	"reason" text,
	CONSTRAINT "cv_picks_version_id_item_id_unique" UNIQUE("version_id","item_id"),
	CONSTRAINT "cv_picks_pending_check" CHECK ("cv_picks"."pending" is null or "cv_picks"."pending" in ('added', 'removed'))
);
--> statement-breakpoint
ALTER TABLE "cv_picks" ADD CONSTRAINT "cv_picks_version_id_cv_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."cv_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_picks" ADD CONSTRAINT "cv_picks_item_id_cv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."cv_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cv_picks_item_id_idx" ON "cv_picks" USING btree ("item_id");--> statement-breakpoint
ALTER TABLE "cv_items" ADD CONSTRAINT "cv_items_version_of_cv_items_id_fk" FOREIGN KEY ("version_of") REFERENCES "public"."cv_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cv_items_version_of_idx" ON "cv_items" USING btree ("version_of");--> statement-breakpoint
-- The first free id for something new: `base`, then `base-2`, `base-3`, ...
-- (`versioned` false), or `base-v2`, `base-v3`, ... (`versioned` true); cut at
-- the end of `base` to stay within 60 characters. `entries` also counts the
-- ids of the revisions' entries as taken.
CREATE FUNCTION pg_temp.cv_move_free_slug(base text, versioned boolean, entries boolean) RETURNS text AS $f$
DECLARE
	n integer := CASE WHEN versioned THEN 2 ELSE 1 END;
	suffix text;
	candidate text;
BEGIN
	LOOP
		IF n = 1 THEN
			candidate := base;
		ELSE
			suffix := CASE WHEN versioned THEN '-v' ELSE '-' END || n;
			candidate := regexp_replace(left(base, 60 - length(suffix)), '-+$', '') || suffix;
		END IF;
		IF NOT EXISTS (SELECT 1 FROM cv_items WHERE slug = candidate)
			AND NOT (entries AND EXISTS (SELECT 1 FROM cv_revision_items WHERE slug = candidate))
		THEN
			RETURN candidate;
		END IF;
		n := n + 1;
	END LOOP;
END
$f$ LANGUAGE plpgsql;--> statement-breakpoint
DO $$
DECLARE
	v record;
	r record;
	e record;
	item record;
	resolved_parent integer;
	made integer;
	author text;
	new_slug text;
	has_item boolean;
	e_title text;
	e_text text;
	e_link text;
	e_period text;
	e_weight integer;
BEGIN
	-- A revision's entry and the library item it became.
	CREATE TEMP TABLE cv_move_map (rev_item_id integer PRIMARY KEY, item_id integer NOT NULL);
	-- The library items made from entries that had none, to give a fork the same item.
	CREATE TEMP TABLE cv_move_own (
		origin_slug text, kind text NOT NULL, parent_item integer,
		title text, text text, link text, period text, weight integer,
		item_id integer NOT NULL
	);
	CREATE TEMP TABLE cv_move_picks (
		version_id integer NOT NULL, item_id integer NOT NULL, kind text NOT NULL,
		parent_item integer, src_position integer NOT NULL, rev_item_id integer NOT NULL,
		UNIQUE (version_id, item_id)
	);

	FOR v IN SELECT id FROM cv_versions ORDER BY id LOOP
		SELECT * INTO r FROM cv_revisions WHERE version_id = v.id ORDER BY number DESC LIMIT 1;
		IF NOT FOUND THEN CONTINUE; END IF;
		author := CASE WHEN r.author = 'claude' THEN 'claude' ELSE 'user' END;

		-- Parents first, then bullets, each in revision order.
		FOR e IN
			SELECT * FROM cv_revision_items
			WHERE revision_id = r.id AND NOT archived AND NOT removed
			ORDER BY (parent_id IS NOT NULL), position, id
		LOOP
			e_title := coalesce(e.override_title, e.base_title);
			e_text := coalesce(e.override_text, e.base_text);
			e_link := coalesce(e.override_link, e.base_link);
			e_period := coalesce(e.override_period, e.base_period);
			e_weight := coalesce(e.override_weight, e.base_weight);

			resolved_parent := NULL;
			IF e.parent_id IS NOT NULL THEN
				SELECT m.item_id INTO resolved_parent FROM cv_move_map m WHERE m.rev_item_id = e.parent_id;
				-- The parent is not picked: neither is the bullet.
				IF NOT FOUND THEN CONTINUE; END IF;
			END IF;

			made := NULL;
			has_item := false;
			IF e.item_id IS NOT NULL THEN
				SELECT * INTO item FROM cv_items WHERE id = e.item_id;
				has_item := FOUND;
			END IF;

			IF has_item THEN
				IF item.parent_id IS NOT DISTINCT FROM resolved_parent
					AND item.title IS NOT DISTINCT FROM e_title
					AND item.text IS NOT DISTINCT FROM e_text
					AND item.link IS NOT DISTINCT FROM e_link
					AND item.period IS NOT DISTINCT FROM e_period
					AND item.weight IS NOT DISTINCT FROM e_weight
				THEN
					made := item.id;
				ELSE
					SELECT i.id INTO made FROM cv_items i
					WHERE i.version_of = item.id AND i.kind = e.kind
						AND i.parent_id IS NOT DISTINCT FROM resolved_parent
						AND i.title IS NOT DISTINCT FROM e_title
						AND i.text IS NOT DISTINCT FROM e_text
						AND i.link IS NOT DISTINCT FROM e_link
						AND i.period IS NOT DISTINCT FROM e_period
						AND i.weight IS NOT DISTINCT FROM e_weight
					ORDER BY i.id LIMIT 1;
					IF made IS NULL THEN
						new_slug := pg_temp.cv_move_free_slug(
							regexp_replace(item.slug, '-v[0-9]+$', ''), true, true);
						INSERT INTO cv_items (slug, kind, parent_id, version_of, title, text, link,
							period, weight, content_by, position, note)
						VALUES (new_slug, e.kind, resolved_parent, item.id, e_title, e_text, e_link,
							e_period, e_weight, author, item.position, item.note)
						RETURNING id INTO made;
					END IF;
				END IF;
			ELSE
				SELECT o.item_id INTO made FROM cv_move_own o
				WHERE o.origin_slug IS NOT DISTINCT FROM e.slug AND o.kind = e.kind
					AND o.parent_item IS NOT DISTINCT FROM resolved_parent
					AND o.title IS NOT DISTINCT FROM e_title
					AND o.text IS NOT DISTINCT FROM e_text
					AND o.link IS NOT DISTINCT FROM e_link
					AND o.period IS NOT DISTINCT FROM e_period
					AND o.weight IS NOT DISTINCT FROM e_weight
				LIMIT 1;
				IF made IS NULL THEN
					new_slug := e.slug;
					IF new_slug IS NULL THEN
						new_slug := regexp_replace(
							lower(regexp_replace(coalesce(e_title, left(e_text, 40), e.kind), '[^a-zA-Z0-9]+', '-', 'g')),
							'^-+|-+$', '', 'g');
						new_slug := regexp_replace(left(new_slug, 32), '-+$', '');
						IF char_length(new_slug) < 3 OR new_slug !~ '[a-z]' THEN
							new_slug := e.kind || '-' || e.id;
						END IF;
					END IF;
					new_slug := pg_temp.cv_move_free_slug(new_slug, false, false);
					INSERT INTO cv_items (slug, kind, parent_id, title, text, link, period,
						weight, content_by, position)
					VALUES (new_slug, e.kind, resolved_parent, e_title, e_text, e_link, e_period,
						e_weight, author, e.position)
					RETURNING id INTO made;
					INSERT INTO cv_move_own (origin_slug, kind, parent_item, title, text, link,
						period, weight, item_id)
					VALUES (e.slug, e.kind, resolved_parent, e_title, e_text, e_link, e_period,
						e_weight, made);
				END IF;
			END IF;

			INSERT INTO cv_move_map (rev_item_id, item_id) VALUES (e.id, made);
			INSERT INTO cv_move_picks (version_id, item_id, kind, parent_item, src_position, rev_item_id)
			VALUES (v.id, made, e.kind, resolved_parent, e.position, e.id)
			ON CONFLICT (version_id, item_id) DO NOTHING;
		END LOOP;

		UPDATE cv_versions SET
			skills_title = r.skills_title,
			skills_min_weight = r.skills_min_weight,
			projects_title = r.projects_title,
			experience_title = r.experience_title,
			needs_approval = (
				r.author = 'claude'
				OR EXISTS (SELECT 1 FROM cv_revision_items p WHERE p.revision_id = r.id AND p.review IS NOT NULL)
			)
		WHERE id = v.id;
	END LOOP;

	INSERT INTO cv_picks (version_id, item_id, position)
	SELECT version_id, item_id,
		(row_number() OVER (PARTITION BY version_id, kind, parent_item ORDER BY src_position, rev_item_id) - 1)::integer
	FROM cv_move_picks;

	DROP TABLE cv_move_picks;
	DROP TABLE cv_move_own;
	DROP TABLE cv_move_map;
END
$$;--> statement-breakpoint
DROP FUNCTION pg_temp.cv_move_free_slug(text, boolean, boolean);--> statement-breakpoint
UPDATE "cv_revisions" SET "frozen_at" = now() WHERE "frozen_at" IS NULL AND "id" IN (SELECT "cv_revision_id" FROM "submissions" WHERE "cv_revision_id" IS NOT NULL);--> statement-breakpoint
DELETE FROM "cv_revisions" WHERE "frozen_at" IS NULL;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD COLUMN "text" text;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD COLUMN "link" text;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD COLUMN "period" text;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD COLUMN "weight" integer;--> statement-breakpoint
-- An archived entry never rendered, so it is not in what was sent. Its bullets
-- go with it (they cascade).
DELETE FROM "cv_revision_items" WHERE "archived" OR "removed";--> statement-breakpoint
UPDATE "cv_revision_items" SET
	"title" = coalesce("override_title", "base_title"),
	"text" = coalesce("override_text", "base_text"),
	"link" = coalesce("override_link", "base_link"),
	"period" = coalesce("override_period", "base_period"),
	"weight" = coalesce("override_weight", "base_weight");--> statement-breakpoint
UPDATE "cv_revision_items" i SET "slug" = coalesce(
	(SELECT c."slug" FROM "cv_items" c WHERE c."id" = i."item_id"),
	'entry-' || i."id"
) WHERE i."slug" IS NULL;--> statement-breakpoint
UPDATE "cv_revision_items" i SET "slug" = regexp_replace(left(i."slug", 60 - length('-' || i."id")), '-+$', '') || '-' || i."id"
FROM (
	SELECT "id", row_number() OVER (PARTITION BY "revision_id", "slug" ORDER BY "id") AS n
	FROM "cv_revision_items"
) d WHERE d."id" = i."id" AND d.n > 1;--> statement-breakpoint
DROP TABLE "cv_merges";--> statement-breakpoint
DROP INDEX "cv_revision_items_revision_id_entry_key_idx";--> statement-breakpoint
DROP INDEX "cv_revision_items_revision_id_slug_idx";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP CONSTRAINT "cv_revision_items_slug_check";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP CONSTRAINT "cv_revision_items_review_check";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP CONSTRAINT "cv_revision_items_removed_check";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP CONSTRAINT "cv_revision_items_review_base_check";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP CONSTRAINT "cv_revision_items_review_base_revision_id_cv_revisions_id_fk";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "base_title";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "base_text";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "base_link";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "base_period";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "base_weight";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "override_title";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "override_text";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "override_link";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "override_period";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "override_weight";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "base_changed";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "entry_key";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "review";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "review_base_revision_id";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "reason";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "removed";--> statement-breakpoint
ALTER TABLE "cv_revision_items" DROP COLUMN "archived";--> statement-breakpoint
ALTER TABLE "cv_revision_items" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_slug_check" CHECK ("cv_revision_items"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("cv_revision_items"."slug") between 3 and 60);--> statement-breakpoint
CREATE UNIQUE INDEX "cv_revision_items_revision_id_slug_idx" ON "cv_revision_items" USING btree ("revision_id","slug");--> statement-breakpoint
ALTER TABLE "cv_revisions" DROP CONSTRAINT "cv_revisions_author_check";--> statement-breakpoint
ALTER TABLE "cv_revisions" DROP CONSTRAINT "cv_revisions_review_base_revision_id_cv_revisions_id_fk";--> statement-breakpoint
ALTER TABLE "cv_revisions" DROP COLUMN "author";--> statement-breakpoint
ALTER TABLE "cv_revisions" DROP COLUMN "review_base_revision_id";--> statement-breakpoint
ALTER TABLE "cv_revisions" ADD COLUMN "template" text DEFAULT 'site' NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_revisions" ALTER COLUMN "frozen_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_revisions" ALTER COLUMN "version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cv_revisions" DROP CONSTRAINT "cv_revisions_version_id_cv_versions_id_fk";--> statement-breakpoint
ALTER TABLE "cv_revisions" ADD CONSTRAINT "cv_revisions_version_id_cv_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."cv_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revisions" ADD CONSTRAINT "cv_revisions_template_check" CHECK ("cv_revisions"."template" in ('site', 'classic'));--> statement-breakpoint
ALTER TABLE "cv_versions" DROP CONSTRAINT "cv_versions_from_revision_id_cv_revisions_id_fk";--> statement-breakpoint
ALTER TABLE "cv_versions" DROP COLUMN "from_revision_id";--> statement-breakpoint
ALTER TABLE "cv_versions" ADD CONSTRAINT "cv_versions_template_check" CHECK ("cv_versions"."template" in ('site', 'classic'));--> statement-breakpoint
ALTER TABLE "cv_items" DROP COLUMN "archived";
