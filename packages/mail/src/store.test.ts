// Store tests against a real Postgres (see testdb.ts). Skipped, with a
// message, when TEST_DATABASE_URL is not set. Invented people and text.

import { describe, expect, it } from "vitest";
import { GwsError, MailInputError } from "./gws.ts";
import {
	createDraft,
	deleteDraft,
	getDraft,
	getThread,
	linkThread,
	listDrafts,
	listThreads,
	MailStateError,
	MailThreadError,
	refreshThread,
	resolveDraft,
	sendDraft,
	unlinkThread,
	updateDraft,
} from "./store.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");

const thread = (over: Partial<Parameters<typeof linkThread>[1]> = {}) => ({
	submissionId: 1,
	gmailThreadId: "t1",
	subject: "Platform engineer at Acme",
	participants: ["sam@acme.test", "alex@example.com"],
	lastMessageAt: new Date("2026-11-20T09:00:00Z"),
	snippet: "Thursday works",
	linkedBy: "ai" as const,
	...over,
});

describe.skipIf(!databaseUrl)("linked threads (Postgres)", () => {
	const state = useDatabase();

	it("links a thread once; linking it again returns the first link", async () => {
		const first = await linkThread(state.db, thread(), NOW);
		expect(first.created).toBe(true);
		expect(first.thread).toMatchObject({
			submissionId: 1,
			gmailThreadId: "t1",
			participants: ["sam@acme.test", "alex@example.com"],
			linkedBy: "ai",
			createdAt: NOW,
		});
		const again = await linkThread(
			state.db,
			thread({ linkedBy: "user", subject: "other" }),
			LATER,
		);
		expect(again.created).toBe(false);
		expect(again.thread).toEqual(first.thread);
		// The same Gmail thread may be linked to another submission.
		const other = await linkThread(state.db, thread({ submissionId: 2 }), NOW);
		expect(other.created).toBe(true);
	});

	it("lists a submission's threads newest message first, unknown dates last", async () => {
		await linkThread(
			state.db,
			thread({ gmailThreadId: "old", lastMessageAt: new Date("2026-10-01") }),
			NOW,
		);
		await linkThread(
			state.db,
			thread({ gmailThreadId: "none", lastMessageAt: null }),
			NOW,
		);
		await linkThread(
			state.db,
			thread({ gmailThreadId: "new", lastMessageAt: new Date("2026-11-01") }),
			NOW,
		);
		await linkThread(
			state.db,
			thread({ submissionId: 2, gmailThreadId: "x" }),
			NOW,
		);
		expect(
			(await listThreads(state.db, 1)).map((t) => t.gmailThreadId),
		).toEqual(["new", "old", "none"]);
		expect(await listThreads(state.db, 3)).toEqual([]);
	});

	it("refreshes the subject, snippet, date and people; unlinks", async () => {
		const { thread: linked } = await linkThread(state.db, thread(), NOW);
		const refreshed = await refreshThread(state.db, linked.id, {
			subject: "New subject",
			participants: ["kim@acme.test"],
			lastMessageAt: LATER,
			snippet: "newer",
		});
		expect(refreshed).toMatchObject({
			subject: "New subject",
			participants: ["kim@acme.test"],
			lastMessageAt: LATER,
			snippet: "newer",
			linkedBy: "ai",
		});
		expect(
			await refreshThread(state.db, 999, refreshed ?? (thread() as never)),
		).toBeNull();
		expect(await getThread(state.db, 2, linked.id)).toBeNull();
		expect(await unlinkThread(state.db, 2, linked.id)).toBe(false);
		expect(await unlinkThread(state.db, 1, linked.id)).toBe(true);
		expect(await getThread(state.db, 1, linked.id)).toBeNull();
	});
});

