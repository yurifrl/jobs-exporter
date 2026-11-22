export type Config = {
	temporalAddress: string;
	/** The read-write database address. Never print it: it holds a password. */
	databaseUrl: string;
	/** `FEED_MAX_AGE_DAYS`: how far back a feed sync may ask. Default 5. */
	feedMaxAgeDays: number;
	/**
	 * `API_URL`: where scheduled runs ask the API to start a run. Default
	 * `http://127.0.0.1:4400`, the API's default address.
	 */
	apiUrl: string;
	/**
	 * `FEED_FIRST_SYNC_DAYS`: how far back a plugin's first feed sync asks,
	 * when it has no successful sync yet. Default 30 (proposed, PLAN.md).
	 */
	feedFirstSyncDays: number;
	/**
	 * `OPENROUTER_API_KEY`: turns on Jev (through OpenRouter), the
	 * classifier's second tier (D70, proposed). Null when unset: the
	 * classifier uses its rules only. Never print it.
	 */
	openrouterApiKey: string | null;
};

export const DEFAULT_API_URL = "http://127.0.0.1:4400";
export const DEFAULT_FEED_FIRST_SYNC_DAYS = 30;

export const DEFAULT_FEED_MAX_AGE_DAYS = 5;

/** Thrown when a variable is missing or invalid. The message names it. */
export class ConfigError extends Error {
	override name = "ConfigError";
}

/**
 * Reads the worker's variables: Temporal's address and the read-write
 * database address, and the feeds' age window. Provider tokens are read by each plugin from the
 * environment when it runs. The wording matches the API's
 * (apps/api/src/config.ts).
 */
export function loadConfig(
	env: Record<string, string | undefined> = process.env,
): Config {
	return {
		temporalAddress: required(env, "TEMPORAL_ADDRESS"),
		databaseUrl: required(env, "DATABASE_URL"),
		feedMaxAgeDays: days(env, "FEED_MAX_AGE_DAYS", DEFAULT_FEED_MAX_AGE_DAYS),
		feedFirstSyncDays: days(
			env,
			"FEED_FIRST_SYNC_DAYS",
			DEFAULT_FEED_FIRST_SYNC_DAYS,
		),
		apiUrl: url(env, "API_URL", DEFAULT_API_URL),
		openrouterApiKey: env.OPENROUTER_API_KEY?.trim() || null,
	};
}

/** A whole number of days from 1 to 365, or `fallback` when unset. */
function days(
	env: Record<string, string | undefined>,
	name: string,
	fallback: number,
): number {
	const raw = env[name]?.trim();
	if (!raw) return fallback;
	const value = Number(raw);
	if (!/^\d+$/.test(raw) || value < 1 || value > 365) {
		throw new ConfigError(
			`Invalid environment variable ${name}: "${raw}" is not a whole number from 1 to 365`,
		);
	}
	return value;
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
