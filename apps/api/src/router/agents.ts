// The `agents.*` operations (SM6). The `agents` package reads the files in
// `agents/` and keeps the run records; the worker runs them (the workflow
// `agentRun`), calling the other operations of this API as `agent`. This file
// validates a request, records the run and starts its workflow. See
// docs/designs/submission-manager-sm6.md.

import {
	type AgentDefinition as AgentFile,
	checkInputs,
	checkRuntime,
	createRunIfRoom,
	finishRun,
	getRun,
	type KnownOperations,
	listRuns,
	listSteps,
	readAgents,
	type StoredRun,
	type StoredStep,
} from "@exporter/agents";
import { MAX_RUNNING_RUNS } from "@exporter/agents/loop";
import type {
	AgentRun,
	AgentRunDetail,
	AgentRunStep,
	AgentSummary,
	SubstrateStatus,
} from "@exporter/contract";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { AgentSettings } from "../config.ts";
import {
	type CancelAgentRun,
	type StartAgentRun,
	StartFailed,
} from "../temporal.ts";
import { os } from "./base.ts";

export type AgentsDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	settings: AgentSettings;
	/** The operations that exist, for checking a file's tools. */
	operations: KnownOperations;
	startAgentRun: StartAgentRun;
	cancelAgentRun: CancelAgentRun;
	/** Where sandbox chats stand; asked only under `AGENTS_RUNTIME=substrate`. */
	substrateStatus?: () => Promise<SubstrateStatus>;
};

function toSummary(file: AgentFile): AgentSummary {
	return {
		name: file.name,
		description: file.description,
		inputs: file.inputs,
		tools: file.tools,
		agents: file.agents,
		model: file.model,
		maxSteps: file.maxSteps,
		harness: file.harness,
		shell: file.shell,
		maxTurnMinutes: file.maxTurnMinutes,
		schedule: file.schedule,
		webhook: file.webhook,
		valid: file.valid,
		error: file.error,
	};
}

function toRun(run: StoredRun): AgentRun {
	return {
		id: run.id,
		agent: run.agent,
		status: run.status,
		answer: run.answer,
		error: run.error,
		parentRunId: run.parentRunId,
		submissionId: run.submissionId,
		startedBy: run.startedBy,
		workflowId: run.workflowId,
		stepCount: run.steps,
		inputTokens: run.inputTokens,
		outputTokens: run.outputTokens,
		startedAt: run.startedAt.toISOString(),
		finishedAt: run.finishedAt?.toISOString() ?? null,
		inputs: run.inputs,
	};
}

function toStep(step: StoredStep): AgentRunStep {
	return {
		number: step.number,
		kind: step.kind,
		name: step.name,
		request: step.request,
		result: step.result,
		ok: step.ok,
		childRunId: step.childRunId,
		createdAt: step.createdAt.toISOString(),
	};
}

