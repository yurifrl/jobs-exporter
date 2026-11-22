import { useCallback } from "react";
import { client } from "../client.ts";
import { AgentRunForm } from "../components/AgentRunForm.tsx";
import { ErrorNote, LoadGate, useLoad } from "../components/ui.tsx";
import { navigate } from "../route.ts";
import { AgentRunsTable, useRefreshWhileRunning } from "./Agents.tsx";

/**
 * "Run an agent" on a submission's page (SM6): the agents that take a
 * submissionId, and the runs made for this submission.
 */
export function SubmissionAgents({ submissionId }: { submissionId: number }) {
	const loadAgents = useCallback(() => client.agents.list({}), []);
	const loadRuns = useCallback(
		() => client.agents.listRuns({ submissionId, limit: 20 }),
		[submissionId],
	);
	const agents = useLoad(loadAgents);
	const runs = useLoad(loadRuns);
	const refreshRuns = useCallback(
		() => runs.reload({ quiet: true }),
		[runs.reload],
	);
	useRefreshWhileRunning(runs.data?.runs ?? [], refreshRuns);

	return (
		<div className="sm-section">
			<h3>Agents</h3>
			{agents.failure !== null && (
				<ErrorNote failure={agents.failure} what="Could not load the agents" />
			)}
			<LoadGate loaded={agents} what="agents">
				{(data) => {
					const usable = data.agents.filter(
						(agent) =>
							agent.valid &&
							agent.inputs.some((input) => input.name === "submissionId"),
					);
					return usable.length === 0 ? (
						<p className="muted">No agent works on a submission.</p>
					) : (
						<ul className="agent-list">
							{usable.map((agent) => (
								<li key={agent.name} className="agent-item">
									<details>
										<summary>
											<strong>{agent.name}</strong>{" "}
											<span className="muted small">{agent.description}</span>
										</summary>
										<AgentRunForm
											agent={agent}
											enabled={data.enabled}
											fixed={{ submissionId: String(submissionId) }}
											onStarted={(run) => navigate(`#agentrun/${run.id}`)}
										/>
									</details>
								</li>
							))}
						</ul>
					);
				}}
			</LoadGate>
			{runs.data !== null && runs.data.runs.length > 0 && (
				<AgentRunsTable runs={runs.data.runs} />
			)}
		</div>
	);
}
