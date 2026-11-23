import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
	temporalAddress: string;
	/** The read-write database address. Never print it: it holds a password. */
	databaseUrl: string;
	/**
	 * `API_URL`: where scheduled runs ask the API to start a run. Default
	 * `http://127.0.0.1:4400`, the API's default address.
	 */
	apiUrl: string;
	/**
	 * `OPENROUTER_API_KEY`: turns on Jev (through OpenRouter), the
	 * classifier's second tier (D70, proposed). Null when unset: the
	 * classifier uses its rules only. Never print it.
	 */
	openrouterApiKey: string | null;
	/**
	 * `ANTHROPIC_API_KEY` and `CHAT_MODEL`, the same as the API's chat: the
	 * model agent runs use unless a file names another. Null when unset; an
	 * agent run then fails with a message naming the variable. Never print
	 * the key.
	 */
	anthropicApiKey: string | null;
	chatModel: string | null;
	/** `AGENTS_DIR`: the folder of agent files; default `agents/` at the repository root. */
	agentsDir: string;
	/**
	 * `AGENT_MAX_TOKENS`: the most tokens (input and output, over every model
	 * call) one agent run may use before it fails. Default 400000.
	 */
	agentMaxTokens: number;
	/**
	 * `SUBMIT_DRIVER`: the browser driver of the submit step (SM4, S45). `off`
	 * (the default) means attempts fail at once, saying so.
	 */
	submitDriver: "off" | "playwright" | "firecrawl";
	/** `PLAYWRIGHT_WS_URL`: the Playwright container's address; null when unset. */
	playwrightWsUrl: string | null;
	/** `FIRECRAWL_URL` and `FIRECRAWL_TOKEN`: for the firecrawl driver. Never print the token. */
	firecrawlUrl: string | null;
	firecrawlToken: string | null;
	/**
	 * `FIRECRAWL_ACTIONS`: whether this Firecrawl can click and type. Off by
	 * default; Firecrawl Local cannot.
	 */
	firecrawlActions: boolean;
	/** `EVIDENCE_DIR`: where the screenshots of attempts are written. */
	evidenceDir: string;
};

export const DEFAULT_API_URL = "http://127.0.0.1:4400";

/** `agents/` at the repository root, found from this file's location. */
export const DEFAULT_AGENTS_DIR = fileURLToPath(
	new URL("../../../agents", import.meta.url),
);

/** `.tmp/evidence` at the repository root, found from this file's location. */
export const DEFAULT_EVIDENCE_DIR = fileURLToPath(
	new URL("../../../.tmp/evidence", import.meta.url),
);

/** Thrown when a variable is missing or invalid. The message names it. */
export class ConfigError extends Error {
	override name = "ConfigError";
}

/**
 * Reads the worker's variables: Temporal's address and the read-write
 * database address, and the API's address. Provider tokens are read by each
 * plugin from the environment when it runs. How far back a feed is asked is
 * the retention TTL in the database (`raw_retention`), not a variable. The wording matches the API's
 * (apps/api/src/config.ts).
 */
export function loadConfig(
	env: Record<string, string | undefined> = process.env,
): Config {
	const driver = (env.SUBMIT_DRIVER?.trim() || "off").toLowerCase();
	if (driver !== "off" && driver !== "playwright" && driver !== "firecrawl") {
		throw new ConfigError(
			`Invalid environment variable SUBMIT_DRIVER: "${driver}" is not one of off, playwright, firecrawl`,
		);
	}
	const playwrightWsUrl = env.PLAYWRIGHT_WS_URL?.trim() || null;
	const firecrawlUrl = env.FIRECRAWL_URL?.trim().replace(/\/+$/, "") || null;
	if (driver === "playwright" && playwrightWsUrl === null) {
		throw new ConfigError(
			"Missing environment variable PLAYWRIGHT_WS_URL (needed by SUBMIT_DRIVER=playwright)",
		);
	}
	if (driver === "firecrawl" && firecrawlUrl === null) {
		throw new ConfigError(
			"Missing environment variable FIRECRAWL_URL (needed by SUBMIT_DRIVER=firecrawl)",
		);
	}
	const actions = (env.FIRECRAWL_ACTIONS?.trim() || "0").toLowerCase();
	if (!["0", "1", "true", "false"].includes(actions)) {
		throw new ConfigError(
			`Invalid environment variable FIRECRAWL_ACTIONS: "${actions}" is not 1, 0, true or false`,
		);
	}
	return {
		temporalAddress: required(env, "TEMPORAL_ADDRESS"),
		databaseUrl: required(env, "DATABASE_URL"),
		apiUrl: url(env, "API_URL", DEFAULT_API_URL),
		openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || null,
		anthropicApiKey: env.ANTHROPIC_API_KEY?.trim() || null,
		chatModel: env.CHAT_MODEL?.trim() || null,
		agentsDir: env.AGENTS_DIR?.trim()
			? resolve(env.AGENTS_DIR.trim())
			: DEFAULT_AGENTS_DIR,
		agentMaxTokens: positiveInteger(env, "AGENT_MAX_TOKENS", 400_000),
		submitDriver: driver,
		playwrightWsUrl,
		firecrawlUrl,
		firecrawlToken: env.FIRECRAWL_TOKEN?.trim() || null,
		firecrawlActions: actions === "1" || actions === "true",
		evidenceDir: env.EVIDENCE_DIR?.trim()
			? resolve(env.EVIDENCE_DIR.trim())
			: DEFAULT_EVIDENCE_DIR,
	};
}

/** A whole number above zero, or `fallback` when unset or empty. */
function positiveInteger(
	env: Record<string, string | undefined>,
	name: string,
	fallback: number,
): number {
	const raw = env[name]?.trim();
	if (!raw) return fallback;
	if (!/^[0-9]+$/.test(raw) || Number(raw) < 1) {
		throw new ConfigError(
			`Invalid environment variable ${name}: "${raw}" is not a whole number above zero`,
		);
	}
	return Number(raw);
}

/** An http(s) address, or `fallback` when unset. */
function url(
	env: Record<string, string | undefined>,
	name: string,
	fallback: string,
): string {
	const raw = env[name]?.trim();
	if (!raw) return fallback;
	if (!URL.canParse(raw) || !/^https?:$/.test(new URL(raw).protocol)) {
		throw new ConfigError(
			`Invalid environment variable ${name}: "${raw}" is not an http address`,
		);
	}
	return raw;
}

function required(
	env: Record<string, string | undefined>,
	name: string,
): string {
	const value = env[name]?.trim();
	if (!value) {
		throw new ConfigError(`Missing required environment variable: ${name}`);
	}
	return value;
}
