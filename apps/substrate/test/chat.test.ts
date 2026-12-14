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

		function host(env: Record<string, string> = {}, axPath = FAKE_AX) {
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
				flushMs: 20,
			});
		}

		async function workers(
			env: TestWorkflowEnvironment,
			hostActivities: ReturnType<typeof host> | null,
		) {
			const main = await Worker.create({
				connection: env.nativeConnection,
				taskQueue: TASK_QUEUE,
				workflowBundle: bundle,
				activities: createAgentChatActivities({ db }),
			});
			const substrate =
				hostActivities === null
					? null
					: await Worker.create({
							connection: env.nativeConnection,
							taskQueue: SUBSTRATE_TASK_QUEUE,
							activities: hostActivities,
							maxHeartbeatThrottleInterval: "1 second",
							defaultHeartbeatThrottleInterval: "1 second",
						});
			return { main, substrate };
		}

		/** Runs `work` with the main worker and, unless null, the host's worker. */
		async function withWorkers(
			env: TestWorkflowEnvironment,
			hostActivities: ReturnType<typeof host> | null,
			work: () => Promise<void>,
		) {
			const { main, substrate } = await workers(env, hostActivities);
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
					await withWorkers(env, host({}, axPath), async () => {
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
	},
);
