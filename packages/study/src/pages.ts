// Topic pages: the gates every write passes (L10), versions and revisions,
// the daily page cap for AI callers, and flags that resolve themselves when
// their block changes. See "3. The gates" and "Caps" in
// docs/designs/study-st2.md.
import {
	applyPagePatch,
	attemptKey,
	checkPage,
	type PageDocument,
	type PageProblem,
	type PatchOp,
	pageShape,
	parseRef,
	problem,
	type RefusalCode,
	type SeriesDataset,
} from "@exporter/blocks";
import { and, count, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import {
	type DatasetWithUse,
	datasetsByIds,
	datasetsWithUse,
} from "./datasets.ts";
import { dayBounds } from "./day.ts";
import type { Db } from "./db.ts";
import { type TopicRow, topicBySlug } from "./demand.ts";
import {
	type Chip,
	chipFor,
	type Evidence,
	loadEvidence,
	resolves,
} from "./evidence.ts";
import { latestAttempts, topicMastery } from "./mastery.ts";
import {
	changedBlocks,
	documentProblems,
	orderedBlocks,
	pageCards,
	pageCardsOf,
	sameJson,
	shapedBlocks,
} from "./page-document.ts";
import { StudyNotFound, StudyRefusal, VersionConflict } from "./refusal.ts";
import { type SourceRow, youtubeVideoId } from "./sources.ts";
import {
	AI_CALLERS,
	type StartedBy,
	studyCards,
	studyFlags,
	studyPageRevisions,
	studyPages,
	studyTopics,
} from "./tables.ts";
import type { Tracker } from "./tracker.ts";

/** The most new pages AI callers may create per local day (L24). */
export const PAGE_CAP = 3;

export type PageRow = typeof studyPages.$inferSelect;
export type CardRow = typeof studyCards.$inferSelect;

export type WriteOptions = {
	startedBy: StartedBy;
	now: Date;
	timeZone: string;
};

/** The data gates of a structurally valid page. */
export async function gatePage(
	db: Db,
	tracker: Tracker,
	document: PageDocument,
	options: WriteOptions & {
		topic: TopicRow;
		routeTopic: string;
		isNew: boolean;
	},
): Promise<PageProblem[]> {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));
	const blocks = shapedBlocks(document);
	const root = document.elements[document.root];
	if (root?.type === "Page" && root.props.topic !== options.routeTopic) {
		add(
			"topic_mismatch",
			`/elements/${document.root}/props/topic`,
			`the page is about "${root.props.topic}" but was sent for "${options.routeTopic}"`,
		);
	}

	const cardIds = pageCardsOf(blocks);
	const cards = cardIds.length
		? await db
				.select()
				.from(studyCards)
				.where(inArray(studyCards.id, [...new Set(cardIds)]))
		: [];
	const cardById = new Map(cards.map((c) => [c.id, c]));
	const datasets = await datasetsByIds(
		db,
		blocks.flatMap(([, b]) => (b.type === "Drill" ? [b.props.dataset] : [])),
	);
	const evidence = await loadEvidence(db, tracker, {
		topic: options.topic,
		document,
		mastery: await topicMastery(db, options.topic.id, options.now),
		moreSources: cards.map((c) => c.sourceId),
		now: options.now,
		timeZone: options.timeZone,
	});
	const known = (id: number) => evidence.sources.has(id);
	const onPage = (id: number) => evidence.cited.has(id);

	for (const [key, block] of blocks) {
		const at = `/elements/${key}/props`;
		if (block.type === "Sources") {
			block.props.items.forEach((id, i) => {
				if (!known(id))
					add(
						"source_unknown",
						`${at}/items/${i}`,
						`no study source with ID ${id}`,
					);
			});
			continue;
		}
		const ref = parseRef(block.props.why.ref);
		if (ref?.kind === "source" && known(ref.source) && !onPage(ref.source)) {
			add(
				"source_not_on_page",
				`${at}/why/ref`,
				`source ${ref.source} is not listed in the Sources block`,
			);
		} else if (ref && !resolves(ref, evidence)) {
			add(
				"ref_unresolved",
				`${at}/why/ref`,
				`"${block.props.why.ref}" ${unresolvedReason(ref.kind, evidence)}`,
			);
		}
		if (
			block.type === "Check" ||
			block.type === "Clip" ||
			block.type === "Drill" ||
			block.type === "Diagram"
		) {
			const id = block.props.source;
			const source = evidence.sources.get(id);
			if (!source) {
				add("source_unknown", `${at}/source`, `no study source with ID ${id}`);
			} else {
				if (!onPage(id))
					add(
						"source_not_on_page",
						`${at}/source`,
						`source ${id} is not listed in the Sources block`,
					);
				if (block.type !== "Clip" && source.tier !== "primary") {
					add(
						"source_tier",
						`${at}/source`,
						`a ${block.type.toLowerCase()}'s source must be primary; source ${id} is ${source.tier}`,
					);
				}
				if (block.type === "Clip") {
					if (source.tier === "anecdotal") {
						add(
							"source_tier",
							`${at}/source`,
							`a clip's source cannot be anecdotal; source ${id} is`,
						);
					}
					if (youtubeVideoId(source.url) === null) {
						add(
							"clip_not_youtube",
							`${at}/source`,
							`source ${id} is not a YouTube video address (${source.url})`,
						);
					}
				}
			}
		}
		const listed =
			block.type === "Deck"
				? block.props.cards
				: block.type === "Drill"
					? (block.props.cards ?? [])
					: [];
		listed.forEach((id, i) => {
			const card = cardById.get(id);
			const path = `${at}/cards/${i}`;
			if (!card) add("card_unknown", path, `no card with ID ${id}`);
			else if (card.retiredAt)
				add(
					"card_retired",
					path,
					`card ${id} is retired${card.replacedBy ? `; use ${card.replacedBy}` : ""}`,
				);
			else if (card.topicId !== options.topic.id)
				add("card_topic_mismatch", path, `card ${id} belongs to another topic`);
			else if (!onPage(card.sourceId)) {
				add(
					"source_not_on_page",
					path,
					`card ${id}'s source ${card.sourceId} is not listed in the Sources block`,
				);
			}
		});
		if (block.type === "Drill") {
			const row = datasets.get(block.props.dataset);
			// A drill's panels draw series: a dataset of another kind is none to it.
			if (row?.kind !== "series") {
				add(
					"dataset_unknown",
					`${at}/dataset`,
					`no series dataset with ID ${block.props.dataset}; study.putDataset creates one`,
				);
			} else {
				const data = row.data as SeriesDataset;
				const keys = new Set(data.series.map((s) => s.key));
				block.props.panels.forEach((panel, i) => {
					if (!keys.has(panel.series))
						add(
							"series_unknown",
							`${at}/panels/${i}/series`,
							`dataset "${row.name}" has no series "${panel.series}"; it has ${[...keys].map((k) => `"${k}"`).join(", ")}`,
						);
				});
				if (block.props.log && (data.logs ?? []).length === 0)
					add(
						"dataset_no_logs",
						`${at}/log`,
						`dataset "${row.name}" has no log lines to show`,
					);
			}
		}
	}

	if (options.isNew && AI_CALLERS.includes(options.startedBy)) {
		const { start, end } = dayBounds(options.now, options.timeZone);
		const [row] = await db
			.select({ n: count() })
			.from(studyPages)
			.where(
				and(
					inArray(studyPages.createdBy, [...AI_CALLERS]),
					gte(studyPages.createdAt, start),
					lt(studyPages.createdAt, end),
				),
			);
		if ((row?.n ?? 0) >= PAGE_CAP) {
			add(
				"page_cap",
				"/",
				`AI callers have already created ${PAGE_CAP} new pages today; change an existing page, or wait until tomorrow`,
			);
		}
	}
	return problems;
}

