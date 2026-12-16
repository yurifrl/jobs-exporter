// Writes the worker's plugin list to the `plugins` table at start.

import { plugins as pluginsTable, runs, sources } from "@exporter/runs";
import { declaredSchemas, type LoadedPlugins } from "@exporter/sources";
import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

/**
 * Upserts one row per plugin by name: a loaded plugin clears its load error,
 * a plugin that failed to load gets the error, and the row of a switched-off
 * or renamed one is deleted when no run used it, and else marked not loaded
 * (its runs stay readable). Each loaded plugin also writes the JSON Schemas of
 * what it accepts (the API serves and checks them), and its source gets a row
 * in `sources`, off, unless it has one. Other rows of plugins no longer in
 * the list are left as they are; their run history stays readable.
 */
export async function recordPlugins(
	db: PostgresJsDatabase,
	loaded: LoadedPlugins,
): Promise<void> {
	for (const plugin of loaded.plugins) {
		const row = {
			name: plugin.name,
			source: plugin.source,
			provider: plugin.provider,
			kind: plugin.kind,
			enforcesRecordLimit: plugin.enforcesRecordLimit,
			loadError: null,
			...declaredSchemas(plugin),
		};
		await db
			.insert(pluginsTable)
			.values(row)
			.onConflictDoUpdate({
				target: pluginsTable.name,
				set: {
					source: row.source,
					provider: row.provider,
					kind: row.kind,
					// What the plugin declares now; a run past its cap is kept
					// in `capExceededRunId`, which this never clears.
					enforcesRecordLimit: row.enforcesRecordLimit,
					loadError: null,
					customFieldsSchema: row.customFieldsSchema,
					settingsFieldsSchema: row.settingsFieldsSchema,
				},
			});
		// A source is off until the user turns it on; a row already there stays.
		await db
			.insert(sources)
			.values({ name: plugin.source, enabled: false })
			.onConflictDoNothing();
	}
	for (const off of loaded.off ?? []) {
		// Only an existing row is touched: a plugin never switched on gets none.
		const used = await db
			.select({ id: runs.id })
			.from(runs)
			.where(eq(runs.plugin, off.name))
			.limit(1);
		if (used.length === 0) {
			await db.delete(pluginsTable).where(eq(pluginsTable.name, off.name));
		} else {
			await db
				.update(pluginsTable)
				.set({ loadError: off.error })
				.where(eq(pluginsTable.name, off.name));
		}
	}
	for (const failure of loaded.loadErrors) {
		// A plugin that never loaded has not said what it is; its name is
		// `source.provider`. Its kind is unknown, and the column is not
		// nullable, so a first row says `search` (every M2 plugin is one) and
		// an existing row keeps its kind.
		const dot = failure.name.indexOf(".");
		await db
			.insert(pluginsTable)
			.values({
				name: failure.name,
				source: dot > 0 ? failure.name.slice(0, dot) : failure.name,
				provider: dot > 0 ? failure.name.slice(dot + 1) : "",
				kind: "search",
				loadError: failure.error,
			})
			.onConflictDoUpdate({
				target: pluginsTable.name,
				set: { loadError: sql`excluded.load_error` },
			});
	}
}
