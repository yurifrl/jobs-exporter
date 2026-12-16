/**
 * A study page (ST2): its own catalog of five blocks under one `Page` root,
 * and `checkPage`, the structure gate every write of a page passes. It reuses
 * ST1's document shape (`{ root, elements }`) but not its components, so a
 * chat document never holds a study block and a page never holds a chat
 * component.
 *
 * Three layers, as `check` in check.ts: the strict `pageShape`, the library's
 * `pageCatalog.validate`, and ST1's tree walk; then the page rules no schema
 * can say. Every problem carries a code, the first word of its message. The
 * document returned is always the input itself.
 */
import { defineCatalog } from "@json-render/core";
import { z } from "zod";
import { gradeCheck, referenceAnswer } from "./answers.ts";
import { documentSchema, limits } from "./catalog.ts";
import { walk } from "./check.ts";
import { diagramRules } from "./diagram.ts";
import { drillRules } from "./drill.ts";
import { manifestCheckFields, manifestRules } from "./manifest.ts";
import { playlistRules, readingRules } from "./playlist.ts";
import {
	blockKey,
	id,
	itemKey,
	line,
	type PageProblem,
	problem,
} from "./primitives.ts";
import {
	DEBRIEF_REF,
	DEMAND_REF,
	INTERVIEW_REF,
	MASTERY_REF,
	parseRef,
	SOURCE_REF,
} from "./refs.ts";
import type { RefusalCode } from "./rules.ts";
import { shellCheckFields, shellCheckRules } from "./shell.ts";
import { sqlCheckFields, sqlCheckRules } from "./sql.ts";

export {
	blockKey,
	id,
	itemKey,
	line,
	type PageProblem,
	problem,
} from "./primitives.ts";

/** The most blocks a page holds. */
export const PAGE_BLOCKS_MAX = 24;
/** The longest clip, in seconds (the plan's six minutes). */
export const CLIP_SECONDS_MAX = 360;
/** The longest clip of a `stops` playlist, which pauses at least every 360 s. */
export const STOPS_CLIP_SECONDS_MAX = 900;
/** The most video in one playlist, in seconds. */
export const PLAYLIST_SECONDS_MAX = 2_700;
/** A reading's passage, in characters (about 30 s to 2 min of speech). */
export const READING_CHARS_MIN = 200;
export const READING_CHARS_MAX = 1_200;
/** The most Reading blocks on a page. */
export const READINGS_PER_PAGE_MAX = 3;
/**
 * The kinds of check that run an engine at save time (a promql kind can join),
 * and the most of them on one page, so a page write runs a bounded number of
 * evaluations.
 */
export const ENGINE_CHECK_KINDS = ["sql"] as const;
export const ENGINE_CHECKS_MAX = 6;

const slugPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const slug = z.string().min(3).max(60).regex(slugPattern);
/** The key of an answer's target: the block, or `block#item` for a part of one. */
export function attemptKey(block: string, item?: string): string {
	return item ? `${block}#${item}` : block;
}
/** A time on a scenario's own clock, "14:05"; it has no date. */
export const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const why = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("demand"),
		ref: z.string().regex(DEMAND_REF),
	}),
	z.strictObject({
		kind: z.literal("source"),
		ref: z.string().regex(SOURCE_REF),
	}),
	z.strictObject({
		kind: z.literal("weakness"),
		ref: z.string().regex(MASTERY_REF),
	}),
	z.strictObject({
		kind: z.literal("interview"),
		ref: z.string().regex(INTERVIEW_REF),
	}),
	z.strictObject({
		kind: z.literal("debrief"),
		ref: z.string().regex(DEBRIEF_REF),
	}),
]);
const common = { topic: slug, why };

export const pageProps = z.strictObject({ topic: slug, title: line(120) });
export const summaryProps = z.strictObject({
	...common,
	title: line(120).optional(),
	lines: z.array(line(300)).min(1).max(3),
});
/** The citations: no topic or why of its own (Problem 3). */
export const sourcesProps = z.strictObject({
	items: z.array(id).min(1).max(40),
});
export const deckProps = z.strictObject({
	...common,
	title: line(120).optional(),
	cards: z.array(id).min(1).max(50),
});
const second = z.number().int().min(0).max(86_400);
/** The room segment of a FOSDEM video address: "ud2120", "ua2118". */
export const fosdemRoom = z
	.string()
	.min(2)
	.max(24)
	.regex(/^[a-z0-9]+$/);