function unresolvedReason(kind: string, evidence: Evidence): string {
	switch (kind) {
		case "demand":
			return "has no demand: no submission in play asks for this topic (study.setDemand)";
		case "source":
			return "names a source that does not exist";
		case "weakness":
			return evidence.mastery === null
				? "has no evidence: the topic has no reviews or answers yet"
				: `is not a weakness: mastery is ${Math.round(evidence.mastery * 100)}%`;
		default:
			return "names a stage that is not a stage of that submission";
	}
}

async function loadTopic(db: Db, slug: string): Promise<TopicRow> {
	const topic = await topicBySlug(db, slug);
	if (!topic)
		throw new StudyNotFound(
			`No study topic "${slug}"; study.setDemand creates it`,
		);
	return topic;
}

async function pageOf(db: Db, topicId: number): Promise<PageRow | null> {
	const [row] = await db
		.select()
		.from(studyPages)
		.where(eq(studyPages.topicId, topicId));
	return row ?? null;
}

function checkVersion(
	page: PageRow | null,
	expected: number | null | undefined,
): void {
	if (expected === undefined) return;
	const current = page?.version ?? 0;
	if (expected === null ? page !== null : expected !== current)
		throw new VersionConflict(current, expected);
}

/**
 * Stores a new version: the page row, its revision, and the resolution of
 * open flags on blocks that changed or went. Inside a transaction.
 */
