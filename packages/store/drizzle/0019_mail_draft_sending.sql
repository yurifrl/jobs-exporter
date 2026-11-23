ALTER TABLE "mail_drafts" DROP CONSTRAINT "mail_drafts_status_check";--> statement-breakpoint
ALTER TABLE "mail_drafts" DROP CONSTRAINT "mail_drafts_sent_check";--> statement-breakpoint
ALTER TABLE "mail_drafts" ADD CONSTRAINT "mail_drafts_status_check" CHECK ("mail_drafts"."status" in ('draft', 'sending', 'sent'));--> statement-breakpoint
ALTER TABLE "mail_drafts" ADD CONSTRAINT "mail_drafts_sent_check" CHECK (("mail_drafts"."status" = 'sent') = ("mail_drafts"."sent_at" is not null));