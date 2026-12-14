import type { AgentChat } from "@exporter/contract";
import type { Failure } from "../../client.ts";
import { ErrorNote } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";
import { NewChat } from "./NewChat.tsx";

/** A chat's state as a coloured badge. */
export function ChatBadge({ state }: { state: AgentChat["state"] }) {
	const tone =
		state === "failed"
			? "failed"
			: state === "ready" || state === "working" || state === "starting"
				? "running"
				: "unknown";
	return <span className={`badge status-${tone}`}>{state}</span>;
}

/** Roots newest first, each followed by its children, indented. */
function inTreeOrder(chats: readonly AgentChat[]): [AgentChat, number][] {
	const byParent = new Map<number | null, AgentChat[]>();
	for (const chat of chats) {
		const siblings = byParent.get(chat.parentChatId) ?? [];
		siblings.push(chat);
		byParent.set(chat.parentChatId, siblings);
	}
	const known = new Set(chats.map((chat) => chat.id));
	const rows: [AgentChat, number][] = [];
	const walk = (chat: AgentChat, depth: number) => {
		rows.push([chat, depth]);
		for (const child of byParent.get(chat.id) ?? []) walk(child, depth + 1);
	};
	for (const chat of chats) {
		// A child whose parent is not in the list is shown as a root.
		if (chat.parentChatId === null || !known.has(chat.parentChatId)) {
			walk(chat, 0);
		}
	}
	return rows;
}

/** The chats as a tree, and a button for a new blank chat. */
export function ChatList({
	chats,
	failure,
	openId,
	canCreate,
	reason,
}: {
	/** Kept current by the stream (useAgentStream); null until read. */
	chats: AgentChat[] | null;
	failure: Failure | null;
	openId: number | null;
	canCreate: boolean;
	/** Why "New chat" is off, when it is. */
	reason: string | null;
}) {
	return (
		<nav className="chat-list" aria-label="Chats">
			<NewChat
				disabled={!canCreate}
				reason={reason}
				onCreated={(id) => navigate(`#agents/${id}`)}
			/>
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not load chats" />
			)}
			{chats === null ? (
				failure === null && <p className="muted">Loading chats…</p>
			) : chats.length === 0 ? (
				<p className="empty">No chats yet.</p>
			) : (
				<ul>
					{inTreeOrder(chats).map(([chat, depth]) => (
						<li key={chat.id} style={{ paddingLeft: `${depth * 14}px` }}>
							<a
								href={`#agents/${chat.id}`}
								className={chat.id === openId ? "chat-row open" : "chat-row"}
							>
								<span className="chat-row-title">{chat.title}</span>
								<span className="muted small">
									{chat.agent ?? "blank"} · {chat.harness}
								</span>
								<span>
									<ChatBadge state={chat.state} />
									{chat.queued > 0 && (
										<span className="muted small"> · {chat.queued} queued</span>
									)}
								</span>
							</a>
						</li>
					))}
				</ul>
			)}
		</nav>
	);
}
