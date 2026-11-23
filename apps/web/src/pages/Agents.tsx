import type { AgentRun } from "@exporter/contract";
import { useCallback, useEffect } from "react";
import { client } from "../client.ts";
import {
	AGENT_REFRESH_MS,
	AgentBadge,
	AgentRunForm,
} from "../components/AgentRunForm.tsx";
import {
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { navigate } from "../route.ts";

/** Calls `refresh` every few seconds while some run is still running. */
export function useRefreshWhileRunning(
	runs: readonly AgentRun[],
	refresh: () => void,
): void {
	const running = runs.some((run) => run.status === "running");
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(refresh, AGENT_REFRESH_MS);
		return () => clearInterval(timer);
	}, [running, refresh]);
}

/**
 * The Agents tab (SM6): the agent files with what each may do, a form to run
 * one, and the recent runs. Reading works with running agents turned off.
 */
export function Agents() {
	const loadAgents = useCallback(() => client.agents.list({}), []);
	const loadRuns = useCallback(() => client.agents.listRuns({ limit: 30 }), []);
	const agents = useLoad(loadAgents);
	const runs = useLoad(loadRuns);
	const refreshRuns = useCallback(
		() => runs.reload({ quiet: true }),
		[runs.reload],
	);
	useRefreshWhileRunning(runs.data?.runs ?? [], refreshRuns);

	return (
		<>
			<section className="panel">
				<div className="panel-head">
					<h2>Agents</h2>
					{agents.data !== null && (
						<span className="muted">
							{agents.data.enabled
								? "Running agents is on"
								: "Running agents is off"}
						</span>
					)}
				</div>
				<p className="muted small">
					An agent is a file in <code>agents/</code>: its instructions, the
					operations it may call and the agents it may call. A run works on the
					worker, writes through the same operations as the chat (what it writes
					is marked as AI's), and can neither send nor submit anything.
				</p>
				<LoadGate loaded={agents} what="agents">
					{(data) => (
						<>
							{!data.enabled && (
								<p className="refusal">
									Running agents is turned off. Set{" "}
									<code>AGENTS_ENABLED=1</code> for the API and restart it. You
									can still read every agent here, and ask the chat to do the
									same task from its instructions.
								</p>
							)}
							{data.agents.length === 0 ? (
								<p className="empty">No agent files in the agents folder.</p>
							) : (
								<ul className="agent-list">
									{data.agents.map((agent) => (
										<li key={agent.name} className="agent-item">
											<h3>
												{agent.name}
												{!agent.valid && (
													<span className="badge status-failed"> invalid</span>
												)}
											</h3>
											<p>{agent.description}</p>
											{agent.error !== null && (
												<p className="field-error">{agent.error}</p>
											)}
											<p className="muted small">
												Tools: {agent.tools.join(", ") || "none"}
												{agent.agents.length > 0 &&
													` · Calls agents: ${agent.agents.join(", ")}`}
												{` · Model: ${agent.model} · Up to ${agent.maxSteps} steps`}
											</p>
											{agent.valid && (
												<details>
													<summary>Run it</summary>
													<AgentRunForm
														agent={agent}
														enabled={data.enabled}
														onStarted={(run) => navigate(`#agentrun/${run.id}`)}
													/>
												</details>
											)}
										</li>
									))}
								</ul>
							)}
						</>
					)}
				</LoadGate>
			</section>

			<section className="panel">
				<div className="panel-head">
					<h2>Recent runs</h2>
				</div>
				<LoadGate loaded={runs} what="agent runs">
					{(data) =>
						data.runs.length === 0 ? (
							<p className="empty">No agent runs yet.</p>
						) : (
							<AgentRunsTable runs={data.runs} />
						)
					}
				</LoadGate>
			</section>
		</>
	);
}

/** The runs as a table: the run, its agent, status and cost. */
export function AgentRunsTable({ runs }: { runs: readonly AgentRun[] }) {
	return (
		<div className="table-wrap">
			<table>
				<thead>
					<tr>
						<th>Run</th>
						<th>Agent</th>
						<th>Status</th>
						<th>Started by</th>
						<th>Steps</th>
						<th>Tokens</th>
						<th>Started</th>
					</tr>
				</thead>
				<tbody>
					{runs.map((run) => (
						<tr key={run.id}>
							<td>
								<a href={`#agentrun/${run.id}`}>#{run.id}</a>
							</td>
							<td>{run.agent}</td>
							<td>
								<AgentBadge status={run.status} />
							</td>
							<td>{run.startedBy}</td>
							<td>{run.stepCount}</td>
							<td className="nowrap">
								{formatNumber(run.inputTokens)} in /{" "}
								{formatNumber(run.outputTokens)} out
							</td>
							<td className="nowrap">{formatDateTime(run.startedAt)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
