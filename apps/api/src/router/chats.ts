// The `agents.chats.*` operations: sandbox chats, each an agent in its own ax
// sandbox (docs/designs/substrate-agents.md, "Operations"). This file checks
// a request, writes what the user asked for into the chat's rows and signals the
// chat's workflow; the worker and the substrate host do the rest. It never
// runs `ax`.
//
// A chat runs an agent file (its tools, agents, harness and instructions
// copied into the chat) or is blank (page and CLI only): create, send, retry,
// stop, pause, continue, list, get and delete.

import {
	type ChatStarter,
	CLOSED_STATES,
	checkInputs,
	countLive,
	createChatIfRoom,
	currentSeq,
	DEFAULT_MAX_SANDBOXES,
	DEFAULT_MAX_TURN_MINUTES,
	firstChatMessage,
	getChat,
	type KnownOperations,
	listChats,
	listDescendants,
	listMessages,
	listRequests,
	type NewChat,
	noRoomText,
	queuedCounts,
	queueMessage,
	readAgents,
	requestDelete,
	requestPause,
	resumeChatIfRoom,
	retryMessage,
	type StoredChat,
	type StoredMessage,
	type StoredPart,
	type StoredRequest,
	setChatState,
	substrateSentence,
	titleFrom,
} from "@exporter/agents";
import type {
	AgentChat,
	AgentChatCreateInput,
	AgentChatMessage,
	AgentChatPart,
	AgentChatRequest,
	StartedBy,
	SubstrateStatus,
} from "@exporter/contract";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { AgentSettings } from "../config.ts";
import type { ProbeSubstrate, SignalChat } from "../temporal.ts";
import { StartFailed } from "../temporal.ts";
import { os } from "./base.ts";

export type ChatsDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	settings: AgentSettings;
	signalChat: SignalChat;
	/** The operations that exist, for checking an agent file's tools. */
	operations: KnownOperations;
	/** Where sandbox chats stand now (`createSubstrateStatus`). */
	substrateStatus: () => Promise<SubstrateStatus>;
};

/** How long a probe's answer is kept. */
const PROBE_CACHE_MS = 30_000;

/**
 * How long a passed probe vouches for the substrate when the next ones fail
 * with `unreachable`. ax's kubectl tunnel is slow to open at times (0.6 to
 * 26 s observed) while running chats still work, so one failed probe does
 * not switch New chat off; failures for longer than this do.
 */
export const PROBE_GRACE_MS = 5 * 60_000;

/** "14:03:12 UTC": when a probe last passed, in the page's sentence. */
function clockTime(at: number): string {
	return `${new Date(at).toISOString().slice(11, 19)} UTC`;
}

/**
 * Where sandbox chats stand: off (runtime local, or agents off), the host
 * down, the substrate unreachable, or ready with the sandboxes in use. The
 * probe runs on the host through Temporal; its answer is kept 30 seconds.
 * An `unreachable` within `PROBE_GRACE_MS` of a passed probe keeps the state
 * `ready` and says that the last check failed and when one last passed
 * (`lastCheck`). A host that is down is reported at once.
 */
