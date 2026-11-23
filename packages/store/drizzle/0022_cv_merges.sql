CREATE TABLE "cv_merges" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cv_merges_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"target_version_id" integer NOT NULL,
	"source_version_id" integer NOT NULL,
	"source_revision_id" integer,
	"target_revision_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cv_merges" ADD CONSTRAINT "cv_merges_target_version_id_cv_versions_id_fk" FOREIGN KEY ("target_version_id") REFERENCES "public"."cv_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_merges" ADD CONSTRAINT "cv_merges_source_version_id_cv_versions_id_fk" FOREIGN KEY ("source_version_id") REFERENCES "public"."cv_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_merges" ADD CONSTRAINT "cv_merges_source_revision_id_cv_revisions_id_fk" FOREIGN KEY ("source_revision_id") REFERENCES "public"."cv_revisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_merges" ADD CONSTRAINT "cv_merges_target_revision_id_cv_revisions_id_fk" FOREIGN KEY ("target_revision_id") REFERENCES "public"."cv_revisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cv_merges_pair_idx" ON "cv_merges" USING btree ("target_version_id","source_version_id");--> statement-breakpoint
CREATE INDEX "cv_merges_target_revision_id_idx" ON "cv_merges" USING btree ("target_revision_id");