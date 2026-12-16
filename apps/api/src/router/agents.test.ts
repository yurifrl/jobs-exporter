// The agents.* operations against a real Postgres named by TEST_DATABASE_URL
// (see test-db.ts), with a recording workflow starter and a folder of small
// agent files made for the test: no model is called and no workflow runs.
// Without the variable these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addModelStep, addStep, createRun, getRun } from "@exporter/agents";
import type { StartedBy } from "@exporter/contract";
import { createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import type { AgentSettings } from "../config.ts";
import { allowedHosts } from "../origin.ts";
import { StartFailed } from "../temporal.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import {
	recordingAgentCanceller,
	recordingAgentStarter,
	testDeps,
} from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"agents.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const page = as("page");
const cli = as("cli");
const mcp = as("mcp");
const agent = as("agent");

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

const FILES: Record<string, string> = {
	"field-filler.yaml": `name: field-filler
description: Fill a submission
inputs:
  submissionId: { type: number, description: The submission, required: true }
  note: { type: text }
tools:
  - submissions.get
  - profile.list
agents:
  - answer-writer
instructions: |
  Fill the fields.
`,
	"answer-writer.yaml": `name: answer-writer
description: Draft one answer
inputs:
  question: { type: text, required: true }
tools: [submissions.get]
instructions: Draft one answer.
`,
	"sender.yaml": `name: sender
description: Tries to send mail
tools: [mail.send]
instructions: Send it.
`,
	"unknown-tool.yaml": `name: unknown-tool
description: Names an operation that does not exist
tools: [submissions.nothing]
instructions: x
`,
	"broken.yaml": "name: [",
	"loop-a.yaml":
		"name: loop-a\ndescription: A\nagents: [loop-b]\ninstructions: x\n",
	"loop-b.yaml":
		"name: loop-b\ndescription: B\nagents: [loop-a]\ninstructions: x\n",
};

