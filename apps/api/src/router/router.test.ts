import { describe, expect, spyOn, test } from "bun:test";
import {
	contract,
	costly,
	effectOf,
	listProcedures,
	NoInput,
	read,
	STARTED_BY_HEADER,
	type StartedBy,
	write,
} from "@exporter/contract";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnyContractRouter } from "@orpc/contract";
import { call, implement, ORPCError } from "@orpc/server";
import { MockLanguageModelV4 } from "ai/test";
import * as z from "zod";
import { API_PREFIX, createApiHandler, createApp } from "../app.ts";
import {
	chatTools,
	handleChat,
	MAX_CHAT_STEPS,
	type ToolCallLog,
} from "../chat.ts";
import { handleMcp, withCauses } from "../mcp.ts";
import { allowedHosts } from "../origin.ts";
import { BadWorkerAnswer, type RunPing } from "../temporal.ts";
import { testDeps } from "../test-deps.ts";
import {
	type Admit,
	type ApiContext,
	admitNothing,
	effectGate,
} from "./base.ts";
import { createRouter, listImplemented } from "./index.ts";

const BASE = "http://localhost:4400";
const HOST = { host: "localhost:4400" };

/** Every procedure in the contract. The three "reachable" tests loop on it. */
const procedures = listProcedures(contract);
/** The chat and MCP tools: every procedure a person need not call. */
const agentProcedures = procedures.filter(
	(p) => p.procedure["~orpc"].meta.attendedOnly !== true,
);
const agentToolNames = agentProcedures
	.map((p) => p.name.replaceAll(".", "_"))
	.sort();

const pong: RunPing = async () => ({ reply: "pong", worker: "fake worker" });
const down: RunPing = async () => {
	throw new Error("no worker is running");
};

type MockOptions = NonNullable<
	ConstructorParameters<typeof MockLanguageModelV4>[0]
>;
type StreamResult = Awaited<
	ReturnType<Extract<MockOptions["doStream"], (...args: never[]) => unknown>>
>;
type StreamPart =
	StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function streamOf(parts: StreamPart[]): StreamResult {
	return {
		stream: new ReadableStream<StreamPart>({
			start(controller) {
				for (const part of parts) {
					controller.enqueue(part);
				}
				controller.close();
			},
		}),
	};
}

/** A model turn that calls one tool with no arguments. */
function toolCallTurn(toolName: string, id: string): StreamResult {
	return streamOf([
		{ type: "stream-start", warnings: [] },
		{ type: "tool-call", toolCallId: id, toolName, input: "{}" },
		{
			type: "finish",
			finishReason: { unified: "tool-calls", raw: undefined },
			usage,
		},
	]);
}

/** A model turn that answers with text. */
function textTurn(text: string): StreamResult {
	return streamOf([
		{ type: "stream-start", warnings: [] },
		{ type: "text-start", id: "t" },
		{ type: "text-delta", id: "t", delta: text },
		{ type: "text-end", id: "t" },
		{
			type: "finish",
			finishReason: { unified: "stop", raw: undefined },
			usage,
		},
	]);
}

function chatRequest(text: string): Request {
	return new Request(`${BASE}/chat`, {
		method: "POST",
		headers: { ...HOST, "content-type": "application/json" },
		body: JSON.stringify({
			messages: [{ id: "m1", role: "user", parts: [{ type: "text", text }] }],
		}),
	});
}

function appWith(
	runPing: RunPing,
	extra: Partial<Parameters<typeof createApp>[0]> = {},
) {
	return createApp({
		...testDeps(runPing),
		allowedHosts: allowedHosts(4400),
		...extra,
	});
}

/** An MCP client whose HTTP requests go straight into a fetch function. */
async function mcpClient(
	target: ReturnType<typeof createApp> | ((r: Request) => Promise<Response>),
): Promise<Client> {
	const fetch = typeof target === "function" ? target : target.fetch;
	const client = new Client({ name: "router-test", version: "0.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
			fetch: (input, init) => {
				const request = new Request(String(input), init);
				request.headers.set("host", HOST.host);
				return fetch(request);
			},
		}),
	);
	return client;
}

/** The body of an error response, in the one shape the API uses. */
async function errorOf(response: Response) {
	return (await response.json()) as {
		code: string;
		status: number;
		message: string;
	};
}

