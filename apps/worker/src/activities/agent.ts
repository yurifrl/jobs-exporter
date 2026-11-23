// What an agent run does, one activity at a time: read the agent's file, call
// the model, call an operation of the API, start a child agent's run, record
// a step, finish. Workflow code (workflows/agentRun.ts) only sequences these
// and decides with `@exporter/agents/loop`; everything that touches the
// database, the model or the network is here. See "Worker" in
// docs/designs/submission-manager-sm6.md.
//
// An agent has no power of its own: an operation is called over HTTP, through
// the one function allowed to reach the app's own API (`appFetch`), with the
// caller name `agent`, so the API's rules for AI callers hold.

import { createAnthropic } from "@ai-sdk/anthropic";
import {
	type AgentDefinition,
	addModelStep,
	addStep,
	agentToolSchema,
	checkInputs,
	countChildRuns,
	createRun,
	finishRun,
	getRun,
	inputsFromTool,
	type RunInput,
	readAgents,
} from "@exporter/agents";
import {
	agentToolName,
	cutResult,
	DEFAULT_MAX_TOKENS,
	inputText,
	MAX_CHILD_RUNS,
	type Message,
	type ModelReply,
	operationToolName,
} from "@exporter/agents/loop";
import {
	contract,
	listProcedures,
	operationsByName,
	STARTED_BY_HEADER,
} from "@exporter/contract";
import { appFetch, type FetchLike } from "@exporter/sources";
import { createORPCClient, ORPCError } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
	APICallError,
	generateText,
	jsonSchema,
	type LanguageModel,
	type ModelMessage,
	type ToolSet,
	tool,
} from "ai";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as z from "zod";

/** The model is not configured: the run fails, and retrying does not help. */
export class AgentConfigError extends Error {
	override name = "AgentConfigError";
}

export type AgentDeps = {
	db: PostgresJsDatabase;
	/** The API's base address, e.g. `http://127.0.0.1:4400` (`API_URL`). */
	apiUrl: string;
	/** The folder of agent files (`AGENTS_DIR`). */
	agentsDir: string;
	/**
	 * The model for a file's `model` value: `default` is the chat's. Throws
	 * `AgentConfigError` when it is not configured. Tests pass the AI SDK's
	 * mock model.
	 */
	model: (id: string) => LanguageModel;
	/** `AGENT_MAX_TOKENS`: the most tokens one run may use; default 400000. */
	maxTokens?: number;
	/** Replaces the network in tests; `appFetch`'s refusals still apply. */
	fetch?: FetchLike;
	now?: () => Date;
};

/** What the workflow needs to run an agent, read once when the run starts. */
export type AgentStart = {
	instructions: string;
	model: string;
	maxSteps: number;
	/** The most tokens (input and output, all model calls) the run may use. */
	maxTokens: number;
	/** Operation names, e.g. `submissions.get`. */
	tools: string[];
	/** The agents it may call, each with the JSON Schema of its tool. */
	agents: { name: string; description: string; schema: object }[];
	inputs: RunInput[];
};

/** An operation's outcome as the model reads it. */
export type CallOutcome = { ok: boolean; text: string };

export type ChildStart =
	| { ok: true; runId: number; workflowId: string }
	| { ok: false; text: string };

/** How long one operation call may take, the answer included. */
const CALL_TIMEOUT_MS = 60_000;

/** The model named by the worker's environment, or by the file. */
export function anthropicModels(config: {
	anthropicApiKey: string | null;
	chatModel: string | null;
}): AgentDeps["model"] {
	return (id) => {
		if (config.anthropicApiKey === null) {
			throw new AgentConfigError(
				"ANTHROPIC_API_KEY is not set in the worker's environment, so agents cannot run",
			);
		}
		const name = id === "default" ? config.chatModel : id;
		if (name === null) {
			throw new AgentConfigError(
				"CHAT_MODEL is not set in the worker's environment, and the agent's file names no model",
			);
		}
		return createAnthropic({ apiKey: config.anthropicApiKey })(name);
	};
}