export function createSubstrateStatus(deps: {
	db: PostgresJsDatabase;
	settings: AgentSettings;
	probe: ProbeSubstrate;
	clock?: () => number;
}): () => Promise<SubstrateStatus> {
	const clock = deps.clock ?? Date.now;
	let cached: {
		at: number;
		status: Omit<SubstrateStatus, "sandboxes">;
	} | null = null;
	let lastReadyAt: number | null = null;
	return async () => {
		const max = deps.settings.maxSandboxes ?? DEFAULT_MAX_SANDBOXES;
		if (deps.settings.runtime !== "substrate" || !deps.settings.agentsEnabled) {
			return {
				state: "off",
				message: substrateSentence("off"),
				sandboxes: { live: 0, max },
			};
		}
		const live = await countLive(deps.db);
		if (cached === null || clock() - cached.at > PROBE_CACHE_MS) {
			let status: Omit<SubstrateStatus, "sandboxes">;
			try {
				const probe = await deps.probe();
				status =
					probe.state === "ready"
						? { state: "ready", message: "" }
						: probe.state === "host_down"
							? { state: "host_down", message: substrateSentence("host_down") }
							: {
									state: "unreachable",
									message: substrateSentence("unreachable", {
										error: probe.error,
									}),
								};
			} catch (error) {
				status = {
					state: "unreachable",
					message: substrateSentence("unreachable", {
						error: `the worker did not run the probe: ${error instanceof Error ? error.message : String(error)}`,
					}),
				};
			}
			const at = clock();
			if (status.state === "ready") {
				lastReadyAt = at;
			} else if (
				status.state === "unreachable" &&
				lastReadyAt !== null &&
				at - lastReadyAt <= PROBE_GRACE_MS
			) {
				// One slow tunnel is not an outage: running chats still work.
				status = {
					state: "ready",
					message: "",
					lastCheck: {
						error: status.message,
						lastReadyAt: new Date(lastReadyAt).toISOString(),
					},
				};
			}
			cached = { at, status };
		}
		const { status } = cached;
		const readySentence = substrateSentence("ready", { live, max });
		return {
			...status,
			message:
				status.state !== "ready"
					? status.message
					: status.lastCheck === undefined
						? readySentence
						: `${readySentence} The last check failed; one passed at ${clockTime(Date.parse(status.lastCheck.lastReadyAt))}. ${status.lastCheck.error}`,
			sandboxes: { live, max },
		};
	};
}

/** A chat row as the contract shows it. */
export function toChat(chat: StoredChat, queued: number): AgentChat {
	return {
		id: chat.id,
		title: chat.title,
		agent: chat.agent,
		harness: chat.harness,
		model: chat.model,
		shell: chat.shell,
		maxTurnMinutes: chat.maxTurnMinutes,
		parentChatId: chat.parentChatId,
		rootChatId: chat.rootChatId,
		level: chat.level,
		state: chat.state,
		desired: chat.desired,
		pauseReason: chat.pauseReason,
		error: chat.error,
		taskName: chat.taskName,
		workflowId: chat.workflowId,
		submissionId: chat.submissionId,
		startedBy: chat.startedBy,
		queued,
		inputTokens: chat.inputTokens,
		outputTokens: chat.outputTokens,
		createdAt: chat.createdAt.toISOString(),
		lastActivityAt: chat.lastActivityAt.toISOString(),
		seq: chat.seq,
	};
}

/** A message row (and its parts, when given) as the contract shows it. */
export function toMessage(
	message: StoredMessage & { parts?: StoredPart[] },
): AgentChatMessage {
	return {
		id: message.id,
		chatId: message.chatId,
		position: message.position,
		text: message.text,
		sentBy: message.sentBy,
		fromChatId: message.fromChatId,
		state: message.state,
		attempts: message.attempts,
		activity: message.activity,
		error: message.error,
		inputTokens: message.inputTokens,
		outputTokens: message.outputTokens,
		queuedAt: message.queuedAt.toISOString(),
		startedAt: message.startedAt?.toISOString() ?? null,
		finishedAt: message.finishedAt?.toISOString() ?? null,
		parts: (message.parts ?? []).map(toPart),
		seq: message.seq,
	};
}

/** A part row as the contract shows it. */
export function toPart(part: StoredPart): AgentChatPart {
	return {
		attempt: part.attempt,
		position: part.position,
		kind: part.kind,
		toolCallId: part.toolCallId,
		toolName: part.toolName,
		input: part.input,
		output: part.output,
		isError: part.isError,
		seq: part.seq,
	};
}

/** A request from a sandbox (an app operation or a subagent tool) as the contract shows it. */
export function toRequest(request: StoredRequest): AgentChatRequest {
	return {
		requestId: request.requestId,
		kind: request.kind,
		name: request.name,
		request: request.request,
		state: request.state,
		ok: request.ok,
		answer: request.answer,
		createdAt: request.createdAt.toISOString(),
		answeredAt: request.answeredAt?.toISOString() ?? null,
		seq: request.seq,
	};
}

