import type { CvVersion, Submission } from "@exporter/contract";
import { type RefObject, useEffect, useRef, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { CopyButton } from "../../components/ui.tsx";
import { InlineEdit, type SheetEntry } from "./CvSheet.tsx";

const CHANGE_LABEL: Record<string, string> = {
	reworded: "reworded",
	added: "added",
	removed: "removed",
	moved: "moved",
	archived: "archived",
	shown: "shown",
};

/** A line that says what an entry is. */
const lineOf = (entry: SheetEntry) =>
	((entry.title ?? "").trim() || (entry.text ?? "").trim() || "(empty)").slice(
		0,
		90,
	);

type Line = { id: number; who: "you" | "claude"; text: string; runId?: number };

/**
 * The Review tab: the job, the brief, the changes that wait for Yuri, and the
 * box that asks Claude for another change.
 */
export function ReviewPanel({
	version,
	pending,
	job,
	agentsEnabled,
	message,
	onMessage,
	messageBox,
	onFlash,
	onDecide,
	onChanged,
	onBrief,
}: {
	version: CvVersion;
	/** The entries that wait, in CV order. */
	pending: readonly SheetEntry[];
	/** The submission the version is for; null while it loads or when there is none. */
	job: Submission | null;
	/** Whether `agents.run` works; null while it is not known. */
	agentsEnabled: boolean | null;
	message: string;
	onMessage: (text: string) => void;
	messageBox: RefObject<HTMLTextAreaElement | null>;
	onFlash: (entry: SheetEntry) => void;
	onDecide: (
		entry: SheetEntry,
		decision: "accept" | "reject",
	) => Promise<string | null>;
	/** The version changed behind the page's back (an agent run ended). */
	onChanged: () => void;
	/** Saves the brief; resolves to a sentence when it is refused. */
	onBrief: (text: string) => Promise<string | null>;
}) {
	const [error, setError] = useState<{ id: string; text: string } | null>(null);
	const [log, setLog] = useState<Line[]>([]);
	const [working, setWorking] = useState<number | null>(null);
	const [sendError, setSendError] = useState<string | null>(null);
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const canRun = agentsEnabled === true;
	const sentence = `Change CV version ${version.name}: ${message.trim() || "<what you want changed>"}`;

	async function decide(entry: SheetEntry, decision: "accept" | "reject") {
		setError(null);
		const refusal = await onDecide(entry, decision);
		if (refusal !== null) setError({ id: entry.id, text: refusal });
	}

	async function send() {
		const text = message.trim();
		if (text === "") return;
		setSendError(null);
		try {
			const run = await client.agents.run({
				name: "cv-tailor",
				inputs: [
					...(version.submissionId === null
						? []
						: [{ name: "submissionId", value: String(version.submissionId) }]),
					{ name: "versionId", value: String(version.id) },
					{ name: "instruction", value: text },
				],
			});
			setLog((lines) => [...lines, { id: lines.length, who: "you", text }]);
			onMessage("");
			setWorking(run.id);
			let current = run;
			while (current.status === "running" && alive.current) {
				await new Promise((resolve) => setTimeout(resolve, 2500));
				if (!alive.current) return;
				current = await client.agents.getRun({ id: run.id });
			}
			if (!alive.current) return;
			setWorking(null);
			setLog((lines) => [
				...lines,
				{
					id: lines.length,
					who: "claude",
					text:
						current.status === "done"
							? (current.answer ?? "Done.")
							: `The run ${current.status}: ${current.error ?? "no reason given"}`,
					runId: current.id,
				},
			]);
			onChanged();
		} catch (failure) {
			setWorking(null);
			setSendError(failureOf(failure).message);
		}
	}

	return (
		<>
			<section className="cvp-sec">
				<h3>The job</h3>
				{version.submissionId === null ? (
					<p className="muted small">
						This version is not linked to a submission. Link one from a
						submission's page (attach this version to it), and the job shows
						here.
					</p>
				) : job === null ? (
					<p className="muted small">Loading the job…</p>
				) : (
					<>
						<p className="cvp-job-title">{job.title}</p>
						<p className="cvp-job-co">
							{job.companyName} <span className="chip">{job.currentStage}</span>
						</p>
						<p className="small">
							<a href={`#submission/${job.id}`}>Open the submission</a>
							{job.postingId !== null && (
								<>
									{" · "}
									<a href={`#posting/${job.postingId}`}>Open the posting</a>
								</>
							)}
						</p>
					</>
				)}
				<div className="cvp-brief">
					<InlineEdit
						value={version.brief ?? ""}
						label="the brief"
						multiline
						placeholder="No brief yet. Click to write what the posting asks for and the gaps; Claude writes one when it tailors a version."
						display={
							version.brief !== null && version.brief.trim() !== ""
								? version.brief
								: undefined
						}
						onSave={(text) => onBrief(text)}
					/>
				</div>
			</section>

			<section className="cvp-sec cvp-changes">
				<h3>
					Changes{" "}
					<span className="muted">
						{pending.length === 0
							? "none waiting"
							: `${pending.length} waiting`}
					</span>
				</h3>
				{pending.length === 0 && (
					<p className="muted small">
						Nothing waits for review. When Claude changes this version, each
						change is listed here and marked on the page.
					</p>
				)}
				{pending.map((entry) => (
					<div key={entry.id} className="cvp-row">
						<button
							type="button"
							className="cvp-row-main"
							onClick={() => onFlash(entry)}
						>
							<span className={`dot p-${entry.change ?? "reworded"}`} />
							<span className="cvp-row-text">
								<span className="rid" title={entry.slug}>
									{entry.slug}
								</span>
								<span className="lbl">{entry.reason ?? lineOf(entry)}</span>
							</span>
							<span className="stt">
								{CHANGE_LABEL[entry.change ?? ""] ?? "changed"}
							</span>
						</button>
						<span className="cvp-row-acts">
							<button
								type="button"
								className="accept"
								onClick={() => void decide(entry, "accept")}
							>
								Accept
							</button>
							<button
								type="button"
								className="reject"
								onClick={() => void decide(entry, "reject")}
							>
								Reject
							</button>
						</span>
						{error?.id === entry.id && (
							<p className="field-error cvp-row-error" role="alert">
								{error.text}
							</p>
						)}
					</div>
				))}
			</section>

			<section className="cvp-sec cvp-chat">
				<h3>Ask Claude for another change</h3>
				{log.map((line) => (
					<p key={line.id} className={`msg ${line.who}`}>
						{line.text}
						{line.runId !== undefined && (
							<>
								{" "}
								<a href={`#agentrun/${line.runId}`}>run</a>
							</>
						)}
					</p>
				))}
				{working !== null && (
					<p className="msg claude">
						Claude is working…{" "}
						<a href={`#agentrun/${working}`}>watch the run</a>
					</p>
				)}
				<textarea
					ref={messageBox}
					className="cvp-box"
					rows={3}
					aria-label="What to change"
					placeholder="For example: shorten the Flutter Brazil bullets to 12"
					value={message}
					onChange={(event) => onMessage(event.target.value)}
				/>
				{sendError !== null && <p className="field-error">{sendError}</p>}
				{canRun ? (
					<p className="cvp-send">
						<span className="muted small">
							New changes show up on the page.
						</span>
						<button
							type="button"
							className="primary"
							disabled={working !== null || message.trim() === ""}
							onClick={() => void send()}
						>
							Send
						</button>
					</p>
				) : (
					<div className="cvp-sentence">
						<p className="muted small">
							{agentsEnabled === false
								? "Running agents is off (AGENTS_ENABLED). Give this sentence to Claude Code or the chat; it reaches the same operations, and the changes show up here to review."
								: "Checking whether agents are on…"}
						</p>
						<code className="cvp-code">{sentence}</code>
						<CopyButton text={sentence} label="Copy the sentence" />
					</div>
				)}
			</section>
		</>
	);
}
