// The mail tables and the lists of allowed values. See "Tables" in
// docs/designs/submission-manager-sm5.md.

import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** Who linked a thread, or last wrote a draft. */
export const MAIL_ORIGINS = ["user", "ai"] as const;
export type MailOrigin = (typeof MAIL_ORIGINS)[number];

/**
 * `sending`: the app has called Gmail and has no answer yet, or got none it
 * could trust (a timeout). The user settles it by hand after looking in Gmail.
 */
export const DRAFT_STATUSES = ["draft", "sending", "sent"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * A Gmail thread linked to a submission. The row keeps what is needed to list
 * it; message bodies are never stored, they are read from Gmail when asked.
 */
export const submissionThreads = pgTable(
	"submission_threads",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/**
		 * Refers to `submissions.id` in `@exporter/submissions`. A plain
		 * integer: the key, with cascade, is in the store's migrations.
		 */
		submissionId: integer("submission_id").notNull(),
		gmailThreadId: text("gmail_thread_id").notNull(),
		subject: text("subject").notNull().default(""),
		/** Lower-case addresses, comma-separated. */
		participants: text("participants").notNull().default(""),
		lastMessageAt: at("last_message_at"),
		/** Gmail's snippet of the newest message. */
		snippet: text("snippet").notNull().default(""),
		linkedBy: text("linked_by").$type<MailOrigin>().notNull(),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		unique("submission_threads_submission_id_gmail_thread_id_unique").on(
			t.submissionId,
			t.gmailThreadId,
		),
		check(
			"submission_threads_linked_by_check",
			sql`${t.linkedBy} in (${quoted(MAIL_ORIGINS)})`,
		),
	],
);

/**
 * A message written in the app. It lives here, not in Gmail, until the user sends
 * it from the page.
 */
export const mailDrafts = pgTable(
	"mail_drafts",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** Refers to `submissions.id`; same reason as above. */
		submissionId: integer("submission_id").notNull(),
		/** The linked thread this replies in; null starts a new conversation. */
		threadId: integer("thread_id").references(() => submissionThreads.id, {
			onDelete: "set null",
		}),
		/** Addresses, comma-separated. Empty while none is chosen. */
		toAddresses: text("to_addresses").notNull().default(""),
		ccAddresses: text("cc_addresses").notNull().default(""),
		subject: text("subject").notNull().default(""),
		/** Plain text. */
		body: text("body").notNull().default(""),
		/** Who last wrote it. */
		origin: text("origin").$type<MailOrigin>().notNull(),
		status: text("status").$type<DraftStatus>().notNull().default("draft"),
		/** Null until sent, and when the user settled a send by hand. */
		gmailMessageId: text("gmail_message_id"),
		sentAt: at("sent_at"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("mail_drafts_submission_id_idx").on(t.submissionId),
		index("mail_drafts_thread_id_idx").on(t.threadId),
		check(
			"mail_drafts_origin_check",
			sql`${t.origin} in (${quoted(MAIL_ORIGINS)})`,
		),
		check(
			"mail_drafts_status_check",
			sql`${t.status} in (${quoted(DRAFT_STATUSES)})`,
		),
		check(
			"mail_drafts_sent_check",
			sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`,
		),
	],
);
