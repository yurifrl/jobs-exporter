import type { AgentChat } from "@exporter/contract";

export const CHAT_FILTERS = ["All", "Mine", "Unattended", "Live"] as const;
export type ChatFilter = (typeof CHAT_FILTERS)[number];

const UNATTENDED = ["schedule", "webhook"];
const LIVE = ["starting", "ready", "working", "pausing"];
const FINISHED = ["ready", "paused", "ended", "failed"];

/** What shows on a row for who started the chat; nothing for page, CLI or agent. */
const ORIGIN_LABEL: Partial<Record<AgentChat["startedBy"], string>> = {
	schedule: "schedule",
	webhook: "webhook",
	chat: "chat",
	mcp: "MCP",
};

export function originLabel(chat: Pick<AgentChat, "startedBy">) {
	return ORIGIN_LABEL[chat.startedBy] ?? null;
}

export function isUnattended(chat: Pick<AgentChat, "startedBy">) {
	return UNATTENDED.includes(chat.startedBy);
}

/** Chat id to the ISO time it was last opened. */
export type SeenMap = Record<string, string>;

/** An unattended chat that finished after it was last opened. */
export function isUnread(
	chat: Pick<
		AgentChat,
		"id" | "startedBy" | "state" | "queued" | "lastActivityAt"
	>,
	seen: SeenMap,
) {
	if (!isUnattended(chat) || chat.queued !== 0) return false;
	if (!FINISHED.includes(chat.state)) return false;
	const opened = seen[String(chat.id)];
	return (
		opened === undefined || Date.parse(chat.lastActivityAt) > Date.parse(opened)
	);
}

/**
 * The chats a filter keeps, in their order. Mine and Unattended also keep the
 * children of a kept chat, so a tree stays whole; Live keeps only live chats.
 */
export function filterChats(
	chats: readonly AgentChat[],
	filter: ChatFilter,
): AgentChat[] {
	if (filter === "All") return [...chats];
	if (filter === "Live") return chats.filter((c) => LIVE.includes(c.state));
	const own = (c: AgentChat) =>
		filter === "Mine"
			? c.startedBy === "page" || c.startedBy === "cli"
			: isUnattended(c);
	const byId = new Map(chats.map((c) => [c.id, c]));
	const kept = (c: AgentChat, hops = 0): boolean => {
		if (own(c)) return true;
		const parent =
			c.parentChatId === null ? undefined : byId.get(c.parentChatId);
		return parent !== undefined && hops < 20 && kept(parent, hops + 1);
	};
	return chats.filter((c) => kept(c));
}

const SEEN_KEY = "exporter.agents.seen";

export function readSeen(): SeenMap {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
		return typeof parsed === "object" && parsed !== null
			? (parsed as SeenMap)
			: {};
	} catch {
		return {};
	}
}

/** Record that a chat was opened with this much activity; returns the new map. */
export function markSeen(id: number, at: string): SeenMap {
	const seen = { ...readSeen(), [String(id)]: at };
	try {
		localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
	} catch {
		// Private mode: the mark lasts only until the page reloads.
	}
	return seen;
}