const checkKinds = {
	choice: {
		kind: z.literal("choice"),
		options: z.array(line(300)).min(2).max(6),
		correct: z.number().int().min(0).max(5),
	},
	numeric: {
		kind: z.literal("numeric"),
		answer: z.strictObject({
			value: z.number(),
			tolerance: z.number().min(0),
			unit: line(24).optional(),
		}),
	},
	order: {
		kind: z.literal("order"),
		/** Written in the right order; the page shows them shuffled. */
		items: z.array(line(200)).min(3).max(8),
	},
	sql: sqlCheckFields,
	manifest: manifestCheckFields,
	shell: shellCheckFields,
};
/**
 * A check's three light kinds with `extra` fields first and `sourced` (its
 * `source`, or nothing) between the prompt and the explanation: a playlist's
 * checks and a reading's checks are these objects; the `Check` block adds the
 * hands-on kinds on top (`checkBlockOf`).
 */
function checkOf<E extends z.ZodRawShape, S extends z.ZodRawShape>(
	extra: E,
	sourced: S,
) {
	const text = { prompt: line(500), ...sourced, explain: line(1000) };
	return z.discriminatedUnion("kind", [
		z.strictObject({ ...extra, ...text, ...checkKinds.choice }),
		z.strictObject({ ...extra, ...text, ...checkKinds.numeric }),
		z.strictObject({ ...extra, ...text, ...checkKinds.order }),
	]);
}
/** The `Check` block's six kinds: the three light ones, then sql, manifest and shell. */
function checkBlockOf<E extends z.ZodRawShape, S extends z.ZodRawShape>(
	extra: E,
	sourced: S,
) {
	const text = { prompt: line(500), ...sourced, explain: line(1000) };
	return z.discriminatedUnion("kind", [
		z.strictObject({ ...extra, ...text, ...checkKinds.choice }),
		z.strictObject({ ...extra, ...text, ...checkKinds.numeric }),
		z.strictObject({ ...extra, ...text, ...checkKinds.order }),
		z.strictObject({ ...extra, ...text, ...checkKinds.sql }),
		z.strictObject({ ...extra, ...text, ...checkKinds.manifest }),
		z.strictObject({ ...extra, ...text, ...checkKinds.shell }),
	]);
}
export const checkProps = checkBlockOf(common, { source: id });
/** What the checkers read of a `Check` block: all six kinds, without topic, why or source. */
export const checkBlockContent = checkBlockOf({}, {});
/** What the checkers read of a playlist's or reading's check: the three light kinds. */
export const checkContent = checkOf({}, {});
/** A per-clip playlist item's check. */
export const playlistCheck = checkOf({ key: itemKey }, { source: id });
/** A stop of a `stops` playlist: the video pauses at `at` and asks it. */
export const stopCheck = checkOf({ key: itemKey, at: second }, { source: id });
/** A reading's check: about the passage itself, so it has no source of its own. */
export const readingCheck = checkOf({ key: itemKey }, {});

const clipBody = {
	/** What the span shows. */
	title: line(120),
	/** A study source whose URL is a FOSDEM talk page (2025 or later). */
	source: id,
	/** Copied from study.transcript's answer, never guessed. */
	room: fosdemRoom,
	/** As the talk page names them. */
	speakers: line(160),
	start: second,
	end: second,
	takeaway: line(240),
};
export const clipProps = z.strictObject({ ...common, ...clipBody });
export const playlistClip = z.strictObject(clipBody);

