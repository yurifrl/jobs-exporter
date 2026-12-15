import { describe, expect, it } from "vitest";
import {
	ConfigError,
	DEFAULT_AGENTS_DIR,
	DEFAULT_IMAGE,
	loadConfig,
} from "./config.ts";

const base = {
	TEMPORAL_ADDRESS: "127.0.0.1:7233",
	DATABASE_URL: "postgres://x:y@127.0.0.1:5432/z",
};

describe("loadConfig", () => {
	it("has the design's defaults", () => {
		expect(loadConfig(base)).toEqual({
			temporalAddress: "127.0.0.1:7233",
			databaseUrl: base.DATABASE_URL,
			apiUrl: "http://127.0.0.1:4400",
			axPath: "ax",
			axContext: "admin@talos-default",
			axServer: null,
			image: DEFAULT_IMAGE,
			gateway: "claude-code",
			taskPrefix: "exporter-chat-",
			taskMemory: "2Gi",
			maxSandboxes: 3,
			chatModel: null,
			agentMaxTokens: 400_000,
			agentsDir: DEFAULT_AGENTS_DIR,
		});
	});

	it("reads the test prefix, the fake ax, the memory and the model", () => {
		expect(
			loadConfig({
				...base,
				AX_PATH: "/tmp/fake-ax.ts",
				SUBSTRATE_TASK_PREFIX: "exporter-test-",
				SUBSTRATE_TASK_MEMORY: "64Gi",
				SUBSTRATE_MAX_SANDBOXES: "2",
				CHAT_MODEL: "claude-haiku-5-5",
				AX_SERVER: "http://ax.syscd.space:18080",
			}),
		).toMatchObject({
			axServer: "http://ax.syscd.space:18080",
			axPath: "/tmp/fake-ax.ts",
			taskPrefix: "exporter-test-",
			taskMemory: "64Gi",
			maxSandboxes: 2,
			chatModel: "claude-haiku-5-5",
		});
	});

	it("names no kube context when AX_CONTEXT is none (in the cluster)", () => {
		expect(loadConfig({ ...base, AX_CONTEXT: "none" }).axContext).toBeNull();
		expect(loadConfig({ ...base, AX_CONTEXT: " " }).axContext).toBe(
			"admin@talos-default",
		);
		expect(loadConfig({ ...base, AX_CONTEXT: "kind-ax" }).axContext).toBe(
			"kind-ax",
		);
	});

	it("refuses any Gateway but claude-code (S77)", () => {
		expect(() =>
			loadConfig({ ...base, SUBSTRATE_GATEWAY: "open-web" }),
		).toThrow(
			new ConfigError(
				"SUBSTRATE_GATEWAY must be claude-code: it is the only Gateway known to keep LinkedIn out",
			),
		);
	});

	it("names the variable that is missing or wrong", () => {
		expect(() => loadConfig({ DATABASE_URL: "x" })).toThrow(
			"Missing required environment variable: TEMPORAL_ADDRESS",
		);
		expect(() =>
			loadConfig({ ...base, SUBSTRATE_MAX_SANDBOXES: "21" }),
		).toThrow("SUBSTRATE_MAX_SANDBOXES");
		expect(() =>
			loadConfig({ ...base, SUBSTRATE_TASK_PREFIX: "Bad_" }),
		).toThrow("SUBSTRATE_TASK_PREFIX");
		expect(() =>
			loadConfig({ ...base, SUBSTRATE_TASK_MEMORY: "lots" }),
		).toThrow("SUBSTRATE_TASK_MEMORY");
		expect(() =>
			loadConfig({ ...base, AX_SERVER: "ax.syscd.space:18080" }),
		).toThrow("AX_SERVER");
	});
});
