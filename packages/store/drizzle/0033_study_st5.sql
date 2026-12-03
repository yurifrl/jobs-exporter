ALTER TABLE "study_attempts" DROP CONSTRAINT "study_attempts_kind_check";--> statement-breakpoint
ALTER TABLE "study_datasets" DROP CONSTRAINT "study_datasets_kind_check";--> statement-breakpoint
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_kind_check" CHECK ("study_attempts"."kind" in ('choice', 'numeric', 'order', 'clip', 'drill', 'sql', 'manifest', 'shell', 'promql'));--> statement-breakpoint
ALTER TABLE "study_datasets" ADD CONSTRAINT "study_datasets_kind_check" CHECK ("study_datasets"."kind" in ('series', 'sql', 'shell', 'metrics'));