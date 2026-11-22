import { describe, expect, it } from "vitest";
import { loadPlugins, pluginLoaders } from "./index.ts";

const RENAMED_OFF = [
	["himalayas.proxy", "himalayas.api"],
	["remotive.proxy", "remotive.api"],
	["remoteok.proxy", "remoteok.api"],
	["weworkremotely.proxy", "weworkremotely.rss"],
	["jobicy.proxy", "jobicy.api"],
].map(([name, now]) => ({ name, error: `renamed: this plugin is now ${now}` }));

const REAL = [
	"linkedin.brightdata",
	"himalayas.api",
	"remotive.api",
	"remoteok.api",
	"weworkremotely.rss",
	"jobicy.api",
	"greenhouse.api",
	"lever.api",
	"ashby.api",
];

/** Built, but not loaded until APIFY_TOKEN is set (D55, D56). */
const APIFY = ["linkedin.apify", "wellfound.apify"];
const APIFY_NOT_SET = APIFY.map((name) => ({
	name,
	error:
		"APIFY_TOKEN not set: the plugin is built but cannot run until the variable is in .env",
}));

describe("pluginLoaders", () => {
	it("leaves fake.local out unless EXPORTER_FAKE_PLUGIN is 1", () => {
		const names = (env: Record<string, string>) =>
			pluginLoaders(env).map((l) => l.name);
		expect(names({})).toEqual([...REAL, ...APIFY]);
		expect(names({ EXPORTER_FAKE_PLUGIN: "0" })).toEqual([...REAL, ...APIFY]);
		expect(names({ EXPORTER_FAKE_PLUGIN: "true" })).toEqual([
			...REAL,
			...APIFY,
		]);
		expect(names({ EXPORTER_FAKE_PLUGIN: "1" })).toEqual([
			...REAL,
			...APIFY,
			"fake.local",
		]);
	});
});

describe("loadPlugins", () => {
	it("loads fake.local when it is switched on", async () => {
		const { plugins, loadErrors, off } = await loadPlugins(
			pluginLoaders({ EXPORTER_FAKE_PLUGIN: "1" }),
			{},
		);
		expect(loadErrors).toEqual(APIFY_NOT_SET);
		expect(off).toEqual(RENAMED_OFF);
		expect(plugins.map((p) => p.name)).toEqual([...REAL, "fake.local"]);
	});

	it("says fake.local is switched off when it is not", async () => {
		const { plugins, off } = await loadPlugins(pluginLoaders({}), {});
		expect(plugins.map((p) => p.name)).toEqual(REAL);
		expect(off).toEqual([
			{
				name: "fake.local",
				error: "switched off: EXPORTER_FAKE_PLUGIN is not 1",
			},
			...RENAMED_OFF,
		]);
	});

	it("loads the real plugin list; the Apify ones only with APIFY_TOKEN", async () => {
		const { plugins, loadErrors } = await loadPlugins(pluginLoaders({}), {});
		expect(loadErrors).toEqual(APIFY_NOT_SET);
		expect(plugins.map((p) => p.name)).toEqual([
			"linkedin.brightdata",
			"himalayas.api",
			"remotive.api",
			"remoteok.api",
			"weworkremotely.rss",
			"jobicy.api",
			"greenhouse.api",
			"lever.api",
			"ashby.api",
		]);
		for (const plugin of plugins.filter((p) => p.kind === "feed")) {
			expect(plugin).toMatchObject({
				enforcesRecordLimit: "free",
				requiredEnv: [],
			});
		}
	});

	it("loads the Apify plugins when APIFY_TOKEN is set", async () => {
		const { plugins, loadErrors } = await loadPlugins(pluginLoaders({}), {
			APIFY_TOKEN: "t",
		});
		expect(loadErrors).toEqual([]);
		expect(plugins.map((p) => p.name)).toEqual([...REAL, ...APIFY]);
	});

	it("returns a plugin that throws on load as an error, and loads the others", async () => {
		const { plugins, loadErrors } = await loadPlugins([
			{
				name: "broken.load",
				load: () => import("./test-plugins/throws-on-load.ts"),
			},
			{
				name: "broken.shape",
				load: () => import("./test-plugins/wrong-shape.ts"),
			},
			{
				name: "wrong.name",
				load: () => import("./linkedin.brightdata.ts"),
			},
			{
				name: "linkedin.brightdata",
				load: () => import("./linkedin.brightdata.ts"),
			},
		]);
		expect(plugins.map((p) => p.name)).toEqual(["linkedin.brightdata"]);
		expect(loadErrors).toEqual([
			{ name: "broken.load", error: "this plugin fails to load" },
			{ name: "broken.shape", error: expect.stringMatching(/plugin kind/) },
			{ name: "wrong.name", error: expect.stringMatching(/calls itself/) },
		]);
	});
});