export async function writeVersion(
	tx: Db,
	options: {
		topicId: number;
		page: PageRow | null;
		document: unknown;
		startedBy: StartedBy;
		now: Date;
		note?: string;
	},
): Promise<PageRow> {
	const { page, document, startedBy, now } = options;
	const version = (page?.version ?? 0) + 1;
	const [row] = page
		? await tx
				.update(studyPages)
				.set({ document, version, writtenBy: startedBy, updatedAt: now })
				.where(eq(studyPages.id, page.id))
				.returning()
		: await tx
				.insert(studyPages)
				.values({
					topicId: options.topicId,
					document,
					version,
					writtenBy: startedBy,
					createdBy: startedBy,
					createdAt: now,
					updatedAt: now,
				})
				.returning();
	const written = row as PageRow;
	await tx.insert(studyPageRevisions).values({
		pageId: written.id,
		version,
		document,
		writtenBy: startedBy,
		writtenAt: now,
		note: options.note ?? null,
	});
	if (page) {
		const open = await tx
			.select()
			.from(studyFlags)
			.where(
				and(eq(studyFlags.pageId, page.id), isNull(studyFlags.resolvedAt)),
			);
		const before = new Map(orderedBlocks(page.document));
		const after = new Map(orderedBlocks(document));
		for (const flag of open) {
			const key = flag.blockKey as string;
			const resolution = !after.has(key)
				? "block_removed"
				: sameJson(before.get(key), after.get(key))
					? null
					: "block_changed";
			if (resolution) {
				await tx
					.update(studyFlags)
					.set({ resolvedAt: now, resolution })
					.where(eq(studyFlags.id, flag.id));
			}
		}
	}
	return written;
}

/** Every structure and data problem of a whole page. */
async function pageProblems(
	db: Db,
	tracker: Tracker,
	document: unknown,
	options: WriteOptions & {
		topic: TopicRow;
		routeTopic: string;
		isNew: boolean;
	},
): Promise<PageProblem[]> {
	const checked = checkPage(document);
	const problems: PageProblem[] = checked.ok ? [] : [...checked.problems];
	// The data gates need typed blocks: they run once the strict shape holds,
	// even when page rules (a clip's range, say) failed.
	if (pageShape.safeParse(document).success) {
		problems.push(
			...(await gatePage(db, tracker, document as PageDocument, options)),
		);
	}
	return problems;
}

/** Checks a whole page and refuses it with every problem found. */
async function gateAll(
	db: Db,
	tracker: Tracker,
	document: unknown,
	options: WriteOptions & {
		topic: TopicRow;
		routeTopic: string;
		isNew: boolean;
	},
): Promise<void> {
	const problems = await pageProblems(db, tracker, document, options);
	if (problems.length > 0) throw new StudyRefusal("page_refused", problems);
}

/**
 * The document exactly as the jsonb column will hold it: the gates check this
 * copy, so a field reachable only through a prototype (or anything else
 * `JSON.stringify` drops) is not checked as present and then lost.
 */
function asStored(document: unknown): unknown {
	return JSON.parse(JSON.stringify(document ?? null));
}

/** Serialises page writes, so the cap and the version check see each other. */
export async function lockPages(tx: Db): Promise<void> {
	await tx.execute(sql`select pg_advisory_xact_lock(hashtext('study_pages'))`);
}

export type PutPageInput = {
	topic: string;
	document: unknown;
	/** Null: the page must be new. Left out: no check. */
	expectedVersion?: number | null;
};

