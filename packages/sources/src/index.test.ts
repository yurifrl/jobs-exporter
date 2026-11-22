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
];

describe("pluginLoaders", () => {
	it("leaves fake.local out unless EXPORTER_FAKE_PLUGIN is 1", () => {
		const names = (env: Record<string, string>) =>
			pluginLoaders(env).map((l) => l.name);
		expect(names({})).toEqual(REAL);
		expect(names({ EXPORTER_FAKE_PLUGIN: "0" })).toEqual(REAL);
		expect(names({ EXPORTER_FAKE_PLUGIN: "true" })).toEqual(REAL);
		expect(names({ EXPORTER_FAKE_PLUGIN: "1" })).toEqual([
			...REAL,
			"fake.local",
		]);
	});
});

describe("loadPlugins", () => {
	it("loads fake.local when it is switched on", async () => {
		const { plugins, loadErrors, off } = await loadPlugins(
			pluginLoaders({ EXPORTER_FAKE_PLUGIN: "1" }),
		);
		expect(loadErrors).toEqual([]);
		expect(off).toEqual(RENAMED_OFF);
		expect(plugins.map((p) => p.name)).toEqual([...REAL, "fake.local"]);
	});

	it("says fake.local is switched off when it is not", async () => {
		const { plugins, off } = await loadPlugins(pluginLoaders({}));
		expect(plugins.map((p) => p.name)).toEqual(REAL);
		expect(off).toEqual([
			{
				name: "fake.local",
				error: "switched off: EXPORTER_FAKE_PLUGIN is not 1",
			},
			...RENAMED_OFF,
		]);
	});

	it("loads the real plugin list with no errors", async () => {
		const { plugins, loadErrors } = await loadPlugins();
		expect(loadErrors).toEqual([]);
		expect(plugins.map((p) => p.name)).toEqual([
			"linkedin.brightdata",
			"himalayas.api",
			"remotive.api",
			"remoteok.api",
			"weworkremotely.rss",
			"jobicy.api",
		]);
		for (const plugin of plugins.filter((p) => p.kind === "feed")) {
			expect(plugin).toMatchObject({
				enforcesRecordLimit: "free",
				requiredEnv: [],
			});
		}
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
