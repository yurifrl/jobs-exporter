import type {
	FoundThread,
	LinkedThread,
	MailDraft,
	MailThreadRead,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import { ErrorNote, formatDateTime, useLoad } from "../components/ui.tsx";

/** Same helper as the submission page's: one call at a time for one control. */
function useAction(onDone: () => void) {
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);
	async function run<T>(
		call: () => Promise<T>,
	): Promise<{ ok: true; value: T } | { ok: false }> {
		setFailure(null);
		setBusy(true);
		try {
			const value = await call();
			onDone();
			setBusy(false);
			return { ok: true, value };
		} catch (error) {
			setFailure(failureOf(error));
			setBusy(false);
			return { ok: false };
		}
	}
	return { failure, busy, run };
}

/** Addresses typed in a box: separated by commas, semicolons or spaces. */
function parseAddresses(text: string): string[] {
	return text
		.split(/[\s,;]+/)
		.map((address) => address.trim())
		.filter((address) => address !== "");
}

/**
 * The Mail panel of a submission (SM5): find its Gmail threads, link them,
 * read them, and write, save and send drafts. Hidden when mail is turned off
 * (the API answers PRECONDITION_FAILED).
 */
export function SubmissionMail({ submissionId }: { submissionId: number }) {
	const loadThreads = useCallback(
		() => client.mail.listThreads({ id: submissionId }),
		[submissionId],
	);
	const loadDrafts = useCallback(
		() => client.mail.listDrafts({ id: submissionId }),
		[submissionId],
	);
	const threads = useLoad(loadThreads);
	const drafts = useLoad(loadDrafts);
	const refresh = useCallback(() => {
		threads.reload({ quiet: true });
		drafts.reload({ quiet: true });
	}, [threads.reload, drafts.reload]);

	if (threads.failure?.code === "PRECONDITION_FAILED") return null;
	if (threads.failure !== null) {
		return (
			<div className="sm-section">
				<h3>Mail</h3>
				<ErrorNote failure={threads.failure} what="Could not load the mail" />
			</div>
		);
	}
	if (threads.data === null || drafts.data === null) {
		return (
			<div className="sm-section">
				<h3>Mail</h3>
				<p className="muted">Loading the mail…</p>
			</div>
		);
	}

	return (
		<div className="sm-section sm-mail">
			<h3>Mail</h3>
			<FindMail
				submissionId={submissionId}
				linked={threads.data.threads}
				onLinked={refresh}
			/>
			<LinkedThreads
				submissionId={submissionId}
				threads={threads.data.threads}
				onChanged={refresh}
			/>
			<Drafts
				submissionId={submissionId}
				threads={threads.data.threads}
				drafts={drafts.data.drafts}
				onChanged={refresh}
			/>
		</div>
	);
}

// Finding -----------------------------------------------------------------