export async function putPage(
	db: Db,
	tracker: Tracker,
	input: PutPageInput,
	options: WriteOptions,
): Promise<PageRow> {
	return db.transaction(async (tx) => {
		await lockPages(tx);
		const topic = await loadTopic(tx, input.topic);
		const page = await pageOf(tx, topic.id);
		checkVersion(page, input.expectedVersion);
		const document = asStored(input.document);
		await gateAll(tx, tracker, document, {
			...options,
			topic,
			routeTopic: input.topic,
			isNew: page === null,
		});
		return writeVersion(tx, {
			topicId: topic.id,
			page,
			document,
			...options,
		});
	});
}

export type PatchPageInput = {
	topic: string;
	ops: PatchOp[];
	expectedVersion?: number;
};

export async function patchPage(
	db: Db,
	tracker: Tracker,
	input: PatchPageInput,
	options: WriteOptions,
): Promise<PageRow> {
	return db.transaction(async (tx) => {
		await lockPages(tx);
		const topic = await loadTopic(tx, input.topic);
		const page = await pageOf(tx, topic.id);
		if (!page)
			throw new StudyNotFound(
				`The topic "${input.topic}" has no page yet; study.putPage writes one`,
			);
		checkVersion(page, input.expectedVersion);
		const patched = applyPagePatch(page.document, input.ops);
		if (!patched.ok) throw new StudyRefusal("page_refused", patched.problems);
		const document = asStored(patched.document);
		await gateAll(tx, tracker, document, {
			...options,
			topic,
			routeTopic: input.topic,
			isNew: false,
		});
		return writeVersion(tx, {
			topicId: topic.id,
			page,
			document,
			...options,
		});
	});
}

/** Deletes a topic's page with its revisions, attempts and block flags. */
export async function deletePage(db: Db, slug: string): Promise<void> {
	const topic = await loadTopic(db, slug);
	const deleted = await db
		.delete(studyPages)
		.where(eq(studyPages.topicId, topic.id))
		.returning({ id: studyPages.id });
	if (deleted.length === 0)
		throw new StudyNotFound(`The topic "${slug}" has no page`);
}

export type StoredPage = {
	topic: TopicRow;
	version: number;
	writtenBy: StartedBy;
	updatedAt: Date;
	document: unknown;
	cards: CardRow[];
	sources: SourceRow[];
	why: Record<string, Chip>;
	/**
	 * The newest answer to each block, by `attemptKey`; a drill's carries
	 * its score.
	 */
	lastAttempts: Record<
		string,
		{
			correct: boolean | null;
			at: Date;
			score?: { score: number; max: number };
		}
	>;
	/** The datasets the page's drills use, by ID. */
	datasets: Record<number, DatasetWithUse>;
	/** Block keys added or changed since the previous version. */
	changed: string[];
	/** Each clip's YouTube video ID by block key; null when its source is not a video address. */
	videoIds: Record<string, string | null>;
	/**
	 * Why the stored document no longer passes `checkPage`; empty when it
	 * does. A failing page reads as no blocks: no chips, cards or attempts.
	 */
	problems: PageProblem[];
};

