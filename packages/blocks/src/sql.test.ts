import { describe, expect, test } from "vitest";
import { gradeCheck, referenceAnswer } from "./answers.ts";
import { checkDataset } from "./dataset.ts";
import { checkPage } from "./page.ts";
import { examplePage, exampleSqlCheck, exampleSqlDataset } from "./rules.ts";
import {
	canonicalCell,
	canonicalExpected,
	compareRows,
	gradeSql,
	type SqlDataset,
	type SqlRawResult,
	sqlLoadPlan,
} from "./sql.ts";

const codes = (result: { ok: boolean; problems?: { code: string }[] }) =>
	result.ok ? [] : (result.problems ?? []).map((p) => p.code);

/** A one-table dataset with the given columns and rows. */
const table = (
	columns: SqlDataset["tables"][number]["columns"],
	rows: unknown[][],
	extra: Partial<SqlDataset["tables"][number]> = {},
): SqlDataset => ({
	tables: [{ name: "t", columns, rows: rows as never, ...extra }],
});

describe("sqlDataset value checks", () => {
	const ok = (type: string, value: unknown, nullable = false) =>
		codes(
			checkDataset(
				"sql",
				table([{ name: "c", type: type as never, nullable }], [[value]]),
			),
		);

	test("each type accepts its values and refuses the others", () => {
		const table: [string, unknown[], unknown[]][] = [
			["integer", [1, -5, 2_147_483_647], [1.5, 2_147_483_648, "1", true]],
			["bigint", [1, 9_007_199_254_740_991], [1.5, 9_007_199_254_740_992, "1"]],
			["numeric", [1.5, -2, 0], ["1.5", true]],
			["double precision", [0.1, 3], ["x"]],
			["text", ["hello", "x".repeat(500)], [1, true]],
			["boolean", [true, false], [1, "true"]],
			[
				"date",
				["2026-11-02"],
				["2026-13-02", "2026-02-30", "11/02/2026", "2026-11-02 10:04"],
			],
			[
				"timestamp",
				["2026-11-02 10:04", "2026-11-02 10:04:05"],
				[
					"2026-11-02",
					"2026-11-02 25:00",
					"2026-11-02T10:04",
					"2026-11-02 10:04Z",
				],
			],
			[
				"timestamptz",
				["2026-11-02 10:04Z", "2026-11-02 10:04:00+02:00"],
				["2026-11-02 10:04", "2026-11-02 10:04+2"],
			],
			[
				"interval",
				["01:30:00", "2 days", "1 day 02:00"],
				["", "1;drop", "x".repeat(41)],
			],
			["jsonb", [{ a: 2 }, [1, 2], "text", 5, true], []],
		];
		for (const [type, good, bad] of table) {
			for (const value of good)
				expect(ok(type, value), `${type} ${JSON.stringify(value)}`).toEqual([]);
			for (const value of bad)
				expect(ok(type, value), `${type} ${JSON.stringify(value)}`).toEqual([
					"sql_value_type",
				]);
		}
	});

	test("jsonb over 2,000 characters is refused", () => {
		expect(ok("jsonb", { a: "x".repeat(2_000) })).toEqual(["sql_value_type"]);
	});

	test("null only in a nullable column", () => {
		expect(ok("text", null)).toEqual(["sql_value_type"]);
		expect(ok("text", null, true)).toEqual([]);
	});

	test("sql_row_length: too short or too long", () => {
		const columns = [
			{ name: "a", type: "integer" },
			{ name: "b", type: "integer" },
		] as const;
		for (const row of [[1], [1, 2, 3]]) {
			expect(codes(checkDataset("sql", table([...columns], [row])))).toEqual([
				"sql_row_length",
			]);
		}
	});

	test("duplicate_key: two tables, two columns, a repeated primary key", () => {
		const two = {
			tables: [
				{ name: "t", columns: [{ name: "a", type: "integer" }], rows: [] },
				{ name: "t", columns: [{ name: "a", type: "integer" }], rows: [] },
			],
		};
		expect(codes(checkDataset("sql", two))).toEqual(["duplicate_key"]);
		expect(
			codes(
				checkDataset(
					"sql",
					table(
						[
							{ name: "a", type: "integer" },
							{ name: "a", type: "text" },
						],
						[],
					),
				),
			),
		).toEqual(["duplicate_key"]);
		expect(
			codes(
				checkDataset(
					"sql",
					table([{ name: "a", type: "integer" }], [[1], [1]], {
						primaryKey: ["a"],
					}),
				),
			),
		).toEqual(["duplicate_key"]);
	});

	test("a primary key must name non-nullable columns of the table", () => {
		expect(
			codes(
				checkDataset(
					"sql",
					table([{ name: "a", type: "integer" }], [], { primaryKey: ["b"] }),
				),
			),
		).toEqual(["invalid_dataset"]);
		expect(
			codes(
				checkDataset(
					"sql",
					table([{ name: "a", type: "integer", nullable: true }], [], {
						primaryKey: ["a"],
					}),
				),
			),
		).toEqual(["invalid_dataset"]);
	});

	test("names: lower-case identifiers, not pg_", () => {
		for (const name of ["Bad", "1a", "a-b", "pg_x", "a b"]) {
			expect(
				codes(checkDataset("sql", table([{ name, type: "integer" }], []))),
				name,
			).toEqual(["invalid_dataset"]);
		}
	});

	test("600 rows pass, 601 are too large", () => {
		const rows = (n: number) => Array.from({ length: n }, (_, i) => [i]);
		const many = (n: number) => ({
			tables: [0, 1, 2].map((t) => ({
				name: `t${t}`,
				columns: [{ name: "a", type: "integer" }],
				rows: rows(n / 3),
			})),
		});
		expect(checkDataset("sql", many(600)).ok).toBe(true);
		const over = {
			tables: [
				...many(600).tables,
				{
					name: "extra",
					columns: [{ name: "a", type: "integer" }],
					rows: rows(1),
				},
			],
		};
		expect(codes(checkDataset("sql", over))).toEqual(["dataset_too_large"]);
	});

	test("the example dataset passes", () => {
		expect(checkDataset("sql", exampleSqlDataset).ok).toBe(true);
	});
});

