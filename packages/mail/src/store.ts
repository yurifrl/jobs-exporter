// Database functions for linked Gmail threads and drafts. See "Tables" in
// docs/designs/submission-manager-sm5.md.
//
// A missing row gives `null` or `false`, never an error the router must
// translate. A draft that cannot be used as asked throws `MailStateError`; a
// bad address throws `MailInputError`. Functions that write take the clock;
// none reads it. Nothing here reads another package's tables: the router
// checks that a submission exists.

import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import { GwsError, isAddress, MailInputError } from "./gws.ts";
import {
	type DraftStatus,
	type MailOrigin,
	mailDrafts,
	submissionThreads,
} from "./tables.ts";

/** A connection or a transaction handle. */
type Db = PgDatabase<PostgresJsQueryResultHKT>;

const BEING_SENT =
	"is being sent, or its send ended without an answer: check Gmail, then settle it on the submission's page";

/** A draft that was sent or is being sent cannot be changed or deleted. */
function assertEditable(
	draft: { id: number; status: DraftStatus },
	what: "changed" | "deleted",
): void {
	if (draft.status === "sent") {
		throw new MailStateError(
			`Draft ${draft.id} was sent and cannot be ${what}`,
		);
	}
	if (draft.status === "sending") {
		throw new MailStateError(
			`Draft ${draft.id} ${BEING_SENT}; it cannot be ${what} meanwhile`,
		);
	}
}

/** A draft that was sent, or is being sent, cannot change, be sent again or be deleted. */
export class MailStateError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MailStateError";
	}
}

/** The thread a draft names is not linked to the draft's submission. */
export class MailThreadError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MailThreadError";
	}
}

const split = (list: string): string[] =>
	list === "" ? [] : list.split(",").map((item) => item.trim());

// Threads -------------------------------------------------------------------

export type StoredThread = {
	id: number;
	submissionId: number;
	gmailThreadId: string;
	subject: string;
	participants: string[];
	lastMessageAt: Date | null;
	snippet: string;
	linkedBy: MailOrigin;
	createdAt: Date;
};

function toThread(row: typeof submissionThreads.$inferSelect): StoredThread {
	return { ...row, participants: split(row.participants) };
}

export type LinkThreadInput = {
	submissionId: number;
	gmailThreadId: string;
	subject: string;
	participants: string[];
	lastMessageAt: Date | null;
	snippet: string;
	linkedBy: MailOrigin;
};

/**
 * Links a thread. A thread already linked to the submission is returned as it
 * is, with `created: false`; the first link's `linkedBy` stays.
 */
export async function linkThread(
	db: Db,
	input: LinkThreadInput,
	now: Date,
): Promise<{ thread: StoredThread; created: boolean }> {
	const [created] = await db
		.insert(submissionThreads)
		.values({
			submissionId: input.submissionId,
			gmailThreadId: input.gmailThreadId,
			subject: input.subject,
			participants: input.participants.join(","),
			lastMessageAt: input.lastMessageAt,
			snippet: input.snippet,
			linkedBy: input.linkedBy,
			createdAt: now,
		})
		.onConflictDoNothing()
		.returning();
	if (created) return { thread: toThread(created), created: true };
	const [existing] = await db
		.select()
		.from(submissionThreads)
		.where(
			and(
				eq(submissionThreads.submissionId, input.submissionId),
				eq(submissionThreads.gmailThreadId, input.gmailThreadId),
			),
		);
	if (!existing)
		throw new Error("A linked thread vanished while it was linked.");
	return { thread: toThread(existing), created: false };
}

/** A submission's linked threads, newest message first. */
export async function listThreads(
	db: Db,
	submissionId: number,
): Promise<StoredThread[]> {
	const rows = await db
		.select()
		.from(submissionThreads)
		.where(eq(submissionThreads.submissionId, submissionId))
		.orderBy(
			sql`${submissionThreads.lastMessageAt} desc nulls last`,
			desc(submissionThreads.id),
		);
	return rows.map(toThread);
}

