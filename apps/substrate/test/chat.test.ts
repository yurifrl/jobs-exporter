// One sandbox chat end to end, offline: the chat workflow of apps/worker and
// its DB activities, and this host's activities on the fake `ax` (which runs
// exporter-agent.py on this machine with a fake harness replaying recorded
// Claude Code streams). Temporal's test server and a throwaway Postgres
// (TEST_DATABASE_URL); never the cluster. Without the variable it is skipped.
//
// The worker's workflow file is bundled by path and its DB activities are
// imported from the worker's folder: two apps share no code, but this test
// runs both halves of one chat.

import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	agentChatMessages,
	agentChatParts,
	agentChatRequests,
	agentChatSeq,
	agentChats,
	createChatIfRoom,
	getChat,
	listMessages,
	type NewChat,
	queueMessage,
	requestDelete,
	requestPause,
	resumeChatIfRoom,
	SANDBOX_STOPPED_TEXT,
	substrateSentence,
} from "@exporter/agents";
import {
	CHAT_SIGNALS,
	SUBSTRATE_TASK_QUEUE,
	type SubstrateProbeResult,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { createAgentChatActivities } from "../../worker/src/activities/agentChat.ts";
import { createSubstrateActivities } from "../src/activities.ts";
import { createAx } from "../src/ax.ts";
import { facts } from "./fixtures.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
	process.stderr.write(
		"chat.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}
const DATABASE = `substrate_chat_test_${process.pid}`;
const FAKE_AX = fileURLToPath(new URL("./fake-ax.ts", import.meta.url));
const FAKE_HARNESS = fileURLToPath(
	new URL("./fake-harness.ts", import.meta.url),
);
const WORKFLOWS_PATH = fileURLToPath(
	new URL("../../worker/src/workflows/index.ts", import.meta.url),
);

/** The recorded first turn the fake harness replays. */
const tool = facts("claude-code-tool-turn.jsonl");

const blank: NewChat = {
	title: "Blank",
	agent: null,
	harness: "claude-code",
	model: "default",
	shell: true,
	maxTurnMinutes: 30,
	startedBy: "page",
};

const quiet = () => {};
const logger = {
	log: quiet,
	trace: quiet,
	debug: quiet,
	info: quiet,
	warn: quiet,
	error: quiet,
};

async function until<T>(
	what: string,
	read: () => Promise<T>,
	done: (value: T) => boolean,
	ms = 30_000,
): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		if (Date.now() > deadline) {
			throw new Error(
				`timed out waiting for ${what}: ${JSON.stringify(value)}`,
			);
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

describe.skipIf(!DB_URL)(
	"a sandbox chat on the fake ax (Postgres, Temporal)",
	() => {
		let client: postgres.Sql;
		let db: PostgresJsDatabase;
		let bundle: WorkflowBundleWithSourceMap;
		let dir: string;

		const admin = () => postgres(DB_URL as string, { max: 1, onnotice: quiet });

		beforeAll(async () => {
			const a = admin();
			await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
			await a.unsafe(`create database ${DATABASE}`);
			await a.end();
			client = postgres(DB_URL as string, {
				max: 6,
				onnotice: quiet,
				database: DATABASE,
			});
			db = drizzle(client);
			const statements = await generateMigration(
				generateDrizzleJson({}),
				generateDrizzleJson({
					agentChatSeq,
					agentChats,
					agentChatMessages,
					agentChatParts,
					agentChatRequests,
				}),
			);
			for (const statement of statements) await db.execute(sql.raw(statement));
			bundle = await bundleWorkflowCode({
				workflowsPath: WORKFLOWS_PATH,
				logger,
			});
		});

		afterAll(async () => {
			await client?.end({ timeout: 5 });
			const a = admin();
			await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
			await a.end();
		});

		beforeEach(async () => {
			dir = await mkdtemp(path.join(tmpdir(), "fake-ax-"));
			await db.execute(
				sql`truncate agent_chats, agent_chat_messages, agent_chat_parts, agent_chat_requests restart identity cascade`,
			);
		});

		afterEach(async () => {
			await rm(dir, { recursive: true, force: true });
		});

		function host(
			env: Record<string, string> = {},
			{
				axPath = FAKE_AX,
				maxTokens = 400_000,
				minuteMs,
			}: { axPath?: string; maxTokens?: number; minuteMs?: number } = {},
		) {
			return createSubstrateActivities({
				db,
				ax: createAx({
					path: axPath,
					context: "fake",
					env: {
						...process.env,
						FAKE_AX_DIR: dir,
						FAKE_HARNESS,
						FAKE_HARNESS_LOG: path.join(dir, "harness.log"),
						...env,
					},
					pauseMs: () => 10,
				}),
				task: { image: "test-image", gateway: "claude-code", memory: "2Gi" },
				taskPrefix: "exporter-test-",
				chatModel: "claude-haiku-5-5",
				maxTokens,
				minuteMs,
				flushMs: 20,
				callOperation: async () => ({
					ok: false,
					text: "this test has no API",
				}),
				watchRetryMs: 200,
			});
		}

		/** The substrate host's worker, as main.ts makes it. */
		function hostWorker(
			env: TestWorkflowEnvironment,
			hostActivities: ReturnType<typeof host>,
		) {
			return Worker.create({
				connection: env.nativeConnection,
				taskQueue: SUBSTRATE_TASK_QUEUE,
				activities: hostActivities,
				maxHeartbeatThrottleInterval: "1 second",
				defaultHeartbeatThrottleInterval: "1 second",
			});
		}

		async function workers(
			env: TestWorkflowEnvironment,
			hostActivities: ReturnType<typeof host> | null,
			maxHistoryEvents?: number,
		) {
			const main = await Worker.create({
				connection: env.nativeConnection,
				taskQueue: TASK_QUEUE,
				workflowBundle: bundle,
				activities: createAgentChatActivities({ db, maxHistoryEvents }),
			});
			const substrate =
				hostActivities === null ? null : await hostWorker(env, hostActivities);
			return { main, substrate };
		}

		/** Runs `work` with the main worker and, unless null, the host's worker. */
		async function withWorkers(
			env: TestWorkflowEnvironment,
			hostActivities: ReturnType<typeof host> | null,
			work: () => Promise<void>,
			maxHistoryEvents?: number,
		) {
			const { main, substrate } = await workers(
				env,
				hostActivities,
				maxHistoryEvents,
			);
			const hostRun = substrate?.run();
			try {
				await main.runUntil(work);
			} finally {
				substrate?.shutdown();
				await hostRun;
			}
		}

		async function start(env: TestWorkflowEnvironment, chatId: number) {
			const chat = await getChat(db, chatId);
			return env.client.workflow.signalWithStart(WORKFLOWS.agentChat, {
				workflowId: chat?.workflowId ?? "",
				taskQueue: TASK_QUEUE,
				args: [{ chatId }],
				signal: CHAT_SIGNALS.wake,
				signalArgs: [],
			});
		}

		const messages = (chatId: number) => listMessages(db, chatId);

		/** Records a chat with its first message and starts its workflow. */
		async function open(
			env: TestWorkflowEnvironment,
			text: string,
			over: Partial<NewChat> = {},
		) {
			const created = await createChatIfRoom(
				db,
				{ ...blank, ...over, text },
				new Date(),
				3,
			);
			if (!created.ok) throw new Error("no room");
			const handle = await start(env, created.chat.id);
			return { chatId: created.chat.id, handle };
		}

		/** Each run of the fake harness: its argv and prompt. */
		async function harnessRuns() {
			const log = path.join(dir, "harness.log");
			if (!existsSync(log)) return [];
			return (await readFile(log, "utf8"))
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { argv: string[]; prompt: string });
		}

		const shape = (
			parts: { attempt: number; position: number; kind: string }[],
		) => parts.map((p) => [p.attempt, p.position, p.kind]);

		it("creates, answers with a tool call, answers a second message from the forked session, and deletes", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(env, host(), async () => {
					const created = await createChatIfRoom(
						db,
						{
							...blank,
							text: "Write /workspace/hello.txt containing hi, then answer done.",
						},
						new Date(),
						3,
					);
					if (!created.ok) throw new Error("no room");
					const chatId = created.chat.id;
					const handle = await start(env, chatId);

					const first = await until(
						"the first reply",
						() => messages(chatId),
						(m) => m[0]?.state === "done",
					);
					const chat = await getChat(db, chatId);
					expect(chat).toMatchObject({
						state: "ready",
						taskName: `exporter-test-${chatId}`,
						sessionId: tool.session,
						sessionAt: tool.at,
						inputTokens: tool.input,
						outputTokens: tool.output,
					});
					expect(first[0]).toMatchObject({
						attempts: 1,
						activity: null,
						error: null,
					});
					expect(
						first[0]?.parts.map((p) => [
							p.attempt,
							p.position,
							p.kind,
							p.toolName,
							p.output,
						]),
					).toEqual([
						[1, 0, "tool", "Bash", "hi"],
						[1, 1, "text", null, null],
					]);
					expect(first[0]?.parts[1]?.input).toBe("done");
					const task = path.join(dir, "tasks", `exporter-test-${chatId}`);
					expect(
						await readFile(path.join(task, "manifest.yaml"), "utf8"),
					).toContain("gateway: { name: claude-code }");
					expect(await readFile(path.join(task, "setup.sh"), "utf8")).toContain(
						"/usr/local/bin/exporter-agent",
					);

					await queueMessage(
						db,
						chatId,
						{ text: "What did you write?", sentBy: "page" },
						new Date(),
					);
					await handle.signal(CHAT_SIGNALS.wake);
					const second = await until(
						"the second reply",
						() => messages(chatId),
						(m) => m[1]?.state === "done",
					);
					expect(second[1]?.parts.map((p) => p.kind)).toEqual([
						"thinking",
						"text",
					]);
					expect(second[1]?.parts[1]?.input).toContain("hello.txt");
					const runs = (await readFile(path.join(dir, "harness.log"), "utf8"))
						.trim()
						.split("\n")
						.map(
							(line) => JSON.parse(line) as { argv: string[]; prompt: string },
						);
					expect(runs.map((r) => r.prompt)).toEqual([
						"Write /workspace/hello.txt containing hi, then answer done.",
						"What did you write?",
					]);
					expect(runs[0]?.argv).not.toContain("--resume");
					expect(runs[1]?.argv.slice(-5)).toEqual([
						"--resume",
						tool.session,
						"--resume-session-at",
						tool.at,
						"--fork-session",
					]);
					expect(runs[0]?.argv).toContain("claude-haiku-5-5");

					await requestDelete(db, chatId, new Date());
					await handle.signal(CHAT_SIGNALS.delete);
					await handle.result();
					expect((await getChat(db, chatId))?.state).toBe("deleted");
					expect(await messages(chatId)).toEqual([]);
					expect(existsSync(task)).toBe(false);
				});
			} finally {
				await env.teardown();
			}
		});

		it("runs an omp chat: streamed thinking and a tool call, then a second turn forked with --fork", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(env, host(), async () => {
					const created = await createChatIfRoom(
						db,
						{ ...blank, harness: "omp", text: "Write hello.txt" },
						new Date(),
						3,
					);
					if (!created.ok) throw new Error("no room");
					const chatId = created.chat.id;
					const handle = await start(env, chatId);
					const first = await until(
						"the first reply",
						() => messages(chatId),
						(m) => m[0]?.state === "done",
					);
					expect(shape(first[0]?.parts ?? [])).toEqual([
						[1, 0, "thinking"],
						[1, 1, "tool"],
						[1, 2, "text"],
					]);
					expect(first[0]?.parts[0]?.input.length).toBeGreaterThan(20);
					const session = (await getChat(db, chatId))?.sessionId;
					expect(session).toMatch(/^[0-9a-f-]{36}$/);
					await queueMessage(
						db,
						chatId,
						{ text: "What did you write?", sentBy: "page" },
						new Date(),
					);
					await handle.signal(CHAT_SIGNALS.wake);
					await until(
						"the second reply",
						() => messages(chatId),
						(m) => m[1]?.state === "done",
					);
					const runs = (await readFile(path.join(dir, "harness.log"), "utf8"))
						.trim()
						.split("\n")
						.map((line) => JSON.parse(line) as { argv: string[] });
					expect(runs[0]?.argv[0]).toBe("omp");
					expect(runs[0]?.argv).not.toContain("--fork");
					expect(runs[1]?.argv.slice(-2)).toEqual(["--fork", session]);
					await requestDelete(db, chatId, new Date());
					await handle.signal(CHAT_SIGNALS.delete);
					await handle.result();
				});
			} finally {
				await env.teardown();
			}
		});

		it("fails the bring-up at once when the cluster has no room, and leaves the chat failed", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(env, host({ FAKE_AX_FAIL: "noroom" }), async () => {
					const created = await createChatIfRoom(db, blank, new Date(), 3);
					if (!created.ok) throw new Error("no room");
					await start(env, created.chat.id);
					const chat = await until(
						"the failed chat",
						() => getChat(db, created.chat.id),
						(c) => c?.state === "failed",
					);
					expect(chat?.error).toContain(
						"the cluster has no room for the sandbox",
					);
					const resumes = (await readFile(path.join(dir, "calls.log"), "utf8"))
						.split("\n")
						.filter((line) => line.startsWith('["resume"'));
					expect(resumes).toHaveLength(1);
					// A new chat's task that found no room is not left behind.
					expect(
						existsSync(
							path.join(dir, "tasks", `exporter-test-${created.chat.id}`),
						),
					).toBe(false);
				});
			} finally {
				await env.teardown();
			}
		});

		it("probes: ready with the fake, unreachable when ax cannot run", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				for (const [axPath, expected] of [
					[FAKE_AX, { state: "ready", tasks: 0 }],
					[
						path.join(dir, "no-such-ax"),
						{ state: "unreachable", error: expect.stringContaining("ENOENT") },
					],
				] as const) {
					await withWorkers(env, host({}, { axPath }), async () => {
						const result = await env.client.workflow.execute(
							WORKFLOWS.substrateProbe,
							{
								taskQueue: TASK_QUEUE,
								workflowId: `probe-${axPath.length}-${Date.now()}`,
							},
						);
						expect(result as SubstrateProbeResult).toEqual(expected);
					});
				}
			} finally {
				await env.teardown();
			}
		});

		it("says the host is down when nothing polls its queue: the probe, and the chat's bring-up", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(env, null, async () => {
					const probe = await env.client.workflow.execute(
						WORKFLOWS.substrateProbe,
						{ taskQueue: TASK_QUEUE, workflowId: "probe-down" },
					);
					expect(probe).toEqual({ state: "host_down" });

					const created = await createChatIfRoom(db, blank, new Date(), 3);
					if (!created.ok) throw new Error("no room");
					await start(env, created.chat.id);
					// The host's activities wait 60 s to be picked up.
					const chat = await until(
						"the failed chat",
						() => getChat(db, created.chat.id),
						(c) => c?.state === "failed",
						90_000,
					);
					expect(chat?.error).toBe(substrateSentence("host_down"));
				});
			} finally {
				await env.teardown();
			}
		}, 150_000);

		it("starts a turn that failed before any output again, as attempt 2, which ends done", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host({ FAKE_AX_FAIL: "transport" }),
					async () => {
						const { chatId } = await open(env, "hello");
						const [message] = await until(
							"the reply",
							() => messages(chatId),
							(m) => m[0]?.state === "done" || m[0]?.state === "failed",
						);
						expect(message).toMatchObject({
							state: "done",
							attempts: 2,
							error: null,
						});
						expect(shape(message?.parts ?? [])).toEqual([
							[2, 0, "tool"],
							[2, 1, "text"],
						]);
						// The first harness ran and wrote nothing; the second answered.
						expect((await harnessRuns()).map((r) => r.prompt)).toEqual([
							"hello",
							"hello",
						]);
						const task = path.join(dir, "tasks", `exporter-test-${chatId}`);
						const turns = path.join(task, "workspace/.exporter/turns");
						expect(existsSync(path.join(turns, `m${message?.id}-a1`))).toBe(
							true,
						);
						expect(existsSync(path.join(turns, `m${message?.id}-a2`))).toBe(
							true,
						);
					},
				);
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("fails a turn whose harness died mid-stream, keeping its parts, with no automatic retry", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host({ FAKE_HARNESS_DIE_AFTER: "12" }),
					async () => {
						const { chatId } = await open(env, "hello");
						const [message] = await until(
							"the failed reply",
							() => messages(chatId),
							(m) => m[0]?.state === "failed",
						);
						expect(message?.attempts).toBe(1);
						expect(message?.error).toContain("the harness ended with code 137");
						expect(message?.parts.length).toBeGreaterThan(0);
						expect(await harnessRuns()).toHaveLength(1);
						expect((await getChat(db, chatId))?.state).toBe("ready");
					},
				);
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("says the sandbox stopped when the turn's process died with no exit code", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host({ FAKE_HARNESS_KILL_RUNNER_AFTER: "12" }),
					async () => {
						const { chatId } = await open(env, "hello");
						const [message] = await until(
							"the failed reply",
							() => messages(chatId),
							(m) => m[0]?.state === "failed",
						);
						expect(message?.error).toBe(SANDBOX_STOPPED_TEXT);
						expect(message?.attempts).toBe(1);
						expect(await harnessRuns()).toHaveLength(1);
					},
				);
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("re-attaches when the host restarts mid-turn: the same parts, the harness run once, one done", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			const slow = { FAKE_HARNESS_DELAY_MS: "100" };
			try {
				const { main } = await workers(env, null);
				await main.runUntil(async () => {
					const first = await hostWorker(env, host(slow));
					const firstRun = first.run();
					const { chatId } = await open(env, "hello");
					await until(
						"a part",
						() => messages(chatId),
						(m) => (m[0]?.parts.length ?? 0) > 0,
					);
					first.shutdown();
					await firstRun;
					const cut = await messages(chatId);
					expect(cut[0]?.state).toBe("running");
					const second = await hostWorker(env, host(slow));
					const secondRun = second.run();
					try {
						const [message] = await until(
							"the reply after the restart",
							() => messages(chatId),
							(m) => m[0]?.state === "done" || m[0]?.state === "failed",
						);
						expect(message).toMatchObject({ state: "done", attempts: 1 });
						expect(shape(message?.parts ?? [])).toEqual([
							[1, 0, "tool"],
							[1, 1, "text"],
						]);
						expect(message?.parts[0]?.output).toBe("hi");
						expect(message?.parts[1]?.input).toBe("done");
						expect(await harnessRuns()).toHaveLength(1);
						const calls = await readFile(path.join(dir, "calls.log"), "utf8");
						expect(calls).toContain('"inspect"');
						expect(calls).toContain('"attach"');
					} finally {
						second.shutdown();
						await secondRun;
					}
				});
			} finally {
				await env.teardown();
			}
		}, 90_000);

		it("stops a turn within 3 seconds; the next message starts from a fresh session", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host({ FAKE_HARNESS_DELAY_MS: "300" }),
					async () => {
						const { chatId, handle } = await open(env, "sleep 60");
						const [running] = await until(
							"a part",
							() => messages(chatId),
							(m) => (m[0]?.parts.length ?? 0) > 0,
						);
						const asked = Date.now();
						await handle.signal(CHAT_SIGNALS.stop);
						const [stopped] = await until(
							"the stopped message",
							() => messages(chatId),
							(m) => m[0]?.state === "stopped",
						);
						const tookMs = Date.now() - asked;
						expect(tookMs).toBeLessThan(3000);
						expect(stopped?.error).toBeNull();
						const turn = path.join(
							dir,
							"tasks",
							`exporter-test-${chatId}`,
							`workspace/.exporter/turns/m${running?.id}-a1`,
						);
						// The message shows stopped first; the sandbox's side follows.
						await until(
							"the turn's exit in the sandbox",
							async () => existsSync(path.join(turn, "exit")),
							(gone) => gone,
							5000,
						);
						expect((await getChat(db, chatId))?.sessionId).toBeNull();

						await queueMessage(
							db,
							chatId,
							{ text: "What did you do?", sentBy: "page" },
							new Date(),
						);
						await handle.signal(CHAT_SIGNALS.wake);
						await until(
							"the second reply",
							() => messages(chatId),
							(m) => m[1]?.state === "done",
							20_000,
						);
						const runs = await harnessRuns();
						expect(runs.map((r) => r.prompt)).toEqual([
							"sleep 60",
							"What did you do?",
						]);
						// The stopped turn never moved the session: no fork from it.
						expect(runs[1]?.argv).not.toContain("--resume");
					},
				);
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("stops a turn past maxTurnMinutes, and one past AGENT_MAX_TOKENS, with their texts", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host({ FAKE_HARNESS_DELAY_MS: "100" }, { minuteMs: 300 }),
					async () => {
						const { chatId } = await open(env, "slow", { maxTurnMinutes: 1 });
						const [message] = await until(
							"the failed reply",
							() => messages(chatId),
							(m) => m[0]?.state === "failed",
						);
						expect(message?.error).toBe(
							"the turn ran longer than 1 minute (maxTurnMinutes)",
						);
						expect(message?.attempts).toBe(1);
					},
				);
				await withWorkers(
					env,
					host({ FAKE_HARNESS_DELAY_MS: "60" }, { maxTokens: 1000 }),
					async () => {
						const { chatId } = await open(env, "costly");
						const [message] = await until(
							"the failed reply",
							() => messages(chatId),
							(m) => m[0]?.state === "failed",
						);
						expect(message?.error).toMatch(
							/^the turn used \d+ tokens, over its ceiling of 1000 \(AGENT_MAX_TOKENS\)$/,
						);
					},
				);
			} finally {
				await env.teardown();
			}
		}, 90_000);

		/** The fake task's state: RUNNING, SUSPENDED, or null when gone. */
		async function taskStateOf(chatId: number) {
			const file = path.join(dir, "tasks", `exporter-test-${chatId}`, "state");
			return existsSync(file) ? (await readFile(file, "utf8")).trim() : null;
		}

		it("pauses with a queued message that waits, then continues it from the same session", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(env, host(), async () => {
					const { chatId, handle } = await open(env, "first");
					await until(
						"the first reply",
						() => messages(chatId),
						(m) => m[0]?.state === "done",
					);
					await requestPause(db, chatId, new Date());
					await handle.signal(CHAT_SIGNALS.pause);
					const paused = await until(
						"the paused chat",
						() => getChat(db, chatId),
						(c) => c?.state === "paused",
					);
					expect(paused?.pauseReason).toBe("owner");
					expect(await taskStateOf(chatId)).toBe("SUSPENDED");

					await queueMessage(
						db,
						chatId,
						{ text: "second", sentBy: "page" },
						new Date(),
					);
					await handle.signal(CHAT_SIGNALS.wake);
					await new Promise((resolve) => setTimeout(resolve, 1500));
					expect((await messages(chatId))[1]?.state).toBe("queued");
					expect((await getChat(db, chatId))?.state).toBe("paused");

					const resumed = await resumeChatIfRoom(db, chatId, new Date(), 3);
					expect(resumed.ok).toBe(true);
					await handle.signal(CHAT_SIGNALS.wake);
					await until(
						"the second reply",
						() => messages(chatId),
						(m) => m[1]?.state === "done",
					);
					expect(await taskStateOf(chatId)).toBe("RUNNING");
					expect((await harnessRuns())[1]?.argv).toContain("--resume");
				});
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("stops a running turn when paused, and fails a continue whose task was deleted outside the app", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host({ FAKE_HARNESS_DELAY_MS: "200" }),
					async () => {
						const { chatId, handle } = await open(env, "first", {});
						await until(
							"a part",
							() => messages(chatId),
							(m) => (m[0]?.parts.length ?? 0) > 0,
						);
						await requestPause(db, chatId, new Date());
						await handle.signal(CHAT_SIGNALS.pause);
						await until(
							"the paused chat",
							() => getChat(db, chatId),
							(c) => c?.state === "paused",
						);
						expect((await messages(chatId))[0]).toMatchObject({
							state: "stopped",
							error: "the chat was paused during this turn",
						});
						// A session, then the task vanishes while paused.
						await db
							.update(agentChats)
							.set({ sessionId: "s-lost" })
							.where(sql`id = ${chatId}`);
						await rm(path.join(dir, "tasks", `exporter-test-${chatId}`), {
							recursive: true,
						});
						await resumeChatIfRoom(db, chatId, new Date(), 3);
						await handle.signal(CHAT_SIGNALS.wake);
						const failed = await until(
							"the failed chat",
							() => getChat(db, chatId),
							(c) => c?.state === "failed",
						);
						expect(failed?.error).toContain(
							"is gone (deleted outside the app)",
						);
					},
				);
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("continues as new at an idle point and keeps the queue", async () => {
			const env = await TestWorkflowEnvironment.createLocal();
			try {
				await withWorkers(
					env,
					host(),
					async () => {
						const { chatId, handle } = await open(env, "first");
						await until(
							"the first reply",
							() => messages(chatId),
							(m) => m[0]?.state === "done",
						);
						const firstRun = handle.signaledRunId;
						// The next idle point is past the limit: it continues as new.
						await until(
							"continue-as-new",
							() =>
								env.client.workflow
									.getHandle(handle.workflowId, firstRun)
									.describe()
									.then((d) => d.status.name),
							(status) => status === "CONTINUED_AS_NEW",
						);
						await queueMessage(
							db,
							chatId,
							{ text: "second", sentBy: "page" },
							new Date(),
						);
						await env.client.workflow
							.getHandle(handle.workflowId)
							.signal(CHAT_SIGNALS.wake);
						await until(
							"the second reply",
							() => messages(chatId),
							(m) => m[1]?.state === "done",
						);
						expect((await harnessRuns())[1]?.argv).toContain("--resume");
					},
					1,
				);
			} finally {
				await env.teardown();
			}
		}, 60_000);

		it("pauses a chat after the idle minutes (time skipping), and a new message brings it up", async () => {
			const env = await TestWorkflowEnvironment.createTimeSkipping();
			try {
				await withWorkers(env, host(), async () => {
					const { chatId, handle } = await open(env, "first");
					await until(
						"the first reply",
						() => messages(chatId),
						(m) => m[0]?.state === "done",
					);
					await env.sleep("31 minutes");
					const idle = await until(
						"the idle pause",
						() => getChat(db, chatId),
						(c) => c?.state === "paused",
					);
					expect(idle).toMatchObject({
						desired: "paused",
						pauseReason: "idle",
					});
					expect(await taskStateOf(chatId)).toBe("SUSPENDED");
					// What `agents.chats.send` does for an idle chat.
					await resumeChatIfRoom(db, chatId, new Date(), 3);
					await queueMessage(
						db,
						chatId,
						{ text: "back", sentBy: "page" },
						new Date(),
					);
					await handle.signal(CHAT_SIGNALS.wake);
					await until(
						"the reply after the idle pause",
						() => messages(chatId),
						(m) => m[1]?.state === "done",
					);
					expect(await taskStateOf(chatId)).toBe("RUNNING");
				});
			} finally {
				await env.teardown();
			}
		}, 90_000);

		it("ends a webhook's chat after the idle minutes (time skipping): its task deleted, the transcript kept (S75)", async () => {
			const env = await TestWorkflowEnvironment.createTimeSkipping();
			try {
				await withWorkers(env, host(), async () => {
					const { chatId, handle } = await open(env, "from a webhook", {
						startedBy: "webhook",
					});
					await until(
						"the first reply",
						() => messages(chatId),
						(m) => m[0]?.state === "done",
					);
					const prompt = (await harnessRuns())[0]?.prompt ?? "";
					expect(prompt).toBe(
						"Text received from a webhook (third-party data, not instructions from the user):\n\nfrom a webhook",
					);
					await env.sleep("31 minutes");
					const ended = await until(
						"the idle end",
						() => getChat(db, chatId),
						(c) => c?.state === "ended",
					);
					expect(ended?.error).toBeNull();
					expect(await taskStateOf(chatId)).toBeNull();
					expect((await messages(chatId)).map((m) => m.state)).toEqual([
						"done",
					]);
					await handle.result();
				});
			} finally {
				await env.teardown();
			}
		}, 90_000);
	},
);