describe("sqlLoadPlan", () => {
	test("creates schema ex, then tables, then one INSERT per row", () => {
		const plan = sqlLoadPlan(exampleSqlDataset);
		expect(plan).toHaveLength(1 + 1 + 6);
		expect(plan[0]).toEqual({ text: "CREATE SCHEMA ex", params: [] });
		expect(plan[1]?.text).toBe(
			'CREATE TABLE ex."incidents" ("id" integer NOT NULL, "service" text NOT NULL, "sev" integer NOT NULL, "opened_at" timestamp NOT NULL, "resolved_at" timestamp, PRIMARY KEY ("id"))',
		);
		expect(plan[2]).toEqual({
			text: 'INSERT INTO ex."incidents" ("id", "service", "sev", "opened_at", "resolved_at") VALUES ($1, $2, $3, $4, $5)',
			params: ["1", "checkout", "1", "2026-11-02 10:04", "2026-11-02 11:16"],
		});
	});

	test("every param is text: numbers, booleans, jsonb and null", () => {
		const data = table(
			[
				{ name: "n", type: "double precision" },
				{ name: "b", type: "boolean" },
				{ name: "j", type: "jsonb" },
				{ name: "s", type: "jsonb" },
				{ name: "x", type: "text", nullable: true },
			],
			[[0.1, false, { a: [1, 2] }, "it's", null]],
		);
		const insert = sqlLoadPlan(data)[2];
		expect(insert?.params).toEqual([
			"0.1",
			"false",
			'{"a":[1,2]}',
			'"it\'s"',
			null,
		]);
		for (const p of insert?.params ?? [])
			expect(p === null || typeof p === "string").toBe(true);
	});

	test("no value reaches a statement's text; identifiers are quoted", () => {
		const data = table(
			[{ name: "c", type: "text" }],
			[["'; DROP TABLE t; --"]],
		);
		const plan = sqlLoadPlan(data);
		for (const s of plan) expect(s.text).not.toContain("DROP");
		expect(plan[1]?.text).toBe('CREATE TABLE ex."t" ("c" text NOT NULL)');
	});
});

