/**
 * The `sql` check and dataset (ST5). Pure: the declarative dataset and its
 * value checks, the load plan the engine runs (`sqlLoadPlan`), the canonical
 * form of a result cell, the comparison of rows, and the verdict. The engine
 * itself (a Postgres in WASM) lives in `apps/api`; it hands back a
 * `SqlRawResult` and everything after that is here.
 */
import { z } from "zod";
import {
	code,
	id,
	line,
	type PageProblem,
	pitfall,
	problem,
} from "./primitives.ts";

export const SQL_TYPES = [
	"integer",
	"bigint",
	"numeric",
	"double precision",
	"text",
	"boolean",
	"date",
	"timestamp",
	"timestamptz",
	"interval",
	"jsonb",
] as const;
export type SqlType = (typeof SQL_TYPES)[number];

export const SQL_ROWS_MAX = 600;
export const SQL_RESULT_CHARS_MAX = 32_000;
const MARKS_MAX = 50;
const CELLS_MAX = 20;

/** A table or column name; names starting with pg_ are Postgres's own. */
const ident = z
	.string()
	.regex(/^[a-z_][a-z0-9_]{0,62}$/)
	.refine((name) => !name.startsWith("pg_"), {
		message: "pg_ names are reserved",
	});

/** A value of an expected row. */
const cell = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
export type Cell = string | number | boolean | null;
/** A value of a dataset row: a jsonb value may be any JSON. */
const dataCell = z.union([
	z.string().max(500),
	z.number(),
	z.boolean(),
	z.null(),
	z.record(z.string(), z.unknown()),
	z.array(z.unknown()),
]);

export const sqlDataset = z.strictObject({
	tables: z
		.array(
			z.strictObject({
				name: ident,
				columns: z
					.array(
						z.strictObject({
							name: ident,
							type: z.enum(SQL_TYPES),
							nullable: z.boolean().optional(),
						}),
					)
					.min(1)
					.max(10),
				primaryKey: z.array(ident).min(1).max(3).optional(),
				rows: z.array(z.array(dataCell).max(10)).max(200),
			}),
		)
		.min(1)
		.max(6),
	/** "Times are UTC." */
	note: line(200).optional(),
});
export type SqlDataset = z.infer<typeof sqlDataset>;

/** The fields a `sql` Check adds to the shared ones. */
export const sqlCheckFields = {
	kind: z.literal("sql"),
	/** A study_datasets row of kind "sql". */
	dataset: id,
	/** Shown in the editor at the start, e.g. "SELECT\nFROM incidents". */
	starter: code(4000).optional(),
	/** The reference query. */
	solution: code(4000),
	expected: z.strictObject({
		columns: z.array(ident).min(1).max(8),
		rows: z.array(z.array(cell).max(8)).min(1).max(50),
	}),
	/** True only when the prompt asks for an order. */
	ordered: z.boolean().optional(),
	/** Pairs rows for cell-level feedback. */
	key: z.array(ident).min(1).max(3).optional(),
	/** Absolute; on top of 1e-9 x max(1, |v|). */
	tolerance: z.number().min(0).max(1).optional(),
	pitfalls: z.array(pitfall(4000)).min(1).max(3),
};

// ---- dataset value checks --------------------------------------------------

const INT4 = 2_147_483_647;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = String.raw`(\d{2}):(\d{2})(?::(\d{2}))?`;
const TIMESTAMP = new RegExp(`^(\\d{4}-\\d{2}-\\d{2}) ${TIME}$`);
const TIMESTAMPTZ = new RegExp(
	`^(\\d{4}-\\d{2}-\\d{2}) ${TIME}(Z|[+-]\\d{2}:\\d{2})$`,
);

function realDate(text: string): boolean {
	const m = DATE.exec(text);
	if (!m) return false;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const date = new Date(Date.UTC(y, mo - 1, d));
	return (
		date.getUTCFullYear() === y &&
		date.getUTCMonth() === mo - 1 &&
		date.getUTCDate() === d
	);
}

