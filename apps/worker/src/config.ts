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
};

export const DEFAULT_API_URL = "http://127.0.0.1:4400";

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
	return {
		temporalAddress: required(env, "TEMPORAL_ADDRESS"),
		databaseUrl: required(env, "DATABASE_URL"),
		apiUrl: url(env, "API_URL", DEFAULT_API_URL),
		openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || null,
	};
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
