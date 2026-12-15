import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import {
	type AgentChatDetail,
	type AgentChatEvent,
	type AgentChatPart,
	SUBSTRATE_OFF_MESSAGE,
} from "@exporter/contract";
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
	requests: [],
	outputTokens: 2,
	messages: [
		{
			id: 1,
			chatId: 1,
			position: 1,
			text: "list files",
			sentBy: "page",
			state: "done",
			activity: null,
			error: null,
			seq: 3,
			parts: [
				{
					attempt: 1,
					position: 0,
					kind: "text",
					input: "Here they are",
					output: null,
					isError: false,
					toolName: null,
					seq: 4,
				},
				{
					attempt: 1,
					position: 1,
					kind: "tool",
					input: "ls -la",
					output: "total 0",
					isError: false,
					toolName: "Bash",
					seq: 4,
				},
			],
		},
	],
	children: [],
	cursor: 5,
	seq: 5,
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

/** What the fake client was asked to do. */
const asked: { op: string; input: unknown }[] = [];

function fake(listAnswer: unknown) {
	asked.length = 0;
	const record = (op: string) => async (input: unknown) => {
		asked.push({ op, input });
		return {};
	};
	mock.module("./client.ts", () => ({
		...realClient,
		client: {
			agents: {
				list: async () => listAnswer,
				listRuns: async () => ({ runs: [] }),
				chats: {
					list: async () => ({ chats: [chat], cursor: 0 }),
					get: async () => chat,
					retry: record("retry"),
					stop: record("stop"),
					pause: record("pause"),
					continue: record("continue"),
				},
			},
		},
	}));
}

test("the conversation shows text and a tool call with input and output", async () => {
	fake({ enabled: true, agents: [] });
	const { Conversation } = await import("./pages/agents/Conversation.tsx");
	const host = await mount(
		<Conversation
			id={1}
			chat={chat as unknown as AgentChatDetail}
			failure={null}
		/>,
	);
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

// The stream: events applied by seq --------------------------------------

type Detail = AgentChatDetail;
const detail = () => structuredClone(chat) as unknown as Detail;

test("applyChatEvent keeps the newest seq of each row, keeps parts across a message event, and places early parts", async () => {
	const { applyChatEvent, EMPTY_VIEW } = await import(
		"./pages/agents/useAgentStream.ts"
	);
	const start = { ...EMPTY_VIEW, chats: [detail()], detail: detail() };
	const message = (over: object) =>
		({
			kind: "message",
			message: { ...detail().messages[0], parts: [], ...over },
		}) as AgentChatEvent;
	const part = (messageId: number, over: object) =>
		({
			kind: "part",
			chatId: 1,
			messageId,
			part: { ...detail().messages[0]?.parts[0], ...over },
		}) as AgentChatEvent;

	// A newer message row: its state changes, its parts stay.
	let view = applyChatEvent(start, message({ state: "failed", seq: 9 }));
	expect(view.detail?.messages[0]?.state).toBe("failed");
	expect(view.detail?.messages[0]?.parts).toHaveLength(2);
	// An older one changes nothing.
	expect(applyChatEvent(view, message({ state: "done", seq: 8 }))).toBe(view);

	// A part grows; a stale copy of it is ignored.
	view = applyChatEvent(
		view,
		part(1, { input: "Here they are, all", seq: 10 }),
	);
	expect(view.detail?.messages[0]?.parts[0]?.input).toBe("Here they are, all");
	expect(applyChatEvent(view, part(1, { input: "old", seq: 6 }))).toBe(view);
	// A new attempt's part comes after the earlier attempt's.
	view = applyChatEvent(view, part(1, { attempt: 2, position: 0, seq: 11 }));
	expect(view.detail?.messages[0]?.parts.map((p) => p.attempt)).toEqual([
		1, 1, 2,
	]);

	// A part before its message waits for it.
	view = applyChatEvent(view, part(2, { input: "early", seq: 12 }));
	expect(view.detail?.messages).toHaveLength(1);
	view = applyChatEvent(
		view,
		message({ id: 2, position: 2, state: "running", seq: 13 }),
	);
	expect(view.detail?.messages.map((m) => m.id)).toEqual([1, 2]);
	expect(view.detail?.messages[1]?.parts.map((p) => p.input)).toEqual([
		"early",
	]);
	// A retried message moves to the end of the queue.
	view = applyChatEvent(
		view,
		message({ id: 1, position: 3, state: "queued", seq: 14 }),
	);
	expect(view.detail?.messages.map((m) => m.id)).toEqual([2, 1]);
});

test("applyChatEvent keeps the list newest first, merges the open chat and drops a deleted one", async () => {
	const { applyChatEvent, EMPTY_VIEW } = await import(
		"./pages/agents/useAgentStream.ts"
	);
	const start = { ...EMPTY_VIEW, chats: [detail()], detail: detail() };
	const event = (over: object) =>
		({ kind: "chat", chat: { ...detail(), ...over } }) as AgentChatEvent;
	let view = applyChatEvent(start, event({ id: 2, title: "Two", seq: 7 }));
	expect(view.chats?.map((c) => c.id)).toEqual([2, 1]);
	view = applyChatEvent(view, event({ state: "working", queued: 2, seq: 8 }));
	expect(view.detail).toMatchObject({ state: "working", queued: 2 });
	expect(view.detail?.messages).toHaveLength(1);
	expect(view.chats?.find((c) => c.id === 1)?.state).toBe("working");
	view = applyChatEvent(view, event({ state: "deleted", seq: 9 }));
	expect(view.chats?.map((c) => c.id)).toEqual([2]);
	expect(view.detail?.state).toBe("deleted");
});

/** A stand-in for the browser's EventSource that the test feeds. */
class FakeEventSource {
	static last: FakeEventSource | null = null;
	readonly listeners = new Map<string, ((e: MessageEvent) => void)[]>();
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	closed = false;
	readonly url: string;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.last = this;
	}
	addEventListener(kind: string, listener: (e: MessageEvent) => void) {
		this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), listener]);
	}
	emit(event: AgentChatEvent) {
		for (const listener of this.listeners.get(event.kind) ?? []) {
			listener(new MessageEvent(event.kind, { data: JSON.stringify(event) }));
		}
	}
	close() {
		this.closed = true;
	}
}

