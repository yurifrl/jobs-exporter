import type { AgentRun, AgentSummary } from "@exporter/contract";
import { type FormEvent, useId, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import { ErrorNote } from "./ui.tsx";

/** How often a run that is still running is read again. */
export const AGENT_REFRESH_MS = 3000;

/**
 * The form that starts an agent run: one control per input of the agent's
 * file. An input in `fixed` (the submission's ID, on a submission's page) is
 * sent as given and not shown. Starting a run does not wait for it: the run
 * comes back running, and `onStarted` gets it.
 */
export function AgentRunForm({
	agent,
	enabled,
	fixed = {},
	onStarted,
}: {
	agent: AgentSummary;
	/** False when running agents is turned off (`AGENTS_ENABLED`). */
	enabled: boolean;
	fixed?: Record<string, string>;
	onStarted: (run: AgentRun) => void;
}) {
	const prefix = useId();
	const shown = agent.inputs.filter((input) => !(input.name in fixed));
	const [values, setValues] = useState<Record<string, string>>({});
	const [failure, setFailure] = useState<Failure | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFailure(null);
		setMessage(null);
		const missing = shown.find(
			(input) => input.required && (values[input.name] ?? "").trim() === "",
		);
		if (missing !== undefined) {
			setMessage(`${missing.name} is required.`);
			return;
		}
		const inputs = [
			...Object.entries(fixed).map(([name, value]) => ({ name, value })),
			...shown
				.map((input) => ({
					name: input.name,
					value: (values[input.name] ?? "").trim(),
				}))
				.filter((input) => input.value !== ""),
		];
		setBusy(true);
		try {
			const run = await client.agents.run({ name: agent.name, inputs });
			setValues({});
			onStarted(run);
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<form className="sm-form agent-form" onSubmit={submit} noValidate>
			{shown.map((input) => (
				<label key={input.name} htmlFor={`${prefix}-${input.name}`}>
					<span>
						{input.name}
						{input.required && <span className="required"> *</span>}{" "}
						<span className="muted small">{input.description}</span>
					</span>
					{input.type === "yes_no" ? (
						<select
							className="agent-field"
							id={`${prefix}-${input.name}`}
							value={values[input.name] ?? ""}
							onChange={(e) =>
								setValues({ ...values, [input.name]: e.target.value })
							}
						>
							<option value="" />
							<option value="yes">yes</option>
							<option value="no">no</option>
						</select>
					) : input.type === "number" ? (
						<input
							className="agent-field"
							id={`${prefix}-${input.name}`}
							inputMode="numeric"
							value={values[input.name] ?? ""}
							onChange={(e) =>
								setValues({ ...values, [input.name]: e.target.value })
							}
						/>
					) : (
						<textarea
							className="agent-field"
							id={`${prefix}-${input.name}`}
							rows={2}
							value={values[input.name] ?? ""}
							onChange={(e) =>
								setValues({ ...values, [input.name]: e.target.value })
							}
						/>
					)}
				</label>
			))}
			{message !== null && <p className="field-error">{message}</p>}
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not start the run" />
			)}
			<div className="op-actions">
				<button type="submit" disabled={busy || !enabled || !agent.valid}>
					{busy ? "Starting…" : `Run ${agent.name}`}
				</button>
				{!enabled && (
					<span className="muted small">
						Running agents is turned off (AGENTS_ENABLED).
					</span>
				)}
			</div>
		</form>
	);
}

/** An agent run's status as a badge. */
export function AgentBadge({ status }: { status: AgentRun["status"] }) {
	const tone =
		status === "running"
			? "status-running"
			: status === "done"
				? "status-ok"
				: status === "failed"
					? "status-failed"
					: "status-unknown";
	return <span className={`badge ${tone}`}>{status}</span>;
}