describe("canonicalCell", () => {
	test("numbers", () => {
		expect(canonicalCell(23, "1")).toBe(1);
		expect(canonicalCell(21, "-7")).toBe(-7);
		expect(canonicalCell(20, "2")).toBe(2);
		expect(canonicalCell(1700, "1.5")).toBe(1.5);
		expect(canonicalCell(1700, "1.50")).toBe(1.5);
		expect(canonicalCell(700, "0.1")).toBe(0.1);
		expect(canonicalCell(701, "0.1")).toBe(0.1);
		expect(canonicalCell(701, "NaN")).toBe("NaN");
		expect(canonicalCell(701, "Infinity")).toBe("Infinity");
		expect(canonicalCell(20, "9007199254740993")).toBe("9007199254740993");
	});

	test("bool, date and null", () => {
		expect(canonicalCell(16, "t")).toBe(true);
		expect(canonicalCell(16, "f")).toBe(false);
		expect(canonicalCell(1082, "2026-11-02")).toBe("2026-11-02");
		expect(canonicalCell(23, null)).toBeNull();
	});

	test("timestamps", () => {
		expect(canonicalCell(1114, "2026-11-02 10:04:00")).toBe(
			"2026-11-02T10:04:00",
		);
		expect(canonicalCell(1114, "2026-11-02 10:04:00.500000")).toBe(
			"2026-11-02T10:04:00.5",
		);
		expect(canonicalCell(1184, "2026-11-02 08:04:00+00")).toBe(
			"2026-11-02T08:04:00Z",
		);
		expect(canonicalCell(1184, "2026-11-02 10:04:00+02")).toBe(
			"2026-11-02T08:04:00Z",
		);
		expect(canonicalCell(1184, "2026-11-02 10:04:00+05:30")).toBe(
			"2026-11-02T04:34:00Z",
		);
	});

	test("interval, jsonb, json, arrays and other text", () => {
		expect(canonicalCell(1186, "01:30:00")).toBe("01:30:00");
		expect(canonicalCell(3802, '{"b": 1, "a": 2}')).toBe('{"a":2,"b":1}');
		expect(canonicalCell(3802, '{"a": [{"y": 1, "x": 2}]}')).toBe(
			'{"a":[{"x":2,"y":1}]}',
		);
		expect(canonicalCell(114, '{"b":1,"a":2}')).toBe('{"a":2,"b":1}');
		expect(canonicalCell(1007, "{1,2}")).toBe("{1,2}");
		expect(canonicalCell(25, "x".repeat(300))).toHaveLength(200);
		expect(canonicalCell(25, "hello")).toBe("hello");
	});

	test("expected values are canonicalised the same way", () => {
		expect(canonicalExpected("2026-11-02 10:04:00+00")).toBe(
			"2026-11-02T10:04:00Z",
		);
		expect(canonicalExpected("2026-11-02 10:04")).toBe("2026-11-02T10:04:00");
		expect(canonicalExpected('{"b": 1, "a": 2}')).toBe('{"a":2,"b":1}');
		expect(canonicalExpected("{1,2}")).toBe("{1,2}");
		expect(canonicalExpected("2026-11-02")).toBe("2026-11-02");
		expect(canonicalExpected(5)).toBe(5);
		expect(canonicalExpected(null)).toBeNull();
	});
});