export async function getThread(
	db: Db,
	submissionId: number,
	threadId: number,
): Promise<StoredThread | null> {
	const [row] = await db
		.select()
		.from(submissionThreads)
		.where(
			and(
				eq(submissionThreads.submissionId, submissionId),
				eq(submissionThreads.id, threadId),
			),
		);
	return row ? toThread(row) : null;
}

export type ThreadRefresh = {
	subject: string;
	participants: string[];
	lastMessageAt: Date | null;
	snippet: string;
};

/** Writes what was just read from Gmail into the row. `null` when the row is missing. */
export async function refreshThread(
	db: Db,
	threadId: number,
	fresh: ThreadRefresh,
): Promise<StoredThread | null> {
	const [row] = await db
		.update(submissionThreads)
		.set({
			subject: fresh.subject,
			participants: fresh.participants.join(","),
			lastMessageAt: fresh.lastMessageAt,
			snippet: fresh.snippet,
		})
		.where(eq(submissionThreads.id, threadId))
		.returning();
	return row ? toThread(row) : null;
}

/** Removes the link. A draft that replied in the thread keeps its text and starts a new conversation. */
export async function unlinkThread(
	db: Db,
	submissionId: number,
	threadId: number,
): Promise<boolean> {
	const removed = await db
		.delete(submissionThreads)
		.where(
			and(
				eq(submissionThreads.submissionId, submissionId),
				eq(submissionThreads.id, threadId),
			),
		)
		.returning({ id: submissionThreads.id });
	return removed.length > 0;
}

// Drafts --------------------------------------------------------------------

