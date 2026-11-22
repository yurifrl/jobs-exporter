// The view SQL exists twice, on purpose (see views.ts): in the latest migration
// that creates the views, and in `POSTINGS_VIEWS_SQL` for the test databases. This
// fails when they differ.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { POSTINGS_VIEWS_SQL } from "./views.ts";

const MIGRATION = fileURLToPath(
	new URL("../drizzle/0013_retention.sql", import.meta.url),
);

describe("the view SQL", () => {
	it("is the SQL of the latest migration that creates the views", () => {
		const migration = readFileSync(MIGRATION, "utf8");
		for (const statement of POSTINGS_VIEWS_SQL) {
			expect(migration).toContain(`${statement};`);
		}
		const created = migration.match(/^CREATE VIEW /gm) ?? [];
		expect(created).toHaveLength(POSTINGS_VIEWS_SQL.length);
	});
});