const playlistTitle = { ...common, title: line(120) };
/** Clips of FOSDEM talks in one of three modes (ST4, L36). */
export const playlistProps = z.discriminatedUnion("mode", [
	z.strictObject({
		...playlistTitle,
		mode: z.literal("stops"),
		clip: playlistClip,
		stops: z.array(stopCheck).min(1).max(8),
	}),
	z.strictObject({
		...playlistTitle,
		mode: z.literal("per-clip"),
		items: z
			.array(
				z.strictObject({
					key: itemKey,
					why: why.optional(),
					clip: playlistClip,
					checks: z.array(playlistCheck).min(1).max(3),
				}),
			)
			.min(2)
			.max(8),
	}),
	z.strictObject({
		...playlistTitle,
		mode: z.literal("plain"),
		items: z
			.array(
				z.strictObject({
					key: itemKey,
					why: why.optional(),
					clip: playlistClip,
				}),
			)
			.min(2)
			.max(10),
	}),
]);

/** A short verbatim passage of a talk's published transcript (InfoQ), with checks about it (L30, L37). */
export const readingProps = z.strictObject({
	...common,
	/** The talk's title as published. */
	title: line(120),
	/** A study source: the talk's page on a reading host. */
	source: id,
	speakers: line(160),
	/** "QCon London 2025". */
	event: line(80).optional(),
	/** The transcript's topic heading the passage sits under. */
	section: line(120).optional(),
	/** Verbatim, in the speaker's words. */
	passage: z.string().min(READING_CHARS_MIN).max(READING_CHARS_MAX),
	/** One line: why this passage. */
	note: line(160).optional(),
	checks: z.array(readingCheck).min(1).max(3),
});

const drillGrade = z.enum(["good", "meh", "bad"]);
const drillOption = z.strictObject({
	/** The move, as the user would say it. */
	text: line(200),
	/** For the timeline: "rolled back to v2.40.3". */
	short: line(40),
	/** Drawn as the consequence's colour; tied to the rubric by drill_grade_mismatch. */
	grade: drillGrade,
	/** What happens next in the scenario. */
	consequence: line(600),
	/** The rubric tags this move earns. */
	hits: z.array(itemKey).max(3).optional(),
	/** The next step's key; left out, the drill ends after this move. */
	next: itemKey.optional(),
});
const drillStep = z.strictObject({
	key: itemKey,
	at: clock,
	prompt: line(300),
	context: line(500).optional(),
	options: z.array(drillOption).min(2).max(4),
});
const drillRule = z.strictObject({
	key: itemKey,
	label: line(80),
	/** Met when every tag here is among the run's hits. */
	needs: z.array(itemKey).min(1).max(3),
	yes: line(200),
	no: line(200),
});
const drillPanel = z.strictObject({
	/** A series key of the drill's dataset. */
	series: itemKey,
	label: line(40).optional(),
	threshold: z
		.strictObject({
			value: z.number(),
			label: line(24),
			badWhen: z.enum(["above", "below"]),
		})
		.optional(),
});
/** An incident drill: an alert, panels over a dataset, branching steps and a rubric (ST4). */
export const drillProps = z.strictObject({
	...common,
	title: line(120),
	/** The primary source of the rubric and the general claims. */
	source: id,
	/** A study_datasets row of kind "series". */
	dataset: id,
	alert: z.strictObject({
		name: line(80),
		severity: z.enum(["page", "ticket"]),
		summary: line(300),
		firedAt: clock,
	}),
	panels: z.array(drillPanel).min(1).max(4),
	/** Show the dataset's log lines under the panels. */
	log: z.boolean().optional(),
	/** steps[0] is the start. */
	steps: z.array(drillStep).min(2).max(10),
	rubric: z.array(drillRule).min(2).max(6),
	/** Live cards of the page's topic, held out of sessions until the drill is finished once. */
	cards: z.array(id).max(5).optional(),
});

/** A flow diagram, laid out by `layoutDiagram` (ST4). */
export const diagramProps = z.strictObject({
	...common,
	title: line(120),
	/** Primary: it states how a system works. */
	source: id,
	/** The one layout in ST4; the field leaves room for "sequence". */
	layout: z.literal("flow"),
	zones: z
		.array(z.strictObject({ key: itemKey, label: line(24) }))
		.min(2)
		.max(3)
		.optional(),
	nodes: z
		.array(
			z.strictObject({
				key: itemKey,
				label: line(24),
				note: line(32).optional(),
				emphasis: z.boolean().optional(),
				zone: itemKey.optional(),
			}),
		)
		.min(2)
		.max(14),
	edges: z
		.array(
			z.strictObject({
				from: itemKey,
				to: itemKey,
				label: line(24).optional(),
				/** alt: dashed, in the warn colour. */
				style: z.enum(["main", "alt"]).optional(),
				/** A numbered marker on the wire. */
				step: z.number().int().min(1).max(9).optional(),
				/** A return edge (a loop), left out of the layering. */
				back: z.boolean().optional(),
			}),
		)
		.min(1)
		.max(20),
	/** The text of markers 1..n. */
	steps: z.array(line(240)).min(1).max(9).optional(),
	legend: z
		.strictObject({ main: line(60), alt: line(60).optional() })
		.optional(),
});

