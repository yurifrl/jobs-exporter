import type { Search, StartedBy } from "@exporter/contract";
import {
	type AdmitResult,
	admit,
	finishRun,
	plugins,
	type RunRequest,
	refuseRun,
	unattendedRefusal,
} from "@exporter/runs";
import { searches } from "@exporter/searches";
import { ORPCError } from "@orpc/server";
import { asc, eq, isNull, like, or } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import {
	type StartClassify,
	StartFailed,
	type StartSearchRun,
} from "../temporal.ts";
import { os } from "./base.ts";
import { linkFeedPostings, pruneLocalLinks } from "./postings.ts";

export type SearchesDeps = {
	db: PostgresJsDatabase;
	settings: RunSettings;
	startSearchRun: StartSearchRun;
	now: () => Date;
	/** Called after a search is created, changed or deleted (schedules.ts). */
	schedulesChanged?: () => void;
	/**
	 * Starts the classifier sweep (D70, proposed) after stored postings were
	 * linked to a search here, since only matched postings are classified.
	 */
	startClassify?: StartClassify;
};

type SearchRow = typeof searches.$inferSelect;
type PluginRow = typeof plugins.$inferSelect;

export function toSearch(row: SearchRow): Search {
	return {
		id: row.id,
		identifier: row.identifier,
		title: row.title,
		location: row.location,
		remote: row.remote,
		sources: row.sources,
		schedule: row.schedule,
		maxAgeDays: row.maxAgeDays,
		recordCap: row.recordCap,
		enabled: row.enabled,
		createdAt: row.createdAt.toISOString(),
	};
}

function notFound(id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No search with ID ${id}` });
}

/** Postgres' unique_violation, possibly wrapped by Drizzle. */
function isUniqueViolation(error: unknown): boolean {
	for (let e = error; e instanceof Error; e = e.cause) {
		if ((e as { code?: unknown }).code === "23505") {
			return true;
		}
	}
	return false;
}

function identifierTaken(
	identifier: string | undefined,
	error: unknown,
): never {
	if (isUniqueViolation(error)) {
		throw new ORPCError("CONFLICT", {
			message: `A search with the identifier "${identifier}" already exists`,
		});
	}
	throw error;
}

/** The identifier a search gets when none is given: "Title · Location". */
export function defaultIdentifier(title: string, location?: string): string {
	return location ? `${title} · ${location}` : title;
}

/** `base`, or `base (2)`, `base (3)`, ... whichever no search has yet. */
async function freeIdentifier(
	db: PostgresJsDatabase,
	base: string,
): Promise<string> {
	const pattern = `${base.replace(/[\\%_]/g, "\\$&")} (%)`;
	const rows = await db
		.select({ identifier: searches.identifier })
		.from(searches)
		.where(
			or(eq(searches.identifier, base), like(searches.identifier, pattern)),
		);
	const taken = new Set(rows.map((r) => r.identifier));
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base} (${n})`;
		if (!taken.has(candidate)) return candidate;
	}
}

async function findSearch(
	db: PostgresJsDatabase,
	id: number,
): Promise<SearchRow> {
	const [row] = await db.select().from(searches).where(eq(searches.id, id));
	if (!row) {
		throw notFound(id);
	}
	return row;
}

/**
 * The plugins a run of `search` uses: the one named, or for each source
 * asked for (the input's, else the search's, else every loaded plugin's) its
 * primary plugin. Only plugins that loaded count. Throws BAD_REQUEST when a
 * source asked for has no loaded plugin.
 */
