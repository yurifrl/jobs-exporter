// Probes (ST6): questions an interviewer may ask about one of the user's own CV
// lines, with what a strong answer covers. Tied to CV items (through the
// `CvLibrary` port), not to topics, and outside pages. A probe whose CV line
// changed since it was written is stale: left out of sessions and listed for
// the skill to rewrite. See "6. Questions from the CV" in
// docs/designs/study-st6.md.
import { type PageProblem, problem } from "@exporter/blocks";
import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	isNull,
	lt,
	sql,
} from "drizzle-orm";
import { dayBounds } from "./day.ts";
import type { Db } from "./db.ts";
import { type CvLibrary, type CvLine, lineText, textKey } from "./ports.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import { AI_CALLERS, type StartedBy, studyProbes } from "./tables.ts";

/** The CV item kinds a probe may ask about. */
export const PROBE_KINDS = [
	"bullet",
	"experience",
	"project",
	"highlight",
	"summary",
] as const;
/** At most this many live probes per CV item. */
export const PROBES_PER_ITEM = 5;
/** AI callers may add this many probes a day, together. */
export const PROBE_CAP = 15;

export type ProbeRow = typeof studyProbes.$inferSelect;

/** A probe with its CV line as it is now (null when the item is gone). */
export type Probe = ProbeRow & {
	item: CvLine | null;
	/** The CV line's title and text differ from when it was written. */
	stale: boolean;
};

export type ProbeInput = {
	cvItemId: number;
	question: string;
	points: string[];
};

/** Joins probes to their CV lines and marks the stale ones. */
export function withItems(
	rows: readonly ProbeRow[],
	lines: ReadonlyMap<number, CvLine>,
): Probe[] {
	return rows.map((row) => {
		const item = lines.get(row.cvItemId) ?? null;
		return { ...row, item, stale: !item || lineText(item) !== row.itemText };
	});
}

/** Live probes (all, or of these items), with their CV lines. */
export async function liveProbes(
	db: Db,
	cv: CvLibrary,
	cvItemIds?: readonly number[],
): Promise<Probe[]> {
	if (cvItemIds?.length === 0) return [];
	const rows = await db
		.select()
		.from(studyProbes)
		.where(
			and(
				isNull(studyProbes.retiredAt),
				cvItemIds ? inArray(studyProbes.cvItemId, [...cvItemIds]) : undefined,
			),
		)
		.orderBy(asc(studyProbes.id));
	const ids = [...new Set(rows.map((r) => r.cvItemId))];
	const lines = new Map(
		(ids.length ? await cv.items(ids) : []).map((l) => [l.id, l]),
	);
	return withItems(rows, lines);
}

/** Live probes, optionally of one item and only the stale (`yes`) or fresh (`no`) ones. */
export async function listProbes(
	db: Db,
	cv: CvLibrary,
	query: { cvItemId?: number; stale: "yes" | "no" | "all" },
): Promise<Probe[]> {
	const probes = await liveProbes(
		db,
		cv,
		query.cvItemId === undefined ? undefined : [query.cvItemId],
	);
	return probes.filter(
		(p) => query.stale === "all" || p.stale === (query.stale === "yes"),
	);
}

/**
 * Adds probes, all or nothing (`probes_refused`): the item exists, is theirs,
 * of a kind a probe asks about, picked by a CV, would hold at most 5 live
 * probes, the question is new for it, and an AI caller is within its cap.
 */
