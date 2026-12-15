// Requests from a sandbox, offline (slice 6): the in-sandbox MCP server and
// spool under python3 on this machine, the host's operation check, and the
// host's request handling against a throwaway Postgres (TEST_DATABASE_URL)
// with the fake `ax`. Never the cluster, never the API: operation calls go to
// a recording fetch.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
	listRequests,
	nameTask,
	recordRequest,
	type StoredChat,
} from "@exporter/agents";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Ax, createAx } from "../src/ax.ts";
import {
	createOperationCaller,
	operationTools,
	refusalOf,
} from "../src/operations.ts";
import {
	handleRequest,
	INTERRUPTED_TEXT,
	parseRequest,
	type RequestDeps,
	watchRequests,
} from "../src/requests.ts";
import { setupScript } from "../src/sandbox/setup.ts";

const AGENT = fileURLToPath(
	new URL("../src/sandbox/exporter-agent.py", import.meta.url),
);
const FAKE_AX = fileURLToPath(new URL("./fake-ax.ts", import.meta.url));
const hasPython = (() => {
	try {
		return spawnSync("python3", ["--version"]).status === 0;
	} catch {
		return false;
	}
})();
const DB_URL = process.env.TEST_DATABASE_URL;
const quiet = () => {};

async function until<T>(
	what: string,
	read: () => Promise<T> | T,
	done: (value: T) => boolean,
	ms = 15_000,
): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

describe("the operations an agent may call", () => {
	it("refuses attended operations and agents.* whatever a file lists", () => {
		expect(refusalOf("submissions.submit")).toBe(
			"submissions.submit is not an operation an agent may call",
		);
		expect(refusalOf("agents.chats.create")).toContain("not an operation");
		expect(refusalOf("submissions.nothing")).toContain("not an operation");
		expect(refusalOf("submissions.get")).toBeUndefined();
	});

	it("lists a chat's tools with their schemas, leaving refused ones out", () => {
		const tools = operationTools([
			"submissions.get",
			"submissions.submit",
			"agents.run",
		]);
		expect(tools.map((tool) => tool.name)).toEqual(["submissions_get"]);
		expect(tools[0]?.inputSchema).toMatchObject({ type: "object" });
		expect(tools[0]?.description).not.toBe("");
	});

	it("calls the API as agent only for a listed, allowed operation", async () => {
		const sent: { url: string; headers: Headers }[] = [];
		const call = createOperationCaller({
			apiUrl: "http://127.0.0.1:4999",
			fetch: async (input, init) => {
				sent.push({
					url: String(input),
					headers: new Headers(init?.headers),
				});
				return Response.json({ id: 7, title: "Platform engineer" });
			},
		});
		// Not listed (a blank chat lists nothing): no request.
		expect(await call([], "submissions_get", { id: 7 })).toEqual({
			ok: false,
			text: "submissions_get is not a tool of this agent: it may call only the operations its file lists",
		});
		// Listed but attended, or agents.*: refused by the host, no request.
		expect(
			await call(["submissions.submit"], "submissions_submit", { id: 7 }),
		).toEqual({
			ok: false,
			text: "submissions.submit is not an operation an agent may call",
		});
		expect(
			(await call(["agents.chats.create"], "agents_chats_create", {})).ok,
		).toBe(false);
		expect(sent).toEqual([]);
		const answer = await call(["submissions.get"], "submissions_get", {
			id: 7,
		});
		expect(answer).toEqual({
			ok: true,
			text: '{"id":7,"title":"Platform engineer"}',
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]?.url).toBe("http://127.0.0.1:4999/api/submissions/7");
		expect(sent[0]?.headers.get("x-exporter-started-by")).toBe("agent");
	});

	it("gives the API's refusal to the agent as the tool's error", async () => {
		const call = createOperationCaller({
			apiUrl: "http://127.0.0.1:4999",
			fetch: async () =>
				Response.json(
					{ code: "FORBIDDEN", status: 403, message: "Refused: AI caller" },
					{ status: 403 },
				),
		});
		expect(
			await call(["submissions.get"], "submissions_get", { id: 1 }),
		).toEqual({ ok: false, text: "FORBIDDEN: Refused: AI caller" });
	});
});

