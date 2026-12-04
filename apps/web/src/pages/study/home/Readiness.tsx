// Readiness by application: the weakest topic under each.

import type { StudyHome } from "@exporter/contract";
import { type Frame, Module } from "./Module.tsx";

/** A topic counts as left before an interview below this mastery. */
export const READY_AT = 0.7;

/** "Sat 5 Dec". */
function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
	});
}

function barClass(mastery: number | null): string {
	if (mastery === null || mastery < 0.5) return "st-bar warn";
	return mastery >= READY_AT ? "st-bar good" : "st-bar";
}

function Bar({ value }: { value: number | null }) {
	return (
		<div className={barClass(value)} aria-hidden="true">
			<i
				className="st-fill"
				style={{ width: `${Math.round((value ?? 0) * 100)}%` }}
			/>
		</div>
	);
}

export function Readiness({ home, frame }: { home: StudyHome; frame: Frame }) {
	return (
		<Module
			title="Readiness by application"
			reason="The weakest topic under each of your applications."
			{...frame}
		>
			{home.readiness.length === 0 ? (
				<p className="st-empty">No application is linked to a topic yet.</p>
			) : (
				<ul className="st-ready-list">
					{home.readiness.map((r) => {
						const weakest = home.topics.find((t) => t.slug === r.weakest);
						return (
							<li key={r.submissionId}>
								<div className="st-role">
									{r.companyName} · {r.title}
									<small>
										weakest: {weakest?.title ?? r.weakest}
										{r.interviewAt
											? ` · interview ${shortDate(r.interviewAt)}`
											: ""}
									</small>
								</div>
								<Bar value={r.readiness} />
								<div className="st-pct">{Math.round(r.readiness * 100)}%</div>
							</li>
						);
					})}
				</ul>
			)}
		</Module>
	);
}
