/** What a write may have changed; the page reads those again, quietly. */
export type Changed =
	| "filters"
	| "sources"
	| "schedules"
	| "budget"
	| "stats"
	| "runs"
	| "retention";

export type Refresh = (...what: Changed[]) => void;