export type StoredDraft = {
	id: number;
	submissionId: number;
	threadId: number | null;
	to: string[];
	cc: string[];
	subject: string;
	body: string;
	origin: MailOrigin;
	status: DraftStatus;
	gmailMessageId: string | null;
	sentAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

function toDraft(row: typeof mailDrafts.$inferSelect): StoredDraft {
	const { toAddresses, ccAddresses, ...rest } = row;
	return { ...rest, to: split(toAddresses), cc: split(ccAddresses) };
}

/** Trimmed addresses; each must look like one, or `MailInputError`. */
function checkedAddresses(label: string, list: readonly string[]): string[] {
	const trimmed = list.map((item) => item.trim()).filter((item) => item !== "");
	for (const address of trimmed) {
		if (!isAddress(address)) {
			throw new MailInputError(
				`${label}: "${address}" is not an email address`,
			);
		}
	}
	return [...new Set(trimmed)];
}

async function checkThread(
	db: Db,
	submissionId: number,
	threadId: number | null | undefined,
): Promise<void> {
	if (typeof threadId !== "number") return;
	if (!(await getThread(db, submissionId, threadId))) {
		throw new MailThreadError(
			`No thread with ID ${threadId} is linked to submission ${submissionId}`,
		);
	}
}

export type DraftInput = {
	submissionId: number;
	/** A linked thread of the submission; none starts a new conversation. */
	threadId?: number | null;
	to?: readonly string[];
	cc?: readonly string[];
	subject?: string;
	body?: string;
	origin: MailOrigin;
};

export async function createDraft(
	db: Db,
	input: DraftInput,
	now: Date,
): Promise<StoredDraft> {
	await checkThread(db, input.submissionId, input.threadId);
	const [row] = await db
		.insert(mailDrafts)
		.values({
			submissionId: input.submissionId,
			threadId: input.threadId ?? null,
			toAddresses: checkedAddresses("to", input.to ?? []).join(","),
			ccAddresses: checkedAddresses("cc", input.cc ?? []).join(","),
			subject: input.subject ?? "",
			body: input.body ?? "",
			origin: input.origin,
			createdAt: now,
			updatedAt: now,
		})
		.returning();
	if (!row) throw new Error("The draft was not stored.");
	return toDraft(row);
}

/** An omitted key leaves the value; `threadId: null` makes it a new conversation. */
export type DraftChanges = Omit<Partial<DraftInput>, "submissionId">;

/**
 * Changes a draft that has not been sent and records who wrote last. `null`
 * when the draft is missing; `MailStateError` when it was sent. Writes
 * nothing, `updated_at` included, when no value differs and the writer is the
 * same.
 */
export async function updateDraft(
	db: Db,
	submissionId: number,
	draftId: number,
	changes: DraftChanges,
	now: Date,
): Promise<StoredDraft | null> {
	const current = await getDraft(db, submissionId, draftId);
	if (!current) return null;
	assertEditable(current, "changed");
	await checkThread(db, submissionId, changes.threadId);
	const next = {
		threadId:
			changes.threadId === undefined ? current.threadId : changes.threadId,
		to:
			changes.to === undefined
				? current.to
				: checkedAddresses("to", changes.to),
		cc:
			changes.cc === undefined
				? current.cc
				: checkedAddresses("cc", changes.cc),
		subject: changes.subject ?? current.subject,
		body: changes.body ?? current.body,
		origin: changes.origin ?? current.origin,
	};
	const same =
		next.threadId === current.threadId &&
		next.to.join(",") === current.to.join(",") &&
		next.cc.join(",") === current.cc.join(",") &&
		next.subject === current.subject &&
		next.body === current.body &&
		next.origin === current.origin;
	if (same) return current;
	const [row] = await db
		.update(mailDrafts)
		.set({
			threadId: next.threadId,
			toAddresses: next.to.join(","),
			ccAddresses: next.cc.join(","),
			subject: next.subject,
			body: next.body,
			origin: next.origin,
			updatedAt: now,
		})
		.where(eq(mailDrafts.id, draftId))
		.returning();
	return row ? toDraft(row) : null;
}

export async function getDraft(
	db: Db,
	submissionId: number,
	draftId: number,
): Promise<StoredDraft | null> {
	const [row] = await db
		.select()
		.from(mailDrafts)
		.where(
			and(
				eq(mailDrafts.submissionId, submissionId),
				eq(mailDrafts.id, draftId),
			),
		);
	return row ? toDraft(row) : null;
}

/** A submission's drafts, oldest first. */
export async function listDrafts(
	db: Db,
	submissionId: number,
): Promise<StoredDraft[]> {
	const rows = await db
		.select()
		.from(mailDrafts)
		.where(eq(mailDrafts.submissionId, submissionId))
		.orderBy(asc(mailDrafts.id));
	return rows.map(toDraft);
}

/** Deletes a draft that was not sent. `false` when it is missing; `MailStateError` when it was sent. */
export async function deleteDraft(
	db: Db,
	submissionId: number,
	draftId: number,
): Promise<boolean> {
	const current = await getDraft(db, submissionId, draftId);
	if (!current) return false;
	assertEditable(current, "deleted");
	const removed = await db
		.delete(mailDrafts)
		.where(and(eq(mailDrafts.id, draftId), eq(mailDrafts.status, "draft")))
		.returning({ id: mailDrafts.id });
	return removed.length > 0;
}

/** What `sendDraft` hands to the function that sends. */
export type DraftMessage = {
	to: string[];
	cc: string[];
	subject: string;
	body: string;
	/** Gmail's ID of the linked thread the draft replies in; null for a new conversation. */
	gmailThreadId: string | null;
};

/**
 * Sends a draft with `send` and records it: `status` sent, the message ID and
 * the time; the thread is linked if the draft had none. The send is in three
 * steps, and none holds a transaction while Gmail is called:
 *
 * 1. In a short transaction that locks the draft's row, `status` becomes
 *    `sending`. Two clicks cannot both get past this: the second finds
 *    `sending` and is refused.
 * 2. `send` runs.
 * 3. On success the draft is recorded as sent. On a clean failure (`send`
 *    threw and Gmail cannot have the message) it goes back to `draft`. On a
 *    `GwsError` with `maybeSent` (a timeout, a lost or odd answer) it stays
 *    `sending` and `MailStateError` says to check Gmail; `resolveDraft`
 *    settles it.
 *
 * `null` when the draft is missing; `MailStateError` when it was sent or is
 * being sent; `MailInputError` when it has no recipient.
 */
export async function sendDraft(
	db: Db,
	input: {
		submissionId: number;
		draftId: number;
		/** Who sent it, recorded as the thread's linker when the send made the link. */
		sentBy: MailOrigin;
		send: (message: DraftMessage) => Promise<{
			gmailMessageId: string;
			gmailThreadId: string;
		}>;
	},
	now: Date,
): Promise<StoredDraft | null> {
	const claimed = await db.transaction(async (tx) => {
		const [locked] = await tx
			.select()
			.from(mailDrafts)
			.where(
				and(
					eq(mailDrafts.submissionId, input.submissionId),
					eq(mailDrafts.id, input.draftId),
				),
			)
			.for("update");
		if (!locked) return null;
		const draft = toDraft(locked);
		if (draft.status === "sent") {
			throw new MailStateError(`Draft ${draft.id} was already sent`);
		}
		if (draft.status === "sending") {
			throw new MailStateError(`Draft ${draft.id} ${BEING_SENT}`);
		}
		if (draft.to.length === 0) {
			throw new MailInputError("The draft has no recipient");
		}
		const thread =
			draft.threadId === null
				? null
				: await getThread(tx, input.submissionId, draft.threadId);
		await tx
			.update(mailDrafts)
			.set({ status: "sending", updatedAt: now })
			.where(eq(mailDrafts.id, draft.id));
		return { draft, thread };
	});
	if (!claimed) return null;
	const { draft, thread } = claimed;

	let sent: { gmailMessageId: string; gmailThreadId: string };
	try {
		sent = await input.send({
			to: draft.to,
			cc: draft.cc,
			subject: draft.subject,
			body: draft.body,
			gmailThreadId: thread?.gmailThreadId ?? null,
		});
	} catch (error) {
		if (error instanceof GwsError && error.maybeSent) {
			throw new MailStateError(
				`Draft ${draft.id} ${BEING_SENT} (${error.message})`,
			);
		}
		await db
			.update(mailDrafts)
			.set({ status: "draft" })
			.where(
				and(eq(mailDrafts.id, draft.id), eq(mailDrafts.status, "sending")),
			);
		throw error;
	}

	return db.transaction(async (tx) => {
		let threadId = thread?.id ?? null;
		if (threadId === null && sent.gmailThreadId !== "") {
			const linked = await linkThread(
				tx,
				{
					submissionId: input.submissionId,
					gmailThreadId: sent.gmailThreadId,
					subject: draft.subject,
					participants: [...new Set([...draft.to, ...draft.cc])].map((a) =>
						a.toLowerCase(),
					),
					lastMessageAt: now,
					snippet: draft.body.replace(/\s+/g, " ").trim().slice(0, 200),
					linkedBy: input.sentBy,
				},
				now,
			);
			threadId = linked.thread.id;
		}
		const [row] = await tx
			.update(mailDrafts)
			.set({
				threadId,
				status: "sent",
				gmailMessageId: sent.gmailMessageId,
				sentAt: now,
				updatedAt: now,
			})
			.where(eq(mailDrafts.id, draft.id))
			.returning();
		if (!row) throw new Error("The sent draft was not stored.");
		return toDraft(row);
	});
}

/**
 * Settles a draft left `sending`, after the user looked in Gmail: `sent` records
 * it as sent now (no Gmail ID is known, the thread is not linked), `draft`
 * makes it a draft again. `null` when the draft is missing; `MailStateError`
 * when it is not `sending`.
 */
export async function resolveDraft(
	db: Db,
	submissionId: number,
	draftId: number,
	outcome: "sent" | "draft",
	now: Date,
): Promise<StoredDraft | null> {
	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select()
			.from(mailDrafts)
			.where(
				and(
					eq(mailDrafts.submissionId, submissionId),
					eq(mailDrafts.id, draftId),
				),
			)
			.for("update");
		if (!locked) return null;
		if (locked.status !== "sending") {
			throw new MailStateError(
				`Draft ${draftId} is not being sent (it is ${locked.status}), so there is nothing to settle`,
			);
		}
		const [row] = await tx
			.update(mailDrafts)
			.set(
				outcome === "sent"
					? { status: "sent", sentAt: now, updatedAt: now }
					: { status: "draft", updatedAt: now },
			)
			.where(eq(mailDrafts.id, draftId))
			.returning();
		if (!row) throw new Error("The settled draft was not stored.");
		return toDraft(row);
	});
}
