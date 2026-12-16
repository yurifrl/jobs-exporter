// The `mail.*` and `calendar.upcoming` operations (SM5). The `mail` package
// reads and writes Gmail through `run` (the real `gws`, or a fake in tests)
// and keeps the links and drafts; this file wires it to the submissions and
// the companies, which the package never sees. See
// docs/designs/submission-manager-sm5.md.

import { companyNameKey, listPeople } from "@exporter/companies";
import type {
	CalendarEvent,
	FoundThread,
	LinkedThread,
	MailDraft,
	StartedBy,
} from "@exporter/contract";
import {
	createDraft,
	deleteDraft,
	type FoundThread as FoundThreadRow,
	GwsError,
	getDraft,
	getThread,
	getThreadSummary,
	linkThread,
	listDrafts,
	listEvents,
	listThreads,
	MailInputError,
	type MailOrigin,
	MailStateError,
	MailThreadError,
	type Run,
	readThread,
	refreshThread,
	resolveDraft,
	type StoredDraft,
	type StoredThread,
	searchThreads,
	sendDraft,
	sendMessage,
	unlinkThread,
	updateDraft,
} from "@exporter/mail";
import { isAttended } from "@exporter/runs";
import { listSubmissions, submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { MailSettings } from "../config.ts";
import { os } from "./base.ts";

export type MailDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	settings: MailSettings;
	/** Runs one `gws` command. The API passes the real one; tests pass a fake. */
	run: Run;
};

/** The days of mail the default search looks back over. */
const SEARCH_DAYS = 180;
/** An event matches by company name only when the name's key is this long. */
const MIN_KEY_LENGTH = 3;

/** Lower case without accents, the way `companyNameKey` writes a name. */
const plain = (text: string) =>
	text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * A matcher for a whole word or run of words: letters and digits may not touch
 * either end, so "box" is in "Box planning" and not in "inbox".
 */
function wholeWords(words: string): RegExp {
	const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u");
}

/** Who wrote: the page and the CLI are the user; chat, MCP and a schedule are AI. */
function originOf(startedBy: StartedBy): MailOrigin {
	return isAttended(startedBy) ? "user" : "ai";
}