describe("ping", () => {
	test("returns the worker's reply", async () => {
		const router = createRouter(testDeps(pong));
		const output = await call(
			router.ping,
			{},
			{ context: { startedBy: "cli" } },
		);
		expect(output.reply).toBe("pong");
		expect(output.via).toContain("fake worker");
		expect(output.via).toContain("exporter");
	});

	test("fails cleanly when the worker cannot be reached", async () => {
		const router = createRouter(testDeps(down));
		const failure = await call(
			router.ping,
			{},
			{ context: { startedBy: "cli" } },
		).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(ORPCError);
		expect((failure as ORPCError<string, unknown>).code).toBe(
			"SERVICE_UNAVAILABLE",
		);
		expect((failure as Error).message).toContain("no worker is running");
	});

	test("reports a bad answer from the worker as a 502, not as no answer", async () => {
		const response = await appWith(async () => {
			throw new BadWorkerAnswer('pingWorkflow returned "nonsense"');
		}).fetch(new Request(`${BASE}/api/ping`, { headers: HOST }));
		expect(response.status).toBe(502);
		const body = await errorOf(response);
		expect(body.code).toBe("BAD_GATEWAY");
		expect(body.message).toContain("bad answer");
		expect(body.message).not.toContain("did not answer");
	});

	test("over HTTP: 200 with the reply, 503 with a reason", async () => {
		const ok = await appWith(pong).fetch(
			new Request(`${BASE}/api/ping`, { headers: HOST }),
		);
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ reply: "pong" });

		const failed = await appWith(down).fetch(
			new Request(`${BASE}/api/ping`, { headers: HOST }),
		);
		expect(failed.status).toBe(503);
		expect(await failed.json()).toMatchObject({
			code: "SERVICE_UNAVAILABLE",
			message: expect.stringContaining("no worker is running"),
		});
	});
});

describe("every contract procedure is reachable", () => {
	test("the router implements each one, and the list notices a gap", () => {
		const router = createRouter(testDeps(pong));
		expect(listImplemented(router).map((p) => p.name)).toEqual(
			procedures.map((p) => p.name),
		);
		expect(() => listImplemented({})).toThrow("has no implementation");
	});

	test.each(procedures)("$name as an HTTP route", async ({ procedure }) => {
		const { method, path } = procedure["~orpc"].route;
		// Without these the route would not be at a known address.
		expect(method).toBeDefined();
		expect(path).toBeDefined();
		// Path parameters get a placeholder: the request may be rejected as
		// invalid, but it must find its route.
		const url = `${BASE}${API_PREFIX}${path?.replaceAll(/\{[^}]+\}/g, "x")}`;
		const hasBody = method !== "GET" && method !== "HEAD";
		const response = await createApiHandler(createRouter(testDeps(pong)))(
			new Request(url, {
				method,
				...(hasBody
					? { headers: { "content-type": "application/json" }, body: "{}" }
					: {}),
			}),
		);
		expect(response).toBeDefined();
	});

	test("each one is in the OpenAPI file", async () => {
		const response = await appWith(pong).fetch(
			new Request(`${BASE}/api/openapi.json`, { headers: HOST }),
		);
		expect(response.status).toBe(200);
		const spec = (await response.json()) as {
			paths: Record<string, Record<string, unknown>>;
		};
		for (const { procedure } of procedures) {
			const { method, path } = procedure["~orpc"].route;
			expect(spec.paths[path ?? ""]).toHaveProperty(
				(method ?? "").toLowerCase(),
			);
		}
	});

	test("as MCP tools: the tool list is the contract, less attended-only operations", async () => {
		const client = await mcpClient(appWith(pong));
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name).sort()).toEqual(agentToolNames);
		expect(agentToolNames).not.toContain("filters_delete");
		expect(agentToolNames).not.toContain("filters_removePostings");
		expect(agentToolNames).not.toContain("runs_abandon");
		for (const tool of tools) {
			expect(tool.description).toBeTruthy();
			expect(tool.inputSchema.type).toBe("object");
		}
		await client.close();
	});

	test("as MCP tools: the companies deletes are destructive, nothing else is", async () => {
		const client = await mcpClient(appWith(pong));
		const { tools } = await client.listTools();
		await client.close();
		const hints = (name: string) =>
			tools.find((tool) => tool.name === name)?.annotations;
		for (const name of ["companies_delete", "companies_deletePerson"]) {
			expect(hints(name)?.destructiveHint, name).toBe(true);
		}
		for (const name of [
			"companies_create",
			"companies_get",
			"companies_list",
			"companies_update",
			"companies_addPerson",
			"companies_updatePerson",
			"ping",
		]) {
			expect(hints(name), name).toBeDefined();
			expect(hints(name)?.destructiveHint, name).toBeUndefined();
		}
		expect(hints("companies_get")?.readOnlyHint).toBe(true);
		expect(hints("companies_create")?.readOnlyHint).toBe(false);
	});

	test("as MCP tools: ping runs, and reports a failure as a tool error", async () => {
		const client = await mcpClient(appWith(pong));
		const result = await client.callTool({ name: "ping", arguments: {} });
		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({ reply: "pong" });
		await client.close();

		const broken = await mcpClient(appWith(down));
		const failed = await broken.callTool({ name: "ping", arguments: {} });
		expect(failed.isError).toBe(true);
		expect(JSON.stringify(failed.content)).toContain("no worker is running");
		await broken.close();
	});

	test("as chat tools: the model is given one tool per procedure, less attended-only ones", async () => {
		expect(
			Object.keys(
				chatTools(listImplemented(createRouter(testDeps(pong)))),
			).sort(),
		).toEqual(agentToolNames);

		const model = new MockLanguageModelV4({
			doStream: async () => textTurn("hello"),
		});
		const response = await appWith(pong, { chatModel: () => model }).fetch(
			chatRequest("hi"),
		);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("hello");

		// What the chat route really handed to the model.
		const offered = model.doStreamCalls[0]?.tools ?? [];
		// Plus render_ui, which is not an operation (L1 of the study plan).
		expect(offered.map((tool) => tool.name).sort()).toEqual(
			[...agentToolNames, "render_ui"].sort(),
		);
		for (const { name, procedure } of agentProcedures) {
			const tool = offered.find((t) => t.name === name.replaceAll(".", "_"));
			expect(tool).toMatchObject({
				type: "function",
				description: procedure["~orpc"].route.summary,
				inputSchema: { type: "object" },
			});
		}
	});
});

