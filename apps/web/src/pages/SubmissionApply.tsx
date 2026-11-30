import type { Field, Submission, SubmissionAttempt } from "@exporter/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	ErrorNote,
	ExternalLink,
	formatDateTime,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";

/** How often a running attempt is looked at again. */
const REFRESH_MS = 2000;

/** What a value will be sent as, in short. */
function summary(field: Field): string {
	const value = field.value;
	if (value === null) return "";
	if (value.choices !== undefined) return value.choices.join(", ");
	if (value.yesNo !== undefined) return value.yesNo ? "Yes" : "No";
	if (value.amount !== undefined) {
		return `${value.amount} ${(value.currency ?? "").toUpperCase()} per ${value.period ?? ""}`;
	}
	if (value.fileName !== undefined) return value.fileName;
	return value.date ?? value.text ?? "";
}

/** A screenshot of an attempt, loaded when asked (or at once for the newest). */
function Shot({
	submissionId,
	attempt,
	which,
	auto,
}: {
	submissionId: number;
	attempt: SubmissionAttempt;
	which: "before" | "after";
	auto: boolean;
}) {
	const [image, setImage] = useState<string | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);

	const show = useCallback(async () => {
		setFailure(null);
		setBusy(true);
		try {
			const { base64 } = await client.submissions.attemptImage({
				id: submissionId,
				attemptId: attempt.id,
				which,
			});
			setImage(`data:image/png;base64,${base64}`);
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}, [submissionId, attempt.id, which]);

	useEffect(() => {
		if (auto) void show();
	}, [auto, show]);

	return (
		<div className="apply-shot">
			{image === null ? (
				<button
					type="button"
					className="sm-small-button"
					disabled={busy}
					onClick={() => void show()}
				>
					{busy ? "Loading…" : `Show the ${which} screenshot`}
				</button>
			) : (
				<figure>
					<img
						src={image}
						alt={`The form ${which === "before" ? "filled, before the click" : "after the click"}`}
					/>
					<figcaption className="muted small">
						{which === "before"
							? "The filled form, before the click"
							: "The page after the click"}
					</figcaption>
				</figure>
			)}
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not load the screenshot" />
			)}
		</div>
	);
}

function AttemptCard({
	submissionId,
	attempt,
	newestDone,
}: {
	submissionId: number;
	attempt: SubmissionAttempt;
	newestDone: boolean;
}) {
	const running = attempt.outcome === null;
	return (
		<li className="apply-attempt">
			<div className="apply-attempt-head">
				<strong>{attempt.kind === "submit" ? "Submit" : "Preview"}</strong>
				<span
					className={`badge ${
						running
							? "status-running"
							: attempt.outcome === "failed"
								? "status-failed"
								: "status-ok"
					}`}
				>
					{attempt.outcome ?? "running"}
				</span>
				<span className="muted small">
					{formatDateTime(attempt.startedAt)} · {attempt.driver}
				</span>
			</div>
			{attempt.reason !== null && (
				<p
					className={
						attempt.outcome === "failed"
							? "apply-reason failed"
							: "apply-reason"
					}
				>
					{attempt.reason}
				</p>
			)}
			{attempt.finalUrl !== null && (
				<p className="small">
					Final address:{" "}
					<ExternalLink href={attempt.finalUrl}>
						{attempt.finalUrl}
					</ExternalLink>
				</p>
			)}
			{attempt.hasBefore && (
				<Shot
					submissionId={submissionId}
					attempt={attempt}
					which="before"
					auto={newestDone}
				/>
			)}
			{attempt.hasAfter && (
				<Shot
					submissionId={submissionId}
					attempt={attempt}
					which="after"
					auto={false}
				/>
			)}
			{attempt.pageText !== null && attempt.pageText !== "" && (
				<details>
					<summary className="small">The page's text</summary>
					<pre className="apply-text">{attempt.pageText}</pre>
				</details>
			)}
		</li>
	);
}

/**
 * Apply through the app (SM4, the submitting half): the state, "Preview the
 * filled form", "Submit application" and the attempts with their evidence.
 * It is also the approval screen (`#submission/<id>/apply`): while an AI's
 * request waits, the page shows it at the top. Every click carries the
 * fingerprint of the values this page was showing, so the app refuses when
 * they changed since.
 */