export type PageProps = z.infer<typeof pageProps>;
export type SummaryProps = z.infer<typeof summaryProps>;
export type SourcesProps = z.infer<typeof sourcesProps>;
export type DeckProps = z.infer<typeof deckProps>;
export type CheckProps = z.infer<typeof checkProps>;
export type ClipProps = z.infer<typeof clipProps>;
export type CheckContent = z.infer<typeof checkContent>;
export type CheckBlockContent = z.infer<typeof checkBlockContent>;
export type PlaylistClip = z.infer<typeof playlistClip>;
export type PlaylistProps = z.infer<typeof playlistProps>;
export type ReadingProps = z.infer<typeof readingProps>;
export type Why = z.infer<typeof why>;
export type DrillProps = z.infer<typeof drillProps>;
export type DrillStep = z.infer<typeof drillStep>;
export type DiagramProps = z.infer<typeof diagramProps>;

export const pageCatalog = defineCatalog(documentSchema, {
	components: {
		Page: {
			props: pageProps,
			slots: ["default"],
			description:
				"The root of a study page: its topic and title. Its children are the blocks, in order.",
		},
		Summary: {
			props: summaryProps,
			slots: [],
			description:
				'Up to three lines: what an interviewer wants to hear. Title defaults to "What an interviewer wants to hear".',
		},
		Sources: {
			props: sourcesProps,
			slots: [],
			description:
				"The page's citations, by study source ID. Every source a check, clip, playlist, reading, drill, diagram, card or source ref uses must be listed here.",
		},
		Deck: {
			props: deckProps,
			slots: [],
			description:
				"Flash cards, by study card ID (create them first with study.addCards). They join the review queue.",
		},
		Check: {
			props: checkProps,
			slots: [],
			description:
				"A question with a machine-checked answer, in six kinds: choice (exactly one correct option, by index), numeric (value, absolute tolerance, fixed unit), order (items written in the right order), sql (a dataset of kind sql; the user writes a query; expected result, a reference solution and 1 to 3 pitfalls, wrong queries with a hint each, that the save must prove wrong), manifest (a broken Kubernetes YAML starter, the fixed solution and 2 to 8 declarative assertions the solution must pass and the starter must not) or shell (a dataset of kind shell, a simulated terminal; the user types a short answer found by investigating; accepted answers and a solution of commands whose output shows the first). Its source must be primary.",
		},
		Clip: {
			props: clipProps,
			slots: [],
			description:
				"A span of a FOSDEM talk (2025 or later, when FOSDEM started publishing subtitles): start and end in whole seconds, at most 6 minutes, cut from the talk's subtitles (study.transcript), with a one-sentence takeaway of what the speaker explains. Its source is the talk page https://archive.fosdem.org/<year>/schedule/event/<slug> (curated); room is the room segment study.transcript returns (never guessed) and speakers are as the talk page names them. The app builds the video addresses and FOSDEM's attribution.",
		},
		Playlist: {
			props: playlistProps,
			slots: [],
			description:
				'Clips of FOSDEM talks (each as a Clip, without topic and why) in one of three modes. "stops": one clip of at most 15 minutes that pauses at each stop (1 to 8, at a second strictly inside the clip, in order, at least 20 s apart, with no more than 6 minutes without a stop from start to end) and asks its check. "per-clip": 2 to 8 items of at most 6 minutes, each with 1 to 3 checks, unlocked in order. "plain": 2 to 10 items of at most 6 minutes to watch, no checks. At most 45 minutes of video. Every key (items, stops, checks) is unique within the block and stays the same across versions. An item may have its own why. Checks cite a primary source; clip sources follow the Clip rules.',
		},
		Reading: {
			props: readingProps,
			slots: [],
			description:
				"A short verbatim passage (200 to 1200 characters) of a talk transcript published on InfoQ (https://www.infoq.com/presentations/<slug>), with 1 to 3 checks answerable from the passage alone. Its source is that page (curated). At most 3 readings per page, at most 2 per source per page, at most 2000 characters quoted from one source on a page and 3000 across all pages. Reading checks do not count toward mastery. The caps count the passage only: the prompts, explanations and note are the writer's own words and never quote the transcript beyond a few words.",
		},
		Drill: {
			props: drillProps,
			slots: [],
			description:
				"An incident drill: an alert, 1 to 4 panels drawing series of a dataset (study.putDataset first), and steps of 2 to 4 options each. An option's next names the following step; left out, the drill ends. A run's hits are the union of its options' hits; a rubric rule is met when all its needs are hit, and the score is the rules met. Every run from steps[0] ends within 6 decisions; the best run scores full and at least one scores less; good moves earn every rule and a bad move costs one. Its cards are live cards of the topic, held out of sessions until the drill is finished once. Its source is primary.",
		},
		Diagram: {
			props: diagramProps,
			slots: [],
			description:
				'A flow diagram the app lays out (layout "flow"): nodes in reading order, edges between them (back: a return edge, at most 2), optional zones (2 or 3, in flow order, every node in one), step markers 1..n with a steps line each. At most 6 layers, 3 nodes per layer and 2 crossings; every node has an edge. Its source is primary.',
		},
	},
	actions: {},
});

