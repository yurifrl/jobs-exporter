import {
	type Budget,
	type Filter,
	type Plugin,
	RUN_STATUSES,
	type Run,
	type RunStatus,
} from "@exporter/contract";
import { useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	anyRunning,
	RunBadge,
	useRefreshWhile,
} from "../components/RunStatus.tsx";
import {
	ErrorNote,
	filterName,
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { hashOf, intParam, navigate } from "../route.ts";

function isRunStatus(value: string | null): value is RunStatus {
	return (RUN_STATUSES as readonly (string | null)[]).includes(value);
}

export function Runs({ params }: { params: URLSearchParams }) {
	const filterId = intParam(params, "filter");
	const statusParam = params.get("status");
	const status = isRunStatus(statusParam) ? statusParam : undefined;

	const loadRuns = useCallback(
		() => client.runs.list({ filterId, status }),
		[filterId, status],
	);
	const runs = useLoad(loadRuns);
	const loadBudget = useCallback(() => client.budget.get({}), []);
	const budget = useLoad(loadBudget);
	const loadFilters = useCallback(() => client.filters.list({}), []);
	const filters = useLoad(loadFilters);
	const loadPlugins = useCallback(() => client.plugins.list({}), []);
	const plugins = useLoad(loadPlugins);

	const running = runs.data !== null && anyRunning(runs.data.runs);
	const reloadRuns = runs.reload;
	const reloadBudget = budget.reload;
	const reloadPlugins = plugins.reload;
	const refresh = useCallback(() => {
		reloadRuns({ quiet: true });
		reloadBudget({ quiet: true });
		// A finished run sets its plugin's last success or last error.
		reloadPlugins({ quiet: true });
	}, [reloadRuns, reloadBudget, reloadPlugins]);
	useRefreshWhile(running, refresh);

	// One action at a time: abandoning a run or syncing feeds.
	const [busy, setBusy] = useState<string | null>(null);
	const [failures, setFailures] = useState<
		{ what: string; failure: Failure }[]
	>([]);

	async function act(key: string, steps: [string, () => Promise<unknown>][]) {
		setBusy(key);
		setFailures([]);
		const failed: { what: string; failure: Failure }[] = [];
		for (const [what, step] of steps) {
			try {
				await step();
			} catch (error) {
				failed.push({ what, failure: failureOf(error) });
			}
		}
		setFailures(failed);
		setBusy(null);
		refresh();
	}

	function abandon(run: Run) {
		const sure = window.confirm(
			`Abandon run ${run.id}? It is marked unknown so its filter can run again. If its workflow is still alive and finishes, its real outcome is still recorded.`,
		);
		if (!sure) return;
		void act(`abandon-${run.id}`, [
			[
				`Could not abandon run ${run.id}`,
				() => client.runs.abandon({ id: run.id }),
			],
		]);
	}

	const feeds = (plugins.data?.plugins ?? []).filter(
		(plugin: Plugin) => plugin.kind === "feed" && plugin.loadError === null,
	);
	function sync(names: string[]) {
		void act(
			names.length === 1 ? `sync-${names[0]}` : "sync-all",
			names.map((name) => [
				`Could not sync ${name}`,
				() => client.feeds.sync({ plugin: name }),
			]),
		);
	}

	const names = new Map<number, string>(
		(filters.data?.filters ?? []).map((filter: Filter) => [
			filter.id,
			filterName(filter),
		]),
	);
	const setFilter = (change: { filter?: number; status?: string }) =>
		navigate(
			hashOf("runs", {
				filter: "filter" in change ? change.filter : filterId,
				status: "status" in change ? change.status : status,
			}),
		);

	return (
		<>
			{failures.map(({ what, failure }) => (
				<ErrorNote key={what} failure={failure} what={what} />
			))}
			{/* Shown only when a monthly ceiling is configured; none means no limit. */}
			{budget.data?.ceiling != null && (
				<section className="panel">
					<div className="panel-head">
						<h2>This month's records</h2>
						<button
							type="button"
							onClick={() => budget.reload()}
							disabled={budget.loading}
						>
							Refresh
						</button>
					</div>
					<LoadGate loaded={budget} what="the budget">
						{(data) => <BudgetBar budget={data} />}
					</LoadGate>
				</section>
			)}

			<section className="panel">
				<div className="panel-head">
					<h2>Runs</h2>
					<div className="filters">
						<label>
							Filter
							<select
								value={filterId ?? ""}
								onChange={(e) =>
									setFilter({
										filter:
											e.target.value === ""
												? undefined
												: Number(e.target.value),
									})
								}
							>
								<option value="">all</option>
								{filterId !== undefined && !names.has(filterId) && (
									<option value={filterId}>filter {filterId}</option>
								)}
								{[...names].map(([id, name]) => (
									<option key={id} value={id}>
										{name}
									</option>
								))}
							</select>
						</label>
						<label>
							Status
							<select
								value={status ?? ""}
								onChange={(e) =>
									setFilter({ status: e.target.value || undefined })
								}
							>
								<option value="">all</option>
								{RUN_STATUSES.map((value) => (
									<option key={value} value={value}>
										{value}
									</option>
								))}
							</select>
						</label>
						{running && (
							<span className="muted" aria-live="polite">
								Refreshing every 5 s while a run is running
							</span>
						)}
						<button
							type="button"
							onClick={() => refresh()}
							disabled={runs.loading}
						>
							Refresh
						</button>
					</div>
				</div>
				<LoadGate loaded={runs} what="runs">
					{({ runs: rows }) =>
						rows.length === 0 ? (
							<p className="empty">
								{filterId !== undefined || status !== undefined
									? "No runs match these filters. Clear them to see every run."
									: "No runs yet. Fetch a filter from the Sources tab."}
							</p>
						) : (
							<div className="table-wrap">
								<table>
									<thead>
										<tr>
											<th className="num">ID</th>
											<th>Filter</th>
											<th>Plugin</th>
											<th>Kind</th>
											<th>By</th>
											<th>Status</th>
											<th className="num">Billed / cap</th>
											<th>Cap hit</th>
											<th
												className="num"
												title="fetched / stored / linked / new"
											>
												Fetched / stored / linked / new
											</th>
											<th>Started</th>
											<th>Finished</th>
											<th>Error</th>
											<th>Actions</th>
										</tr>
									</thead>
									<tbody>
										{rows.map((run) => (
											<tr key={run.id}>
												<td className="num">{run.id}</td>
												<td className="nowrap">
													{run.filterId === null ? (
														<span className="muted">none</span>
													) : (
														<a
															href={hashOf("postings", {
																filter: run.filterId,
															})}
														>
															{names.get(run.filterId) ??
																`filter ${run.filterId}`}
														</a>
													)}
												</td>
												<td>
													<code>{run.plugin}</code>
												</td>
												<td>{run.kind.replace("_", " ")}</td>
												<td>{run.startedBy}</td>
												<td>
													<RunBadge status={run.status} />
												</td>
												<td className="num">
													{run.recordsBilled === null
														? "–"
														: formatNumber(run.recordsBilled)}{" "}
													/ {formatNumber(run.recordCap)}
												</td>
												<td>
													{run.capHit ? (
														<strong className="warn">yes</strong>
													) : (
														<span className="muted">no</span>
													)}
												</td>
												<td className="num">
													{run.fetched} / {run.stored} / {run.linked} /{" "}
													{run.newPostings}
													{run.loose > 0 && (
														<small className="muted next-run">
															{run.fetched} fetched, {run.loose} loose
														</small>
													)}
												</td>
												<td>{formatDateTime(run.startedAt)}</td>
												<td>{formatDateTime(run.finishedAt)}</td>
												<td className="bad wrap">{run.error ?? ""}</td>
												<td>
													{run.status === "running" && (
														<button
															type="button"
															onClick={() => abandon(run)}
															disabled={busy !== null}
															title="Mark this stuck run unknown, so its filter can run again"
														>
															{busy === `abandon-${run.id}`
																? "Abandoning…"
																: "Abandon"}
														</button>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)
					}
				</LoadGate>
			</section>

			<section className="panel">
				<div className="panel-head">
					<h2>Plugins</h2>
					{feeds.length > 0 && (
						<button
							type="button"
							onClick={() => sync(feeds.map((plugin) => plugin.name))}
							disabled={busy !== null}
							title="Sync every loaded job-board feed now, one after another"
						>
							{busy === "sync-all" ? "Syncing feeds…" : "Sync all feeds"}
						</button>
					)}
				</div>
				<LoadGate loaded={plugins} what="plugins">
					{({ plugins: rows }) =>
						rows.length === 0 ? (
							<p className="empty">No plugins are loaded.</p>
						) : (
							<div className="table-wrap">
								<table>
									<thead>
										<tr>
											<th>Plugin</th>
											<th>Kind</th>
											<th>Last success</th>
											<th>Last error</th>
											<th>Actions</th>
										</tr>
									</thead>
									<tbody>
										{rows.map((plugin) => (
											<tr key={plugin.name}>
												<td>
													<code>{plugin.name}</code>
												</td>
												<td>
													{plugin.kind ?? (
														<span className="bad">not loaded</span>
													)}
												</td>
												<td className="nowrap">
													{formatDateTime(plugin.lastSuccessAt) || (
														<span className="muted">never</span>
													)}
												</td>
												<td className="bad wrap">
													{plugin.loadError ?? plugin.lastError ?? ""}
												</td>
												<td>
													{plugin.kind === "feed" &&
														plugin.loadError === null && (
															<button
																type="button"
																onClick={() => sync([plugin.name])}
																disabled={busy !== null}
															>
																{busy === `sync-${plugin.name}`
																	? "Syncing…"
																	: "Sync now"}
															</button>
														)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)
					}
				</LoadGate>
			</section>
		</>
	);
}

function BudgetBar({ budget }: { budget: Budget }) {
	const { month, ceiling, recordsUsed, recordsHeld, refusingPaidRuns } = budget;
	const refused = refusingPaidRuns && (
		<strong className="bad"> Paid runs refused.</strong>
	);
	if (ceiling === null) {
		return (
			<p>
				<strong className="bad">No monthly record ceiling is set</strong>{" "}
				(MONTHLY_RECORD_CEILING), so every paid run is refused.{" "}
				<span className="muted">
					{month}: {formatNumber(recordsUsed)} used, {formatNumber(recordsHeld)}{" "}
					held.
				</span>
			</p>
		);
	}
	const percent = (value: number) =>
		ceiling === 0 ? 100 : Math.min(100, (value / ceiling) * 100);
	const usedPart = percent(recordsUsed);
	const heldPart = Math.min(100 - usedPart, percent(recordsHeld));
	return (
		<div className="budget">
			<div className="budget-bar" aria-hidden="true">
				<span
					className={`budget-used${refusingPaidRuns ? " over" : ""}`}
					style={{ width: `${usedPart}%` }}
				/>
				<span className="budget-held" style={{ width: `${heldPart}%` }} />
			</div>
			<p>
				<strong>{month}</strong>: {formatNumber(recordsUsed)} used +{" "}
				{formatNumber(recordsHeld)} held of {formatNumber(ceiling)} records
				<span className="muted">
					{" "}
					({formatNumber(Math.max(0, ceiling - recordsUsed - recordsHeld))}{" "}
					left)
				</span>
				.{refused}
			</p>
		</div>
	);
}
