// A drill's scenario data (ST4): `putDataset` upserts by name after
// `checkDataset`, all or nothing, and will not replace a dataset that a
// stored page's drill uses, so a drill never points at data whose series no
// longer match its panels. See "3. Data" in docs/designs/study-st4.md.
import {
	checkDataset,
	type DatasetKind,
	type PageProblem,
	problem,
	type SqlDataset,
	sqlLoadPlan,
} from "@exporter/blocks";
import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { type Engines, gateBudgetOf } from "./exercises.ts";
import { blockDatasets, blocksEachShaped } from "./page-document.ts";
import { StudyRefusal } from "./refusal.ts";
import {
	type StartedBy,
	studyDatasets,
	studyPages,
	studyTopics,
} from "./tables.ts";

export type DatasetRow = typeof studyDatasets.$inferSelect;
/** A dataset with the topic slugs whose current page's drills or exercise checks use it. */
export type DatasetWithUse = DatasetRow & { usedBy: string[] };

export type DatasetInput = {
	name: string;
	title: string;
	kind: DatasetKind;
	data: unknown;
};

/** Each dataset ID the current pages' drills and `sql` and `shell` checks use, with the topic slugs that use it. */
async function datasetUses(db: Db): Promise<Map<number, string[]>> {
	const pages = await db
		.select({ slug: studyTopics.slug, document: studyPages.document })
		.from(studyPages)
		.innerJoin(studyTopics, eq(studyTopics.id, studyPages.topicId))
		.orderBy(asc(studyTopics.slug));
	const uses = new Map<number, string[]>();
	for (const page of pages) {
		// A stored page that no longer passes its checks still protects the
		// datasets its blocks name: each drill or exercise check that has its
		// own shape counts, whatever is wrong with its sibling blocks.
		for (const id of blockDatasets(blocksEachShaped(page.document))) {
			const slugs = uses.get(id) ?? [];
			if (!slugs.includes(page.slug)) slugs.push(page.slug);
			uses.set(id, slugs);
		}
	}
	return uses;
}

export async function datasetsByIds(
	db: Db,
	ids: readonly number[],
): Promise<Map<number, DatasetRow>> {
	if (ids.length === 0) return new Map();
	const rows = await db
		.select()
		.from(studyDatasets)
		.where(inArray(studyDatasets.id, [...new Set(ids)]));
	return new Map(rows.map((row) => [row.id, row]));
}

/** These datasets with their uses, by ID. */
export async function datasetsWithUse(
	db: Db,
	ids: readonly number[],
): Promise<Map<number, DatasetWithUse>> {
	const rows = await datasetsByIds(db, ids);
	if (rows.size === 0) return new Map();
	const uses = await datasetUses(db);
	return new Map(
		[...rows].map(([id, row]) => [id, { ...row, usedBy: uses.get(id) ?? [] }]),
	);
}

export async function listDatasets(
	db: Db,
	query: { kind?: DatasetKind } = {},
): Promise<DatasetWithUse[]> {
	const rows = await db
		.select()
		.from(studyDatasets)
		.where(query.kind ? eq(studyDatasets.kind, query.kind) : undefined)
		.orderBy(asc(studyDatasets.id));
	const uses = await datasetUses(db);
	return rows.map((row) => ({ ...row, usedBy: uses.get(row.id) ?? [] }));
}

/**
 * Adds a dataset, or replaces the title and data of one by name when no
 * current page's drill uses it. The kind of a stored dataset never changes.
 * Refused as `dataset_refused` with every problem.
 */
export async function putDataset(
	db: Db,
	input: DatasetInput,
	options: { startedBy: StartedBy; now: Date; engines?: Engines },
): Promise<DatasetWithUse> {
	// Checked as the jsonb column will hold it, as pages are.
	const data: unknown = JSON.parse(JSON.stringify(input.data ?? null));
	const checked = checkDataset(input.kind, data);
	const problems: PageProblem[] = checked.ok ? [] : [...checked.problems];
	// A sql dataset must load into Postgres: tried in a fresh database before
	// the transaction and the lock, as a page's exercises are.
	if (checked.ok && input.kind === "sql") {
		const engine = options.engines?.sql;
		const message = engine
			? await engine.load(
					sqlLoadPlan(data as SqlDataset),
					gateBudgetOf(options.startedBy),
				)
			: null;
		if (!engine)
			problems.push(
				problem(
					"engine_unavailable",
					"/kind",
					"this server runs no SQL engine (SQL_EXERCISES is off), so a sql dataset cannot be checked",
				),
			);
		else if (message !== null)
			problems.push(
				problem(
					"sql_dataset_load_failed",
					"/data",
					`Postgres refused the dataset: ${message}`,
				),
			);
	}
	return db.transaction(async (tx) => {
		// The page lock (the order every study write takes): a page write
		// cannot start using this dataset between the check and the change.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('study_pages'))`,
		);
		const [existing] = await tx
			.select()
			.from(studyDatasets)
			.where(eq(studyDatasets.name, input.name))
			.for("update");
		const uses = await datasetUses(tx);
		if (existing) {
			if (existing.kind !== input.kind)
				problems.push(
					problem(
						"invalid_dataset",
						"/kind",
						`the dataset "${input.name}" is of kind ${existing.kind}; a dataset's kind never changes`,
					),
				);
			const usedBy = uses.get(existing.id) ?? [];
			if (usedBy.length > 0)
				problems.push(
					problem(
						"dataset_in_use",
						"/name",
						`the dataset "${input.name}" (ID ${existing.id}) is used by the pages of ${usedBy.map((s) => `"${s}"`).join(", ")}; put it under a new name and point the drill or check at it`,
					),
				);
		}
		if (problems.length > 0)
			throw new StudyRefusal("dataset_refused", problems);
		const [row] = existing
			? await tx
					.update(studyDatasets)
					.set({ title: input.title, data, updatedAt: options.now })
					.where(eq(studyDatasets.id, existing.id))
					.returning()
			: await tx
					.insert(studyDatasets)
					.values({
						name: input.name,
						title: input.title,
						kind: input.kind,
						data,
						createdBy: options.startedBy,
						createdAt: options.now,
						updatedAt: options.now,
					})
					.returning();
		const stored = row as DatasetRow;
		return { ...stored, usedBy: uses.get(stored.id) ?? [] };
	});
}
