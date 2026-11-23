// The Sources page (D72): the global filters, then one card per source.
// Every write reads again what it changed, quietly, so what the person has
// open stays open. The parts live in ./sources/.

import type { Filter, Run, Schedule } from "@exporter/contract";
import { useCallback, useEffect, useRef } from "react";
import { client } from "../client.ts";
import { anyRunning, useRefreshWhile } from "../components/RunStatus.tsx";
import { ErrorNote, LoadGate, useLoad } from "../components/ui.tsx";
import { GlobalFilters } from "./sources/GlobalFilters.tsx";
import type { Changed, Refresh } from "./sources/refresh.ts";
import { SourceCard } from "./sources/SourceCard.tsx";

/** The Temporal Schedule is rewritten in the background after a change. */
const SCHEDULE_DELAY_MS = 1500;

export function Sources() {
	const filters = useLoad(useCallback(() => client.filters.list({}), []));
	const sources = useLoad(useCallback(() => client.sources.list({}), []));
	const schedules = useLoad(useCallback(() => client.schedules.list({}), []));
	const budget = useLoad(useCallback(() => client.budget.get({}), []));
	const retention = useLoad(useCallback(() => client.retention.get({}), []));
	const stats = useLoad(useCallback(() => client.stats.byFilter({}), []));
	// Feed syncs have no filter, so the newest runs are searched for them.
	const runs = useLoad(useCallback(() => client.runs.list({ limit: 200 }), []));

	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);

	const refresh: Refresh = (...what: Changed[]) => {
		const quiet = { quiet: true };
		if (what.includes("filters")) filters.reload(quiet);
		if (what.includes("sources")) sources.reload(quiet);
		if (what.includes("budget")) budget.reload(quiet);
		if (what.includes("retention")) retention.reload(quiet);
		if (what.includes("stats")) stats.reload(quiet);
		if (what.includes("runs")) runs.reload(quiet);
		if (what.includes("schedules")) {
			clearTimeout(timer.current);
			timer.current = setTimeout(
				() => schedules.reload(quiet),
				SCHEDULE_DELAY_MS,
			);
		}
	};

	const allRuns: Run[] = runs.data?.runs ?? [];
	const sourceRows = sources.data?.sources ?? [];
	// Unfinished runs are read again every few seconds.
	const running =
		anyRunning(allRuns) ||
		sourceRows.some((source) =>
			source.filters.some((f) =>
				f.fetches.some((fetch) => fetch.lastRun?.status === "running"),
			),
		);
	useRefreshWhile(running, () => refresh("sources", "runs", "budget"));

	const globals: Filter[] = (filters.data?.filters ?? []).filter(
		(filter) => filter.source === null,
	);
	const nextRuns = new Map<number, string | null>();
	const feedSchedules = new Map<string, Schedule>();
	for (const schedule of schedules.data?.schedules ?? []) {
		if (schedule.filterId !== null) {
			nextRuns.set(schedule.filterId, schedule.nextRunAt);
		}
		if (schedule.kind === "feed" && schedule.plugin !== null) {
			feedSchedules.set(schedule.plugin, schedule);
		}
	}
	const postingCounts =
		stats.data === null
			? null
			: new Map(stats.data.filters.map((f) => [f.id, f.postings] as const));

	/** The newest sync run of a feed plugin (runs come newest first). */
	const feedRunOf = (plugin: string | null): Run | null =>
		allRuns.find((run) => run.kind === "feed_sync" && run.plugin === plugin) ??
		null;

	const onCount = sourceRows.filter((source) => source.enabled).length;

	return (
		<>
			<LoadGate loaded={filters} what="global filters">
				{() => (
					<GlobalFilters
						filters={globals}
						postingCounts={postingCounts}
						nextRuns={nextRuns}
						schedulesKnown={
							schedules.data !== null && schedules.data.error === null
						}
						retention={retention.data}
						budget={budget.data}
						refresh={refresh}
					/>
				)}
			</LoadGate>
			{retention.failure !== null && (
				<ErrorNote
					failure={retention.failure}
					what="Could not load retention"
				/>
			)}
			{budget.failure !== null && (
				<ErrorNote failure={budget.failure} what="Could not load the budget" />
			)}
			{schedules.data?.error != null && (
				<p className="muted small">
					Schedules unavailable: {schedules.data.error}
				</p>
			)}
			<section className="panel sources">
				<div className="panel-head">
					<h2>Sources</h2>
					<span className="muted">
						Listed from the plugins in the code
						{sources.data === null
							? ""
							: ` · ${onCount} of ${sourceRows.length} on`}
						.
					</span>
					<button
						type="button"
						onClick={() => {
							for (const load of [
								filters,
								sources,
								schedules,
								budget,
								retention,
								stats,
								runs,
							]) {
								load.reload();
							}
						}}
						disabled={sources.loading}
					>
						Refresh
					</button>
				</div>
				<LoadGate loaded={sources} what="sources">
					{({ sources: rows }) =>
						rows.length === 0 ? (
							<p className="empty">
								No sources: no plugin has registered yet. Start the worker.
							</p>
						) : (
							<div className="source-cards">
								{rows.map((source) => (
									<SourceCard
										key={source.name}
										source={source}
										globals={new Map(globals.map((f) => [f.id, f] as const))}
										budget={budget.data}
										feedRun={feedRunOf(source.primaryPlugin)}
										feedSchedule={
											source.primaryPlugin === null
												? null
												: (feedSchedules.get(source.primaryPlugin) ?? null)
										}
										refresh={refresh}
									/>
								))}
							</div>
						)
					}
				</LoadGate>
			</section>
		</>
	);
}
