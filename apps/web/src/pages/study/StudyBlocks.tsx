// Draws a stored study page with json-render (ST2), as Blocks.tsx draws a
// chat document: a registry over `pageCatalog`, the provider and the
// renderer. A json-render component sees only its props, so each block's key
// is added to its props here, and the page's data (cards, sources, chips,
// the answer handler) comes through a React context.

import {
	type Answer,
	attemptKey,
	type PageDocument,
	type PartResult,
	type PlaylistProps,
	pageCatalog,
	type Verdict,
} from "@exporter/blocks";
import type { StudyPage } from "@exporter/contract";
import {
	type Components,
	defineRegistry,
	JSONUIProvider,
	Renderer,
} from "@json-render/react";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { ExternalLink } from "../../components/ui.tsx";
import { hashOf } from "../../route.ts";
import { DiagramBlock } from "./diagram.tsx";
import { DrillLauncher } from "./drill.tsx";
import {
	ExerciseItem,
	loadDraft,
	type RunOutput,
	saveDraft,
} from "./exercise.tsx";
import { StarButton } from "./home/stars.tsx";
import {
	CheckItem,
	ClipItem,
	MiniCard,
	type Submit,
	WhyChips,
} from "./items.tsx";
import { type PartAnswer, PlaylistBlock } from "./playlist.tsx";
import { ReadingBlock } from "./reading.tsx";

export type PageData = Pick<
	StudyPage,
	| "cards"
	| "sources"
	| "why"
	| "changed"
	| "lastAttempts"
	| "videos"
	| "datasets"
	| "sqlExercises"
> & {
	topic: string;
	now: Date;
	/**
	 * Sends a topic page answer (no session); resolves to the recorded
	 * verdict. `item` is the part of a block: a stop, a playlist or reading
	 * check, or a plain playlist item (with a clip answer).
	 */
	answer: (
		block: string,
		answer: Answer | PartAnswer,
		item?: string,
	) => Promise<Verdict | null>;
	/** Runs a query on a sql check (`study.runExercise`): the user's rows, not graded. */
	run: (block: string, query: string) => Promise<RunOutput>;
};

const PageContext = createContext<PageData | null>(null);

function usePage(): PageData {
	const page = useContext(PageContext);
	if (page === null) throw new Error("a study block outside its page");
	return page;
}

/** The key json-render does not hand a component, put in its props. */
function keyOf(props: unknown): string {
	return (props as { blockKey?: string }).blockKey ?? "";
}

function withKeys(document: PageDocument): PageDocument {
	const elements: Record<string, unknown> = {};
	for (const [key, element] of Object.entries(document.elements)) {
		elements[key] = { ...element, props: { ...element.props, blockKey: key } };
	}
	return { ...document, elements } as PageDocument;
}

/** A block: its faint type label in the margin (on wide screens), then its body. */
function Block({
	blockKey,
	label,
	starTitle,
	children,
}: {
	blockKey: string;
	label: string;
	/** A piece a person can star (entry `<topic>/<key>`) is given its title. */
	starTitle?: string;
	children: ReactNode;
}) {
	const page = usePage();
	const changed = page.changed.includes(blockKey);
	const labelNode = (
		<span className={changed ? "st-block-label changed" : "st-block-label"}>
			{label}
		</span>
	);
	return (
		<section
			className={starTitle === undefined ? "st-block" : "st-block has-star"}
			id={`block-${blockKey}`}
			data-block={blockKey}
			tabIndex={-1}
		>
			{starTitle === undefined ? (
				labelNode
			) : (
				<div className="st-block-bar">
					{labelNode}
					<StarButton
						entryId={`${page.topic}/${blockKey}`}
						title={starTitle}
						starred={false}
					/>
				</div>
			)}
			{children}
		</section>
	);
}

/** The latest answers to a playlist's parts, by item key (`attemptKey` in lastAttempts): its stops, its per-clip checks or its plain items. */
function partsOf(
	page: PageData,
	block: string,
	props: PlaylistProps,
): Record<string, PartResult> {
	const items =
		props.mode === "stops"
			? props.stops.map((s) => s.key)
			: props.mode === "per-clip"
				? props.items.flatMap((i) => i.checks.map((c) => c.key))
				: props.items.map((i) => i.key);
	const parts: Record<string, PartResult> = {};
	for (const item of items) {
		const attempt = page.lastAttempts[attemptKey(block, item)];
		if (attempt === undefined) continue;
		parts[item] =
			attempt.watched === undefined
				? { correct: attempt.correct }
				: { correct: attempt.correct, watched: attempt.watched };
	}
	return parts;
}

