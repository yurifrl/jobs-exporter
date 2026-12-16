// The mail and calendar operations against a real Postgres named by
// TEST_DATABASE_URL (see test-db.ts), with a fake `gws` runner: nothing here
// calls the real `gws` or sends mail. Invented people and text. Without the
// variable these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { addPerson, createCompany } from "@exporter/companies";
import type { StartedBy } from "@exporter/contract";
import { GwsError, type Run } from "@exporter/mail";
import { createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import type { MailSettings } from "../config.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"mail.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");
const page = as("page");
const mcp = as("mcp");
const chat = as("chat");
const agent = as("agent");

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

/** A Gmail message as `threads.get` returns it. */
function gmailMessage(
	id: string,
	headers: Record<string, string>,
	text = "hello",
	internalDate = "1795300000000",
) {
	return {
		id,
		snippet: `snippet ${id}`,
		internalDate,
		payload: {
			mimeType: "text/plain",
			headers: Object.entries(headers).map(([name, value]) => ({
				name,
				value,
			})),
			body: { data: b64(text) },
		},
	};
}

/** The threads of the invented mailbox, by Gmail thread ID. */
const MAILBOX: Record<string, unknown> = {
	t1: {
		id: "t1",
		messages: [
			gmailMessage("m1", {
				Subject: "Platform engineer at Acme",
				From: "Sam Rivers <sam@acme.test>",
				To: "alex@example.com",
				"Message-ID": "<one@acme.test>",
			}),
			gmailMessage(
				"m2",
				{
					Subject: "Re: Platform engineer at Acme",
					From: "alex@example.com",
					To: "sam@acme.test",
					Cc: "kim@acme.test",
					"Message-ID": "<two@example.com>",
				},
				"Thursday works",
				"1795400000000",
			),
		],
	},
	t2: {
		id: "t2",
		messages: [
			gmailMessage("m3", {
				Subject: "Your Acme newsletter",
				From: "news@acme.test",
				To: "alex@example.com",
			}),
		],
	},
};

const ON: MailSettings = {
	mailEnabled: true,
	calendarEnabled: true,
	gwsPath: "gws",
};

describe.skipIf(!TEST_DATABASE_URL)("mail operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let clock = new Date("2026-11-22T12:00:00Z");
	/** Every `gws` call the fake saw. */
	let calls: string[][];
	let events: unknown[];
	let failWith: GwsError | undefined;

	const fakeRun: Run = async (args) => {
		calls.push(args);
		if (failWith) throw failWith;
		const verb = args.slice(0, args.indexOf("--params")).join(" ");
		const params = JSON.parse(args[args.indexOf("--params") + 1] ?? "{}") as {
			id?: string;
			q?: string;
		};
		switch (verb) {
			case "gmail users threads list":
				return {
					threads: Object.keys(MAILBOX).map((id) => ({ id })),
				};
			case "gmail users threads get": {
				const thread = MAILBOX[params.id ?? ""];
				if (!thread) throw new GwsError("Requested entity was not found.", 1);
				return thread;
			}
			case "gmail users messages send":
				return { id: "sent-1", threadId: "t-new", labelIds: ["SENT"] };
			case "calendar events list":
				return { items: events };
			default:
				throw new Error(`unexpected gws call: ${verb}`);
		}
	};

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_mail_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
		clock = new Date("2026-11-22T12:00:00Z");
		calls = [];
		events = [];
		failWith = undefined;
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, {
			db,
			now: () => clock,
			mail: { settings: ON, run: fakeRun },
			...over,
		});
	}
	const router = (over: Partial<RouterDeps> = {}) => createRouter(deps(over));

	async function submission(companyName = "Acme", companyId?: number) {
		return createSubmission(
			db,
			{ title: "Platform engineer", companyName, companyId, setBy: "user" },
			clock,
		);
	}

	/** A company record with people who have an address. */
	async function acmeWithPeople() {
		const made = await createCompany(db, { name: "Acme" }, clock);
		const companyId = "company" in made ? made.company.id : -1;
		await addPerson(
			db,
			companyId,
			{ name: "Sam", email: "sam@acme.test" },
			clock,
		);
		await addPerson(
			db,
			companyId,
			{ name: "Kim", email: "kim@acme.test" },
			clock,
		);
		await addPerson(db, companyId, { name: "No address" }, clock);
		return companyId;
	}

	const gwsVerbs = () => calls.map((c) => c.slice(0, 4).join(" "));

	describe("the switches", () => {
		test("with mail off every mail operation answers PRECONDITION_FAILED and nothing calls gws", async () => {
			const id = await submission();
			const r = router({
				mail: { settings: { ...ON, mailEnabled: false }, run: fakeRun },
			});
			const attempts = [
				() => call(r.mail.search, { id, limit: 10 }, cli),
				() => call(r.mail.link, { id, gmailThreadId: "t1" }, cli),
				() => call(r.mail.unlink, { id, threadId: 1 }, cli),
				() => call(r.mail.listThreads, { id }, cli),
				() => call(r.mail.readThread, { id, threadId: 1 }, cli),
				() => call(r.mail.setDraft, { id }, cli),
				() => call(r.mail.listDrafts, { id }, cli),
				() => call(r.mail.deleteDraft, { id, draftId: 1 }, cli),
				() => call(r.mail.send, { id, draftId: 1 }, page),
			];
			for (const attempt of attempts) {
				const error = await failure(attempt());
				expect(error.code).toBe("PRECONDITION_FAILED");
				expect(error.message).toContain("mail is turned off");
			}
			expect(calls).toEqual([]);
		});

		test("without a mail dependency both features are off", async () => {
			const id = await submission();
			const r = createRouter(testDeps(pong, { db, now: () => clock }));
			expect((await failure(call(r.mail.listThreads, { id }, cli))).code).toBe(
				"PRECONDITION_FAILED",
			);
			expect(
				(await failure(call(r.calendar.upcoming, { days: 30 }, cli))).message,
			).toContain("calendar is turned off");
		});

		test("the calendar switch is separate from the mail switch", async () => {
			const id = await submission();
			const mailOnly = router({
				mail: { settings: { ...ON, calendarEnabled: false }, run: fakeRun },
			});
			expect(await call(mailOnly.mail.listThreads, { id }, cli)).toEqual({
				threads: [],
			});
			expect(
				(await failure(call(mailOnly.calendar.upcoming, { days: 30 }, cli)))
					.code,
			).toBe("PRECONDITION_FAILED");
			const calendarOnly = router({
				mail: { settings: { ...ON, mailEnabled: false }, run: fakeRun },
			});
			expect(
				await call(calendarOnly.calendar.upcoming, { days: 30 }, cli),
			).toEqual({ events: [] });
		});
	});

	describe("search", () => {
		test("builds the query from the company name and the people's addresses, over 180 days", async () => {
			const companyId = await acmeWithPeople();
			const id = await submission("Acme", companyId);
			const result = await call(router().mail.search, { id, limit: 10 }, page);
			expect(result.query).toBe(
				'("Acme" OR sam@acme.test OR kim@acme.test) newer_than:180d',
			);
			const list = calls[0] as string[];
			expect(JSON.parse(list[list.indexOf("--params") + 1] as string)).toEqual({
				userId: "me",
				q: result.query,
				maxResults: 10,
			});
		});

		test("uses the name alone when no person has an address, and strips quotes from it", async () => {
			const id = await submission('Acme "Robotics"');
			const result = await call(router().mail.search, { id, limit: 5 }, page);
			expect(result.query).toBe('"Acme Robotics" newer_than:180d');
		});

		test("returns the threads, newest first as Gmail lists them, and marks the linked ones", async () => {
			const id = await submission();
			const r = router();
			await call(r.mail.link, { id, gmailThreadId: "t1" }, cli);
			const result = await call(r.mail.search, { id, limit: 10 }, cli);
			expect(result.threads).toEqual([
				{
					gmailThreadId: "t1",
					subject: "Platform engineer at Acme",
					from: "alex@example.com",
					to: "sam@acme.test",
					lastMessageAt: new Date(1795400000000).toISOString(),
					snippet: "snippet m2",
					messageCount: 2,
					participants: ["sam@acme.test", "alex@example.com", "kim@acme.test"],
					linked: true,
				},
				{
					gmailThreadId: "t2",
					subject: "Your Acme newsletter",
					from: "news@acme.test",
					to: "alex@example.com",
					lastMessageAt: new Date(1795300000000).toISOString(),
					snippet: "snippet m3",
					messageCount: 1,
					participants: ["news@acme.test", "alex@example.com"],
					linked: false,
				},
			]);
		});

		test("an AI caller cannot search at all, with or without a query: refused as attended only before gws is called", async () => {
			const id = await submission();
			for (const who of [mcp, chat, agent, as("schedule")]) {
				for (const input of [
					{ id, limit: 10 },
					{ id, limit: 10, query: "from:boss" },
				]) {
					const error = await failure(call(router().mail.search, input, who));
					expect(error.code).toBe("FORBIDDEN");
					expect(error.data).toMatchObject({ reason: "attended_only" });
				}
			}
			expect(calls).toEqual([]);
		});

		test("a custom query is allowed from the page and the CLI", async () => {
			const id = await submission();
			for (const who of [page, cli]) {
				const result = await call(
					router().mail.search,
					{ id, limit: 10, query: "from:boss" },
					who,
				);
				expect(result.query).toBe("from:boss");
			}
			expect(JSON.parse((calls[0] as string[])[5] as string).q).toBe(
				"from:boss",
			);
		});

		test("a missing submission is NOT_FOUND and a gws failure is BAD_GATEWAY with its message", async () => {
			expect(
				(await failure(call(router().mail.search, { id: 99, limit: 10 }, cli)))
					.code,
			).toBe("NOT_FOUND");
			const id = await submission();
			failWith = new GwsError("Caller does not have required permission", 1);
			const error = await failure(
				call(router().mail.search, { id, limit: 10 }, cli),
			);
			expect(error.code).toBe("BAD_GATEWAY");
			expect(error.message).toContain(
				"Caller does not have required permission",
			);
		});

		test("only reads: no call but list and get", async () => {
			const id = await submission();
			await call(router().mail.search, { id, limit: 10 }, page);
			expect([...new Set(gwsVerbs())]).toEqual([
				"gmail users threads list",
				"gmail users threads get",
			]);
		});
	});

	describe("links", () => {
		test("link records who linked, once; list shows it; unlink removes it", async () => {
			const id = await submission();
			const r = router();
			const first = await call(r.mail.link, { id, gmailThreadId: "t1" }, cli);
			expect(first).toMatchObject({
				submissionId: id,
				gmailThreadId: "t1",
				subject: "Platform engineer at Acme",
				participants: ["sam@acme.test", "alex@example.com", "kim@acme.test"],
				lastMessageAt: new Date(1795400000000).toISOString(),
				snippet: "snippet m2",
				linkedBy: "user",
				createdAt: clock.toISOString(),
			});
			// Linking again returns the first link.
			expect(
				await call(r.mail.link, { id, gmailThreadId: "t1" }, page),
			).toEqual(first);
			const byUser = await call(r.mail.link, { id, gmailThreadId: "t2" }, page);
			expect(byUser.linkedBy).toBe("user");
			expect(
				(await call(r.mail.listThreads, { id }, cli)).threads.map((t) => [
					t.gmailThreadId,
					t.linkedBy,
				]),
			).toEqual([
				["t1", "user"],
				["t2", "user"],
			]);
			expect(
				await call(r.mail.unlink, { id, threadId: first.id }, mcp),
			).toEqual({});
			expect(
				(await call(r.mail.listThreads, { id }, cli)).threads.map(
					(t) => t.gmailThreadId,
				),
			).toEqual(["t2"]);
			expect(
				(await failure(call(r.mail.unlink, { id, threadId: first.id }, cli)))
					.code,
			).toBe("NOT_FOUND");
		});

		test("an AI caller cannot link a thread; a rejected link calls no gws", async () => {
			const id = await submission();
			for (const who of [mcp, chat, agent, as("schedule")]) {
				const error = await failure(
					call(router().mail.link, { id, gmailThreadId: "t1" }, who),
				);
				expect(error.code).toBe("FORBIDDEN");
				expect(error.data).toMatchObject({ reason: "attended_only" });
			}
			expect(calls).toEqual([]);
			expect(
				(await call(router().mail.listThreads, { id }, mcp)).threads,
			).toEqual([]);
		});

		test("a Gmail thread that does not exist is not linked", async () => {
			const id = await submission();
			const error = await failure(
				call(router().mail.link, { id, gmailThreadId: "nope" }, cli),
			);
			expect(error.code).toBe("BAD_GATEWAY");
			expect(
				(await call(router().mail.listThreads, { id }, cli)).threads,
			).toEqual([]);
		});
	});

	describe("reading", () => {
		test("reads the messages of a linked thread by the link's ID and refreshes the row", async () => {
			const id = await submission();
			const r = router();
			const link = await call(r.mail.link, { id, gmailThreadId: "t1" }, page);
			// The thread grew after it was linked.
			MAILBOX.t1 = {
				id: "t1",
				messages: [
					...(MAILBOX.t1 as { messages: unknown[] }).messages,
					gmailMessage(
						"m9",
						{
							Subject: "Re: Platform engineer at Acme",
							From: "lee@acme.test",
							To: "alex@example.com",
						},
						"One more thing",
						"1795500000000",
					),
				],
			};
			try {
				const read = await call(
					r.mail.readThread,
					{ id, threadId: link.id },
					mcp,
				);
				expect(read.subject).toBe("Platform engineer at Acme");
				expect(read.messages.map((m) => [m.id, m.text])).toEqual([
					["m1", "hello"],
					["m2", "Thursday works"],
					["m9", "One more thing"],
				]);
				expect(read.messages[1]).toMatchObject({
					from: "alex@example.com",
					to: "sam@acme.test",
					cc: "kim@acme.test",
					attachments: [],
				});
				const [row] = (await call(r.mail.listThreads, { id }, cli)).threads;
				expect(row).toMatchObject({
					id: link.id,
					snippet: "snippet m9",
					lastMessageAt: new Date(1795500000000).toISOString(),
					linkedBy: "user",
				});
				expect(row?.participants).toContain("lee@acme.test");
			} finally {
				MAILBOX.t1 = {
					id: "t1",
					messages: (MAILBOX.t1 as { messages: unknown[] }).messages.slice(
						0,
						2,
					),
				};
			}
		});

		test("takes a link's ID: a Gmail thread ID, an unlinked thread or another submission's link is NOT_FOUND and gws is not called", async () => {
			const a = await submission();
			const b = await submission("Bravo");
			const r = router();
			const link = await call(r.mail.link, { id: a, gmailThreadId: "t1" }, cli);
			calls = [];
			for (const attempt of [
				() => call(r.mail.readThread, { id: a, threadId: 99 }, mcp),
				() => call(r.mail.readThread, { id: b, threadId: link.id }, mcp),
			]) {
				expect((await failure(attempt())).code).toBe("NOT_FOUND");
			}
			expect(calls).toEqual([]);
		});
	});

	describe("drafts", () => {
		test("an AI makes a draft marked ai, the user's edit makes it theirs, and the thread must be linked to the submission", async () => {
			const id = await submission();
			const other = await submission("Bravo");
			const r = router();
			const link = await call(r.mail.link, { id, gmailThreadId: "t1" }, cli);
			const otherLink = await call(
				r.mail.link,
				{ id: other, gmailThreadId: "t2" },
				cli,
			);
			const draft = await call(
				r.mail.setDraft,
				{
					id,
					threadId: link.id,
					to: ["sam@acme.test"],
					subject: "Re: Platform engineer at Acme",
					body: "Thursday works for me.",
				},
				mcp,
			);
			expect(draft).toMatchObject({
				submissionId: id,
				threadId: link.id,
				to: ["sam@acme.test"],
				cc: [],
				origin: "ai",
				status: "draft",
				gmailMessageId: null,
				sentAt: null,
			});

			clock = new Date("2026-11-22T13:00:00Z");
			const edited = await call(
				r.mail.setDraft,
				{ id, draftId: draft.id, body: "Thursday at 3 works." },
				page,
			);
			expect(edited).toMatchObject({
				body: "Thursday at 3 works.",
				origin: "user",
				updatedAt: clock.toISOString(),
			});
			expect((await call(r.mail.listDrafts, { id }, cli)).drafts).toHaveLength(
				1,
			);

			expect(
				(
					await failure(
						call(r.mail.setDraft, { id, threadId: otherLink.id }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						call(r.mail.setDraft, { id, to: ["Sam <sam@acme.test>"] }, cli),
					)
				).code,
			).toBe("BAD_REQUEST");
			expect((await failure(call(r.mail.setDraft, { id: 99 }, cli))).code).toBe(
				"NOT_FOUND",
			);
			expect(
				(
					await failure(
						call(r.mail.setDraft, { id, draftId: 99, body: "x" }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("S40: an AI cannot change a draft the user wrote unless it passes overwrite, and then it is the AI's", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{ id, to: ["sam@acme.test"], subject: "Hello", body: "Mine" },
				page,
			);
			expect(draft.origin).toBe("user");
			for (const who of [mcp, chat, agent]) {
				const error = await failure(
					call(r.mail.setDraft, { id, draftId: draft.id, body: "Theirs" }, who),
				);
				expect(error.code).toBe("CONFLICT");
				expect(error.data).toMatchObject({ reason: "user_draft" });
			}
			// Nothing differs: not a change, so not refused.
			expect(
				await call(
					r.mail.setDraft,
					{ id, draftId: draft.id, body: "Mine", to: ["sam@acme.test"] },
					mcp,
				),
			).toEqual(draft);
			const { drafts } = await call(r.mail.listDrafts, { id }, cli);
			expect(drafts.map((d) => d.body)).toEqual(["Mine"]);

			const overwritten = await call(
				r.mail.setDraft,
				{ id, draftId: draft.id, body: "Theirs", overwrite: true },
				mcp,
			);
			expect(overwritten).toMatchObject({ body: "Theirs", origin: "ai" });
			// An AI's own draft needs no overwrite.
			expect(
				await call(
					r.mail.setDraft,
					{ id, draftId: draft.id, body: "More" },
					chat,
				),
			).toMatchObject({ body: "More", origin: "ai" });
		});

		test("delete removes a draft that was not sent: an AI's own from MCP, any from the CLI", async () => {
			const id = await submission();
			const r = router();
			const own = await call(r.mail.setDraft, { id, body: "x" }, mcp);
			expect(
				await call(r.mail.deleteDraft, { id, draftId: own.id }, mcp),
			).toEqual({});
			const mine = await call(r.mail.setDraft, { id, body: "y" }, cli);
			expect(
				await call(r.mail.deleteDraft, { id, draftId: mine.id }, cli),
			).toEqual({});
			expect(
				(await failure(call(r.mail.deleteDraft, { id, draftId: mine.id }, cli)))
					.code,
			).toBe("NOT_FOUND");
		});

		test("S40: an AI cannot delete a draft the user wrote; the draft stays, and the user can delete it", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(r.mail.setDraft, { id, body: "Mine" }, page);
			expect(draft.origin).toBe("user");
			for (const who of [mcp, chat, agent]) {
				const error = await failure(
					call(r.mail.deleteDraft, { id, draftId: draft.id }, who),
				);
				expect(error.code).toBe("CONFLICT");
				expect(error.data).toMatchObject({ reason: "user_draft" });
			}
			expect((await call(r.mail.listDrafts, { id }, cli)).drafts).toHaveLength(
				1,
			);
			expect(
				await call(r.mail.deleteDraft, { id, draftId: draft.id }, page),
			).toEqual({});
			expect((await call(r.mail.listDrafts, { id }, cli)).drafts).toEqual([]);
		});
	});

	describe("send", () => {
		test("is refused from MCP, the chat and an agent, hidden as a tool (with search and link), and sends nothing", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{ id, to: ["sam@acme.test"], subject: "Hi", body: "Text" },
				mcp,
			);
			for (const who of [mcp, chat, agent]) {
				const error = await failure(
					call(r.mail.send, { id, draftId: draft.id }, who),
				);
				expect(error.code).toBe("FORBIDDEN");
				expect(error.data).toMatchObject({ reason: "attended_only" });
			}
			expect(gwsVerbs().filter((v) => v.includes("send"))).toEqual([]);

			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			// The worker's agents call over HTTP with the header `agent`: refused too.
			const viaHttp = await app.fetch(
				new Request(`${BASE}/api/submissions/${id}/drafts/${draft.id}/send`, {
					method: "POST",
					headers: {
						host: "localhost:4400",
						"content-type": "application/json",
						"x-exporter-started-by": "agent",
					},
					body: "{}",
				}),
			);
			expect(viaHttp.status).toBe(403);
			expect(gwsVerbs().filter((v) => v.includes("send"))).toEqual([]);
			const client = new Client({ name: "mail-test", version: "0.0.0" });
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (input, init) => {
						const request = new Request(String(input), init);
						request.headers.set("host", "localhost:4400");
						return app.fetch(request);
					},
				}),
			);
			try {
				const names = (await client.listTools()).tools.map((t) => t.name);
				for (const name of [
					"mail_unlink",
					"mail_listThreads",
					"mail_readThread",
					"mail_setDraft",
					"mail_listDrafts",
					"mail_deleteDraft",
					"calendar_upcoming",
					"submissions_pipeline",
				]) {
					expect(names, name).toContain(name);
				}
				// An AI neither searches the mailbox nor links threads: it reads what the user linked.
				for (const hidden of ["mail_send", "mail_search", "mail_link"]) {
					expect(names, hidden).not.toContain(hidden);
				}
			} finally {
				await client.close();
			}
		});

		test("from the page sends a new conversation, records it and links the new thread", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{
					id,
					to: ["sam@acme.test"],
					cc: ["kim@acme.test"],
					subject: "Thank you",
					body: "Thank you for the call.",
				},
				mcp,
			);
			clock = new Date("2026-11-22T14:00:00Z");
			const sent = await call(r.mail.send, { id, draftId: draft.id }, page);
			expect(sent).toMatchObject({
				status: "sent",
				gmailMessageId: "sent-1",
				sentAt: clock.toISOString(),
				origin: "ai",
			});
			const [link] = (await call(r.mail.listThreads, { id }, cli)).threads;
			expect(link).toMatchObject({
				gmailThreadId: "t-new",
				subject: "Thank you",
				linkedBy: "user",
			});
			expect(sent.threadId).toBe(link?.id as number);
			const sendCall = calls.find((c) => c.includes("send")) as string[];
			const body = JSON.parse(
				sendCall[sendCall.indexOf("--json") + 1] as string,
			);
			expect(body.threadId).toBeUndefined();
			const raw = Buffer.from(body.raw, "base64url").toString("utf8");
			expect(raw).toContain("To: sam@acme.test");
			expect(raw).toContain("Cc: kim@acme.test");
			expect(raw).toContain("Subject: Thank you");
		});

		test("replies in the draft's linked thread", async () => {
			const id = await submission();
			const r = router();
			const link = await call(r.mail.link, { id, gmailThreadId: "t1" }, cli);
			const draft = await call(
				r.mail.setDraft,
				{
					id,
					threadId: link.id,
					to: ["sam@acme.test"],
					subject: "Re: Platform engineer at Acme",
					body: "Thursday works.",
				},
				cli,
			);
			await call(r.mail.send, { id, draftId: draft.id }, cli);
			const sendCall = calls.find((c) => c.includes("send")) as string[];
			const body = JSON.parse(
				sendCall[sendCall.indexOf("--json") + 1] as string,
			);
			expect(body.threadId).toBe("t1");
			expect(Buffer.from(body.raw, "base64url").toString("utf8")).toContain(
				"In-Reply-To: <two@example.com>",
			);
			expect(
				(await call(r.mail.listThreads, { id }, cli)).threads,
			).toHaveLength(1);
		});

		test("a failed send returns the error and leaves the draft a draft", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{ id, to: ["sam@acme.test"], subject: "Hi", body: "Text" },
				cli,
			);
			failWith = new GwsError("Insufficient Permission", 1);
			const error = await failure(
				call(r.mail.send, { id, draftId: draft.id }, page),
			);
			expect(error.code).toBe("BAD_GATEWAY");
			expect(error.message).toContain("Insufficient Permission");
			failWith = undefined;
			const [still] = (await call(r.mail.listDrafts, { id }, cli)).drafts;
			expect(still).toMatchObject({ status: "draft", gmailMessageId: null });
			expect((await call(r.mail.listThreads, { id }, cli)).threads).toEqual([]);
		});

		test("a send that timed out leaves the draft sending: it cannot be sent again, changed or deleted until the user settles it", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{ id, to: ["sam@acme.test"], subject: "Hi", body: "Text" },
				cli,
			);
			failWith = new GwsError("gws did not answer within 30000 ms", null, true);
			const error = await failure(
				call(r.mail.send, { id, draftId: draft.id }, page),
			);
			expect(error.code).toBe("CONFLICT");
			expect(error.message).toContain("check Gmail");
			failWith = undefined;
			const [stuck] = (await call(r.mail.listDrafts, { id }, cli)).drafts;
			expect(stuck).toMatchObject({ status: "sending", sentAt: null });
			const sends = () => calls.filter((c) => c.includes("send")).length;
			const before = sends();
			for (const attempt of [
				() => call(r.mail.send, { id, draftId: draft.id }, page),
				() =>
					call(r.mail.setDraft, { id, draftId: draft.id, body: "new" }, cli),
				() => call(r.mail.deleteDraft, { id, draftId: draft.id }, cli),
			]) {
				expect((await failure(attempt())).code).toBe("CONFLICT");
			}
			expect(sends()).toBe(before);
		});

		test("resolveDraft settles a sending draft as sent or as draft, for the page and the CLI only", async () => {
			const id = await submission();
			const r = router();
			const make = async () => {
				const draft = await call(
					r.mail.setDraft,
					{ id, to: ["sam@acme.test"], subject: "Hi", body: "Text" },
					cli,
				);
				failWith = new GwsError("gws did not answer", null, true);
				await failure(call(r.mail.send, { id, draftId: draft.id }, page));
				failWith = undefined;
				return draft;
			};
			const one = await make();
			for (const who of [mcp, chat, agent, as("schedule")]) {
				const error = await failure(
					call(
						r.mail.resolveDraft,
						{ id, draftId: one.id, outcome: "draft" },
						who,
					),
				);
				expect(error.code).toBe("FORBIDDEN");
				expect(error.data).toMatchObject({ reason: "attended_only" });
			}
			clock = new Date("2026-11-22T15:00:00Z");
			expect(
				await call(
					r.mail.resolveDraft,
					{ id, draftId: one.id, outcome: "sent" },
					page,
				),
			).toMatchObject({
				status: "sent",
				gmailMessageId: null,
				sentAt: clock.toISOString(),
			});
			// Settled once: a sent draft is not settled again.
			expect(
				(
					await failure(
						call(
							r.mail.resolveDraft,
							{ id, draftId: one.id, outcome: "draft" },
							cli,
						),
					)
				).code,
			).toBe("CONFLICT");
			const two = await make();
			expect(
				await call(
					r.mail.resolveDraft,
					{ id, draftId: two.id, outcome: "draft" },
					cli,
				),
			).toMatchObject({ status: "draft", sentAt: null });
			// A plain draft has nothing to settle, a missing one is NOT_FOUND.
			expect(
				(
					await failure(
						call(
							r.mail.resolveDraft,
							{ id, draftId: two.id, outcome: "sent" },
							cli,
						),
					)
				).code,
			).toBe("CONFLICT");
			expect(
				(
					await failure(
						call(
							r.mail.resolveDraft,
							{ id, draftId: 999, outcome: "sent" },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			// And it can be sent again once it is a draft.
			expect(
				await call(r.mail.send, { id, draftId: two.id }, page),
			).toMatchObject({ status: "sent", gmailMessageId: "sent-1" });
		});

		test("a draft with no recipient is BAD_REQUEST and sends nothing", async () => {
			const id = await submission();
			const draft = await call(router().mail.setDraft, { id, body: "x" }, cli);
			const error = await failure(
				call(router().mail.send, { id, draftId: draft.id }, page),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(gwsVerbs().filter((v) => v.includes("send"))).toEqual([]);
		});

		test("a sent draft cannot be changed, deleted or sent again", async () => {
			const id = await submission();
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{ id, to: ["sam@acme.test"], subject: "Hi", body: "Text" },
				cli,
			);
			await call(r.mail.send, { id, draftId: draft.id }, page);
			const sends = () => calls.filter((c) => c.includes("send")).length;
			expect(sends()).toBe(1);
			for (const attempt of [
				() => call(r.mail.send, { id, draftId: draft.id }, page),
				() =>
					call(r.mail.setDraft, { id, draftId: draft.id, body: "new" }, cli),
				() =>
					call(
						r.mail.setDraft,
						{ id, draftId: draft.id, body: "new", overwrite: true },
						mcp,
					),
				() => call(r.mail.deleteDraft, { id, draftId: draft.id }, cli),
			]) {
				expect((await failure(attempt())).code).toBe("CONFLICT");
			}
			expect(sends()).toBe(1);
		});

		test("a missing draft, or another submission's draft, is NOT_FOUND", async () => {
			const a = await submission();
			const b = await submission("Bravo");
			const r = router();
			const draft = await call(
				r.mail.setDraft,
				{ id: a, to: ["sam@acme.test"], body: "x" },
				cli,
			);
			for (const attempt of [
				() => call(r.mail.send, { id: a, draftId: 99 }, page),
				() => call(r.mail.send, { id: b, draftId: draft.id }, page),
			]) {
				expect((await failure(attempt())).code).toBe("NOT_FOUND");
			}
		});
	});

	describe("calendar.upcoming", () => {
		test("lists the window and keeps the events that belong to a submission in play", async () => {
			const companyId = await acmeWithPeople();
			const acme = await submission("Acme, Inc.", companyId);
			const bravo = await submission("Bravo Labs");
			const gone = await submission("Gone Corp");
			const rejected = router();
			await call(
				rejected.submissions.addStage,
				{ id: gone, stage: "rejected" },
				cli,
			);
			events = [
				{
					id: "e1",
					summary: "Interview with Acme",
					start: { dateTime: "2026-11-25T14:00:00-03:00" },
					end: { dateTime: "2026-11-25T15:00:00-03:00" },
					hangoutLink: "https://meet.example/abc",
				},
				{
					id: "e2",
					summary: "Intro call",
					attendees: [{ email: "Kim@Acme.test" }],
					start: { dateTime: "2026-11-26T10:00:00-03:00" },
					end: { dateTime: "2026-11-26T10:30:00-03:00" },
				},
				{
					id: "e3",
					summary: "Sync",
					location: "Bravo Labs office",
					start: { date: "2026-11-27" },
					end: { date: "2026-11-28" },
				},
				{
					id: "e4",
					summary: "Call with someone at bravolabs",
					attendees: [{ email: "x@bravolabs.test" }],
					start: { dateTime: "2026-11-28T10:00:00-03:00" },
					end: { dateTime: "2026-11-28T11:00:00-03:00" },
				},
				{
					id: "e5",
					summary: "Dentist",
					start: { dateTime: "2026-11-29T10:00:00-03:00" },
					end: { dateTime: "2026-11-29T11:00:00-03:00" },
				},
				{
					id: "e6",
					summary: "Gone Corp final round",
					start: { dateTime: "2026-11-30T10:00:00-03:00" },
					end: { dateTime: "2026-11-30T11:00:00-03:00" },
				},
			];
			const result = await call(router().calendar.upcoming, { days: 14 }, mcp);
			expect(
				result.events.map((e) => [e.id, e.submissionId, e.company]),
			).toEqual([
				["e1", acme, "Acme, Inc."],
				["e2", acme, "Acme, Inc."],
				["e3", bravo, "Bravo Labs"],
				["e4", bravo, "Bravo Labs"],
			]);
			expect(result.events[0]).toMatchObject({
				title: "Interview with Acme",
				submissionTitle: "Platform engineer",
				link: "https://meet.example/abc",
				attendees: [],
			});
			const list = calls[0] as string[];
			expect(
				JSON.parse(list[list.indexOf("--params") + 1] as string),
			).toMatchObject({
				timeMin: "2026-11-22T12:00:00.000Z",
				timeMax: "2026-12-06T12:00:00.000Z",
			});
		});

		test("matches a company name on word boundaries, in any case, and never a name shorter than 3 characters", async () => {
			const box = await submission("Box");
			const meta = await submission("Meta Platforms, Inc.");
			await submission("AB");
			await submission("Café Élan");
			const when = (id: string, summary: string, extra = {}) => ({
				id,
				summary,
				start: { dateTime: "2026-11-25T14:00:00-03:00" },
				end: { dateTime: "2026-11-25T15:00:00-03:00" },
				...extra,
			});
			events = [
				when("n1", "Inbox review"),
				when("n2", "Metadata sync"),
				when("n3", "Sandbox and boxing"),
				when("n4", "Call with ab about the role"),
				when("n5", "Dentist", { location: "Meta-plat forms" }),
				when("p1", "Planning with BOX"),
				when("p2", "Intro to meta platforms", {
					attendees: [{ email: "someone@example.test" }],
				}),
				when("p3", "Dinner at cafe elan"),
			];
			const result = await call(router().calendar.upcoming, { days: 14 }, cli);
			expect(result.events.map((e) => e.id)).toEqual(["p1", "p2", "p3"]);
			expect(result.events[0]?.submissionId).toBe(box);
			expect(result.events[1]?.submissionId).toBe(meta);
		});

		test("is empty with no submissions or no events, and a gws failure is BAD_GATEWAY", async () => {
			expect(await call(router().calendar.upcoming, { days: 30 }, cli)).toEqual(
				{ events: [] },
			);
			failWith = new GwsError("auth expired", 2);
			expect(
				(await failure(call(router().calendar.upcoming, { days: 30 }, cli)))
					.code,
			).toBe("BAD_GATEWAY");
		});
	});
});
