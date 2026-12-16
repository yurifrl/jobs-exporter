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
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	finishMessage,
	listChats,
	listMessages,
	markIdle,
	markPaused,
	setChatState,
	startTurn,
	substrateSentence,
} from "@exporter/agents";
import {
	type StartedBy,
	SUBSTRATE_OFF_MESSAGE,
	type SubstrateProbeResult,
} from "@exporter/contract";
import { createSubmission } from "@exporter/submissions";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import {
	type AgentSettings,
	ConfigError,
	readSubstrateSettings,
} from "../config.ts";
import { allowedHosts } from "../origin.ts";
import type { SignalChat } from "../temporal.ts";
import { StartFailed } from "../temporal.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createSubstrateStatus, PROBE_GRACE_MS } from "./chats.ts";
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
const schedule = as("schedule");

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
			webhookToken: null,
		});
		expect(
			readSubstrateSettings({
				AGENTS_RUNTIME: " Substrate ",
				SUBSTRATE_MAX_SANDBOXES: "20",
			}),
		).toEqual({ runtime: "substrate", maxSandboxes: 20, webhookToken: null });
	});

	test("read AGENT_WEBHOOK_TOKEN: at least 32 characters, or off", () => {
		const token = "t".repeat(32);
		expect(
			readSubstrateSettings({ AGENT_WEBHOOK_TOKEN: token }).webhookToken,
		).toBe(token);
		expect(() =>
			readSubstrateSettings({ AGENT_WEBHOOK_TOKEN: "short" }),
		).toThrow(
			"Invalid environment variable AGENT_WEBHOOK_TOKEN: it must be at least 32 characters with no spaces",
		);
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

	/** Ends every unfinished message of a chat, as its turns would. */
	async function finishAll(chatId: number) {
		for (const message of await listMessages(db, chatId)) {
			if (message.state === "queued" || message.state === "running") {
				await finishMessage(db, message.id, { state: "done" }, new Date());
			}
		}
	}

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

	test("stays ready through a failed probe shortly after a passed one, and says so", async () => {
		let now = Date.parse("2026-12-14T10:00:00Z");
		let answer: SubstrateProbeResult = { state: "ready", tasks: 0 };
		const status = createSubstrateStatus({
			db,
			settings: { agentsEnabled: true, agentsDir: "/x", runtime: "substrate" },
			probe: async () => answer,
			clock: () => now,
		});
		expect((await status()).lastCheck).toBeUndefined();
		answer = {
			state: "unreachable",
			error: "timeout waiting for kubectl port-forward",
		};
		now += 60_000;
		const graced = await status();
		expect(graced.state).toBe("ready");
		expect(graced.lastCheck).toEqual({
			error:
				"The substrate on admin@talos-default cannot be reached: timeout waiting for kubectl port-forward.",
			lastReadyAt: "2026-12-14T10:00:00.000Z",
		});
		expect(graced.message).toBe(
			"0 of 3 sandboxes in use. The last check failed; one passed at 10:00:00 UTC. The substrate on admin@talos-default cannot be reached: timeout waiting for kubectl port-forward.",
		);
		// Failing for longer than the grace period is an outage.
		now += PROBE_GRACE_MS;
		const out = await status();
		expect(out.state).toBe("unreachable");
		expect(out.lastCheck).toBeUndefined();
		// A host that is down is said at once, grace or not.
		answer = { state: "ready", tasks: 0 };
		now += 31_000;
		await status();
		answer = { state: "host_down" };
		now += 31_000;
		expect((await status()).state).toBe("host_down");
		// With no passed probe before it, a failure is not graced.
		const fresh = createSubstrateStatus({
			db,
			settings: { agentsEnabled: true, agentsDir: "/x", runtime: "substrate" },
			probe: async () => ({ state: "unreachable", error: "no tunnel" }),
			clock: () => now,
		});
		expect((await fresh()).state).toBe("unreachable");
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

	test("refuses a blank chat to chat and MCP, and any chat to an agent", async () => {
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
		expect(signals).toEqual([]);
	});

	test("opens a blank omp chat from the page", async () => {
		const created = await call(
			on().agents.chats.create,
			{ harness: "omp", text: "hi" },
			page,
		);
		expect(created).toMatchObject({ harness: "omp", shell: true, queued: 1 });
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
	test("stops a chat's turn by signal, from any caller but an agent", async () => {
		const created = await call(on().agents.chats.create, { text: "one" }, page);
		for (const caller of [page, cli, mcp, chat]) {
			expect(
				await call(on().agents.chats.stop, { id: created.id }, caller),
			).toMatchObject({ id: created.id, state: "starting" });
		}
		expect(signals.filter((s) => s.signal === "stop")).toHaveLength(4);
		const refused = await failure(
			call(on().agents.chats.stop, { id: created.id }, agent),
		);
		expect(refused.data?.reason).toBe("agent_caller");
		signalFails = new Error("no Temporal");
		const unsent = await failure(
			call(on().agents.chats.stop, { id: created.id }, page),
		);
		expect(unsent.data?.reason).toBe("workflow_not_signalled");
		// A chat with no turn running or starting has nothing to stop.
		signalFails = null;
		signals = [];
		await setChatState(db, created.id, "ready", new Date());
		expect(
			await call(on().agents.chats.stop, { id: created.id }, page),
		).toMatchObject({ state: "ready" });
		expect(signals).toEqual([]);
	});

	test("retries a failed or stopped message from the page or the CLI only, at the end of the queue", async () => {
		const created = await call(on().agents.chats.create, { text: "one" }, page);
		const [first] = (
			await call(on().agents.chats.get, { id: created.id }, page)
		).messages;
		if (first === undefined) throw new Error("no message");
		await call(on().agents.chats.send, { id: created.id, text: "two" }, page);
		const early = await failure(
			call(
				on().agents.chats.retry,
				{ id: created.id, messageId: first.id },
				page,
			),
		);
		expect(early.code).toBe("BAD_REQUEST");
		expect(early.message).toContain(
			"only a failed or stopped message can be retried",
		);
		await startTurn(db, first.id, 1, new Date());
		await finishMessage(
			db,
			first.id,
			{ state: "failed", error: "boom" },
			new Date(),
		);
		for (const caller of [mcp, chat, agent]) {
			const error = await failure(
				call(
					on().agents.chats.retry,
					{ id: created.id, messageId: first.id },
					caller,
				),
			);
			expect(error.code).toBe("FORBIDDEN");
		}
		signals = [];
		const retried = await call(
			on().agents.chats.retry,
			{ id: created.id, messageId: first.id },
			page,
		);
		expect(retried).toMatchObject({
			id: first.id,
			position: 3,
			state: "queued",
			attempts: 1,
			error: null,
		});
		expect(signals.map((s) => s.signal)).toEqual(["wake"]);
		const missing = await failure(
			call(on().agents.chats.retry, { id: created.id, messageId: 999 }, cli),
		);
		expect(missing.code).toBe("NOT_FOUND");
	});
	test("pauses a live chat, continues it when there is room, and wakes an idle chat for a message", async () => {
		const created = await call(on().agents.chats.create, { text: "one" }, page);
		for (const caller of [page, mcp]) {
			expect(
				await call(on().agents.chats.pause, { id: created.id }, caller),
			).toMatchObject({ desired: "paused", pauseReason: "owner" });
		}
		expect(signals.filter((s) => s.signal === "pause")).toHaveLength(2);
		expect(
			(await failure(call(on().agents.chats.pause, { id: created.id }, agent)))
				.data?.reason,
		).toBe("agent_caller");
		// The workflow suspends it; a message to a chat the user paused waits.
		await markPaused(db, created.id, new Date());
		signals = [];
		const queued = await call(
			on().agents.chats.send,
			{ id: created.id, text: "later" },
			page,
		);
		expect(queued.state).toBe("queued");
		expect(
			(await call(on().agents.chats.get, { id: created.id }, page)).state,
		).toBe("paused");
		// Continue is refused while the sandboxes are full.
		for (let i = 0; i < 3; i++) await call(on().agents.chats.create, {}, page);
		const full = await failure(
			call(on().agents.chats.continue, { id: created.id }, page),
		);
		expect(full.code).toBe("TOO_MANY_REQUESTS");
		expect(full.data?.reason).toBe("no_room");
		expect(
			await call(
				on({ maxSandboxes: 5 }).agents.chats.continue,
				{ id: created.id },
				chat,
			),
		).toMatchObject({ state: "starting", desired: "run", pauseReason: null });
		expect(signals.at(-1)).toMatchObject({
			chatId: created.id,
			signal: "wake",
		});
		const again = await failure(
			call(
				on({ maxSandboxes: 5 }).agents.chats.continue,
				{ id: created.id },
				page,
			),
		);
		expect(again.data?.reason).toBe("not_paused");

		// Idle: a message brings it back up.
		await setChatState(db, created.id, "ready", new Date());
		await finishAll(created.id);
		expect(await markIdle(db, created.id, new Date())).toBe(true);
		await markPaused(db, created.id, new Date());
		await call(
			on({ maxSandboxes: 5 }).agents.chats.send,
			{ id: created.id, text: "wake up" },
			page,
		);
		expect(
			await call(on().agents.chats.get, { id: created.id }, page),
		).toMatchObject({ state: "starting", desired: "run" });
	});

	test("refuses to continue when the substrate is not ready", async () => {
		const created = await call(on().agents.chats.create, { text: "one" }, page);
		await call(on().agents.chats.pause, { id: created.id }, page);
		await markPaused(db, created.id, new Date());
		probe = { state: "host_down" };
		const down = await failure(
			call(on().agents.chats.continue, { id: created.id }, page),
		);
		expect(down.data?.reason).toBe("substrate_host_down");
	});

	describe("agent files in sandboxes", () => {
		let dir: string;

		beforeAll(async () => {
			dir = await mkdtemp(path.join(tmpdir(), "chats-agents-"));
			await writeFile(
				path.join(dir, "note-writer.yaml"),
				`name: note-writer
description: Writes a note on a submission
inputs:
  submissionId: { type: number, required: true }
harness: omp
shell: false
maxTurnMinutes: 12
tools: [submissions.get, submissions.update]
instructions: Write the note.
`,
			);
			await writeFile(
				path.join(dir, "submitter.yaml"),
				"name: submitter\ndescription: d\ntools: [submissions.submit]\ninstructions: i\n",
			);
			await writeFile(
				path.join(dir, "shell-helper.yaml"),
				"name: shell-helper\ndescription: d\nshell: true\ninstructions: i\n",
			);
			await writeFile(
				path.join(dir, "morning.yaml"),
				`name: morning
description: Scheduled and hooked
inputs:
  topic: { type: text, required: true }
schedule:
  cron: "0 8 * * 1-5"
  message: Prepare today's notes.
  inputs: { topic: interviews }
webhook: true
instructions: Do it.
`,
			);
		});

		afterAll(async () => {
			await rm(dir, { recursive: true, force: true });
		});

		const withFiles = (over: Partial<AgentSettings> = {}) =>
			on({ agentsDir: dir, ...over });

		test("creates a chat from a file: its tools, harness and instructions copied, the inputs as the first message", async () => {
			const submission = await createSubmission(
				db,
				{ title: "Platform engineer", companyName: "Acme", setBy: "user" },
				new Date(),
			);
			const created = await call(
				withFiles().agents.chats.create,
				{
					agent: "note-writer",
					inputs: [{ name: "submissionId", value: String(submission) }],
					text: "Keep it short.",
				},
				mcp,
			);
			expect(created).toMatchObject({
				agent: "note-writer",
				harness: "omp",
				shell: false,
				maxTurnMinutes: 12,
				submissionId: submission,
				startedBy: "mcp",
				title: "note-writer: Keep it short.",
				queued: 1,
			});
			const detail = await call(
				withFiles().agents.chats.get,
				{ id: created.id },
				page,
			);
			expect(detail.messages[0]?.text).toBe(
				`submissionId: ${submission}\n\nKeep it short.`,
			);
			expect(detail.requests).toEqual([]);
			const [row] = await listChats(db, {});
			expect(row?.tools).toEqual(["submissions.get", "submissions.update"]);
			expect(row?.instructions).toBe("Write the note.");
			expect(signals).toHaveLength(1);
		});

		test("refuses an invalid file, missing inputs, an unknown submission and another harness", async () => {
			const invalid = await failure(
				call(withFiles().agents.chats.create, { agent: "submitter" }, page),
			);
			expect(invalid.data?.reason).toBe("agent_invalid");
			expect(invalid.message).toContain("only for the page and the CLI");
			const missing = await failure(
				call(withFiles().agents.chats.create, { agent: "note-writer" }, page),
			);
			expect(missing.data?.reason).toBe("bad_inputs");
			const unknown = await failure(
				call(
					withFiles().agents.chats.create,
					{
						agent: "note-writer",
						inputs: [{ name: "submissionId", value: "999" }],
					},
					page,
				),
			);
			expect(unknown.code).toBe("NOT_FOUND");
			const harness = await failure(
				call(
					withFiles().agents.chats.create,
					{ agent: "shell-helper", harness: "omp" },
					page,
				),
			);
			expect(harness.data?.reason).toBe("harness_from_file");
			const none = await failure(
				call(withFiles().agents.chats.create, { agent: "nobody" }, page),
			);
			expect(none.code).toBe("NOT_FOUND");
			expect(signals).toEqual([]);
		});

		test("agents.run answers use_chats under substrate, and refuses a shell file under local", async () => {
			const substrate = await failure(
				call(
					withFiles().agents.run,
					{ name: "shell-helper", inputs: [] },
					page,
				),
			);
			expect(substrate.code).toBe("PRECONDITION_FAILED");
			expect(substrate.data?.reason).toBe("use_chats");
			expect(substrate.message).toContain("agents.chats.create");
			const local = await failure(
				call(
					withFiles({ runtime: "local" }).agents.run,
					{ name: "shell-helper", inputs: [] },
					page,
				),
			);
			expect(local.data?.reason).toBe("needs_sandbox");
			expect(local.message).toContain(
				'agent "shell-helper" needs a sandbox (shell: true); set AGENTS_RUNTIME=substrate',
			);
		});

		test("a schedule's chat takes its text and inputs from the file, and waits while the last one still runs (S75)", async () => {
			const created = await call(
				withFiles().agents.chats.create,
				{ agent: "morning" },
				schedule,
			);
			expect(created).toMatchObject({
				agent: "morning",
				startedBy: "schedule",
				title: "morning: Prepare today's notes.",
				queued: 1,
			});
			const detail = await call(
				withFiles().agents.chats.get,
				{ id: created.id },
				page,
			);
			expect(detail.messages[0]?.text).toBe(
				"topic: interviews\n\nPrepare today's notes.",
			);
			expect(detail.messages[0]?.sentBy).toBe("schedule");
			await setChatState(db, created.id, "working", new Date());
			const again = await failure(
				call(withFiles().agents.chats.create, { agent: "morning" }, schedule),
			);
			expect(again.code).toBe("CONFLICT");
			expect(again.data?.reason).toBe("still_running");
			// Once it is idle, the next one starts.
			await setChatState(db, created.id, "ready", new Date());
			await finishAll(created.id);
			const next = await call(
				withFiles().agents.chats.create,
				{ agent: "morning" },
				schedule,
			);
			expect(next.id).not.toBe(created.id);
			// A file with no schedule has nothing to start on its own.
			const none = await failure(
				call(
					withFiles().agents.chats.create,
					{ agent: "shell-helper" },
					schedule,
				),
			);
			expect(none.data?.reason).toBe("no_schedule");
		});

		describe("the webhook (S75)", () => {
			const TOKEN = "w".repeat(40);
			const hook = (
				name: string,
				body: unknown,
				headers: Record<string, string> = {
					authorization: `Bearer ${TOKEN}`,
				},
			) =>
				new Request(`http://127.0.0.1:4400/hooks/agents/${name}`, {
					method: "POST",
					headers: {
						host: "127.0.0.1:4400",
						"content-type": "application/json",
						...headers,
					},
					body: JSON.stringify(body),
				});
			const app = (over: Partial<AgentSettings> = {}) =>
				createApp({
					...deps({ agentsDir: dir, webhookToken: TOKEN, ...over }),
					allowedHosts: allowedHosts(4400),
				});

			test("starts a chat as webhook and answers 202 with its link", async () => {
				const response = await app().fetch(
					hook("morning", {
						text: "New mail arrived.",
						inputs: { topic: "mail" },
					}),
				);
				expect(response.status).toBe(202);
				const body = (await response.json()) as { chatId: number; url: string };
				expect(body.url).toBe(`http://127.0.0.1:4400/#agents/${body.chatId}`);
				const detail = await call(
					withFiles().agents.chats.get,
					{ id: body.chatId },
					page,
				);
				expect(detail).toMatchObject({
					startedBy: "webhook",
					agent: "morning",
				});
				expect(detail.messages[0]).toMatchObject({
					sentBy: "webhook",
					text: "topic: mail\n\nNew mail arrived.",
				});
				expect(signals).toHaveLength(1);
			});

			test("answers 401, 404, 400, 429 and 503 as the design lists", async () => {
				const a = app();
				expect((await a.fetch(hook("morning", { text: "x" }, {}))).status).toBe(
					401,
				);
				expect(
					(
						await a.fetch(
							hook("morning", { text: "x" }, { authorization: "Bearer nope" }),
						)
					).status,
				).toBe(401);
				// A file without `webhook: true`, and one that does not exist.
				expect(
					(await a.fetch(hook("shell-helper", { text: "x" }))).status,
				).toBe(404);
				expect((await a.fetch(hook("nobody", { text: "x" }))).status).toBe(404);
				expect((await a.fetch(hook("morning", { text: "" }))).status).toBe(400);
				expect(
					(
						await a.fetch(
							hook("morning", { text: "x", inputs: { other: "y" } }),
						)
					).status,
				).toBe(400);
				expect(
					(await a.fetch(hook("morning", { text: "x".repeat(20_001) }))).status,
				).toBe(400);
				// A body over 64 KB with no Content-Length (streamed) is refused
				// without reading it all; a malformed name is not found.
				const big = new ReadableStream<Uint8Array>({
					pull(controller) {
						controller.enqueue(new Uint8Array(16 * 1024).fill(32));
					},
				});
				const streamed = await a.fetch(
					new Request("http://127.0.0.1:4400/hooks/agents/morning", {
						method: "POST",
						headers: {
							host: "127.0.0.1:4400",
							authorization: `Bearer ${TOKEN}`,
						},
						body: big,
					}),
				);
				expect(streamed.status).toBe(400);
				expect((await a.fetch(hook("%E0", { text: "x" }))).status).toBe(404);
				// The substrate out of reach: 503 with the sentence.
				probe = { state: "host_down" };
				const down = await app().fetch(
					hook("morning", { text: "x", inputs: { topic: "t" } }),
				);
				expect(down.status).toBe(503);
				expect(((await down.json()) as { reason: string }).reason).toBe(
					"substrate_host_down",
				);
				// Off: no token, or the local runtime.
				const off = await app({ webhookToken: null }).fetch(
					hook("morning", { text: "x" }),
				);
				expect(off.status).toBe(404);
				expect(await off.text()).toContain("webhooks are off");
				expect(
					(
						await app({ runtime: "local" }).fetch(
							hook("morning", { text: "x", inputs: { topic: "t" } }),
						)
					).status,
				).toBe(503);
				expect(signals).toEqual([]);
			});

			test("takes at most 30 calls an hour per agent, and refuses when there is no room", async () => {
				const a = app({ maxSandboxes: 1 });
				const first = await a.fetch(
					hook("morning", { text: "one", inputs: { topic: "t" } }),
				);
				expect(first.status).toBe(202);
				const full = await a.fetch(
					hook("morning", { text: "two", inputs: { topic: "t" } }),
				);
				expect(full.status).toBe(429);
				expect(((await full.json()) as { reason: string }).reason).toBe(
					"no_room",
				);
				for (let i = 2; i < 30; i++) {
					await a.fetch(hook("morning", { text: "x", inputs: { topic: "t" } }));
				}
				const rate = await a.fetch(
					hook("morning", { text: "x", inputs: { topic: "t" } }),
				);
				expect(rate.status).toBe(429);
				expect(((await rate.json()) as { reason: string }).reason).toBe("rate");
			});
		});

		test("agents.list shows the sandbox fields", async () => {
			const listed = await call(withFiles().agents.list, {}, page);
			expect(
				listed.agents.find((agent) => agent.name === "note-writer"),
			).toMatchObject({ harness: "omp", shell: false, maxTurnMinutes: 12 });
			expect(
				listed.agents.find((agent) => agent.name === "morning"),
			).toMatchObject({
				schedule: {
					cron: "0 8 * * 1-5",
					message: "Prepare today's notes.",
					inputs: [{ name: "topic", value: "interviews" }],
				},
				webhook: true,
			});
		});
	});
});