const leafChildren = z.array(z.string()).optional();
function blockElement<T extends string, P extends z.ZodType>(
	type: T,
	props: P,
) {
	// `children` is allowed by the shape so that the rule layer can say
	// `nested_block` in its own words.
	return z.strictObject({
		type: z.literal(type),
		props,
		children: leafChildren,
	});
}

export const pageElementSchema = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("Page"),
		props: pageProps,
		children: z.array(blockKey).min(1).max(limits.children),
	}),
	blockElement("Summary", summaryProps),
	blockElement("Sources", sourcesProps),
	blockElement("Deck", deckProps),
	blockElement("Check", checkProps),
	blockElement("Clip", clipProps),
	blockElement("Playlist", playlistProps),
	blockElement("Reading", readingProps),
	blockElement("Drill", drillProps),
	blockElement("Diagram", diagramProps),
]);

/** The stored shape of a study page; `study.catalog` returns its JSON Schema. */
export const pageShape = z.strictObject({
	root: blockKey,
	elements: z
		.record(blockKey, pageElementSchema)
		.refine((elements) => Object.keys(elements).length <= limits.elements, {
			message: `Too big: expected at most ${limits.elements} elements`,
		})
		.meta({ maxProperties: limits.elements }),
});

export type PageElement = z.infer<typeof pageElementSchema>;
export type PageDocument = z.infer<typeof pageShape>;

export type PageCheckResult =
	| { ok: true; document: PageDocument }
	| { ok: false; problems: PageProblem[] };

function pointer(path: readonly PropertyKey[]): string {
	return `/${path.map(String).join("/")}`;
}

/** Checks a study page; never throws. */
export function checkPage(input: unknown): PageCheckResult {
	try {
		return checkPageDocument(input);
	} catch {
		return {
			ok: false,
			problems: [
				problem(
					"invalid_block",
					"/",
					"the page could not be checked; it is too large or too deeply nested",
				),
			],
		};
	}
}

/**
 * A stored page's document by its shape alone (the JSON Schema of every
 * block), without the gates `checkPage` runs on a write. The web reads the
 * pages the API already checked with it, so the manifest gate's YAML parser
 * stays out of the page's main bundle.
 */
export function readPage(input: unknown): PageCheckResult {
	const strict = pageShape.safeParse(input);
	if (!strict.success) {
		return {
			ok: false,
			problems: strict.error.issues.map((issue) => {
				const [first, , third] = issue.path;
				const unknown =
					first === "elements" && issue.path.length === 3 && third === "type";
				return problem(
					unknown ? "unknown_block" : "invalid_block",
					pointer(issue.path),
					unknown
						? `${String(issue.path[1])} is not a study block (${issue.message})`
						: issue.message,
				);
			}),
		};
	}
	return { ok: true, document: input as PageDocument };
}

