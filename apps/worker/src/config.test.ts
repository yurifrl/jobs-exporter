import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	ConfigError,
	DEFAULT_AGENTS_DIR,
	DEFAULT_EVIDENCE_DIR,
	loadConfig,
} from "./config.ts";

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
			anthropicApiKey: null,
			chatModel: null,
			agentsDir: DEFAULT_AGENTS_DIR,
			agentMaxTokens: 400_000,
			submitDriver: "off",
			playwrightWsUrl: null,
			firecrawlUrl: null,
			firecrawlToken: null,
			firecrawlActions: false,
			evidenceDir: DEFAULT_EVIDENCE_DIR,
		});
	});

	it("reads the submit driver and what it needs, and names the variable when one is wrong or missing", () => {
		const base = { TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL };
		expect(
			loadConfig({
				...base,
				SUBMIT_DRIVER: "Playwright",
				PLAYWRIGHT_WS_URL: " ws://playwright:3000/ ",
				EVIDENCE_DIR: "/data/evidence",
			}),
		).toMatchObject({
			submitDriver: "playwright",
			playwrightWsUrl: "ws://playwright:3000/",
			evidenceDir: "/data/evidence",
		});
		expect(
			loadConfig({
				...base,
				SUBMIT_DRIVER: "firecrawl",
				FIRECRAWL_URL: "http://127.0.0.1:3002/",
				FIRECRAWL_TOKEN: " t ",
				FIRECRAWL_ACTIONS: "1",
			}),
		).toMatchObject({
			submitDriver: "firecrawl",
			firecrawlUrl: "http://127.0.0.1:3002",
			firecrawlToken: "t",
			firecrawlActions: true,
		});
		expect(() => loadConfig({ ...base, SUBMIT_DRIVER: "selenium" })).toThrow(
			"SUBMIT_DRIVER",
		);
		expect(() => loadConfig({ ...base, SUBMIT_DRIVER: "playwright" })).toThrow(
			"PLAYWRIGHT_WS_URL",
		);
		expect(() => loadConfig({ ...base, SUBMIT_DRIVER: "firecrawl" })).toThrow(
			"FIRECRAWL_URL",
		);
		expect(() => loadConfig({ ...base, FIRECRAWL_ACTIONS: "maybe" })).toThrow(
			"FIRECRAWL_ACTIONS",
		);
	});

	it("reads the chat's model settings for agent runs, and AGENTS_DIR", () => {
		const base = { TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL };
		const config = loadConfig({
			...base,
			ANTHROPIC_API_KEY: " key ",
			CHAT_MODEL: "claude-test",
			AGENTS_DIR: "/srv/agents",
		});
		expect(config).toMatchObject({
			anthropicApiKey: "key",
			chatModel: "claude-test",
			agentsDir: "/srv/agents",
		});
		expect(DEFAULT_AGENTS_DIR.endsWith("/agents")).toBe(true);
		// It is the folder of the shipped files.
		expect(readdirSync(DEFAULT_AGENTS_DIR)).toContain("field-filler.yaml");
		expect(
			loadConfig({ ...base, ANTHROPIC_API_KEY: "", CHAT_MODEL: " " }),
		).toMatchObject({ anthropicApiKey: null, chatModel: null });
	});

	it("reads AGENT_MAX_TOKENS, 400000 by default, and names it when it is not a positive whole number", () => {
		const base = { TEMPORAL_ADDRESS: "localhost:7233", DATABASE_URL };
		expect(loadConfig(base).agentMaxTokens).toBe(400_000);
		expect(
			loadConfig({ ...base, AGENT_MAX_TOKENS: " 50000 " }).agentMaxTokens,
		).toBe(50_000);
		expect(loadConfig({ ...base, AGENT_MAX_TOKENS: "" }).agentMaxTokens).toBe(
			400_000,
		);
		for (const bad of ["0", "-5", "1.5", "lots", "10k"]) {
			expect(() => loadConfig({ ...base, AGENT_MAX_TOKENS: bad }), bad).toThrow(
				/AGENT_MAX_TOKENS/,
			);
		}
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