function chipsOf(page: PageData, key: string) {
	const chip = page.why[key];
	return chip ? [chip] : [];
}

/** Where each source is used on the page, for the Sources list. */
function usesOf(document: PageDocument, page: PageData): Map<number, string[]> {
	const uses = new Map<number, string[]>();
	const add = (id: number, what: string) => {
		const list = uses.get(id) ?? [];
		if (!list.includes(what)) list.push(what);
		uses.set(id, list);
	};
	const root = document.elements[document.root];
	let checks = 0;
	for (const key of root?.children ?? []) {
		const element = document.elements[key];
		if (element === undefined) continue;
		if (element.type === "Check") {
			checks += 1;
			add(element.props.source, `check ${checks}`);
		}
		if (element.type === "Clip") add(element.props.source, "clip");
		if (element.type === "Drill") add(element.props.source, "drill");
		if (element.type === "Diagram") add(element.props.source, "diagram");
		if (element.type === "Reading") add(element.props.source, "reading");
		if (element.type === "Playlist") {
			const p = element.props;
			const parts =
				p.mode === "stops"
					? [p.clip.source, ...p.stops.map((s) => s.source)]
					: p.items.flatMap((i) => [
							i.clip.source,
							...("checks" in i ? i.checks.map((c) => c.source) : []),
						]);
			for (const id of parts) add(id, "playlist");
		}
		if (element.type === "Deck") {
			for (const id of element.props.cards) {
				const card = page.cards[String(id)];
				if (card) add(card.sourceId, "deck");
			}
		}
	}
	return uses;
}

