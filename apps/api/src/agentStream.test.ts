// The page's chat stream (agentStream.ts) against a real Postgres named by
// TEST_DATABASE_URL: events after a cursor, the chat filter, Last-Event-ID,
// the ping and the refusals. Rows are written with the store's functions, as
// the worker and the substrate host write them. Without the variable it is
// skipped.

import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import {
	createChatIfRoom,
	currentSeq,
	listMessages,
	type NewChat,
	startTurn,
	upsertParts,
} from "@exporter/agents";
import type { AgentChatEvent } from "@exporter/contract";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type App, createApp } from "./app.ts";
import { allowedHosts } from "./origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "./test-db.ts";
import { testDeps } from "./test-deps.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"agentStream.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://127.0.0.1:4400";
const now = new Date("2026-12-14T12:00:00Z");
const blank: NewChat = {
	title: "Blank",
	agent: null,
	harness: "claude-code",
	model: "default",
	shell: true,
	maxTurnMinutes: 30,
	startedBy: "page",
};

type Received = {
	id: number | null;
	event: AgentChatEvent | null;
	comment: string | null;
};

/** An open stream: its events as they come. */
class Stream {
	private buffer = "";
	private readonly decoder = new TextDecoder();
	readonly received: Received[] = [];
	readonly response: Response;
	private readonly reader: {
		read(): Promise<{ done: boolean; value?: Uint8Array }>;
		cancel(): Promise<void>;
	};
	constructor(response: Response) {
		if (response.body === null) throw new Error("no body");
		this.response = response;
		this.reader = response.body.getReader();
	}

	/** Reads until `done` holds for what was received, or fails after `ms`. */
	async until(done: (received: Received[]) => boolean, ms = 5000) {
		const deadline = Date.now() + ms;
		while (!done(this.received)) {
			const left = deadline - Date.now();
			if (left <= 0) {
				throw new Error(
					`stream: timed out; got ${JSON.stringify(this.received)}`,
				);
			}
			const chunk = await Promise.race([
				this.reader.read(),
				Bun.sleep(left).then(() => null),
			]);
			if (chunk === null) continue;
			if (chunk.done) throw new Error("stream: ended");
			this.buffer += this.decoder.decode(chunk.value, { stream: true });
			let end = this.buffer.indexOf("\n\n");
			while (end >= 0) {
				this.parse(this.buffer.slice(0, end));
				this.buffer = this.buffer.slice(end + 2);
				end = this.buffer.indexOf("\n\n");
			}
		}
		return this.received;
	}

	events(): AgentChatEvent[] {
		return this.received.flatMap((r) => (r.event === null ? [] : [r.event]));
	}

	private parse(block: string) {
		let id: number | null = null;
		let data = "";
		let comment: string | null = null;
		for (const line of block.split("\n")) {
			if (line.startsWith("id: ")) id = Number(line.slice(4));
			else if (line.startsWith("data: ")) data += line.slice(6);
			else if (line.startsWith(":")) comment = line.slice(1).trim();
		}
		this.received.push({
			id,
			event: data === "" ? null : (JSON.parse(data) as AgentChatEvent),
			comment,
		});
	}

	async close() {
		await this.reader.cancel();
	}
}

