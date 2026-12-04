/**
 * Datasets (ST4, ST5). A drill's scenario data (ST4): a `series` dataset is a time axis on the
 * scenario's own clock, up to 8 series over it, markers and log lines. It is
 * stored once with `study.putDataset`, checked here, and a drill's panels
 * draw its series by key. The data is made up for the drill.
 */
import { z } from "zod";
import { clock, itemKey, line, type PageProblem, problem } from "./page.ts";
import type { RefusalCode } from "./rules.ts";
import { type ShellDataset, shellDataset, shellPatternRules } from "./shell.ts";
import { type SqlDataset, sqlDataset, sqlDatasetRules } from "./sql.ts";

/** The most characters of JSON a dataset's data takes (`STUDY_PATCH_VALUE_MAX` in the contract). */
export const DATASET_CHARS_MAX = 64_000;
/** The kinds of dataset: a drill's `series`, a `sql` check's tables, a `shell` check's terminal. */
export const DATASET_KINDS = ["series", "sql", "shell"] as const;
export type DatasetKind = (typeof DATASET_KINDS)[number];

const clockSec = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/);

export const seriesDataset = z.strictObject({
	axis: z.strictObject({
		start: clock,
		stepSeconds: z.number().int().min(10).max(3600),
		points: z.number().int().min(6).max(240),
	}),
	series: z
		.array(
			z.strictObject({
				key: itemKey,
				label: line(40),
				unit: line(12),
				values: z.array(z.number()).min(6).max(240),
			}),
		)
		.min(1)
		.max(8),
	/** "deploy 13:58". */
	markers: z
		.array(z.strictObject({ at: clock, label: line(32) }))
		.max(6)
		.optional(),
	logs: z
		.array(
			z.strictObject({
				at: clockSec,
				level: z.enum(["debug", "info", "warn", "error"]),
				from: line(64),
				text: line(300),
			}),
		)
		.max(40)
		.optional(),
});

export type SeriesDataset = z.infer<typeof seriesDataset>;

/** What each kind's checked data is. */
export type DatasetData = {
	series: SeriesDataset;
	sql: SqlDataset;
	shell: ShellDataset;
};
export type DatasetCheckResult<K extends DatasetKind = DatasetKind> =
	| { ok: true; data: DatasetData[K] }
	| { ok: false; problems: PageProblem[] };

/** Each kind's schema, for `study.catalog` to turn into JSON Schema. */
export const datasetSchemas = {
	series: seriesDataset,
	sql: sqlDataset,
	shell: shellDataset,
} as const satisfies Record<DatasetKind, z.ZodType>;

const DAY_SECONDS = 86_400;

/** Seconds since midnight of "HH:MM" or "HH:MM:SS". */
export function clockSeconds(text: string): number {
	const [h = 0, m = 0, s = 0] = text.split(":").map(Number);
	return h * 3600 + m * 60 + s;
}

function pointer(path: readonly PropertyKey[]): string {
	return `/data${path.length ? "/" : ""}${path.map(String).join("/")}`;
}

/** Checks a dataset's data; never throws. Paths start at `/data`. */
export function checkDataset<K extends DatasetKind>(
	kind: K,
	input: unknown,
): DatasetCheckResult<K> {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));
	let size = 0;
	try {
		size = JSON.stringify(input)?.length ?? 0;
	} catch {
		size = Number.POSITIVE_INFINITY;
	}
	if (size > DATASET_CHARS_MAX)
		add(
			"dataset_too_large",
			"/data",
			`the data is ${Number.isFinite(size) ? size : "too many"} characters of JSON; at most ${DATASET_CHARS_MAX}`,
		);
	const schema = (datasetSchemas as Record<string, z.ZodType>)[kind];
	if (!schema) {
		add("invalid_dataset", "/kind", `"${kind}" is not a dataset kind`);
		return { ok: false, problems };
	}
	const parsed = schema.safeParse(input);
	if (!parsed.success) {
		for (const issue of parsed.error.issues)
			add("invalid_dataset", pointer(issue.path), issue.message);
		return { ok: false, problems };
	}
	if (kind === "sql")
		problems.push(...sqlDatasetRules(parsed.data as SqlDataset));
	else if (kind === "shell")
		problems.push(...shellPatternRules(parsed.data as ShellDataset));
	else problems.push(...seriesRules(parsed.data as SeriesDataset));
	return problems.length === 0
		? { ok: true, data: input as DatasetData[K] }
		: { ok: false, problems };
}

/** The checks of a series dataset's values, axis and markers. */
function seriesRules(data: SeriesDataset): PageProblem[] {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));
	const { axis } = data;
	const start = clockSeconds(axis.start);
	const end = start + axis.stepSeconds * (axis.points - 1);
	if (end >= DAY_SECONDS)
		add(
			"axis_past_midnight",
			"/data/axis",
			`the axis runs from ${axis.start} for ${axis.points} points of ${axis.stepSeconds} s, past 23:59:59; the scenario's clock has no dates`,
		);
	const keys = new Set<string>();
	data.series.forEach((series, i) => {
		if (keys.has(series.key))
			add(
				"duplicate_key",
				`/data/series/${i}/key`,
				`two series have the key "${series.key}"`,
			);
		keys.add(series.key);
		if (series.values.length !== axis.points)
			add(
				"series_length_mismatch",
				`/data/series/${i}/values`,
				`series "${series.key}" has ${series.values.length} values; the axis has ${axis.points} points`,
			);
	});
	(data.markers ?? []).forEach((marker, i) => {
		const at = clockSeconds(marker.at);
		if (at < start || at > end)
			add(
				"marker_outside_axis",
				`/data/markers/${i}/at`,
				`the marker at ${marker.at} is outside the axis (${axis.start} to its last point)`,
			);
	});
	return problems;
}