describe.skipIf(!databaseUrl)("drafts (Postgres)", () => {
	const state = useDatabase();

	it("creates a draft with checked, de-duplicated addresses", async () => {
		const draft = await createDraft(
			state.db,
			{
				submissionId: 1,
				to: [" sam@acme.test ", "sam@acme.test", "kim@acme.test"],
				cc: [],
				subject: "Hello",
				body: "Hi Sam",
				origin: "ai",
			},
			NOW,
		);
		expect(draft).toMatchObject({
			submissionId: 1,
			threadId: null,
			to: ["sam@acme.test", "kim@acme.test"],
			cc: [],
			subject: "Hello",
			body: "Hi Sam",
			origin: "ai",
			status: "draft",
			gmailMessageId: null,
			sentAt: null,
			createdAt: NOW,
			updatedAt: NOW,
		});
		const empty = await createDraft(
			state.db,
			{ submissionId: 1, origin: "user" },
			NOW,
		);
		expect(empty).toMatchObject({ to: [], cc: [], subject: "", body: "" });
		expect((await listDrafts(state.db, 1)).map((d) => d.id)).toEqual([
			draft.id,
			empty.id,
		]);
		expect(await listDrafts(state.db, 2)).toEqual([]);
	});

	it("refuses a recipient that is not an address and a thread of another submission", async () => {
		await expect(
			createDraft(
				state.db,
				{ submissionId: 1, to: ["Sam <sam@acme.test>"], origin: "user" },
				NOW,
			),
		).rejects.toThrow(MailInputError);
		await expect(
			createDraft(
				state.db,
				{ submissionId: 1, cc: ["nope"], origin: "user" },
				NOW,
			),
		).rejects.toThrow('cc: "nope" is not an email address');
		const { thread: other } = await linkThread(
			state.db,
			thread({ submissionId: 2 }),
			NOW,
		);
		await expect(
			createDraft(
				state.db,
				{ submissionId: 1, threadId: other.id, origin: "user" },
				NOW,
			),
		).rejects.toThrow(MailThreadError);
	});

	it("changes a draft, records who wrote last, and writes nothing when nothing differs", async () => {
		const { thread: linked } = await linkThread(state.db, thread(), NOW);
		const draft = await createDraft(
			state.db,
			{
				submissionId: 1,
				to: ["sam@acme.test"],
				subject: "A",
				body: "B",
				origin: "user",
			},
			NOW,
		);
		const same = await updateDraft(
			state.db,
			1,
			draft.id,
			{ subject: "A", origin: "user" },
			LATER,
		);
		expect(same?.updatedAt).toEqual(NOW);

		const changed = await updateDraft(
			state.db,
			1,
			draft.id,
			{ threadId: linked.id, body: "C", cc: ["kim@acme.test"], origin: "ai" },
			LATER,
		);
		expect(changed).toMatchObject({
			threadId: linked.id,
			body: "C",
			cc: ["kim@acme.test"],
			to: ["sam@acme.test"],
			subject: "A",
			origin: "ai",
			updatedAt: LATER,
		});
		const cleared = await updateDraft(
			state.db,
			1,
			draft.id,
			{ threadId: null, to: [] },
			LATER,
		);
		expect(cleared).toMatchObject({ threadId: null, to: [] });
		expect(
			await updateDraft(state.db, 1, 999, { body: "x" }, LATER),
		).toBeNull();
		expect(
			await updateDraft(state.db, 2, draft.id, { body: "x" }, LATER),
		).toBeNull();
	});

	it("a draft that replied in a thread starts a new conversation when the thread is unlinked", async () => {
		const { thread: linked } = await linkThread(state.db, thread(), NOW);
		const draft = await createDraft(
			state.db,
			{ submissionId: 1, threadId: linked.id, body: "text", origin: "user" },
			NOW,
		);
		await unlinkThread(state.db, 1, linked.id);
		expect(await getDraft(state.db, 1, draft.id)).toMatchObject({
			threadId: null,
			body: "text",
		});
	});

	it("deletes a draft; missing gives false", async () => {
		const draft = await createDraft(
			state.db,
			{ submissionId: 1, origin: "user" },
			NOW,
		);
		expect(await deleteDraft(state.db, 2, draft.id)).toBe(false);
		expect(await deleteDraft(state.db, 1, draft.id)).toBe(true);
		expect(await deleteDraft(state.db, 1, draft.id)).toBe(false);
	});
});

