// `sources.list`, `sources.update` and `sources.putSets` (D72): which sources
// are on, their settings, and what each global filter fetches on a source.
// See "Sources" in docs/designs/exporter-v1.md.
//
// The API never loads plugins. What a plugin accepts is read from its
// `plugins` row (the JSON Schemas the worker wrote), and values are checked
// against it here with Zod's own JSON Schema reader; the worker checks them
// again with the plugin's Zod schema before anything is sent.

import type { Source } from "@exporter/contract";
import {
	type Fetch,
	filterSourceSets,
	filters,
	resolveFetches,
} from "@exporter/filters";
import {
	countPastTtl,
	postings,
	rawPostings,
	readTtlDays,
} from "@exporter/postings";
import {
	billsPerRecord,
	isAttended,
	type JsonSchema,
	plugins,
	readCeiling,
	runs,
	sources,
} from "@exporter/runs";
import { ORPCError } from "@orpc/server";
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as z from "zod";
import type { RunSettings } from "../config.ts";
import { os } from "./base.ts";
import {
	classifyLinked,
	type LinkStoredDeps,
	linkStored,
} from "./linkStored.ts";
import { notInASubmission } from "./retention.ts";
import { toRun } from "./runs.ts";

export type SourcesDeps = {
	db: PostgresJsDatabase;
	settings: RunSettings;
	now: () => Date;
	/** Called after a source is turned on or off (schedules.ts). */
	schedulesChanged?: () => void;
	startClassify?: LinkStoredDeps["startClassify"];
};

type PluginRow = typeof plugins.$inferSelect;
type SetRow = typeof filterSourceSets.$inferSelect;
type FilterRow = typeof filters.$inferSelect;
type Values = Record<string, unknown>;

const bad = (message: string) => new ORPCError("BAD_REQUEST", { message });

/** `value` as stable JSON text, object keys in order, to compare two values. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		const entries = Object.entries(value as Values)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`);
		return `{${entries.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/**
 * Checks `value` against a plugin's JSON Schema and returns it as given
 * (defaults are left to the plugin: a set holds only what it overrides).
 * Throws BAD_REQUEST naming what is wrong.
 */
function checkValues(
	schema: JsonSchema | null,
	value: Values,
	what: string,
	plugin: string,
): Values {
	if (schema === null) {
		if (Object.keys(value).length === 0) return value;
		throw bad(`${plugin} has no ${what}, so it takes no values`);
	}
	const parsed = z
		.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0])
		.safeParse(value);
	if (!parsed.success) {
		const problems = parsed.error.issues
			.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
			.join("; ");
		throw bad(`Invalid ${what} for ${plugin}: ${problems}`);
	}
	return value;
}

/** The plugin runs of a source use, among the plugin rows the API may run. */
function primaryOf(
	name: string,
	rows: readonly PluginRow[],
	primaries: Readonly<Record<string, string>>,
): PluginRow | null {
	const loaded = rows.filter((p) => p.source === name && p.loadError === null);
	const wanted = primaries[name];
	return (
		(wanted === undefined
			? undefined
			: loaded.find((p) => p.name === wanted)) ??
		(wanted === undefined ? loaded[0] : undefined) ??
		null
	);
}