test("the Agents tab opens the stream from the cursor it read and draws its events", async () => {
	fake({ enabled: true, agents: [] });
	const saved = globalThis.EventSource;
	globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
	try {
		const { act } = await import("react");
		const { Agents } = await import("./pages/Agents.tsx");
		const host = await mount(<Agents chatId={1} />);
		await act(async () => {
			await Bun.sleep(10);
		});
		const source = FakeEventSource.last;
		expect(source?.url).toBe("/agents/stream?after=0&chat=1");
		await act(async () => {
			source?.emit({
				kind: "part",
				chatId: 1,
				messageId: 1,
				part: {
					attempt: 1,
					position: 2,
					kind: "text",
					toolCallId: null,
					toolName: null,
					input: "streamed in",
					output: null,
					isError: false,
					seq: 20,
				},
			});
		});
		expect(host.textContent).toContain("streamed in");
	} finally {
		globalThis.EventSource = saved;
	}
});

test("a failed message folds its earlier attempts and offers Retry with its warning; a working chat offers Stop", async () => {
	fake({ enabled: true, agents: [] });
	const { act } = await import("react");
	const { Conversation } = await import("./pages/agents/Conversation.tsx");
	const failed = detail();
	failed.state = "working";
	const [message] = failed.messages;
	if (message === undefined) throw new Error("no message");
	message.state = "failed";
	message.attempts = 2;
	message.error = "the turn ran longer than 30 minutes (maxTurnMinutes)";
	message.parts = [
		...message.parts,
		{ ...(message.parts[0] as AgentChatPart), attempt: 2, input: "second try" },
	];
	const host = await mount(
		<Conversation id={1} chat={failed} failure={null} />,
	);
	const fold = host.querySelector("details.chat-attempt");
	expect(fold?.querySelector("summary")?.textContent).toBe("Attempt 1");
	expect(fold?.textContent).toContain("Here they are");
	expect(host.textContent).toContain("second try");
	expect(host.textContent).toContain("attempt 2");
	expect(host.textContent).toContain(
		"What the failed attempt did in the sandbox or the app stays; a retry may do it again.",
	);
	const button = (label: string) =>
		[...host.querySelectorAll("button")].find((b) => b.textContent === label);
	await act(async () => {
		button("Retry")?.click();
	});
	await act(async () => {
		button("Stop")?.click();
	});
	expect(asked).toEqual([
		{ op: "retry", input: { id: 1, messageId: 1 } },
		{ op: "stop", input: { id: 1 } },
	]);
});

