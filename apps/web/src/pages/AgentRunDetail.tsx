import { useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import { AgentBadge } from "../components/AgentRunForm.tsx";
import {
	ErrorNote,
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { useRefreshWhileRunning } from "./Agents.tsx";

/**
 * One agent run: its inputs, every step in order (the model's text, each call
 * with its short request and result, the runs of agents it called as links),
 * and its answer. Reads again every few seconds while it runs.
 */
export function AgentRunDetail({ id }: { id: number | null }) {
	const load = useCallback(
		() =>
			id === null
				? Promise.reject(new Error("No run ID in the address"))
				: client.agents.getRun({ id }),
		[id],
	);
	const run = useLoad(load);
	const refresh = useCallback(() => run.reload({ quiet: true }), [run.reload]);
	useRefreshWhileRunning(run.data === null ? [] : [run.data], refresh);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);

	async function cancel() {
		if (id === null) return;
		setFailure(null);
		setBusy(true);
		try {
			await client.agents.cancelRun({ id });
			refresh();
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<section className="panel">
			<p>
				<a href="#agents">← Agents</a>
			</p>
			<LoadGate loaded={run} what="the run">
				{(data) => (
					<article className="agent-run">
						<div className="panel-head">
							<h2>
								Run #{data.id}: {data.agent}
							</h2>
							<AgentBadge status={data.status} />
							{data.status === "running" && (
								<button type="button" disabled={busy} onClick={cancel}>
									{busy ? "Cancelling…" : "Cancel"}
								</button>
							)}
						</div>
						{failure !== null && (
							<ErrorNote failure={failure} what="Could not cancel the run" />
						)}
						<p className="muted small">
							Started by {data.startedBy} at {formatDateTime(data.startedAt)}
							{data.finishedAt !== null &&
								`, finished ${formatDateTime(data.finishedAt)}`}
							{` · ${data.stepCount} model calls · ${formatNumber(data.inputTokens)} tokens in, ${formatNumber(data.outputTokens)} out`}
						</p>
						<p className="small">
							{data.parentRunId !== null && (
								<>
									Called by{" "}
									<a href={`#agentrun/${data.parentRunId}`}>
										run #{data.parentRunId}
									</a>
									.{" "}
								</>
							)}
							{data.submissionId !== null && (
								<a href={`#submission/${data.submissionId}`}>
									Submission {data.submissionId}
								</a>
							)}
						</p>

						<h3>Inputs</h3>
						{data.inputs.length === 0 ? (
							<p className="muted">None.</p>
						) : (
							<ul>
								{data.inputs.map((input) => (
									<li key={input.name}>
										<strong>{input.name}</strong>: {input.value}
									</li>
								))}
							</ul>
						)}

						<h3>Steps</h3>
						{data.steps.length === 0 ? (
							<p className="muted">
								{data.status === "running" ? "Starting…" : "No steps."}
							</p>
						) : (
							<ol className="agent-steps">
								{data.steps.map((step) => (
									<li
										key={step.number}
										className={step.ok ? "agent-step" : "agent-step failed"}
									>
										<div className="agent-step-head">
											<span className="badge">{step.kind}</span>
											{step.name !== null && <code>{step.name}</code>}
											{!step.ok && (
												<span className="status-failed">failed</span>
											)}
											{step.childRunId !== null && (
												<a href={`#agentrun/${step.childRunId}`}>
													run #{step.childRunId}
												</a>
											)}
											<span className="muted small">
												{formatDateTime(step.createdAt)}
											</span>
										</div>
										{step.request !== "" && (
											<pre className="agent-text">{step.request}</pre>
										)}
										{step.result !== "" && (
											<pre className="agent-text">{step.result}</pre>
										)}
									</li>
								))}
							</ol>
						)}

						{data.error !== null && (
							<>
								<h3>Error</h3>
								<p className="field-error">{data.error}</p>
							</>
						)}
						{data.answer !== null && (
							<>
								<h3>Answer</h3>
								<pre className="agent-text agent-answer">{data.answer}</pre>
							</>
						)}
					</article>
				)}
			</LoadGate>
		</section>
	);
}