describe("the setup script", () => {
	it("installs the chat's tools and the MCP config, and makes the spool as the agent", () => {
		const tools = operationTools(["submissions.get"]);
		const script = setupScript({ harnessSetup: "echo harness", tools });
		expect(script).toContain(
			Buffer.from(JSON.stringify(tools)).toString("base64"),
		);
		expect(script).toContain("/usr/local/share/exporter/tools.json");
		expect(script).toContain("/usr/local/share/exporter/mcp.json");
		expect(script).toMatch(
			/setpriv --reuid 1000 .* mkdir -p \/workspace\/\.exporter\/turns \/workspace\/\.exporter\/req \/workspace\/\.exporter\/res/,
		);
		expect(script.trimEnd().endsWith("echo harness")).toBe(true);
	});
});

describe("request lines", () => {
	it("reads only well-formed requests with a UUID", () => {
		const id = "0b0c3a8e-6f1e-4e0a-9d7a-2f1d9c2b8a11";
		expect(
			parseRequest(
				JSON.stringify({
					type: "request",
					id,
					tool: "submissions_get",
					arguments: { id: 1 },
				}),
			),
		).toEqual({ id, tool: "submissions_get", arguments: { id: 1 } });
		expect(parseRequest('{"type":"tick"}')).toBeNull();
		expect(
			parseRequest(JSON.stringify({ type: "request", id: "../x", tool: "t" })),
		).toBeNull();
		expect(parseRequest("not json")).toBeNull();
	});
});

describe.skipIf(!hasPython)(
	"exporter-agent mcp and the spool (python3)",
	() => {
		let root: string;

		beforeEach(async () => {
			root = await mkdtemp(path.join(tmpdir(), "exporter-agent-"));
			const share = path.join(root, "usr/local/share/exporter");
			await mkdir(share, { recursive: true });
			await mkdir(path.join(root, "workspace/.exporter/req"), {
				recursive: true,
			});
			await mkdir(path.join(root, "workspace/.exporter/res"), {
				recursive: true,
			});
			await writeFile(
				path.join(share, "tools.json"),
				JSON.stringify(operationTools(["submissions.get"])),
			);
		});

		it("answers initialize and tools/list, and turns a tools/call into a request the host answers", async () => {
			const child = spawn("python3", [AGENT, "mcp"], {
				env: { ...process.env, EXPORTER_AGENT_ROOT: root },
				stdio: ["pipe", "pipe", "inherit"],
			});
			const replies: Record<string, unknown>[] = [];
			let buffer = "";
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				buffer += chunk;
				let nl = buffer.indexOf("\n");
				while (nl >= 0) {
					replies.push(JSON.parse(buffer.slice(0, nl)));
					buffer = buffer.slice(nl + 1);
					nl = buffer.indexOf("\n");
				}
			});
			const send = (message: unknown) =>
				child.stdin.write(`${JSON.stringify(message)}\n`);
			try {
				send({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: { protocolVersion: "2025-06-18", capabilities: {} },
				});
				send({ jsonrpc: "2.0", method: "notifications/initialized" });
				send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
				await until(
					"two replies",
					() => replies.length,
					(n) => n >= 2,
				);
				expect(replies[0]).toMatchObject({
					id: 1,
					result: {
						protocolVersion: "2025-06-18",
						capabilities: { tools: {} },
						serverInfo: { name: "exporter" },
					},
				});
				const listed = (replies[1] as { result: { tools: { name: string }[] } })
					.result.tools;
				expect(listed.map((tool) => tool.name)).toEqual(["submissions_get"]);

				send({
					jsonrpc: "2.0",
					id: 3,
					method: "tools/call",
					params: { name: "submissions_get", arguments: { id: 4 } },
				});
				send({
					jsonrpc: "2.0",
					id: 4,
					method: "tools/call",
					params: { name: "not_listed", arguments: {} },
				});
				// The unknown tool is refused at once; the listed one waits for the host.
				await until(
					"the refusal",
					() => replies.length,
					(n) => n >= 3,
				);
				expect(replies[2]).toMatchObject({ id: 4, error: { code: -32602 } });
				const req = path.join(root, "workspace/.exporter/req");
				const [file] = await until(
					"the request file",
					async () =>
						(await import("node:fs/promises"))
							.readdir(req)
							.then((names) => names.filter((name) => name.endsWith(".json"))),
					(names) => names.length === 1,
				);
				const request = JSON.parse(
					await readFile(path.join(req, file as string), "utf8"),
				);
				expect(request).toMatchObject({
					tool: "submissions_get",
					arguments: { id: 4 },
				});
				expect(`${request.id}.json`).toBe(file);
				// The host answers through `respond`.
				const answer = Buffer.from(
					JSON.stringify({ ok: true, text: '{"id":4}' }),
				).toString("base64");
				const responded = spawnSync(
					"python3",
					[AGENT, "respond", request.id, answer],
					{
						env: { ...process.env, EXPORTER_AGENT_ROOT: root },
					},
				);
				expect(responded.status).toBe(0);
				await until(
					"the call's answer",
					() => replies.length,
					(n) => n >= 4,
				);
				expect(replies[3]).toEqual({
					jsonrpc: "2.0",
					id: 3,
					result: {
						content: [{ type: "text", text: '{"id":4}' }],
						isError: false,
					},
				});
			} finally {
				child.kill();
				await rm(root, { recursive: true, force: true });
			}
		});

		it("respond refuses an ID that is not a UUID", () => {
			const said = spawnSync("python3", [AGENT, "respond", "../../x", "e30="], {
				env: { ...process.env, EXPORTER_AGENT_ROOT: root },
			});
			expect(said.status).not.toBe(0);
		});
	},
);