function FindMail({
	submissionId,
	linked,
	onLinked,
}: {
	submissionId: number;
	linked: LinkedThread[];
	onLinked: () => void;
}) {
	const [query, setQuery] = useState("");
	const [found, setFound] = useState<FoundThread[] | null>(null);
	const search = useAction(() => undefined);
	const link = useAction(onLinked);
	const linkedIds = new Set(linked.map((thread) => thread.gmailThreadId));

	async function find(event: FormEvent) {
		event.preventDefault();
		const result = await search.run(() =>
			client.mail.search({
				id: submissionId,
				...(query.trim() === "" ? {} : { query: query.trim() }),
			}),
		);
		if (result.ok) {
			setQuery(result.value.query);
			setFound(result.value.threads);
		}
	}

	return (
		<div>
			<form className="sm-form" onSubmit={find} noValidate>
				<label>
					Gmail search
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Empty: the search the app builds from the company and its people"
					/>
				</label>
				<div className="op-actions">
					<button type="submit" disabled={search.busy}>
						{search.busy ? "Searching…" : "Find mail"}
					</button>
				</div>
			</form>
			{search.failure !== null && (
				<ErrorNote failure={search.failure} what="Could not search the mail" />
			)}
			{found !== null &&
				(found.length === 0 ? (
					<p className="empty">No threads found.</p>
				) : (
					<ul className="mail-threads">
						{found.map((thread) => {
							const isLinked =
								thread.linked || linkedIds.has(thread.gmailThreadId);
							return (
								<li key={thread.gmailThreadId}>
									<div className="mail-thread-head">
										<strong>{thread.subject || "(no subject)"}</strong>
										<span className="muted nowrap">
											{formatDateTime(thread.lastMessageAt)}
										</span>
									</div>
									<div className="muted small">
										{thread.messageCount}{" "}
										{thread.messageCount === 1 ? "message" : "messages"} ·{" "}
										{thread.participants.join(", ")}
									</div>
									<div className="mail-snippet">{thread.snippet}</div>
									<div className="op-actions">
										{isLinked ? (
											<span className="badge">linked</span>
										) : (
											<button
												type="button"
												className="sm-small-button"
												disabled={link.busy}
												onClick={async () => {
													const result = await link.run(() =>
														client.mail.link({
															id: submissionId,
															gmailThreadId: thread.gmailThreadId,
														}),
													);
													if (result.ok) {
														setFound((previous) =>
															(previous ?? []).map((item) =>
																item.gmailThreadId === thread.gmailThreadId
																	? { ...item, linked: true }
																	: item,
															),
														);
													}
												}}
											>
												Link
											</button>
										)}
									</div>
								</li>
							);
						})}
					</ul>
				))}
			{link.failure !== null && (
				<ErrorNote failure={link.failure} what="Could not link the thread" />
			)}
		</div>
	);
}

// Linked threads ------------------------------------------------------------

function LinkedThreads({
	submissionId,
	threads,
	onChanged,
}: {
	submissionId: number;
	threads: LinkedThread[];
	onChanged: () => void;
}) {
	const [open, setOpen] = useState<{
		threadId: number;
		read: MailThreadRead;
	} | null>(null);
	const read = useAction(onChanged);
	const unlink = useAction(onChanged);

	return (
		<div>
			<h4>Linked threads</h4>
			{threads.length === 0 ? (
				<p className="empty">No thread is linked to this submission yet.</p>
			) : (
				<ul className="mail-threads">
					{threads.map((thread) => (
						<li key={thread.id}>
							<div className="mail-thread-head">
								<strong>{thread.subject || "(no subject)"}</strong>
								<span className="muted nowrap">
									{formatDateTime(thread.lastMessageAt)}
								</span>
							</div>
							<div className="muted small">
								{thread.participants.join(", ")}
								{thread.linkedBy === "ai" && (
									<>
										{" "}
										<span className="badge" title="Linked by an AI">
											linked by AI
										</span>
									</>
								)}
							</div>
							<div className="mail-snippet">{thread.snippet}</div>
							<div className="op-actions">
								<button
									type="button"
									className="sm-small-button"
									disabled={read.busy}
									onClick={async () => {
										if (open?.threadId === thread.id) {
											setOpen(null);
											return;
										}
										const result = await read.run(() =>
											client.mail.readThread({
												id: submissionId,
												threadId: thread.id,
											}),
										);
										if (result.ok) {
											setOpen({ threadId: thread.id, read: result.value });
										}
									}}
								>
									{open?.threadId === thread.id ? "Close" : "Read"}
								</button>
								<button
									type="button"
									className="sm-small-button"
									disabled={unlink.busy}
									onClick={() => {
										if (
											window.confirm(
												`Unlink "${thread.subject || "(no subject)"}"? The mail stays in Gmail.`,
											)
										) {
											if (open?.threadId === thread.id) setOpen(null);
											void unlink.run(() =>
												client.mail.unlink({
													id: submissionId,
													threadId: thread.id,
												}),
											);
										}
									}}
								>
									Unlink
								</button>
							</div>
							{open?.threadId === thread.id && (
								<div className="mail-messages">
									{open.read.messages.map((message) => (
										<article key={message.id} className="mail-message">
											<div className="muted small">
												<strong>{message.from}</strong> to {message.to}
												{message.cc !== "" && `, cc ${message.cc}`} ·{" "}
												{formatDateTime(message.date)}
											</div>
											<pre className="mail-text">{message.text}</pre>
											{message.attachments.length > 0 && (
												<div className="muted small">
													Attachments: {message.attachments.join(", ")}
												</div>
											)}
										</article>
									))}
								</div>
							)}
						</li>
					))}
				</ul>
			)}
			{read.failure !== null && (
				<ErrorNote failure={read.failure} what="Could not read the thread" />
			)}
			{unlink.failure !== null && (
				<ErrorNote failure={unlink.failure} what="Could not unlink" />
			)}
		</div>
	);
}