/** A topic's page (or one of its versions) with what it refers to. */
export async function getPage(
	db: Db,
	tracker: Tracker,
	input: { topic: string; version?: number },
	options: { now: Date; timeZone: string },
): Promise<StoredPage> {
	const topic = await loadTopic(db, input.topic);
	const page = await pageOf(db, topic.id);
	if (!page)
		throw new StudyNotFound(`The topic "${input.topic}" has no page yet`);
	const version = input.version ?? page.version;
	const revisions = await db
		.select()
		.from(studyPageRevisions)
		.where(
			and(
				eq(studyPageRevisions.pageId, page.id),
				inArray(studyPageRevisions.version, [version, version - 1]),
			),
		);
	const current = revisions.find((r) => r.version === version);
	if (!current)
		throw new StudyNotFound(
			`The page "${input.topic}" has no version ${version}`,
		);
	const previous = revisions.find((r) => r.version === version - 1);
	const document = current.document;
	const problems = documentProblems(document);
	const common = {
		topic,
		version,
		writtenBy: current.writtenBy,
		updatedAt: current.writtenAt,
		document,
		problems,
	};
	if (problems.length > 0) {
		return {
			...common,
			cards: [],
			sources: [],
			why: {},
			lastAttempts: {},
			changed: [],
			videoIds: {},
			datasets: {},
		};
	}

	const cardIds = pageCards(document);
	const cards = cardIds.length
		? await db
				.select()
				.from(studyCards)
				.where(inArray(studyCards.id, [...new Set(cardIds)]))
		: [];
	const evidence = await loadEvidence(db, tracker, {
		topic,
		document: document as PageDocument,
		mastery: await topicMastery(db, topic.id, options.now),
		moreSources: cards.map((c) => c.sourceId),
		...options,
	});
	const why: Record<string, Chip> = {};
	const videoIds: Record<string, string | null> = {};
	for (const [key, block] of orderedBlocks(document)) {
		if (block.type === "Clip") {
			const source = evidence.sources.get(block.props.source);
			videoIds[key] = source ? youtubeVideoId(source.url) : null;
		}
		if (block.type === "Sources") continue;
		const chip = chipFor(block.props.why, evidence);
		if (chip) why[key] = chip;
	}
	const lastAttempts: StoredPage["lastAttempts"] = {};
	for (const attempt of await latestAttempts(db, [page.id])) {
		lastAttempts[attemptKey(attempt.blockKey, attempt.item)] = {
			correct: attempt.correct,
			at: attempt.answeredAt,
			...(attempt.score ? { score: attempt.score } : {}),
		};
	}
	const datasets = await datasetsWithUse(
		db,
		orderedBlocks(document).flatMap(([, b]) =>
			b.type === "Drill" ? [b.props.dataset] : [],
		),
	);
	return {
		...common,
		cards,
		sources: [...evidence.sources.values()],
		why,
		lastAttempts,
		videoIds,
		datasets: Object.fromEntries(datasets),
		changed: previous
			? changedBlocks(previous.document, document)
			: orderedBlocks(document).map(([key]) => key),
	};
}

/**
 * Takes a card out of its topic's page (its decks and drills), or puts
 * `replacement` in its place, as a server-made revision; a deck left empty
 * goes, a drill stays. A replacement's source is
 * added to the Sources block when it is not listed. The new version passes
 * the same gates as any write: a problem it would add (a 41st source, say)
 * refuses the change as `retire_breaks_page`; problems the page already had
 * do not block it. Returns the topic slugs whose page changed. Inside a
 * transaction.
 */
export async function rewriteDecks(
	tx: Db,
	tracker: Tracker,
	card: CardRow,
	replacement: CardRow | null,
	options: WriteOptions & { note: string },
): Promise<string[]> {
	await lockPages(tx);
	const page = await pageOf(tx, card.topicId);
	if (!page || !pageCards(page.document).includes(card.id)) return [];
	const document = structuredClone(page.document) as PageDocument;
	const root = document.elements[document.root];
	for (const [key, block] of shapedBlocks(document)) {
		if (
			block.type === "Sources" &&
			replacement &&
			!block.props.items.includes(replacement.sourceId)
		) {
			block.props.items.push(replacement.sourceId);
		}
		const cards =
			block.type === "Deck" || block.type === "Drill"
				? block.props.cards
				: undefined;
		if (!cards?.includes(card.id)) continue;
		const at = cards.indexOf(card.id);
		if (replacement && !cards.includes(replacement.id))
			cards[at] = replacement.id;
		else cards.splice(at, 1);
		// An emptied deck leaves the page; a drill left with no cards stays.
		if (block.type === "Deck" && cards.length === 0 && root?.type === "Page") {
			delete document.elements[key];
			root.children = root.children.filter((child) => child !== key);
		}
	}
	const [topic] = await tx
		.select()
		.from(studyTopics)
		.where(eq(studyTopics.id, card.topicId));
	if (!topic) return [];
	const gates = { ...options, topic, routeTopic: topic.slug, isNew: false };
	const had = new Set(
		(await pageProblems(tx, tracker, page.document, gates)).map(
			(p) => `${p.code} ${p.path}`,
		),
	);
	const added = (await pageProblems(tx, tracker, document, gates)).filter(
		(p) => !had.has(`${p.code} ${p.path}`),
	);
	if (added.length > 0) {
		throw new StudyRefusal(
			"cards_refused",
			added.map((p) =>
				problem(
					"retire_breaks_page",
					p.path,
					`the page of "${topic.slug}" would fail its checks: ${p.message}`,
				),
			),
		);
	}
	await writeVersion(tx, {
		topicId: card.topicId,
		page,
		document,
		startedBy: options.startedBy,
		now: options.now,
		note: options.note,
	});
	return [topic.slug];
}
