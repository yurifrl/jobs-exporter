import { useSyncExternalStore } from "react";

/**
 * The page's place, kept in the URL hash so a reload or a shared link opens
 * the same view: `#sources`, `#runs?filter=3&status=running`,
 * `#postings?page=2`, `#posting/12`, `#submissions?stage=applied`,
 * `#submission/12`, `#companies`, `#company/5`, `#profile`, `#cv`, `#cv/3`,
 * `#submission/12/cover` (the cover letter tab),
 * `#submission/12/apply` (the approval screen),
 * `#agents`, `#agentrun/7`, `#tools`, `#study`, `#study/topic/k8s-networking`,
 * `#study/session?minutes=12`, `#study/drill/incident-response?block=checkout`,
 * and ST6's `#study/company/3` (the war room), `#study/debrief/12`,
 * `#study/stories`, `#study/probes`, `#study/sheet/12` and
 * `#study/session?minutes=20&submissionId=12&preset=mock&round=technical`;
 * `#study/library?kind=drill&new=1` (the Library, filters in the query) and
 * `#study/topic/k8s-networking?block=deck` (scrolls to and focuses a block).
 * No router library.
 */
export const VIEWS = [
	"sources",
	"runs",
	"postings",
	"posting",
	"submissions",
	"submission",
	"companies",
	"company",
	"profile",
	"cv",
	"agents",
	"agentrun",
	"study",
	"insights",
	"classifier",
	"tools",
] as const;
export type View = (typeof VIEWS)[number];

export type Route = {
	view: View;
	/** The ID after the slash, e.g. 12 in `#posting/12`. */
	id: number | null;
	/** The raw second segment, e.g. `topic` in `#study/topic/k8s-networking`. */
	part: string | null;
	/** What follows the ID, e.g. `apply` in `#submission/12/apply`. */
	sub: string | null;
	params: URLSearchParams;
};

function isView(value: string): value is View {
	return (VIEWS as readonly string[]).includes(value);
}

/** Names an old link may use for the Sources page. */
const RENAMED: Record<string, View> = {
	filters: "sources",
	searches: "sources",
	cvversion: "cv",
};

export function parseHash(hash: string): Route {
	const text = hash.replace(/^#/, "");
	const [path = "", query = ""] = text.split("?", 2);
	const [name = "", idText, sub] = path.split("/", 3);
	const id =
		idText !== undefined && /^\d+$/.test(idText) ? Number(idText) : null;
	return {
		view: isView(name) ? name : (RENAMED[name] ?? "sources"),
		id,
		part: idText === undefined || idText === "" ? null : idText,
		sub: sub === undefined || sub === "" ? null : sub,
		params: new URLSearchParams(query),
	};
}

/** The hash for a view, leaving out empty parameters. */
export function hashOf(
	path: string,
	params: Record<string, string | number | null | undefined> = {},
): string {
	const query = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== null && value !== undefined && value !== "") {
			query.set(key, String(value));
		}
	}
	const text = query.toString();
	return `#${path}${text === "" ? "" : `?${text}`}`;
}

export function navigate(hash: string): void {
	if (location.hash !== hash) {
		location.hash = hash;
	}
}

function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

/** The current hash, re-read on every `hashchange`. */
export function useHash(): string {
	return useSyncExternalStore(subscribe, () => location.hash);
}

/** A whole number from a parameter, or undefined. */
export function intParam(
	params: URLSearchParams,
	key: string,
): number | undefined {
	const value = params.get(key);
	return value !== null && /^\d+$/.test(value) && Number(value) > 0
		? Number(value)
		: undefined;
}