// Drafts --------------------------------------------------------------------

function Drafts({
	submissionId,
	threads,
	drafts,
	onChanged,
}: {
	submissionId: number;
	threads: LinkedThread[];
	drafts: MailDraft[];
	onChanged: () => void;
}) {
	const create = useAction(onChanged);
	return (
		<div>
			<h4>Drafts</h4>
			{drafts.length === 0 ? (
				<p className="empty">
					No drafts. An AI can write one for you to review, or start one here.
				</p>
			) : (
				<ul className="mail-drafts">
					{drafts.map((draft) => (
						<li key={draft.id}>
							<DraftEditor
								submissionId={submissionId}
								draft={draft}
								threads={threads}
								onChanged={onChanged}
							/>
						</li>
					))}
				</ul>
			)}
			<div className="op-actions">
				<button
					type="button"
					disabled={create.busy}
					onClick={() =>
						void create.run(() => client.mail.setDraft({ id: submissionId }))
					}
				>
					New draft
				</button>
			</div>
			{create.failure !== null && (
				<ErrorNote failure={create.failure} what="Could not start a draft" />
			)}
		</div>
	);
}

function DraftEditor({
	submissionId,
	draft,
	threads,
	onChanged,
}: {
	submissionId: number;
	draft: MailDraft;
	threads: LinkedThread[];
	onChanged: () => void;
}) {
	const sent = draft.status === "sent";
	const sending = draft.status === "sending";
	const [to, setTo] = useState(draft.to.join(", "));
	const [cc, setCc] = useState(draft.cc.join(", "));
	const [subject, setSubject] = useState(draft.subject);
	const [body, setBody] = useState(draft.body);
	const [threadId, setThreadId] = useState<number | null>(draft.threadId);
	// When the stored draft changes (an AI edited it, a save), the boxes show it.
	const [seen, setSeen] = useState(draft.updatedAt);
	if (seen !== draft.updatedAt) {
		setSeen(draft.updatedAt);
		setTo(draft.to.join(", "));
		setCc(draft.cc.join(", "));
		setSubject(draft.subject);
		setBody(draft.body);
		setThreadId(draft.threadId);
	}
	const save = useAction(onChanged);
	const remove = useAction(onChanged);
	const send = useAction(onChanged);
	const settle = useAction(onChanged);

	const edits = () => ({
		id: submissionId,
		draftId: draft.id,
		threadId,
		to: parseAddresses(to),
		cc: parseAddresses(cc),
		subject,
		body,
	});

	if (sending) {
		return (
			<div className="mail-draft mail-sending">
				<div>
					<span
						className="badge"
						title="The app called Gmail and has no answer"
					>
						sending
					</span>{" "}
					<span className="muted small">
						The send ended without an answer, so the app does not know whether
						Gmail sent this message to {draft.to.join(", ")}. Look in Gmail (the
						Sent label), then say what you found.
					</span>
				</div>
				<strong>{draft.subject || "(no subject)"}</strong>
				<pre className="mail-text">{draft.body}</pre>
				<div className="op-actions">
					<button
						type="button"
						disabled={settle.busy}
						onClick={() =>
							void settle.run(() =>
								client.mail.resolveDraft({
									id: submissionId,
									draftId: draft.id,
									outcome: "sent",
								}),
							)
						}
					>
						It was sent
					</button>
					<button
						type="button"
						disabled={settle.busy}
						onClick={() =>
							void settle.run(() =>
								client.mail.resolveDraft({
									id: submissionId,
									draftId: draft.id,
									outcome: "draft",
								}),
							)
						}
					>
						It was not sent
					</button>
				</div>
				{settle.failure !== null && (
					<ErrorNote
						failure={settle.failure}
						what="Could not settle the draft"
					/>
				)}
			</div>
		);
	}

	if (sent) {
		return (
			<div className="mail-draft mail-sent">
				<div className="muted small">
					Sent {formatDateTime(draft.sentAt)} to {draft.to.join(", ")}
					{draft.cc.length > 0 && `, cc ${draft.cc.join(", ")}`}
				</div>
				<strong>{draft.subject || "(no subject)"}</strong>
				<pre className="mail-text">{draft.body}</pre>
			</div>
		);
	}

	return (
		<div className="mail-draft">
			{draft.origin === "ai" && (
				<div>
					<span className="badge" title="Last written by an AI">
						written by AI
					</span>{" "}
					<span className="muted small">Review it before you send it.</span>
				</div>
			)}
			<div className="sm-form-row">
				<label>
					To
					<input
						value={to}
						onChange={(e) => setTo(e.target.value)}
						placeholder="name@example.com, ..."
					/>
				</label>
				<label>
					Cc
					<input value={cc} onChange={(e) => setCc(e.target.value)} />
				</label>
			</div>
			<div className="sm-form-row">
				<label>
					Subject
					<input value={subject} onChange={(e) => setSubject(e.target.value)} />
				</label>
				<label>
					Reply in
					<select
						value={threadId ?? ""}
						onChange={(e) =>
							setThreadId(e.target.value === "" ? null : Number(e.target.value))
						}
					>
						<option value="">a new conversation</option>
						{threads.map((thread) => (
							<option key={thread.id} value={thread.id}>
								{thread.subject || "(no subject)"}
							</option>
						))}
					</select>
				</label>
			</div>
			<label>
				Message
				<textarea
					rows={8}
					value={body}
					onChange={(e) => setBody(e.target.value)}
				/>
			</label>
			<div className="op-actions">
				<button
					type="button"
					disabled={save.busy || send.busy}
					onClick={() => void save.run(() => client.mail.setDraft(edits()))}
				>
					Save
				</button>
				<button
					type="button"
					disabled={remove.busy || send.busy}
					onClick={() => {
						if (window.confirm("Delete this draft? This cannot be undone.")) {
							void remove.run(() =>
								client.mail.deleteDraft({
									id: submissionId,
									draftId: draft.id,
								}),
							);
						}
					}}
				>
					Delete
				</button>
				<button
					type="button"
					className="mail-send"
					disabled={send.busy || save.busy}
					onClick={() => {
						const recipients = parseAddresses(to);
						if (recipients.length === 0) {
							window.alert("Add a recipient first.");
							return;
						}
						if (
							!window.confirm(`Send this message to ${recipients.join(", ")}?`)
						) {
							return;
						}
						// What is in the boxes is what is sent: save it first. A send that
						// fails may have left the draft sending: load it again.
						void send
							.run(async () => {
								await client.mail.setDraft(edits());
								return client.mail.send({
									id: submissionId,
									draftId: draft.id,
								});
							})
							.then((result) => {
								if (!result.ok) onChanged();
							});
					}}
				>
					{send.busy ? "Sending…" : "Send"}
				</button>
			</div>
			{save.failure !== null && (
				<ErrorNote failure={save.failure} what="Could not save the draft" />
			)}
			{remove.failure !== null && (
				<ErrorNote failure={remove.failure} what="Could not delete the draft" />
			)}
			{send.failure !== null && (
				<ErrorNote failure={send.failure} what="Could not send the message" />
			)}
		</div>
	);
}
