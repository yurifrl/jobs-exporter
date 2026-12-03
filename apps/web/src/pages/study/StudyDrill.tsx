// A drill's own screen (`#study/drill/<slug>?block=<key>`, ST4): the wide
// page of `drill.html`, opened from the drill's block on its topic page. The
// run is sent with no session when it ends; "Run it again" starts over.

import {
	checkPage,
	type DrillProps,
	type DrillVerdict,
	type SeriesDataset,
} from "@exporter/blocks";
import type { StudyPage } from "@exporter/contract";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { client } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { hashOf } from "../../route.ts";
import {
	type DrillCard,
	DrillRun,
	decisionsText,
	drillMinutes,
} from "./drill.tsx";
import type { ItemHandle } from "./items.tsx";
import { WhyChips } from "./items.tsx";
import { type DrillProgress, keyAction, type Phase } from "./session.ts";
import "./study.css";

export function StudyDrill({ slug, block }: { slug: string; block: string }) {
	const load = useCallback(() => client.study.getPage({ topic: slug }), [slug]);
	const page = useLoad(load);
	const back = hashOf(`study/topic/${slug}`);
	return (
		<div className="st-root">
			<div className="st-page">
				<p className="st-back">
					<a href={back}>← {page.data?.topic.title ?? "Topic"}</a>
				</p>
				<LoadGate loaded={page} what="the drill">
					{(data) => <DrillScreen page={data} block={block} back={back} />}
				</LoadGate>
			</div>
		</div>
	);
}

/** The drill block's props and the page's deck cards, from the checked page; null props when the block is not a drill. */
function drillOf(
	page: StudyPage,
	block: string,
): { props: DrillProps | null; inDeck: Set<number> } {
	const checked = checkPage(page.document);
	const inDeck = new Set<number>();
	if (!checked.ok) return { props: null, inDeck };
	let props: DrillProps | null = null;
	for (const [key, element] of Object.entries(checked.document.elements)) {
		if (element.type === "Deck")
			for (const id of element.props.cards) inDeck.add(id);
		if (element.type === "Drill" && key === block) props = element.props;
	}
	return { props, inDeck };
}

function fresh(): DrillProgress {
	return { choices: [], step: 0, startedAt: Date.now() };
}

function DrillScreen({
	page,
	block,
	back,
}: {
	page: StudyPage;
	block: string;
	back: string;
}) {
	const { props, inDeck } = useMemo(() => drillOf(page, block), [page, block]);
	const [progress, setProgress] = useState<DrillProgress>(fresh);
	const [run, setRun] = useState(0);
	const [phase, setPhase] = useState<Phase>("ask");
	const handle = useRef<ItemHandle>(null);

	// The keyboard: A to D or 1 to 4 pick a move, Enter goes on.
	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.isContentEditable ||
					/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
			)
				return;
			if (
				target &&
				/^(BUTTON|A|SUMMARY)$/.test(target.tagName) &&
				(event.key === "Enter" || event.key === " ")
			)
				return;
			const action = keyAction({ kind: "drill" }, phase, event.key);
			if (action === null || action.type === "end") return;
			event.preventDefault();
			handle.current?.act(action);
		}
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [phase]);

	if (props === null) {
		return (
			<p className="st-empty">
				This topic has no drill called {block}.{" "}
				<a href={back}>Back to the topic</a>
			</p>
		);
	}
	const dataset = (page.datasets[String(props.dataset)]?.data ??
		null) as SeriesDataset | null;
	const cards: DrillCard[] = (props.cards ?? []).flatMap((id) => {
		const card = page.cards[String(id)];
		return card ? [{ id, front: card.front, inDeck: inDeck.has(id) }] : [];
	});
	const chip = page.why[block];

	return (
		<>
			<header className="st-drill-head">
				<div className="st-eyebrow">
					Incident drill · {decisionsText(props)} · about {drillMinutes(props)}{" "}
					minutes
				</div>
				<h1>{props.title}</h1>
				<WhyChips chips={chip ? [chip] : []} />
			</header>
			<DrillRun
				key={run}
				ref={handle}
				topic={page.topic.slug}
				blockKey={block}
				props={props}
				dataset={dataset}
				cards={cards}
				why={[]}
				mode="screen"
				progress={progress}
				onProgress={setProgress}
				onPhase={setPhase}
				submit={async (choices, durationMs) => {
					const result = await client.study.answer({
						topic: page.topic.slug,
						block,
						answer: { kind: "drill", choices },
						version: page.version,
						durationMs,
					});
					return result.verdict as DrillVerdict | null;
				}}
				onAgain={() => {
					setProgress(fresh());
					setRun((n) => n + 1);
					window.scrollTo({ top: 0 });
				}}
				backHref={back}
			/>
		</>
	);
}