describe.skipIf(!TEST_DATABASE_URL)("the agents stream (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let app: App;
	const open: Stream[] = [];

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_stream_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
		app = createApp({
			...testDeps(async () => ({ reply: "pong", worker: "test" }), { db }),
			allowedHosts: allowedHosts(4400),
			agentStream: { pollMs: 20, pingMs: 150, settleMs: 60 },
		});
	});

	afterEach(async () => {
		for (const stream of open.splice(0)) await stream.close();
		await app.close();
	});

	async function connect(query: string, headers: Record<string, string> = {}) {
		const response = await app.fetch(
			new Request(`${BASE}/agents/stream${query}`, {
				headers: { host: "127.0.0.1:4400", ...headers },
			}),
		);
		const stream = new Stream(response);
		open.push(stream);
		return stream;
	}

	async function chatWithMessage(text: string) {
		const created = await createChatIfRoom(db, { ...blank, text }, now, 3);
		if (!created.ok) throw new Error("no room");
		const [message] = await listMessages(db, created.chat.id);
		if (message === undefined) throw new Error("no message");
		return { chat: created.chat, message };
	}

	test("sends the rows written after the cursor: the chat, its message and its parts, each with an id", async () => {
		const { chat, message } = await chatWithMessage("hello");
		const cursor = await currentSeq(db);
		const stream = await connect(`?chat=${chat.id}&after=${cursor}`);
		expect(stream.response.status).toBe(200);
		expect(stream.response.headers.get("content-type")).toStartWith(
			"text/event-stream",
		);
		await startTurn(db, message.id, 1, now);
		await upsertParts(db, message.id, 1, [
			{ position: 0, kind: "text", input: "Hel" },
		]);
		await stream.until((r) => r.some((x) => x.event?.kind === "part"));
		await upsertParts(db, message.id, 1, [
			{ position: 0, kind: "text", input: "Hello there" },
		]);
		await stream.until(
			(r) =>
				r.filter(
					(x) =>
						x.event?.kind === "part" && x.event.part.input === "Hello there",
				).length === 1,
		);
		const events = stream.events();
		// Nothing from before the cursor: the chat comes once, as working.
		const chats = events.flatMap((e) => (e.kind === "chat" ? [e.chat] : []));
		expect(chats.map((c) => [c.id, c.state, c.queued])).toEqual([
			[chat.id, "working", 0],
		]);
		const messages = events.flatMap((e) =>
			e.kind === "message" ? [e.message] : [],
		);
		expect(messages.map((m) => [m.id, m.state, m.attempts])).toEqual([
			[message.id, "running", 1],
		]);
		expect(
			events.flatMap((e) =>
				e.kind === "part" ? [[e.chatId, e.messageId, e.part.input]] : [],
			),
		).toEqual([
			[chat.id, message.id, "Hel"],
			[chat.id, message.id, "Hello there"],
		]);
		for (const each of stream.received.filter((r) => r.event !== null)) {
			expect(each.id).toBeGreaterThanOrEqual(cursor);
		}
	});

	test("sends other chats' rows but not their messages and parts", async () => {
		const open = await chatWithMessage("mine");
		const other = await chatWithMessage("other");
		const cursor = await currentSeq(db);
		const stream = await connect(`?chat=${open.chat.id}&after=${cursor}`);
		await startTurn(db, other.message.id, 1, now);
		await upsertParts(db, other.message.id, 1, [
			{ position: 0, kind: "text", input: "not for you" },
		]);
		await stream.until((r) =>
			r.some(
				(x) => x.event?.kind === "chat" && x.event.chat.id === other.chat.id,
			),
		);
		// Give the poller a few more rounds to send anything it would.
		await Bun.sleep(150);
		expect(stream.events().filter((e) => e.kind !== "chat")).toEqual([]);
		// Without a chat, only chat rows.
		const list = await connect(`?after=${cursor}`);
		await list.until((r) => r.some((x) => x.event?.kind === "chat"));
		expect(list.events().every((e) => e.kind === "chat")).toBe(true);
	});

	test("resumes from Last-Event-ID, which wins over after", async () => {
		const { chat, message } = await chatWithMessage("hello");
		await startTurn(db, message.id, 1, now);
		const resumeAt = await currentSeq(db);
		await upsertParts(db, message.id, 1, [
			{ position: 0, kind: "text", input: "after the id" },
		]);
		const stream = await connect(`?chat=${chat.id}&after=0`, {
			"last-event-id": String(resumeAt),
		});
		await stream.until((r) => r.some((x) => x.event?.kind === "part"));
		await Bun.sleep(100);
		expect(stream.events().map((e) => e.kind)).toEqual(["part"]);
	});

	test("starts at the feed's end without after, pings, and lets go of a closed client", async () => {
		const { chat, message } = await chatWithMessage("hello");
		const stream = await connect(`?chat=${chat.id}`);
		await stream.until((r) => r.some((x) => x.comment === "ping"), 2000);
		expect(stream.events()).toEqual([]);
		await upsertParts(db, message.id, 1, [
			{ position: 0, kind: "text", input: "new" },
		]);
		await stream.until((r) => r.some((x) => x.event?.kind === "part"));
		await stream.close();
		open.length = 0;
		await Bun.sleep(50);
		expect(
			(
				await app.fetch(
					new Request(`${BASE}/agents/stream?chat=x`, {
						headers: { host: "127.0.0.1:4400" },
					}),
				)
			).status,
		).toBe(400);
	});

	test("refuses another site's page, like every route", async () => {
		const response = await app.fetch(
			new Request(`${BASE}/agents/stream`, {
				headers: {
					host: "127.0.0.1:4400",
					origin: "https://evil.example",
				},
			}),
		);
		expect(response.status).toBe(403);
	});
});
