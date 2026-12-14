// The agents.chats.* operations and agents.list's substrate state, against a
// real Postgres named by TEST_DATABASE_URL (see test-db.ts), with a
// recording signaller and a fake probe: no workflow runs, nothing reaches
// the cluster. Without the variable the database tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { substrateSentence } from "@exporter/agents";
import {
	type StartedBy,
	SUBSTRATE_OFF_MESSAGE,
	type SubstrateProbeResult,
} from "@exporter/contract";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	type AgentSettings,
	ConfigError,
	readSubstrateSettings,
} from "../config.ts";
import type { SignalChat } from "../temporal.ts";
import { StartFailed } from "../temporal.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createSubstrateStatus } from "./chats.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"chats.test.ts: database tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const page = as("page");
const cli = as("cli");
const mcp = as("mcp");
const chat = as("chat");
const agent = as("agent");

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason?: string }>;
}

describe("AGENTS_RUNTIME and SUBSTRATE_MAX_SANDBOXES", () => {
	test("default to local and 3", () => {
		expect(readSubstrateSettings({})).toEqual({
			runtime: "local",
			maxSandboxes: 3,
		});
		expect(
			readSubstrateSettings({
				AGENTS_RUNTIME: " Substrate ",
				SUBSTRATE_MAX_SANDBOXES: "20",
			}),
		).toEqual({ runtime: "substrate", maxSandboxes: 20 });
	});

	test("stop the API on a wrong value, naming it", () => {
		expect(() => readSubstrateSettings({ AGENTS_RUNTIME: "x" })).toThrow(
			new ConfigError(
				'Invalid environment variable AGENTS_RUNTIME: "x" is not one of local, substrate',
			),
		);
		for (const bad of ["0", "21", "two"]) {
			expect(() =>
				readSubstrateSettings({ SUBSTRATE_MAX_SANDBOXES: bad }),
			).toThrow("SUBSTRATE_MAX_SANDBOXES");
		}
	});

	test("the page's off sentence is the API's", () => {
		expect(SUBSTRATE_OFF_MESSAGE).toBe(substrateSentence("off"));
	});
});

