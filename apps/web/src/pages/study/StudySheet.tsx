// The night-before sheet (`#study/sheet/<submissionId>`, ST6 section 7): one
// printable A4 page for an interview, from `study.company` alone: the round,
// the three weakest topics with their pages' Summary lines, three reviewed
// stories in one line per STAR part, the CV lines with probes they were shaky
// on, earlier debrief questions, and the brief's "Questions to ask them",
// labelled as the agent's. Drawn without the app's header, so it prints alone.

import type { StudyCompany } from "@exporter/contract";
import { useCallback } from "react";
import { client } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { ROUND_LABEL, whenText } from "./interview.tsx";
import { STAR } from "./practice.tsx";
import { dayText } from "./StudyCompany.tsx";
import "./study.css";

export function StudySheet({ submissionId }: { submissionId: number }) {
	const load = useCallback(async () => {
		const submission = await client.submissions.get({ id: submissionId });
		if (submission.companyId === null) return { submission, room: null };
		const room = await client.study.company({
			companyId: submission.companyId,
		});
		return { submission, room };
	}, [submissionId]);
	const loaded = useLoad(load);
	return (
		<div className="st-root st-sheet-root">
			<p className="st-sheet-bar">
				<a href={`#submission/${submissionId}`} id="st-sheet-back">
					← Back
				</a>
				<button
					type="button"
					className="st-btn primary"
					onClick={() => window.print()}
				>
					Print
				</button>
			</p>
			<LoadGate loaded={loaded} what="the sheet">
				{({ submission, room }) =>
					room === null ? (
						<p className="st-empty st-sheet">
							{submission.title} is not linked to a company record, so there is
							no war room to make a sheet from. Link it on{" "}
							<a href={`#submission/${submissionId}`}>its page</a>.
						</p>
					) : (
						<Sheet room={room} submissionId={submissionId} />
					)
				}
			</LoadGate>
		</div>
	);
}

/** What one A4 page holds of each list; the rest stays in the war room. */
const CAP = {
	topicLines: 3,
	stories: 3,
	probes: 4,
	earlier: 6,
	ask: 6,
} as const;

/** "and 3 more in the war room", on screen only: the printed page drops it. */
function More({ shown, total }: { shown: number; total: number }) {
	if (total <= shown) return null;
	return (
		<p className="st-sheet-more st-faint st-small">
			and {total - shown} more in the war room
		</p>
	);
}

/** A line of text that prints on at most two lines. */
function Clip({ children }: { children: React.ReactNode }) {
	return <span className="st-sheet-clip">{children}</span>;
}

/** The sheet's page; exported for the tests. */
export function Sheet({
	room,
	submissionId,
}: {
	room: StudyCompany;
	submissionId: number;
}) {
	const app = room.applications.find((a) => a.submissionId === submissionId);
	if (app === undefined) {
		return <p className="st-empty st-sheet">No such application here.</p>;
	}
	const interview = app.interview;
	const picked = interview?.stories ?? [];
	const allStories =
		picked.length > 0 ? picked : room.stories.map((s) => s.story);
	const stories = allStories.slice(0, CAP.stories);
	// The most recent questions, the ones that went worst first.
	const allEarlier = app.debriefs
		.flatMap((d) =>
			d.questions.map((q) => ({ ...q, kind: d.kind, heldOn: d.heldOn })),
		)
		.sort(
			(a, b) =>
				Number(b.outcome === "blanked") - Number(a.outcome === "blanked") ||
				b.heldOn.localeCompare(a.heldOn) ||
				a.position - b.position,
		);
	const earlier = allEarlier.slice(0, CAP.earlier);
	const probes = room.shakyProbes.slice(0, CAP.probes);
	const askLines = (app.brief?.questionsToAsk ?? "")
		.split("\n")
		.map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
		.filter((line) => line !== "");
	return (
		<article className="st-sheet">
			<header className="st-sheet-head">
				<div className="st-eyebrow">Night before · {room.company.name}</div>
				<h1>{app.title}</h1>
				<p>
					{interview === null
						? "No interview scheduled."
						: `${interview.kind ? ROUND_LABEL[interview.kind] : "Interview"} · ${whenText(interview.at)}`}
				</p>
				{interview?.covers && (
					<p className="st-sheet-covers">
						They said it covers: {interview.covers}
					</p>
				)}
			</header>

			<section>
				<h2>Weakest topics</h2>
				{app.weakTopics.length === 0 ? (
					<p className="st-muted">No topic recorded for this role yet.</p>
				) : (
					<ol className="st-sheet-topics">
						{app.weakTopics.map((t) => (
							<li key={t.slug}>
								<b>{t.title}</b>
								<span className="st-muted">
									{" "}
									·{" "}
									{t.mastery === null
										? "not started"
										: `${Math.round(t.mastery * 100)}%`}
								</span>
								{t.summary.length > 0 ? (
									<>
										<ul>
											{t.summary.slice(0, CAP.topicLines).map((line) => (
												<li key={line}>
													<Clip>{line}</Clip>
												</li>
											))}
										</ul>
										<More shown={CAP.topicLines} total={t.summary.length} />
									</>
								) : (
									<p className="st-muted">No page summary yet.</p>
								)}
							</li>
						))}
					</ol>
				)}
			</section>

			<section>
				<h2>
					{picked.length > 0 ? "Your picked stories" : "Stories to have ready"}
				</h2>
				{stories.length === 0 ? (
					<p className="st-muted">No reviewed story yet.</p>
				) : (
					<div className="st-sheet-stories">
						{stories.map((s) => (
							<div key={s.id}>
								<b>{s.title}</b>
								<dl>
									{STAR.map(([key, label]) => (
										<div key={key}>
											<dt>{label[0]}</dt>
											<dd>{s[key]}</dd>
										</div>
									))}
								</dl>
							</div>
						))}
					</div>
				)}
				<More shown={CAP.stories} total={allStories.length} />
			</section>

			<div className="st-sheet-two">
				<section>
					<h2>CV lines you were shaky on</h2>
					{room.shakyProbes.length === 0 ? (
						<p className="st-muted">
							None: no probe answered shaky or blanked.
						</p>
					) : (
						<ul>
							{probes.map((p) => (
								<li key={p.probeId}>
									<Clip>
										<span className="st-muted">
											{p.cvItem.text ?? p.cvItem.title}
										</span>
										<br />
										{p.question} <i>({p.last.outcome})</i>
									</Clip>
								</li>
							))}
						</ul>
					)}
					<More shown={CAP.probes} total={room.shakyProbes.length} />
				</section>
				<section>
					<h2>Asked in earlier rounds</h2>
					{earlier.length === 0 ? (
						<p className="st-muted">No debrief recorded.</p>
					) : (
						<ul>
							{earlier.map((q) => (
								<li key={q.id}>
									<Clip>
										{q.text}{" "}
										<i>
											({ROUND_LABEL[q.kind]}, {dayText(q.heldOn)}, {q.outcome})
										</i>
									</Clip>
								</li>
							))}
						</ul>
					)}
					<More shown={CAP.earlier} total={allEarlier.length} />
				</section>
			</div>

			{askLines.length > 0 && (
				<section>
					<h2>Questions to ask them</h2>
					<p className="st-faint st-small">
						From the company-brief agent's notes
					</p>
					<ul className="st-sheet-ask">
						{askLines.slice(0, CAP.ask).map((line) => (
							<li key={line}>
								<Clip>{line}</Clip>
							</li>
						))}
					</ul>
					<More shown={CAP.ask} total={askLines.length} />
				</section>
			)}
		</article>
	);
}