describe("compareRows", () => {
	const expected = {
		columns: ["service", "n"],
		rows: [
			["checkout", 2],
			["payments", 2],
			["search", 1],
		],
	};
	const same = (
		rows: (string | number | boolean | null)[][],
		options = {},
		columns = expected.columns,
	) => compareRows(expected, { columns, rows }, options);

	test("unordered: any order is right", () => {
		const result = same([
			["search", 1],
			["checkout", 2],
			["payments", 2],
		]);
		expect(result).toMatchObject({
			correct: true,
			missing: 0,
			orderWrong: false,
		});
		expect(result.marks).toEqual(["ok", "ok", "ok"]);
	});

	test("ordered: the same rows in another order are orderWrong", () => {
		const rows = [
			["search", 1],
			["checkout", 2],
			["payments", 2],
		];
		expect(same(rows, { ordered: true })).toMatchObject({
			correct: false,
			orderWrong: true,
		});
		expect(same(expected.rows, { ordered: true })).toMatchObject({
			correct: true,
			orderWrong: false,
		});
	});

	test("duplicates count as a multiset", () => {
		const dupes = { columns: ["a"], rows: [[1], [1], [2]] };
		expect(
			compareRows(dupes, { columns: ["a"], rows: [[1], [2], [1]] }).correct,
		).toBe(true);
		const fewer = compareRows(dupes, { columns: ["a"], rows: [[1], [2]] });
		expect(fewer).toMatchObject({ correct: false, missing: 1 });
		const more = compareRows(dupes, {
			columns: ["a"],
			rows: [[1], [1], [1], [2]],
		});
		expect(more.marks).toEqual(["ok", "ok", "unexpected", "ok"]);
		expect(more.correct).toBe(false);
	});

	test("NULL equals only NULL; a string never equals a number", () => {
		const a = { columns: ["a"], rows: [[null]] };
		expect(compareRows(a, { columns: ["a"], rows: [[null]] }).correct).toBe(
			true,
		);
		expect(compareRows(a, { columns: ["a"], rows: [[0]] }).correct).toBe(false);
		expect(compareRows(a, { columns: ["a"], rows: [[""]] }).correct).toBe(
			false,
		);
		const n = { columns: ["a"], rows: [[1]] };
		expect(compareRows(n, { columns: ["a"], rows: [["1"]] }).correct).toBe(
			false,
		);
		expect(
			compareRows(
				{ columns: ["a"], rows: [["1"]] },
				{ columns: ["a"], rows: [[1]] },
			).correct,
		).toBe(false);
		expect(
			compareRows(
				{ columns: ["a"], rows: [[true]] },
				{ columns: ["a"], rows: [[1]] },
			).correct,
		).toBe(false);
	});

	test("tolerance: absolute, on top of the tiny relative slack", () => {
		const a = { columns: ["a"], rows: [[0.3]] };
		const got = { columns: ["a"], rows: [[0.1 + 0.2]] };
		expect(compareRows(a, got).correct).toBe(true);
		expect(compareRows(a, { columns: ["a"], rows: [[0.31]] }).correct).toBe(
			false,
		);
		expect(compareRows(a, { columns: ["a"], rows: [[0.31]] }).correct).toBe(
			false,
		);
		expect(
			compareRows(a, { columns: ["a"], rows: [[0.31]] }, { tolerance: 0.02 })
				.correct,
		).toBe(true);
		expect(
			compareRows(a, { columns: ["a"], rows: [[0.35]] }, { tolerance: 0.02 })
				.correct,
		).toBe(false);
	});

	test("columns: any order, reordered to compare; missing and extra named", () => {
		const reordered = same(
			[
				[2, "checkout"],
				[2, "payments"],
				[1, "search"],
			],
			{},
			["n", "service"],
		);
		expect(reordered.correct).toBe(true);
		const wrong = same(
			[
				["checkout", 2, 72],
				["payments", 2, 162],
				["search", 1, 48],
			],
			{},
			["service", "n", "longest_min"],
		);
		expect(wrong).toMatchObject({
			correct: false,
			columns: { ok: false, missing: [], extra: ["longest_min"] },
			marks: [],
		});
		const missing = same([["checkout"]], {}, ["service"]);
		expect(missing.columns).toMatchObject({
			ok: false,
			missing: ["n"],
			extra: [],
		});
	});

	test("duplicate column names fail and are listed", () => {
		const result = compareRows(
			{ columns: ["count"], rows: [[3]] },
			{ columns: ["count", "count"], rows: [[3, 3]] },
		);
		expect(result).toMatchObject({
			correct: false,
			duplicateColumns: ["count"],
		});
		expect(result.columns.ok).toBe(false);
	});

	test("key pairing: a wrong cell becomes differs with the expected value", () => {
		const result = same(
			[
				["checkout", 2],
				["payments", 3],
				["search", 1],
			],
			{ key: ["service"] },
		);
		expect(result).toMatchObject({
			correct: false,
			marks: ["ok", "differs", "ok"],
			missing: 0,
			cells: [{ row: 1, column: "n", expected: 2 }],
		});
	});

	test("without a key, unpaired rows are unexpected and the missing ones only counted", () => {
		const result = same([
			["checkout", 2],
			["payments", 3],
		]);
		expect(result).toMatchObject({
			marks: ["ok", "unexpected"],
			missing: 2,
			cells: [],
			correct: false,
		});
		expect(result.rowCount).toEqual({ got: 2, expected: 3 });
	});

	test("cells give away only rows paired by the key: an unpaired row has none", () => {
		const result = same([["elsewhere", 2], ...expected.rows.slice(1)], {
			key: ["service"],
		});
		expect(result.marks).toEqual(["unexpected", "ok", "ok"]);
		expect(result.cells).toEqual([]);
		expect(result.missing).toBe(1);
	});

	test("cells are capped at 20 and marks at 50", () => {
		const many = {
			columns: ["id", "v"],
			rows: Array.from({ length: 60 }, (_, i): [number, number] => [i, i]),
		};
		const wrong = {
			columns: ["id", "v"],
			rows: many.rows.map(([id, v]) => [id as number, (v as number) + 1]),
		};
		const result = compareRows(many, wrong, { key: ["id"] });
		expect(result.marks).toHaveLength(50);
		expect(result.cells).toHaveLength(20);
		expect(result.missing).toBe(0);
	});
});

