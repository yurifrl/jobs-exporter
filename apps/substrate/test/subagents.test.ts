// Subagents, offline (slice 7): the `agents_*` tools against a throwaway
// Postgres (TEST_DATABASE_URL). The chats' workflows are played by the test:
// a signal is recorded, and the test moves the child's rows as its workflow
// would (ready, then the message done with a text part). Never the cluster.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	agentChatMessages,
	agentChatParts,
	agentChatRequests,
	agentChatSeq,
	agentChats,
	createChatIfRoom,
	finishMessage,
	getChat,
	listChats,
	listMessages,
	type NewChat,
	notYoursText,
	type StoredChat,
	setChatState,
	stillWorkingText,
	tooDeepText,
	tooManyText,
	upsertParts,
} from "@exporter/agents";
import { contract, operationsByName } from "@exporter/contract";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentToolHandler } from "../src/requests.ts";
import {
	agentTools,
	createSubagentTools,
	type SignalChat,
} from "../src/subagents.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
const quiet = () => {};

describe("the subagent tools a chat lists", () => {
	it("lists none for a chat that may start no agent", () => {
		expect(agentTools({ agents: [], shell: false })).toEqual([]);
	});

	it("lets a file chat without a shell start only its files", () => {
		const tools = agentTools({ agents: ["answer-writer"], shell: false });
		expect(tools.map((t) => t.name)).toEqual([
			"agents_start",
			"agents_send",
			"agents_status",
			"agents_wait",
			"agents_list",
		]);
		const start = tools[0]?.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
			required: string[];
		};
		expect(start.required).toEqual(["task", "agent"]);
		expect(start.properties.agent?.enum).toEqual(["answer-writer"]);
		expect(start.properties.harness).toBeUndefined();
	});

	it("lets a shell chat start blank helpers on either harness", () => {
		const start = agentTools({ agents: [], shell: true })[0]?.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
			required: string[];
		};
		expect(start.required).toEqual(["task"]);
		expect(start.properties.harness?.enum).toEqual(["claude-code", "omp"]);
		expect(start.properties.agent).toBeUndefined();
	});
});

