-- Hand-written (drizzle-kit generate --custom). drizzle-kit does not track
-- these, so later `generate` neither repeats nor drops them.
-- If a feature package ever declares one of these keys in its own
-- tables.ts, remove it here in the same change, or the next migration fails.
--
-- Foreign keys between packages. The packages never import each other,
-- so the table files leave them out (see 0001_cross_package_keys.sql).
--
-- Deleting a posting, a company or a person keeps the submissions and stage
-- rows that point at them: the link becomes null. The API clears the company
-- and person links itself in one transaction; these keys are the safeguard.
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_stages" ADD CONSTRAINT "submission_stages_person_id_company_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."company_people"("id") ON DELETE set null ON UPDATE no action;
