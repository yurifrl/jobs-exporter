// A mastery bar, shared by Readiness by application and Topics.

/** A topic counts as left before an interview below this mastery. */
export const READY_AT = 0.7;

function barClass(mastery: number | null): string {
	if (mastery === null || mastery < 0.5) return "st-bar warn";
	return mastery >= READY_AT ? "st-bar good" : "st-bar";
}

/** 0 to 1, or null before any review or answer (drawn empty, in the warning tone). */
export function Bar({ value }: { value: number | null }) {
	return (
		<div className={barClass(value)} aria-hidden="true">
			<i
				className="st-fill"
				style={{ width: `${Math.round((value ?? 0) * 100)}%` }}
			/>
		</div>
	);
}
