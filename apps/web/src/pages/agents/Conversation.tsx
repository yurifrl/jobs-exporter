import type {
	AgentChatDetail,
	AgentChatMessage,
	AgentChatPart,
} from "@exporter/contract";
import { useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { ErrorNote, formatNumber } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";
import { ChatBadge } from "./ChatList.tsx";
import { Composer } from "./Composer.tsx";

/** 1st, 2nd, 3rd, 4th, ... 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
	const teen = n % 100 >= 11 && n % 100 <= 13;
	const suffix = teen
		? "th"
		: ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10];
	return `${n}${suffix ?? "th"}`;
}

/**
 * The open chat: its header, its messages with their replies, and the
 * composer. `chat` is kept current by the stream (useAgentStream).
 */
export function Conversation({
	id,
	chat,
	failure,
}: {
	id: number | null;
	chat: AgentChatDetail | null;
	failure: Failure | null;
}) {
	if (id === null) {
		return (
			<div className="chat-conversation">
				<p className="empty">Pick a chat, or start a new one.</p>
			</div>
		);
	}
	if (failure?.code === "NOT_FOUND" || chat?.state === "deleted") {
		return (
			<div className="chat-conversation">
				<p className="empty">This chat was deleted.</p>
			</div>
		);
	}
	if (chat === null || chat.id !== id) {
		return (
			<div className="chat-conversation">
				{failure !== null ? (
					<ErrorNote failure={failure} what="Could not load the chat" />
				) : (
					<p className="muted">Loading chat…</p>
				)}
			</div>
		);
	}
	// Each queued message's place in the queue, in the order they will run.
	const queue = chat.messages
		.filter((message) => message.state === "queued")
		.map((message) => message.id);
	return (
		<div className="chat-conversation">
			<Header chat={chat} />
			<div className="chat-messages">
				{chat.messages.map((message) => (
					<Message
						key={message.id}
						chatId={chat.id}
						message={message}
						place={queue.indexOf(message.id) + 1}
					/>
				))}
			</div>
			<Composer chat={chat} />
		</div>
	);
}

/** Runs one of the chat's controls, keeping its failure to show. */
function useControl() {
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const run = async (action: () => Promise<unknown>) => {
		setBusy(true);
		setFailure(null);
		try {
			await action();
		} catch (error) {
			setFailure(failureOf(error));
		} finally {
			setBusy(false);
		}
	};
	return { busy, failure, run };
}

/** What a paused or pausing chat says about itself. */
export function pauseLine(
	chat: Pick<AgentChatDetail, "state" | "desired" | "pauseReason">,
): string | null {
	if (
		chat.state === "pausing" ||
		(chat.desired === "paused" && chat.state !== "paused")
	) {
		return "Pausing: the turn is stopped and the sandbox suspended.";
	}
	if (chat.state !== "paused") return null;
	return chat.pauseReason === "idle"
		? "Paused after 30 idle minutes to free its sandbox. A new message brings it back up; its files and memory are kept."
		: "Paused by you: its sandbox is suspended, its files and memory are kept. Messages wait until you press Continue.";
}

function Header({ chat }: { chat: AgentChatDetail }) {
	const control = useControl();
	const remove = () => {
		if (!confirm(`Delete the chat "${chat.title}" and every chat under it?`)) {
			return;
		}
		void control.run(async () => {
			await client.agents.chats.delete({ id: chat.id });
			navigate("#agents");
		});
	};
	const stoppable = chat.state === "working" || chat.state === "starting";
	const pausable =
		chat.desired === "run" &&
		(chat.state === "ready" ||
			chat.state === "working" ||
			chat.state === "starting");
	const continuable = chat.state === "paused" || chat.state === "failed";
	const act = (action: () => Promise<unknown>) => () => control.run(action);
	return (
		<div className="chat-head">
			<div className="panel-head">
				<h3>{chat.title}</h3>
				<span className="chat-controls">
					{stoppable && (
						<button
							type="button"
							disabled={control.busy}
							onClick={act(() => client.agents.chats.stop({ id: chat.id }))}
						>
							Stop
						</button>
					)}{" "}
					{pausable && (
						<button
							type="button"
							disabled={control.busy}
							onClick={act(() => client.agents.chats.pause({ id: chat.id }))}
						>
							Pause
						</button>
					)}{" "}
					{continuable && (
						<button
							type="button"
							disabled={control.busy}
							onClick={act(() => client.agents.chats.continue({ id: chat.id }))}
						>
							Continue
						</button>
					)}{" "}
					<button type="button" disabled={control.busy} onClick={remove}>
						Delete
					</button>
				</span>
			</div>
			{(chat.parentChatId !== null || chat.children.length > 0) && (
				<p className="small chat-family">
					{chat.parentChatId !== null && (
						<>
							Started by the agent in{" "}
							<a href={`#agents/${chat.parentChatId}`}>
								chat {chat.parentChatId}
							</a>{" "}
							(level {chat.level}).{" "}
						</>
					)}
					{chat.children.length > 0 && (
						<>
							Agents it started:{" "}
							{chat.children.map((child, index) => (
								<span key={child.id}>
									{index > 0 && ", "}
									<a href={`#agents/${child.id}`}>{child.title}</a>{" "}
									<ChatBadge state={child.state} />
								</span>
							))}
						</>
					)}
				</p>
			)}
			<p className="muted small">
				{chat.agent ?? "blank"} · {chat.harness} ·{" "}
				<ChatBadge state={chat.state} />
				{chat.taskName !== null && ` · ${chat.taskName}`}
				{` · ${formatNumber(chat.inputTokens)} in / ${formatNumber(chat.outputTokens)} out`}
			</p>
			{chat.requests.length > 0 && (
				<details className="chat-requests">
					<summary>App requests ({chat.requests.length})</summary>
					{chat.requests.map((request) => (
						<div key={request.requestId}>
							<p className="small">
								<strong>{request.name ?? request.kind}</strong> ·{" "}
								{request.state === "handling"
									? "handling"
									: request.ok
										? "ok"
										: "refused"}
							</p>
							{request.answer !== null && (
								<pre className="chat-request-answer">{request.answer}</pre>
							)}
						</div>
					))}
				</details>
			)}
			{pauseLine(chat) !== null && (
				<p className="muted small" data-testid="pause-line">
					{pauseLine(chat)}
				</p>
			)}
			{chat.error !== null && <p className="field-error">{chat.error}</p>}
			{control.failure !== null && <ErrorNote failure={control.failure} />}
		</div>
	);
}

function Message({
	chatId,
	message,
	place,
}: {
	chatId: number;
	message: AgentChatMessage;
	/** Its place in the queue, 1 for the next; 0 when not queued. */
	place: number;
}) {
	const control = useControl();
	const latest = Math.max(0, ...message.parts.map((part) => part.attempt));
	const parts = message.parts.filter((part) => part.attempt === latest);
	const earlier = [
		...new Set(
			message.parts
				.filter((part) => part.attempt < latest)
				.map((part) => part.attempt),
		),
	];
	const sender =
		message.sentBy === "page" || message.sentBy === "cli" ? (
			"you"
		) : message.sentBy === "agent" && message.fromChatId !== null ? (
			<>
				the agent in{" "}
				<a href={`#agents/${message.fromChatId}`}>chat {message.fromChatId}</a>
			</>
		) : (
			message.sentBy
		);
	const state =
		message.state === "queued" && place > 0
			? `queued, ${ordinal(place)}`
			: message.state;
	const retryable = message.state === "failed" || message.state === "stopped";
	return (
		<div className="chat-message" data-message={message.id}>
			<div className="msg msg-user">
				<div className="msg-role">
					{sender} · {state}
					{message.attempts > 1 && ` · attempt ${message.attempts}`}
				</div>
				<p className="msg-text">{message.text}</p>
			</div>
			<div className="chat-reply">
				{earlier.map((attempt) => (
					<details key={attempt} className="chat-attempt muted">
						<summary>Attempt {attempt}</summary>
						{message.parts
							.filter((part) => part.attempt === attempt)
							.map((part) => (
								<Part key={`${part.attempt}-${part.position}`} part={part} />
							))}
					</details>
				))}
				{parts.map((part) => (
					<Part key={`${part.attempt}-${part.position}`} part={part} />
				))}
				{message.state === "running" && (
					<p className="muted small chat-activity">
						{message.activity ?? "working"}…
					</p>
				)}
				{message.error !== null && (
					<p className="field-error">{message.error}</p>
				)}
				{retryable && (
					<div className="chat-retry">
						<button
							type="button"
							disabled={control.busy}
							onClick={() =>
								control.run(() =>
									client.agents.chats.retry({
										id: chatId,
										messageId: message.id,
									}),
								)
							}
						>
							Retry
						</button>{" "}
						<span className="muted small">
							What the failed attempt did in the sandbox or the app stays; a
							retry may do it again.
						</span>
						{control.failure !== null && (
							<ErrorNote failure={control.failure} />
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** Claude Code's and omp's names for the app's operations as tools. */
const APP_TOOL_PREFIXES = ["mcp__exporter__", "mcp__exporter_"];

/**
 * The chat a subagent tool reached, from its input (`id`) or its answer
 * ("agent 12 answered", "started agent 12"); null for any other tool.
 */
export function agentOfTool(
	tool: string,
	input: string,
	output: string | null,
): number | null {
	if (!/^agents_(start|send|status|wait)$/.test(tool)) return null;
	const fromInput = /"id"\s*:\s*"?(\d+)/.exec(input)?.[1];
	const fromOutput = /\bagent (\d+)\b/.exec(output ?? "")?.[1];
	const found = Number(fromInput ?? fromOutput);
	return Number.isInteger(found) && found > 0 ? found : null;
}

function Part({ part }: { part: AgentChatPart }) {
	if (part.kind === "text") {
		return <p className="msg msg-text">{part.input}</p>;
	}
	if (part.kind === "thinking") {
		return (
			<details className="chat-thinking muted">
				<summary>thinking…</summary>
				{part.input !== "" && <p className="msg-text">{part.input}</p>}
			</details>
		);
	}
	const name = part.toolName ?? "tool";
	const app = APP_TOOL_PREFIXES.find((prefix) => name.startsWith(prefix));
	const short = app === undefined ? name : name.slice(app.length);
	const agent =
		app === undefined ? null : agentOfTool(short, part.input, part.output);
	return (
		<details className="tool">
			<summary>
				{app === undefined ? (
					name
				) : (
					<>
						{short} <span className="badge">app</span>
					</>
				)}
				{agent !== null && (
					<>
						{" "}
						→ <a href={`#agents/${agent}`}>chat {agent}</a>
					</>
				)}
				{part.isError && <span className="status-failed"> error</span>}
			</summary>
			<pre>{part.input}</pre>
			<pre>{part.output ?? "running…"}</pre>
		</details>
	);
}
