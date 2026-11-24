import type {
	CvItem,
	CvKind,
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
import { client, failureOf } from "../../client.ts";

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

export type PickItem = CvVersionItem;
export type LibItem = CvItem;
export type Tagged = { tags: string[] };
export type TagCount = { tag: string; count: number };

/** Where a new pick goes, and what the search modal looks for. */
export type AddTarget = {
	kind: CvKind;
	/** The experience or project of a new bullet. */
	parent: PickItem | null;
	/** The row the new item goes above or below; null for the end of the list. */
	anchor: PickItem | null;
	place: "above" | "below" | "end";
};

/** What the CV page and the Library page share: the way to write, and the CVs and tags. */
export type Work = {
	versions: CvVersionSummary[];
	/** The tags in use, with how many items carry each. */
	tags: TagCount[];
	/** Counts up after every reload, so a live preview knows to refresh. */
	rev: number;
	/** Plain-words failures, by the `where` of the action that failed. */
	failures: Record<string, string>;
	/**
	 * Runs a write. A failure is kept under `where`, for the `CvError` next to
	 * the action; a success clears it and reloads what is on the page.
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
	/** The item to scroll to and flash, once it shows. */
	flashId: number | null;
	flash(id: number | null): void;
	/** Loads everything on the page again, without a loading state. */
	reload(): void;
};

export type CvState = Work & {
	cv: CvVersion;
	/** The library of this CV: the items it does not pick. */
	library: CvItem[];
	/** The tags the outline is narrowed to: rows without all of them are dimmed. */
	tagFilter: string[];
	setTagFilter(tags: string[]): void;
	/** Opens the search modal to add an item at a place. */
	startAdd(target: AddTarget): void;
};

export const WorkContext = createContext<Work | null>(null);
export const CvContext = createContext<CvState | null>(null);

export function useWork(): Work {
	const work = useContext(WorkContext);
	if (work === null) {
		throw new Error("useWork is used outside the CV pages");
	}
	return work;
}

export function useCv(): CvState {
	const state = useContext(CvContext);
	if (state === null) {
		throw new Error("useCv is used outside the CV page");
	}
	return state;
}

/** The tags in use, most used first. */
export function loadTags(): Promise<TagCount[]> {
	return client.cv.listTags({}).then((done) => done.tags);
}

/**
 * The state both pages share: failures, the write helper, the focus and flash
 * requests. `reloadData` loads what the page shows again.
 */
export function useWorkState(
	versions: CvVersionSummary[],
	tags: TagCount[],
	reloadData: () => void,
): Work {
	const [rev, setRev] = useState(0);
	const [failures, setFailures] = useState<Record<string, string>>({});
	const [focusRequest, requestFocus] = useState<number | null>(null);
	const [flashId, flash] = useState<number | null>(null);

	const reload = useCallback(() => {
		reloadData();
		setRev((count) => count + 1);
	}, [reloadData]);

	const clearFailure = useCallback((where: string) => {
		setFailures((was) => {
			if (!(where in was)) {
				return was;
			}
			const { [where]: _gone, ...rest } = was;
			return rest;
		});
	}, []);

	const fail = useCallback((where: string, message: string) => {
		setFailures((was) => ({ ...was, [where]: message }));
	}, []);

	const run = useCallback<Work["run"]>(
		async (where, call, options) => {
			clearFailure(where);
			try {
				const value = await call();
				if (options?.reload !== false) {
					reload();
				}
				return { ok: true, value };
			} catch (error) {
				setFailures((was) => ({
					...was,
					[where]: failureOf(error).message.replace(
						/^Input validation failed: /,
						"",
					),
				}));
				return { ok: false };
			}
		},
		[clearFailure, reload],
	);

	return {
		versions,
		tags,
		rev,
		failures,
		run,
		clearFailure,
		fail,
		focusRequest,
		requestFocus,
		flashId,
		flash,
		reload,
	};
}

/** The failure of the action named `where`, shown next to it. */
export function CvError({ where }: { where: string }) {
	const { failures } = useWork();
	const message = failures[where];
	return message === undefined ? null : (
		<p className="cvx-error" role="alert">
			{message}
		</p>
	);
}

/** The place of the kinds in a CV, with the name each is given in a sentence. */
export function kindNoun(kind: CvKind): string {
	switch (kind) {
		case "experience":
			return "role";
		case "header":
			return "header line";
		default:
			return kind;
	}
}

/** The picks of one list: the same kind and, for a bullet, the same experience or project. */
export function siblingsOf(
	items: PickItem[],
	kind: CvKind,
	parentId: number | null,
): PickItem[] {
	return items.filter(
		(item) =>
			item.kind === kind && (kind !== "bullet" || item.parentId === parentId),
	);
}

/** A short line naming an item, for a title: its text cut at 40 characters. */
export function shortText(item: AnyItem): string {
	const text = textOf(item).replace(/\s+/g, " ").trim();
	return text.length > 40 ? `${text.slice(0, 40)}…` : text;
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

/** "This item is in 3 CVs." when more than one CV has it; nothing otherwise. */
export function usedInLine(item: AnyItem): string {
	return item.usedIn.length > 1
		? `This item is in ${plural(item.usedIn.length, "CV")}.`
		: "";
}

/** The rule for an item's id, or null when it is fine and not taken by another item. */
export function slugProblem(
	text: string,
	taken: ReadonlySet<string>,
): string | null {
	const slug = text.trim();
	if (
		slug.length < 3 ||
		slug.length > 60 ||
		!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ||
		!/[a-z]/.test(slug)
	) {
		return "An id is lower case letters, digits and single hyphens, 3 to 60 characters, with a letter.";
	}
	return taken.has(slug) ? "Already used by another item." : null;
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
	const { flashId, flash } = useWork();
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
