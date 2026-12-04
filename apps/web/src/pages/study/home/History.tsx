// The last 14 days: minutes studied each day.

import type { StudyHome } from "@exporter/contract";
import { type Frame, Module } from "./Module.tsx";

export function History({ home, frame }: { home: StudyHome; frame: Frame }) {
	const days = home.minutesByDay;
	const max = Math.max(40, ...days.map((d) => d.minutes));
	const total = Math.round(days.reduce((sum, d) => sum + d.minutes, 0));
	return (
		<Module
			title="Last 14 days"
			reason={`Minutes studied each day; ${total} in all.`}
			{...frame}
		>
			<div
				className="st-days"
				role="img"
				aria-label="Minutes studied each day, the last 14 days"
			>
				{days.map((d, i) => {
					const today = i === days.length - 1;
					const zero = d.minutes <= 0;
					const minutes =
						!zero && d.minutes < 1 ? "<1" : String(Math.round(d.minutes));
					return (
						<div
							key={d.day}
							className={today ? "today" : undefined}
							title={`${d.day}: ${minutes} min`}
						>
							<i
								className={zero ? "st-day zero" : "st-day"}
								style={
									zero
										? undefined
										: { height: `${Math.max(4, (d.minutes / max) * 100)}%` }
								}
							/>
							<span>{today ? "today" : minutes}</span>
						</div>
					);
				})}
			</div>
		</Module>
	);
}
