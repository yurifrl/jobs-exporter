ALTER TABLE "searches" RENAME COLUMN "name" TO "identifier";--> statement-breakpoint
ALTER TABLE "searches" DROP CONSTRAINT "searches_name_unique";--> statement-breakpoint
ALTER TABLE "searches" ADD CONSTRAINT "searches_identifier_unique" UNIQUE("identifier");