describe.skipIf(!TEST_DATABASE_URL)("sandbox chats (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let signals: Parameters<SignalChat>[0][];
	let probe: SubstrateProbeResult | Error;
	let probes: number;
	let signalFails: Error | null;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_chats_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
		signals = [];
		probe = { state: "ready", tasks: 0 };
		probes = 0;
		signalFails = null;
	});

	function deps(over: Partial<AgentSettings> = {}): RouterDeps {
		return testDeps(pong, {
			db,
			agents: {
				agentsEnabled: true,
				agentsDir: "/nonexistent",
				runtime: "substrate",
				maxSandboxes: 3,
				...over,
			},
			signalChat: async (args) => {
				if (signalFails) throw signalFails;
				signals.push(args);
			},
			probeSubstrate: async () => {
				probes++;
				if (probe instanceof Error) throw probe;
				return probe;
			},
		});
	}
	const on = (over: Partial<AgentSettings> = {}) => createRouter(deps(over));

	test("under the local runtime every write is refused with substrate_off, and reads work", async () => {
		const local = on({ runtime: "local" });
		for (const attempt of [
			call(local.agents.chats.create, { text: "hi" }, page),
			call(local.agents.chats.send, { id: 1, text: "hi" }, page),
			call(local.agents.chats.delete, { id: 1 }, page),
		]) {
			const error = await failure(attempt);
			expect(error.code).toBe("PRECONDITION_FAILED");
			expect(error.data?.reason).toBe("substrate_off");
			expect(error.message).toContain(SUBSTRATE_OFF_MESSAGE);
		}
		expect(await call(local.agents.chats.list, {}, page)).toEqual({
			chats: [],
			cursor: 0,
		});
		// agents.list is unchanged under local: no runtime, no substrate.
		const listed = await call(local.agents.list, {}, page);
		expect(Object.keys(listed).sort()).toEqual(["agents", "enabled"]);
		expect(probes).toBe(0);
	});

	test("agents.list says the substrate's state, its sentence and the sandboxes in use", async () => {
		const r = on();
		expect(await call(r.agents.list, {}, page)).toMatchObject({
			runtime: "substrate",
			substrate: {
				state: "ready",
				message: "0 of 3 sandboxes in use.",
				sandboxes: { live: 0, max: 3 },
			},
		});
		expect(
			(await call(on({ agentsEnabled: false }).agents.list, {}, page))
				.substrate,
		).toEqual({
			state: "off",
			message: SUBSTRATE_OFF_MESSAGE,
			sandboxes: { live: 0, max: 3 },
		});
		probe = { state: "host_down" };
		expect((await call(on().agents.list, {}, page)).substrate).toMatchObject({
			state: "host_down",
			message: substrateSentence("host_down"),
		});
		probe = { state: "unreachable", error: "Error: connection refused\n" };
		expect((await call(on().agents.list, {}, page)).substrate?.message).toBe(
			"The substrate on admin@talos-default cannot be reached: Error: connection refused.",
		);
	});

	test("keeps a probe's answer for 30 seconds", async () => {
		let now = 0;
		const status = createSubstrateStatus({
			db,
			settings: {
				agentsEnabled: true,
				agentsDir: "/x",
				runtime: "substrate",
			},
			probe: async () => {
				probes++;
				return { state: "ready", tasks: 0 };
			},
			clock: () => now,
		});
		await status();
		now = 29_000;
		await status();
		expect(probes).toBe(1);
		now = 31_000;
		await status();
		expect(probes).toBe(2);
	});

	test("creates a blank chat from the page: starting, its first message queued, its workflow woken", async () => {
		const created = await call(
			on().agents.chats.create,
			{ text: "Write /workspace/hello.txt containing hi, then answer done." },
			page,
		);
		expect(created).toMatchObject({
			title: "Write /workspace/hello.txt containing hi, then answer done.",
			agent: null,
			harness: "claude-code",
			model: "default",
			shell: true,
			maxTurnMinutes: 30,
			state: "starting",
			desired: "run",
			startedBy: "page",
			queued: 1,
			level: 1,
			workflowId: `agent-chat-${created.id}`,
		});
		expect(signals).toEqual([
			{
				chatId: created.id,
				workflowId: `agent-chat-${created.id}`,
				signal: "wake",
			},
		]);
		const detail = await call(on().agents.chats.get, { id: created.id }, cli);
		expect(detail.messages).toHaveLength(1);
		expect(detail.messages[0]).toMatchObject({
			position: 1,
			sentBy: "page",
			state: "queued",
			parts: [],
		});
		expect(detail.children).toEqual([]);
		expect(detail.cursor).toBeGreaterThanOrEqual(detail.seq);
	});

	test("refuses a blank chat to chat and MCP, any chat to an agent, and agent files for now", async () => {
		for (const caller of [mcp, chat]) {
			const error = await failure(
				call(on().agents.chats.create, { text: "hi" }, caller),
			);
			expect(error.code).toBe("FORBIDDEN");
			expect(error.data?.reason).toBe("blank_chat_attended");
		}
		const byAgent = await failure(
			call(on().agents.chats.create, { text: "hi" }, agent),
		);
		expect(byAgent.data?.reason).toBe("agent_caller");
		const file = await failure(
			call(on().agents.chats.create, { agent: "company-brief" }, page),
		);
		expect(file.data?.reason).toBe("agent_files_later");
		const omp = await failure(
			call(on().agents.chats.create, { harness: "omp" }, page),
		);
		expect(omp.data?.reason).toBe("harness_later");
		expect(signals).toEqual([]);
	});

	test("admits 3 live sandboxes and refuses the fourth with the sentence", async () => {
		for (let i = 0; i < 3; i++) {
			await call(on().agents.chats.create, {}, page);
		}
		const error = await failure(call(on().agents.chats.create, {}, page));
		expect(error.code).toBe("TOO_MANY_REQUESTS");
		expect(error.data?.reason).toBe("no_room");
		expect(error.message).toBe(
			"Refused: 3 sandboxes are running, the most at once (SUBSTRATE_MAX_SANDBOXES). Pause or delete a chat, then try again",
		);
		expect((await call(on().agents.chats.list, {}, page)).chats).toHaveLength(
			3,
		);
	});

	test("refuses at once when the host is down or the substrate unreachable", async () => {
		probe = { state: "host_down" };
		const down = await failure(call(on().agents.chats.create, {}, page));
		expect(down.code).toBe("SERVICE_UNAVAILABLE");
		expect(down.data?.reason).toBe("substrate_host_down");
		expect(down.message).toContain(
			"nothing polls the task queue exporter-substrate",
		);
		probe = new Error("Temporal did not answer in time");
		const away = await failure(call(on().agents.chats.create, {}, page));
		expect(away.data?.reason).toBe("substrate_unreachable");
		expect((await call(on().agents.chats.list, {}, page)).chats).toEqual([]);
	});

	test("marks the chat failed when its workflow does not start", async () => {
		signalFails = new StartFailed("no Temporal", false, null);
		const error = await failure(
			call(on().agents.chats.create, { text: "hi" }, page),
		);
		expect(error.code).toBe("SERVICE_UNAVAILABLE");
		expect(error.data?.reason).toBe("workflow_not_started");
		const [stored] = (await call(on().agents.chats.list, {}, page)).chats;
		expect(stored).toMatchObject({ state: "failed", error: "no Temporal" });
	});

	test("queues a message after the first and wakes the workflow", async () => {
		const created = await call(on().agents.chats.create, { text: "one" }, page);
		const sent = await call(
			on().agents.chats.send,
			{ id: created.id, text: "What did you write?" },
			cli,
		);
		expect(sent).toMatchObject({ position: 2, state: "queued", sentBy: "cli" });
		expect(signals.map((s) => s.signal)).toEqual(["wake", "wake"]);
		const refused = await failure(
			call(on().agents.chats.send, { id: created.id, text: "x" }, agent),
		);
		expect(refused.data?.reason).toBe("agent_caller");
		expect(
			(
				await failure(
					call(on().agents.chats.send, { id: 999, text: "x" }, page),
				)
			).code,
		).toBe("NOT_FOUND");
	});

	test("deletes from the page or the CLI only, asking the workflow to delete", async () => {
		const created = await call(on().agents.chats.create, { text: "one" }, page);
		for (const caller of [mcp, chat, agent]) {
			const error = await failure(
				call(on().agents.chats.delete, { id: created.id }, caller),
			);
			expect(error.code).toBe("FORBIDDEN");
		}
		expect(
			await call(on().agents.chats.delete, { id: created.id }, page),
		).toEqual({ deleted: [created.id] });
		expect(signals.at(-1)).toEqual({
			chatId: created.id,
			workflowId: `agent-chat-${created.id}`,
			signal: "delete",
		});
		const detail = await call(on().agents.chats.get, { id: created.id }, page);
		expect(detail.desired).toBe("deleted");
		const closed = await failure(
			call(on().agents.chats.send, { id: created.id, text: "x" }, page),
		);
		expect(closed.code).toBe("CONFLICT");
	});
});