const PROCEDURES = new Map(
	listProcedures(contract).map((listed) => [listed.name, listed.procedure]),
);
const KNOWN = operationsByName(contract);

/** The JSON Schema of an operation's input, as a model tool takes it. */
export function operationSchema(operation: string): object {
	const procedure = PROCEDURES.get(operation);
	if (procedure === undefined) throw new Error(`no operation ${operation}`);
	const schema = z.toJSONSchema(procedure["~orpc"].inputSchema as z.ZodType, {
		io: "input",
		unrepresentable: "any",
	});
	const { $schema: _draft, ...rest } = schema;
	return rest;
}

function operationSummary(operation: string): string {
	return PROCEDURES.get(operation)?.["~orpc"].route.summary ?? operation;
}

/** The conversation as the AI SDK takes it. */
export function toModelMessages(messages: readonly Message[]): ModelMessage[] {
	return messages.map((message): ModelMessage => {
		if (message.role === "user") return { role: "user", content: message.text };
		if (message.role === "assistant") {
			return {
				role: "assistant",
				content: [
					...(message.text === ""
						? []
						: [{ type: "text" as const, text: message.text }]),
					...message.calls.map((call) => ({
						type: "tool-call" as const,
						toolCallId: call.id,
						toolName: call.name,
						input: call.input,
					})),
				],
			};
		}
		return {
			role: "tool",
			content: message.results.map((result) => ({
				type: "tool-result" as const,
				toolCallId: result.id,
				toolName: result.name,
				output: {
					type: result.ok ? ("text" as const) : ("error-text" as const),
					value: result.text,
				},
			})),
		};
	});
}

type ErrorBody = {
	code: string;
	status?: unknown;
	message: string;
	data?: unknown;
};

function isErrorBody(body: unknown): body is ErrorBody {
	return (
		typeof body === "object" &&
		body !== null &&
		typeof (body as ErrorBody).code === "string" &&
		typeof (body as ErrorBody).message === "string"
	);
}

