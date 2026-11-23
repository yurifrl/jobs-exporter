-- D72: the monthly record ceiling becomes a setting in the database, edited on
-- the Sources page, in place of MONTHLY_RECORD_CEILING. One row; null means no
-- monthly limit. The table is declared in @exporter/runs. The variable is not
-- read any more, so the row starts with no limit.
CREATE TABLE "run_budget" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"monthly_record_ceiling" integer,
	CONSTRAINT "run_budget_single_row_check" CHECK ("run_budget"."id" = 1),
	CONSTRAINT "run_budget_ceiling_check" CHECK ("run_budget"."monthly_record_ceiling" >= 0)
);--> statement-breakpoint
INSERT INTO "run_budget" ("id", "monthly_record_ceiling") VALUES (1, NULL);
