import { defineConfig } from "drizzle-kit";

// Run from this folder: `bun run generate` (drizzle-kit generate).
// The tables live in the feature packages; this package only builds and
// applies their migrations. `generate` reads the table files and needs no
// database; DATABASE_URL is only used by commands that connect.
//
// The packages never import each other, so the foreign keys between their
// tables are not in these files. They are in a hand-written migration
// (`drizzle-kit generate --custom`), 0001_cross_package_keys.sql.
export default defineConfig({
	dialect: "postgresql",
	schema: [
		"../agents/src/chat-tables.ts",
		"../agents/src/tables.ts",
		"../classify/src/tables.ts",
		"../companies/src/tables.ts",
		"../cv/src/tables.ts",
		"../filters/src/tables.ts",
		"../mail/src/tables.ts",
		"../postings/src/tables.ts",
		"../profile/src/tables.ts",
		"../runs/src/tables.ts",
		"../study/src/tables.ts",
		"../submissions/src/tables.ts",
	],
	out: "./drizzle",
	dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
