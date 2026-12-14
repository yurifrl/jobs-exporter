import type { AgentChat } from "@exporter/contract";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { useRefreshWhile } from "../../components/RunStatus.tsx";
import { ErrorNote, LoadGate, useLoad } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";

const LIVE_STATES: readonly AgentChat["state"][] = [
	"starting",
	"working",
	"pausing",
	"deleting",
];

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
	openId,
	canCreate,
	reason,
}: {
	openId: number | null;
	canCreate: boolean;
	/** Why "New chat" is off, when it is. */
	reason: string | null;
}) {
	const load = useCallback(() => client.agents.chats.list({}), []);
	const loaded = useLoad(load);
	const refresh = useCallback(
		() => loaded.reload({ quiet: true }),
		[loaded.reload],
	);
	// Every second while a chat changes on its own, every 5 s otherwise (a
	// chat deleted or answered elsewhere), and whenever another chat opens.
	const live =
		loaded.data?.chats.some((chat) => LIVE_STATES.includes(chat.state)) ??
		false;
	useRefreshWhile(true, refresh, live ? 1000 : 5000);
	useEffect(() => {
		if (openId !== undefined) refresh();
	}, [openId, refresh]);

	return (
		<nav className="chat-list" aria-label="Chats">
			<NewChat
				disabled={!canCreate}
				reason={reason}
				onCreated={(id) => {
					loaded.reload({ quiet: true });
					navigate(`#agents/${id}`);
				}}
			/>
			<LoadGate loaded={loaded} what="chats">
				{(data) =>
					data.chats.length === 0 ? (
						<p className="empty">No chats yet.</p>
					) : (
						<ul>
							{inTreeOrder(data.chats).map(([chat, depth]) => (
								<li key={chat.id} style={{ paddingLeft: `${depth * 14}px` }}>
									<a
										href={`#agents/${chat.id}`}
										className={
											chat.id === openId ? "chat-row open" : "chat-row"
										}
									>
										<span className="chat-row-title">{chat.title}</span>
										<span className="muted small">
											{chat.agent ?? "blank"} · {chat.harness}
										</span>
										<span>
											<ChatBadge state={chat.state} />
											{chat.queued > 0 && (
												<span className="muted small">
													{" "}
													· {chat.queued} queued
												</span>
											)}
										</span>
									</a>
								</li>
							))}
						</ul>
					)
				}
			</LoadGate>
		</nav>
	);
}

function NewChat({
	disabled,
	reason,
	onCreated,
}: {
	disabled: boolean;
	reason: string | null;
	onCreated: (id: number) => void;
}) {
	const [open, setOpen] = useState(false);
	const [title, setTitle] = useState("");
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setFailure(null);
		try {
			const chat = await client.agents.chats.create({
				...(title.trim() === "" ? {} : { title }),
				...(text.trim() === "" ? {} : { text }),
				harness: "claude-code",
			});
			setOpen(false);
			setTitle("");
			setText("");
			onCreated(chat.id);
		} catch (error) {
			setFailure(failureOf(error));
		} finally {
			setBusy(false);
		}
	};

	if (!open) {
		return (
			<div>
				<button
					type="button"
					disabled={disabled}
					title={disabled ? (reason ?? undefined) : undefined}
					onClick={() => setOpen(true)}
				>
					New chat
				</button>
				{disabled && reason !== null && <p className="muted small">{reason}</p>}
			</div>
		);
	}
	return (
		<form className="chat-new" onSubmit={submit}>
			<input
				value={title}
				onChange={(event) => setTitle(event.target.value)}
				placeholder="Title (optional)"
				aria-label="Title"
				maxLength={120}
			/>
			<textarea
				value={text}
				onChange={(event) => setText(event.target.value)}
				placeholder="First message"
				aria-label="First message"
				rows={3}
			/>
			{failure !== null && <ErrorNote failure={failure} />}
			<div>
				<button type="submit" disabled={busy}>
					{busy ? "Starting…" : "Start"}
				</button>{" "}
				<button type="button" onClick={() => setOpen(false)}>
					Cancel
				</button>
			</div>
		</form>
	);
}