function notFound(what: string, id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No ${what} with ID ${id}` });
}

function toLinked(row: StoredThread): LinkedThread {
	return {
		id: row.id,
		submissionId: row.submissionId,
		gmailThreadId: row.gmailThreadId,
		subject: row.subject,
		participants: row.participants,
		lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
		snippet: row.snippet,
		linkedBy: row.linkedBy,
		createdAt: row.createdAt.toISOString(),
	};
}

function toDraft(row: StoredDraft): MailDraft {
	return {
		id: row.id,
		submissionId: row.submissionId,
		threadId: row.threadId,
		to: row.to,
		cc: row.cc,
		subject: row.subject,
		body: row.body,
		origin: row.origin,
		status: row.status,
		gmailMessageId: row.gmailMessageId,
		sentAt: row.sentAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** What the mail package and `gws` refuse, as the API's errors. */
async function mapped<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof MailInputError) {
			throw new ORPCError("BAD_REQUEST", { message: error.message });
		}
		if (error instanceof MailStateError) {
			throw new ORPCError("CONFLICT", { message: error.message });
		}
		if (error instanceof MailThreadError) {
			throw new ORPCError("NOT_FOUND", { message: error.message });
		}
		if (error instanceof GwsError) {
			throw new ORPCError("BAD_GATEWAY", {
				message: `Google Workspace CLI: ${error.message}`,
			});
		}
		throw error;
	}
}

const sameList = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((item, i) => item === b[i]);

export function mailRouter({ db, now, settings, run }: MailDeps) {
	/** Every `mail.*` operation passes through here first. */
	function requireMail(): void {
		if (!settings.mailEnabled) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: "mail is turned off (MAIL_ENABLED)",
			});
		}
	}

	async function submissionRow(id: number) {
		const [row] = await db
			.select({
				id: submissions.id,
				companyId: submissions.companyId,
				companyName: submissions.companyName,
			})
			.from(submissions)
			.where(eq(submissions.id, id));
		if (!row) throw notFound("submission", id);
		return row;
	}

	/**
	 * The query the app builds: the company's name in quotes, or any address of
	 * the company record's people, over the last 180 days.
	 */
	async function defaultQuery(row: {
		companyId: number | null;
		companyName: string;
	}): Promise<string> {
		const people =
			row.companyId === null ? [] : await listPeople(db, row.companyId);
		const terms = [
			`"${row.companyName.replaceAll('"', "").trim()}"`,
			...people.flatMap((person) => (person.email ? [person.email] : [])),
		];
		const any = terms.length === 1 ? terms[0] : `(${terms.join(" OR ")})`;
		return `${any} newer_than:${SEARCH_DAYS}d`;
	}

	async function linkedThread(submissionId: number, threadId: number) {
		const row = await getThread(db, submissionId, threadId);
		if (!row)
			throw notFound(`linked thread of submission ${submissionId}`, threadId);
		return row;
	}

	return {
		search: os.mail.search.handler(async ({ input }) => {
			requireMail();
			const row = await submissionRow(input.id);
			// `attendedOnly`: only the page and the CLI get here, so a query of their own is fine.
			const query = input.query ?? (await defaultQuery(row));
			const found = await mapped(() => searchThreads(run, query, input.limit));
			const linked = new Set(
				(await listThreads(db, input.id)).map((t) => t.gmailThreadId),
			);
			return {
				query,
				threads: found.map(
					(thread: FoundThreadRow): FoundThread => ({
						...thread,
						linked: linked.has(thread.gmailThreadId),
					}),
				),
			};
		}),

		link: os.mail.link.handler(async ({ input, context }) => {
			requireMail();
			await submissionRow(input.id);
			const summary = await mapped(() =>
				getThreadSummary(run, input.gmailThreadId),
			);
			if (summary.messageCount === 0) {
				throw new ORPCError("NOT_FOUND", {
					message: `Gmail has no messages in thread ${input.gmailThreadId}`,
				});
			}
			const { thread } = await linkThread(
				db,
				{
					submissionId: input.id,
					gmailThreadId: input.gmailThreadId,
					subject: summary.subject,
					participants: summary.participants,
					lastMessageAt:
						summary.lastMessageAt === null
							? null
							: new Date(summary.lastMessageAt),
					snippet: summary.snippet,
					linkedBy: originOf(context.startedBy),
				},
				now(),
			);
			return toLinked(thread);
		}),

		unlink: os.mail.unlink.handler(async ({ input }) => {
			requireMail();
			if (!(await unlinkThread(db, input.id, input.threadId))) {
				throw notFound(
					`linked thread of submission ${input.id}`,
					input.threadId,
				);
			}
			return {};
		}),

		listThreads: os.mail.listThreads.handler(async ({ input }) => {
			requireMail();
			await submissionRow(input.id);
			return { threads: (await listThreads(db, input.id)).map(toLinked) };
		}),

		readThread: os.mail.readThread.handler(async ({ input }) => {
			requireMail();
			const row = await linkedThread(input.id, input.threadId);
			const read = await mapped(() => readThread(run, row.gmailThreadId));
			await refreshThread(db, row.id, {
				subject: read.subject,
				participants: read.participants,
				lastMessageAt:
					read.lastMessageAt === null ? null : new Date(read.lastMessageAt),
				snippet: read.snippet,
			});
			return { subject: read.subject, messages: read.messages };
		}),

		setDraft: os.mail.setDraft.handler(async ({ input, context }) => {
			requireMail();
			const { startedBy } = context;
			await submissionRow(input.id);
			const origin = originOf(startedBy);
			const fields = {
				threadId: input.threadId,
				to: input.to,
				cc: input.cc,
				subject: input.subject,
				body: input.body,
			};
			if (input.draftId === undefined) {
				return toDraft(
					await mapped(() =>
						createDraft(
							db,
							{ submissionId: input.id, ...fields, origin },
							now(),
						),
					),
				);
			}
			const current = await getDraft(db, input.id, input.draftId);
			if (!current) {
				throw notFound(`draft of submission ${input.id}`, input.draftId);
			}
			// A save that changes nothing leaves the draft, and its author, alone.
			const changes =
				(fields.threadId !== undefined &&
					fields.threadId !== current.threadId) ||
				(fields.to !== undefined && !sameList(fields.to, current.to)) ||
				(fields.cc !== undefined && !sameList(fields.cc, current.cc)) ||
				(fields.subject !== undefined && fields.subject !== current.subject) ||
				(fields.body !== undefined && fields.body !== current.body);
			if (!changes && current.status === "draft") return toDraft(current);
			// S40: an AI does not change what the user wrote unless it says so.
			if (
				changes &&
				current.status === "draft" &&
				current.origin === "user" &&
				origin === "ai" &&
				input.overwrite !== true
			) {
				throw new ORPCError("CONFLICT", {
					message: `Draft ${current.id} was written by the user and was left as it is; send overwrite: true only when they asked you to change it`,
					data: { reason: "user_draft" },
				});
			}
			const updated = await mapped(() =>
				updateDraft(
					db,
					input.id,
					input.draftId as number,
					{ ...fields, origin },
					now(),
				),
			);
			if (!updated) {
				throw notFound(`draft of submission ${input.id}`, input.draftId);
			}
			return toDraft(updated);
		}),

		listDrafts: os.mail.listDrafts.handler(async ({ input }) => {
			requireMail();
			await submissionRow(input.id);
			return { drafts: (await listDrafts(db, input.id)).map(toDraft) };
		}),

		deleteDraft: os.mail.deleteDraft.handler(async ({ input, context }) => {
			requireMail();
			// S40: an AI does not delete what the user wrote; they delete it on the page.
			const current = await getDraft(db, input.id, input.draftId);
			if (
				current?.origin === "user" &&
				current.status !== "sent" &&
				originOf(context.startedBy) === "ai"
			) {
				throw new ORPCError("CONFLICT", {
					message: `Draft ${current.id} was written by the user and was not deleted; ask them to delete it on the submission's page`,
					data: { reason: "user_draft" },
				});
			}
			const removed = await mapped(() =>
				deleteDraft(db, input.id, input.draftId),
			);
			if (!removed) {
				throw notFound(`draft of submission ${input.id}`, input.draftId);
			}
			return {};
		}),

		send: os.mail.send.handler(async ({ input, context }) => {
			requireMail();
			const sent = await mapped(() =>
				sendDraft(
					db,
					{
						submissionId: input.id,
						draftId: input.draftId,
						sentBy: originOf(context.startedBy),
						send: (message) =>
							sendMessage(run, {
								to: message.to,
								cc: message.cc,
								subject: message.subject,
								body: message.body,
								...(message.gmailThreadId === null
									? {}
									: { replyToThreadId: message.gmailThreadId }),
							}),
					},
					now(),
				),
			);
			if (!sent) {
				throw notFound(`draft of submission ${input.id}`, input.draftId);
			}
			return toDraft(sent);
		}),

		resolveDraft: os.mail.resolveDraft.handler(async ({ input }) => {
			requireMail();
			const settled = await mapped(() =>
				resolveDraft(db, input.id, input.draftId, input.outcome, now()),
			);
			if (!settled) {
				throw notFound(`draft of submission ${input.id}`, input.draftId);
			}
			return toDraft(settled);
		}),
	};
}