const describe = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Every write needs the substrate runtime with agents on. */
function refuseOff(settings: AgentSettings, operation: string): void {
	if (settings.runtime !== "substrate" || !settings.agentsEnabled) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: `Refused "${operation}": ${substrateSentence("off")}`,
			data: { reason: "substrate_off" },
		});
	}
}

/** Starting or bringing back a sandbox needs the substrate ready now. */
async function refuseUnlessReady(
	deps: Pick<ChatsDeps, "substrateStatus">,
	operation: string,
): Promise<void> {
	const status = await deps.substrateStatus();
	if (status.state === "ready") return;
	throw new ORPCError(
		status.state === "off" ? "PRECONDITION_FAILED" : "SERVICE_UNAVAILABLE",
		{
			message: `Refused "${operation}": ${status.message}`,
			data: { reason: `substrate_${status.state}` },
		},
	);
}

/** A chat that still runs: a scheduled one is not started again over it. */
const STILL_RUNNING: readonly StoredChat["state"][] = ["starting", "working"];

/** Who starts a chat, and how: the callers of `agents.chats.create`, or a webhook. */
export type StartChat = (
	operation: string,
	input: AgentChatCreateInput,
	startedBy: ChatStarter,
) => Promise<AgentChat>;

/**
 * Creates a chat and wakes its workflow: what `agents.chats.create` does,
 * and what `POST /hooks/agents/<name>` does as `webhook` (hooks.ts). Refusals
 * are `ORPCError`s with a `reason`. A schedule's chat with no text takes its
 * message and inputs from the file's `schedule` and is refused while the
 * last one of the same agent still runs; a webhook's needs `webhook: true`.
 */
