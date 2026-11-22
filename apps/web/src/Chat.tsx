import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, getToolName, isToolUIPart } from "ai";
import { type FormEvent, useState } from "react";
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

export function Chat() {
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
				{messages.length === 0 && (
					<p className="muted">
						Ask about the app. The chat can call the operations above.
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
					placeholder="Ask something…"
					aria-label="Message"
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