const components: Components<typeof pageCatalog> = {
	Page: ({ children }) => <div className="st-blocks">{children}</div>,
	Summary: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		return (
			<Block blockKey={key} label="summary">
				<h3>
					{props.title ?? "What an interviewer wants to hear"}
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<ul className="st-summary-lines">
					{props.lines.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			</Block>
		);
	},
	Deck: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		const cards = props.cards
			.map((id) => page.cards[String(id)])
			.filter((card) => card !== undefined);
		const due = cards.filter(
			(card) =>
				card.state !== "new" && Date.parse(card.due) <= page.now.getTime(),
		).length;
		return (
			<Block
				blockKey={key}
				label="deck"
				starTitle={props.title ?? "Cards in this topic"}
			>
				<h3>
					{props.title ?? "Cards in this topic"}
					<span className="st-count">
						{cards.length} {cards.length === 1 ? "card" : "cards"}
						{due > 0 ? `, ${due} due` : ""}
					</span>
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<div className="st-deck">
					{cards.map((card) => (
						<MiniCard key={card.id} card={card} now={page.now} />
					))}
				</div>
			</Block>
		);
	},
	Check: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		const last = page.lastAttempts[key];
		const lastLine = last && (
			<p className="st-last">
				Last answered {last.correct ? "right" : "wrong"},{" "}
				{new Date(last.at).toLocaleDateString(undefined, {
					day: "numeric",
					month: "short",
				})}
				.
			</p>
		);
		if (
			props.kind === "sql" ||
			props.kind === "manifest" ||
			props.kind === "shell"
		) {
			const dataset =
				props.kind === "manifest"
					? null
					: (page.datasets[String(props.dataset)]?.data ?? null);
			return (
				<Block
					blockKey={key}
					label={`exercise · ${props.kind}`}
					starTitle={props.prompt}
				>
					<ExerciseItem
						blockKey={key}
						topic={page.topic}
						props={props}
						dataset={dataset}
						switchedOff={props.kind === "sql" && !page.sqlExercises}
						why={chipsOf(page, key)}
						mode="page"
						draft={loadDraft(localStorage, page.topic, key)}
						onDraft={(draft) => saveDraft(localStorage, page.topic, key, draft)}
						submit={(answer) => page.answer(key, answer)}
						run={(query) => page.run(key, query)}
					/>
					{lastLine}
				</Block>
			);
		}
		const submit: Submit = (answer) => page.answer(key, answer);
		return (
			<Block
				blockKey={key}
				label={`check · ${props.kind}`}
				starTitle={props.prompt}
			>
				<CheckItem
					blockKey={key}
					topic={page.topic}
					props={props}
					why={chipsOf(page, key)}
					mode="page"
					submit={submit}
				/>
				{lastLine}
			</Block>
		);
	},
	Clip: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		const source = page.sources[String(props.source)] ?? null;
		return (
			<Block blockKey={key} label="clip" starTitle={props.title}>
				<h3>
					{props.title}
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<ClipItem
					props={props}
					video={page.videos[key] ?? null}
					source={source}
					why={[]}
					mode="page"
				/>
			</Block>
		);
	},
	Drill: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		const last = page.lastAttempts[key];
		return (
			<Block blockKey={key} label="drill" starTitle={props.title}>
				<h3>
					{props.title}
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<DrillLauncher
					props={props}
					href={hashOf(`study/drill/${page.topic}`, { block: key })}
					last={last?.score ? { ...last.score, at: String(last.at) } : null}
				/>
			</Block>
		);
	},
	Diagram: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		return (
			<Block blockKey={key} label="diagram" starTitle={props.title}>
				<h3>
					{props.title}
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<DiagramBlock props={props} />
			</Block>
		);
	},
	Playlist: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		const seconds =
			props.mode === "stops"
				? props.clip.end - props.clip.start
				: props.items.reduce((sum, i) => sum + i.clip.end - i.clip.start, 0);
		const count =
			props.mode === "stops"
				? `${props.stops.length} ${props.stops.length === 1 ? "stop" : "stops"}`
				: `${props.items.length} clips`;
		return (
			<Block
				blockKey={key}
				label={`playlist · ${props.mode}`}
				starTitle={props.title}
			>
				<h3>
					{props.title}
					<span className="st-count">
						{count}, {Math.max(1, Math.round(seconds / 60))} min
					</span>
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<PlaylistBlock
					topic={page.topic}
					blockKey={key}
					props={props}
					videos={page.videos}
					latest={partsOf(page, key, props)}
					submit={(item, answer) => page.answer(key, answer, item)}
				/>
			</Block>
		);
	},
	Reading: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		return (
			<Block blockKey={key} label="reading" starTitle={props.title}>
				<h3>
					{props.title}
					<WhyChips chips={chipsOf(page, key)} />
				</h3>
				<ReadingBlock
					topic={page.topic}
					blockKey={key}
					props={props}
					source={page.sources[String(props.source)] ?? null}
					submit={(item, answer) => page.answer(key, answer, item)}
				/>
			</Block>
		);
	},
	Sources: ({ props }) => {
		const page = usePage();
		const key = keyOf(props);
		const document = useContext(DocumentContext);
		const uses = document ? usesOf(document, page) : new Map();
		return (
			<Block blockKey={key} label="sources">
				<h3>Sources</h3>
				<ul className="st-sources">
					{props.items.map((id) => {
						const source = page.sources[String(id)];
						return (
							<li key={id} className="st-source">
								{source ? (
									<ExternalLink href={source.url}>{source.title}</ExternalLink>
								) : (
									<span className="st-muted">Source {id}</span>
								)}
								<span>
									{[source?.tier, ...(uses.get(id) ?? [])]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</li>
						);
					})}
				</ul>
			</Block>
		);
	},
};

const DocumentContext = createContext<PageDocument | null>(null);

const { registry } = defineRegistry(pageCatalog, { components, actions: {} });

/** A checked study page document, drawn block by block. */
export function StudyBlocks({
	document,
	data,
}: {
	document: PageDocument;
	data: PageData;
}) {
	const spec = useMemo(() => withKeys(document), [document]);
	return (
		<PageContext.Provider value={data}>
			<DocumentContext.Provider value={document}>
				<JSONUIProvider registry={registry}>
					<Renderer spec={spec} registry={registry} />
				</JSONUIProvider>
			</DocumentContext.Provider>
		</PageContext.Provider>
	);
}
