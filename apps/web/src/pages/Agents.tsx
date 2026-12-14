import { type AgentRun, SUBSTRATE_OFF_MESSAGE } from "@exporter/contract";
import { useCallback, useEffect } from "react";
import { client } from "../client.ts";
import {
	AGENT_REFRESH_MS,
	AgentBadge,
	AgentRunForm,
} from "../components/AgentRunForm.tsx";
import { useRefreshWhile } from "../components/RunStatus.tsx";
import {
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { navigate } from "../route.ts";
import { ChatList } from "./agents/ChatList.tsx";
import { Conversation } from "./agents/Conversation.tsx";
import { useAgentStream } from "./agents/useAgentStream.ts";

/** How often the substrate line is read again. */
const SUBSTRATE_REFRESH_MS = 10_000;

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
 * The Agents tab: the sandbox chats (a list and the open conversation), then
 * the agent files (SM6) and the runs on the worker in folded panels. Reading
 * works with running agents turned off.
 */
export function Agents({ chatId }: { chatId?: number | null }) {
	const loadAgents = useCallback(() => client.agents.list({}), []);
	const loadRuns = useCallback(() => client.agents.listRuns({ limit: 30 }), []);
	const agents = useLoad(loadAgents);
	// The chats and the open chat, kept current by the API's stream.
	const stream = useAgentStream(chatId ?? null);
	const runs = useLoad(loadRuns);
	const refreshRuns = useCallback(
		() => runs.reload({ quiet: true }),
		[runs.reload],
	);
	useRefreshWhileRunning(runs.data?.runs ?? [], refreshRuns);
	// The substrate line (and its sandboxes in use) is read again every 10 s
	// under the substrate runtime; the API keeps the probe's answer 30 s.
	const refreshAgents = useCallback(
		() => agents.reload({ quiet: true }),
		[agents.reload],
	);
	useRefreshWhile(
		agents.data?.substrate !== undefined,
		refreshAgents,
		SUBSTRATE_REFRESH_MS,
	);

	const substrate = agents.data?.substrate;
	const ready = substrate?.state === "ready";
	const substrateLine =
		agents.data === null
			? null
			: agents.data.substrate === undefined
				? SUBSTRATE_OFF_MESSAGE
				: agents.data.substrate.message;

	return (
		<>
			<section className="panel">
				<div className="panel-head">
					<h2>Chats</h2>
					{substrateLine !== null && (
						<span className="muted" data-testid="substrate-line">
							{substrateLine}
						</span>
					)}
				</div>
				<div className="chat-window">
					<ChatList
						chats={stream.chats}
						failure={stream.listFailure}
						openId={chatId ?? null}
						canCreate={ready}
						reason={substrateLine}
					/>
					<Conversation
						id={chatId ?? null}
						chat={stream.chat}
						failure={stream.chatFailure}
					/>
				</div>
				{!stream.live && (
					<p className="muted small">
						The live view lost the API; it reconnects on its own.
					</p>
				)}
			</section>

			<details className="panel">
				<summary>Agent files</summary>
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
												{` · Model: ${agent.model} · Up to ${agent.maxSteps} steps · harness ${agent.harness}`}
												{agent.shell && " · shell"}
												{` · turns up to ${agent.maxTurnMinutes} min`}
												{agent.schedule !== null &&
													` · schedule ${agent.schedule.cron}`}
												{agent.webhook && " · webhook"}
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
			</details>

			{(runs.data?.runs.length ?? 0) > 0 && runs.data !== null && (
				<details className="panel">
					<summary>Runs on the worker</summary>
					<AgentRunsTable runs={runs.data.runs} />
				</details>
			)}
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
