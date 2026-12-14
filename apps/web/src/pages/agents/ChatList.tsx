import { AGENT_HARNESSES, type AgentChat } from "@exporter/contract";
import { type FormEvent, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { ErrorNote } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";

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
	const [harness, setHarness] =
		useState<(typeof AGENT_HARNESSES)[number]>("claude-code");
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
				harness,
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
			<label className="small">
				Harness{" "}
				<select
					value={harness}
					onChange={(event) =>
						setHarness(event.target.value as (typeof AGENT_HARNESSES)[number])
					}
					aria-label="Harness"
				>
					{AGENT_HARNESSES.map((name) => (
						<option key={name} value={name}>
							{name === "claude-code" ? "Claude Code" : name}
						</option>
					))}
				</select>
			</label>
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