export function calendarRouter({ db, now, settings, run }: MailDeps) {
	return {
		upcoming: os.calendar.upcoming.handler(async ({ input }) => {
			if (!settings.calendarEnabled) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message: "calendar is turned off (CALENDAR_ENABLED)",
				});
			}
			const from = now();
			const to = new Date(from.getTime() + input.days * 24 * 60 * 60 * 1000);
			const events = await mapped(() => listEvents(run, { from, to }));
			if (events.length === 0) return { events: [] };

			// Submissions still in play, newest stage first, all pages.
			const active: {
				id: number;
				title: string;
				companyName: string;
				companyId: number | null;
			}[] = [];
			for (let page = 1; ; page++) {
				const { submissions: rows, total } = await listSubmissions(db, {
					page,
					limit: 500,
				});
				for (const row of rows) {
					if (
						row.currentStage !== "rejected" &&
						row.currentStage !== "withdrawn"
					) {
						active.push(row);
					}
				}
				if (page * 500 >= total) break;
			}
			const targets = await Promise.all(
				active.map(async (row) => {
					let key = "";
					try {
						key = companyNameKey(row.companyName);
					} catch {
						// A name with no letter or digit has no key and matches by address only.
					}
					const people =
						row.companyId === null ? [] : await listPeople(db, row.companyId);
					return {
						row,
						// The name as words, and as one word ("bravolabs") for an address or a hashtag.
						names:
							key.length >= MIN_KEY_LENGTH
								? [...new Set([key, key.replaceAll(" ", "")])].map(wholeWords)
								: [],
						addresses: new Set(
							people.flatMap((p) => (p.email ? [p.email.toLowerCase()] : [])),
						),
					};
				}),
			);

			const matched: CalendarEvent[] = [];
			for (const event of events) {
				const text = plain(
					`${event.title} ${event.location} ${event.attendees.join(" ")}`,
				);
				const target = targets.find(
					({ names, addresses }) =>
						names.some((name) => name.test(text)) ||
						event.attendees.some((address) => addresses.has(address)),
				);
				if (!target) continue;
				matched.push({
					...event,
					submissionId: target.row.id,
					submissionTitle: target.row.title,
					company: target.row.companyName,
				});
			}
			return { events: matched };
		}),
	};
}
