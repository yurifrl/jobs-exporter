CREATE TABLE "cv_item_tags" (
	"item_id" integer NOT NULL,
	"tag" text NOT NULL,
	CONSTRAINT "cv_item_tags_item_id_tag_pk" PRIMARY KEY("item_id","tag"),
	CONSTRAINT "cv_item_tags_tag_check" CHECK ("cv_item_tags"."tag" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("cv_item_tags"."tag") between 1 and 24)
);
--> statement-breakpoint
ALTER TABLE "cv_item_tags" ADD CONSTRAINT "cv_item_tags_item_id_cv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."cv_items"("id") ON DELETE cascade ON UPDATE no action;