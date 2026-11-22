import type { Filter } from "@exporter/contract";
import {
	filterSourceSets,
	filters,
	removePostings,
	resolveFetches,
} from "@exporter/filters";
import {
	admit,
	billsPerRecord,
	finishRun,
	plugins,
	type RunRequest,
	refuseRun,
	sources,
	unattendedRefusal,
} from "@exporter/runs";
import { ORPCError } from "@orpc/server";
import { asc, eq, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import {
	type StartClassify,
	StartFailed,
	type StartSearchRun,
} from "../temporal.ts";
import { os } from "./base.ts";
import {
	classifyLinked,
	type LinkStoredDeps,
	linkStored,
	type RunAttempt,
	refused,
	runFeedLink,
} from "./linkStored.ts";

export type FiltersDeps = {
	db: PostgresJsDatabase;
	settings: RunSettings;
	startSearchRun: StartSearchRun;
	now: () => Date;
	/** Called after a filter is created, changed or deleted (schedules.ts). */
	schedulesChanged?: () => void;
	/**
	 * Starts the classifier sweep (D70, proposed) after stored postings were
	 * linked to a filter here, since only matched postings are classified.
	 */
	startClassify?: StartClassify;
};

type FilterRow = typeof filters.$inferSelect;
type PluginRow = typeof plugins.$inferSelect;

export function toFilter(row: FilterRow): Filter {
	return {
		id: row.id,
		title: row.title,
		source: row.source,
		workplace: row.workplace,
		schedule: row.schedule,
		maxAgeDays: row.maxAgeDays,
		cap: row.cap,
		enabled: row.enabled,
		createdAt: row.createdAt.toISOString(),
	};
}

function notFound(id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No filter with ID ${id}` });
}

async function findFilter(
	db: PostgresJsDatabase,
	id: number,
): Promise<FilterRow> {
	const [row] = await db.select().from(filters).where(eq(filters.id, id));
	if (!row) {
		throw notFound(id);
	}
	return row;
}

/**
 * The plugins a run of `filter` uses: the one named, or the primary plugin
 * of each source that is on (the input's source alone when given; a source's
 * own filter, that source alone). Only plugins that loaded count. Throws
 * BAD_REQUEST when a source asked for is off or has no loaded plugin.
 */
export function pluginsForRun(
	filter: Pick<FilterRow, "source">,
	input: { source?: string; plugin?: string },
	loaded: readonly PluginRow[],
	primaries: Readonly<Record<string, string>>,
	enabled: ReadonlySet<string>,
): PluginRow[] {
	const bad = (message: string) => new ORPCError("BAD_REQUEST", { message });
	if (
		filter.source !== null &&
		input.source !== undefined &&
		input.source !== filter.source
	) {
		throw bad(
			`This filter exists only on the source "${filter.source}", not "${input.source}"`,
		);
	}
	const scope = filter.source ?? input.source;

	if (input.plugin !== undefined) {
		const named = loaded.find((p) => p.name === input.plugin);
		if (!named) {
			throw bad(`No loaded plugin named "${input.plugin}" (see plugins.list)`);
		}
		if (scope !== undefined && named.source !== scope) {
			throw bad(
				`The plugin "${named.name}" is for the source "${named.source}", not "${scope}"`,
			);
		}
		if (!enabled.has(named.source)) {
			throw bad(
				`The source "${named.source}" is off (turn it on with sources.update)`,
			);
		}
		return [named];
	}

	const wanted =
		scope !== undefined
			? [scope]
			: [...new Set(loaded.map((p) => p.source))].filter((source) =>
					enabled.has(source),
				);
	if (wanted.length === 0) {
		throw bad(
			"No source is on, so nothing can run (see sources.list and sources.update)",
		);
	}

	const chosen: PluginRow[] = [];
	const missing: string[] = [];
	for (const source of wanted) {
		if (!enabled.has(source)) {
			throw bad(
				`The source "${source}" is off (turn it on with sources.update)`,
			);
		}
		const candidates = loaded.filter((p) => p.source === source);
		const primary = primaries[source];
		const plugin =
			primary === undefined
				? candidates[0]
				: candidates.find((p) => p.name === primary);
		if (plugin) {
			chosen.push(plugin);
		} else {
			missing.push(
				primary === undefined ? source : `${source} (primary ${primary})`,
			);
		}
	}
	if (missing.length > 0) {
		throw bad(`No loaded plugin for: ${missing.join(", ")} (see plugins.list)`);
	}
	return chosen;
}

/** The filter fields the linking rules read; changing one links again. */
const LINK_FIELDS = ["title", "workplace", "enabled"] as const;

export function filtersRouter(deps: FiltersDeps) {
	const { db, settings } = deps;
	const budget = { ceiling: settings.ceiling, timeZone: settings.timeZone };
	const linking: LinkStoredDeps = {
		db,
		settings,
		now: deps.now,
		...(deps.startClassify ? { startClassify: deps.startClassify } : {}),
	};

	/**
	 * A search plugin: refuse it when unattended and its provider may bill
	 * past the cap; otherwise admit with the fetch's cap, then start the
	 * workflow.
	 */
	async function runSearchPlugin(
		plugin: PluginRow,
		request: RunRequest,
	): Promise<RunAttempt> {
		const unattended = unattendedRefusal(plugin, request.startedBy);
		if (unattended !== undefined) {
			return refused(
				request.plugin,
				await refuseRun(
					db,
					request,
					{ reason: "unattended_unenforced", message: unattended },
					{ now: deps.now() },
				),
			);
		}
		const result = await admit(db, request, { ...budget, now: deps.now() });
		if (!result.ok) {
			return refused(request.plugin, result);
		}
		try {
			await deps.startSearchRun({ runId: result.runId });
			return result;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// Not sent: the workflow certainly does not exist and nothing was
			// billed. Sent: it may exist, so the run keeps holding its cap.
			const sent = !(error instanceof StartFailed) || error.sent;
			await finishRun(
				db,
				result.runId,
				sent
					? { status: "unknown", error: message }
					: { status: "failed", recordsBilled: 0, error: message },
			);
			return {
				ok: false,
				plugin: request.plugin,
				reason: "workflow_not_started",
				message,
			};
		}
	}

	return {
		list: os.filters.list.handler(async () => {
			const rows = await db.select().from(filters).orderBy(asc(filters.id));
			return { filters: rows.map(toFilter) };
		}),

		get: os.filters.get.handler(async ({ input }) =>
			toFilter(await findFilter(db, input.id)),
		),

		create: os.filters.create.handler(async ({ input, context }) => {
			const [row] = await db
				.insert(filters)
				.values({
					title: input.title,
					workplace: input.workplace,
					schedule: input.schedule ?? null,
					maxAgeDays: input.maxAgeDays ?? settings.defaultMaxAgeDays,
					cap: input.cap ?? settings.defaultCap,
					titleChangedAt: deps.now(),
				})
				.returning();
			if (!row) throw new Error("inserting the filter returned no row");
			if (row.schedule !== null) deps.schedulesChanged?.();
			await linkStored(linking, row, context.startedBy);
			classifyLinked(linking);
			return toFilter(row);
		}),

		update: os.filters.update.handler(async ({ input, context }) => {
			const { id, ...fields } = input;
			const current = await findFilter(db, id);
			if (current.source !== null) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Filter ${id} is the accept-everything filter of the source "${current.source}"; change it with sources.update`,
				});
			}
			const changes = Object.fromEntries(
				Object.entries(fields).filter(([, v]) => v !== undefined),
			) as Partial<typeof filters.$inferInsert>;
			if (Object.keys(changes).length === 0) {
				return toFilter(current);
			}
			if (changes.title !== undefined && changes.title !== current.title) {
				// A new title is a new search: `since` forgets the earlier runs.
				changes.titleChangedAt = deps.now();
			}
			const [row] = await db
				.update(filters)
				.set(changes)
				.where(eq(filters.id, id))
				.returning();
			if (!row) throw notFound(id);
			deps.schedulesChanged?.();
			if (LINK_FIELDS.some((field) => field in changes)) {
				await linkStored(linking, row, context.startedBy);
				classifyLinked(linking);
			}
			return toFilter(row);
		}),

		delete: os.filters.delete.handler(async ({ input }) => {
			const deleted = await db
				.delete(filters)
				.where(eq(filters.id, input.id))
				.returning({ id: filters.id });
			if (deleted.length === 0) {
				throw notFound(input.id);
			}
			deps.schedulesChanged?.();
			return {};
		}),

		removePostings: os.filters.removePostings.handler(async ({ input }) => {
			await findFilter(db, input.id);
			return { removed: await removePostings(db, input.id) };
		}),

		run: os.filters.run.handler(async ({ input, context }) => {
			const filter = await findFilter(db, input.id);
			const loaded = (
				await db
					.select()
					.from(plugins)
					.where(isNull(plugins.loadError))
					.orderBy(asc(plugins.name))
			).filter((p) => !settings.blockedPlugins.includes(p.name));
			const enabled = new Set(
				(
					await db
						.select({ name: sources.name })
						.from(sources)
						.where(eq(sources.enabled, true))
				).map((row) => row.name),
			);
			const chosen = pluginsForRun(
				filter,
				input,
				loaded,
				settings.primaryPlugins,
				enabled,
			);
			const sets = await db
				.select()
				.from(filterSourceSets)
				.where(
					inArray(
						filterSourceSets.source,
						chosen.map((p) => p.source),
					),
				);

			const attempts: RunAttempt[] = [];
			for (const plugin of chosen) {
				if (plugin.kind === "feed") {
					attempts.push(
						await runFeedLink(linking, filter, plugin.source, {
							filterId: filter.id,
							plugin: plugin.name,
							kind: "local_link",
							startedBy: context.startedBy,
							recordCap: 0,
							billsPerRecord: false,
						}),
					);
					continue;
				}
				// A search plugin takes a title: a filter without one never reaches it.
				if (filter.title === "") continue;
				const fetches = resolveFetches(
					filter,
					sets.filter((set) => set.source === plugin.source),
				);
				for (const fetch of fetches) {
					attempts.push(
						await runSearchPlugin(plugin, {
							filterId: filter.id,
							setId: fetch.setId,
							plugin: plugin.name,
							kind: "search",
							startedBy: context.startedBy,
							recordCap: fetch.cap,
							billsPerRecord: billsPerRecord(plugin),
						}),
					);
				}
			}

			const runIds = attempts.flatMap((a) => (a.ok ? [a.runId] : []));
			// Feed sources were linked here; provider runs classify in the worker.
			if (chosen.some((p) => p.kind === "feed")) classifyLinked(linking);
			const failures = attempts.flatMap((a) => (a.ok ? [] : [a]));
			for (const failure of failures) {
				console.warn(
					JSON.stringify({
						event: "filters.run.not_started",
						plugin: failure.plugin,
						reason: failure.reason,
						message: failure.message,
					}),
				);
			}
			if (attempts.length === 0) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Nothing to run: filter ${filter.id} has no title, and a search source needs one`,
				});
			}
			if (runIds.length === 0 && failures.length > 0) {
				const [first] = failures as [(typeof failures)[number]];
				const message = failures
					.map((f) => `${f.plugin}: ${f.reason}: ${f.message}`)
					.join("; ");
				throw new ORPCError(
					first.reason === "workflow_not_started"
						? "SERVICE_UNAVAILABLE"
						: first.reason === "already_running"
							? "CONFLICT"
							: "FORBIDDEN",
					{
						message: `Refused "filters.run": ${message}`,
						data: {
							reason: first.reason,
							refusals: failures.map(({ plugin, reason }) => ({
								plugin,
								reason,
							})),
						},
					},
				);
			}
			return { runIds };
		}),
	};
}
