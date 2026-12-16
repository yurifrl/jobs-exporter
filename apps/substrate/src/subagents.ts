// Subagents (slice 7): the `agents_*` tools of a chat's sandbox. An agent
// starts another agent, a chat of its own with its own sandbox, shown under
// it; sends it messages; reads its state; waits for it. See "Requests from
// the sandbox" and "Limits" in docs/designs/substrate-agents.md.
//
// - The caller is the chat whose spool the request came from (requests.ts).
// - An agent reaches only the agents it started and theirs: messaging a
//   parent could deadlock, and other conversations are out of reach.
// - Limits (S76): 3 levels, 10 agents under one top-level chat, and the live
//   sandboxes' cap, checked under the lock `createChatIfRoom` takes.
// - A request is handled at most once (requests.ts); one run again after a
//   host restart finds what it made: the child by `started_by_request`, the
//   message by `(chat, request_id)`.
// - A waiting tool returns after `AGENT_WAIT_MINUTES` at most.

import {
	AGENT_WAIT_MINUTES,
	type AgentDefinition,
	CLOSED_STATES,
	checkInputs,
	childOfRequest,
	createChildChatIfRoom,
	cutPart,
	DEFAULT_MAX_TURN_MINUTES,
	firstChatMessage,
	getChat,
	getMessage,
	HARNESSES,
	type Harness,
	inputsFromTool,
	isUnder,
	type KnownOperations,
	listDescendants,
	listMessages,
	messageOfRequest,
	noRoomText,
	notYoursText,
	queuedCounts,
	queueMessage,
	readAgents,
	requestDelete,
	resumeChatIfRoom,
	type StoredChat,
	stillWorkingText,
	titleFrom,
	tooDeepText,
	tooManyText,
} from "@exporter/agents";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { McpTool } from "./operations.ts";
import type { AgentToolHandler } from "./requests.ts";

/** Wakes a chat's workflow (`signalWithStart`), or asks it to delete. */
export type SignalChat = (
	chat: Pick<StoredChat, "id" | "workflowId">,
	signal: "wake" | "delete",
) => Promise<void>;

export type SubagentDeps = {
	db: PostgresJsDatabase;
	signalChat: SignalChat;
	/** `AGENTS_DIR`: the files a chat's `agents` names. */
	agentsDir: string;
	operations: KnownOperations;
	/** `SUBSTRATE_MAX_SANDBOXES`. */
	maxSandboxes: number;
	now?: () => Date;
	/** How often the rows are read while waiting; tests shorten it. */
	pollMs?: number;
	/** The longest a tool waits; tests shorten it. */
	waitMs?: number;
};

/** Whether a chat may start agents: files it lists, or blank helpers with a shell. */
export function canStartAgents(chat: Pick<StoredChat, "agents" | "shell">) {
	return chat.agents.length > 0 || chat.shell;
}

const id = { type: "integer", description: "The agent's ID" };

/**
 * The subagent tools of a chat, for `tools.json`, or none when it may start
 * no agent. A chat with `shell: false` may start only the files it lists: a
 * blank helper's shell would give it what its own file withholds.
 */
