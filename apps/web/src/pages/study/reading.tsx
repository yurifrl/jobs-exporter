// A reading (ST4, L30, L37): a short verbatim passage of a talk transcript
// published on InfoQ, quoted with its attribution and a link to watch the
// talk, and 1 to 3 questions about the passage itself. On a topic page the
// questions sit under the passage; in the session they come one at a time.
// Reading answers are recorded but do not count toward mastery.

import type { ReadingProps } from "@exporter/blocks";
import type { SessionItem, SourceView } from "@exporter/contract";
import type { Ref } from "react";
import { ExternalLink } from "../../components/ui.tsx";
import {
	CheckItem,
	CheckSequence,
	FlagButton,
	type ItemHandle,
	WhyChips,
} from "./items.tsx";
import type { PartSubmit } from "./playlist.tsx";
import type { Phase } from "./session.ts";

/** About how long the passage takes to read, at 200 words a minute. */
function readMinutes(passage: string): number {
	return Math.max(1, Math.round(passage.length / 1000));
}

/** "Mallory Shaw · From Dashboard Soup to Observability Lasagna · QCon London 2025, InfoQ". */
function attribution(props: ReadingProps): string {
	const event = props.event ? ` · ${props.event}` : "";
	return `${props.speakers} · ${props.title}${event}, InfoQ`;
}

/** The passage as a quiet quotation, its attribution, why it was picked and the watch link. */
function Passage({
	props,
	source,
}: {
	props: ReadingProps;
	source: SourceView | null;
}) {
	const paragraphs = props.passage.split(/\n\s*\n/).filter((t) => t.trim());
	return (
		<figure className="st-reading">
			{props.section && (
				<p className="st-reading-section">
					From the transcript, under “{props.section}”
				</p>
			)}
			<blockquote cite={source?.url}>
				{paragraphs.map((text, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the passage's paragraphs are fixed, and two may read the same
					<p key={i} className="st-reading-p">
						{text}
					</p>
				))}
			</blockquote>
			<figcaption className="st-attrib">
				{source ? (
					<ExternalLink className="st-attrib-link" href={source.url}>
						{attribution(props)}
					</ExternalLink>
				) : (
					attribution(props)
				)}
			</figcaption>
			{props.note && <p className="st-reading-note">{props.note}</p>}
			{source && (
				<p className="st-reading-watch">
					<ExternalLink className="st-reading-link" href={source.url}>
						Watch the talk on InfoQ →
					</ExternalLink>
				</p>
			)}
		</figure>
	);
}

/** A reading on a topic page: the passage, then its questions. */
export function ReadingBlock({
	topic,
	blockKey,
	props,
	source,
	submit,
}: {
	topic: string;
	blockKey: string;
	props: ReadingProps;
	source: SourceView | null;
	submit: PartSubmit;
}) {
	return (
		<>
			<Passage props={props} source={source} />
			<div className="st-reading-checks">
				{props.checks.map((check, i) => (
					<CheckItem
						key={check.key}
						blockKey={blockKey}
						itemKey={check.key}
						topic={topic}
						props={check}
						why={[]}
						mode="page"
						label={`Question ${i + 1} of ${props.checks.length}`}
						submit={(answer) => submit(check.key, answer)}
					/>
				))}
			</div>
		</>
	);
}

type ReadingSessionItem = Extract<SessionItem, { kind: "reading" }>;

/** A reading in the session player: the passage, then its unanswered questions one at a time. */
export function ReadingItem({
	item,
	done,
	kept = { parts: [], right: [] },
	submit,
	onPart,
	onFinish,
	onPhase,
	ref,
}: {
	item: ReadingSessionItem;
	/** Check keys already answered. */
	done: readonly string[];
	/** The checks answered in this session (kept through a reload), and those answered right. */
	kept?: { parts: readonly string[]; right: readonly string[] };
	submit: PartSubmit;
	onPart: (key: string, correct: boolean) => void;
	onFinish: (tally: { answered: number; right: number }) => void;
	onPhase: (phase: Phase) => void;
	ref?: Ref<ItemHandle>;
}) {
	const props = item.props as ReadingProps;
	return (
		<section className="st-item st-part">
			<div className="st-item-kind">
				<span className="st-kind-label">
					Reading <span className="st-faint">·</span> about{" "}
					{readMinutes(props.passage)} min
				</span>
				<FlagButton
					target={{ topic: item.topic, block: item.block }}
					label="reading"
				/>
			</div>
			<h2>{props.title}</h2>
			<WhyChips chips={item.why} />
			<Passage props={props} source={item.source} />
			<CheckSequence
				ref={ref}
				topic={item.topic}
				blockKey={item.block}
				checks={props.checks}
				skip={done}
				kept={kept}
				label="Question"
				submit={submit}
				onPart={onPart}
				onFinish={onFinish}
				onPhase={onPhase}
			/>
		</section>
	);
}
