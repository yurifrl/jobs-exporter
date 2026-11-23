// The monthly record ceiling (D72): the most provider records paid sources may
// bill in a calendar month. A setting in the database (`run_budget`), edited
// on the Sources page, read at the moment of each decision. Null means no
// monthly limit.

import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runBudget } from "./tables.ts";

/** The largest value the column holds. */
const MAX_CEILING = 2_147_483_647;

/** Anything that can select: the connection, or a transaction. */
type Reader = Pick<PostgresJsDatabase, "select">;

/** The monthly record ceiling; null when none is set, or when the row is missing. */
export async function readCeiling(db: Reader): Promise<number | null> {
	const [row] = await db.select().from(runBudget).where(eq(runBudget.id, 1));
	return row?.monthlyRecordCeiling ?? null;
}

/**
 * Sets the monthly record ceiling, or removes the limit with null. Throws
 * unless it is a whole number of 0 or more (or null). Returns what is stored.
 */
export async function setCeiling(
	db: PostgresJsDatabase,
	ceiling: number | null,
): Promise<number | null> {
	if (
		ceiling !== null &&
		(!Number.isSafeInteger(ceiling) || ceiling < 0 || ceiling > MAX_CEILING)
	) {
		throw new RangeError(
			`ceiling must be a whole number from 0 to ${MAX_CEILING}, or null`,
		);
	}
	await db
		.insert(runBudget)
		.values({ id: 1, monthlyRecordCeiling: ceiling })
		.onConflictDoUpdate({
			target: runBudget.id,
			set: { monthlyRecordCeiling: ceiling },
		});
	return ceiling;
}
