CREATE TABLE "posting_classifications" (
	"posting_id" integer PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"workplace" text NOT NULL,
	"remote_scope" text NOT NULL,
	"brazil" text NOT NULL,
	"brazil_reason" text NOT NULL,
	"degree" text NOT NULL,
	"hiring_model" text NOT NULL,
	"seniority" text NOT NULL,
	"role_family" text NOT NULL,
	"years_min" integer,
	"tz_min" real,
	"tz_max" real,
	"skills" text[] NOT NULL,
	"evidence" jsonb NOT NULL,
	"classified_by" jsonb NOT NULL,
	"confidence" jsonb NOT NULL,
	"needs_jev" boolean NOT NULL,
	"jev_model" text,
	"classified_at" timestamp with time zone NOT NULL,
	CONSTRAINT "posting_classifications_workplace_check" CHECK ("posting_classifications"."workplace" in ('remote', 'hybrid', 'onsite', 'unknown')),
	CONSTRAINT "posting_classifications_remote_scope_check" CHECK ("posting_classifications"."remote_scope" in ('worldwide', 'americas', 'latam', 'brazil-ok', 'us-only', 'eu-only', 'other', 'unknown')),
	CONSTRAINT "posting_classifications_brazil_check" CHECK ("posting_classifications"."brazil" in ('yes', 'no', 'unverified')),
	CONSTRAINT "posting_classifications_degree_check" CHECK ("posting_classifications"."degree" in ('strict', 'soft', 'none', 'unknown')),
	CONSTRAINT "posting_classifications_hiring_model_check" CHECK ("posting_classifications"."hiring_model" in ('employee', 'contractor', 'eor', 'unknown')),
	CONSTRAINT "posting_classifications_seniority_check" CHECK ("posting_classifications"."seniority" in ('intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'lead', 'manager', 'director', 'unknown')),
	CONSTRAINT "posting_classifications_role_family_check" CHECK ("posting_classifications"."role_family" in ('sre', 'platform', 'devops', 'infrastructure', 'ai-infra', 'security', 'data', 'ml', 'backend', 'fullstack', 'frontend', 'mobile', 'qa', 'other'))
);
--> statement-breakpoint
CREATE INDEX "posting_classifications_brazil_idx" ON "posting_classifications" USING btree ("brazil");--> statement-breakpoint
CREATE INDEX "posting_classifications_role_family_idx" ON "posting_classifications" USING btree ("role_family");--> statement-breakpoint
CREATE INDEX "posting_classifications_skills_idx" ON "posting_classifications" USING gin ("skills");