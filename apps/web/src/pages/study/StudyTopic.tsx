// A topic page (`#study/topic/<slug>`): its header, then the stored page
// document drawn block by block. Answers here are sent with no session and
// shown inline; a clip plays and records nothing, and a plain playlist's
// tick records its clip watched.

import { readPage, type Verdict } from "@exporter/blocks";
import type { Chip, StudyPage } from "@exporter/contract";
import { useCallback, useMemo } from "react";
import { client } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { WhyChips } from "./items.tsx";
import { StudyBlocks } from "./StudyBlocks.tsx";
import "./study.css";

const WRITER: Record<StudyPage["writtenBy"], string> = {
	page: "you",
	cli: "the CLI",
	chat: "the chat",
	mcp: "an agent through MCP",
	schedule: "a schedule",
	agent: "the study agent",
};

/** "2 days ago", "3 hours ago", "just now". */
export function ago(iso: string, now: Date): string {
	const minutes = Math.round((now.getTime() - Date.parse(iso)) / 60_000);
	if (minutes < 2) return "just now";
	if (minutes < 60) return `${minutes} minutes ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
	const days = Math.round(hours / 24);
	return days === 1 ? "yesterday" : `${days} days ago`;
}

/** The page's chips that are about the topic (not a source), each once. */
function topicChips(why: Record<string, Chip>): Chip[] {
	const seen = new Set<string>();
	const chips: Chip[] = [];
	for (const chip of Object.values(why)) {
		if (chip.kind === "source" || seen.has(chip.text)) continue;
		seen.add(chip.text);
		chips.push(chip);
	}
	return chips;
}

export function StudyTopic({ slug }: { slug: string }) {
	const load = useCallback(() => client.study.getPage({ topic: slug }), [slug]);
	const page = useLoad(load);
	return (
		<div className="st-root">
			<div className="st-page narrow">
				<p className="st-back">
					<a href="#study">← Study</a>
				</p>
				<LoadGate loaded={page} what="the topic page">
					{(data) => <TopicBody page={data} />}
				</LoadGate>
			</div>
		</div>
	);
}

function TopicBody({ page }: { page: StudyPage }) {
	const now = useMemo(() => new Date(), []);
	const checked = useMemo(() => readPage(page.document), [page.document]);
	const answer = useCallback(
		async (
			block: string,
			given: Parameters<typeof client.study.answer>[0]["answer"],
			item?: string,
		) => {
			const result = await client.study.answer({
				topic: page.topic.slug,
				block,
				...(item === undefined ? {} : { item }),
				answer: given,
				version: page.version,
			});
			return result.verdict as Verdict | null;
		},
		[page.topic.slug, page.version],
	);
	const run = useCallback(
		(block: string, query: string) =>
			client.study.runExercise({
				topic: page.topic.slug,
				block,
				query,
				version: page.version,
			}),
		[page.topic.slug, page.version],
	);
	const changed = page.changed.length;
	const blocks = checked.ok
		? (checked.document.elements[checked.document.root]?.children?.length ?? 0)
		: 0;
	return (
		<>
			<header className="st-topic-head">
				<div className="st-eyebrow">Topic · version {page.version}</div>
				<h1>{page.topic.title}</h1>
				<WhyChips chips={topicChips(page.why)} />
				<p className="st-agent-note">
					<span className="st-dot" />
					Updated by {WRITER[page.writtenBy]} {ago(page.updatedAt, now)}
					{page.version > 1 && changed > 0
						? `, ${changed} ${changed === 1 ? "block" : "blocks"} changed.`
						: `, ${blocks} ${blocks === 1 ? "block" : "blocks"}.`}
				</p>
			</header>
			{checked.ok ? (
				<StudyBlocks
					document={checked.document}
					data={{
						topic: page.topic.slug,
						cards: page.cards,
						sources: page.sources,
						why: page.why,
						changed: page.version > 1 ? page.changed : [],
						lastAttempts: page.lastAttempts,
						videos: page.videos,
						datasets: page.datasets,
						sqlExercises: page.sqlExercises,
						now,
						answer,
						run,
					}}
				/>
			) : (
				<div className="error-note" role="alert">
					<p>This page could not be drawn:</p>
					<ul>
						{checked.problems.map((p) => (
							<li key={`${p.path}:${p.code}`}>{p.message}</li>
						))}
					</ul>
				</div>
			)}
		</>
	);
}
