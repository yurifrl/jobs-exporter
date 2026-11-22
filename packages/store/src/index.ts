import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { type Env, parseDatabaseUrl, requiredVariable } from "./env.ts";

export { ConfigError } from "./env.ts";
export { POSTINGS_VIEWS_SQL } from "./views.ts";

/**
 * The connection type feature packages take as an argument. They name it
 * from `drizzle-orm/postgres-js` themselves and never import this package.
 */
export type Database = PostgresJsDatabase;

export type Connection = {
	db: Database;
	/** Closes the pool. Call it when the process stops. */
	close: () => Promise<void>;
};

/**
 * Opens a pool on `url`. Nothing connects until the first query. `name` is
 * the variable the address came from; a malformed address throws a
 * `ConfigError` naming it, without the address.
 */
export function connect(
	url: string,
	options: { max?: number; name?: string } = {},
): Connection {
	parseDatabaseUrl(options.name ?? "database address", url);
	const client = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
	return {
		db: drizzle(client),
		close: () => client.end({ timeout: 5 }),
	};
}

/** The read-write connection, from `DATABASE_URL`. */
export function openReadWrite(env: Env = process.env): Connection {
	return connect(requiredVariable(env, "DATABASE_URL"), {
		name: "DATABASE_URL",
	});
}

/**
 * The read-only connection, from `DATABASE_READONLY_URL`. The limit on what
 * it can read is the Postgres role in that address, not this code.
 */
export function openReadOnly(env: Env = process.env): Connection {
	return connect(requiredVariable(env, "DATABASE_READONLY_URL"), {
		max: 4,
		name: "DATABASE_READONLY_URL",
	});
}
