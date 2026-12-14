import type { Run, RunStatus } from "@exporter/contract";
import { useEffect } from "react";

/** How often unfinished runs are re-read. */
export const REFRESH_MS = 5000;

/** A run's status as a coloured badge. */
export function RunBadge({ status }: { status: RunStatus }) {
	return <span className={`badge status-${status}`}>{status}</span>;
}

export function anyRunning(runs: readonly Run[]): boolean {
	return runs.some((run) => run.status === "running");
}

/** Calls `refresh` every five seconds (or `intervalMs`) while `active` is true. */
export function useRefreshWhile(
	active: boolean,
	refresh: () => void,
	intervalMs: number = REFRESH_MS,
): void {
	useEffect(() => {
		if (!active) {
			return;
		}
		const timer = setInterval(refresh, intervalMs);
		return () => clearInterval(timer);
	}, [active, refresh, intervalMs]);
}