export async function addProbes(
	db: Db,
	cv: CvLibrary,
	probes: readonly ProbeInput[],
	options: { startedBy: StartedBy; now: Date; timeZone: string },
): Promise<Probe[]> {
	const ids = [...new Set(probes.map((p) => p.cvItemId))];
	const lines = new Map((await cv.items(ids)).map((l) => [l.id, l]));
	const rows = await db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('study_probes'))`,
		);
		const live = await tx
			.select({
				cvItemId: studyProbes.cvItemId,
				question: studyProbes.question,
			})
			.from(studyProbes)
			.where(
				and(isNull(studyProbes.retiredAt), inArray(studyProbes.cvItemId, ids)),
			);
		const perItem = new Map<number, number>();
		const taken = new Set<string>();
		for (const p of live) {
			perItem.set(p.cvItemId, (perItem.get(p.cvItemId) ?? 0) + 1);
			taken.add(`${p.cvItemId}:${textKey(p.question)}`);
		}
		const problems: PageProblem[] = [];
		probes.forEach((probe, i) => {
			const at = `/probes/${i}`;
			const line = lines.get(probe.cvItemId);
			if (!line) {
				problems.push(
					problem(
						"cv_item_unknown",
						`${at}/cvItemId`,
						`no CV item with ID ${probe.cvItemId}`,
					),
				);
				return;
			}
			if (!(PROBE_KINDS as readonly string[]).includes(line.kind))
				problems.push(
					problem(
						"cv_item_kind",
						`${at}/cvItemId`,
						`CV item ${line.slug} is a ${line.kind}; a probe asks about a ${PROBE_KINDS.join(", ")}`,
					),
				);
			if (line.contentBy !== "user")
				problems.push(
					problem(
						"cv_item_not_yours",
						`${at}/cvItemId`,
						`CV item ${line.slug} was written by Claude and the user has not accepted it`,
					),
				);
			if (!line.picked)
				problems.push(
					problem(
						"cv_item_unused",
						`${at}/cvItemId`,
						`no CV picks item ${line.slug}`,
					),
				);
			const key = `${line.id}:${textKey(probe.question)}`;
			if (taken.has(key))
				problems.push(
					problem(
						"duplicate_probe",
						`${at}/question`,
						`CV item ${line.slug} already has the probe "${probe.question}"`,
					),
				);
			taken.add(key);
			const n = (perItem.get(line.id) ?? 0) + 1;
			perItem.set(line.id, n);
			if (n === PROBES_PER_ITEM + 1)
				problems.push(
					problem(
						"probe_item_full",
						`${at}/cvItemId`,
						`CV item ${line.slug} would have more than ${PROBES_PER_ITEM} live probes; retire one first`,
					),
				);
		});
		if (AI_CALLERS.includes(options.startedBy)) {
			const { start, end } = dayBounds(options.now, options.timeZone);
			const [row] = await tx
				.select({ n: count() })
				.from(studyProbes)
				.where(
					and(
						inArray(studyProbes.createdBy, [...AI_CALLERS]),
						gte(studyProbes.createdAt, start),
						lt(studyProbes.createdAt, end),
					),
				);
			const used = row?.n ?? 0;
			if (used + probes.length > PROBE_CAP)
				problems.push(
					problem(
						"probe_cap",
						"/probes",
						`AI callers may add ${PROBE_CAP} probes a day; ${used} added today, so ${Math.max(0, PROBE_CAP - used)} more fit, not ${probes.length}`,
					),
				);
		}
		if (problems.length > 0) throw new StudyRefusal("probes_refused", problems);
		return tx
			.insert(studyProbes)
			.values(
				probes.map((probe) => ({
					cvItemId: probe.cvItemId,
					itemText: lineText(lines.get(probe.cvItemId) as CvLine),
					question: probe.question,
					points: probe.points,
					createdBy: options.startedBy,
					createdAt: options.now,
				})),
			)
			.returning();
	});
	return withItems(rows, lines);
}

/** Retires a live probe; it leaves sessions and lists, its practice stays. */
export async function retireProbe(
	db: Db,
	cv: CvLibrary,
	id: number,
	now: Date,
): Promise<Probe> {
	const [row] = await db
		.select()
		.from(studyProbes)
		.where(eq(studyProbes.id, id));
	if (!row) throw new StudyNotFound(`No probe with ID ${id}`);
	if (row.retiredAt !== null)
		throw new StudyRefusal("probes_refused", [
			problem("already_retired", "/id", `probe ${id} is already retired`),
		]);
	const [retired] = await db
		.update(studyProbes)
		.set({ retiredAt: now })
		.where(and(eq(studyProbes.id, id), isNull(studyProbes.retiredAt)))
		.returning();
	const lines = new Map((await cv.items([row.cvItemId])).map((l) => [l.id, l]));
	return withItems([retired ?? { ...row, retiredAt: now }], lines)[0] as Probe;
}