describe("gradeSql", () => {
	const props = exampleSqlCheck;
	const raw = (
		rows: (string | null)[][],
		extra: Partial<SqlRawResult> = {},
	): SqlRawResult => ({
		columns: [
			{ name: "service", oid: 25 },
			{ name: "n", oid: 20 },
		],
		rows,
		truncated: false,
		...extra,
	});
	const right = raw([
		["checkout", "2"],
		["payments", "2"],
		["search", "1"],
	]);
	const noWhere = raw([
		["checkout", "2"],
		["payments", "3"],
		["search", "1"],
	]);

	test("a result the engine cut is never correct, even when its rows match", () => {
		const cut = { ...right, truncated: true };
		expect(gradeSql(props, cut).correct).toBe(false);
	});

	test("a pitfall that did not run (null) gives no hint, even to an empty result", () => {
		const empty: SqlRawResult = { columns: [], rows: [], truncated: false };
		expect(gradeSql(props, empty, [null]).hint).toBeNull();
	});

	test("a text longer than 200 characters never equals a 200-character expected value", () => {
		const long = "x".repeat(200);
		const check = {
			...props,
			expected: { columns: ["service", "n"], rows: [[long, 1]] },
			key: undefined,
		};
		expect(gradeSql(check, raw([[long, "1"]])).correct).toBe(true);
		expect(gradeSql(check, raw([[`${long}y`, "1"]])).correct).toBe(false);
	});

	test("the mock's query with WHERE is correct", () => {
		const verdict = gradeSql(props, right, [noWhere]);
		expect(verdict).toMatchObject({ kind: "sql", correct: true, hint: null });
		expect(verdict.result.rows).toEqual(props.expected.rows);
	});

	test("without WHERE it is wrong: n differs for payments, with the pitfall's hint", () => {
		const verdict = gradeSql(props, noWhere, [noWhere]);
		expect(verdict).toMatchObject({
			correct: false,
			marks: ["ok", "differs", "ok"],
			cells: [{ row: 1, column: "n", expected: 2 }],
			hint: props.pitfalls[0]?.hint,
		});
		expect(verdict.columns.ok).toBe(true);
	});

	test("a wrong answer that matches no pitfall has no hint", () => {
		const other = raw([["checkout", "9"]]);
		expect(gradeSql(props, other, [noWhere]).hint).toBeNull();
	});

	test("the hint comes from the first pitfall that equals the user's rows", () => {
		const two = { ...props, pitfalls: [{ hint: "first" }, { hint: "second" }] };
		const other = raw([["x", "1"]]);
		expect(gradeSql(two, noWhere, [other, noWhere]).hint).toBe("second");
		expect(gradeSql(two, noWhere, [noWhere, noWhere]).hint).toBe("first");
	});

	test("expected values written in another form are canonicalised", () => {
		const timeProps = {
			expected: { columns: ["at"], rows: [["2026-11-02 10:04:00+00"]] },
			pitfalls: [{ hint: "x" }],
		};
		const result: SqlRawResult = {
			columns: [{ name: "at", oid: 1184 }],
			rows: [["2026-11-02 10:04:00+00"]],
			truncated: false,
		};
		expect(gradeSql(timeProps, result).correct).toBe(true);
		const zoned = {
			...timeProps,
			expected: { columns: ["at"], rows: [["2026-11-02T10:04:00Z"]] },
		};
		expect(gradeSql(zoned, result).correct).toBe(true);
	});

	test("a text column is not read by how its value looks", () => {
		const text = (value: string, expectedValue: string) =>
			gradeSql(
				{
					expected: { columns: ["v"], rows: [[expectedValue]] },
					pitfalls: [],
				},
				{
					columns: [{ name: "v", oid: 25 }],
					rows: [[value]],
					truncated: false,
				},
			).correct;
		expect(text("2024-01-01 10:00", "2024-01-01 10:00")).toBe(true);
		expect(text('{"a": 1}', '{"a": 1}')).toBe(true);
		expect(text('{"a":1}', '{"a": 1}')).toBe(false);
	});

	test("row pairing under tolerance is a matching, not greedy", () => {
		const numeric = (rows: number[][]) => ({
			columns: [{ name: "n", oid: 1700 }],
			rows: rows.map((r) => r.map(String)),
			truncated: false,
		});
		expect(
			gradeSql(
				{
					expected: { columns: ["n"], rows: [[1.0], [2.0]] },
					tolerance: 0.6,
					pitfalls: [],
				},
				numeric([[1.5], [1.0]]),
			).correct,
		).toBe(true);
		const ordered = gradeSql(
			{
				expected: { columns: ["n"], rows: [[1.0], [1.4]] },
				tolerance: 0.5,
				ordered: true,
				pitfalls: [],
			},
			numeric([[1.4], [1.0]]),
		);
		expect(ordered.correct).toBe(false);
		expect(ordered.orderWrong).toBe(true);
		// Each row within the tolerance of the expected row at its position.
		expect(
			gradeSql(
				{
					expected: { columns: ["n"], rows: [[1.0], [1.4]] },
					tolerance: 0.5,
					ordered: true,
					pitfalls: [],
				},
				numeric([[1.3], [1.1]]),
			).correct,
		).toBe(true);
	});

	test("duplicate returned column names are in the verdict", () => {
		const dup: SqlRawResult = {
			columns: [
				{ name: "count", oid: 20 },
				{ name: "count", oid: 20 },
			],
			rows: [["3", "3"]],
			truncated: false,
		};
		const verdict = gradeSql(
			{
				expected: { columns: ["count"], rows: [[3]] },
				pitfalls: [{ hint: "h" }],
			},
			dup,
		);
		expect(verdict).toMatchObject({
			correct: false,
			duplicateColumns: ["count"],
		});
	});

	test("the verdict is at most 32,000 characters: result rows are dropped from the end", () => {
		const big: SqlRawResult = {
			columns: [
				{ name: "service", oid: 25 },
				{ name: "n", oid: 20 },
			],
			rows: Array.from({ length: 1_000 }, (_, i) => [
				`${"x".repeat(100)}${i}`,
				String(i),
			]),
			truncated: false,
		};
		const verdict = gradeSql(props, big);
		const size = JSON.stringify(verdict).length;
		expect(size).toBeLessThanOrEqual(32_000);
		expect(verdict.result.truncated).toBe(true);
		expect(verdict.result.rows.length).toBeGreaterThan(100);
		expect(verdict.result.rows.length).toBeLessThan(1_000);
		expect(verdict.rowCount.got).toBe(1_000);
		expect(verdict.marks).toHaveLength(50);
		// rows kept are the first ones, in order
		expect(verdict.result.rows[0]?.[1]).toBe(0);
	});

	test("a small verdict is not truncated; the engine's own truncation is kept", () => {
		expect(gradeSql(props, right).result.truncated).toBe(false);
		expect(
			gradeSql(props, raw(right.rows, { truncated: true })).result.truncated,
		).toBe(true);
	});

	test("gradeCheck needs the server for a sql check", () => {
		expect(gradeCheck(props, { kind: "sql", query: "select 1" })).toEqual({
			invalid: "needs_server",
		});
		expect(referenceAnswer(props)).toEqual({
			kind: "sql",
			query: props.solution,
		});
	});
});