describe.skipIf(!TEST_DATABASE_URL)("agent operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let dir: string;
	let clock = new Date("2026-11-22T12:00:00Z");
	let starter: ReturnType<typeof recordingAgentStarter>;
	let canceller: ReturnType<typeof recordingAgentCanceller>;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_agents_test_${process.pid}`,
		);
		db = test_db.db;
		dir = await mkdtemp(path.join(tmpdir(), "agents-api-test-"));
		await mkdir(dir, { recursive: true });
		for (const [file, body] of Object.entries(FILES)) {
			await writeFile(path.join(dir, file), body);
		}
		await writeFile(path.join(dir, "notes.md"), "not an agent");
	});

	afterAll(async () => {
		await test_db?.drop();
		if (dir) await rm(dir, { recursive: true, force: true });
	});

	beforeEach(async () => {
		await test_db.reset();
		clock = new Date("2026-11-22T12:00:00Z");
		starter = recordingAgentStarter();
		canceller = recordingAgentCanceller();
	});

	function deps(enabled: boolean, over: Partial<RouterDeps> = {}): RouterDeps {
		const agents: AgentSettings = { agentsEnabled: enabled, agentsDir: dir };
		return testDeps(pong, {
			db,
			now: () => clock,
			agents,
			startAgentRun: starter,
			cancelAgentRun: canceller,
			...over,
		});
	}
	const on = (over: Partial<RouterDeps> = {}) => createRouter(deps(true, over));
	const off = () => createRouter(deps(false));

	async function submission() {
		return createSubmission(
			db,
			{ title: "Platform engineer", companyName: "Acme", setBy: "user" },
			clock,
		);
	}

	describe("list and get", () => {
		test("list shows every file with its verdict, by name, and the switch", async () => {
			const result = await call(off().agents.list, {}, page);
			expect(result.enabled).toBe(false);
			expect(result.agents.map((a) => [a.name, a.valid])).toEqual([
				["answer-writer", true],
				["broken", false],
				["field-filler", true],
				["loop-a", false],
				["loop-b", false],
				["sender", false],
				["unknown-tool", false],
			]);
			expect((await call(on().agents.list, {}, page)).enabled).toBe(true);
		});

		test("a file that does not validate is listed with its error and cannot be started", async () => {
			const { agents } = await call(on().agents.list, {}, page);
			const error = (name: string) =>
				agents.find((a) => a.name === name)?.error;
			expect(error("broken")).toContain("not valid YAML");
			expect(error("unknown-tool")).toContain(
				'"submissions.nothing" is not an operation',
			);
			expect(error("loop-a")).toContain("calls itself through other agents");
			expect(error("field-filler")).toBeNull();
			for (const name of ["broken", "unknown-tool", "loop-a", "sender"]) {
				const refused = await failure(
					call(on().agents.run, { name, inputs: [] }, page),
				);
				expect(refused.code, name).toBe("BAD_REQUEST");
				expect(refused.data).toMatchObject({ reason: "agent_invalid" });
			}
			expect(starter.started).toEqual([]);
		});

		test("an operation only a person may call is refused in a file, with the reason", async () => {
			const { agents } = await call(on().agents.list, {}, page);
			expect(agents.find((a) => a.name === "sender")?.error).toContain(
				'"mail.send" is only for the page and the CLI',
			);
		});

		test("get returns everything in a file, with the switch off too", async () => {
			const def = await call(off().agents.get, { name: "field-filler" }, mcp);
			expect(def).toMatchObject({
				name: "field-filler",
				description: "Fill a submission",
				model: "default",
				maxSteps: 12,
				tools: ["submissions.get", "profile.list"],
				agents: ["answer-writer"],
				valid: true,
				error: null,
				instructions: "Fill the fields.",
			});
			expect(def.inputs).toEqual([
				{
					name: "submissionId",
					type: "number",
					description: "The submission",
					required: true,
				},
				{ name: "note", type: "text", description: "", required: false },
			]);
		});

		test("get says when there is no such agent", async () => {
			const error = await failure(
				call(off().agents.get, { name: "nobody" }, page),
			);
			expect(error.code).toBe("NOT_FOUND");
		});

		test("a folder that does not exist has no agents", async () => {
			const none = createRouter(
				deps(true, {
					agents: { agentsEnabled: true, agentsDir: path.join(dir, "nowhere") },
				}),
			);
			expect(await call(none.agents.list, {}, page)).toEqual({
				enabled: true,
				agents: [],
			});
		});
	});

	describe("run", () => {
		test("is refused with PRECONDITION_FAILED when agents are turned off, and records nothing", async () => {
			const sub = await submission();
			const error = await failure(
				call(
					off().agents.run,
					{
						name: "field-filler",
						inputs: [{ name: "submissionId", value: String(sub) }],
					},
					page,
				),
			);
			expect(error.code).toBe("PRECONDITION_FAILED");
			expect(error.data).toMatchObject({ reason: "agents_off" });
			expect(error.message).toContain("AGENTS_ENABLED");
			expect(error.message).toContain("agents.get");
			expect(starter.started).toEqual([]);
			expect((await call(on().agents.listRuns, {}, page)).runs).toEqual([]);
		});

		test("records the run, starts its workflow and answers at once, running", async () => {
			const sub = await submission();
			const run = await call(
				on().agents.run,
				{
					name: "field-filler",
					inputs: [
						{ name: "submissionId", value: ` ${sub} ` },
						{ name: "note", value: "be brief" },
					],
				},
				page,
			);
			expect(run).toMatchObject({
				id: 1,
				agent: "field-filler",
				status: "running",
				answer: null,
				error: null,
				parentRunId: null,
				submissionId: sub,
				startedBy: "page",
				workflowId: "agent-run-1",
				stepCount: 0,
				inputTokens: 0,
				outputTokens: 0,
				startedAt: clock.toISOString(),
				finishedAt: null,
				inputs: [
					{ name: "submissionId", value: String(sub) },
					{ name: "note", value: "be brief" },
				],
			});
			expect(starter.started).toEqual([
				{
					workflowId: "agent-run-1",
					runId: 1,
					agent: "field-filler",
					depth: 0,
				},
			]);
		});

		test("takes the caller's name: page, CLI, MCP and chat may all start a run", async () => {
			const sub = await submission();
			const input = {
				name: "field-filler",
				inputs: [{ name: "submissionId", value: String(sub) }],
			};
			for (const who of [page, cli, mcp, as("chat")]) {
				const run = await call(on().agents.run, input, who);
				// Only three runs may be running at once: free the slot.
				await call(on().agents.cancelRun, { id: run.id }, page);
			}
			const { runs } = await call(on().agents.listRuns, {}, page);
			expect(runs.map((r) => r.startedBy).sort()).toEqual([
				"chat",
				"cli",
				"mcp",
				"page",
			]);
		});

		test("refuses a fourth run while three are running, saying so, and records and starts nothing", async () => {
			const sub = await submission();
			const input = {
				name: "field-filler",
				inputs: [{ name: "submissionId", value: String(sub) }],
			};
			const r = on();
			const started = [];
			for (let i = 0; i < 3; i++)
				started.push(await call(r.agents.run, input, page));
			for (const who of [page, mcp, as("chat")]) {
				const error = await failure(call(r.agents.run, input, who));
				expect(error.code).toBe("TOO_MANY_REQUESTS");
				expect(error.data).toMatchObject({ reason: "too_many_runs" });
				expect(error.message).toContain("3 runs are running");
			}
			expect(starter.started).toHaveLength(3);
			expect((await call(r.agents.listRuns, {}, page)).runs).toHaveLength(3);
			// A run that ends frees its place.
			await call(r.agents.cancelRun, { id: started[0]?.id as number }, page);
			expect((await call(r.agents.run, input, page)).status).toBe("running");
		});

		test("an agent cannot start a run through agents.run", async () => {
			const sub = await submission();
			const error = await failure(
				call(
					on().agents.run,
					{
						name: "field-filler",
						inputs: [{ name: "submissionId", value: String(sub) }],
					},
					agent,
				),
			);
			expect(error.code).toBe("FORBIDDEN");
			expect(error.data).toMatchObject({ reason: "agent_caller" });
			expect(starter.started).toEqual([]);
		});

		test("checks the inputs against the file", async () => {
			const r = on();
			const refusal = async (inputs: { name: string; value: string }[]) =>
				failure(call(r.agents.run, { name: "field-filler", inputs }, page));
			expect((await refusal([])).message).toContain(
				'input "submissionId" is required',
			);
			expect(
				(await refusal([{ name: "submissionId", value: "abc" }])).message,
			).toContain("must be a number");
			expect(
				(
					await refusal([
						{ name: "submissionId", value: "1" },
						{ name: "other", value: "x" },
					])
				).message,
			).toContain('no input "other"');
			expect(starter.started).toEqual([]);
		});

		test("says when the submission does not exist", async () => {
			const error = await failure(
				call(
					on().agents.run,
					{
						name: "field-filler",
						inputs: [{ name: "submissionId", value: "999" }],
					},
					page,
				),
			);
			expect(error.code).toBe("NOT_FOUND");
			expect(starter.started).toEqual([]);
		});

		test("says when there is no such agent", async () => {
			const error = await failure(
				call(on().agents.run, { name: "nobody", inputs: [] }, page),
			);
			expect(error.code).toBe("NOT_FOUND");
		});

		test("a workflow that did not start leaves the run failed, with the reason", async () => {
			const sub = await submission();
			const r = on({
				startAgentRun: async () => {
					throw new StartFailed("Temporal is down", false, new Error("x"));
				},
			});
			const error = await failure(
				call(
					r.agents.run,
					{
						name: "field-filler",
						inputs: [{ name: "submissionId", value: String(sub) }],
					},
					page,
				),
			);
			expect(error.code).toBe("SERVICE_UNAVAILABLE");
			expect(error.data).toMatchObject({ reason: "workflow_not_started" });
			expect(await getRun(db, 1)).toMatchObject({
				status: "failed",
				error: "Temporal is down",
			});
		});

		test("a run without a submissionId input has no submission", async () => {
			const run = await call(
				on().agents.run,
				{
					name: "answer-writer",
					inputs: [{ name: "question", value: "Why us?" }],
				},
				page,
			);
			expect(run.submissionId).toBeNull();
		});
	});

	describe("runs", () => {
		async function seed() {
			const sub = await submission();
			const mine = await createRun(
				db,
				{
					agent: "field-filler",
					startedBy: "page",
					submissionId: sub,
					inputs: [{ name: "submissionId", value: String(sub) }],
				},
				clock,
			);
			const other = await createRun(
				db,
				{ agent: "answer-writer", startedBy: "chat", inputs: [] },
				clock,
			);
			return { sub, mine, other };
		}

		test("getRun shows the run with its steps in order, and says when there is none", async () => {
			const { mine } = await seed();
			await addModelStep(
				db,
				mine.id,
				{ text: "Looking.", inputTokens: 10, outputTokens: 2 },
				clock,
			);
			await addStep(
				db,
				mine.id,
				{
					kind: "tool",
					name: "submissions.get",
					request: '{"id":1}',
					result: "{}",
					ok: true,
				},
				clock,
			);
			const detail = await call(on().agents.getRun, { id: mine.id }, mcp);
			expect(detail).toMatchObject({
				id: mine.id,
				stepCount: 1,
				inputTokens: 10,
			});
			expect(detail.steps.map((s) => [s.number, s.kind, s.name, s.ok])).toEqual(
				[
					[1, "model", null, true],
					[2, "tool", "submissions.get", true],
				],
			);
			expect(detail.steps[1]?.createdAt).toBe(clock.toISOString());
			expect(
				(await failure(call(on().agents.getRun, { id: 99 }, page))).code,
			).toBe("NOT_FOUND");
		});

		test("listRuns is newest first, narrowed by agent or submission, with a limit, and shows no steps", async () => {
			const { sub, mine, other } = await seed();
			const r = on();
			const all = await call(r.agents.listRuns, { limit: 50 }, page);
			expect(all.runs.map((x) => x.id)).toEqual([other.id, mine.id]);
			expect("steps" in (all.runs[0] ?? {})).toBe(false);
			expect(
				(
					await call(
						r.agents.listRuns,
						{ agent: "answer-writer", limit: 50 },
						page,
					)
				).runs.map((x) => x.id),
			).toEqual([other.id]);
			expect(
				(
					await call(r.agents.listRuns, { submissionId: sub, limit: 50 }, page)
				).runs.map((x) => x.id),
			).toEqual([mine.id]);
			expect(
				(await call(r.agents.listRuns, { limit: 1 }, page)).runs,
			).toHaveLength(1);
		});

		test("cancelRun marks a running run cancelled and asks Temporal to stop it", async () => {
			const { mine } = await seed();
			clock = new Date("2026-11-22T12:05:00Z");
			const cancelled = await call(
				on().agents.cancelRun,
				{ id: mine.id },
				page,
			);
			expect(cancelled).toMatchObject({
				status: "cancelled",
				finishedAt: clock.toISOString(),
			});
			expect(canceller.cancelled).toEqual([mine.workflowId]);
		});

		test("cancelRun keeps the row cancelled when Temporal cannot be asked", async () => {
			const { mine } = await seed();
			const r = on({
				cancelAgentRun: async () => {
					throw new Error("Temporal is down");
				},
			});
			expect(
				(await call(r.agents.cancelRun, { id: mine.id }, page)).status,
			).toBe("cancelled");
		});

		test("cancelRun returns a run that has ended as it is, and asks nothing", async () => {
			const { mine } = await seed();
			await call(on().agents.cancelRun, { id: mine.id }, page);
			canceller.cancelled.length = 0;
			const again = await call(on().agents.cancelRun, { id: mine.id }, mcp);
			expect(again.status).toBe("cancelled");
			expect(canceller.cancelled).toEqual([]);
			expect(
				(await failure(call(on().agents.cancelRun, { id: 99 }, page))).code,
			).toBe("NOT_FOUND");
		});
	});

	describe("over HTTP, MCP and chat", () => {
		test("an agent's header is accepted as agent, so agents.run is refused and a read works", async () => {
			const app = createApp({
				...deps(true),
				allowedHosts: allowedHosts(4400),
			});
			const send = (path: string, method: string, body?: unknown) =>
				app.fetch(
					new Request(`${BASE}${path}`, {
						method,
						headers: {
							host: "localhost:4400",
							"content-type": "application/json",
							"x-exporter-started-by": "agent",
						},
						body: body === undefined ? undefined : JSON.stringify(body),
					}),
				);
			const refused = await send("/api/agents/answer-writer/runs", "POST", {
				inputs: [{ name: "question", value: "Why us?" }],
			});
			expect(refused.status).toBe(403);
			expect(starter.started).toEqual([]);
			const listed = await send("/api/agents", "GET");
			expect(listed.status).toBe(200);
			const body = (await listed.json()) as { enabled: boolean };
			expect(body.enabled).toBe(true);
		});

		test("MCP lists the six tools, and agents_run answers that agents are off when they are", async () => {
			const app = createApp({
				...deps(false),
				allowedHosts: allowedHosts(4400),
			});
			const client = new Client({ name: "agents-test", version: "0.0.0" });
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
					"agents_list",
					"agents_get",
					"agents_run",
					"agents_getRun",
					"agents_listRuns",
					"agents_cancelRun",
				]) {
					expect(names, name).toContain(name);
				}
				const listed = await client.callTool({
					name: "agents_list",
					arguments: {},
				});
				expect(listed.structuredContent).toMatchObject({ enabled: false });
				const refused = await client.callTool({
					name: "agents_run",
					arguments: { name: "answer-writer", inputs: [] },
				});
				expect(refused.isError).toBe(true);
				expect(JSON.stringify(refused.content)).toContain(
					"agents are turned off",
				);
			} finally {
				await client.close();
			}
		});

		test("the page's route runs an agent by name, and the routes do not clash", async () => {
			const app = createApp({
				...deps(true),
				allowedHosts: allowedHosts(4400),
			});
			const send = (path: string, method: string, body?: unknown) =>
				app.fetch(
					new Request(`${BASE}${path}`, {
						method,
						headers: {
							host: "localhost:4400",
							"content-type": "application/json",
							"x-exporter-started-by": "page",
						},
						body: body === undefined ? undefined : JSON.stringify(body),
					}),
				);
			const started = await send("/api/agents/answer-writer/runs", "POST", {
				inputs: [{ name: "question", value: "Why us?" }],
			});
			expect(started.status).toBe(200);
			const run = (await started.json()) as { id: number; status: string };
			expect(run.status).toBe("running");
			const one = await send(`/api/agents/runs/${run.id}`, "GET");
			expect(((await one.json()) as { steps: unknown[] }).steps).toEqual([]);
			const list = await send("/api/agents/runs?limit=5", "GET");
			expect(((await list.json()) as { runs: unknown[] }).runs).toHaveLength(1);
			const def = await send("/api/agents/answer-writer", "GET");
			expect(((await def.json()) as { name: string }).name).toBe(
				"answer-writer",
			);
			const cancelled = await send(
				`/api/agents/runs/${run.id}/cancel`,
				"POST",
				{},
			);
			expect(((await cancelled.json()) as { status: string }).status).toBe(
				"cancelled",
			);
		});
	});
});
