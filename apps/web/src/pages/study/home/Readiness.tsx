// Readiness by application: the weakest topic under each.

import type { StudyHome } from "@exporter/contract";
import { type Frame, Module } from "./Module.tsx";
import { Bar } from "./mastery.tsx";

/** "Sat 5 Dec". */
function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
	});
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