function checkPageDocument(input: unknown): PageCheckResult {
	const read = readPage(input);
	if (!read.ok) return read;
	const document = read.document;
	const problems: PageProblem[] = walk(document).map((error) => {
		const code = error.message.split(":")[0] ?? "invalid_block";
		return { code, path: error.path, message: error.message };
	});
	const library = pageCatalog.validate(document);
	for (const issue of library.error?.issues ?? []) {
		problems.push(problem("invalid_block", pointer(issue.path), issue.message));
	}
	problems.push(...pageRules(document));
	return problems.length === 0
		? { ok: true, document }
		: { ok: false, problems };
}

const sameText = (text: string) => text.trim().toLowerCase();

/** The index of the first repeated value, or -1. */
function firstRepeat<T>(values: readonly T[]): number {
	const seen = new Set<T>();
	for (const [i, value] of values.entries()) {
		if (seen.has(value)) return i;
		seen.add(value);
	}
	return -1;
}

function pageRules(document: PageDocument): PageProblem[] {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));
	const root = document.elements[document.root];
	if (document.root !== "page" || root?.type !== "Page") {
		add(
			"root_not_page",
			"/root",
			'the root must be the element "page" of type Page',
		);
	}
	const topic = root?.type === "Page" ? root.props.topic : undefined;
	if (root?.type === "Page" && root.children.length > PAGE_BLOCKS_MAX) {
		add(
			"too_many_blocks",
			`/elements/${document.root}/children`,
			`a page holds at most ${PAGE_BLOCKS_MAX} blocks, not ${root.children.length}`,
		);
	}
	const counts = { Summary: 0, Sources: 0 };
	let readings = 0;
	let engineChecks = 0;
	for (const [key, element] of Object.entries(document.elements)) {
		const at = `/elements/${key}`;
		if (key === document.root) continue;
		if (element.type === "Page") {
			add("nested_block", at, `"${key}": a page has one Page, its root`);
			continue;
		}
		if (element.children && element.children.length > 0) {
			add(
				"nested_block",
				`${at}/children`,
				`"${key}": a block has no children; only the page lists blocks`,
			);
		}
		if (element.type === "Summary" || element.type === "Sources") {
			counts[element.type] += 1;
			if (counts[element.type] === 2) {
				add(
					"duplicate_block",
					at,
					`a page has at most one ${element.type} block`,
				);
			}
		}
		if (element.type !== "Sources") {
			const props = element.props;
			if (topic !== undefined && props.topic !== topic) {
				add(
					"block_topic_mismatch",
					`${at}/props/topic`,
					`"${key}" is about "${props.topic}" but the page is about "${topic}"`,
				);
			}
			const ref = parseRef(props.why.ref);
			if (
				(ref?.kind === "demand" ||
					ref?.kind === "weakness" ||
					ref?.kind === "debrief") &&
				ref.topic !== props.topic
			) {
				add(
					"ref_topic_mismatch",
					`${at}/props/why/ref`,
					`"${props.why.ref}" names another topic than the block's "${props.topic}"`,
				);
			}
			if (element.type === "Playlist" && element.props.mode !== "stops") {
				element.props.items.forEach((item, i) => {
					const own = item.why ? parseRef(item.why.ref) : null;
					if (
						(own?.kind === "demand" ||
							own?.kind === "weakness" ||
							own?.kind === "debrief") &&
						own.topic !== props.topic
					) {
						add(
							"ref_topic_mismatch",
							`${at}/props/items/${i}/why/ref`,
							`"${item.why?.ref}" names another topic than the block's "${props.topic}"`,
						);
					}
				});
			}
		}
		switch (element.type) {
			case "Sources": {
				const i = firstRepeat(element.props.items);
				if (i >= 0) {
					add(
						"duplicate_item",
						`${at}/props/items/${i}`,
						`source ${element.props.items[i]} is listed twice`,
					);
				}
				break;
			}
			case "Deck": {
				const i = firstRepeat(element.props.cards);
				if (i >= 0) {
					add(
						"duplicate_item",
						`${at}/props/cards/${i}`,
						`card ${element.props.cards[i]} is listed twice`,
					);
				}
				break;
			}
			case "Clip":
				problems.push(
					...clipRange(`${at}/props`, element.props, CLIP_SECONDS_MAX),
				);
				break;
			case "Check":
				if (
					(ENGINE_CHECK_KINDS as readonly string[]).includes(element.props.kind)
				) {
					engineChecks += 1;
					if (engineChecks === ENGINE_CHECKS_MAX + 1) {
						add(
							"too_many_engine_checks",
							at,
							`a page holds at most ${ENGINE_CHECKS_MAX} sql checks`,
						);
					}
				}
				problems.push(...checkRules(`${at}/props`, key, element.props));
				break;
			case "Playlist":
				problems.push(...playlistRules(`${at}/props`, key, element.props));
				break;
			case "Reading":
				readings += 1;
				if (readings === READINGS_PER_PAGE_MAX + 1) {
					add(
						"too_many_readings",
						at,
						`a page holds at most ${READINGS_PER_PAGE_MAX} Reading blocks`,
					);
				}
				problems.push(...readingRules(`${at}/props`, key, element.props));
				break;
			case "Drill":
				problems.push(...drillRules(`${at}/props`, element.props));
				break;
			case "Diagram":
				problems.push(...diagramRules(`${at}/props`, element.props));
				break;
		}
	}
	return problems;
}

