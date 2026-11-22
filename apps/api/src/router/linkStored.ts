// Linking the postings a feed source already stored to a filter, with no
// fetch: what `filters.run` does for a feed source, what a new or changed
// filter does, and what turning on a source or its accept-everything filter
// does. Shared by the filters and the sources routers.

import type { StartedBy } from "@exporter/contract";
import type { filters } from "@exporter/filters";
import {
	type AdmitResult,
	admit,
	finishRun,
	plugins,
	type RunRequest,
	sources,
} from "@exporter/runs";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import type { StartClassify } from "../temporal.ts";
import { linkFeedPostings, pruneLocalLinks } from "./postings.ts";

export type LinkStoredDeps = {
	db: PostgresJsDatabase;
	settings: Pick<RunSettings, "ceiling" | "timeZone" | "blockedPlugins">;
	now: () => Date;
	/**
	 * Starts the classifier sweep (D70, proposed) after stored postings were
	 * linked to a filter, since only matched postings are classified.
	 */
	startClassify?: StartClassify;
};

type FilterRow = typeof filters.$inferSelect;

/** The result of trying to start one run: its ID, or why it was refused. */
export type RunAttempt =
	| { ok: true; runId: number }
	| { ok: false; plugin: string; reason: string; message: string };

export function refused(plugin: string, result: AdmitResult): RunAttempt {
	if (result.ok) {
		return result;
	}
	return {
		ok: false,
		plugin,
		reason: result.reason,
		message: result.message,
	};
}

/**
 * A feed plugin: nothing is fetched. Stored postings of the source are
 * linked to the filter, and the run is recorded with nothing billed.
 */
export async function runFeedLink(
	deps: LinkStoredDeps,
	filter: FilterRow,
	source: string,
	request: RunRequest,
): Promise<RunAttempt> {
	const { db, settings } = deps;
	const result = await admit(db, request, {
		ceiling: settings.ceiling,
		timeZone: settings.timeZone,
		now: deps.now(),
	});
	if (!result.ok) {
		return refused(request.plugin, result);
	}
	try {
		const linked = await linkFeedPostings(db, {
			filter,
			source,
			runId: result.runId,
		});
		await finishRun(db, result.runId, {
			status: "ok",
			recordsBilled: 0,
			counts: { linked },
		});
		return result;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await finishRun(db, result.runId, {
			status: "failed",
			recordsBilled: 0,
			error: message,
		});
		throw error;
	}
}

/**
 * Brings the filter's links to stored feed postings up to date with its
 * current fields, with no fetch: links the stored postings of every feed
 * source that is on and that the filter covers (a global filter covers all;
 * a source's own filter, that source) with a `local_link` run per source,
 * and removes local links its rules no longer give (`pruneLocalLinks`).
 * Called after a filter is created or a field the rules read changes, or
 * (`only`) when one source is turned on.
 * A failure is logged, never thrown: the filter itself was saved.
 */
export async function linkStored(
	deps: LinkStoredDeps,
	filter: FilterRow,
	startedBy: StartedBy,
	only?: string,
): Promise<void> {
	const { db, settings } = deps;
	try {
		await pruneLocalLinks(db, filter);
		if (!filter.enabled) return;
		const feeds = (
			await db
				.select({
					name: plugins.name,
					source: plugins.source,
					kind: plugins.kind,
				})
				.from(plugins)
				.innerJoin(
					sources,
					and(eq(sources.name, plugins.source), eq(sources.enabled, true)),
				)
				.where(isNull(plugins.loadError))
				.orderBy(asc(plugins.name))
		).filter(
			(p) =>
				p.kind === "feed" &&
				!settings.blockedPlugins.includes(p.name) &&
				(filter.source === null || filter.source === p.source) &&
				(only === undefined || only === p.source),
		);
		const seen = new Set<string>();
		for (const plugin of feeds) {
			if (seen.has(plugin.source)) continue;
			seen.add(plugin.source);
			await runFeedLink(deps, filter, plugin.source, {
				filterId: filter.id,
				plugin: plugin.name,
				kind: "local_link",
				startedBy,
				recordCap: 0,
				billsPerRecord: false,
			});
		}
	} catch (error) {
		console.warn(
			JSON.stringify({
				event: "filters.link_stored.failed",
				filterId: filter.id,
				message: error instanceof Error ? error.message : String(error),
			}),
		);
	}
}

/**
 * Classifies what a local link just matched: starts the sweep, which
 * classifies matched postings that need it (one sweep at a time; a
 * running one picks these up too). Never throws: linking succeeded.
 */
export function classifyLinked(deps: LinkStoredDeps): void {
	deps.startClassify?.({ all: false }).catch((error: unknown) => {
		console.warn(
			JSON.stringify({
				event: "filters.classify_start.failed",
				message: error instanceof Error ? error.message : String(error),
			}),
		);
	});
}
