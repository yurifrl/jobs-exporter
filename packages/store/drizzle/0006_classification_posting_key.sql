-- Hand-written (drizzle-kit generate --custom), like 0001_cross_package_keys.sql:
-- the key between packages that @exporter/classify's tables.ts leaves out,
-- because the packages never import each other. A classification goes with
-- its posting.
ALTER TABLE "posting_classifications" ADD CONSTRAINT "posting_classifications_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE cascade ON UPDATE no action;