describe.skipIf(!DB_URL)("the agents_* tools (Postgres)", () => {
	const DATABASE = `substrate_subagents_test_${process.pid}`;
	let client: postgres.Sql;
	let db: PostgresJsDatabase;
	let dir: string;
	let signals: { id: number; signal: string }[];
	let tools: AgentToolHandler;
	const admin = () => postgres(DB_URL as string, { max: 1, onnotice: quiet });

	const blank: NewChat = {
		title: "Parent",
		agent: null,
		harness: "claude-code",
		model: "default",
		shell: true,
		maxTurnMinutes: 30,
		startedBy: "page",
	};

	beforeAll(async () => {
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
		await a.unsafe(`create database ${DATABASE}`);
		await a.end();
		client = postgres(DB_URL as string, {
			max: 4,
			onnotice: quiet,
			database: DATABASE,
		});
		db = drizzle(client);
		for (const statement of await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({
				agentChatSeq,
				agentChats,
				agentChatMessages,
				agentChatParts,
				agentChatRequests,
			}),
		)) {
			await db.execute(sql.raw(statement));
		}
		dir = await mkdtemp(path.join(tmpdir(), "subagents-"));
		await writeFile(
			path.join(dir, "answer-writer.yaml"),
			`name: answer-writer
description: Writes an answer
inputs:
  question: { type: text, required: true }
harness: omp
tools: [submissions.get]
instructions: Answer it.
`,
		);
	});

	afterAll(async () => {
		await client?.end({ timeout: 5 });
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
		await a.end();
		await rm(dir, { recursive: true, force: true });
	});

	/** What a child's workflow would do: bring it up, then answer its queue. */
	let answers: Map<number, string>;
	const signalChat: SignalChat = async (chat, signal) => {
		signals.push({ id: chat.id, signal });
		if (signal !== "wake") return;
		const now = new Date();
		const current = await getChat(db, chat.id);
		if (current?.state === "starting") {
			await setChatState(db, chat.id, "ready", now);
		}
		const reply = answers.get(chat.id) ?? "the child's answer";
		if (reply === "never") return;
		for (const message of await listMessages(db, chat.id)) {
			if (message.state !== "queued") continue;
			await upsertParts(db, message.id, 1, [
				{ position: 0, kind: "text", input: reply },
			]);
			await db
				.update(agentChatMessages)
				.set({ attempts: 1 })
				.where(eq(agentChatMessages.id, message.id));
			await finishMessage(db, message.id, { state: "done" }, now);
		}
	};

	beforeEach(async () => {
		await db.execute(
			sql`truncate agent_chats, agent_chat_messages, agent_chat_parts, agent_chat_requests restart identity cascade`,
		);
		signals = [];
		answers = new Map();
		tools = createSubagentTools({
			db,
			signalChat,
			agentsDir: dir,
			operations: operationsByName(contract),
			maxSandboxes: 3,
			pollMs: 10,
			waitMs: 400,
		});
	});

	async function parent(over: Partial<NewChat> = {}): Promise<StoredChat> {
		const created = await createChatIfRoom(
			db,
			{ ...blank, ...over },
			new Date(),
			20,
		);
		if (!created.ok) throw new Error("no room");
		await setChatState(db, created.chat.id, "working", new Date());
		return (await getChat(db, created.chat.id)) as StoredChat;
	}

	const call = (
		chat: StoredChat,
		kind: Parameters<AgentToolHandler>[1],
		args: Record<string, unknown>,
		id: string = crypto.randomUUID(),
	) => tools(chat, kind, { id, tool: kind, arguments: args });

	it("starts a blank helper under its parent, waits for its answer, and finds it again on a repeated request", async () => {
		const top = await parent();
		const request = crypto.randomUUID();
		const answer = await call(
			top,
			"agents_start",
			{ task: "Write /workspace/poem.txt with a poem", harness: "omp" },
			request,
		);
		const [child] = (await listChats(db, {})).filter((c) => c.id !== top.id);
		expect(answer).toEqual({
			ok: true,
			text: `agent ${child?.id} answered:\nthe child's answer`,
		});
		expect(child).toMatchObject({
			parentChatId: top.id,
			rootChatId: top.id,
			level: 2,
			agent: null,
			harness: "omp",
			shell: true,
			startedBy: "agent",
			startedByRequest: request,
		});
		const [message] = await listMessages(db, child?.id as number);
		expect(message).toMatchObject({
			text: "Write /workspace/poem.txt with a poem",
			sentBy: "agent",
			fromChatId: top.id,
			requestId: request,
		});
		// The same request again (a watcher reconnect, a host restart).
		const again = await call(top, "agents_start", { task: "x" }, request);
		expect(again).toEqual(answer);
		expect(await listChats(db, {})).toHaveLength(2);
	});

	it("starts an agent file the chat lists, with its inputs, and refuses others", async () => {
		const top = await parent({
			agent: "boss",
			shell: false,
			agents: ["answer-writer"],
		});
		const noAgent = await call(top, "agents_start", { task: "help" });
		expect(noAgent.ok).toBe(false);
		expect(noAgent.text).toContain("you may not start blank helpers");
		const other = await call(top, "agents_start", {
			task: "help",
			agent: "cv-tailor",
		});
		expect(other.text).toContain('"cv-tailor" is not one of the agents');
		const missing = await call(top, "agents_start", {
			task: "help",
			agent: "answer-writer",
		});
		expect(missing.text).toBe(
			'agent answer-writer: input "question" is required',
		);
		const started = await call(top, "agents_start", {
			task: "Keep it short.",
			agent: "answer-writer",
			inputs: { question: "Why?" },
		});
		expect(started.ok).toBe(true);
		const child = (await listChats(db, {})).find((c) => c.id !== top.id);
		expect(child).toMatchObject({
			agent: "answer-writer",
			harness: "omp",
			shell: false,
			tools: ["submissions.get"],
			instructions: "Answer it.",
		});
		expect((await listMessages(db, child?.id as number))[0]?.text).toBe(
			"question: Why?\n\nKeep it short.",
		);
	});

	it("refuses at level 3, at 10 agents under one top-level chat, and without room", async () => {
		const top = await parent();
		const deep = { ...top, level: 3 };
		expect(await call(deep, "agents_start", { task: "x" })).toEqual({
			ok: false,
			text: tooDeepText(3),
		});
		for (let i = 0; i < 10; i++) {
			await db.insert(agentChats).values({
				title: `child ${i}`,
				harness: "claude-code",
				model: "default",
				shell: true,
				maxTurnMinutes: 30,
				parentChatId: top.id,
				rootChatId: top.id,
				level: 2,
				state: "paused",
				startedBy: "agent",
				workflowId: `w${i}`,
			});
		}
		expect(await call(top, "agents_start", { task: "x" })).toEqual({
			ok: false,
			text: tooManyText(10),
		});
		// No room: three live sandboxes.
		const other = await parent();
		await parent();
		const full = await call(other, "agents_start", { task: "x" });
		expect(full.ok).toBe(false);
		expect(full.text).toContain("SUBSTRATE_MAX_SANDBOXES");
	});

	it("reaches only the agents a chat started and theirs", async () => {
		const top = await parent();
		await call(top, "agents_start", { task: "child" });
		const child = (await listChats(db, {})).find(
			(c) => c.parentChatId === top.id,
		) as StoredChat;
		await call(child, "agents_start", { task: "grandchild" });
		const grandchild = (await listChats(db, {})).find(
			(c) => c.parentChatId === child.id,
		) as StoredChat;
		expect(grandchild.level).toBe(3);
		// The top-level chat reaches its grandchild.
		expect((await call(top, "agents_status", { id: grandchild.id })).ok).toBe(
			true,
		);
		// A child may not reach its parent, nor another conversation's agent.
		expect(
			await call(child, "agents_send", { id: top.id, text: "hi" }),
		).toEqual({ ok: false, text: notYoursText(top.id) });
		const stranger = await parent();
		expect(await call(stranger, "agents_status", { id: child.id })).toEqual({
			ok: false,
			text: notYoursText(child.id),
		});
		expect((await call(stranger, "agents_list", {})).text).toBe(
			"You have not started any agents.",
		);
		const listed = await call(top, "agents_list", {});
		expect(listed.text).toContain(`${child.id}  blank  claude-code`);
		expect(listed.text).toContain(`(started by ${child.id})`);
	});

	it("sends a message once per request, and says when a wait runs out", async () => {
		const top = await parent();
		await call(top, "agents_start", { task: "child" });
		const child = (await listChats(db, {})).find(
			(c) => c.parentChatId === top.id,
		) as StoredChat;
		answers.set(child.id, "second answer");
		const request = crypto.randomUUID();
		const sent = await call(
			top,
			"agents_send",
			{ id: child.id, text: "again" },
			request,
		);
		expect(sent).toEqual({
			ok: true,
			text: `agent ${child.id} answered:\nsecond answer`,
		});
		await call(top, "agents_send", { id: child.id, text: "again" }, request);
		expect(
			(await listMessages(db, child.id)).filter((m) => m.requestId === request),
		).toHaveLength(1);
		answers.set(child.id, "never");
		expect(
			await call(top, "agents_send", { id: child.id, text: "slow" }),
		).toEqual({ ok: true, text: stillWorkingText(child.id) });
		expect(await call(top, "agents_wait", { id: child.id })).toEqual({
			ok: true,
			text: stillWorkingText(child.id),
		});
		const status = await call(top, "agents_status", { id: child.id });
		expect(status.text).toContain("1 message(s) queued");
		expect(status.text).toContain("Its last answer:\nsecond answer");
	});

	it("deletes a child whose sandbox did not come up, and says why", async () => {
		const top = await parent();
		const failing: SignalChat = async (chat, signal) => {
			signals.push({ id: chat.id, signal });
			if (signal === "wake") {
				await setChatState(db, chat.id, "failed", new Date(), {
					error: "no worker has room for the actor",
				});
			}
		};
		const handler = createSubagentTools({
			db,
			signalChat: failing,
			agentsDir: dir,
			operations: operationsByName(contract),
			maxSandboxes: 3,
			pollMs: 10,
			waitMs: 400,
		});
		const answer = await handler(top, "agents_start", {
			id: crypto.randomUUID(),
			tool: "agents_start",
			arguments: { task: "x" },
		});
		expect(answer).toEqual({
			ok: false,
			text: "could not start an agent: no worker has room for the actor",
		});
		const child = (await listChats(db, {})).find((c) => c.id !== top.id);
		expect(child?.desired).toBe("deleted");
		expect(signals.map((s) => s.signal)).toEqual(["wake", "delete"]);
	});
});
