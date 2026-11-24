import type {
	CvItem,
	CvVersion,
	CvVersionItem,
	CvVersionSummary,
} from "@exporter/contract";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";

/** What the pieces of the CV page share: the open CV, the library and the way to write. */

/** The lines of a header item, in the order a CV shows them. The `@exporter/cv` package has the same list. */
export const HEADER_LINES = [
	"name",
	"role",
	"location",
	"phone",
	"email",
	"linkedin",
	"github",
	"languages",
] as const;

export type CvState = {
	cv: CvVersion;
	versions: CvVersionSummary[];
	/** The library items this CV does not pick. */
	library: CvItem[];
	/** Counts up after every reload, so a live preview knows to refresh. */
	rev: number;
	/** Plain-words failures, by the `where` of the action that failed. */
	failures: Record<string, string>;
	/**
	 * Runs a write. A failure is kept under `where`, for the `CvError` next to
	 * the action; a success clears it and reloads the CV and the library.
	 */
	run<T>(
		where: string,
		call: () => Promise<T>,
		options?: { reload?: boolean },
	): Promise<{ ok: true; value: T } | { ok: false }>;
	clearFailure(where: string): void;
	/** Shows a problem found on the page, before any call is made. */
	fail(where: string, message: string): void;
	/** The item whose first field takes the caret when its row appears. */
	focusRequest: number | null;
	requestFocus(id: number | null): void;
	/** The item the library should scroll to and flash, once it shows. */
	flashId: number | null;
	flash(id: number | null): void;
	/** Reloads the CV, the library and the CV list without a loading state. */
	reload(): void;
};

export const CvContext = createContext<CvState | null>(null);

export function useCv(): CvState {
	const state = useContext(CvContext);
	if (state === null) {
		throw new Error("useCv is used outside the CV page");
	}
	return state;
}

/** The failure of the action named `where`, shown next to it. */
export function CvError({ where }: { where: string }) {
	const { failures } = useCv();
	const message = failures[where];
	return message === undefined ? null : (
		<p className="cvx-error" role="alert">
			{message}
		</p>
	);
}

export const WEIGHT_PROBLEM = "The weight is a whole number from 1 to 10.";

export function validWeight(text: string): boolean {
	const weight = Number(text);
	return (
		text.trim() !== "" &&
		Number.isInteger(weight) &&
		weight >= 1 &&
		weight <= 10
	);
}

export function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The item as a pick or a library item: the parts the page reads from both. */
export type AnyItem = CvVersionItem | CvItem;

/** What a text-kind item shows in its one text field. */
export function textOf(item: AnyItem): string {
	switch (item.kind) {
		case "skill":
		case "highlight":
		case "project":
		case "experience":
			return item.title ?? "";
		default:
			return item.text ?? "";
	}
}

/** "Role - Company" as the role and the company; the company is empty when there is none. */
export function splitTitle(title: string): { role: string; company: string } {
	const at = title.indexOf(" - ");
	return at < 0
		? { role: title, company: "" }
		: { role: title.slice(0, at), company: title.slice(at + 3) };
}

export function joinTitle(role: string, company: string): string {
	return company.trim() === ""
		? role.trim()
		: `${role.trim()} - ${company.trim()}`;
}

/** "Used in 3 CVs. The change shows in all of them." or "Only this CV has it." */
export function usedInLine(item: AnyItem, cvId: number): string {
	const others = item.usedIn.filter((used) => used.id !== cvId);
	if (item.usedIn.some((used) => used.id === cvId)) {
		return others.length === 0
			? "Only this CV has it."
			: `Used in ${plural(item.usedIn.length, "CV")}. The change shows in all of them.`;
	}
	return item.usedIn.length === 0
		? "No CV has it."
		: `Used in ${plural(item.usedIn.length, "CV")}.`;
}

// Which blocks are collapsed, kept for the next visit --------------------

const CLOSED_KEY = "cv:closed";

function readClosed(): Record<string, boolean> {
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(CLOSED_KEY) ?? "{}",
		);
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, boolean>)
			: {};
	} catch {
		return {};
	}
}

/** Whether a block is collapsed, remembered by `key`; `defaultClosed` is used until it is toggled. */
export function useCollapsed(
	key: string,
	defaultClosed: boolean,
): [boolean, () => void] {
	const [closed, setClosed] = useState(() => {
		const stored = readClosed()[key];
		return stored === undefined ? defaultClosed : stored;
	});
	const toggle = useCallback(() => {
		setClosed((was) => {
			const now = !was;
			try {
				localStorage.setItem(
					CLOSED_KEY,
					JSON.stringify({ ...readClosed(), [key]: now }),
				);
			} catch {
				// A full or blocked store only means the state is not kept.
			}
			return now;
		});
	}, [key]);
	return [closed, toggle];
}

/**
 * For an element of an item: a ref and a class that scroll it into view and
 * flash it when `flash(id)` names the item (after Add, Remove or a new item).
 */
export function useFlash<T extends HTMLElement>(id: number) {
	const { flashId, flash } = useCv();
	const ref = useRef<T>(null);
	const on = flashId === id;
	useEffect(() => {
		if (!on || ref.current === null) {
			return;
		}
		ref.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
		const timer = window.setTimeout(() => flash(null), 1800);
		return () => window.clearTimeout(timer);
	}, [on, flash]);
	return { ref, className: on ? "cvx-flash" : "" };
}
