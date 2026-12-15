import type { AgentChat } from "@exporter/contract";
import { type FormEvent, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { ErrorNote } from "../../components/ui.tsx";

const CLOSED: Partial<Record<AgentChat["state"], string>> = {
	deleting: "This chat is being deleted.",
	deleted: "This chat was deleted.",
	ended: "This chat has ended.",
};

/**
 * The box under a conversation: send a message, queued when a turn runs.
 * The message shows up through the stream.
 */
export function Composer({
	chat,
}: {
	chat: Pick<AgentChat, "id" | "state" | "pauseReason">;
}) {
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const closed = CLOSED[chat.state] ?? null;
	const queues = chat.state === "working" || chat.state === "starting";
	const waits = chat.state === "paused" && chat.pauseReason !== "idle";

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (text.trim() === "") return;
		setBusy(true);
		setFailure(null);
		try {
			await client.agents.chats.send({ id: chat.id, text });
			setText("");
		} catch (error) {
			setFailure(failureOf(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<form className="chat-composer" onSubmit={submit}>
			<textarea
				value={text}
				onChange={(event) => setText(event.target.value)}
				placeholder={closed ?? "Message"}
				aria-label="Message"
				rows={3}
				disabled={closed !== null}
			/>
			{failure !== null && <ErrorNote failure={failure} />}
			<div>
				<button type="submit" disabled={closed !== null || busy}>
					Send
				</button>
				{queues && (
					<span className="muted small">
						{" "}
						A turn is running: this message will be queued.
					</span>
				)}
				{waits && (
					<span className="muted small">
						{" "}
						The chat is paused: this message waits until you press Continue.
					</span>
				)}
				{closed !== null && <span className="muted small"> {closed}</span>}
			</div>
		</form>
	);
}