export function createChatStarter(deps: ChatsDeps): StartChat {
	const { db, now, settings } = deps;
	const max = () => settings.maxSandboxes ?? DEFAULT_MAX_SANDBOXES;

	/**
	 * A chat that runs an agent file: the file must be valid and its inputs
	 * right. Its tools, agents, harness, shell, turn time and instructions
	 * are copied into the chat, so a later edit of the file does not widen a
	 * chat already made.
	 */
	async function fromAgentFile(
		operation: string,
		asked: AgentChatCreateInput & { agent: string },
		startedBy: ChatStarter,
	): Promise<NewChat> {
		const file = (await readAgents(settings.agentsDir, deps.operations)).find(
			(candidate) => candidate.name === asked.agent,
		);
		if (file === undefined || (startedBy === "webhook" && !file.webhook)) {
			throw new ORPCError("NOT_FOUND", {
				message:
					file === undefined
						? `No agent named "${asked.agent}" (see agents.list)`
						: `Agent "${file.name}" takes no webhook (its file has no webhook: true)`,
			});
		}
		if (!file.valid) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Refused "${operation}": agent "${file.name}" is not valid: ${file.error}`,
				data: { reason: "agent_invalid" },
			});
		}
		let input = asked;
		if (startedBy === "schedule" && asked.text === undefined) {
			if (file.schedule === null) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Refused "${operation}": agent "${file.name}" has no schedule; give the text`,
					data: { reason: "no_schedule" },
				});
			}
			input = {
				...asked,
				text: file.schedule.message,
				inputs: asked.inputs ?? file.schedule.inputs,
			};
			const [last] = await listChats(db, {
				agent: file.name,
				startedBy: "schedule",
				limit: 1,
			});
			if (last !== undefined && STILL_RUNNING.includes(last.state)) {
				throw new ORPCError("CONFLICT", {
					message: `Refused "${operation}": the last scheduled chat of "${file.name}" (chat ${last.id}) is still ${last.state}`,
					data: { reason: "still_running", chatId: last.id },
				});
			}
		}
		if (input.harness !== undefined && input.harness !== file.harness) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Refused "${operation}": agent "${file.name}" runs on ${file.harness} (its file says so); leave harness out`,
				data: { reason: "harness_from_file" },
			});
		}
		const checked = checkInputs(file, input.inputs ?? []);
		if (!checked.ok) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Refused "${operation}": ${checked.error}`,
				data: { reason: "bad_inputs" },
			});
		}
		if (checked.submissionId !== null) {
			const [found] = await db
				.select({ id: submissions.id })
				.from(submissions)
				.where(eq(submissions.id, checked.submissionId));
			if (found === undefined) {
				throw new ORPCError("NOT_FOUND", {
					message: `No submission with ID ${checked.submissionId}`,
				});
			}
		}
		return {
			title:
				input.title ??
				titleFrom(
					input.text === undefined ? file.name : `${file.name}: ${input.text}`,
					file.name,
				),
			agent: file.name,
			harness: file.harness,
			model: file.model,
			shell: file.shell,
			maxTurnMinutes: file.maxTurnMinutes,
			tools: file.tools,
			agents: file.agents,
			instructions: file.instructions,
			submissionId: checked.submissionId,
			startedBy,
			text: firstChatMessage(checked.inputs, input.text),
		};
	}

	return async (operation, input, startedBy) => {
		refuseOff(settings, operation);
		let chatInput: NewChat;
		if (input.agent === undefined) {
			// A blank chat reads no app data, and has a shell: only a person
			// opens one (open question 2).
			if (startedBy !== "page" && startedBy !== "cli") {
				throw new ORPCError("FORBIDDEN", {
					message: `Refused "${operation}": only the page or the CLI may open a blank sandbox chat`,
					data: { reason: "blank_chat_attended" },
				});
			}
			chatInput = {
				title: input.title ?? titleFrom(input.text, "Blank chat"),
				agent: null,
				harness: input.harness ?? "claude-code",
				model: "default",
				shell: true,
				maxTurnMinutes: DEFAULT_MAX_TURN_MINUTES,
				startedBy,
				text: input.text,
			};
		} else {
			chatInput = await fromAgentFile(
				operation,
				{ ...input, agent: input.agent },
				startedBy,
			);
		}
		await refuseUnlessReady(deps, operation);
		const created = await createChatIfRoom(db, chatInput, now(), max());
		if (!created.ok) {
			throw new ORPCError("TOO_MANY_REQUESTS", {
				message: noRoomText(max()),
				data: { reason: "no_room" },
			});
		}
		const { chat } = created;
		try {
			await deps.signalChat({
				chatId: chat.id,
				workflowId: chat.workflowId,
				signal: "wake",
			});
		} catch (error) {
			await setChatState(db, chat.id, "failed", now(), {
				error: describe(error),
			});
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `Refused "${operation}": workflow_not_started: ${describe(error)}`,
				data: {
					reason: "workflow_not_started",
					...(error instanceof StartFailed ? { sent: error.sent } : {}),
				},
			});
		}
		return toChat(chat, chatInput.text === undefined ? 0 : 1);
	};
}