/** Why `value` does not fit `type`, or null when it does. */
function valueProblem(type: SqlType, value: unknown): string | null {
	switch (type) {
		case "integer":
			return typeof value === "number" &&
				Number.isInteger(value) &&
				Math.abs(value) <= INT4
				? null
				: "an integer in the int4 range";
		case "bigint":
			return Number.isSafeInteger(value) ? null : "a safe integer";
		case "numeric":
		case "double precision":
			return typeof value === "number" && Number.isFinite(value)
				? null
				: "a finite number";
		case "text":
			return typeof value === "string" && value.length <= 500
				? null
				: "text of at most 500 characters";
		case "boolean":
			return typeof value === "boolean" ? null : "true or false";
		case "date":
			return typeof value === "string" && realDate(value)
				? null
				: "a date YYYY-MM-DD";
		case "timestamp":
		case "timestamptz": {
			const m = (type === "timestamp" ? TIMESTAMP : TIMESTAMPTZ).exec(
				String(value),
			);
			const good =
				typeof value === "string" &&
				m !== null &&
				realDate(m[1] as string) &&
				Number(m[2]) < 24 &&
				Number(m[3]) < 60 &&
				Number(m[4] ?? 0) < 60;
			return good
				? null
				: type === "timestamp"
					? "a timestamp YYYY-MM-DD HH:MM[:SS]"
					: "a timestamp YYYY-MM-DD HH:MM[:SS] with Z or +HH:MM";
		}
		case "interval":
			return typeof value === "string" && /^[0-9a-z :.-]{1,40}$/.test(value)
				? null
				: "an interval such as 1 day or 01:30:00";
		case "jsonb": {
			const text = JSON.stringify(value);
			return text !== undefined && text.length <= 2000
				? null
				: "JSON of at most 2000 characters";
		}
	}
}

/** The pure checks of a parsed sql dataset; paths start at `base`. */
export function sqlDatasetRules(
	data: SqlDataset,
	base = "/data",
): PageProblem[] {
	const problems: PageProblem[] = [];
	const tables = new Set<string>();
	let rows = 0;
	data.tables.forEach((table, t) => {
		const at = `${base}/tables/${t}`;
		if (tables.has(table.name))
			problems.push(
				problem(
					"duplicate_key",
					`${at}/name`,
					`two tables are named "${table.name}"`,
				),
			);
		tables.add(table.name);
		const names = new Set<string>();
		for (const [c, column] of table.columns.entries()) {
			if (names.has(column.name))
				problems.push(
					problem(
						"duplicate_key",
						`${at}/columns/${c}/name`,
						`table "${table.name}" has two columns named "${column.name}"`,
					),
				);
			names.add(column.name);
		}
		const keyIndexes = (table.primaryKey ?? []).map((name) =>
			table.columns.findIndex((c) => c.name === name),
		);
		table.primaryKey?.forEach((name, k) => {
			const column = table.columns[keyIndexes[k] as number];
			if (!column)
				problems.push(
					problem(
						"invalid_dataset",
						`${at}/primaryKey/${k}`,
						`"${name}" is not a column of "${table.name}"`,
					),
				);
			else if (column.nullable)
				problems.push(
					problem(
						"invalid_dataset",
						`${at}/primaryKey/${k}`,
						`primary key column "${name}" cannot be nullable`,
					),
				);
		});
		const keys = new Set<string>();
		rows += table.rows.length;
		table.rows.forEach((row, r) => {
			if (row.length !== table.columns.length) {
				problems.push(
					problem(
						"sql_row_length",
						`${at}/rows/${r}`,
						`row ${r} of "${table.name}" has ${row.length} values; the table has ${table.columns.length} columns`,
					),
				);
				return;
			}
			table.columns.forEach((column, c) => {
				const value = row[c];
				if (value === null) {
					if (!column.nullable)
						problems.push(
							problem(
								"sql_value_type",
								`${at}/rows/${r}/${c}`,
								`"${table.name}.${column.name}" is not nullable; row ${r} has null`,
							),
						);
					return;
				}
				const wanted = valueProblem(column.type, value);
				if (wanted)
					problems.push(
						problem(
							"sql_value_type",
							`${at}/rows/${r}/${c}`,
							`"${table.name}.${column.name}" is ${column.type}: expected ${wanted}`,
						),
					);
			});
			if (keyIndexes.length > 0 && keyIndexes.every((i) => i >= 0)) {
				const tuple = JSON.stringify(keyIndexes.map((i) => row[i]));
				if (keys.has(tuple))
					problems.push(
						problem(
							"duplicate_key",
							`${at}/rows/${r}`,
							`row ${r} of "${table.name}" repeats a primary key`,
						),
					);
				keys.add(tuple);
			}
		});
	});
	if (rows > SQL_ROWS_MAX)
		problems.push(
			problem(
				"dataset_too_large",
				base,
				`${rows} rows across the tables; at most ${SQL_ROWS_MAX}`,
			),
		);
	return problems;
}