export function agentTools(
	chat: Pick<StoredChat, "agents" | "shell">,
): McpTool[] {
	if (!canStartAgents(chat)) return [];
	const wait = {
		type: "boolean",
		description: `Wait for its answer (the default), at most ${AGENT_WAIT_MINUTES} minutes; false returns at once`,
	};
	const start: Record<string, unknown> = {
		task: {
			type: "string",
			description:
				"What it should do. It runs in its own sandbox and cannot see your files: put everything it needs here",
		},
		...(chat.agents.length > 0
			? {
					agent: {
						type: "string",
						enum: chat.agents,
						description: chat.shell
							? "An agent file to run; left out, a blank helper with a shell and no app tools"
							: "The agent file to run",
					},
					inputs: {
						type: "object",
						description: "The agent file's inputs, by name",
					},
				}
			: {}),
		...(chat.shell
			? {
					harness: {
						type: "string",
						enum: [...HARNESSES],
						description: "A blank helper's harness; yours when left out",
					},
				}
			: {}),
		wait,
	};
	return [
		{
			name: "agents_start",
			description: `Start another agent with a task, in its own sandbox, and wait for its answer (with its ID). You can reach only the agents you started and theirs. A call returns after ${AGENT_WAIT_MINUTES} minutes at most; if it is still working, call agents_wait.`,
			inputSchema: {
				type: "object",
				properties: start,
				required: chat.shell ? ["task"] : ["task", "agent"],
				additionalProperties: false,
			},
		},
		{
			name: "agents_send",
			description:
				"Send an agent you started another message and wait for its answer. It remembers its earlier messages.",
			inputSchema: {
				type: "object",
				properties: { id, text: { type: "string" }, wait },
				required: ["id", "text"],
				additionalProperties: false,
			},
		},
		{
			name: "agents_status",
			description: "An agent's state and last answer, without waiting.",
			inputSchema: {
				type: "object",
				properties: { id },
				required: ["id"],
				additionalProperties: false,
			},
		},
		{
			name: "agents_wait",
			description: `Wait until an agent has finished all its work (at most ${AGENT_WAIT_MINUTES} minutes), then its state and last answer.`,
			inputSchema: {
				type: "object",
				properties: { id },
				required: ["id"],
				additionalProperties: false,
			},
		},
		{
			name: "agents_list",
			description: "The agents you started, and theirs.",
			inputSchema: {
				type: "object",
				properties: {},
				additionalProperties: false,
			},
		},
	];
}

type Answer = { ok: boolean; text: string };
const refuse = (text: string): Answer => ({ ok: false, text });

