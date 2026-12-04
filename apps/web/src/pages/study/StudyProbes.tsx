// "Your CV will be attacked here" (`#study/probes`, ST6 section 6): each
// experience with the lines that carry probes, a stale mark where the CV
// line changed since the probe was written (left out of practice), and
// "Practise these": the experience's fresh probes, one after another, here.

import type { CvItem, ProbeView } from "@exporter/contract";
import { useCallback, useState } from "react";
import { client } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { LastLine, type Practised, ProbeItem } from "./practice.tsx";
import "./study.css";

export function StudyProbes() {
	const load = useCallback(async () => {
		const [probes, cv] = await Promise.all([
			client.study.listProbes({ stale: "all" }),
			client.cv.listItems({}),
		]);
		return { probes: probes.probes, items: cv.items };
	}, []);
	const loaded = useLoad(load);
	const { reload } = loaded;
	return (
		<div className="st-root">
			<div className="st-page st-probes">
				<p className="st-back">
					<a href="#study">← Study</a>
				</p>
				<LoadGate loaded={loaded} what="the CV probes">
					{(data) => (
						<ProbesPage
							probes={data.probes}
							items={data.items}
							practise={(probeId, p) =>
								client.study
									.practice({
										probeId,
										outcome: p.outcome,
										covered: p.covered,
										durationMs: p.durationMs,
									})
									.then(() => {})
							}
							onPractised={() => reload({ quiet: true })}
						/>
					)}
				</LoadGate>
			</div>
		</div>
	);
}

type Group = {
	key: string;
	head: CvItem | null;
	lines: { item: CvItem | null; itemId: number; probes: ProbeView[] }[];
};

/** Probes by experience (or project), then by line, in CV order. */
export function groupProbes(probes: ProbeView[], items: CvItem[]): Group[] {
	const byId = new Map(items.map((i) => [i.id, i]));
	const groups = new Map<string, Group>();
	const sorted = [...probes].sort((a, b) => {
		const ia = byId.get(a.cvItemId);
		const ib = byId.get(b.cvItemId);
		return (ia?.position ?? 0) - (ib?.position ?? 0) || a.id - b.id;
	});
	for (const probe of sorted) {
		const item = byId.get(probe.cvItemId) ?? null;
		const parent =
			item?.parentId != null
				? (byId.get(item.parentId) ?? null)
				: item !== null &&
						(item.kind === "experience" || item.kind === "project")
					? item
					: null;
		const key = parent === null ? "other" : `p${parent.id}`;
		let group = groups.get(key);
		if (group === undefined) {
			group = { key, head: parent, lines: [] };
			groups.set(key, group);
		}
		let line = group.lines.find((l) => l.itemId === probe.cvItemId);
		if (line === undefined) {
			line = { item, itemId: probe.cvItemId, probes: [] };
			group.lines.push(line);
		}
		line.probes.push(probe);
	}
	const order = (g: Group) =>
		g.head === null ? Number.MAX_SAFE_INTEGER : g.head.position;
	return [...groups.values()].sort((a, b) => order(a) - order(b));
}

export function ProbesPage({
	probes,
	items,
	practise,
	onPractised,
}: {
	probes: ProbeView[];
	items: CvItem[];
	practise: (probeId: number, p: Practised) => Promise<void>;
	onPractised: () => void;
}) {
	const [queue, setQueue] = useState<ProbeView[]>([]);
	const [done, setDone] = useState<string[]>([]);
	const groups = groupProbes(probes, items);
	const stale = probes.filter((p) => p.stale).length;
	const current = queue[0];

	function practiseAll(list: ProbeView[]) {
		setDone([]);
		setQueue(list.filter((p) => !p.stale));
	}

	return (
		<>
			<header className="st-war-head">
				<div className="st-eyebrow">Study · CV probes</div>
				<h1>Your CV will be attacked here</h1>
				<p>
					Questions an interviewer may ask about your own lines. Each lists what
					a strong answer covers, never the answer: only you know it.
				</p>
				{stale > 0 && (
					<p className="st-small st-warn-line">
						{stale === 1
							? "1 probe is stale: its CV line changed since it was written."
							: `${stale} probes are stale: their CV lines changed since they were written.`}{" "}
						Stale probes are left out of practice until the study update
						rewrites them.
					</p>
				)}
			</header>

			{current !== undefined && (
				<section className="st-section st-probe-run" aria-label="Practice">
					<div className="st-section-title">
						<h2>
							Practice · {done.length + 1} of {done.length + queue.length}
						</h2>
						<button
							type="button"
							className="st-btn small ghost st-title-link"
							onClick={() => setQueue([])}
						>
							Stop
						</button>
					</div>
					<ProbeItem
						key={current.id}
						mode="page"
						probe={current}
						cvItem={{
							id: current.cvItemId,
							slug: current.cvItem?.slug ?? "",
							title: current.cvItem?.title ?? null,
							text: current.cvItem?.text ?? null,
						}}
						last={current.last}
						why={[]}
						submit={(p) => practise(current.id, p)}
						onDone={(p) => {
							setDone((list) => [...list, p.outcome]);
							setQueue((list) => list.slice(1));
							if (queue.length === 1) onPractised();
						}}
					/>
				</section>
			)}
			{current === undefined && done.length > 0 && (
				<p className="st-small st-muted" role="status">
					Practised {done.length} {done.length === 1 ? "probe" : "probes"}:{" "}
					{done.join(", ")}.
				</p>
			)}

			{groups.length === 0 ? (
				<p className="st-empty st-war-gap">
					No probe yet. The study update writes them for the lines of the CVs
					attached to your applications.
				</p>
			) : (
				groups.map((group) => {
					const all = group.lines.flatMap((l) => l.probes);
					const fresh = all.filter((p) => !p.stale);
					return (
						<section key={group.key} className="st-section st-war-gap">
							<div className="st-section-title">
								<h2>
									{group.head === null
										? "Other lines"
										: (group.head.title ?? group.head.text ?? group.head.slug)}
								</h2>
								{group.head?.period && (
									<span className="st-muted">{group.head.period}</span>
								)}
								<button
									type="button"
									className="st-btn small st-title-link"
									disabled={fresh.length === 0 || current !== undefined}
									onClick={() => practiseAll(all)}
								>
									Practise these ({fresh.length})
								</button>
							</div>
							<ul className="st-probe-lines">
								{group.lines.map((line) => (
									<li key={line.itemId}>
										<blockquote className="st-cvline">
											<span className="st-eyebrow">Your CV</span>
											<span>
												{line.item?.text ??
													line.item?.title ??
													line.probes[0]?.cvItem?.text ??
													"This CV line is gone."}
											</span>
										</blockquote>
										<ol className="st-probe-list">
											{line.probes.map((probe) => (
												<li
													key={probe.id}
													className={probe.stale ? "stale" : undefined}
												>
													<p className="st-probe-q">{probe.question}</p>
													{probe.stale && (
														<p className="st-stale-mark st-small">
															The CV line changed since this was written.
														</p>
													)}
													<p className="st-small st-muted st-probe-meta">
														{probe.points.length} points a strong answer covers
														<LastLine last={probe.last} verb="answered" />
													</p>
													{!probe.stale && (
														<button
															type="button"
															className="st-btn small"
															disabled={current !== undefined}
															onClick={() => practiseAll([probe])}
														>
															Practise
														</button>
													)}
												</li>
											))}
										</ol>
									</li>
								))}
							</ul>
						</section>
					);
				})
			)}
		</>
	);
}