export function chatsRouter(
	deps: ChatsDeps,
	startChat = createChatStarter(deps),
) {
	const { db, now, settings } = deps;
	const max = () => settings.maxSandboxes ?? DEFAULT_MAX_SANDBOXES;

	/** An agent in a sandbox reaches other agents only through its MCP tools. */
	function refuseAgent(operation: string, startedBy: StartedBy) {
		if (startedBy === "agent") {
			throw new ORPCError("FORBIDDEN", {
				message: `Refused "${operation}": an agent starts and messages other agents only through its MCP tools`,
				data: { reason: "agent_caller" },
			});
		}
	}

	const refuseOffHere = (operation: string) => refuseOff(settings, operation);

	async function chatNamed(id: number): Promise<StoredChat> {
		const chat = await getChat(db, id);
		if (chat === null || chat.state === "deleted") {
			throw new ORPCError("NOT_FOUND", { message: `No chat with ID ${id}` });
		}
		return chat;
	}

	/**
	 * Wakes a chat's workflow after its rows changed. When the signal fails
	 * the rows stay as they are, and the next signal to the chat acts on them.
	 */
	async function wake(chat: StoredChat, done: string): Promise<void> {
		try {
			await deps.signalChat({
				chatId: chat.id,
				workflowId: chat.workflowId,
				signal: "wake",
			});
		} catch (error) {
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `${done}, but the chat's workflow was not woken: ${describe(error)}`,
				data: { reason: "workflow_not_signalled" },
			});
		}
	}

	/** Brings a paused or failed chat back when there is room. */
	async function resume(chat: StoredChat, operation: string) {
		await refuseUnlessReady(deps, operation);
		const resumed = await resumeChatIfRoom(db, chat.id, now(), max());
		if (resumed.ok) return resumed.chat;
		if (resumed.reason === "no_room") {
			throw new ORPCError("TOO_MANY_REQUESTS", {
				message: noRoomText(max()),
				data: { reason: "no_room" },
			});
		}
		throw new ORPCError("CONFLICT", {
			message: `Refused "${operation}": chat ${chat.id} is ${resumed.state ?? "gone"}; only a paused or failed chat can continue`,
			data: { reason: "not_paused" },
		});
	}

	async function withQueued(chats: StoredChat[]): Promise<AgentChat[]> {
		const counts = await queuedCounts(
			db,
			chats.map((chat) => chat.id),
		);
		return chats.map((chat) => toChat(chat, counts.get(chat.id) ?? 0));
	}

	return {
		create: os.agents.chats.create.handler(async ({ input, context }) => {
			const operation = "agents.chats.create";
			refuseAgent(operation, context.startedBy);
			return startChat(operation, input, context.startedBy);
		}),

		send: os.agents.chats.send.handler(async ({ input, context }) => {
			const operation = "agents.chats.send";
			refuseAgent(operation, context.startedBy);
			refuseOffHere(operation);
			let chat = await chatNamed(input.id);
			// A chat paused for being idle comes back for a message (if there
			// is room); one the user paused keeps it queued until they continue it.
			if (chat.state === "paused" && chat.pauseReason === "idle") {
				chat = await resume(chat, operation);
			}
			const queued = await queueMessage(
				db,
				chat.id,
				{ text: input.text, sentBy: context.startedBy },
				now(),
			);
			if (!queued.ok) {
				throw new ORPCError("CONFLICT", {
					message: `Refused "${operation}": chat ${chat.id} is ${queued.state ?? "gone"}; nothing more can be sent to it`,
					data: { reason: "chat_closed" },
				});
			}
			await wake(chat, "The message is queued");
			return toMessage(queued.message);
		}),

		retry: os.agents.chats.retry.handler(async ({ input, context }) => {
			const operation = "agents.chats.retry";
			refuseAgent(operation, context.startedBy);
			refuseOffHere(operation);
			const chat = await chatNamed(input.id);
			const retried = await retryMessage(db, chat.id, input.messageId, now());
			if (!retried.ok) {
				if (retried.reason === "no_message") {
					throw new ORPCError("NOT_FOUND", {
						message: `Chat ${chat.id} has no message with ID ${input.messageId}`,
					});
				}
				if (retried.reason === "not_retryable") {
					throw new ORPCError("BAD_REQUEST", {
						message: `Refused "${operation}": only a failed or stopped message can be retried; message ${input.messageId} is ${retried.state}`,
						data: { reason: "not_retryable" },
					});
				}
				throw new ORPCError("CONFLICT", {
					message: `Refused "${operation}": chat ${chat.id} is ${retried.state ?? "gone"}; nothing more can be sent to it`,
					data: { reason: "chat_closed" },
				});
			}
			await wake(chat, "The message is queued again");
			return toMessage(retried.message);
		}),

		stop: os.agents.chats.stop.handler(async ({ input, context }) => {
			const operation = "agents.chats.stop";
			refuseAgent(operation, context.startedBy);
			refuseOffHere(operation);
			const chat = await chatNamed(input.id);
			// A stop is not stored: it ends the turn running now, or the one
			// about to start. With neither, there is nothing to stop.
			if (chat.state !== "working" && chat.state !== "starting") {
				const [withCount] = await withQueued([chat]);
				return withCount ?? toChat(chat, 0);
			}
			try {
				await deps.signalChat({
					chatId: chat.id,
					workflowId: chat.workflowId,
					signal: "stop",
				});
			} catch (error) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: `The chat's workflow was not reached, so the turn was not stopped: ${describe(error)}`,
					data: { reason: "workflow_not_signalled" },
				});
			}
			const [withCount] = await withQueued([chat]);
			return withCount ?? toChat(chat, 0);
		}),

		pause: os.agents.chats.pause.handler(async ({ input, context }) => {
			const operation = "agents.chats.pause";
			refuseAgent(operation, context.startedBy);
			refuseOffHere(operation);
			const chat = await chatNamed(input.id);
			const paused = await requestPause(db, chat.id, now());
			if (!paused.ok) {
				throw new ORPCError("CONFLICT", {
					message: `Refused "${operation}": chat ${chat.id} is ${paused.state ?? "gone"}; only a chat with a sandbox running can be paused`,
					data: { reason: "not_live" },
				});
			}
			try {
				await deps.signalChat({
					chatId: chat.id,
					workflowId: chat.workflowId,
					signal: "pause",
				});
			} catch (error) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: `The pause is recorded, but the chat's workflow was not woken: ${describe(error)}`,
					data: { reason: "workflow_not_signalled" },
				});
			}
			const [withCount] = await withQueued([paused.chat]);
			return withCount ?? toChat(paused.chat, 0);
		}),

		continue: os.agents.chats.continue.handler(async ({ input, context }) => {
			const operation = "agents.chats.continue";
			refuseAgent(operation, context.startedBy);
			refuseOffHere(operation);
			const resumed = await resume(await chatNamed(input.id), operation);
			await wake(resumed, "The chat is set to continue");
			const [withCount] = await withQueued([resumed]);
			return withCount ?? toChat(resumed, 0);
		}),

		list: os.agents.chats.list.handler(async ({ input }) => {
			const chats = await listChats(db, input);
			return { chats: await withQueued(chats), cursor: await currentSeq(db) };
		}),

		get: os.agents.chats.get.handler(async ({ input }) => {
			const chat = await chatNamed(input.id);
			const [withCount] = await withQueued([chat]);
			const children = (await listDescendants(db, chat.id)).filter(
				(child) => child.parentChatId === chat.id && child.state !== "deleted",
			);
			return {
				...(withCount ?? toChat(chat, 0)),
				messages: (await listMessages(db, chat.id)).map(toMessage),
				requests: (await listRequests(db, chat.id)).map(toRequest),
				children: await withQueued(children),
				cursor: await currentSeq(db),
			};
		}),

		delete: os.agents.chats.delete.handler(async ({ input, context }) => {
			const operation = "agents.chats.delete";
			refuseAgent(operation, context.startedBy);
			refuseOffHere(operation);
			const chat = await chatNamed(input.id);
			if (CLOSED_STATES.includes(chat.state) && chat.state !== "ended") {
				return { deleted: [] };
			}
			const asked = await requestDelete(db, chat.id, now());
			const failed: string[] = [];
			for (const each of asked) {
				try {
					await deps.signalChat({
						chatId: each.id,
						workflowId: each.workflowId,
						signal: "delete",
					});
				} catch (error) {
					failed.push(`chat ${each.id}: ${describe(error)}`);
				}
			}
			if (failed.length > 0) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: `Deleting was asked, but some chats' workflows were not woken (Delete again): ${failed.join("; ")}`,
					data: { reason: "workflow_not_signalled" },
				});
			}
			return { deleted: asked.map((each) => each.id) };
		}),
	};
}