describe.skipIf(!databaseUrl)("sending a draft (Postgres)", () => {
	const state = useDatabase();
	const ok =
		(calls: unknown[] = []) =>
		async (message: unknown) => {
			calls.push(message);
			return { gmailMessageId: "m9", gmailThreadId: "t9" };
		};

	async function readyDraft(
		over: Partial<Parameters<typeof createDraft>[1]> = {},
	) {
		return createDraft(
			state.db,
			{
				submissionId: 1,
				to: ["sam@acme.test"],
				cc: ["kim@acme.test"],
				subject: "Thanks",
				body: "Thank you for your time",
				origin: "ai",
				...over,
			},
			NOW,
		);
	}

	it("sends a new conversation, records it and links the new thread", async () => {
		const draft = await readyDraft();
		const calls: unknown[] = [];
		const sent = await sendDraft(
			state.db,
			{ submissionId: 1, draftId: draft.id, sentBy: "user", send: ok(calls) },
			LATER,
		);
		expect(calls).toEqual([
			{
				to: ["sam@acme.test"],
				cc: ["kim@acme.test"],
				subject: "Thanks",
				body: "Thank you for your time",
				gmailThreadId: null,
			},
		]);
		expect(sent).toMatchObject({
			status: "sent",
			gmailMessageId: "m9",
			sentAt: LATER,
			updatedAt: LATER,
			origin: "ai",
		});
		const [linked] = await listThreads(state.db, 1);
		expect(linked).toMatchObject({
			gmailThreadId: "t9",
			subject: "Thanks",
			participants: ["sam@acme.test", "kim@acme.test"],
			linkedBy: "user",
			lastMessageAt: LATER,
		});
		expect(sent?.threadId).toBe(linked?.id);
	});

	it("replies in the draft's linked thread and links nothing new", async () => {
		const { thread: linked } = await linkThread(state.db, thread(), NOW);
		const draft = await readyDraft({ threadId: linked.id });
		const calls: unknown[] = [];
		const sent = await sendDraft(
			state.db,
			{ submissionId: 1, draftId: draft.id, sentBy: "user", send: ok(calls) },
			LATER,
		);
		expect(calls[0]).toMatchObject({ gmailThreadId: "t1" });
		expect(sent?.threadId).toBe(linked.id);
		expect(await listThreads(state.db, 1)).toHaveLength(1);
	});

	it("a failed send leaves the draft a draft and links nothing", async () => {
		const draft = await readyDraft();
		await expect(
			sendDraft(
				state.db,
				{
					submissionId: 1,
					draftId: draft.id,
					sentBy: "user",
					send: async () => {
						throw new GwsError("Insufficient Permission", 1);
					},
				},
				LATER,
			),
		).rejects.toThrow("Insufficient Permission");
		expect(await getDraft(state.db, 1, draft.id)).toMatchObject({
			status: "draft",
			gmailMessageId: null,
			sentAt: null,
		});
		expect(await listThreads(state.db, 1)).toEqual([]);
	});

	it("marks the draft sending before the send call, outside any transaction, and a second send meanwhile is refused", async () => {
		const draft = await readyDraft();
		const seen: string[] = [];
		let second: unknown;
		const sent = await sendDraft(
			state.db,
			{
				submissionId: 1,
				draftId: draft.id,
				sentBy: "user",
				send: async () => {
					seen.push((await getDraft(state.db, 1, draft.id))?.status ?? "none");
					second = await sendDraft(
						state.db,
						{
							submissionId: 1,
							draftId: draft.id,
							sentBy: "user",
							send: async () => {
								throw new Error("sent twice");
							},
						},
						LATER,
					).catch((e: unknown) => e);
					return { gmailMessageId: "m9", gmailThreadId: "t9" };
				},
			},
			LATER,
		);
		expect(seen).toEqual(["sending"]);
		expect(second).toBeInstanceOf(MailStateError);
		expect((second as Error).message).toContain("being sent");
		expect(sent?.status).toBe("sent");
	});

	it("a clean failure puts the draft back to draft", async () => {
		const draft = await readyDraft();
		await expect(
			sendDraft(
				state.db,
				{
					submissionId: 1,
					draftId: draft.id,
					sentBy: "user",
					send: async () => {
						throw new GwsError("Insufficient Permission", 1, false);
					},
				},
				LATER,
			),
		).rejects.toThrow("Insufficient Permission");
		expect((await getDraft(state.db, 1, draft.id))?.status).toBe("draft");
	});

	describe("an unknown outcome (a timeout)", () => {
		async function stuck() {
			const draft = await readyDraft();
			const error = await sendDraft(
				state.db,
				{
					submissionId: 1,
					draftId: draft.id,
					sentBy: "user",
					send: async () => {
						throw new GwsError(
							"gws did not answer within 30000 ms",
							null,
							true,
						);
					},
				},
				LATER,
			).catch((e: unknown) => e);
			return { draft, error };
		}

		it("leaves the draft sending and says to check Gmail", async () => {
			const { draft, error } = await stuck();
			expect(error).toBeInstanceOf(MailStateError);
			expect((error as Error).message).toContain("check Gmail");
			expect(await getDraft(state.db, 1, draft.id)).toMatchObject({
				status: "sending",
				gmailMessageId: null,
				sentAt: null,
			});
		});

		it("cannot be sent, changed or deleted while it is sending", async () => {
			const { draft } = await stuck();
			const calls: unknown[] = [];
			await expect(
				sendDraft(
					state.db,
					{
						submissionId: 1,
						draftId: draft.id,
						sentBy: "user",
						send: ok(calls),
					},
					LATER,
				),
			).rejects.toThrow("being sent");
			await expect(
				updateDraft(state.db, 1, draft.id, { body: "x" }, LATER),
			).rejects.toThrow("being sent");
			await expect(deleteDraft(state.db, 1, draft.id)).rejects.toThrow(
				"being sent",
			);
			expect(calls).toEqual([]);
		});

		it("is settled as sent (no Gmail ID is known) or as draft", async () => {
			const { draft } = await stuck();
			const sent = await resolveDraft(state.db, 1, draft.id, "sent", LATER);
			expect(sent).toMatchObject({
				status: "sent",
				gmailMessageId: null,
				sentAt: LATER,
			});
			await expect(
				resolveDraft(state.db, 1, draft.id, "draft", LATER),
			).rejects.toThrow(MailStateError);

			const { draft: other } = await stuck();
			expect(
				await resolveDraft(state.db, 1, other.id, "draft", LATER),
			).toMatchObject({
				status: "draft",
				sentAt: null,
			});
			// A plain draft is not settled: nothing is waiting.
			await expect(
				resolveDraft(state.db, 1, other.id, "sent", LATER),
			).rejects.toThrow("not being sent");
			expect(
				await resolveDraft(state.db, 2, other.id, "draft", LATER),
			).toBeNull();
		});
	});

	it("refuses a draft with no recipient without calling send", async () => {
		const draft = await readyDraft({ to: [] });
		const calls: unknown[] = [];
		await expect(
			sendDraft(
				state.db,
				{ submissionId: 1, draftId: draft.id, sentBy: "user", send: ok(calls) },
				LATER,
			),
		).rejects.toThrow("no recipient");
		expect(calls).toEqual([]);
	});

	it("a sent draft cannot be sent again, changed or deleted", async () => {
		const draft = await readyDraft();
		const calls: unknown[] = [];
		await sendDraft(
			state.db,
			{ submissionId: 1, draftId: draft.id, sentBy: "user", send: ok(calls) },
			LATER,
		);
		await expect(
			sendDraft(
				state.db,
				{ submissionId: 1, draftId: draft.id, sentBy: "user", send: ok(calls) },
				LATER,
			),
		).rejects.toThrow(MailStateError);
		await expect(
			updateDraft(state.db, 1, draft.id, { body: "x" }, LATER),
		).rejects.toThrow("cannot be changed");
		await expect(deleteDraft(state.db, 1, draft.id)).rejects.toThrow(
			"cannot be deleted",
		);
		expect(calls).toHaveLength(1);
	});

	it("two sends at once send once", async () => {
		const draft = await readyDraft();
		const calls: unknown[] = [];
		const attempt = () =>
			sendDraft(
				state.db,
				{
					submissionId: 1,
					draftId: draft.id,
					sentBy: "user",
					send: async (message) => {
						calls.push(message);
						await new Promise((resolve) => setTimeout(resolve, 100));
						return { gmailMessageId: "m9", gmailThreadId: "t9" };
					},
				},
				LATER,
			);
		const results = await Promise.allSettled([attempt(), attempt()]);
		expect(results.map((r) => r.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		expect(calls).toHaveLength(1);
	});

	it("a missing draft or another submission's draft gives null", async () => {
		const draft = await readyDraft();
		const send = ok();
		expect(
			await sendDraft(
				state.db,
				{ submissionId: 1, draftId: 999, sentBy: "user", send },
				LATER,
			),
		).toBeNull();
		expect(
			await sendDraft(
				state.db,
				{ submissionId: 2, draftId: draft.id, sentBy: "user", send },
				LATER,
			),
		).toBeNull();
	});
});
