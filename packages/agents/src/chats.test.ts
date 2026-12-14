// The chat store against a real Postgres (TEST_DATABASE_URL, see testdb.ts).

import { describe, expect, it } from "vitest";
import { nextStep } from "./chat-rules.ts";
import {
	changesSince,
	chatFacts,
	countLive,
	createChatIfRoom,
	currentSeq,
	finishMessage,
	getChat,
	listChats,
	listMessages,
	markDeleted,
	markIdle,
	markPaused,
	type NewChat,
	nameTask,
	queueMessage,
	requestDelete,
	requestPause,
	resumeChatIfRoom,
	retryMessage,
	setChatState,
	startTurn,
	upsertParts,
} from "./chats.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";

const nextStepOf = (facts: Awaited<ReturnType<typeof chatFacts>>) =>
	facts === null ? null : nextStep(facts.chat, facts.messages);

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

describe.skipIf(!databaseUrl)("chats (Postgres)", () => {
	const state = useDatabase();

	async function create(over: Partial<NewChat> = {}, limit = 3) {
		const created = await createChatIfRoom(
			state.db,
			{ ...blank, ...over },
			now,
			limit,
		);
		if (!created.ok) throw new Error("no room");
		return created.chat;
	}

	it("creates a chat with its workflow ID, its root and its first message", async () => {
		const chat = await create({ text: "hello" });
		expect(chat).toMatchObject({
			title: "Blank",
			state: "starting",
			desired: "run",
			workflowId: `agent-chat-${chat.id}`,
			rootChatId: chat.id,
			level: 1,
			taskName: null,
		});
		const messages = await listMessages(state.db, chat.id);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({
			position: 1,
			text: "hello",
			sentBy: "page",
			state: "queued",
			attempts: 0,
			parts: [],
		});
		expect(chat.seq).toBeGreaterThan(0);
		expect(await currentSeq(state.db)).toBeGreaterThanOrEqual(chat.seq);
	});

	it("admits at most the limit of live chats, and counts deleted and failed ones out", async () => {
		const a = await create({}, 2);
		await create({}, 2);
		expect(await createChatIfRoom(state.db, blank, now, 2)).toEqual({
			ok: false,
			live: 2,
		});
		await setChatState(state.db, a.id, "failed", now, { error: "x" });
		expect(await countLive(state.db)).toBe(1);
		expect((await createChatIfRoom(state.db, blank, now, 2)).ok).toBe(true);
	});

	it("queues messages in order and refuses a chat being deleted", async () => {
		const chat = await create({ text: "one" });
		const two = await queueMessage(
			state.db,
			chat.id,
			{ text: "two", sentBy: "cli" },
			now,
		);
		expect(two).toMatchObject({ ok: true, message: { position: 2 } });
		await requestDelete(state.db, chat.id, now);
		expect(
			await queueMessage(state.db, chat.id, { text: "x", sentBy: "page" }, now),
		).toEqual({ ok: false, reason: "closed", state: "starting" });
		expect(
			await queueMessage(state.db, 999, { text: "x", sentBy: "page" }, now),
		).toEqual({ ok: false, reason: "no_chat" });
	});

	it("runs a turn: running, parts upserted by position, done with the session moved", async () => {
		const chat = await create({ text: "hi" });
		await setChatState(state.db, chat.id, "ready", now);
		const [message] = await listMessages(state.db, chat.id);
		if (message === undefined) throw new Error("no message");
		await startTurn(state.db, message.id, 1, now);
		expect((await getChat(state.db, chat.id))?.state).toBe("working");
		await upsertParts(state.db, message.id, 1, [
			{ position: 0, kind: "text", input: "he" },
		]);
		await upsertParts(state.db, message.id, 1, [
			{ position: 0, kind: "text", input: "hello" },
			{
				position: 1,
				kind: "tool",
				toolCallId: "t1",
				toolName: "Write",
				input: "{}",
				output: "ok",
			},
		]);
		await finishMessage(
			state.db,
			message.id,
			{
				state: "done",
				session: { id: "s1", at: "u1" },
				inputTokens: 10,
				outputTokens: 5,
			},
			now,
		);
		const after = await getChat(state.db, chat.id);
		expect(after).toMatchObject({
			state: "ready",
			sessionId: "s1",
			sessionAt: "u1",
			inputTokens: 10,
			outputTokens: 5,
		});
		const [stored] = await listMessages(state.db, chat.id);
		expect(stored).toMatchObject({
			state: "done",
			attempts: 1,
			activity: null,
		});
		expect(
			stored?.parts.map((p) => [p.position, p.kind, p.input, p.output]),
		).toEqual([
			[0, "text", "hello", null],
			[1, "tool", "{}", "ok"],
		]);
	});

	it("keeps the session pointer when a turn fails", async () => {
		const chat = await create({ text: "hi" });
		const [message] = await listMessages(state.db, chat.id);
		if (message === undefined) throw new Error("no message");
		await startTurn(state.db, message.id, 1, now);
		await finishMessage(
			state.db,
			message.id,
			{ state: "failed", error: "boom", session: { id: "s9", at: null } },
			now,
		);
		expect((await getChat(state.db, chat.id))?.sessionId).toBeNull();
		const facts = await chatFacts(state.db, chat.id);
		expect(facts?.messages).toEqual([
			{ id: message.id, position: 1, state: "failed", attempts: 1 },
		]);
	});

	it("names the task once", async () => {
		const chat = await create();
		expect(await nameTask(state.db, chat.id, "exporter-test-1")).toBe(
			"exporter-test-1",
		);
		expect(await nameTask(state.db, chat.id, "other")).toBe("exporter-test-1");
	});

	it("deletes the messages and keeps a tombstone that the list leaves out", async () => {
		const chat = await create({ text: "hi" });
		const asked = await requestDelete(state.db, chat.id, now);
		expect(asked.map((c) => [c.id, c.desired])).toEqual([[chat.id, "deleted"]]);
		await markDeleted(state.db, chat.id, now);
		expect((await getChat(state.db, chat.id))?.state).toBe("deleted");
		expect(await listMessages(state.db, chat.id)).toEqual([]);
		expect(await listChats(state.db)).toEqual([]);
		expect(await listChats(state.db, { state: "deleted" })).toHaveLength(1);
		expect(await requestDelete(state.db, chat.id, now)).toEqual([]);
	});
	it("gives the rows changed after a cursor: every chat, and the asked chats' messages and parts", async () => {
		const a = await create({ text: "one" });
		const b = await create({ text: "other" });
		const start = await currentSeq(state.db);
		const [message] = await listMessages(state.db, a.id);
		if (message === undefined) throw new Error("no message");
		await startTurn(state.db, message.id, 1, now);
		await upsertParts(state.db, message.id, 1, [
			{ position: 0, kind: "text", input: "he" },
		]);
		await upsertParts(state.db, message.id, 1, [
			{ position: 0, kind: "text", input: "hello" },
		]);
		const [other] = await listMessages(state.db, b.id);
		if (other === undefined) throw new Error("no message");
		await startTurn(state.db, other.id, 1, now);

		const all = await changesSince(state.db, start, [a.id]);
		expect(all.chats.map((c) => c.id).sort()).toEqual([a.id, b.id]);
		expect(all.messages.map((m) => [m.id, m.state])).toEqual([
			[message.id, "running"],
		]);
		// The part was written twice: it comes once, as it is now.
		expect(all.parts.map((p) => [p.chatId, p.input])).toEqual([
			[a.id, "hello"],
		]);
		expect(all.upTo).toBe(await currentSeq(state.db));
		// Without chats asked for, only chat rows.
		const chatsOnly = await changesSince(state.db, start);
		expect(chatsOnly.messages).toEqual([]);
		expect(chatsOnly.parts).toEqual([]);
		// From the end, nothing.
		const none = await changesSince(state.db, all.upTo, [a.id, b.id]);
		expect(none).toEqual({
			chats: [],
			messages: [],
			parts: [],
			requests: [],
			upTo: all.upTo,
		});
	});
	it("retries only a failed or stopped message, at the end of the queue, keeping its attempts and parts", async () => {
		const chat = await create({ text: "one" });
		const [first] = await listMessages(state.db, chat.id);
		if (first === undefined) throw new Error("no message");
		const second = await queueMessage(
			state.db,
			chat.id,
			{ text: "two", sentBy: "page" },
			now,
		);
		if (!second.ok) throw new Error("not queued");
		expect(await retryMessage(state.db, chat.id, first.id, now)).toEqual({
			ok: false,
			reason: "not_retryable",
			state: "queued",
		});
		await startTurn(state.db, first.id, 1, now);
		await upsertParts(state.db, first.id, 1, [
			{ position: 0, kind: "text", input: "half" },
		]);
		await finishMessage(
			state.db,
			first.id,
			{ state: "stopped", error: null },
			now,
		);
		const retried = await retryMessage(state.db, chat.id, first.id, now);
		expect(retried).toMatchObject({
			ok: true,
			message: { position: 3, state: "queued", attempts: 1, error: null },
		});
		const messages = await listMessages(state.db, chat.id);
		expect(messages.map((m) => [m.text, m.position, m.state])).toEqual([
			["two", 2, "queued"],
			["one", 3, "queued"],
		]);
		expect(messages[1]?.parts.map((p) => [p.attempt, p.input])).toEqual([
			[1, "half"],
		]);
		const facts = await chatFacts(state.db, chat.id);
		expect(nextStepOf(facts)).toEqual({
			kind: "turn",
			messageId: second.message.id,
			attempt: 1,
		});
		expect(await retryMessage(state.db, chat.id, 999, now)).toEqual({
			ok: false,
			reason: "no_message",
		});
	});
	it("pauses a live chat, stops its running message when paused, and resumes it only with room", async () => {
		const chat = await create({ text: "one" });
		const [message] = await listMessages(state.db, chat.id);
		if (message === undefined) throw new Error("no message");
		await startTurn(state.db, message.id, 1, now);
		const paused = await requestPause(state.db, chat.id, now);
		expect(paused).toMatchObject({
			ok: true,
			chat: { desired: "paused", pauseReason: "owner", state: "working" },
		});
		expect((await chatFacts(state.db, chat.id))?.chat).toEqual({
			state: "working",
			desired: "paused",
			pauseReason: "owner",
			unattended: false,
		});
		await markPaused(state.db, chat.id, now);
		const [stopped] = await listMessages(state.db, chat.id);
		expect(stopped).toMatchObject({
			state: "stopped",
			error: "the chat was paused during this turn",
		});
		expect(await countLive(state.db)).toBe(0);
		// The cap holds against a resume: two other chats fill it.
		await create({}, 3);
		await create({}, 3);
		expect(await resumeChatIfRoom(state.db, chat.id, now, 2)).toEqual({
			ok: false,
			reason: "no_room",
			live: 2,
		});
		const resumed = await resumeChatIfRoom(state.db, chat.id, now, 3);
		expect(resumed).toMatchObject({
			ok: true,
			chat: { state: "starting", desired: "run", pauseReason: null },
		});
		expect(await resumeChatIfRoom(state.db, chat.id, now, 3)).toMatchObject({
			ok: false,
			reason: "not_paused",
		});
	});

	it("marks a chat idle only when it is ready with nothing queued", async () => {
		const chat = await create({ text: "one" });
		expect(await markIdle(state.db, chat.id, now)).toBe(false); // starting
		await setChatState(state.db, chat.id, "ready", now);
		expect(await markIdle(state.db, chat.id, now)).toBe(false); // queued
		const [message] = await listMessages(state.db, chat.id);
		if (message === undefined) throw new Error("no message");
		await startTurn(state.db, message.id, 1, now);
		await finishMessage(state.db, message.id, { state: "done" }, now);
		expect(await markIdle(state.db, chat.id, now)).toBe(true);
		expect(await getChat(state.db, chat.id)).toMatchObject({
			desired: "paused",
			pauseReason: "idle",
		});
	});

	it("calls a chat unattended while only a schedule or webhook spoke in it", async () => {
		const chat = await create({ text: "brief", startedBy: "schedule" });
		expect((await chatFacts(state.db, chat.id))?.chat.unattended).toBe(true);
		await queueMessage(
			state.db,
			chat.id,
			{ text: "thanks", sentBy: "page" },
			now,
		);
		expect((await chatFacts(state.db, chat.id))?.chat.unattended).toBe(false);
	});
});
