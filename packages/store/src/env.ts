/**
 * Reading database addresses from the environment without leaking them.
 *
 * A database address carries a password. `new URL()` (and postgres.js, which
 * calls it) throws an error whose `input` property is the whole address, and
 * Bun and Node print that property with the error. So every address is parsed
 * here first, and a bad one becomes a new error that names the variable and
 * holds no part of the value and no cause.
 */

export type Env = Record<string, string | undefined>;

/** A missing or invalid variable. The message names it and nothing else. */
export class ConfigError extends Error {
	override name = "ConfigError";
}

/** Returns the variable's value, or throws in the API's wording. */
export function requiredVariable(env: Env, name: string): string {
	const value = env[name]?.trim();
	if (!value) {
		throw new ConfigError(`Missing required environment variable: ${name}`);
	}
	return value;
}

/** Parses a database address. `name` is the variable it came from. */
export function parseDatabaseUrl(name: string, value: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		// No `cause`: the original error's `input` is the address itself.
		throw new ConfigError(
			`Invalid environment variable ${name}: not a valid postgres:// address`,
		);
	}
	if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
		throw new ConfigError(
			`Invalid environment variable ${name}: not a valid postgres:// address`,
		);
	}
	return url;
}