describe.skipIf(!DB_URL || !hasPython)(
	"the host's request handling (Postgres, fake ax)",
	() => {
		const DATABASE = `substrate_requests_test_${process.pid}`;
		let client: postgres.Sql;
		let db: PostgresJsDatabase;
		let dir: string;
		let chat: StoredChat;
		let ax: Ax;
		let calls: { allowed: readonly string[]; tool: string; input: unknown }[];
		const admin = () => postgres(DB_URL as string, { max: 1, onnotice: quiet });

		beforeAll(async () => {
			const a = admin();
			await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
			await a.unsafe(`create database ${DATABASE}`);
			await a.end();
			client = postgres(DB_URL as string, {
				max: 4,
				onnotice: quiet,
				database: DATABASE,
			});
			db = drizzle(client);
			for (const statement of await generateMigration(
				generateDrizzleJson({}),
				generateDrizzleJson({
					agentChatSeq,
					agentChats,
					agentChatMessages,
					agentChatParts,
					agentChatRequests,
				}),
			)) {
				await db.execute(sql.raw(statement));
			}
		});

		afterAll(async () => {
			await client?.end({ timeout: 5 });
			const a = admin();
			await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
			await a.end();
		});

		beforeEach(async () => {
			await db.execute(
				sql`truncate agent_chats, agent_chat_messages, agent_chat_parts, agent_chat_requests restart identity cascade`,
			);
			dir = await mkdtemp(path.join(tmpdir(), "fake-ax-"));
			const created = await createChatIfRoom(
				db,
				{
					title: "note writer",
					agent: "note-writer",
					harness: "claude-code",
					model: "default",
					shell: false,
					maxTurnMinutes: 30,
					tools: ["submissions.get"],
					startedBy: "page",
				},
				new Date(),
				3,
			);
			if (!created.ok) throw new Error("no room");
			const taskName = await nameTask(db, created.chat.id, "exporter-test-1");
			chat = { ...created.chat, taskName };
			// The fake task, running, with the spool a bring-up makes.
			const task = path.join(dir, "tasks", taskName);
			for (const folder of ["req", "res", "turns"]) {
				await mkdir(path.join(task, "workspace/.exporter", folder), {
					recursive: true,
				});
			}
			await writeFile(path.join(task, "state"), "RUNNING");
			ax = createAx({
				path: FAKE_AX,
				context: "fake",
				env: {
					...process.env,
					FAKE_AX_DIR: dir,
					EXPORTER_AGENT_TICK: "0.2",
				},
				pauseMs: () => 10,
			});
			calls = [];
		});

		const deps = (over: Partial<RequestDeps> = {}): RequestDeps => ({
			db,
			ax,
			callOperation: async (allowed, tool, input) => {
				calls.push({ allowed, tool, input });
				return { ok: true, text: `ran ${tool}` };
			},
			inFlight: new Set(),
			retryMs: 50,
			...over,
		});

		const resFile = (id: string) =>
			path.join(
				dir,
				"tasks",
				chat.taskName as string,
				"workspace/.exporter/res",
				`${id}.json`,
			);

		it("runs a call once, records it, and writes the answer back", async () => {
			const id = crypto.randomUUID();
			await handleRequest(deps(), chat, {
				id,
				tool: "submissions_get",
				arguments: { id: 3 },
			});
			expect(calls).toEqual([
				{
					allowed: ["submissions.get"],
					tool: "submissions_get",
					input: { id: 3 },
				},
			]);
			expect(JSON.parse(await readFile(resFile(id), "utf8"))).toEqual({
				ok: true,
				text: "ran submissions_get",
			});
			const [row] = await listRequests(db, chat.id);
			expect(row).toMatchObject({
				requestId: id,
				kind: "call",
				name: "submissions_get",
				request: '{"id":3}',
				state: "answered",
				ok: true,
				answer: "ran submissions_get",
			});
			// Listed again (a watcher reconnect, a new host): answered from the
			// row, not run again.
			await rm(resFile(id));
			await handleRequest(deps(), chat, {
				id,
				tool: "submissions_get",
				arguments: { id: 3 },
			});
			expect(calls).toHaveLength(1);
			expect(JSON.parse(await readFile(resFile(id), "utf8")).text).toBe(
				"ran submissions_get",
			);
		});

		it("answers a call a stopped host left handling as maybe applied, without running it", async () => {
			const id = crypto.randomUUID();
			await recordRequest(
				db,
				{
					chatId: chat.id,
					requestId: id,
					kind: "call",
					name: "submissions_get",
					request: "{}",
				},
				new Date(),
			);
			await handleRequest(deps(), chat, {
				id,
				tool: "submissions_get",
				arguments: {},
			});
			expect(calls).toEqual([]);
			expect(JSON.parse(await readFile(resFile(id), "utf8"))).toEqual({
				ok: false,
				text: INTERRUPTED_TEXT,
			});
			expect((await listRequests(db, chat.id))[0]?.state).toBe("answered");
		});

		it("refuses the subagent tools when the host has none", async () => {
			const id = crypto.randomUUID();
			await handleRequest(deps(), chat, {
				id,
				tool: "agents_start",
				arguments: { task: "x" },
			});
			expect(calls).toEqual([]);
			expect(JSON.parse(await readFile(resFile(id), "utf8")).ok).toBe(false);
			expect((await listRequests(db, chat.id))[0]?.kind).toBe("agents_start");
		});

		it("follows the spool over the fake ax: a request file the agent writes is answered", async () => {
			const controller = new AbortController();
			const watching = watchRequests(deps(), chat.id, {
				heartbeat: () => undefined,
				signal: controller.signal,
			}).catch(() => undefined);
			try {
				const id = crypto.randomUUID();
				const req = path.join(
					dir,
					"tasks",
					chat.taskName as string,
					"workspace/.exporter/req",
				);
				await writeFile(
					path.join(req, `${id}.json`),
					JSON.stringify({ id, tool: "submissions_get", arguments: { id: 9 } }),
				);
				await until("the answer file", () => existsSync(resFile(id)), Boolean);
				expect(calls).toEqual([
					{
						allowed: ["submissions.get"],
						tool: "submissions_get",
						input: { id: 9 },
					},
				]);
				// The caller is the chat whose spool it came from: a request that
				// names another chat changes nothing.
				const other = crypto.randomUUID();
				await writeFile(
					path.join(req, `${other}.json`),
					JSON.stringify({
						id: other,
						tool: "submissions_get",
						arguments: { id: 1 },
						chatId: 999,
					}),
				);
				await until(
					"the second answer",
					() => existsSync(resFile(other)),
					Boolean,
				);
				expect(
					(await listRequests(db, chat.id)).map((r) => r.requestId),
				).toEqual([id, other]);
			} finally {
				controller.abort();
				await watching;
			}
		});
	},
);
