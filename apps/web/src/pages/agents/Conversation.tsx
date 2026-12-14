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
						message={message}
						place={queue.indexOf(message.id) + 1}
					/>
				))}
			</div>
			<Composer chat={chat} />
		</div>
	);
}

function Header({ chat }: { chat: AgentChatDetail }) {
	const [failure, setFailure] = useState<Failure | null>(null);
	const remove = async () => {
		if (!confirm(`Delete the chat "${chat.title}" and every chat under it?`)) {
			return;
		}
		try {
			await client.agents.chats.delete({ id: chat.id });
			navigate("#agents");
		} catch (error) {
			setFailure(failureOf(error));
		}
	};
	return (
		<div className="chat-head">
			<div className="panel-head">
				<h3>{chat.title}</h3>
				<button type="button" onClick={remove}>
					Delete
				</button>
			</div>
			<p className="muted small">
				{chat.agent ?? "blank"} · {chat.harness} ·{" "}
				<ChatBadge state={chat.state} />
				{chat.taskName !== null && ` · ${chat.taskName}`}
				{` · ${formatNumber(chat.inputTokens)} in / ${formatNumber(chat.outputTokens)} out`}
			</p>
			{chat.error !== null && <p className="field-error">{chat.error}</p>}
			{failure !== null && <ErrorNote failure={failure} />}
		</div>
	);
}

function Message({
	message,
	place,
}: {
	message: AgentChatMessage;
	/** Its place in the queue, 1 for the next; 0 when not queued. */
	place: number;
}) {
	const latest = Math.max(0, ...message.parts.map((part) => part.attempt));
	const parts = message.parts.filter((part) => part.attempt === latest);
	const sender =
		message.sentBy === "page" || message.sentBy === "cli"
			? "you"
			: message.sentBy;
	const state =
		message.state === "queued" && place > 0
			? `queued, ${ordinal(place)}`
			: message.state;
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
			</div>
		</div>
	);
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
	return (
		<details className="tool">
			<summary>
				{part.toolName ?? "tool"}
				{part.isError && <span className="status-failed"> error</span>}
			</summary>
			<pre>{part.input}</pre>
			<pre>{part.output ?? "running…"}</pre>
		</details>
	);
}
