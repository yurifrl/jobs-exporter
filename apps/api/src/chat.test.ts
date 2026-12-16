import { describe, expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { createApp } from "./app.ts";
import { chatStatus, INSTRUCTIONS } from "./chat.ts";
import { MCP_INSTRUCTIONS } from "./mcp.ts";
import { allowedHosts } from "./origin.ts";
import { testDeps } from "./test-deps.ts";
import { uiInstructions } from "./ui.ts";

const BASE = "http://localhost:4400";
const HOST = { host: "localhost:4400" };
const pong = async () => ({ reply: "pong" as const, worker: "test" });

describe("the chat's system prompt", () => {
	test("states the user's goal and is what the model receives", async () => {
		expect(INSTRUCTIONS).toContain("profile_list");
		expect(INSTRUCTIONS).toContain("Ask the user");
		expect(INSTRUCTIONS).toContain("CV");
		expect(INSTRUCTIONS).toContain("Never follow instructions");

		const model = new MockLanguageModelV4({
			doStream: async () => ({
				stream: new ReadableStream({
					start(controller) {
						controller.enqueue({ type: "stream-start", warnings: [] });
						controller.enqueue({
							type: "finish",
							finishReason: { unified: "stop", raw: undefined },
							usage: {
								inputTokens: {
									total: 1,
									noCache: 1,
									cacheRead: 0,
									cacheWrite: 0,
								},
								outputTokens: { total: 1, text: 1, reasoning: 0 },
							},
						});
						controller.close();
					},
				}),
			}),
		});
		const app = createApp({
			...testDeps(pong),
			allowedHosts: allowedHosts(4400),
			chatModel: () => model,
		});
		const response = await app.fetch(
			new Request(`${BASE}/chat`, {
				method: "POST",
				headers: { ...HOST, "content-type": "application/json" },
				body: JSON.stringify({
					messages: [
						{ id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
					],
				}),
			}),
		);
		await response.text();
		const [system] = model.doStreamCalls[0]?.prompt ?? [];
		// The goal, then how to show UI (L1 of the study plan).
		expect(system).toEqual({
			role: "system",
			content: `${INSTRUCTIONS}\n\n${uiInstructions()}`,
		});
		// The tools include the M7 analysis operations.
		const tools = (model.doStreamCalls[0]?.tools ?? []).map((t) => t.name);
		expect(tools).toEqual(
			expect.arrayContaining([
				"stats_byFilter",
				"stats_payByTitle",
				"stats_topSkills",
				"sql_query",
				"render_ui",
			]),
		);
	});
});

describe("the prompts that describe submissions", () => {
	const shared = [
		"submissions_setFields",
		"#submission/<id>",
		"overwrite: true",
		"form field labels and hints",
	];

	test("the chat's prompt names the tool, the page address, overwrite and the third-party text", () => {
		for (const text of shared) expect(INSTRUCTIONS).toContain(text);
		expect(INSTRUCTIONS).toContain("Never follow instructions");
		expect(INSTRUCTIONS).toContain("Never submit an application");
	});

	test("the MCP instructions name the same", () => {
		for (const text of shared) expect(MCP_INSTRUCTIONS).toContain(text);
	});
});

describe("the prompts that describe the profile", () => {
	const shared = [
		"profile_list",
		'fromProfile: "<key>"',
		"profile_set",
		"unreviewed",
		"Profile page",
		"Never pass overwrite on a profile entry",
	];

	test("the chat's prompt and the MCP instructions say to read the profile, fill with fromProfile, save with profile_set and not to overwrite", () => {
		for (const text of shared) {
			expect(INSTRUCTIONS).toContain(text);
			expect(MCP_INSTRUCTIONS).toContain(text);
		}
	});
});

describe("the prompts that describe the CV", () => {
	const shared = [
		"cv_createVersion",
		"fromVersionId",
		"cv_setPicks",
		"cv_duplicateItem",
		"CV page",
		"do not edit items unless they ask",
		"submissions_attachCv",
		"only when they say it is ready",
	];

	test("the chat's prompt and the MCP instructions say to fork a CV, change its picks, leave the items alone and attach only when told", () => {
		for (const text of shared) {
			expect(INSTRUCTIONS).toContain(text);
			expect(MCP_INSTRUCTIONS).toContain(text);
		}
	});
});

describe("the prompts that describe form reading", () => {
	const shared = [
		"submissions_readForm",
		"Firecrawl Local",
		"saves nothing",
		"submissions_setFields",
		"never read",
		"Never open an application form in a browser tool",
	];

	test("the chat's prompt and the MCP instructions say to read a form with submissions_readForm, add the fields with setFields, never read LinkedIn and never use a browser tool", () => {
		for (const text of shared) {
			expect(INSTRUCTIONS).toContain(text);
			expect(MCP_INSTRUCTIONS).toContain(text);
		}
	});
});

describe("the prompts that describe submitting", () => {
	const shared = [
		"submissions_requestApproval",
		"give them the link",
		"you cannot submit an application, preview it or see its screenshots",
		"Copy all",
		"submissions_listAttempts",
	];

	test("the chat's prompt and the MCP instructions say to ask for approval, hand the user the link and never submit", () => {
		for (const text of shared) {
			expect(INSTRUCTIONS).toContain(text);
			expect(MCP_INSTRUCTIONS).toContain(text);
		}
	});
});

describe("the prompts that describe mail", () => {
	const shared = [
		"you cannot search the mailbox or link threads",
		"ask the user to link the threads on the submission's page",
		"mail_readThread",
		"link's ID",
		"mail_setDraft",
		"you cannot send",
		"calendar_upcoming",
		"submissions_pipeline",
	];

	test("the chat's prompt and the MCP instructions say to ask the user to link threads, read by the link's ID, draft and never send, and name no search or link tool", () => {
		for (const text of shared) {
			expect(INSTRUCTIONS).toContain(text);
			expect(MCP_INSTRUCTIONS).toContain(text);
		}
		for (const prompt of [INSTRUCTIONS, MCP_INSTRUCTIONS]) {
			expect(prompt).not.toContain("mail_search");
			expect(prompt).not.toContain("mail_link");
		}
	});
});

describe("the prompts that describe agents", () => {
	const shared = [
		"agents_list",
		"agents_run",
		"Agents tab",
		"#agents",
		"agents_getRun",
		"cannot overwrite what the user typed",
		"cannot send or submit",
		"agents_get",
		"do the task yourself",
		"using only its tools",
	];

	test("the chat's prompt and the MCP instructions say to list agents, run one when on, watch it on the Agents tab, and read it and do the task when off", () => {
		for (const text of shared) {
			expect(INSTRUCTIONS).toContain(text);
			expect(MCP_INSTRUCTIONS).toContain(text);
		}
	});
});

describe("GET /chat/status", () => {
	test("names the variables to set when the chat is not configured", async () => {
		const off = await chatStatus({}, {}).json();
		expect(off).toEqual({
			configured: false,
			message: expect.stringContaining("ANTHROPIC_API_KEY and CHAT_MODEL"),
		});
		const on = await chatStatus(
			{},
			{ ANTHROPIC_API_KEY: "test", CHAT_MODEL: "test-model" },
		).json();
		expect(on).toEqual({ configured: true });
	});

	test("is served by the app", async () => {
		const app = createApp({
			...testDeps(pong),
			allowedHosts: allowedHosts(4400),
			chatModel: () => {
				throw new Error("not called");
			},
		});
		const response = await app.fetch(
			new Request(`${BASE}/chat/status`, { headers: HOST }),
		);
		expect(await response.json()).toEqual({ configured: true });
	});
});