export function SubmissionApply({
	submission,
	onSaved,
	focus,
}: {
	submission: Submission;
	onSaved: () => void;
	focus: boolean;
}) {
	const load = useCallback(
		() => client.submissions.listAttempts({ id: submission.id }),
		[submission.id],
	);
	const attempts = useLoad(load);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);
	const panel = useRef<HTMLDivElement>(null);

	const list = attempts.data?.attempts ?? [];
	const running = list.some((attempt) => attempt.outcome === null);

	// Look again while an attempt runs; when it ends the submission changed too.
	const { reload } = attempts;
	const wasRunning = useRef(false);
	useEffect(() => {
		if (running) {
			const timer = setInterval(() => reload({ quiet: true }), REFRESH_MS);
			wasRunning.current = true;
			return () => clearInterval(timer);
		}
		if (wasRunning.current) {
			wasRunning.current = false;
			onSaved();
		}
	}, [running, reload, onSaved]);

	useEffect(() => {
		if (focus) panel.current?.scrollIntoView({ block: "start" });
	}, [focus]);

	async function start(kind: "preview" | "submit") {
		if (
			kind === "submit" &&
			!window.confirm(
				`Send this application to ${submission.companyName}? This cannot be undone.`,
			)
		) {
			return;
		}
		setFailure(null);
		setBusy(true);
		try {
			await client.submissions[kind]({
				id: submission.id,
				fingerprint: submission.fingerprint,
			});
			reload({ quiet: true });
			onSaved();
		} catch (error) {
			setFailure(failureOf(error));
			// A conflict means the page is out of date: look again.
			onSaved();
		}
		setBusy(false);
	}

	const awaiting = submission.applyAction === "awaiting_approval";
	const { allowed, reason } = submission.canSubmit;
	const newestDone = list.find((a) => a.outcome !== null)?.id;

	return (
		<div className="sm-section apply-panel" id="apply" ref={panel}>
			<div className="panel-head">
				<h3>Apply through the app</h3>
				<span
					className={`badge apply-state-${submission.applyAction}`}
					title="Where applying through the app stands"
				>
					{submission.applyAction.replace("_", " ")}
				</span>
			</div>
			{awaiting && (
				<p className="apply-banner" role="status">
					An AI asked you to review this. Check the values, preview the form,
					then submit. Changing a value first takes it out of this state.
				</p>
			)}
			{!allowed && reason !== null && <p className="muted">{reason}</p>}
			{allowed && (
				<>
					<details open={awaiting}>
						<summary className="small">
							Values that will be sent ({submission.fields.length})
						</summary>
						<dl className="apply-values">
							{submission.fields.map((field) => (
								<div key={field.id}>
									<dt>
										{field.label}
										{field.required ? " *" : ""}
									</dt>
									<dd>
										{summary(field) === "" ? (
											<span className="muted">no value</span>
										) : (
											summary(field)
										)}
									</dd>
								</div>
							))}
						</dl>
						<p className="muted small">
							The form:{" "}
							<ExternalLink href={submission.formUrl}>
								{submission.formUrl}
							</ExternalLink>
							{submission.cvVersionName !== null &&
								`. CV: ${submission.cvVersionName}`}
							{submission.cvRevisionId === null &&
								". No CV attached. Attach one in the CV section above."}
						</p>
					</details>
					<div className="sm-section">
						<h3>Cover letter</h3>
						<p className="muted small">
							{submission.coverLetter === null ? (
								<>
									Not written.{" "}
									<a href={`#submission/${submission.id}/cover`}>
										Write the letter
									</a>
									.
								</>
							) : (
								<>
									Sent with the application:{" "}
									<a href={`#submission/${submission.id}/cover`}>
										open the letter
									</a>
									.
								</>
							)}
						</p>
						{submission.coverLetter !== null && (
							<p className="cover-letter">{submission.coverLetter}</p>
						)}
					</div>
					<div className="apply-actions">
						<button
							type="button"
							disabled={busy || running}
							onClick={() => void start("preview")}
						>
							Preview the filled form
						</button>
						<button
							type="button"
							className="apply-submit"
							disabled={busy || running}
							onClick={() => void start("submit")}
						>
							Submit application
						</button>
						{running && <span className="muted">An attempt is running…</span>}
					</div>
					<p className="muted small">
						The app opens the form in a browser, fills it and, for Submit,
						presses its button. It never opens LinkedIn, and a login page or a
						captcha stops it: then apply by hand with Copy all.
					</p>
				</>
			)}
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not start the attempt" />
			)}
			<LoadGate loaded={attempts} what="the attempts">
				{() =>
					list.length === 0 ? (
						<p className="empty">No preview or submit yet.</p>
					) : (
						<ul className="apply-attempts">
							{list.map((attempt) => (
								<AttemptCard
									key={attempt.id}
									submissionId={submission.id}
									attempt={attempt}
									newestDone={attempt.id === newestDone}
								/>
							))}
						</ul>
					)
				}
			</LoadGate>
		</div>
	);
}
