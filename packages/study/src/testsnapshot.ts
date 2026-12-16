// Test helper: literal snapshots for the pure functions (score, session,
// home, progress). Used by tests only.
import {
	exampleDataset,
	exampleDrill,
	examplePage,
	examplePlaylists,
	type PageDocument,
	type PlaylistProps,
} from "@exporter/blocks";
import type { DatasetRow } from "./datasets.ts";
import type { Debrief } from "./debriefs.ts";
import type { InterviewRow } from "./demand.ts";
import { emptyCard } from "./fsrs.ts";
import type { CardRow } from "./pages.ts";
import { type BankStory, type CvLine, lineText } from "./ports.ts";
import type { LastPractice } from "./practice.ts";
import type { Probe } from "./probes.ts";
import type { BlockResult, Snapshot, SnapshotTopic } from "./snapshot.ts";
import type { SourceRow } from "./sources.ts";
import type { CvEvidence, Outcome, RoundKind, Stage } from "./tables.ts";
import type { TrackedSubmission } from "./tracker.ts";

export const NOW = new Date("2026-12-02T15:00:00Z");
export const TZ = "America/Sao_Paulo";
const DAY = 86_400_000;
export const daysFromNow = (d: number) => new Date(NOW.getTime() + d * DAY);

const why = { kind: "source" as const, ref: "source:1" };

export const PRIMARY: SourceRow = {
	id: 1,
	url: "https://kubernetes.io/docs",
	title: "Docs",
	tier: "primary",
	readAt: null,
	createdAt: NOW,
	updatedAt: NOW,
};
export const VIDEO: SourceRow = {
	...PRIMARY,
	id: 2,
	url: "https://archive.fosdem.org/2025/schedule/event/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation",
	title: "Talk",
	tier: "curated",
};
export const INFOQ: SourceRow = {
	...PRIMARY,
	id: 3,
	url: "https://www.infoq.com/presentations/observability-layers",
	title: "InfoQ talk",
	tier: "curated",
};

let nextCardId = 1;

/** A new card of a topic. */
export function newCard(topicId: number, id = nextCardId++): CardRow {
	return {
		id,
		topicId,
		sourceId: 1,
		front: `Q${id}`,
		back: `A${id}`,
		frontKey: `q${id}`,
		...emptyCard(NOW),
		retiredAt: null,
		replacedBy: null,
		createdBy: "cli",
		createdAt: NOW,
	};
}

/** A Review card due at `due`. */
export function dueCard(
	topicId: number,
	due: Date,
	id = nextCardId++,
): CardRow {
	return {
		...newCard(topicId, id),
		due,
		stability: 5,
		difficulty: 5,
		scheduledDays: 5,
		reps: 3,
		state: 2,
		lastReview: new Date(due.getTime() - 5 * DAY),
	};
}

export type BlockSpec =
	| { deck: number[] }
	| { check: "choice" | "numeric" | "order"; key?: string }
	| { clip: number; key?: string }
	/** `examplePlaylists[mode]` on sources 1 (checks) and 2 (clips), without item whys. */
	| { playlist: PlaylistProps["mode"]; key?: string }
	/** The example page's reading on source 3. */
	| { reading: true; key?: string }
	/** `exampleDrill` on dataset 1 (three decisions on its best run, four on its longest), with these cards. */
	| { drill: number[]; key?: string };

/** The dataset of every drill in a literal snapshot. */
export const DATASET: DatasetRow = {
	id: 1,
	name: "checkout-latency",
	title: "Checkout latency",
	kind: "series",
	data: exampleDataset,
	createdBy: "cli",
	createdAt: NOW,
	updatedAt: NOW,
};

