import type { AgentChat } from "@exporter/contract";
import { useEffect, useState } from "react";
import type { Failure } from "../../client.ts";
import { ErrorNote } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";
import {
	CHAT_FILTERS,
	type ChatFilter,
	filterChats,
	isUnread,
	markSeen,
	originLabel,
	readSeen,
} from "./chatFilters.ts";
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
	const [filter, setFilter] = useState<ChatFilter>("All");
	const [seen, setSeen] = useState(readSeen);
	const open = chats?.find((chat) => chat.id === openId);
	const openActivity = open?.lastActivityAt;
	// Opening a chat marks what it did so far as seen.
	useEffect(() => {
		if (openId !== null && openActivity !== undefined) {
			setSeen(markSeen(openId, openActivity));
		}
	}, [openId, openActivity]);
	const shown = chats === null ? [] : filterChats(chats, filter);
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
				<>
					<fieldset className="chat-filters" aria-label="Filter chats">
						{CHAT_FILTERS.map((name) => (
							<button
								key={name}
								type="button"
								className={name === filter ? "chat-filter on" : "chat-filter"}
								aria-pressed={name === filter}
								onClick={() => setFilter(name)}
							>
								{name}
							</button>
						))}
					</fieldset>
					{shown.length === 0 && (
						<p className="empty">
							No {filter === "All" ? "" : `${filter.toLowerCase()} `}chats.
						</p>
					)}
					<ul>
						{inTreeOrder(shown).map(([chat, depth]) => {
							const unread = isUnread(chat, seen);
							const origin = originLabel(chat);
							return (
								<li key={chat.id} style={{ paddingLeft: `${depth * 14}px` }}>
									<a
										href={`#agents/${chat.id}`}
										className={
											chat.id === openId ? "chat-row open" : "chat-row"
										}
									>
										<span
											className={
												unread ? "chat-row-title chat-unread" : "chat-row-title"
											}
										>
											{unread && (
												<span
													className="chat-unread-dot"
													role="img"
													aria-label="unread"
												/>
											)}
											{chat.title}
										</span>
										<span className="muted small">
											{chat.agent ?? "blank"} · {chat.harness}
										</span>
										<span>
											<ChatBadge state={chat.state} />
											{origin !== null && (
												<span className="badge chat-origin"> {origin}</span>
											)}
											{chat.queued > 0 && (
												<span className="muted small">
													{" "}
													· {chat.queued} queued
												</span>
											)}
										</span>
									</a>
								</li>
							);
						})}
					</ul>
				</>
			)}
		</nav>
	);
}
