import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const DATABASE_URL = "postgres://exporter:secret@localhost:5432/exporter";

describe("loadConfig", () => {
	it("reads the Temporal address and the database address", () => {
		expect(
			loadConfig({ TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL }),
		).toEqual({
			temporalAddress: "localhost:7233",
			databaseUrl: DATABASE_URL,
			apiUrl: "http://127.0.0.1:4400",
			openrouterApiKey: null,
		});
	});

	it("reads OPENROUTER_API_KEY, which turns on Jev", () => {
		const base = { TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL };
		expect(
			loadConfig({ ...base, OPENROUTER_API_KEY: " key " }).openrouterApiKey,
		).toBe("key");
		expect(
			loadConfig({ ...base, OPENROUTER_API_KEY: "" }).openrouterApiKey,
		).toBe(null);
	});

	it("reads API_URL, and names it when it is not an http address", () => {
		const base = { TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL };
		expect(loadConfig({ ...base, API_URL: "http://api:4400" }).apiUrl).toBe(
			"http://api:4400",
		);
		expect(() => loadConfig({ ...base, API_URL: "api:4400" })).toThrow(
			'Invalid environment variable API_URL: "api:4400"',
		);
	});

	it("names the variable when it is missing, in the API's wording", () => {
		expect(() => loadConfig({ DATABASE_URL })).toThrow(ConfigError);
		expect(() => loadConfig({ DATABASE_URL })).toThrow(
			"Missing required environment variable: TEMPORAL_ADDRESS",
		);
		expect(() => loadConfig({ TEMPORAL_ADDRESS: "localhost:7233" })).toThrow(
			"Missing required environment variable: DATABASE_URL",
		);
	});

	it("treats an empty value as missing", () => {
		expect(() => loadConfig({ TEMPORAL_ADDRESS: "  ", DATABASE_URL })).toThrow(
			"Missing required environment variable: TEMPORAL_ADDRESS",
		);
		expect(() =>
			loadConfig({ TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL: "" }),
		).toThrow("Missing required environment variable: DATABASE_URL");
	});
});