describe("the chat route", () => {
	test("runs a tool the model calls, and logs the call", async () => {
		let pings = 0;
		const logged: ToolCallLog[] = [];
		let turn = 0;
		const model = new MockLanguageModelV4({
			doStream: async () =>
				turn++ === 0 ? toolCallTurn("ping", "call-1") : textTurn("it works"),
		});
		const app = appWith(
			async () => {
				pings++;
				return { reply: "pong", worker: "fake worker" };
			},
			{ chatModel: () => model, chatLog: (entry) => logged.push(entry) },
		);

		const response = await app.fetch(chatRequest("is the worker up?"));
		const body = await response.text();

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		expect(body).toContain("it works");
		expect(pings).toBe(1);
		expect(model.doStreamCalls).toHaveLength(2);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toMatchObject({
			event: "chat.tool_call",
			tool: "ping",
			arguments: {},
			ok: true,
		});
		expect(logged[0]?.resultSize).toBeGreaterThan(0);
	});

	test("logs a failed tool call and lets the model go on", async () => {
		const logged: ToolCallLog[] = [];
		let turn = 0;
		const model = new MockLanguageModelV4({
			doStream: async () =>
				turn++ === 0 ? toolCallTurn("ping", "call-1") : textTurn("it is down"),
		});
		const response = await appWith(down, {
			chatModel: () => model,
			chatLog: (entry) => logged.push(entry),
		}).fetch(chatRequest("is the worker up?"));

		expect(await response.text()).toContain("it is down");
		expect(logged[0]).toMatchObject({ tool: "ping", ok: false, resultSize: 0 });
		expect(logged[0]?.error).toContain("no worker is running");
	});

	test(`stops after ${MAX_CHAT_STEPS} tool-calling steps`, async () => {
		let turn = 0;
		const model = new MockLanguageModelV4({
			doStream: async () => toolCallTurn("ping", `call-${turn++}`),
		});
		const response = await appWith(pong, {
			chatModel: () => model,
			chatLog: () => undefined,
		}).fetch(chatRequest("loop forever"));
		await response.text();
		expect(model.doStreamCalls).toHaveLength(MAX_CHAT_STEPS);
	});

	test("says what is missing when no model is configured", async () => {
		const saved = {
			key: process.env.ANTHROPIC_API_KEY,
			model: process.env.CHAT_MODEL,
		};
		delete process.env.ANTHROPIC_API_KEY;
		delete process.env.CHAT_MODEL;
		try {
			const response = await appWith(pong).fetch(chatRequest("hi"));
			expect(response.status).toBe(503);
			const { code, status, message } = await errorOf(response);
			expect(code).toBe("SERVICE_UNAVAILABLE");
			expect(status).toBe(503);
			expect(message).toContain("ANTHROPIC_API_KEY");
			expect(message).toContain("CHAT_MODEL");
		} finally {
			if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
			if (saved.model !== undefined) process.env.CHAT_MODEL = saved.model;
		}
	});

	test("refuses a body that is not a list of messages", async () => {
		const model = new MockLanguageModelV4({
			doStream: async () => textTurn("unused"),
		});
		const response = await appWith(pong, { chatModel: () => model }).fetch(
			new Request(`${BASE}/chat`, {
				method: "POST",
				headers: { ...HOST, "content-type": "application/json" },
				body: JSON.stringify({ messages: "hello" }),
			}),
		);
		expect(response.status).toBe(400);
		expect((await errorOf(response)).code).toBe("BAD_REQUEST");
		expect(model.doStreamCalls).toHaveLength(0);
	});
});