export function pluginsForRun(
	search: Pick<SearchRow, "sources">,
	input: { source?: string; plugin?: string },
	loaded: readonly PluginRow[],
	primaries: Readonly<Record<string, string>>,
): PluginRow[] {
	if (input.plugin !== undefined) {
		const named = loaded.find((p) => p.name === input.plugin);
		if (!named) {
			throw new ORPCError("BAD_REQUEST", {
				message: `No loaded plugin named "${input.plugin}" (see plugins.list)`,
			});
		}
		if (input.source !== undefined && named.source !== input.source) {
			throw new ORPCError("BAD_REQUEST", {
				message: `The plugin "${named.name}" is for the source "${named.source}", not "${input.source}"`,
			});
		}
		return [named];
	}

	const sources =
		input.source !== undefined
			? [input.source]
			: search.sources.length > 0
				? search.sources
				: [...new Set(loaded.map((p) => p.source))];
	if (sources.length === 0) {
		throw new ORPCError("BAD_REQUEST", {
			message: "No plugin is loaded, so nothing can run (see plugins.list)",
		});
	}

	const chosen: PluginRow[] = [];
	const missing: string[] = [];
	for (const source of [...new Set(sources)]) {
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
		throw new ORPCError("BAD_REQUEST", {
			message: `No loaded plugin for: ${missing.join(", ")} (see plugins.list)`,
		});
	}
	return chosen;
}

/** The search fields the linking rules read; changing one links again. */
const LINK_FIELDS = [
	"title",
	"sources",
	"remote",
	"location",
	"maxAgeDays",
	"enabled",
] as const;

type RunAttempt =
	| { ok: true; runId: number }
	| { ok: false; plugin: string; reason: string; message: string };

