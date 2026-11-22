// The unattended rule: a plugin whose provider is not known to bill no more
// than the cap runs only when a person started it. See "Plugins" in
// docs/designs/exporter-v1.md. The API applies it before admission
// (`searches.run`) and the worker applies it again before the trigger.

import type { RecordLimit, StartedBy } from "./tables.ts";

/** Who counts as a person at the keyboard: the page and the CLI. */
export const ATTENDED: readonly StartedBy[] = ["page", "cli"];

export function isAttended(startedBy: StartedBy): boolean {
	return ATTENDED.includes(startedBy);
}

/**
 * Why a billed run of `plugin` started by `startedBy` must be refused, or
 * undefined when it may run. Refused when the starter is not attended
 * (chat, MCP, the schedule) and the plugin declares neither `yes` nor `free`, or one of
 * its runs already fetched past its cap.
 */
export function unattendedRefusal(
	plugin: {
		name: string;
		enforcesRecordLimit: RecordLimit;
		capExceededRunId: number | null;
	},
	startedBy: StartedBy,
): string | undefined {
	if (isAttended(startedBy)) return undefined;
	if (plugin.capExceededRunId !== null) {
		return `${plugin.name} fetched past its cap in run ${plugin.capExceededRunId}, so it runs only from the page or the CLI, not from ${startedBy}`;
	}
	if (
		plugin.enforcesRecordLimit !== "yes" &&
		plugin.enforcesRecordLimit !== "free"
	) {
		return `${plugin.name} declares enforcesRecordLimit "${plugin.enforcesRecordLimit}", so it runs only from the page or the CLI, not from ${startedBy}`;
	}
	return undefined;
}
