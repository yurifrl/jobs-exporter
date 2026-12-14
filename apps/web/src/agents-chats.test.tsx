import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { SUBSTRATE_OFF_MESSAGE } from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(async () => {
	GlobalRegistrator.register();
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	realClient = await import("./client.ts");
});
let realClient: typeof import("./client.ts");
afterAll(() => {
	mock.module("./client.ts", () => realClient);
	GlobalRegistrator.unregister();
});

const NOW = new Date().toISOString();
const chat = {
	id: 1,
	title: "Hello",
	agent: null,
	harness: "claude-code",
	state: "ready",
	queued: 0,
	parentChatId: null,
	taskName: null,
	error: null,
	inputTokens: 1,
	outputTokens: 2,
	messages: [
		{
			id: 1,
			position: 1,
			text: "list files",
			sentBy: "page",
			state: "done",
			activity: null,
			error: null,
			parts: [
				{
					attempt: 1,
					position: 0,
					kind: "text",
					input: "Here they are",
					output: null,
					isError: false,
					toolName: null,
				},
				{
					attempt: 1,
					position: 1,
					kind: "tool",
					input: "ls -la",
					output: "total 0",
					isError: false,
					toolName: "Bash",
				},
			],
		},
	],
	children: [],
	createdAt: NOW,
};

async function mount(node: React.ReactNode) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(node);
	});
	return host;
}

function fake(listAnswer: unknown) {
	mock.module("./client.ts", () => ({
		...realClient,
		client: {
			agents: {
				list: async () => listAnswer,
				listRuns: async () => ({ runs: [] }),
				chats: {
					list: async () => ({ chats: [chat], cursor: 0 }),
					get: async () => chat,
				},
			},
		},
	}));
}

test("the conversation shows text and a tool call with input and output", async () => {
	fake({ enabled: true, agents: [] });
	const { Conversation } = await import("./pages/agents/Conversation.tsx");
	const host = await mount(<Conversation id={1} />);
	expect(host.textContent).toContain("Here they are");
	const tool = host.querySelector("details.tool");
	expect(tool?.querySelector("summary")?.textContent).toBe("Bash");
	expect(tool?.textContent).toContain("ls -la");
	expect(tool?.textContent).toContain("total 0");
});

test("Agents shows the off sentence when the list has no substrate", async () => {
	fake({ enabled: true, agents: [] });
	const { Agents } = await import("./pages/Agents.tsx");
	const host = await mount(<Agents chatId={null} />);
	expect(host.querySelector("[data-testid=substrate-line]")?.textContent).toBe(
		SUBSTRATE_OFF_MESSAGE,
	);
});