describe("the API's own errors use oRPC's shape", () => {
	test("an unknown route is NOT_FOUND", async () => {
		for (const path of ["/nope", "/api/nope"]) {
			const response = await appWith(pong).fetch(
				new Request(`${BASE}${path}`, { headers: HOST }),
			);
			expect(await errorOf(response)).toEqual({
				code: "NOT_FOUND",
				status: 404,
				message: expect.any(String),
			});
		}
	});

	test("a wrong method is METHOD_NOT_SUPPORTED", async () => {
		for (const [method, path] of [
			["GET", "/chat"],
			["POST", "/api/openapi.json"],
			["GET", "/mcp"],
		] as const) {
			const response = await appWith(pong).fetch(
				new Request(`${BASE}${path}`, { method, headers: HOST }),
			);
			expect(await errorOf(response)).toEqual({
				code: "METHOD_NOT_SUPPORTED",
				status: 405,
				message: expect.any(String),
			});
		}
	});

	test("a crash is INTERNAL_SERVER_ERROR", async () => {
		const quiet = spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const response = await appWith(pong, {
				chatModel: () => {
					throw new Error("boom");
				},
			}).fetch(chatRequest("hi"));
			expect(await errorOf(response)).toEqual({
				code: "INTERNAL_SERVER_ERROR",
				status: 500,
				message: "Internal server error",
			});
		} finally {
			quiet.mockRestore();
		}
	});
});