/** A clip's range: `end` after `start`, and at most `max` seconds. */
export function clipRange(
	at: string,
	clip: { start: number; end: number },
	max: number,
): PageProblem[] {
	const { start, end } = clip;
	if (end <= start)
		return [
			problem(
				"clip_bad_range",
				`${at}/end`,
				`end (${end}) must be after start (${start})`,
			),
		];
	if (end - start > max)
		return [
			problem(
				"clip_too_long",
				`${at}/end`,
				`this clip lasts at most ${max} seconds, not ${end - start}`,
			),
		];
	return [];
}

/**
 * The rules of one check at `at` (a Check block's props, or a playlist's or
 * a reading's check): options and items that read the same, a numeric
 * tolerance, the structure of a hands-on kind, and its own right answer
 * passing its checker (L10). `label` names it in messages. A `sql` check's
 * reference is proved by the engine in `packages/study`, not here.
 */
export function checkRules(
	at: string,
	label: string,
	props: CheckBlockContent,
): PageProblem[] {
	const problems: PageProblem[] = [];
	switch (props.kind) {
		case "choice": {
			const i = firstRepeat(props.options.map(sameText));
			if (i >= 0) {
				problems.push(
					problem(
						"duplicate_options",
						`${at}/options/${i}`,
						`option ${i} repeats another option`,
					),
				);
			}
			break;
		}
		case "order": {
			const i = firstRepeat(props.items.map(sameText));
			if (i >= 0) {
				problems.push(
					problem(
						"duplicate_items",
						`${at}/items/${i}`,
						`item ${i} repeats another item`,
					),
				);
			}
			break;
		}
		case "numeric": {
			const { value, tolerance } = props.answer;
			const widest = value === 0 ? 0.01 : Math.abs(value) * 0.1;
			if (tolerance > widest) {
				problems.push(
					problem(
						"tolerance_too_wide",
						`${at}/answer/tolerance`,
						`the tolerance is at most ${value === 0 ? "0.01 when the value is 0" : "10% of the value"} (${widest}), not ${tolerance}`,
					),
				);
			}
			break;
		}
		case "sql":
			return sqlCheckRules(at, props);
		case "manifest":
			// Its reference is the solution, graded here with every failing key named.
			return manifestRules(at, props);
		case "shell":
			problems.push(...shellCheckRules(at, props));
			break;
	}
	const verdict = gradeCheck(props, referenceAnswer(props));
	if (!("correct" in verdict) || !verdict.correct) {
		problems.push(
			problem(
				"reference_fails",
				at,
				`"${label}": its own right answer is not graded correct${"invalid" in verdict ? ` (${verdict.invalid})` : ""}`,
			),
		);
	}
	return problems;
}
