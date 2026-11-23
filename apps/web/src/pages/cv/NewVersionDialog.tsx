import type { CvVersionSummary, SubmissionSummary } from "@exporter/contract";
import { useEffect, useId, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { CopyButton } from "../../components/ui.tsx";

/**
 * "New version for a job": pick a submission, the version to start from and,
 * if you want, what to change. It starts the `cv-tailor` agent, which makes
 * the copy and marks every change for review. With agents off it shows the
 * sentence to give Claude Code or the chat instead.
 */
export function NewVersionDialog({
	submissions,
	versions,
	agentsEnabled,
	onClose,
	onStarted,
}: {
	submissions: readonly SubmissionSummary[];
	versions: readonly CvVersionSummary[];
	/** Whether `agents.run` works; null while it is not known. */
	agentsEnabled: boolean | null;
	onClose: () => void;
	/** Called when the run was started. */
	onStarted: () => void;
}) {
	const prefix = useId();
	const base = versions.find((v) => v.name === "default") ?? versions[0];
	const [submissionId, setSubmissionId] = useState<number | null>(
		submissions[0]?.id ?? null,
	);
	const [fromId, setFromId] = useState<number | null>(base?.id ?? null);
	const [instruction, setInstruction] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		const close = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		document.addEventListener("keydown", close);
		return () => document.removeEventListener("keydown", close);
	}, [onClose]);

	const submission = submissions.find((s) => s.id === submissionId);
	const from = versions.find((v) => v.id === fromId);
	const sentence = `Make a CV version for submission ${submissionId ?? "?"}${submission ? ` (${submission.title}, ${submission.companyName})` : ""}, starting from version ${from?.name ?? "default"}${instruction.trim() === "" ? "" : `: ${instruction.trim()}`}`;

	async function start() {
		if (submissionId === null) return;
		setBusy(true);
		setError(null);
		try {
			await client.agents.run({
				name: "cv-tailor",
				inputs: [
					{ name: "submissionId", value: String(submissionId) },
					...(fromId === null
						? []
						: [{ name: "fromVersionId", value: String(fromId) }]),
					...(instruction.trim() === ""
						? []
						: [{ name: "instruction", value: instruction.trim() }]),
				],
			});
			onStarted();
			onClose();
		} catch (failure) {
			setError(failureOf(failure).message);
		}
		setBusy(false);
	}

	return (
		<div className="cvv-overlay">
			<div
				className="cvv-dialog"
				role="dialog"
				aria-modal="true"
				aria-label="New version for a job"
			>
				<h2>New version for a job</h2>
				{submissions.length === 0 ? (
					<p className="muted">
						There is no submission yet. Make one from a posting or on the
						Submissions tab, then come back.
					</p>
				) : (
					<div className="sm-form">
						<label htmlFor={`${prefix}-sub`}>
							<span>The job (a submission)</span>
							<select
								id={`${prefix}-sub`}
								value={submissionId ?? ""}
								onChange={(event) =>
									setSubmissionId(Number(event.target.value))
								}
							>
								{submissions.map((s) => (
									<option key={s.id} value={s.id}>
										{s.title}, {s.companyName} ({s.currentStage})
									</option>
								))}
							</select>
						</label>
						<label htmlFor={`${prefix}-from`}>
							<span>Start from</span>
							<select
								id={`${prefix}-from`}
								value={fromId ?? ""}
								onChange={(event) => setFromId(Number(event.target.value))}
							>
								{versions.map((v) => (
									<option key={v.id} value={v.id}>
										{v.name} (r{v.revisionNumber})
									</option>
								))}
							</select>
						</label>
						<label htmlFor={`${prefix}-ins`}>
							<span>What to change (optional)</span>
							<textarea
								id={`${prefix}-ins`}
								rows={3}
								placeholder="For example: keep it to one page, lead with incident response"
								value={instruction}
								onChange={(event) => setInstruction(event.target.value)}
							/>
						</label>
						{agentsEnabled === true ? (
							<p className="muted small">
								Claude copies the version, changes it for the job and marks
								every change for you to accept or reject. It never attaches it
								to the submission.
							</p>
						) : (
							<div className="cvp-sentence">
								<p className="muted small">
									{agentsEnabled === false
										? "Running agents is off (AGENTS_ENABLED). Give this sentence to Claude Code or the chat; it reaches the same operations, and the new version shows up here to review."
										: "Checking whether agents are on…"}
								</p>
								<code className="cvp-code">{sentence}</code>
								<CopyButton text={sentence} label="Copy the sentence" />
							</div>
						)}
						{error !== null && <p className="field-error">{error}</p>}
					</div>
				)}
				<div className="cvv-dialog-acts">
					<button type="button" onClick={onClose}>
						Close
					</button>
					<button
						type="button"
						className="primary"
						disabled={busy || agentsEnabled !== true || submissionId === null}
						onClick={() => void start()}
					>
						{busy ? "Starting…" : "Ask Claude"}
					</button>
				</div>
			</div>
		</div>
	);
}