/** An API error as the model reads it: the message and any input issues. */
function apiErrorText(error: ORPCError<string, unknown>): string {
	const lines = [`${error.code}: ${error.message}`];
	const data = error.data as { issues?: unknown } | undefined;
	if (Array.isArray(data?.issues)) {
		for (const issue of data.issues) {
			const { path, message } = issue as { path?: unknown; message?: unknown };
			const where = Array.isArray(path) ? path.join(".") : "";
			lines.push(`  ${where === "" ? "" : `${where}: `}${String(message)}`);
		}
	}
	return lines.join("\n");
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createAgentActivities(deps: AgentDeps) {
	const { db } = deps;
	const now = deps.now ?? (() => new Date());

	const link = new OpenAPILink(contract, {
		url: `${deps.apiUrl}/api`,
		headers: { [STARTED_BY_HEADER]: "agent" },
		fetch: async (request, init) =>
			appFetch(
				request.url,
				{
					...init,
					method: request.method,
					headers: request.headers,
					body:
						request.method === "GET" || request.method === "HEAD"
							? undefined
							: await request.text(),
					signal: AbortSignal.any([
						request.signal,
						AbortSignal.timeout(CALL_TIMEOUT_MS),
					]),
				},
				{ fetch: deps.fetch },
			),
		// The API sends every error as `{ code, status, message }`.
		customErrorResponseBodyDecoder: (body, response) =>
			isErrorBody(body)
				? new ORPCError(body.code, {
						status:
							typeof body.status === "number" && body.status >= 400
								? body.status
								: response.status,
						message: body.message,
						data: body.data,
					})
				: null,
	});
	const client = createORPCClient(link);

	async function definition(
		agent: string,
	): Promise<AgentDefinition | undefined> {
		return (await readAgents(deps.agentsDir, KNOWN)).find(
			(candidate) => candidate.name === agent,
		);
	}

	/** Refuses, for good, to work for a run that is over (cancelled, say). */
	async function requireRunning(runId: number): Promise<void> {
		const run = await getRun(db, runId);
		if (run === null) {
			throw ApplicationFailure.nonRetryable(
				`agent run ${runId} does not exist`,
				"AgentRunError",
			);
		}
		if (run.status !== "running") {
			throw ApplicationFailure.nonRetryable(
				`agent run ${runId} is ${run.status}`,
				"AgentRunError",
			);
		}
	}

	return {
		/**
		 * Reads the agent's file and the run's inputs. A file that is missing or
		 * invalid fails the run: `agents.run` checked it, but it may have changed.
		 */
		async agentStart(args: {
			runId: number;
			agent: string;
		}): Promise<AgentStart> {
			await requireRunning(args.runId);
			const file = await definition(args.agent);
			if (file === undefined) {
				throw ApplicationFailure.nonRetryable(
					`there is no agent file "${args.agent}"`,
					"AgentFileError",
				);
			}
			if (!file.valid) {
				throw ApplicationFailure.nonRetryable(
					`agent "${args.agent}" is not valid: ${file.error}`,
					"AgentFileError",
				);
			}
			const all = await readAgents(deps.agentsDir, KNOWN);
			const run = await getRun(db, args.runId);
			return {
				instructions: file.instructions,
				model: file.model,
				maxSteps: file.maxSteps,
				maxTokens: deps.maxTokens ?? DEFAULT_MAX_TOKENS,
				tools: file.tools,
				agents: file.agents.map((name) => {
					const callee = all.find((candidate) => candidate.name === name);
					return {
						name,
						description: callee?.description ?? name,
						schema: agentToolSchema(callee ?? { inputs: [] }),
					};
				}),
				inputs: run?.inputs ?? [],
			};
		},

		/**
		 * One model call: the conversation so far in, the model's text and tool
		 * calls out. The tools are given without a handler, so the model only asks.
		 * Records the step and the tokens.
		 */
		async agentModelStep(args: {
			runId: number;
			model: string;
			instructions: string;
			tools: string[];
			agents: AgentStart["agents"];
			messages: Message[];
		}): Promise<ModelReply> {
			await requireRunning(args.runId);
			const tools: ToolSet = {};
			for (const operation of args.tools) {
				tools[operationToolName(operation)] = tool({
					description: operationSummary(operation),
					inputSchema: jsonSchema(operationSchema(operation) as never),
				});
			}
			for (const agent of args.agents) {
				tools[agentToolName(agent.name)] = tool({
					description: agent.description,
					inputSchema: jsonSchema(agent.schema as never),
				});
			}
			let model: LanguageModel;
			try {
				model = deps.model(args.model);
			} catch (error) {
				if (error instanceof AgentConfigError) {
					throw ApplicationFailure.nonRetryable(
						error.message,
						"AgentConfigError",
					);
				}
				throw error;
			}
			let result: Awaited<ReturnType<typeof generateText>>;
			try {
				result = await generateText({
					model,
					instructions: args.instructions,
					messages: toModelMessages(args.messages),
					tools,
					maxRetries: 0,
					abortSignal: Context.current().cancellationSignal,
				});
			} catch (error) {
				// The provider said no (a bad request, a bad key): asking again
				// does not help. Anything else (a timeout, a 429) is retried.
				if (APICallError.isInstance(error) && error.isRetryable === false) {
					throw ApplicationFailure.nonRetryable(
						`the model refused: ${error.message}`,
						"ModelError",
					);
				}
				throw error;
			}
			const reply: ModelReply = {
				text: result.text,
				calls: result.toolCalls.map((call) => ({
					id: call.toolCallId,
					name: call.toolName,
					input: call.input,
				})),
				inputTokens: result.usage.inputTokens ?? 0,
				outputTokens: result.usage.outputTokens ?? 0,
			};
			await addModelStep(db, args.runId, reply, now());
			return reply;
		},

		/**
		 * One operation of the API, as `agent`. The outcome, an error included,
		 * goes back to the model as the tool's result; the call is never retried,
		 * since it may have written.
		 */
		async agentCallOperation(args: {
			runId: number;
			operation: string;
			input: unknown;
		}): Promise<CallOutcome> {
			await requireRunning(args.runId);
			let outcome: CallOutcome;
			const operation = KNOWN.get(args.operation);
			if (
				operation === undefined ||
				operation.attendedOnly ||
				args.operation.startsWith("agents.")
			) {
				outcome = {
					ok: false,
					text: `${args.operation} is not an operation an agent may call`,
				};
			} else {
				try {
					let node: unknown = client;
					for (const key of args.operation.split(".")) {
						node = Reflect.get(node as object, key);
					}
					const output = await (node as (input: unknown) => Promise<unknown>)(
						args.input ?? {},
					);
					outcome = { ok: true, text: JSON.stringify(output ?? {}) };
				} catch (error) {
					outcome = {
						ok: false,
						text:
							error instanceof ORPCError
								? apiErrorText(error)
								: `the call to ${args.operation} failed: ${describe(error)}`,
					};
				}
			}
			await addStep(
				db,
				args.runId,
				{
					kind: "tool",
					name: args.operation,
					request: inputText(args.input),
					result: outcome.text,
					ok: outcome.ok,
				},
				now(),
			);
			return { ok: outcome.ok, text: cutResult(outcome.text) };
		},

		/**
		 * Records the run of an agent the running agent calls, with the inputs
		 * the model gave. A refusal (no such file, bad inputs) is an outcome the
		 * model reads, not a failure.
		 */
		async agentStartChild(args: {
			parentRunId: number;
			agent: string;
			input: unknown;
		}): Promise<ChildStart> {
			await requireRunning(args.parentRunId);
			const file = await definition(args.agent);
			if (file === undefined || !file.valid) {
				return {
					ok: false,
					text: `agent ${args.agent} cannot run: ${file === undefined ? "there is no such file" : file.error}`,
				};
			}
			const checked = checkInputs(file, inputsFromTool(args.input));
			if (!checked.ok) {
				return { ok: false, text: `agent ${args.agent}: ${checked.error}` };
			}
			// The cap is on the whole tree of the top-level run, not on this run.
			const started = await countChildRuns(db, args.parentRunId);
			if (started >= MAX_CHILD_RUNS) {
				return {
					ok: false,
					text: `agent ${args.agent} was not started: a top-level run may start at most ${MAX_CHILD_RUNS} child runs in all, and this one has started ${started}`,
				};
			}
			try {
				const run = await createRun(
					db,
					{
						agent: args.agent,
						startedBy: "agent",
						parentRunId: args.parentRunId,
						submissionId: checked.submissionId,
						inputs: checked.inputs,
					},
					now(),
				);
				return { ok: true, runId: run.id, workflowId: run.workflowId };
			} catch (error) {
				return {
					ok: false,
					text: `agent ${args.agent} did not start: ${describe(error)}`,
				};
			}
		},

		/** Records a step the workflow took itself: a child agent's call. */
		async agentRecordStep(args: {
			runId: number;
			kind: "agent";
			name: string;
			request: string;
			result: string;
			ok: boolean;
			childRunId: number | null;
		}): Promise<void> {
			await addStep(db, args.runId, args, now());
		},

		/**
		 * Ends the run. A run that is no longer running (it was cancelled) is
		 * left as it is, so a late finish never overwrites a cancel.
		 */
		async agentFinish(args: {
			runId: number;
			status: "done" | "failed" | "cancelled";
			answer: string | null;
			error: string | null;
		}): Promise<void> {
			await finishRun(
				db,
				args.runId,
				{ status: args.status, answer: args.answer, error: args.error },
				now(),
			);
		},
	};
}

export type AgentActivities = ReturnType<typeof createAgentActivities>;