test("a ready chat offers Pause; a paused one says why and offers Continue", async () => {
	fake({ enabled: true, agents: [] });
	const { act } = await import("react");
	const { Conversation } = await import("./pages/agents/Conversation.tsx");
	const ready = { ...detail(), desired: "run", pauseReason: null } as Detail;
	let host = await mount(<Conversation id={1} chat={ready} failure={null} />);
	const button = (label: string) =>
		[...host.querySelectorAll("button")].find((b) => b.textContent === label);
	expect(button("Continue")).toBeUndefined();
	await act(async () => {
		button("Pause")?.click();
	});
	expect(asked).toEqual([{ op: "pause", input: { id: 1 } }]);

	const paused = {
		...detail(),
		state: "paused",
		desired: "paused",
		pauseReason: "owner",
	} as Detail;
	host = await mount(<Conversation id={1} chat={paused} failure={null} />);
	expect(button("Pause")).toBeUndefined();
	expect(host.querySelector("[data-testid=pause-line]")?.textContent).toContain(
		"Messages wait until you press Continue",
	);
	expect(host.textContent).toContain(
		"The chat is paused: this message waits until you press Continue.",
	);
	await act(async () => {
		button("Continue")?.click();
	});
	expect(asked.at(-1)).toEqual({ op: "continue", input: { id: 1 } });

	const idle = { ...paused, pauseReason: "idle" } as Detail;
	host = await mount(<Conversation id={1} chat={idle} failure={null} />);
	expect(host.querySelector("[data-testid=pause-line]")?.textContent).toContain(
		"A new message brings it back up",
	);
});

test("applyChatEvent adds and updates the open chat's requests", async () => {
	const { applyChatEvent, EMPTY_VIEW } = await import(
		"./pages/agents/useAgentStream.ts"
	);
	const start = { ...EMPTY_VIEW, chats: [detail()], detail: detail() };
	const request = (over: object) =>
		({
			kind: "request",
			chatId: 1,
			request: {
				requestId: "r1",
				kind: "call",
				name: "submissions_get",
				request: '{"id":3}',
				state: "handling",
				ok: null,
				answer: null,
				createdAt: NOW,
				answeredAt: null,
				seq: 20,
				...over,
			},
		}) as AgentChatEvent;
	let view = applyChatEvent(start, request({}));
	expect(view.detail?.requests.map((r) => r.state)).toEqual(["handling"]);
	view = applyChatEvent(
		view,
		request({ state: "answered", ok: true, seq: 21 }),
	);
	expect(view.detail?.requests).toHaveLength(1);
	expect(view.detail?.requests[0]?.ok).toBe(true);
	expect(applyChatEvent(view, request({ seq: 19 }))).toBe(view);
	// Another chat's request changes nothing.
	expect(
		applyChatEvent(view, {
			...request({ seq: 30 }),
			chatId: 2,
		} as AgentChatEvent),
	).toBe(view);
});

test("a subagent's chat links its parent and the parent's tool call links the child", async () => {
	fake({ enabled: true, agents: [] });
	const { Conversation, agentOfTool } = await import(
		"./pages/agents/Conversation.tsx"
	);
	expect(
		agentOfTool("agents_start", '{"task":"x"}', "agent 7 answered:\nhi"),
	).toBe(7);
	expect(agentOfTool("agents_send", '{"id": 9, "text": "x"}', null)).toBe(9);
	expect(agentOfTool("submissions_get", '{"id": 9}', null)).toBeNull();
	const parent = detail();
	const tool = {
		attempt: 1,
		position: 0,
		kind: "tool",
		toolCallId: "t1",
		toolName: "mcp__exporter__agents_start",
		input: '{"task":"write a poem"}',
		output: "agent 7 answered:\nThe sea",
		isError: false,
		seq: 4,
	};
	const host = await mount(
		<Conversation
			id={1}
			chat={
				{
					...parent,
					children: [{ ...parent, id: 7, title: "Poem", parentChatId: 1 }],
					messages: [{ ...parent.messages[0], parts: [tool] }],
				} as unknown as AgentChatDetail
			}
			failure={null}
		/>,
	);
	const summary = host.querySelector("details.tool summary");
	expect(summary?.textContent).toContain("agents_start");
	expect(summary?.textContent).toContain("app");
	expect(summary?.querySelector("a")?.getAttribute("href")).toBe("#agents/7");
	expect(host.querySelector(".chat-family a")?.getAttribute("href")).toBe(
		"#agents/7",
	);
	const child = await mount(
		<Conversation
			id={7}
			chat={
				{
					...parent,
					id: 7,
					parentChatId: 1,
					level: 2,
					messages: [
						{
							...parent.messages[0],
							sentBy: "agent",
							fromChatId: 1,
							parts: [],
						},
					],
				} as unknown as AgentChatDetail
			}
			failure={null}
		/>,
	);
	expect(child.querySelector(".chat-family")?.textContent).toContain(
		"Started by the agent in chat 1 (level 2)",
	);
	expect(child.querySelector(".msg-role")?.textContent).toContain(
		"the agent in chat 1",
	);
});

