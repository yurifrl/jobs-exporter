// `sql.query` (M7): one SELECT over the read-only connection
// (`DATABASE_READONLY_URL`). The Postgres role is the boundary: it can read
// the listed columns only (`READONLY_GRANTS` in @exporter/store) and its
// transactions are read-only. The checks here only give a clear refusal
// before Postgres would, and bound the answer's size and time.

import {
	SQL_MAX_CHARS,
	SQL_MAX_ROWS,
	SQL_TIMEOUT_MS,
} from "@exporter/contract";
import { ORPCError } from "@orpc/server";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

/** Comments and string literals blanked, so words inside them are ignored. */
function code(statement: string): string {
	return statement
		.replaceAll(/--[^\n]*/g, " ")
		.replaceAll(/\/\*[\s\S]*?\*\//g, " ")
		.replaceAll(/'(?:[^']|'')*'/g, "''")
		.replaceAll(/"(?:[^"]|"")*"/g, '""');
}

const WRITES =
	/\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|call|do|vacuum|analyze|refresh|lock|set|reset|listen|notify|prepare|execute|begin|commit|rollback|savepoint)\b/i;

/**
 * The statement without a trailing semicolon, or a reason to refuse it: it
 * must be one statement that starts with SELECT or WITH and names no
 * statement that writes or changes the session.
 */
export function checkSelect(
	statement: string,
): { ok: true; sql: string } | { ok: false; reason: string } {
	const trimmed = statement.trim().replace(/;\s*$/, "");
	const bare = code(trimmed);
	if (bare.includes(";")) {
		return { ok: false, reason: "only one statement is allowed" };
	}
	if (!/^\s*(select|with)\b/i.test(bare)) {
		return {
			ok: false,
			reason: "only a SELECT (or WITH ... SELECT) is allowed",
		};
	}
	const write = bare.match(WRITES);
	if (write) {
		return {
			ok: false,
			reason: `"${write[0]}" is not allowed: sql.query is read-only`,
		};
	}
	return { ok: true, sql: trimmed };
}

/** A value as JSON can carry it. */
function plain(value: unknown): unknown {
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "bigint") return value.toString();
	if (value instanceof Uint8Array)
		return `\\x${Buffer.from(value).toString("hex")}`;
	return value;
}

/**
 * The leading rows whose JSON fits in `maxChars` (whole rows only), and a
 * note saying so when some were dropped. `more` says the caller had already
 * left rows out, so the count of rows there were is a lower bound.
 */
export function fitRows(
	rows: Record<string, unknown>[],
	maxChars: number,
	more = false,
): { rows: Record<string, unknown>[]; note?: string } {
	let size = 0;
	let fit = 0;
	for (const row of rows) {
		// One comma between rows, as in a JSON array.
		size += JSON.stringify(row).length + 1;
		if (size > maxChars) break;
		fit++;
	}
	if (fit === rows.length) return { rows };
	const total = `${rows.length}${more ? "+" : ""}`;
	return {
		rows: rows.slice(0, fit),
		note: `Result cut to ${fit} of ${total} rows to stay under ${maxChars / 1000}k characters; select fewer columns or add LIMIT/OFFSET.`,
	};
}

export function sqlRouter(deps: {
	/** The read-only connection; undefined when `DATABASE_READONLY_URL` is not set. */
	readonlyDb: PostgresJsDatabase | undefined;
}) {
	return {
		query: os.sql.query.handler(async ({ input }) => {
			const db = deps.readonlyDb;
			if (db === undefined) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message:
						"sql.query is not configured: set DATABASE_READONLY_URL for the API",
				});
			}
			const checked = checkSelect(input.sql);
			if (!checked.ok) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Refused: ${checked.reason}`,
				});
			}
			try {
				const result = await db.transaction(
					async (tx) => {
						await tx.execute(
							sql.raw(`set local statement_timeout = ${SQL_TIMEOUT_MS}`),
						);
						return tx.execute(
							sql.raw(
								`select * from (\n${checked.sql}\n) as query limit ${SQL_MAX_ROWS + 1}`,
							),
						);
					},
					{ accessMode: "read only" },
				);
				const rows = [...result] as Record<string, unknown>[];
				const columns =
					(result as { columns?: { name: string }[] }).columns?.map(
						(c) => c.name,
					) ?? Object.keys(rows[0] ?? {});
				const capped = rows.length > SQL_MAX_ROWS;
				const { rows: kept, note } = fitRows(
					rows
						.slice(0, SQL_MAX_ROWS)
						.map((row) =>
							Object.fromEntries(
								Object.entries(row).map(([key, value]) => [key, plain(value)]),
							),
						),
					SQL_MAX_CHARS,
					capped,
				);
				return {
					columns,
					rows: kept,
					rowCount: kept.length,
					truncated: capped || note !== undefined,
					...(note === undefined ? {} : { note }),
				};
			} catch (error) {
				if (error instanceof ORPCError) throw error;
				// A Postgres error (syntax, permission, timeout): say why, nothing more.
				// Drizzle wraps the driver's error, which has the useful message.
				const cause =
					error instanceof Error && error.cause instanceof Error
						? error.cause
						: error;
				const message = cause instanceof Error ? cause.message : String(cause);
				throw new ORPCError("BAD_REQUEST", {
					message: `The query failed: ${message}`,
				});
			}
		}),
	};
}
