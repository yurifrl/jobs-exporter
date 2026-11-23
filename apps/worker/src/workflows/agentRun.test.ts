// Runs the agent-run workflow end to end in Temporal's test environment
// (never the live server), against a real Postgres named by TEST_DATABASE_URL
// (see feedSync.test.ts). The model is the AI SDK's mock model and the API is
// a fake `fetch`: nothing listens, no model is called, nothing is sent.
// Without the variable the tests are skipped.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	agentRunInputs,
	agentRunSteps,
	agentRuns,
	countChildRuns,
	createRun,
	getRun,
	listRuns,
	listSteps,
	type StoredRun,
} from "@exporter/agents";
import { STARTED_BY_HEADER } from "@exporter/contract";
import {
	type AgentRunResult,
	type AgentRunWorkflowArgs,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import type { FetchLike } from "@exporter/sources";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	AgentConfigError,
	createAgentActivities,
} from "../activities/agent.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
	process.stderr.write(
		"agentRun.test.ts: database tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const DATABASE = `worker_agent_test_${process.pid}`;

/** The agent files of these tests. */
const FILES: Record<string, string> = {
	plain: "description: Answers at once\ninstructions: Answer in one line.\n",
	reader: `description: Reads a submission
inputs:
  submissionId: { type: number, description: The submission, required: true }
model: claude-reader
tools:
  - submissions.get
instructions: Read the submission and say its title.
`,
	limited: `description: Never finishes
maxSteps: 2
tools:
  - submissions.get
instructions: Keep reading.
`,
	parent: `description: Calls a helper
tools:
  - submissions.get
agents:
  - helper
instructions: Ask the helper.
`,
	helper: `description: Helps with a topic
inputs:
  topic: { type: text, description: What to help with, required: true }
instructions: Help.
`,
	a0: "description: Level 0\nagents: [a1]\ninstructions: Call the next.\n",
	a1: "description: Level 1\nagents: [a2]\ninstructions: Call the next.\n",
	a2: "description: Level 2\nagents: [a3]\ninstructions: Call the next.\n",
	a3: "description: Level 3\nagents: [a4]\ninstructions: Call the next.\n",
	a4: "description: Level 4\ninstructions: End.\n",
	x: "description: Cycle\nagents: [y]\ninstructions: Call y.\n",
	y: "description: Cycle\nagents: [x]\ninstructions: Call x.\n",
	broken: "description: [",
};

type Reply = {
	text?: string;
	calls?: { name: string; input: unknown }[];
	/** Waits for this before replying. */
	after?: Promise<unknown>;
	/** Throws instead of replying. */
	fail?: Error;
};

const USAGE = {
	inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
};

/** The next reply of the script, whichever agent asks. */
function scripted(replies: Reply[]) {
	return new MockLanguageModelV4({
		doGenerate: async () => {
			const reply = replies.shift();
			if (reply === undefined) throw new Error("the script is out of replies");
			if (reply.after) await reply.after;
			if (reply.fail) throw reply.fail;
			const calls = reply.calls ?? [];
			return {
				content: [
					...(reply.text === undefined
						? []
						: [{ type: "text" as const, text: reply.text }]),
					...calls.map((call, i) => ({
						type: "tool-call" as const,
						toolCallId: `call-${replies.length}-${i}`,
						toolName: call.name,
						input: JSON.stringify(call.input),
					})),
				],
				finishReason: {
					unified:
						calls.length > 0 ? ("tool-calls" as const) : ("stop" as const),
					raw: undefined,
				},
				usage: USAGE,
				warnings: [],
			};
		},
	});
}

/** The fake API: what it was asked, and what it answers. */
const api = {
	seen: [] as { method: string; path: string; startedBy: string | null }[],
	answer: (_path: string): Response =>
		Response.json({ id: 5, title: "Platform engineer" }),
	broken: false,
};

const fakeFetch: FetchLike = async (input, init) => {
	const url = new URL(String(input));
	api.seen.push({
		method: init?.method ?? "GET",
		path: url.pathname,
		startedBy: new Headers(init?.headers).get(STARTED_BY_HEADER),
	});
	if (api.broken) throw new TypeError("connection refused");
	return api.answer(url.pathname);
};

describe.skipIf(!DB_URL)("agentRunWorkflow (Postgres)", () => {
	const clients: postgres.Sql[] = [];
	let db: PostgresJsDatabase;
	let env: TestWorkflowEnvironment;
	let workflowBundle: Awaited<ReturnType<typeof bundleWorkflowCode>>;
	let agentsDir: string;
	let model: MockLanguageModelV4;
	let modelIds: string[];

	const admin = () =>
		postgres(DB_URL as string, { max: 1, onnotice: () => {} });

	beforeAll(async () => {
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE}`);
		await a.unsafe(`create database ${DATABASE}`);
		await a.end();
		const client = postgres(DB_URL as string, {
			max: 6,
			onnotice: () => {},
			database: DATABASE,
		});
		clients.push(client);
		db = drizzle(client);
		const statements = await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({ agentRuns, agentRunInputs, agentRunSteps }),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));

		agentsDir = await mkdtemp(path.join(tmpdir(), "agent-run-test-"));
		for (const [name, body] of Object.entries(FILES)) {
			await writeFile(
				path.join(agentsDir, `${name}.yaml`),
				name === "broken" ? body : `name: ${name}\n${body}`,
			);
		}

		const quiet = () => {};
		workflowBundle = await bundleWorkflowCode({
			workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
			logger: {
				log: quiet,
				trace: quiet,
				debug: quiet,
				info: quiet,
				warn: quiet,
				error: quiet,
			},
		});
		env = await TestWorkflowEnvironment.createLocal();
	});

	afterAll(async () => {
		await env?.teardown();
		await Promise.all(clients.map((c) => c.end({ timeout: 5 })));
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
		await a.end();
		if (agentsDir) await rm(agentsDir, { recursive: true, force: true });
	});

	beforeEach(async () => {
		api.seen = [];
		api.broken = false;
		api.answer = () => Response.json({ id: 5, title: "Platform engineer" });
		modelIds = [];
		await db.execute(
			sql`truncate agent_runs, agent_run_inputs, agent_run_steps restart identity cascade`,
		);
	});

	function activities(over: { configured?: boolean; maxTokens?: number } = {}) {
		return createAgentActivities({
			db,
			...(over.maxTokens === undefined ? {} : { maxTokens: over.maxTokens }),
			apiUrl: "http://127.0.0.1:4400",
			agentsDir,
			model: (id) => {
				modelIds.push(id);
				if (over.configured === false) {
					throw new AgentConfigError("ANTHROPIC_API_KEY is not set");
				}
				return model;
			},
			fetch: fakeFetch,
		});
	}

	async function newRun(
		agent: string,
		inputs: { name: string; value: string }[] = [],
	): Promise<StoredRun> {
		return createRun(
			db,
			{
				agent,
				startedBy: "page",
				inputs,
				submissionId: inputs.some((i) => i.name === "submissionId") ? 5 : null,
			},
			new Date(),
		);
	}

	async function start(
		run: StoredRun,
		over: { configured?: boolean; maxTokens?: number } = {},
	) {
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue: TASK_QUEUE,
			workflowBundle,
			activities: activities(over),
		});
		const args: AgentRunWorkflowArgs = {
			runId: run.id,
			agent: run.agent,
			depth: 0,
		};
		const handle = await env.client.workflow.start<
			(a: AgentRunWorkflowArgs) => Promise<AgentRunResult>
		>(WORKFLOWS.agentRun, {
			args: [args],
			taskQueue: TASK_QUEUE,
			workflowId: run.workflowId,
		});
		return { worker, handle };
	}

	/** Runs a run to its end and returns what the workflow returned. */
	async function execute(
		run: StoredRun,
		over: { configured?: boolean; maxTokens?: number } = {},
	): Promise<AgentRunResult> {
		const { worker, handle } = await start(run, over);
		return worker.runUntil(handle.result());
	}

	const prompt = (call: number) =>
		JSON.stringify(model.doGenerateCalls[call]?.prompt ?? []);

	it("answers at once: the run is done, with its answer, steps and tokens", async () => {
		model = scripted([{ text: "All done." }]);
		const run = await newRun("plain");
		const result = await execute(run);
		expect(result).toEqual({
			status: "done",
			answer: "All done.",
			error: null,
		});
		expect(await getRun(db, run.id)).toMatchObject({
			status: "done",
			answer: "All done.",
			error: null,
			steps: 1,
			inputTokens: 10,
			outputTokens: 5,
		});
		const steps = await listSteps(db, run.id);
		expect(steps.map((s) => [s.number, s.kind, s.result, s.ok])).toEqual([
			[1, "model", "All done.", true],
		]);
		// The instructions, and the model named "default" for a file without one.
		expect(model.doGenerateCalls[0]?.prompt[0]).toEqual({
			role: "system",
			content: "Answer in one line.",
		});
		expect(modelIds).toEqual(["default"]);
	});

	it("gives the model the inputs and the tools of the file, and calls an operation as agent", async () => {
		model = scripted([
			{
				text: "Reading.",
				calls: [{ name: "submissions_get", input: { id: 5 } }],
			},
			{ text: "The title is Platform engineer." },
		]);
		const run = await newRun("reader", [{ name: "submissionId", value: "5" }]);
		const result = await execute(run);
		expect(result).toMatchObject({
			status: "done",
			answer: "The title is Platform engineer.",
		});
		expect(modelIds).toEqual(["claude-reader", "claude-reader"]);
		// The first message is the inputs as lines; the tools are the file's.
		expect(model.doGenerateCalls[0]?.prompt[1]).toMatchObject({
			role: "user",
			content: [{ type: "text", text: "submissionId: 5" }],
		});
		expect(model.doGenerateCalls[0]?.tools?.map((t) => t.name)).toEqual([
			"submissions_get",
		]);
		// The API was asked once, as `agent`.
		expect(api.seen).toEqual([
			{ method: "GET", path: "/api/submissions/5", startedBy: "agent" },
		]);
		// The result went back to the model.
		expect(prompt(1)).toContain("Platform engineer");
		const steps = await listSteps(db, run.id);
		expect(steps.map((s) => [s.kind, s.name, s.ok])).toEqual([
			["model", null, true],
			["tool", "submissions.get", true],
			["model", null, true],
		]);
		expect(steps[1]?.request).toBe('{"id":5}');
		expect(await getRun(db, run.id)).toMatchObject({
			steps: 2,
			submissionId: 5,
		});
	});

	it("sends a tool's error back to the model, which goes on", async () => {
		api.answer = () =>
			Response.json(
				{ code: "NOT_FOUND", status: 404, message: "No submission with ID 9" },
				{ status: 404 },
			);
		model = scripted([
			{ calls: [{ name: "submissions_get", input: { id: 9 } }] },
			{ text: "There is no submission 9." },
		]);
		const run = await newRun("reader", [{ name: "submissionId", value: "9" }]);
		const result = await execute(run);
		expect(result.status).toBe("done");
		expect(prompt(1)).toContain("NOT_FOUND: No submission with ID 9");
		const tool = (await listSteps(db, run.id)).find((s) => s.kind === "tool");
		expect(tool).toMatchObject({ ok: false });
		expect(tool?.result).toContain("No submission with ID 9");
	});

	it("tells the model when the API cannot be reached, and never asks twice", async () => {
		api.broken = true;
		model = scripted([
			{ calls: [{ name: "submissions_get", input: { id: 5 } }] },
			{ text: "The API is down." },
		]);
		const run = await newRun("reader", [{ name: "submissionId", value: "5" }]);
		expect((await execute(run)).status).toBe("done");
		expect(prompt(1)).toContain("the call to submissions.get failed");
		expect(api.seen).toHaveLength(1);
	});

	it("cuts a result longer than 20,000 characters, with a note", async () => {
		api.answer = () => Response.json({ text: "x".repeat(30_000) });
		model = scripted([
			{ calls: [{ name: "submissions_get", input: { id: 5 } }] },
			{ text: "Too long." },
		]);
		const run = await newRun("reader", [{ name: "submissionId", value: "5" }]);
		await execute(run);
		expect(prompt(1)).toContain("[cut: the result has");
		expect(prompt(1)).not.toContain("x".repeat(20_100));
	});

	it("answers a tool the file does not list without calling anything", async () => {
		model = scripted([
			{ calls: [{ name: "submissions_delete", input: { id: 5 } }] },
			{ text: "Cannot." },
		]);
		const run = await newRun("reader", [{ name: "submissionId", value: "5" }]);
		await execute(run);
		expect(api.seen).toEqual([]);
		expect(prompt(1)).toContain("There is no tool named");
	});

	it("stops at maxSteps with the run failed, keeping the last text", async () => {
		const ask = { calls: [{ name: "submissions_get", input: { id: 5 } }] };
		model = scripted([
			{ ...ask, text: "One." },
			{ ...ask, text: "Two." },
			{ text: "never asked" },
		]);
		const run = await newRun("limited");
		const result = await execute(run);
		expect(result).toEqual({
			status: "failed",
			answer: "Two.",
			error: "reached maxSteps (2) without a final answer",
		});
		expect(model.doGenerateCalls).toHaveLength(2);
		// The last reply's calls were not run.
		expect(api.seen).toHaveLength(1);
		expect(await getRun(db, run.id)).toMatchObject({
			status: "failed",
			steps: 2,
			error: "reached maxSteps (2) without a final answer",
		});
	});

	it("calls another agent as a child run and reads its answer", async () => {
		model = scripted([
			{ calls: [{ name: "agent_helper", input: { topic: "salary" } }] },
			{ text: "Helper says: ask for 120k." },
			{ text: "Done: ask for 120k." },
		]);
		const run = await newRun("parent");
		const result = await execute(run);
		expect(result).toEqual({
			status: "done",
			answer: "Done: ask for 120k.",
			error: null,
		});
		// The model was offered the agent as a tool, with its inputs.
		const offered = model.doGenerateCalls[0]?.tools?.find(
			(t) => t.name === "agent_helper",
		);
		expect(offered).toMatchObject({
			type: "function",
			description: "Helps with a topic",
		});
		const runs = await listRuns(db);
		const child = runs.find((r) => r.agent === "helper");
		expect(child).toMatchObject({
			status: "done",
			answer: "Helper says: ask for 120k.",
			parentRunId: run.id,
			startedBy: "agent",
			inputs: [{ name: "topic", value: "salary" }],
		});
		const steps = await listSteps(db, run.id);
		expect(steps.map((s) => [s.kind, s.name, s.ok, s.childRunId])).toEqual([
			["model", null, true, null],
			["agent", "helper", true, child?.id],
			["model", null, true, null],
		]);
		// What the child answered went back to the parent's model.
		expect(prompt(2)).toContain("Helper says: ask for 120k.");
	});

	it("tells the model when the inputs it gave an agent are wrong, and starts no run", async () => {
		model = scripted([
			{ calls: [{ name: "agent_helper", input: {} }] },
			{ text: "I could not." },
		]);
		const run = await newRun("parent");
		await execute(run);
		expect(prompt(1)).toContain('input \\"topic\\" is required');
		expect((await listRuns(db)).map((r) => r.agent)).toEqual(["parent"]);
	});

	it("refuses a call deeper than three levels, and starts no run for it", async () => {
		const next = (name: string) => ({
			calls: [{ name: `agent_${name}`, input: {} }],
		});
		model = scripted([
			next("a1"),
			next("a2"),
			next("a3"),
			next("a4"),
			{ text: "a3 could not call a4." },
			{ text: "a2 done." },
			{ text: "a1 done." },
			{ text: "a0 done." },
		]);
		const run = await newRun("a0");
		const result = await execute(run);
		expect(result).toMatchObject({ status: "done", answer: "a0 done." });
		const runs = await listRuns(db);
		expect(runs.map((r) => r.agent).sort()).toEqual(["a0", "a1", "a2", "a3"]);
		const a3 = runs.find((r) => r.agent === "a3");
		const refused = (await listSteps(db, a3?.id as number)).find(
			(s) => s.kind === "agent",
		);
		expect(refused).toMatchObject({ name: "a4", ok: false, childRunId: null });
		expect(refused?.result).toContain("3 levels deep");
	});

	it("runs at most 8 of the tool calls of one reply and answers the rest as too many", async () => {
		const asks = Array.from({ length: 11 }, () => ({
			name: "submissions_get",
			input: { id: 5 },
		}));
		model = scripted([{ calls: asks }, { text: "Read what I could." }]);
		const run = await newRun("reader", [{ name: "submissionId", value: "5" }]);
		const result = await execute(run);
		expect(result).toMatchObject({
			status: "done",
			answer: "Read what I could.",
		});
		expect(api.seen).toHaveLength(8);
		const steps = await listSteps(db, run.id);
		expect(steps.filter((s) => s.kind === "tool")).toHaveLength(8);
		// All eleven calls got a result: eight answers and three refusals.
		const answered = prompt(1);
		expect(answered.match(/too many tool calls in one step/g)).toHaveLength(3);
		expect(answered.match(/"type":"tool-result"/g)).toHaveLength(11);
	});

	it("fails a run that has used more tokens than the ceiling, saying which setting", async () => {
		const ask = { calls: [{ name: "submissions_get", input: { id: 5 } }] };
		// 15 tokens a model call: the second call takes the run past 20.
		model = scripted([ask, ask, { text: "never reached" }]);
		const run = await newRun("reader", [{ name: "submissionId", value: "5" }]);
		const result = await execute(run, { maxTokens: 20 });
		expect(result.status).toBe("failed");
		expect(result.error).toContain("AGENT_MAX_TOKENS");
		expect(result.error).toContain("20");
		expect(model.doGenerateCalls).toHaveLength(2);
		expect(await getRun(db, run.id)).toMatchObject({
			status: "failed",
			steps: 2,
			inputTokens: 20,
			outputTokens: 10,
		});
	});

	it("starts at most 10 child runs in a whole tree, and refuses the rest without a run", async () => {
		const ask = (n: number) => ({
			calls: Array.from({ length: n }, () => ({
				name: "agent_helper",
				input: { topic: "x" },
			})),
		});
		const helped = (n: number) =>
			Array.from({ length: n }, () => ({ text: "helped" }));
		model = scripted([
			ask(8),
			...helped(8),
			ask(4),
			...helped(2),
			{ text: "Two were refused." },
		]);
		const run = await newRun("parent");
		const result = await execute(run);
		expect(result).toMatchObject({
			status: "done",
			answer: "Two were refused.",
		});
		const runs = await listRuns(db);
		expect(runs.filter((r) => r.agent === "helper")).toHaveLength(10);
		const refused = (await listSteps(db, run.id)).filter(
			(s) => s.kind === "agent" && !s.ok,
		);
		expect(refused).toHaveLength(2);
		expect(refused[0]?.result).toContain("at most 10 child runs");
		expect(refused[0]?.childRunId).toBeNull();
	});

	it("counts the children of children against the same 10", async () => {
		// a0 calls a1, which calls a2, ... : 3 children here, then helper calls fill the rest.
		const child = (name: string) => ({
			calls: [{ name: `agent_${name}`, input: {} }],
		});
		model = scripted([
			child("a1"),
			child("a2"),
			{ text: "a2 done." },
			{ text: "a1 done." },
			{ text: "a0 done." },
		]);
		const run = await newRun("a0");
		await execute(run);
		const rows = await listRuns(db);
		expect(rows.map((r) => r.agent).sort()).toEqual(["a0", "a1", "a2"]);
		expect(await countChildRuns(db, run.id)).toBe(2);
		const a2 = rows.find((r) => r.agent === "a2");
		// From a grandchild the tree is the same tree: it counts from the top.
		expect(await countChildRuns(db, a2?.id as number)).toBe(2);
	});

	it("cannot run an agent that calls itself through another", async () => {
		model = scripted([]);
		const run = await newRun("x");
		const result = await execute(run);
		expect(result.status).toBe("failed");
		expect(result.error).toContain("calls itself through other agents");
		expect(model.doGenerateCalls).toHaveLength(0);
		expect(await getRun(db, run.id)).toMatchObject({ status: "failed" });
	});

	it("fails a run whose file is invalid or missing", async () => {
		model = scripted([]);
		for (const [agent, reason] of [
			["broken", "is not valid"],
			["nothing", "there is no agent file"],
		] as const) {
			const run = await newRun(agent);
			const result = await execute(run);
			expect(result.status).toBe("failed");
			expect(result.error).toContain(reason);
		}
	});

	it("fails a run, without asking again, when the model is not configured", async () => {
		model = scripted([]);
		const run = await newRun("plain");
		const result = await execute(run, { configured: false });
		expect(result).toEqual({
			status: "failed",
			answer: null,
			error: "ANTHROPIC_API_KEY is not set",
		});
		expect(modelIds).toEqual(["default"]);
	});

	it("fails a run when the provider refuses, without asking again", async () => {
		model = scripted([
			{
				fail: new APICallError({
					message: "invalid x-api-key",
					url: "https://api.example/v1/messages",
					requestBodyValues: {},
					statusCode: 401,
					isRetryable: false,
				}),
			},
		]);
		const run = await newRun("plain");
		const result = await execute(run);
		expect(result.status).toBe("failed");
		expect(result.error).toBe("the model refused: invalid x-api-key");
		expect(model.doGenerateCalls).toHaveLength(1);
	});

	it("asks the model again when a call fails, and goes on", async () => {
		model = scripted([
			{ fail: new Error("overloaded") },
			{ text: "Second try." },
		]);
		const run = await newRun("plain");
		const result = await execute(run);
		expect(result).toMatchObject({ status: "done", answer: "Second try." });
		expect(await getRun(db, run.id)).toMatchObject({ steps: 1 });
	});

	it("cancels: the run ends cancelled and a late answer does not overwrite it", async () => {
		let release: (() => void) | undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		model = scripted([{ text: "too late", after: held }]);
		const run = await newRun("plain");
		const { worker, handle } = await start(run);
		await worker.runUntil(async () => {
			// Wait until the model call is under way, then cancel.
			for (let i = 0; i < 100 && model.doGenerateCalls.length === 0; i++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			await handle.cancel();
			await expect(handle.result()).rejects.toThrow();
			release?.();
		});
		expect(await getRun(db, run.id)).toMatchObject({
			status: "cancelled",
			answer: null,
		});
	});

	it("does not call the model for a run that was cancelled before it began", async () => {
		model = scripted([{ text: "never" }]);
		const run = await newRun("plain");
		await db.execute(
			sql`update agent_runs set status = 'cancelled', finished_at = now() where id = ${run.id}`,
		);
		const result = await execute(run);
		expect(result.status).toBe("failed");
		expect(model.doGenerateCalls).toHaveLength(0);
		expect((await getRun(db, run.id))?.status).toBe("cancelled");
	});
});
