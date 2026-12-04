// The plugin list. Each plugin is loaded on its own, so one that fails to load
// is returned as a load error and the others still load.

import * as z from "zod";
import type { Plugin } from "./contract.ts";

//
// The public surface is the plugin contract's types and `loadPlugins`. The
// network helper in `http.ts` stays inside the package: plugins use it, and
// nothing outside needs it.

export type * from "./contract.ts";
// Two exceptions. The worker's scheduled runs ask the app's own API to start a
// run, through `appFetch`, which sends to nothing else. The API's form reader
// (SM4) reads the Greenhouse job API through `feedFetch` and asks Firecrawl
// Local to load other pages through `firecrawlFetch`, each of which sends to
// its own hosts only.
export {
	AccessRefusedError,
	appFetch,
	type FetchLike,
	type FosdemResponse,
	feedFetch,
	firecrawlFetch,
	fosdemFetch,
	isLinkedInHost,
	isNonPublicPageHost,
} from "./http.ts";

/**
 * What a plugin accepts, as JSON Schema (the input side, so a field with a
 * default is not required): the page renders forms from it and the API checks
 * values against it. Null for what the plugin does not declare.
 */
export function declaredSchemas(plugin: Plugin): {
	customFieldsSchema: Record<string, unknown> | null;
	settingsFieldsSchema: Record<string, unknown> | null;
} {
	const convert = (schema: z.ZodObject | undefined) =>
		schema === undefined ? null : z.toJSONSchema(schema, { io: "input" });
	return {
		customFieldsSchema: convert(plugin.customFields),
		settingsFieldsSchema: convert(plugin.settingsFields),
	};
}

export type PluginLoader = {
	/** `source.provider`; must equal the loaded plugin's own name. */
	name: string;
	/** Imports the plugin's module, whose default export is the plugin. */
	load: () => Promise<{ default?: unknown }>;
	/**
	 * Variables without which the plugin is not loaded at all: it is returned
	 * as a load error naming them, so it shows as not runnable. For a provider
	 * with no account yet (Apify, D55, D56).
	 */
	needsEnv?: readonly string[];
};

export type PluginLoadError = { name: string; error: string };

export type LoadedPlugins = {
	plugins: Plugin[];
	loadErrors: PluginLoadError[];
	/**
	 * Plugins that exist but were left out of this list on purpose, with why.
	 * A row an earlier start wrote for one is marked not loaded, so the API
	 * does not run it.
	 */
	off?: PluginLoadError[];
};

/** Set to `1` to add the offline `fake.local` plugin to the list. */
export const FAKE_PLUGIN_VARIABLE = "EXPORTER_FAKE_PLUGIN";

/** Every plugin of the app. To add one, add a line. */
const PLUGIN_LOADERS: readonly PluginLoader[] = [
	{
		name: "linkedin.brightdata",
		load: () => import("./linkedin.brightdata.ts"),
	},
	{ name: "himalayas.api", load: () => import("./himalayas.api.ts") },
	{ name: "remotive.api", load: () => import("./remotive.api.ts") },
	{ name: "remoteok.api", load: () => import("./remoteok.api.ts") },
	{
		name: "weworkremotely.rss",
		load: () => import("./weworkremotely.rss.ts"),
	},
	{ name: "jobicy.api", load: () => import("./jobicy.api.ts") },
	{ name: "greenhouse.api", load: () => import("./greenhouse.api.ts") },
	{ name: "lever.api", load: () => import("./lever.api.ts") },
	{ name: "ashby.api", load: () => import("./ashby.api.ts") },
	{
		name: "linkedin.apify",
		load: () => import("./linkedin.apify.ts"),
		needsEnv: ["APIFY_TOKEN"],
	},
	{
		name: "wellfound.apify",
		load: () => import("./wellfound.apify.ts"),
		needsEnv: ["APIFY_TOKEN"],
	},
];

/**
 * Old plugin names, with the name each plugin has now. A row an earlier start
 * wrote under an old name is marked not loaded, so the API does not run it;
 * its run history stays readable.
 */
const RENAMED: Readonly<Record<string, string>> = {
	"himalayas.proxy": "himalayas.api",
	"remotive.proxy": "remotive.api",
	"remoteok.proxy": "remoteok.api",
	"weworkremotely.proxy": "weworkremotely.rss",
	"jobicy.proxy": "jobicy.api",
};

/**
 * Plugins that are only in the list when their variable is `1`. `fake.local`
 * fetches nothing and returns synthetic postings, for trying the run path in
 * the live app.
 */
const OPTIONAL_LOADERS: readonly (PluginLoader & { variable: string })[] = [
	{
		name: "fake.local",
		variable: FAKE_PLUGIN_VARIABLE,
		load: () => import("./fake.local.ts"),
	},
];

/** The plugin list for this environment: every plugin, and the optional ones switched on. */
export function pluginLoaders(
	env: Readonly<Record<string, string | undefined>> = process.env,
): PluginLoader[] {
	return [
		...PLUGIN_LOADERS,
		...OPTIONAL_LOADERS.filter((loader) => env[loader.variable] === "1"),
	];
}

function check(name: string, candidate: unknown): Plugin {
	if (typeof candidate !== "object" || candidate === null) {
		throw new Error("the module has no default export that is a plugin");
	}
	const plugin = candidate as Partial<Plugin>;
	if (plugin.name !== name) {
		throw new Error(
			`the plugin calls itself ${JSON.stringify(plugin.name)}, not ${name}`,
		);
	}
	if (plugin.name !== `${plugin.source}.${plugin.provider}`) {
		throw new Error("the plugin's name is not its source.provider");
	}
	if (plugin.kind !== "search" && plugin.kind !== "feed") {
		throw new Error(`unknown plugin kind ${JSON.stringify(plugin.kind)}`);
	}
	const functions =
		plugin.kind === "search"
			? ["describeTrigger", "trigger", "poll", "download", "normalize"]
			: ["sync", "normalize"];
	for (const fn of functions) {
		if (typeof (candidate as Record<string, unknown>)[fn] !== "function") {
			throw new Error(`the plugin has no ${fn} function`);
		}
	}
	for (const field of ["customFields", "settingsFields"] as const) {
		const schema = (candidate as Record<string, unknown>)[field];
		if (schema !== undefined && !(schema instanceof z.ZodObject)) {
			throw new Error(`${field} is not a Zod object schema`);
		}
	}
	return candidate as Plugin;
}

export async function loadPlugins(
	loaders: readonly PluginLoader[] = pluginLoaders(),
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<LoadedPlugins> {
	const plugins: Plugin[] = [];
	const loadErrors: PluginLoadError[] = [];
	for (const loader of loaders) {
		try {
			const module = await loader.load();
			const plugin = check(loader.name, module.default);
			const missing = (loader.needsEnv ?? []).filter(
				(name) => !env[name]?.trim(),
			);
			if (missing.length > 0) {
				throw new Error(
					`${missing.join(", ")} not set: the plugin is built but cannot run until the variable is in .env`,
				);
			}
			plugins.push(plugin);
		} catch (error) {
			loadErrors.push({
				name: loader.name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	const off = [
		...OPTIONAL_LOADERS.filter(
			(optional) => !loaders.some((loader) => loader.name === optional.name),
		).map((optional) => ({
			name: optional.name,
			error: `switched off: ${optional.variable} is not 1`,
		})),
		...Object.entries(RENAMED).map(([name, now]) => ({
			name,
			error: `renamed: this plugin is now ${now}`,
		})),
	];
	return { plugins, loadErrors, off };
}