/** A page of these blocks (and a Sources block), keys made from their kind. */
export function pageOf(slug: string, specs: BlockSpec[]): PageDocument {
	const elements: PageDocument["elements"] = {};
	const children: string[] = [];
	specs.forEach((spec, i) => {
		const common = { topic: slug, why };
		if ("deck" in spec) {
			const key = `deck-${i}`;
			elements[key] = { type: "Deck", props: { ...common, cards: spec.deck } };
			children.push(key);
		} else if ("check" in spec) {
			const key = spec.key ?? `${spec.check}-${i}`;
			const base = { ...common, prompt: "?", source: 1, explain: "!" };
			elements[key] = {
				type: "Check",
				props:
					spec.check === "choice"
						? { ...base, kind: "choice", options: ["a", "b"], correct: 0 }
						: spec.check === "numeric"
							? { ...base, kind: "numeric", answer: { value: 1, tolerance: 0 } }
							: { ...base, kind: "order", items: ["x", "y", "z"] },
			};
			children.push(key);
		} else if ("playlist" in spec) {
			const key = spec.key ?? `${spec.playlist}-${i}`;
			const props = structuredClone(examplePlaylists[spec.playlist]);
			if (props.mode !== "stops")
				for (const item of props.items) delete item.why;
			elements[key] = { type: "Playlist", props: { ...props, ...common } };
			children.push(key);
		} else if ("reading" in spec) {
			const key = spec.key ?? `reading-${i}`;
			const reading = examplePage.elements["tracing-reading"];
			if (reading?.type !== "Reading") throw new Error("no example reading");
			elements[key] = {
				type: "Reading",
				props: { ...reading.props, ...common, source: 3 },
			};
			children.push(key);
		} else if ("drill" in spec) {
			const key = spec.key ?? `drill-${i}`;
			elements[key] = {
				type: "Drill",
				props: {
					...exampleDrill,
					...common,
					source: 1,
					dataset: DATASET.id,
					cards: spec.drill,
				},
			};
			children.push(key);
		} else {
			const key = spec.key ?? `clip-${i}`;
			elements[key] = {
				type: "Clip",
				props: {
					...common,
					title: "Clip",
					source: 2,
					room: "ud2120",
					speakers: "Speaker",
					start: 0,
					end: Math.round((spec.clip - 0.5) * 60),
					takeaway: "T",
				},
			};
			children.push(key);
		}
	});
	elements.sources = { type: "Sources", props: { items: [1, 2, 3] } };
	children.push("sources");
	elements.page = {
		type: "Page",
		props: { topic: slug, title: slug },
		children,
	};
	return { root: "page", elements };
}

let nextTopicId = 1;

export function topicOf(
	slug: string,
	options: {
		demand?: number[];
		mastery?: number | null;
		page?: BlockSpec[] | null;
		cards?: (topicId: number) => CardRow[];
		latest?: Record<string, BlockResult>;
		watched?: string[];
		cv?: CvEvidence[];
		lastStudiedAt?: Date | null;
	} = {},
): SnapshotTopic {
	const id = nextTopicId++;
	const document = options.page ? pageOf(slug, options.page) : null;
	const latest = new Map(Object.entries(options.latest ?? {}));
	// A watched clip: its latest attempt says so.
	for (const key of options.watched ?? [])
		latest.set(key, { correct: null, at: NOW, watched: true });
	return {
		row: {
			id,
			slug,
			title: slug.toUpperCase(),
			demand: (options.demand ?? []).map((submissionId) => ({
				submissionId,
				quote: slug,
			})),
			cvEvidence: options.cv ?? [],
			demandSetAt: NOW,
			createdAt: NOW,
			updatedAt: NOW,
		},
		page: document ? { id, version: 1, document } : null,
		pageProblems: [],
		cards: options.cards?.(id) ?? [],
		latest,
		drillsDone: new Set(
			Object.entries(document?.elements ?? {})
				.filter(([key, e]) => e.type === "Drill" && latest.get(key)?.score)
				.map(([key]) => key),
		),
		mastery: options.mastery ?? null,
		lastStudiedAt: options.lastStudiedAt ?? null,
	};
}

/** When `submission()` applications were created, unless told otherwise. */
export const SUBMITTED = new Date("2026-11-25T12:00:00Z");

export function submission(
	id: number,
	stage: Stage,
	companyName = `Company ${id}`,
	companyId: number | null = null,
	createdAt = SUBMITTED,
): TrackedSubmission {
	return {
		id,
		title: "SRE",
		companyName,
		companyId,
		createdAt,
		stage,
		stageIds: [id * 10],
		stages: [stage],
		enteredAt: [createdAt],
	};
}

