import { useChat } from "@ai-sdk/react";
import { actionMessage, type SendParams } from "@exporter/blocks";
import { DefaultChatTransport, getToolName, isToolUIPart } from "ai";
import { type FormEvent, useEffect, useState } from "react";
import { Blocks, documentOf } from "./Blocks.tsx";
import { parseErrorBody } from "./client.ts";

const transport = new DefaultChatTransport({ api: "/chat" });

/**
 * The transport puts a failed response's body in the error message. When it
 * is the API's `{ code, status, message }`, show that plainly.
 */
function chatError(error: Error): string {
	const body = parseErrorBody(error.message);
	return body ? `${body.code}: ${body.message}` : error.message;
}

function json(value: unknown): string {
	return value === undefined ? "" : JSON.stringify(value, null, 2);
}

/** `GET /chat/status`: null while unknown, or the one line to show when off. */
function useChatOff(): string | null {
	const [off, setOff] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		fetch("/chat/status")
			.then((response) => response.json())
			.then((body: { configured?: boolean; message?: string }) => {
				if (live && body.configured === false) {
					setOff(
						body.message ??
							"The chat is off: set ANTHROPIC_API_KEY and CHAT_MODEL for the API.",
					);
				}
			})
			.catch(() => undefined);
		return () => {
			live = false;
		};
	}, []);
	return off;
}

/**
 * What a drawn button or row does: it sends its action as the person's next
 * message, unless a reply is still arriving, when it sends nothing.
 */
export function actionHandler({
	busy,
	clearError,
	send,
}: {
	busy: boolean;
	clearError: () => void;
	send: (text: string) => void;
}) {
	return (params: SendParams) => {
		if (busy) return;
		clearError();
		send(actionMessage(params));
	};
}

export function Chat() {
	const off = useChatOff();
	const { messages, sendMessage, status, error, clearError, stop } = useChat({
		transport,
	});
	const [text, setText] = useState("");
	const busy = status === "submitted" || status === "streaming";

	function submit(event: FormEvent) {
		event.preventDefault();
		const question = text.trim();
		if (question === "" || busy) {
			return;
		}
		clearError();
		void sendMessage({ text: question });
		setText("");
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Chat</h2>
				<span className="muted">{status}</span>
			</div>
			<div className="messages">
				{off !== null && <p className="bad chat-error">{off}</p>}
				{off === null && messages.length === 0 && (
					<p className="muted">
						Ask about the postings: "best-paid roles open to Brazil without a
						degree", "which skills pay most for SRE roles", "what should I
						change in my CV". The chat calls the operations above.
					</p>
				)}
				{messages.map((message) => (
					<div key={message.id} className={`msg msg-${message.role}`}>
						<div className="msg-role">{message.role}</div>
						{message.parts.map((part, index) => {
							const key = `${message.id}-${index}`;
							if (part.type === "text") {
								return (
									<p key={key} className="msg-text">
										{part.text}
									</p>
								);
							}
							if (isToolUIPart(part) && getToolName(part) === "render_ui") {
								// Generative UI (L1 of the study plan). A document the API
								// refused goes back to the model, which fixes it; only a
								// note shows here.
								if (part.state === "output-error") {
									return (
										<p key={key} className="muted small">
											The model's UI did not pass the check; it is trying again.
										</p>
									);
								}
								if (part.state !== "output-available") {
									return (
										<p key={key} className="muted small">
											Drawing…
										</p>
									);
								}
								const drawn = documentOf(part.output);
								return "errors" in drawn ? (
									<p key={key} className="bad small">
										The UI could not be drawn:{" "}
										{drawn.errors
											.map((e) => `${e.path} ${e.message}`)
											.join("; ")}
									</p>
								) : (
									<Blocks
										key={key}
										document={drawn.document}
										onAction={actionHandler({
											busy,
											clearError,
											send: (text) => void sendMessage({ text }),
										})}
									/>
								);
							}
							if (isToolUIPart(part)) {
								return (
									<div key={key} className="tool">
										<div>
											<code>{getToolName(part)}</code>{" "}
											<span className="muted">{part.state}</span>
										</div>
										<pre>input: {json(part.input)}</pre>
										{part.state === "output-available" && (
											<pre>output: {json(part.output)}</pre>
										)}
										{part.state === "output-error" && (
											<pre className="bad">error: {part.errorText}</pre>
										)}
									</div>
								);
							}
							return null;
						})}
					</div>
				))}
				{error && <p className="bad chat-error">{chatError(error)}</p>}
			</div>
			<form className="ask" onSubmit={submit}>
				<input
					value={text}
					onChange={(event) => setText(event.target.value)}
					placeholder={off === null ? "Ask something…" : "The chat is off"}
					aria-label="Message"
					disabled={off !== null}
				/>
				{busy ? (
					<button type="button" onClick={() => void stop()}>
						Stop
					</button>
				) : (
					<button type="submit" disabled={text.trim() === ""}>
						Send
					</button>
				)}
			</form>
		</section>
	);
}
