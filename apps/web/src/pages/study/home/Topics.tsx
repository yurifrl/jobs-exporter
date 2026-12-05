// Every topic ranked by score, the old home's topic map: the ones to study
// first (high demand, low mastery) as their own group, then the rest. Each
// says its mastery, how many applications ask for it, its due cards and
// whether a debrief asked it; a topic with no page yet has no link.

import type { StudyHome, TopicSummary } from "@exporter/contract";
import { pct } from "../session.ts";
import { type Frame, Module } from "./Module.tsx";
import { Bar } from "./mastery.tsx";

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

function TopicRow({
	topic,
	noDemand,
	hot,
}: {
	topic: TopicSummary;
	noDemand: boolean;
	hot: boolean;
}) {
	const linked = topic.pageVersion !== null;
	const detail = [
		noDemand
			? null
			: `in ${topic.inPlay} of ${plural(topic.activeCount, "application")}`,
		linked ? null : "no page yet",
		topic.cards.due > 0 ? `${plural(topic.cards.due, "card")} due` : null,
	].filter(Boolean);
	return (
		<li className={hot ? "hot" : undefined}>
			<div className="st-role">
				{linked ? (
					<a href={`#study/topic/${topic.slug}`}>{topic.title}</a>
				) : (
					<span>{topic.title}</span>
				)}
				{(detail.length > 0 || topic.asked !== null) && (
					<small>
						{detail.join(" · ")}
						{topic.asked !== null && (
							<span className={`st-asked ${topic.asked}`}>
								{detail.length > 0 ? " · " : ""}asked in a debrief ·{" "}
								{topic.asked}
							</span>
						)}
					</small>
				)}
			</div>
			<Bar value={topic.mastery} />
			<div className={topic.mastery === null ? "st-pct none" : "st-pct"}>
				{pct(topic.mastery)}
			</div>
		</li>
	);
}

export function Topics({ home, frame }: { home: StudyHome; frame: Frame }) {
	const { topics } = home;
	const noDemand = topics.every((t) => t.demandCount === 0);
	const isHot = (t: TopicSummary) =>
		(t.mastery ?? 0) < 0.5 && (noDemand || t.demandShare >= 0.5);
	const hot = topics.filter(isHot);
	const rest = topics.filter((t) => !isHot(t));
	return (
		<Module
			title="Topics"
			reason={
				noDemand
					? "Every topic, weakest first."
					: "Every topic by score: how many applications ask for it against how well you know it."
			}
			{...frame}
		>
			{topics.length === 0 ? (
				<p className="st-mod-empty">No topics yet.</p>
			) : (
				<div className="st-ranked">
					{hot.length > 0 && (
						<>
							<p className="st-group">
								Study these ·{" "}
								{noDemand ? "lowest mastery" : "high demand, low mastery"}
							</p>
							<ul className="st-ready-list">
								{hot.map((t) => (
									<TopicRow key={t.slug} topic={t} noDemand={noDemand} hot />
								))}
							</ul>
						</>
					)}
					{rest.length > 0 && (
						<>
							<p className="st-group rest">Everything else, by score</p>
							<ul className="st-ready-list">
								{rest.map((t) => (
									<TopicRow
										key={t.slug}
										topic={t}
										noDemand={noDemand}
										hot={false}
									/>
								))}
							</ul>
						</>
					)}
				</div>
			)}
		</Module>
	);
}
