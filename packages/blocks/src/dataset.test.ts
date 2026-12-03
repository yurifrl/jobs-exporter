import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
	checkDataset,
	DATASET_CHARS_MAX,
	DATASET_KINDS,
	datasetSchemas,
} from "./dataset.ts";
import {
	exampleDataset,
	exampleShellDataset,
	exampleSqlDataset,
} from "./rules.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const data = (): Json => structuredClone(exampleDataset);

function codes(input: unknown): string[] {
	const result = checkDataset("series", input);
	return result.ok ? [] : result.problems.map((p) => p.code);
}

describe("checkDataset", () => {
	test("exampleDataset passes and the input itself comes back", () => {
		const input = data();
		const result = checkDataset("series", input);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.data).toBe(input);
		expect(input.series).toHaveLength(3);
		expect(input.markers.length).toBeGreaterThan(0);
		expect(input.logs).toHaveLength(4);
	});

	test("invalid_dataset: an unknown field, NaN, a bad clock, an unknown kind", () => {
		const extra = data();
		extra.colour = "red";
		expect(codes(extra)).toEqual(["invalid_dataset"]);
		const nan = data();
		nan.series[0].values[3] = Number.NaN;
		expect(codes(nan)).toEqual(["invalid_dataset"]);
		const clock = data();
		clock.axis.start = "25:00";
		expect(codes(clock)).toEqual(["invalid_dataset"]);
		const kind = checkDataset("sql" as Json, data());
		expect(kind.ok).toBe(false);
		expect(codes(null)).toEqual(["invalid_dataset"]);
	});

	test("series_length_mismatch", () => {
		const d = data();
		d.series[1].values.pop();
		const result = checkDataset("series", d);
		expect(result.ok ? [] : result.problems).toEqual([
			{
				code: "series_length_mismatch",
				path: "/data/series/1/values",
				message:
					'series_length_mismatch: series "errors" has 59 values; the axis has 60 points',
			},
		]);
	});

	test("axis_past_midnight: 23:59 plus one step", () => {
		const d = data();
		d.axis = { start: "23:00", stepSeconds: 60, points: 60 };
		expect(codes(d)).toContain("marker_outside_axis");
		d.markers = [];
		expect(codes(d)).toEqual([]);
		d.axis.points = 61;
		for (const s of d.series) s.values.push(1);
		expect(codes(d)).toEqual(["axis_past_midnight"]);
	});

	test("marker_outside_axis: before the start or after the last point", () => {
		const before = data();
		before.markers[0].at = "13:29";
		expect(codes(before)).toEqual(["marker_outside_axis"]);
		const after = data();
		after.markers[0].at = "14:30";
		expect(codes(after)).toEqual(["marker_outside_axis"]);
		after.markers[0].at = "14:29";
		expect(codes(after)).toEqual([]);
	});

	test("duplicate_key: two series with one key", () => {
		const d = data();
		d.series[2].key = "p99";
		expect(codes(d)).toEqual(["duplicate_key"]);
	});

	test("dataset_too_large: over 64,000 characters of JSON", () => {
		const d = data();
		d.logs = Array.from({ length: 40 }, () => ({
			at: "13:30:00",
			level: "info",
			from: "x".repeat(64),
			text: "y".repeat(300),
		}));
		d.series = Array.from({ length: 8 }, (_, i) => ({
			key: `s${i}`,
			label: "l",
			unit: "u",
			values: Array.from({ length: 240 }, () => -1.2345678901234567e300),
		}));
		d.axis.points = 240;
		d.axis.stepSeconds = 10;
		d.markers = [];
		expect(JSON.stringify(d).length).toBeGreaterThan(DATASET_CHARS_MAX);
		expect(codes(d)).toEqual(["dataset_too_large"]);
	});

	test("collects every problem at once", () => {
		const d = data();
		d.series[2].key = "p99";
		d.series[0].values.pop();
		d.markers[0].at = "12:00";
		expect(codes(d).sort()).toEqual([
			"duplicate_key",
			"marker_outside_axis",
			"series_length_mismatch",
		]);
	});
});

describe("the kinds of dataset (ST5)", () => {
	test("datasetSchemas has one schema per kind, each a JSON Schema", () => {
		expect(DATASET_KINDS).toEqual(["series", "sql", "shell"]);
		expect(Object.keys(datasetSchemas)).toEqual([...DATASET_KINDS]);
		for (const kind of DATASET_KINDS)
			expect(z.toJSONSchema(datasetSchemas[kind]).type).toBe("object");
	});

	test("each kind checks its own data, and the data comes back typed per kind", () => {
		const sql = checkDataset("sql", exampleSqlDataset);
		const shell = checkDataset("shell", exampleShellDataset);
		expect(sql.ok && sql.data.tables[0]?.name).toBe("incidents");
		expect(shell.ok && shell.data.host).toBe("bastion");
		expect(checkDataset("sql", exampleDataset).ok).toBe(false);
		expect(checkDataset("shell", exampleSqlDataset).ok).toBe(false);
	});

	test("an unknown kind is invalid_dataset at /kind", () => {
		// @ts-expect-error not a kind
		const result = checkDataset("metrics", {});
		expect(!result.ok && result.problems[0]).toMatchObject({
			code: "invalid_dataset",
			path: "/kind",
		});
	});

	test("the size cap applies to every kind", () => {
		const big = structuredClone(exampleShellDataset);
		big.commands = Array.from({ length: 17 }, (_, i) => ({
			match: `c${i}`,
			output: "x".repeat(4_000),
		}));
		const result = checkDataset("shell", big);
		expect(!result.ok && result.problems.map((p) => p.code)).toContain(
			"dataset_too_large",
		);
		expect(JSON.stringify(big).length).toBeGreaterThan(DATASET_CHARS_MAX);
	});
});