// ---- the load plan ---------------------------------------------------------

export type SqlStatement = { text: string; params: (string | null)[] };

/** An identifier in double quotes (names are validated; quotes doubled anyway). */
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A value as the text Postgres reads for its column's type; null stays null. */
function paramOf(value: unknown, type: SqlType): string | null {
	if (value === null) return null;
	if (type === "jsonb") return JSON.stringify(value);
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean")
		return String(value);
	return JSON.stringify(value);
}

/**
 * The statements that build a dataset in an empty Postgres: schema `ex`,
 * each table, then one parameterised INSERT per row. Values travel only as
 * parameters in Postgres text form (a jsonb string is its JSON text, so a
 * JSON string is sent quoted); the only agent text in a statement is a
 * validated identifier, double-quoted.
 */
export function sqlLoadPlan(data: SqlDataset): SqlStatement[] {
	const plan: SqlStatement[] = [{ text: "CREATE SCHEMA ex", params: [] }];
	for (const table of data.tables) {
		const columns = table.columns.map(
			(c) => `${quote(c.name)} ${c.type}${c.nullable ? "" : " NOT NULL"}`,
		);
		if (table.primaryKey)
			columns.push(`PRIMARY KEY (${table.primaryKey.map(quote).join(", ")})`);
		plan.push({
			text: `CREATE TABLE ex.${quote(table.name)} (${columns.join(", ")})`,
			params: [],
		});
	}
	for (const table of data.tables) {
		const names = table.columns.map((c) => quote(c.name)).join(", ");
		const text = `INSERT INTO ex.${quote(table.name)} (${names}) VALUES (${table.columns.map((_, i) => `$${i + 1}`).join(", ")})`;
		for (const row of table.rows)
			plan.push({
				text,
				params: row.map((value, i) =>
					paramOf(value, (table.columns[i] as { type: SqlType }).type),
				),
			});
	}
	return plan;
}

// ---- results ---------------------------------------------------------------

/**
 * What the engine returns for a query: every value is Postgres text output
 * (`TimeZone=UTC`, `DateStyle=ISO`, `IntervalStyle=postgres`), `null` is SQL
 * NULL, and `oid` is the column's type.
 */
export type SqlRawResult = {
	columns: { name: string; oid: number }[];
	rows: (string | null)[][];
	truncated: boolean;
};

const OID = {
	bool: 16,
	int8: 20,
	int2: 21,
	int4: 23,
	json: 114,
	float4: 700,
	float8: 701,
	date: 1082,
	timestamp: 1114,
	timestamptz: 1184,
	numeric: 1700,
	jsonb: 3802,
} as const;
const NUMBER_OIDS: number[] = [
	OID.int2,
	OID.int4,
	OID.int8,
	OID.float4,
	OID.float8,
	OID.numeric,
];
const CELL_TEXT_MAX = 200;

function sortedJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		const entries = Object.entries(value as Record<string, unknown>).sort(
			([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
		);
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${sortedJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

function canonicalJson(text: string): string | null {
	try {
		return sortedJson(JSON.parse(text));
	} catch {
		return null;
	}
}

/** A number cell: a number when finite and exact, else the text. */
function canonicalNumber(text: string): number | string {
	const n = Number(text);
	if (!Number.isFinite(n)) return text;
	if (/^[+-]?\d+$/.test(text) && !Number.isSafeInteger(n)) return text;
	return n;
}

const TS =
	/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** `YYYY-MM-DDTHH:MM:SS[.f]`, seconds filled in and the fraction trimmed; Z after the UTC shift for a zoned one. */
function canonicalTimestamp(text: string): string | null {
	const m = TS.exec(text);
	if (!m) return null;
	const [, date, hh, mm, ss = "00", frac = "", zone] = m;
	const fraction = frac.replace(/0+$/, "").replace(/^\.$/, "");
	if (zone === undefined) return `${date}T${hh}:${mm}:${ss}${fraction}`;
	const offset =
		zone === "Z"
			? "Z"
			: `${zone.slice(0, 3)}:${zone.length > 3 ? zone.slice(-2) : "00"}`;
	const ms = Date.parse(`${date}T${hh}:${mm}:${ss}${offset}`);
	if (Number.isNaN(ms)) return null;
	return `${new Date(ms).toISOString().slice(0, 19)}${fraction}Z`;
}

/** A returned value in the form the comparison reads (see the design: "Canonical values"). */
export function canonicalCell(oid: number, text: string | null): Cell {
	if (text === null) return null;
	if (NUMBER_OIDS.includes(oid)) return canonicalNumber(text);
	switch (oid) {
		case OID.bool:
			return text === "t" ? true : text === "f" ? false : text;
		case OID.date:
			return text;
		case OID.timestamp:
		case OID.timestamptz:
			return canonicalTimestamp(text) ?? cut(text);
		case OID.json:
		case OID.jsonb:
			return canonicalJson(text) ?? cut(text);
		default:
			return cut(text);
	}
}

/**
 * A long text cut for the verdict, marked with "…" so a cut value never
 * equals an expected one (which is at most 200 characters).
 */
function cut(text: string): string {
	return text.length > CELL_TEXT_MAX
		? `${text.slice(0, CELL_TEXT_MAX - 1)}…`
		: text;
}

/**
 * An expected value in the same canonical form, read by the returned
 * column's type (`oid`): timestamps for timestamp columns, JSON for json
 * columns, anything else as is. Without a type (`oid` undefined) a string is
 * read by its look: a timestamp, or a JSON object or array.
 */
export function canonicalExpected(value: Cell, oid?: number): Cell {
	if (typeof value !== "string") return value;
	if (oid !== undefined) {
		if (oid === OID.timestamp || oid === OID.timestamptz)
			return canonicalTimestamp(value) ?? value;
		if (oid === OID.json || oid === OID.jsonb)
			return canonicalJson(value) ?? value;
		return value;
	}
	if (TS.test(value) && value.length > 10)
		return canonicalTimestamp(value) ?? value;
	if (/^[{[]/.test(value)) return canonicalJson(value) ?? value;
	return value;
}

// ---- comparing -------------------------------------------------------------

type Rows = { columns: string[]; rows: Cell[][] };
export type CompareOptions = {
	ordered?: boolean | undefined;
	key?: readonly string[] | undefined;
	tolerance?: number | undefined;
};
export type SqlMark = "ok" | "unexpected" | "differs";
export type RowComparison = {
	correct: boolean;
	columns: { ok: boolean; got: string[]; missing: string[]; extra: string[] };
	/** Returned column names used more than once. */
	duplicateColumns: string[];
	rowCount: { got: number; expected: number };
	marks: SqlMark[];
	cells: { row: number; column: string; expected: Cell }[];
	missing: number;
	orderWrong: boolean;
};

function sameCell(a: Cell, b: Cell, tolerance: number): boolean {
	if (typeof a === "number" && typeof b === "number")
		return (
			Math.abs(a - b) <=
			tolerance + 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
		);
	return a === b;
}

/**
 * `got` against `expected`, both already canonical. Columns are compared as
 * sets of names, rows as a multiset: exact matches pair first, then a
 * maximum bipartite matching pairs the rest within the tolerance, so a
 * tolerance never lets one row steal another's partner. `ordered` also
 * demands that each got row paired with the expected row at its position
 * (else `orderWrong`).
 */
export function compareRows(
	expected: Rows,
	got: Rows,
	options: CompareOptions = {},
): RowComparison {
	const tolerance = options.tolerance ?? 0;
	const seen = new Set<string>();
	const duplicateColumns = [
		...new Set(
			got.columns.filter((name) => {
				const again = seen.has(name);
				seen.add(name);
				return again;
			}),
		),
	];
	const gotSet = new Set(got.columns);
	const missingColumns = expected.columns.filter((name) => !gotSet.has(name));
	const extraColumns = [...gotSet].filter(
		(name) => !expected.columns.includes(name),
	);
	const columnsOk =
		missingColumns.length === 0 &&
		extraColumns.length === 0 &&
		duplicateColumns.length === 0;
	const result: RowComparison = {
		correct: false,
		columns: {
			ok: columnsOk,
			got: got.columns,
			missing: missingColumns,
			extra: extraColumns,
		},
		duplicateColumns,
		rowCount: { got: got.rows.length, expected: expected.rows.length },
		marks: [],
		cells: [],
		missing: 0,
		orderWrong: false,
	};
	if (!columnsOk) return result;
	const order = expected.columns.map((name) => got.columns.indexOf(name));
	const rows = got.rows.map((row) => order.map((i) => row[i] as Cell));
	const taken = new Array<number>(expected.rows.length).fill(-1);
	const matchedTo: number[] = new Array<number>(rows.length).fill(-1);
	const equal = (want: Cell[], row: Cell[], tol: number) =>
		want.length === row.length &&
		want.every((v, c) => sameCell(v, row[c] as Cell, tol));
	// Exact matches first.
	rows.forEach((row, i) => {
		const j = expected.rows.findIndex(
			(want, w) => taken[w] === -1 && equal(want, row, 0),
		);
		if (j >= 0) {
			matchedTo[i] = j;
			taken[j] = i;
		}
	});
	// Then a maximum matching (augmenting paths) within the tolerance.
	if (tolerance > 0) {
		// Under `ordered`, a row tries the expected row at its own position first.
		const candidates = (i: number) => {
			const all = expected.rows.map((_, w) => w);
			return options.ordered === true && i < all.length
				? [i, ...all.filter((w) => w !== i)]
				: all;
		};
		const augment = (i: number, visited: Set<number>): boolean => {
			for (const w of candidates(i)) {
				if (visited.has(w)) continue;
				if (!equal(expected.rows[w] as Cell[], rows[i] as Cell[], tolerance))
					continue;
				visited.add(w);
				const other = taken[w] as number;
				if (other === -1 || augment(other, visited)) {
					taken[w] = i;
					matchedTo[i] = w;
					return true;
				}
			}
			return false;
		};
		rows.forEach((_, i) => {
			if (matchedTo[i] === -1) augment(i, new Set());
		});
	}
	const keyIndexes = (options.key ?? []).map((name) =>
		expected.columns.indexOf(name),
	);
	const keyOf = (row: Cell[]) => JSON.stringify(keyIndexes.map((c) => row[c]));
	const marks: SqlMark[] = [];
	const cells: RowComparison["cells"] = [];
	rows.forEach((row, i) => {
		if (matchedTo[i] !== -1) {
			marks.push("ok");
			return;
		}
		const pair =
			keyIndexes.length > 0 && keyIndexes.every((c) => c >= 0)
				? expected.rows.findIndex(
						(want, w) => taken[w] === -1 && keyOf(want) === keyOf(row),
					)
				: -1;
		if (pair < 0) {
			marks.push("unexpected");
			return;
		}
		taken[pair] = i;
		marks.push("differs");
		const want = expected.rows[pair] as Cell[];
		expected.columns.forEach((column, c) => {
			if (
				!sameCell(want[c] as Cell, row[c] as Cell, tolerance) &&
				i < MARKS_MAX &&
				cells.length < CELLS_MAX
			)
				cells.push({ row: i, column, expected: want[c] as Cell });
		});
	});
	const missing = taken.filter((t) => t === -1).length;
	const unexpected = marks.some((m) => m !== "ok");
	const orderWrong =
		options.ordered === true &&
		!unexpected &&
		missing === 0 &&
		matchedTo.some((j, i) => j !== i);
	return {
		...result,
		correct: !unexpected && missing === 0 && !orderWrong,
		marks: marks.slice(0, MARKS_MAX),
		cells,
		missing,
		orderWrong,
	};
}

// ---- the verdict -----------------------------------------------------------

export type SqlVerdict = RowComparison & {
	kind: "sql";
	/** A pitfall's hint, when the user's rows equal that pitfall's rows. */
	hint: string | null;
	result: { columns: string[]; rows: Cell[][]; truncated: boolean };
};

function canonical(raw: SqlRawResult): Rows {
	return {
		columns: raw.columns.map((c) => c.name),
		rows: raw.rows.map((row) =>
			row.map((text, i) => canonicalCell(raw.columns[i]?.oid ?? 0, text)),
		),
	};
}

/**
 * Grades the engine's result of the user's query. `pitfalls` are the engine's
 * results of the check's pitfalls, in the check's order (leave them out, or
 * pass only as many as ran, when the answer is right).
 */
export function gradeSql(
	props: {
		expected: { columns: string[]; rows: Cell[][] };
		ordered?: boolean | undefined;
		key?: readonly string[] | undefined;
		tolerance?: number | undefined;
		pitfalls: readonly { hint: string }[];
	},
	raw: SqlRawResult,
	pitfalls: readonly (SqlRawResult | null)[] = [],
): SqlVerdict {
	const expected: Rows = {
		columns: props.expected.columns,
		rows: props.expected.rows.map((row) =>
			row.map((cell, c) =>
				canonicalExpected(
					cell,
					raw.columns.find((col) => col.name === props.expected.columns[c])
						?.oid,
				),
			),
		),
	};
	const got = canonical(raw);
	const options = {
		ordered: props.ordered,
		key: props.key,
		tolerance: props.tolerance,
	};
	const compared = compareRows(expected, got, options);
	// A result the engine cut is never right: the rows left out are unknown.
	const comparison = raw.truncated ? { ...compared, correct: false } : compared;
	let hint: string | null = null;
	if (!comparison.correct) {
		// A pitfall that did not run (null) gives no hint.
		const index = pitfalls.findIndex(
			(p) =>
				p !== null &&
				compareRows(canonical(p), got, { ordered: props.ordered }).correct,
		);
		hint = index >= 0 ? (props.pitfalls[index]?.hint ?? null) : null;
	}
	const verdict: SqlVerdict = {
		kind: "sql",
		...comparison,
		hint,
		result: { columns: got.columns, rows: got.rows, truncated: raw.truncated },
	};
	return capVerdict(verdict);
}

/** Drops result rows from the end until the verdict is at most 32,000 characters of JSON. */
function capVerdict(verdict: SqlVerdict): SqlVerdict {
	const fits = (rows: number) =>
		JSON.stringify({
			...verdict,
			result: { ...verdict.result, rows: verdict.result.rows.slice(0, rows) },
		}).length <= SQL_RESULT_CHARS_MAX;
	const all = verdict.result.rows.length;
	if (fits(all)) return verdict;
	let low = 0;
	let high = all;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (fits(mid)) low = mid;
		else high = mid - 1;
	}
	return {
		...verdict,
		result: {
			...verdict.result,
			rows: verdict.result.rows.slice(0, low),
			truncated: true,
		},
	};
}

// ---- the structure gate ----------------------------------------------------

const collapse = (query: string) =>
	query
		.replace(/\s*;+\s*$/, "")
		.replace(/\s+/g, " ")
		.trim();

/**
 * The pure rules of a `sql` check (the engine proves the rest at save time):
 * expected columns unique and every row as long as them, the key among them
 * and unique in the rows, no pitfall that repeats the solution or another.
 */
export function sqlCheckRules(
	at: string,
	props: {
		solution: string;
		expected: { columns: string[]; rows: Cell[][] };
		key?: readonly string[] | undefined;
		pitfalls: readonly { query: string }[];
	},
): PageProblem[] {
	const problems: PageProblem[] = [];
	const { columns, rows } = props.expected;
	const seen = new Set<string>();
	columns.forEach((name, i) => {
		if (seen.has(name))
			problems.push(
				problem(
					"duplicate_key",
					`${at}/expected/columns/${i}`,
					`the expected columns name "${name}" twice`,
				),
			);
		seen.add(name);
	});
	rows.forEach((row, i) => {
		if (row.length !== columns.length)
			problems.push(
				problem(
					"sql_expected_shape",
					`${at}/expected/rows/${i}`,
					`expected row ${i} has ${row.length} values; there are ${columns.length} columns`,
				),
			);
	});
	if (props.key) {
		const indexes = props.key.map((name) => columns.indexOf(name));
		const unknown = props.key.filter((_, k) => indexes[k] === -1);
		if (unknown.length > 0)
			problems.push(
				problem(
					"sql_key_not_unique",
					`${at}/key`,
					`the key column ${unknown.map((n) => `"${n}"`).join(", ")} is not an expected column`,
				),
			);
		else {
			const tuples = new Set<string>();
			rows.forEach((row, i) => {
				const tuple = JSON.stringify(indexes.map((c) => row[c]));
				if (tuples.has(tuple))
					problems.push(
						problem(
							"sql_key_not_unique",
							`${at}/expected/rows/${i}`,
							`expected row ${i} repeats the key ${tuple}`,
						),
					);
				tuples.add(tuple);
			});
		}
	}
	const solution = collapse(props.solution);
	const queries = new Set<string>([solution]);
	props.pitfalls.forEach((pit, i) => {
		const text = collapse(pit.query);
		if (queries.has(text))
			problems.push(
				problem(
					"pitfall_duplicate",
					`${at}/pitfalls/${i}/query`,
					`pitfall ${i} repeats ${text === solution ? "the solution" : "another pitfall"}`,
				),
			);
		queries.add(text);
	});
	return problems;
}
