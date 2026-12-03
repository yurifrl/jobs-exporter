import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";

/** A connection or a transaction handle. */
export type Db = PgDatabase<PostgresJsQueryResultHKT>;