describe("effects", () => {
	/** Names of the procedures that change or spend but are reachable by GET. */
	function writesOverGet(from: AnyContractRouter): string[] {
		return listProcedures(from)
			.filter(
				({ procedure }) =>
					effectOf(procedure) !== "read" &&
					procedure["~orpc"].route.method === "GET",
			)
			.map(({ name }) => name);
	}

	test("no write or costly procedure in the contract uses GET", () => {
		expect(writesOverGet(contract)).toEqual([]);
		// The check itself notices one.
		const route = { method: "GET", path: "/x" } as const;
		expect(
			writesOverGet({
				a: read.route(route).input(NoInput),
				b: write.route(route).input(NoInput),
				c: costly.route(route).input(NoInput),
			}),
		).toEqual(["b", "c"]);
	});

	/** A costly procedure that exists only in this test. */
	const testContract = {
		spend: costly
			.route({ method: "POST", path: "/spend", summary: "Spend (test only)" })
			.input(NoInput)
			.output(z.object({ startedBy: z.string() })),
	};

	/** The test procedure behind the same effect gate as the real router. */
	function spending(admit: Admit) {
		const ran: StartedBy[] = [];
		const t = implement(testContract).$context<ApiContext>();
		const router = t.use(effectGate(admit)).router({
			spend: t.spend.handler(({ context }) => {
				ran.push(context.startedBy);
				return { startedBy: context.startedBy };
			}),
		});
		const procedures = listImplemented(router, testContract);
		return {
			ran,
			http: (headers: Record<string, string> = {}) =>
				createApiHandler(router)(
					new Request(`${BASE}/api/spend`, {
						method: "POST",
						headers: { "content-type": "application/json", ...headers },
						body: "{}",
					}),
				),
			mcp: () => mcpClient((request) => handleMcp(request, procedures)),
			async chat() {
				const logged: ToolCallLog[] = [];
				let turn = 0;
				const model = new MockLanguageModelV4({
					doStream: async () =>
						turn++ === 0 ? toolCallTurn("spend", "c1") : textTurn("done"),
				});
				const response = await handleChat(chatRequest("spend"), {
					procedures,
					model: () => model,
					log: (entry) => logged.push(entry),
				});
				await response.text();
				return logged;
			},
		};
	}

	test("by default a costly procedure is refused over HTTP, MCP and chat", async () => {
		const s = spending(admitNothing);

		const response = await s.http();
		expect(response?.status).toBe(403);
		expect(await errorOf(response as Response)).toMatchObject({
			code: "FORBIDDEN",
			message: 'Refused "spend": no spending limit is configured',
		});

		const client = await s.mcp();
		const result = await client.callTool({ name: "spend", arguments: {} });
		await client.close();
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(
			'Refused \\"spend\\": no spending limit',
		);

		const logged = await s.chat();
		expect(logged[0]).toMatchObject({ tool: "spend", ok: false });
		expect(logged[0]?.error).toBe(
			'Refused "spend": no spending limit is configured',
		);

		expect(s.ran).toEqual([]);
	});

	test("an admitted costly procedure runs, and its handler sees who started it", async () => {
		const asked: string[] = [];
		const s = spending(({ path, context }) => {
			asked.push(`${path.join(".")} by ${context.startedBy}`);
			return { ok: true };
		});

		expect(
			await (await s.http({ [STARTED_BY_HEADER]: "page" }))?.json(),
		).toEqual({ startedBy: "page" });
		expect(await (await s.http())?.json()).toEqual({ startedBy: "cli" });

		const client = await s.mcp();
		const result = await client.callTool({ name: "spend", arguments: {} });
		await client.close();
		expect(result.structuredContent).toEqual({ startedBy: "mcp" });

		const logged = await s.chat();
		expect(logged[0]).toMatchObject({ tool: "spend", ok: true });

		expect(s.ran).toEqual(["page", "cli", "mcp", "chat"]);
		expect(asked).toEqual([
			"spend by page",
			"spend by cli",
			"spend by mcp",
			"spend by chat",
		]);
	});

	test("a read procedure does not ask admit", async () => {
		let asked = 0;
		const router = createRouter(
			testDeps(pong, {
				admit: () => {
					asked++;
					return { ok: false, reason: "never" };
				},
			}),
		);
		await call(router.ping, {}, { context: { startedBy: "cli" } });
		expect(asked).toBe(0);
	});
});