function refused(plugin: string, result: AdmitResult): RunAttempt {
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

export function searchesRouter(deps: SearchesDeps) {
	const { db, settings } = deps;
	const budget = { ceiling: settings.ceiling, timeZone: settings.timeZone };

	/**
	 * A search plugin: refuse it when unattended and its provider may bill
	 * past the cap; otherwise admit with the search's cap, then start the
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

	/**
	 * A feed plugin: nothing is fetched. Stored postings of the source are
	 * linked to the search, and the run is recorded with nothing billed.
	 */
	async function runFeedPlugin(
		search: SearchRow,
		source: string,
		request: RunRequest,
	): Promise<RunAttempt> {
		const result = await admit(db, request, { ...budget, now: deps.now() });
		if (!result.ok) {
			return refused(request.plugin, result);
		}
		try {
			const linked = await linkFeedPostings(db, {
				search,
				source,
				runId: result.runId,
				now: deps.now(),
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
	 * Brings the search's links to stored feed postings up to date with its
	 * current fields, with no fetch: links the stored postings of every feed
	 * source it covers (a `local_link` run per source, as `searches.run` does)
	 * and removes local links its rules no longer give (`pruneLocalLinks`).
	 * Called after a search is created or a field the rules read changes.
	 * A failure is logged, never thrown: the search itself was saved.
	 */
	async function linkStored(
		search: SearchRow,
		startedBy: StartedBy,
	): Promise<void> {
		try {
			await pruneLocalLinks(db, search);
			if (!search.enabled) return;
			const feeds = (
				await db
					.select()
					.from(plugins)
					.where(isNull(plugins.loadError))
					.orderBy(asc(plugins.name))
			).filter(
				(p) =>
					p.kind === "feed" &&
					!settings.blockedPlugins.includes(p.name) &&
					(search.sources.length === 0 || search.sources.includes(p.source)),
			);
			const seen = new Set<string>();
			for (const plugin of feeds) {
				if (seen.has(plugin.source)) continue;
				seen.add(plugin.source);
				await runFeedPlugin(search, plugin.source, {
					searchId: search.id,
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
					event: "searches.link_stored.failed",
					searchId: search.id,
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
	function classifyLinked(): void {
		deps.startClassify?.({ all: false }).catch((error: unknown) => {
			console.warn(
				JSON.stringify({
					event: "searches.classify_start.failed",
					message: error instanceof Error ? error.message : String(error),
				}),
			);
		});
	}

	return {
		list: os.searches.list.handler(async () => {
			const rows = await db.select().from(searches).orderBy(asc(searches.id));
			return { searches: rows.map(toSearch) };
		}),

		get: os.searches.get.handler(async ({ input }) =>
			toSearch(await findSearch(db, input.id)),
		),

		create: os.searches.create.handler(async ({ input, context }) => {
			const given = input.identifier ? input.identifier : undefined;
			const base = defaultIdentifier(input.title, input.location);
			// A filled identifier is picked again if another create took it
			// between the check and the insert; a given one is a conflict.
			for (let attempt = 1; ; attempt++) {
				const identifier = given ?? (await freeIdentifier(db, base));
				try {
					return await insertSearch(identifier);
				} catch (error) {
					if (given === undefined && attempt < 5 && isUniqueViolation(error)) {
						continue;
					}
					return identifierTaken(identifier, error);
				}
			}

			async function insertSearch(identifier: string): Promise<Search> {
				const [row] = await db
					.insert(searches)
					.values({
						identifier,
						title: input.title,
						location: input.location ?? null,
						remote: input.remote,
						sources: input.sources,
						schedule: input.schedule ?? null,
						maxAgeDays: input.maxAgeDays ?? settings.defaultMaxAgeDays,
						recordCap: input.recordCap ?? settings.defaultRecordCap,
					})
					.returning();
				if (!row) throw new Error("inserting the search returned no row");
				if (row.schedule !== null) deps.schedulesChanged?.();
				await linkStored(row, context.startedBy);
				classifyLinked();
				return toSearch(row);
			}
		}),

		update: os.searches.update.handler(async ({ input, context }) => {
			const { id, ...fields } = input;
			const changes = Object.fromEntries(
				Object.entries(fields).filter(([, v]) => v !== undefined),
			) as Partial<typeof searches.$inferInsert>;
			if (Object.keys(changes).length === 0) {
				return toSearch(await findSearch(db, id));
			}
			let row: SearchRow | undefined;
			try {
				[row] = await db
					.update(searches)
					.set(changes)
					.where(eq(searches.id, id))
					.returning();
			} catch (error) {
				return identifierTaken(input.identifier, error);
			}
			if (!row) throw notFound(id);
			deps.schedulesChanged?.();
			if (LINK_FIELDS.some((field) => field in changes)) {
				await linkStored(row, context.startedBy);
				classifyLinked();
			}
			return toSearch(row);
		}),

		delete: os.searches.delete.handler(async ({ input }) => {
			const deleted = await db
				.delete(searches)
				.where(eq(searches.id, input.id))
				.returning({ id: searches.id });
			if (deleted.length === 0) {
				throw notFound(input.id);
			}
			deps.schedulesChanged?.();
			return {};
		}),

		run: os.searches.run.handler(async ({ input, context }) => {
			const search = await findSearch(db, input.id);
			const loaded = (
				await db
					.select()
					.from(plugins)
					.where(isNull(plugins.loadError))
					.orderBy(asc(plugins.name))
			).filter((p) => !settings.blockedPlugins.includes(p.name));
			const chosen = pluginsForRun(
				search,
				input,
				loaded,
				settings.primaryPlugins,
			);

			const attempts: RunAttempt[] = [];
			for (const plugin of chosen) {
				const isFeed = plugin.kind === "feed";
				const request: RunRequest = {
					searchId: search.id,
					plugin: plugin.name,
					kind: isFeed ? "local_link" : "search",
					startedBy: context.startedBy,
					recordCap: isFeed ? 0 : search.recordCap,
					billsPerRecord: !isFeed,
				};
				attempts.push(
					isFeed
						? await runFeedPlugin(search, plugin.source, request)
						: await runSearchPlugin(plugin, request),
				);
			}

			const runIds = attempts.flatMap((a) => (a.ok ? [a.runId] : []));
			// Feed sources were linked here; provider runs classify in the worker.
			if (chosen.some((p) => p.kind === "feed")) classifyLinked();
			const failures = attempts.flatMap((a) => (a.ok ? [] : [a]));
			for (const failure of failures) {
				console.warn(
					JSON.stringify({
						event: "searches.run.not_started",
						plugin: failure.plugin,
						reason: failure.reason,
						message: failure.message,
					}),
				);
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
						message: `Refused "searches.run": ${message}`,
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