export function sourcesRouter(deps: SourcesDeps) {
	const { db, settings } = deps;
	const linking: LinkStoredDeps = {
		db,
		settings,
		now: deps.now,
		...(deps.startClassify ? { startClassify: deps.startClassify } : {}),
	};

	/** The plugin rows the API may run: every loaded or failed one but the blocked. */
	async function pluginRows(): Promise<PluginRow[]> {
		return (await db.select().from(plugins).orderBy(asc(plugins.name))).filter(
			(p) => !settings.blockedPlugins.includes(p.name),
		);
	}

	async function describe(names?: string[]): Promise<Source[]> {
		const plugRows = await pluginRows();
		const sourceRows = (
			await db.select().from(sources).orderBy(asc(sources.name))
		).filter(
			(row) =>
				(names === undefined || names.includes(row.name)) &&
				plugRows.some((p) => p.source === row.name),
		);
		if (sourceRows.length === 0) return [];
		const globals = await db
			.select()
			.from(filters)
			.where(isNull(filters.source))
			.orderBy(asc(filters.id));
		const scoped = await db
			.select({ source: filters.source })
			.from(filters)
			.where(eq(filters.title, ""));
		const sets = await db.select().from(filterSourceSets);
		const rawCounts = new Map(
			(
				await db
					.select({ source: rawPostings.source, n: count() })
					.from(rawPostings)
					.where(isNull(rawPostings.expiredAt))
					.groupBy(rawPostings.source)
			).map((row) => [row.source, row.n]),
		);
		const expiringCounts = await countPastTtl(db, {
			now: deps.now(),
			ttlDays: await readTtlDays(db),
			// A posting with a submission never expires, so it is not "expiring".
			canExpire: notInASubmission,
		});
		const postingCounts = new Map(
			(
				await db
					.select({ source: postings.source, n: count() })
					.from(postings)
					.groupBy(postings.source)
			).map((row) => [row.source, row.n]),
		);

		const primaries = new Map(
			sourceRows.map((row) => [
				row.name,
				primaryOf(row.name, plugRows, settings.primaryPlugins),
			]),
		);
		const primaryNames = [...primaries.values()].flatMap((p) =>
			p === null ? [] : [p.name],
		);
		const lastRuns =
			primaryNames.length === 0 || globals.length === 0
				? []
				: await db
						.selectDistinctOn([runs.filterId, runs.plugin, runs.setId])
						.from(runs)
						.where(
							and(
								inArray(runs.plugin, primaryNames),
								inArray(
									runs.filterId,
									globals.map((f) => f.id),
								),
							),
						)
						.orderBy(
							runs.filterId,
							runs.plugin,
							runs.setId,
							desc(runs.startedAt),
						);
		const lastRunOf = (
			filterId: number,
			plugin: string,
			setId: number | null,
		) => {
			const row = lastRuns.find(
				(r) =>
					r.filterId === filterId && r.plugin === plugin && r.setId === setId,
			);
			return row ? toRun(row) : null;
		};
		const hasTitledFilter = globals.some((f) => f.enabled && f.title !== "");
		const ceiling = await readCeiling(db);

		return sourceRows.map((row): Source => {
			const primary = primaries.get(row.name) ?? null;
			const bills = primary !== null && billsPerRecord(primary);
			const mine = sets.filter((set) => set.source === row.name);
			const wide = mine.find((set) => set.filterId === null);
			let cannotRunReason: string | null = null;
			if (!row.enabled) {
				cannotRunReason = "the source is off";
			} else if (primary === null) {
				cannotRunReason = "no plugin of this source is loaded";
			} else if (primary.kind === "search" && !hasTitledFilter) {
				cannotRunReason = "no enabled filter with a title to ask it for";
			} else if (bills && ceiling === null) {
				cannotRunReason =
					"it bills provider records and no monthly ceiling is set (set one in Config)";
			}
			return {
				name: row.name,
				enabled: row.enabled,
				kind: primary?.kind ?? null,
				primaryPlugin: primary?.name ?? null,
				billsPerRecord: bills,
				plugins: plugRows
					.filter((p) => p.source === row.name)
					.map((p) => ({
						name: p.name,
						loadError: p.loadError,
						lastSuccessAt: p.lastSuccessAt?.toISOString() ?? null,
						lastError: p.lastError,
					})),
				customFieldsSchema: primary?.customFieldsSchema ?? null,
				settingsFieldsSchema: primary?.settingsFieldsSchema ?? null,
				settings: row.settings,
				acceptAll: scoped.some((f) => f.source === row.name),
				counts: {
					raw: rawCounts.get(row.name) ?? 0,
					postings: postingCounts.get(row.name) ?? 0,
					expiring: expiringCounts.get(row.name) ?? 0,
				},
				canRun: cannotRunReason === null,
				cannotRunReason,
				sourceWide: wide
					? { id: wide.id, custom: wide.custom, cap: wide.cap }
					: null,
				filters: globals.map((filter) => ({
					filterId: filter.id,
					title: filter.title,
					enabled: filter.enabled,
					fetches: resolveFetches(filter, mine).map((fetch: Fetch) => {
						const own = mine.find((set) => set.id === fetch.setId);
						return {
							setId: fetch.setId,
							custom: fetch.custom,
							cap: fetch.cap,
							own: own ? { custom: own.custom, cap: own.cap } : null,
							lastRun:
								primary === null
									? null
									: lastRunOf(filter.id, primary.name, fetch.setId),
						};
					}),
				})),
			};
		});
	}

	async function describeOne(name: string): Promise<Source> {
		const [source] = await describe([name]);
		if (!source) {
			throw new ORPCError("NOT_FOUND", {
				message: `No source named "${name}" (see sources.list)`,
			});
		}
		return source;
	}

	/** The source's row and the plugin its runs use; NOT_FOUND without the row. */
	async function find(name: string) {
		const [row] = await db.select().from(sources).where(eq(sources.name, name));
		if (!row) {
			throw new ORPCError("NOT_FOUND", {
				message: `No source named "${name}" (see sources.list)`,
			});
		}
		const primary = primaryOf(
			name,
			await pluginRows(),
			settings.primaryPlugins,
		);
		return { row, primary };
	}

	function refuseUnattended(startedBy: string, what: string): never {
		throw new ORPCError("FORBIDDEN", {
			message: `Refused: ${what} spends provider records, so only the page or the CLI may do it, not ${startedBy}`,
			data: { reason: "attended_only" },
		});
	}

	return {
		list: os.sources.list.handler(async () => ({ sources: await describe() })),

		update: os.sources.update.handler(async ({ input, context }) => {
			const { row, primary } = await find(input.name);

			let nextSettings: Values | undefined;
			if (input.settings !== undefined) {
				nextSettings = checkValues(
					primary?.settingsFieldsSchema ?? null,
					input.settings,
					"settings",
					primary?.name ?? input.name,
				);
			}
			const turningOn = input.enabled === true && !row.enabled;
			if (turningOn) {
				if (primary === null) {
					throw bad(
						`No plugin of the source "${input.name}" is loaded, so it cannot be turned on`,
					);
				}
				if (billsPerRecord(primary)) {
					if (!isAttended(context.startedBy)) {
						refuseUnattended(context.startedBy, `turning on "${input.name}"`);
					}
					if ((await readCeiling(db)) === null) {
						throw new ORPCError("FORBIDDEN", {
							message: `Refused: "${input.name}" bills provider records, and no monthly ceiling is set. Set one (budget.update, or Config on the Sources page), then turn it on`,
							data: { reason: "no_ceiling" },
						});
					}
				}
			}
			if (input.acceptAll === true && primary?.kind !== "feed") {
				throw bad(
					`"${input.name}" is not a feed source: only a source that reads a whole job board can accept everything`,
				);
			}

			const changes: Partial<typeof sources.$inferInsert> = {};
			if (input.enabled !== undefined) changes.enabled = input.enabled;
			if (nextSettings !== undefined) changes.settings = nextSettings;
			if (Object.keys(changes).length > 0) {
				await db
					.update(sources)
					.set(changes)
					.where(eq(sources.name, input.name));
			}

			let created: FilterRow | undefined;
			if (input.acceptAll === true) {
				const [existing] = await db
					.select({ id: filters.id })
					.from(filters)
					.where(eq(filters.source, input.name));
				if (!existing) {
					[created] = await db
						.insert(filters)
						.values({
							title: "",
							source: input.name,
							workplace: "any",
							maxAgeDays: settings.defaultMaxAgeDays,
							cap: settings.defaultCap,
							titleChangedAt: deps.now(),
						})
						.returning();
				}
			} else if (input.acceptAll === false) {
				// Its links go with it; the raw rows stay.
				await db.delete(filters).where(eq(filters.source, input.name));
			}

			const nowOn = input.enabled ?? row.enabled;
			if (nowOn && created) {
				await linkStored(linking, created, context.startedBy, input.name);
				classifyLinked(linking);
			} else if (turningOn && primary?.kind === "feed") {
				// What the source stored while it was off is linked now.
				const enabled = await db
					.select()
					.from(filters)
					.where(eq(filters.enabled, true));
				for (const filter of enabled) {
					if (filter.source === null || filter.source === input.name) {
						await linkStored(linking, filter, context.startedBy, input.name);
					}
				}
				classifyLinked(linking);
			}
			if (input.enabled !== undefined) deps.schedulesChanged?.();
			return describeOne(input.name);
		}),

		putSets: os.sources.putSets.handler(async ({ input, context }) => {
			const { primary } = await find(input.source);
			if (input.filterId === null && input.sets.length > 1) {
				throw bad("A source has at most one source-wide set");
			}
			if (input.filterId !== null) {
				const [filter] = await db
					.select({ id: filters.id, source: filters.source })
					.from(filters)
					.where(eq(filters.id, input.filterId));
				if (!filter) {
					throw new ORPCError("NOT_FOUND", {
						message: `No filter with ID ${input.filterId}`,
					});
				}
				if (filter.source !== null) {
					throw bad(
						`Filter ${filter.id} exists only on the source "${filter.source}" and has no sets`,
					);
				}
			}
			const label = primary?.name ?? input.source;
			const wanted = input.sets.map((set) => {
				if (set.cap !== undefined) {
					if (primary === null || !billsPerRecord(primary)) {
						throw bad(
							`"${input.source}" does not bill per record, so a set takes no cap`,
						);
					}
					if (!isAttended(context.startedBy)) {
						refuseUnattended(context.startedBy, "a set's cap");
					}
				}
				return {
					custom: checkValues(
						primary?.customFieldsSchema ?? null,
						set.custom,
						"custom fields",
						label,
					),
					cap: set.cap ?? null,
				};
			});

			await db.transaction(async (tx) => {
				const where = and(
					eq(filterSourceSets.source, input.source),
					input.filterId === null
						? isNull(filterSourceSets.filterId)
						: eq(filterSourceSets.filterId, input.filterId),
				);
				const old = await tx
					.select()
					.from(filterSourceSets)
					.where(where)
					.orderBy(asc(filterSourceSets.id));
				// A new set keeps the row with the same values; the rest take
				// the rows left over, in order, so editing a set edits its row
				// (and keeps its runs); what is left over is added or removed.
				const free = [...old];
				const matched: (SetRow | null)[] = wanted.map((set) => {
					const at = free.findIndex(
						(row) => canonical(row.custom) === canonical(set.custom),
					);
					return at === -1 ? null : (free.splice(at, 1)[0] ?? null);
				});
				for (let i = 0; i < wanted.length; i += 1) {
					const set = wanted[i] as (typeof wanted)[number];
					const row = matched[i] ?? free.shift();
					if (!row) {
						await tx.insert(filterSourceSets).values({
							source: input.source,
							filterId: input.filterId,
							custom: set.custom,
							cap: set.cap,
							changedAt: deps.now(),
						});
						continue;
					}
					const changed = canonical(row.custom) !== canonical(set.custom);
					await tx
						.update(filterSourceSets)
						.set({
							custom: set.custom,
							cap: set.cap,
							...(changed ? { changedAt: deps.now() } : {}),
						})
						.where(eq(filterSourceSets.id, row.id));
				}
				if (free.length > 0) {
					await tx.delete(filterSourceSets).where(
						inArray(
							filterSourceSets.id,
							free.map((row) => row.id),
						),
					);
				}
			});
			return describeOne(input.source);
		}),
	};
}