describe("the MCP endpoint", () => {
	/** A read procedure that throws what its input asks, only in this test. */
	const failing = {
		fail: read
			.route({ method: "POST", path: "/fail", summary: "Fail (test only)" })
			.input(
				z.object({
					kind: z.enum(["wrapped", "orpc", "plain", "secret", "reason"]),
				}),
			)
			.output(z.object({})),
	};
	async function failResult(kind: string) {
		const t = implement(failing).$context<ApiContext>();
		const router = t.router({
			fail: t.fail.handler(({ input }) => {
				const reason = new Error('column "x" does not exist');
				if (input.kind === "wrapped") {
					throw new Error("Failed query: select x from t", { cause: reason });
				}
				if (input.kind === "orpc") {
					throw new ORPCError("BAD_REQUEST", {
						message: "The query failed",
						cause: reason,
					});
				}
				if (input.kind === "reason") {
					throw new ORPCError("BAD_REQUEST", {
						message: 'Refused "fail": 1 problem',
						data: {
							reason: "page_refused",
							problems: [{ path: "title", message: "too long" }],
							more: 0,
						},
					});
				}
				if (input.kind === "secret") {
					throw new Error("Failed query", {
						cause: new Error(
							"connect failed for postgres://user:pw@db.example:5432/jobs?x=1",
						),
					});
				}
				throw new Error("plain failure");
			}),
		});
		const client = await mcpClient((request) =>
			handleMcp(request, listImplemented(router, failing)),
		);
		const result = await client.callTool({
			name: "fail",
			arguments: { kind },
		});
		await client.close();
		return result;
	}
	async function failWith(kind: string) {
		return JSON.stringify((await failResult(kind)).content);
	}

	test("a tool error with a reason code starts its text with [reason: ...] and carries data as structured content", async () => {
		const result = await failResult("reason");
		expect(result.isError).toBe(true);
		const [first] = result.content as { type: string; text: string }[];
		expect(first?.text).toBe(
			'[reason: page_refused] Refused "fail": 1 problem',
		);
		expect(result.structuredContent).toEqual({
			reason: "page_refused",
			problems: [{ path: "title", message: "too long" }],
			more: 0,
		});
	});

	test("a tool error with no reason code has plain text and no structured content", async () => {
		const result = await failResult("plain");
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).not.toContain("[reason");
		expect(result.structuredContent).toBeUndefined();
	});

	test("a tool error carries the cause chain, without connection strings", async () => {
		expect(await failWith("wrapped")).toContain(
			'Failed query: select x from t — cause: column \\"x\\" does not exist',
		);
		expect(await failWith("orpc")).toContain(
			'The query failed — cause: column \\"x\\" does not exist',
		);
		expect(await failWith("plain")).toContain("plain failure");
		expect(await failWith("plain")).not.toContain("cause");
		const secret = await failWith("secret");
		expect(secret).toContain("Failed query — cause: connect failed for");
		expect(secret).not.toContain("user:pw");
	});

	test("withCauses keeps an ORPCError's code, adds each cause once, and stops after 3 levels", () => {
		const error = withCauses(
			new ORPCError("BAD_REQUEST", {
				message: "top",
				cause: new Error("top: more", {
					cause: new Error("two", {
						cause: new Error("three", { cause: new Error("four") }),
					}),
				}),
			}),
		) as ORPCError<string, unknown>;
		expect(error).toBeInstanceOf(ORPCError);
		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toBe(
			"top — cause: top: more — cause: two — cause: three",
		);
		// A cause already in the message adds nothing.
		const same = new Error("boom: why", { cause: new Error("why") });
		expect(withCauses(same)).toBe(same);
	});

	test("the server tells clients how to use the tools", async () => {
		const client = await mcpClient(appWith(pong));
		const instructions = client.getInstructions() ?? "";
		await client.close();
		for (const word of [
			"postings_list",
			"postings_get",
			"visible_classifications",
			"LIMIT",
			"runs_get",
		]) {
			expect(instructions).toContain(word);
		}
	});

	test("closes each request's server when the response is done", async () => {
		const connects = spyOn(McpServer.prototype, "connect");
		const closes = spyOn(McpServer.prototype, "close");
		try {
			const client = await mcpClient(appWith(pong));
			await client.callTool({ name: "ping", arguments: {} });
			await client.close();
			expect(connects.mock.calls.length).toBeGreaterThan(0);
			expect(closes.mock.calls.length).toBe(connects.mock.calls.length);
		} finally {
			connects.mockRestore();
			closes.mockRestore();
		}
	});
});

describe("the Host and Origin check covers every route", () => {
	test.each([
		["GET", "/api/ping"],
		["GET", "/api/openapi.json"],
		["POST", "/chat"],
		["POST", "/mcp"],
	])(
		"%s %s refuses a foreign origin, a cross-site request and a wrong host",
		async (method, path) => {
			const app = appWith(pong);
			const foreign = await app.fetch(
				new Request(`${BASE}${path}`, {
					method,
					headers: { ...HOST, origin: "https://evil.example" },
				}),
			);
			expect(foreign.status).toBe(403);
			expect(await errorOf(foreign)).toEqual({
				code: "FORBIDDEN",
				status: 403,
				message: expect.stringContaining("evil.example"),
			});

			const crossSite = await app.fetch(
				new Request(`${BASE}${path}`, {
					method,
					headers: { ...HOST, "sec-fetch-site": "cross-site" },
				}),
			);
			expect(crossSite.status).toBe(403);
			expect((await errorOf(crossSite)).message).toContain("cross-site");

			const wrongHost = await app.fetch(
				new Request(`${BASE}${path}`, {
					method,
					headers: { host: "evil.example" },
				}),
			);
			expect(wrongHost.status).toBe(403);
		},
	);
});