export function agentsRouter(deps: AgentsDeps) {
	const { db, now, settings } = deps;

	const files = () => readAgents(settings.agentsDir, deps.operations);

	async function fileNamed(name: string): Promise<AgentFile> {
		const file = (await files()).find((candidate) => candidate.name === name);
		if (file === undefined) {
			throw new ORPCError("NOT_FOUND", {
				message: `No agent named "${name}" (see agents.list)`,
			});
		}
		return file;
	}

	async function runNamed(id: number): Promise<StoredRun> {
		const run = await getRun(db, id);
		if (run === null) {
			throw new ORPCError("NOT_FOUND", {
				message: `No agent run with ID ${id}`,
			});
		}
		return run;
	}

	return {
		list: os.agents.list.handler(async () => {
			const listed = {
				enabled: settings.agentsEnabled,
				agents: (await files()).map(toSummary),
			};
			// Under the default runtime the answer is what it was before
			// sandbox chats; the page reads that as "off".
			if (settings.runtime !== "substrate" || !deps.substrateStatus) {
				return listed;
			}
			return {
				...listed,
				runtime: settings.runtime,
				substrate: await deps.substrateStatus(),
			};
		}),

		get: os.agents.get.handler(async ({ input }) => {
			const file = await fileNamed(input.name);
			return { ...toSummary(file), instructions: file.instructions };
		}),

		run: os.agents.run.handler(async ({ input, context }) => {
			if (context.startedBy === "agent") {
				throw new ORPCError("FORBIDDEN", {
					message:
						'Refused "agents.run": an agent calls other agents only through its agents list',
					data: { reason: "agent_caller" },
				});
			}
			if (!settings.agentsEnabled) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						'Refused "agents.run": agents are turned off (AGENTS_ENABLED). Read the agent with agents.get and do the task yourself, following its instructions and using only its tools',
					data: { reason: "agents_off" },
				});
			}
			// Under the substrate runtime agents run as chats in sandboxes (S71).
			if (settings.runtime === "substrate") {
				throw new ORPCError("PRECONDITION_FAILED", {
					message:
						'Refused "agents.run": agents run in sandboxes here (AGENTS_RUNTIME=substrate): start one with agents.chats.create (agent, inputs, text)',
					data: { reason: "use_chats" },
				});
			}
			const file = await fileNamed(input.name);
			if (!file.valid) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Refused "agents.run": agent "${file.name}" is not valid: ${file.error}`,
					data: { reason: "agent_invalid" },
				});
			}
			const needsSandbox = checkRuntime(file, "local");
			if (needsSandbox !== undefined) {
				throw new ORPCError("PRECONDITION_FAILED", {
					message: `Refused "agents.run": ${needsSandbox}`,
					data: { reason: "needs_sandbox" },
				});
			}
			const checked = checkInputs(file, input.inputs);
			if (!checked.ok) {
				throw new ORPCError("BAD_REQUEST", { message: checked.error });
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
			const created = await createRunIfRoom(
				db,
				{
					agent: file.name,
					startedBy: context.startedBy,
					submissionId: checked.submissionId,
					inputs: checked.inputs,
				},
				now(),
				MAX_RUNNING_RUNS,
			);
			if (!created.ok) {
				throw new ORPCError("TOO_MANY_REQUESTS", {
					message: `Refused "agents.run": ${created.running} runs are running and at most ${MAX_RUNNING_RUNS} may run at once. Wait for one to end, or cancel one on the Agents tab`,
					data: { reason: "too_many_runs" },
				});
			}
			const { run } = created;
			try {
				await deps.startAgentRun({
					workflowId: run.workflowId,
					runId: run.id,
					agent: run.agent,
					depth: 0,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				// A workflow that did start finds the run finished and stops.
				await finishRun(
					db,
					run.id,
					{ status: "failed", error: message },
					now(),
				);
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: `Refused "agents.run": workflow_not_started: ${message}`,
					data: {
						reason: "workflow_not_started",
						...(error instanceof StartFailed ? { sent: error.sent } : {}),
					},
				});
			}
			return toRun(run);
		}),

		getRun: os.agents.getRun.handler(
			async ({ input }): Promise<AgentRunDetail> => {
				const run = await runNamed(input.id);
				return {
					...toRun(run),
					steps: (await listSteps(db, run.id)).map(toStep),
				};
			},
		),

		listRuns: os.agents.listRuns.handler(async ({ input }) => ({
			runs: (await listRuns(db, input)).map(toRun),
		})),

		cancelRun: os.agents.cancelRun.handler(async ({ input }) => {
			const run = await runNamed(input.id);
			if (run.status !== "running") return toRun(run);
			// The row first: the workflow stops at its next step when it reads
			// `cancelled`, even if Temporal cannot be asked now.
			const cancelled = await finishRun(
				db,
				run.id,
				{ status: "cancelled" },
				now(),
			);
			try {
				await deps.cancelAgentRun(run.workflowId);
			} catch {
				// See above: the run is cancelled either way.
			}
			return toRun(cancelled ?? (await runNamed(run.id)));
		}),
	};
}