/** The arguments of a subagent tool, read defensively (the sandbox wrote them). */
function args(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

export function createSubagentTools(deps: SubagentDeps): AgentToolHandler {
	const { db } = deps;
	const now = deps.now ?? (() => new Date());
	const pollMs = deps.pollMs ?? 1000;
	const waitMs = deps.waitMs ?? AGENT_WAIT_MINUTES * 60_000;
	const sleep = () => new Promise((resolve) => setTimeout(resolve, pollMs));

	/** The text of a message's last attempt. */
	async function replyOf(chatId: number, messageId: number): Promise<string> {
		const message = (await listMessages(db, chatId)).find(
			(each) => each.id === messageId,
		);
		const text = (message?.parts ?? [])
			.filter(
				(part) => part.attempt === message?.attempts && part.kind === "text",
			)
			.map((part) => part.input)
			.join("\n")
			.trim();
		return cutPart(text === "" ? "(no text)" : text);
	}

	async function describe(chat: StoredChat): Promise<string> {
		const queued = (await queuedCounts(db, [chat.id])).get(chat.id) ?? 0;
		const last = (await listMessages(db, chat.id))
			.filter((message) => message.state === "done")
			.at(-1);
		return `agent ${chat.id} (${chat.agent ?? "blank"}, ${chat.harness}) is ${chat.state}${
			queued > 0 ? `, ${queued} message(s) queued` : ""
		}${chat.error ? ` (${chat.error})` : ""}.${
			last === undefined
				? ""
				: `\nIts last answer:\n${await replyOf(chat.id, last.id)}`
		}`;
	}

	/** Waits for the answer to one message, until `deadline`. */
	async function answerOf(
		chatId: number,
		messageId: number,
		deadline: number,
	): Promise<Answer> {
		for (;;) {
			const chat = await getChat(db, chatId);
			if (
				chat === null ||
				chat.state === "deleted" ||
				chat.desired === "deleted"
			) {
				return refuse(`agent ${chatId} was deleted`);
			}
			const message = await getMessage(db, messageId);
			if (message?.state === "done") {
				return {
					ok: true,
					text: `agent ${chatId} answered:\n${await replyOf(chatId, messageId)}`,
				};
			}
			if (message?.state === "failed") {
				return refuse(
					`agent ${chatId} failed: ${message.error ?? "no reason given"}`,
				);
			}
			if (message?.state === "stopped") {
				return refuse(
					`agent ${chatId}'s turn was stopped${message.error ? `: ${message.error}` : " by the user"}`,
				);
			}
			if (
				message?.state === "queued" &&
				(chat.state === "paused" || chat.state === "failed")
			) {
				return refuse(
					`agent ${chatId} is ${chat.state}; the message waits in its queue.${chat.error ? ` ${chat.error}` : ""}`,
				);
			}
			if (Date.now() >= deadline) {
				return { ok: true, text: stillWorkingText(chatId) };
			}
			await sleep();
		}
	}

	/** The target of a tool aimed at one agent: only one the caller started, or theirs. */
	async function target(
		chat: StoredChat,
		value: unknown,
	): Promise<StoredChat | null> {
		const n = typeof value === "string" ? Number(value) : value;
		if (typeof n !== "number" || !Number.isInteger(n)) return null;
		if (!(await isUnder(db, chat.id, n))) return null;
		const found = await getChat(db, n);
		return found === null || found.state === "deleted" ? null : found;
	}

	/** The child a start makes: an agent file the chat lists, or a blank helper. */
	async function childSpec(
		chat: StoredChat,
		given: Record<string, unknown>,
		task: string,
	): Promise<
		| { ok: true; spec: Parameters<typeof createChildChatIfRoom>[2] }
		| { ok: false; text: string }
	> {
		const agent = given.agent;
		if (agent === undefined || agent === null || agent === "") {
			if (!chat.shell) {
				return {
					ok: false,
					text: `agents_start: name one of your agent files in "agent" (${chat.agents.join(", ")}); you may not start blank helpers`,
				};
			}
			const harness = given.harness ?? chat.harness;
			if (!(HARNESSES as readonly unknown[]).includes(harness)) {
				return {
					ok: false,
					text: `agents_start: no harness "${String(harness)}"; use one of: ${HARNESSES.join(", ")}`,
				};
			}
			return {
				ok: true,
				spec: {
					title: titleFrom(task, "Helper"),
					agent: null,
					harness: harness as Harness,
					model: chat.model,
					shell: true,
					maxTurnMinutes: DEFAULT_MAX_TURN_MINUTES,
					requestId: "",
					text: task,
				},
			};
		}
		if (typeof agent !== "string" || !chat.agents.includes(agent)) {
			return {
				ok: false,
				text: `agents_start: "${String(agent)}" is not one of the agents you may start (${chat.agents.join(", ") || "none"})`,
			};
		}
		const file: AgentDefinition | undefined = (
			await readAgents(deps.agentsDir, deps.operations)
		).find((each) => each.name === agent);
		if (file === undefined || !file.valid) {
			return {
				ok: false,
				text: `agent ${agent} cannot run: ${file === undefined ? "there is no such file" : file.error}`,
			};
		}
		const checked = checkInputs(file, inputsFromTool(given.inputs));
		if (!checked.ok)
			return { ok: false, text: `agent ${agent}: ${checked.error}` };
		return {
			ok: true,
			spec: {
				title: titleFrom(`${file.name}: ${task}`, file.name),
				agent: file.name,
				harness: file.harness,
				model: file.model,
				shell: file.shell,
				maxTurnMinutes: file.maxTurnMinutes,
				tools: file.tools,
				agents: file.agents,
				instructions: file.instructions,
				submissionId: checked.submissionId,
				requestId: "",
				text: firstChatMessage(checked.inputs, task),
			},
		};
	}

	async function start(
		chat: StoredChat,
		requestId: string,
		given: Record<string, unknown>,
	): Promise<Answer> {
		const deadline = Date.now() + waitMs;
		const task = typeof given.task === "string" ? given.task.trim() : "";
		if (task === "") return refuse("agents_start: the task is empty");
		// Asked again after a reconnect or a host restart: the child exists.
		let child = await childOfRequest(db, chat.id, requestId);
		let messageId: number | null = null;
		if (child === null) {
			const made = await childSpec(chat, given, task);
			if (!made.ok) return refuse(made.text);
			const created = await createChildChatIfRoom(
				db,
				chat,
				{ ...made.spec, requestId },
				now(),
				deps.maxSandboxes,
			);
			if (!created.ok) {
				return refuse(
					created.reason === "too_deep"
						? tooDeepText(created.level)
						: created.reason === "too_many"
							? tooManyText(created.count)
							: noRoomText(deps.maxSandboxes),
				);
			}
			child = created.chat;
			messageId = created.message.id;
		} else {
			messageId = (await messageOfRequest(db, child.id, requestId))?.id ?? null;
		}
		await deps.signalChat(child, "wake");
		// Its sandbox comes up first: a start that fails leaves no chat behind.
		for (;;) {
			const current = await getChat(db, child.id);
			if (current === null || current.state === "deleted") {
				return refuse(`agent ${child.id} was deleted`);
			}
			if (current.state === "failed") {
				for (const each of await requestDelete(db, child.id, now())) {
					await deps.signalChat(each, "delete").catch(() => undefined);
				}
				return refuse(
					`could not start an agent: ${current.error ?? "unknown error"}`,
				);
			}
			if (current.state !== "starting") break;
			if (Date.now() >= deadline) {
				return {
					ok: true,
					text: `agent ${child.id} is still starting; call agents_wait ${child.id}`,
				};
			}
			await sleep();
		}
		if (given.wait === false || messageId === null) {
			return {
				ok: true,
				text: `started agent ${child.id} (${child.agent ?? "blank"}, ${child.harness})`,
			};
		}
		return answerOf(child.id, messageId, deadline);
	}

	async function send(
		chat: StoredChat,
		requestId: string,
		given: Record<string, unknown>,
	): Promise<Answer> {
		const deadline = Date.now() + waitMs;
		let to = await target(chat, given.id);
		if (to === null) return refuse(notYoursText(given.id));
		const text = typeof given.text === "string" ? given.text.trim() : "";
		if (text === "") return refuse("agents_send: the message is empty");
		let message = await messageOfRequest(db, to.id, requestId);
		if (message === null) {
			// A chat paused for being idle comes back for a message; one the user
			// paused keeps it queued until they continue it.
			if (to.state === "paused" && to.pauseReason === "idle") {
				const resumed = await resumeChatIfRoom(
					db,
					to.id,
					now(),
					deps.maxSandboxes,
				);
				if (!resumed.ok && resumed.reason === "no_room") {
					return refuse(noRoomText(deps.maxSandboxes));
				}
				if (resumed.ok) to = resumed.chat;
			}
			const queued = await queueMessage(
				db,
				to.id,
				{ text, sentBy: "agent", fromChatId: chat.id, requestId },
				now(),
			);
			if (!queued.ok) {
				return refuse(
					`agent ${to.id} is ${queued.state ?? "gone"}; nothing more can be sent to it`,
				);
			}
			message = queued.message;
		}
		await deps.signalChat(to, "wake");
		if (given.wait === false)
			return { ok: true, text: `sent to agent ${to.id}` };
		return answerOf(to.id, message.id, deadline);
	}

	async function waitFor(
		chat: StoredChat,
		given: Record<string, unknown>,
	): Promise<Answer> {
		const deadline = Date.now() + waitMs;
		const to = await target(chat, given.id);
		if (to === null) return refuse(notYoursText(given.id));
		for (;;) {
			const current = await getChat(db, to.id);
			if (current === null || current.state === "deleted") {
				return refuse(`agent ${to.id} was deleted`);
			}
			const busy = (await listMessages(db, to.id)).some(
				(message) => message.state === "queued" || message.state === "running",
			);
			const stuck =
				current.state === "paused" ||
				current.state === "failed" ||
				CLOSED_STATES.includes(current.state);
			if (stuck || (!busy && current.state !== "starting")) {
				return { ok: true, text: await describe(current) };
			}
			if (Date.now() >= deadline)
				return { ok: true, text: stillWorkingText(to.id) };
			await sleep();
		}
	}

	return async (chat, kind, request) => {
		const given = args(request.arguments);
		switch (kind) {
			case "agents_start":
				return start(chat, request.id, given);
			case "agents_send":
				return send(chat, request.id, given);
			case "agents_wait":
				return waitFor(chat, given);
			case "agents_status": {
				const to = await target(chat, given.id);
				return to === null
					? refuse(notYoursText(given.id))
					: { ok: true, text: await describe(to) };
			}
			case "agents_list": {
				const mine = (await listDescendants(db, chat.id)).filter(
					(each) => each.state !== "deleted",
				);
				return {
					ok: true,
					text:
						mine.length === 0
							? "You have not started any agents."
							: mine
									.map(
										(each) =>
											`${each.id}  ${each.agent ?? "blank"}  ${each.harness}  ${each.state}  ${each.title}${each.parentChatId === chat.id ? "" : `  (started by ${each.parentChatId})`}`,
									)
									.join("\n"),
				};
			}
		}
	};
}