export function interview(
	submissionId: number,
	at: Date,
	round: { kind?: RoundKind | null; covers?: string | null } = {},
): InterviewRow {
	return {
		id: submissionId,
		submissionId,
		stageId: null,
		at,
		kind: round.kind ?? null,
		covers: round.covers ?? null,
		setBy: "cli",
		createdAt: NOW,
		updatedAt: NOW,
	};
}

let nextDebriefId = 1;
let nextQuestionId = 1;

/** A debrief of a submission (ST6): questions as [topic id or null, outcome]. */
export function debrief(
	submissionId: number,
	questions: [number | null, Outcome][],
	options: {
		heldOn?: string;
		kind?: RoundKind;
		createdAt?: Date;
		topics?: Map<number, string>;
	} = {},
): Debrief {
	const id = nextDebriefId++;
	return {
		id,
		submissionId,
		stageId: null,
		kind: options.kind ?? "technical",
		heldOn: options.heldOn ?? "2026-12-01",
		note: null,
		createdBy: "page",
		createdAt: options.createdAt ?? NOW,
		updatedAt: options.createdAt ?? NOW,
		questions: questions.map(([topicId, outcome], position) => ({
			id: nextQuestionId++,
			position,
			text: `Question ${position}`,
			topicId,
			topic: topicId === null ? null : (options.topics?.get(topicId) ?? null),
			taggedBy: topicId === null ? null : "page",
			outcome,
		})),
	};
}

/** A reviewed story (ST6). */
export function story(
	id: number,
	competencies: string[] = ["ownership"],
	title = `Story ${id}`,
): BankStory {
	return {
		id,
		title,
		situation: "S",
		task: "T",
		action: "A",
		result: "R",
		competencies,
		cvItemId: null,
		origin: "user",
		originNote: null,
		reviewed: true,
		reviewedAt: NOW,
		createdAt: NOW,
		updatedAt: NOW,
	};
}

/** A CV line (ST6): the user's, picked. */
export function cvLine(id: number, options: Partial<CvLine> = {}): CvLine {
	return {
		id,
		slug: `item-${id}`,
		kind: "bullet",
		parentId: null,
		position: id,
		title: null,
		text: `Cut costs by ${id}%`,
		contentBy: "user",
		picked: true,
		...options,
	};
}

/** A live probe on a CV line (ST6), fresh unless the line changed. */
export function probe(
	id: number,
	line: CvLine,
	options: { itemText?: string; points?: string[] } = {},
): Probe {
	const itemText = options.itemText ?? lineText(line);
	return {
		id,
		cvItemId: line.id,
		itemText,
		question: `How did you do it (${id})?`,
		points: options.points ?? ["before and after", "over what period"],
		createdBy: "mcp",
		retiredAt: null,
		createdAt: NOW,
		item: line,
		stale: itemText !== lineText(line),
	};
}

export function snapshotOf(options: {
	topics: SnapshotTopic[];
	submissions?: TrackedSubmission[];
	interviews?: InterviewRow[];
	introducedToday?: number;
	now?: Date;
	debriefs?: Debrief[];
	stories?: BankStory[];
	probes?: Probe[];
	practice?: Map<string, LastPractice>;
	picks?: Map<number, number[]>;
	cvLines?: CvLine[];
}): Snapshot {
	const submissions = options.submissions ?? [];
	return {
		now: options.now ?? NOW,
		timeZone: TZ,
		topics: options.topics,
		submissions: new Map(submissions.map((s) => [s.id, s])),
		interviews: options.interviews ?? [],
		activeCount: submissions.filter(
			(s) => s.stage !== "rejected" && s.stage !== "withdrawn",
		).length,
		introducedToday: options.introducedToday ?? 0,
		sources: new Map([
			[1, PRIMARY],
			[2, VIDEO],
			[3, INFOQ],
		]),
		datasets: new Map([[DATASET.id, DATASET]]),
		debriefs: options.debriefs ?? [],
		stories: options.stories ?? [],
		probes: options.probes ?? [],
		practice: options.practice ?? new Map(),
		picks: options.picks ?? new Map(),
		cvLines: new Map([
			...(options.probes ?? []).flatMap((p) =>
				p.item ? [[p.item.id, p.item] as const] : [],
			),
			...(options.cvLines ?? []).map((l) => [l.id, l] as const),
		]),
	};
}