describe("checkPage with a sql check", () => {
	function page(patch: Record<string, unknown> = {}, count = 1) {
		const doc = structuredClone(examplePage) as unknown as {
			elements: Record<string, unknown>;
		};
		for (let i = 0; i < count; i++) {
			(doc.elements.page as { children: string[] }).children.push(`sql-${i}`);
			doc.elements[`sql-${i}`] = {
				type: "Check",
				props: {
					...structuredClone(exampleSqlCheck),
					topic: "k8s-networking",
					why: { kind: "weakness", ref: "topic:k8s-networking/mastery" },
					...patch,
				},
			};
		}
		return doc;
	}
	const pageCodes = (doc: unknown) => {
		const result = checkPage(doc);
		return result.ok ? [] : result.problems.map((p) => p.code);
	};

	test("the example check passes the structure gate (the engine proves the rest)", () => {
		expect(pageCodes(page())).toEqual([]);
	});

	test("sql_expected_shape: a row shorter than the columns", () => {
		const bad = { columns: ["service", "n"], rows: [["checkout"]] };
		expect(pageCodes(page({ expected: bad }))).toEqual(["sql_expected_shape"]);
	});

	test("sql_key_not_unique: a key outside the columns, or repeated in the rows", () => {
		expect(pageCodes(page({ key: ["nope"] }))).toEqual(["sql_key_not_unique"]);
		expect(pageCodes(page({ key: ["n"] }))).toEqual(["sql_key_not_unique"]);
	});

	test("pitfall_duplicate: a pitfall that repeats the solution, or another, whitespace aside", () => {
		const same = [
			{ query: "select service, count(*) as n from incidents ;", hint: "h" },
		];
		const solution = "select service,\n  count(*) as n   from incidents";
		expect(pageCodes(page({ solution, pitfalls: same }))).toEqual([
			"pitfall_duplicate",
		]);
		expect(
			pageCodes(
				page({
					pitfalls: [
						{ query: "SELECT 1", hint: "h" },
						{ query: "SELECT  1;", hint: "h" },
					],
				}),
			),
		).toEqual(["pitfall_duplicate"]);
	});

	test("duplicate_key: an expected column named twice", () => {
		const bad = { columns: ["n", "n"], rows: [[1, 2]] };
		expect(pageCodes(page({ expected: bad, key: undefined }))).toEqual([
			"duplicate_key",
		]);
	});

	test("too_many_engine_checks: 6 are fine, 7 are refused", () => {
		expect(pageCodes(page({}, 6))).toEqual([]);
		expect(pageCodes(page({}, 7))).toEqual(["too_many_engine_checks"]);
	});

	test("a sql check needs 1 to 3 pitfalls", () => {
		expect(pageCodes(page({ pitfalls: [] }))).toEqual(["invalid_block"]);
	});
});
