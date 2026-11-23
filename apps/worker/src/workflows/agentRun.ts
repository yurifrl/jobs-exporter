// One run of an agent file. See "Worker" in docs/designs/submission-manager-sm6.md.
// The API inserts the run row and starts this workflow under the run's
// workflow ID; an agent that calls another starts it as a child workflow.
//
// The workflow only sequences the activities: one model call is one activity,
// one operation call is one activity, a called agent is a child workflow.
// What to do next is decided by the pure functions of `@exporter/agents/loop`.
// So a run survives a worker restart, and no clock, randomness or I/O is used
// here.
//
// Sandbox: imports only `@temporalio/workflow`, `@exporter/agents/loop` (no
// imports of its own), plain values and types.

import {
	compact,
	cutResult,
	decide,
	depthRefusal,
	firstMessage,
	inputText,
	type Message,
	resolveTool,
	splitCalls,
	TOO_MANY_CALLS,
	type ToolCall,
	type ToolResult,
	tokenCeilingError,
} from "@exporter/agents/loop";
import type {
	AgentRunResult,
	AgentRunWorkflowArgs,
} from "@exporter/contract/workflows";
import {
	ActivityFailure,
	CancellationScope,
	ChildWorkflowFailure,
	executeChild,
	proxyActivities,
} from "@temporalio/workflow";
import type { AgentActivities } from "../activities/agent.ts";

/**
 * A model call that fails is asked again twice; the provider's refusals and a
 * missing key are not (the activity marks them non-retryable).
 */
const model = proxyActivities<AgentActivities>({
	startToCloseTimeout: "5 minutes",
	retry: {
		initialInterval: "5 seconds",
		backoffCoefficient: 2,
		maximumAttempts: 3,
	},
});

/** An operation of the API: asked once, because it may have written. */
const operations = proxyActivities<AgentActivities>({
	startToCloseTimeout: "2 minutes",
	retry: { maximumAttempts: 1 },
});

/** Reads and writes in Postgres. */
const db = proxyActivities<AgentActivities>({
	startToCloseTimeout: "1 minute",
	retry: { initialInterval: "1 second", maximumAttempts: 5 },
});

/** The message of a failure, down to the activity's own error. */
function messageOf(error: unknown): string {
	if (
		error instanceof ActivityFailure ||
		error instanceof ChildWorkflowFailure
	) {
		return error.cause instanceof Error
			? messageOf(error.cause)
			: error.message;
	}
	return error instanceof Error ? error.message : String(error);
}

/**
 * Registered under `WORKFLOWS.agentRun` (@exporter/contract/workflows); the
 * function name is the workflow type, so renaming it breaks the API.
 */
export async function agentRunWorkflow(
	args: AgentRunWorkflowArgs,
): Promise<AgentRunResult> {
	const { runId } = args;
	let result: AgentRunResult;
	try {
		result = await converse(args);
	} catch (error) {
		if (CancellationScope.current().consideredCancelled) {
			await CancellationScope.nonCancellable(() =>
				db.agentFinish({
					runId,
					status: "cancelled",
					answer: null,
					error: null,
				}),
			);
			throw error;
		}
		result = { status: "failed", answer: null, error: messageOf(error) };
	}
	await db.agentFinish({ runId, ...result });
	return result;
}

/** The loop: ask the model, run what it asks for, until it answers or stops. */
async function converse(args: AgentRunWorkflowArgs): Promise<AgentRunResult> {
	const { runId, agent, depth } = args;
	const start = await db.agentStart({ runId, agent });
	const messages: Message[] = [firstMessage(start.inputs)];

	async function call(toolCall: ToolCall): Promise<ToolResult> {
		const base = { id: toolCall.id, name: toolCall.name };
		const target = resolveTool(toolCall.name, {
			tools: start.tools,
			agents: start.agents.map((callee) => callee.name),
		});
		if (target === undefined) {
			return {
				...base,
				ok: false,
				text: `There is no tool named "${toolCall.name}". Use only the tools you were given.`,
			};
		}
		if (target.kind === "operation") {
			const outcome = await operations.agentCallOperation({
				runId,
				operation: target.operation,
				input: toolCall.input,
			});
			return { ...base, ...outcome };
		}

		// Another agent: a child workflow with its own run.
		const record = (result: string, ok: boolean, childRunId: number | null) =>
			db.agentRecordStep({
				runId,
				kind: "agent",
				name: target.agent,
				request: inputText(toolCall.input),
				result,
				ok,
				childRunId,
			});
		const refusal = depthRefusal(depth);
		if (refusal !== undefined) {
			await record(refusal, false, null);
			return { ...base, ok: false, text: refusal };
		}
		const child = await db.agentStartChild({
			parentRunId: runId,
			agent: target.agent,
			input: toolCall.input,
		});
		if (!child.ok) {
			await record(child.text, false, null);
			return { ...base, ok: false, text: child.text };
		}
		let outcome: AgentRunResult;
		try {
			outcome = await executeChild(agentRunWorkflow, {
				workflowId: child.workflowId,
				args: [{ runId: child.runId, agent: target.agent, depth: depth + 1 }],
			});
		} catch (error) {
			// This run was cancelled: the cancel goes on up. Only the child was:
			// that is a result the model reads.
			if (CancellationScope.current().consideredCancelled) throw error;
			outcome = { status: "failed", answer: null, error: messageOf(error) };
		}
		const ok = outcome.status === "done";
		const text = ok
			? (outcome.answer ?? "")
			: `agent ${target.agent} ${outcome.status}: ${outcome.error ?? "no reason given"}`;
		await record(text, ok, child.runId);
		return { ...base, ok, text: cutResult(text) };
	}

	let tokens = 0;
	for (let modelSteps = 1; ; modelSteps++) {
		const reply = await model.agentModelStep({
			runId,
			model: start.model,
			instructions: start.instructions,
			tools: start.tools,
			agents: start.agents,
			messages: compact(messages),
		});
		tokens += reply.inputTokens + reply.outputTokens;
		const decision = decide(reply, modelSteps, start.maxSteps);
		if (decision.kind === "answer") {
			return { status: "done", answer: decision.answer, error: null };
		}
		if (decision.kind === "stop") {
			return {
				status: "failed",
				answer: decision.answer,
				error: decision.error,
			};
		}
		// A run that has used more than its ceiling does not go on to use tools.
		const over = tokenCeilingError(tokens, start.maxTokens);
		if (over !== undefined) {
			return {
				status: "failed",
				answer: reply.text.trim() === "" ? null : reply.text.trim(),
				error: over,
			};
		}
		// In order, one at a time: a later call may depend on an earlier write.
		// Only the first calls of a reply are run; each of the rest is answered.
		const { run, skipped } = splitCalls(decision.calls);
		const results: ToolResult[] = [];
		for (const toolCall of run) results.push(await call(toolCall));
		for (const toolCall of skipped) {
			results.push({
				id: toolCall.id,
				name: toolCall.name,
				ok: false,
				text: TOO_MANY_CALLS,
			});
		}
		messages.push(
			{ role: "assistant", text: reply.text, calls: reply.calls },
			{ role: "tool", results },
		);
	}
}
