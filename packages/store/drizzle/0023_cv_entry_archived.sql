-- SM7, S56: an entry of a revision is shown or archived. Every existing entry
-- is shown (the default): `toCv` never left out an entry whose pool item is
-- archived, so no CV's output changes.
ALTER TABLE "cv_revision_items" ADD COLUMN "archived" boolean DEFAULT false NOT NULL;