// The list: filters, origin badges, unread marks --------------------------

const row = (over: object) =>
	({
		...detail(),
		messages: [],
		startedBy: "page",
		lastActivityAt: "2026-12-14T10:00:00.000Z",
		...over,
	}) as unknown as import("@exporter/contract").AgentChat;

test("filterChats keeps Mine, Unattended and Live, with children of a kept chat", async () => {
	const { filterChats } = await import("./pages/agents/chatFilters.ts");
	const chats = [
		row({ id: 1, startedBy: "page" }),
		row({ id: 2, startedBy: "schedule" }),
		row({ id: 3, startedBy: "agent", parentChatId: 2 }),
		row({ id: 4, startedBy: "webhook", state: "working" }),
		row({ id: 5, startedBy: "mcp", state: "paused" }),
		row({ id: 6, startedBy: "cli", state: "pausing" }),
	];
	const ids = (f: Parameters<typeof filterChats>[1]) =>
		filterChats(chats, f).map((c) => c.id);
	expect(ids("All")).toEqual([1, 2, 3, 4, 5, 6]);
	expect(ids("Mine")).toEqual([1, 6]);
	expect(ids("Unattended")).toEqual([2, 3, 4]);
	expect(ids("Live")).toEqual([1, 2, 3, 4, 6]);
});

test("isUnread: an unattended chat that finished after it was last opened", async () => {
	const { isUnread, originLabel } = await import(
		"./pages/agents/chatFilters.ts"
	);
	const done = row({ id: 7, startedBy: "schedule", state: "ready" });
	expect(isUnread(done, {})).toBe(true);
	expect(isUnread(done, { "7": "2026-12-14T10:00:00.000Z" })).toBe(false);
	expect(isUnread(done, { "7": "2026-12-14T09:00:00.000Z" })).toBe(true);
	expect(isUnread({ ...done, queued: 1 }, {})).toBe(false);
	expect(isUnread({ ...done, state: "working" }, {})).toBe(false);
	expect(isUnread({ ...done, startedBy: "page" }, {})).toBe(false);
	expect(originLabel({ startedBy: "mcp" })).toBe("MCP");
	expect(originLabel({ startedBy: "cli" })).toBeNull();
});

test("the Unattended filter lists only schedule and webhook chats, unread ones marked until opened", async () => {
	const { act } = await import("react");
	const { ChatList } = await import("./pages/agents/ChatList.tsx");
	localStorage.clear();
	const chats = [
		row({ id: 1, title: "Mine one", startedBy: "page" }),
		row({ id: 2, title: "Nightly", startedBy: "schedule" }),
		row({ id: 3, title: "Hook", startedBy: "webhook", state: "working" }),
	];
	const list = (openId: number | null) => (
		<ChatList
			chats={chats}
			failure={null}
			openId={openId}
			canCreate={false}
			reason={null}
		/>
	);
	let host = await mount(list(null));
	const filter = (label: string) =>
		[...host.querySelectorAll("button.chat-filter")].find(
			(b) => b.textContent === label,
		) as HTMLButtonElement;
	await act(async () => {
		filter("Unattended").click();
	});
	const titles = () =>
		[...host.querySelectorAll(".chat-row-title")].map((t) => t.textContent);
	expect(titles()).toEqual(["Nightly", "Hook"]);
	expect(host.textContent).toContain("schedule");
	expect(host.querySelectorAll(".chat-unread-dot")).toHaveLength(1);
	await act(async () => {
		filter("Mine").click();
	});
	expect(titles()).toEqual(["Mine one"]);

	// Opening the chat records it as seen.
	host = await mount(list(2));
	expect(
		JSON.parse(localStorage.getItem("exporter.agents.seen") ?? "{}"),
	).toEqual({ "2": "2026-12-14T10:00:00.000Z" });
	expect(host.querySelectorAll(".chat-unread-dot")).toHaveLength(0);
});
