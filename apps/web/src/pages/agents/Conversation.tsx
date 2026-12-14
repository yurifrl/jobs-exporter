import type {
	AgentChatDetail,
	AgentChatMessage,
	AgentChatPart,
} from "@exporter/contract";
import { useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { useRefreshWhile } from "../../components/RunStatus.tsx";
import { ErrorNote, formatNumber, useLoad } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";
import { ChatBadge } from "./ChatList.tsx";
import { Composer } from "./Composer.tsx";

/** Re-read every second while something is starting, working or queued. */
const CHAT_REFRESH_MS = 1000;

function isBusy(chat: AgentChatDetail): boolean {
	return (
		chat.state === "starting" ||
		chat.state === "working" ||
		chat.messages.some(
			(message) => message.state === "queued" || message.state === "running",
		)
	);
}

/** The open chat: its header, its messages with their replies, and the composer. */
export function Conversation({ id }: { id: number | null }) {
	if (id === null) {
		return (
			<div className="chat-conversation">
				<p className="empty">Pick a chat, or start a new one.</p>
			</div>
		);
	}
	return <OpenConversation key={id} id={id} />;
}

function OpenConversation({ id }: { id: number }) {
	const load = useCallback(() => client.agents.chats.get({ id }), [id]);
	const loaded = useLoad(load);
	const refresh = useCallback(
		() => loaded.reload({ quiet: true }),
		[loaded.reload],
	);
	useRefreshWhile(
		loaded.data !== null && isBusy(loaded.data),
		refresh,
		CHAT_REFRESH_MS,
	);

	if (loaded.failure?.code === "NOT_FOUND") {
		return (
			<div className="chat-conversation">
				<p className="empty">This chat was deleted.</p>
			</div>
		);
	}
	if (loaded.data === null) {
		return (
			<div className="chat-conversation">
				{loaded.failure !== null ? (
					<ErrorNote failure={loaded.failure} what="Could not load the chat" />
				) : (
					<p className="muted">Loading chat…</p>
				)}
			</div>
		);
	}
	const chat = loaded.data;
	if (chat.state === "deleted") {
		return (
			<div className="chat-conversation">
				<p className="empty">This chat was deleted.</p>
			</div>
		);
	}
	return (
		<div className="chat-conversation">
			<Header chat={chat} />
			<div className="chat-messages">
				{chat.messages.map((message) => (
					<Message key={message.id} message={message} />
				))}
			</div>
			<Composer chat={chat} onSent={() => loaded.reload({ quiet: true })} />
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

function Message({ message }: { message: AgentChatMessage }) {
	const latest = Math.max(0, ...message.parts.map((part) => part.attempt));
	const parts = message.parts.filter((part) => part.attempt === latest);
	const sender =
		message.sentBy === "page" || message.sentBy === "cli"
			? "you"
			: message.sentBy;
	return (
		<div className="chat-message">
			<div className="msg msg-user">
				<div className="msg-role">
					{sender} · {message.state}
					{message.attempts > 1 && ` · attempt ${message.attempts}`}
				</div>
				<p className="msg-text">{message.text}</p>
			</div>
			<div className="chat-reply">
				{parts.map((part) => (
					<Part key={`${part.attempt}-${part.position}`} part={part} />
				))}
				{message.state === "running" && message.activity !== null && (
					<p className="muted small">{message.activity}</p>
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
