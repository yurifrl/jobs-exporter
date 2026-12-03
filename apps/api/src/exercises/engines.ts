// The exercise engines this process runs (ST5, §3), from the environment:
// SQL in PGlite unless `SQL_EXERCISES` is off. Nothing starts until the first
// exercise is checked or run; the worker stops itself after an idle spell.
import type { Engines } from "@exporter/study";
import { createSqlEngine } from "./sql-engine.ts";

type Env = Record<string, string | undefined>;

/** `SQL_EXERCISES`: on unless "off", "0" or "false". */
export function createEngines(env: Env = process.env): Engines {
	const sql = env.SQL_EXERCISES?.trim().toLowerCase();
	const off = sql === "off" || sql === "0" || sql === "false";
	return off ? {} : { sql: createSqlEngine() };
}
