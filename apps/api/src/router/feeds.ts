// `feeds.sync`: one on-demand sync of a feed plugin. See "Feed sync" in
// docs/designs/exporter-v1.md. The API admits a `feed_sync` run and starts
// the feed-sync workflow; the worker fetches the feed, stores and links.
// Feed requests are not billed per record, so the run holds nothing against
// the monthly ceiling; admission still refuses a second sync of the same
// plugin while one is unfinished.

import { admit, finishRun, plugins, sources } from "@exporter/runs";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import { StartFailed, type StartFeedSync } from "../temporal.ts";
import { os } from "./base.ts";

export type FeedsDeps = {
	db: PostgresJsDatabase;
	settings: Pick<RunSettings, "ceiling" | "timeZone">;
	startFeedSync: StartFeedSync;
	now: () => Date;
};

export function feedsRouter(deps: FeedsDeps) {
	const { db, settings } = deps;
	return {
		sync: os.feeds.sync.handler(async ({ input, context }) => {
			const [plugin] = await db
				.select()
				.from(plugins)
				.where(eq(plugins.name, input.plugin));
			if (!plugin || plugin.loadError !== null) {
				throw new ORPCError("BAD_REQUEST", {
					message: `No loaded plugin named "${input.plugin}" (see plugins.list)`,
				});
			}
			if (plugin.kind !== "feed") {
				throw new ORPCError("BAD_REQUEST", {
					message: `"${plugin.name}" is a ${plugin.kind} plugin, not a feed; run it with filters.run`,
				});
			}

			const [source] = await db
				.select({ enabled: sources.enabled })
				.from(sources)
				.where(eq(sources.name, plugin.source));
			if (!source?.enabled) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Refused "feeds.sync": the source "${plugin.source}" is off (turn it on with sources.update)`,
					data: { reason: "source_off" },
				});
			}

			const result = await admit(
				db,
				{
					filterId: null,
					plugin: plugin.name,
					kind: "feed_sync",
					startedBy: context.startedBy,
					recordCap: 0,
					billsPerRecord: false,
				},
				{
					ceiling: settings.ceiling,
					timeZone: settings.timeZone,
					now: deps.now(),
				},
			);
			if (!result.ok) {
				// Not billed per record, so the only refusal is a duplicate.
				throw new ORPCError("CONFLICT", {
					message: `Refused "feeds.sync": ${result.reason}: ${result.message}`,
					data: { reason: result.reason },
				});
			}

			try {
				await deps.startFeedSync({ runId: result.runId });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				// Not sent: the workflow certainly does not exist. Sent: it may,
				// and if so it finds the run finished and does nothing.
				const sent = !(error instanceof StartFailed) || error.sent;
				await finishRun(
					db,
					result.runId,
					sent
						? { status: "unknown", error: message }
						: { status: "failed", recordsBilled: 0, error: message },
				);
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: `Refused "feeds.sync": workflow_not_started: ${message}`,
					data: { reason: "workflow_not_started" },
				});
			}
			return { runId: result.runId };
		}),
	};
}
