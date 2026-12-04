// Stars: one small store of overrides (entry id -> starred), so every
// instance of an entry on a page stays in sync and the home's Starred list
// follows. A page wraps itself in a `StarProvider`; the server's own value
// (`entry.starred`) is the base, an override wins over it.

import type { EntryView } from "@exporter/contract";
import {
	createContext,
	type ReactNode,
	useContext,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { client } from "../../../client.ts";

type StarState = {
	overrides: ReadonlyMap<string, boolean>;
	/** Entries starred from a button that knew its entry, for the Starred list. */
	entries: ReadonlyMap<string, EntryView>;
};

export type StarStore = {
	getState(): StarState;
	subscribe(listener: () => void): () => void;
	/** Sets one entry; `entry`, when known, lets a Starred list show it. */
	set(entryId: string, starred: boolean, entry?: EntryView): void;
	/** Marks these ids starred unless something already overrode them. */
	seed(entryIds: readonly string[]): void;
};

export function createStarStore(): StarStore {
	let state: StarState = { overrides: new Map(), entries: new Map() };
	const listeners = new Set<() => void>();
	const emit = (next: StarState) => {
		state = next;
		for (const listener of listeners) listener();
	};
	return {
		getState: () => state,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		set(entryId, starred, entry) {
			const entries = new Map(state.entries);
			if (entry !== undefined) entries.set(entryId, entry);
			emit({
				overrides: new Map(state.overrides).set(entryId, starred),
				entries,
			});
		},
		seed(entryIds) {
			const fresh = entryIds.filter((id) => !state.overrides.has(id));
			if (fresh.length === 0) return;
			const overrides = new Map(state.overrides);
			for (const id of fresh) overrides.set(id, true);
			emit({ overrides, entries: state.entries });
		},
	};
}

const StarContext = createContext<StarStore>(createStarStore());

/** A page's own star store: its stars are kept apart from other pages'. */
export function StarProvider({
	children,
	store,
}: {
	children: ReactNode;
	store?: StarStore;
}) {
	const [own] = useState(createStarStore);
	return (
		<StarContext.Provider value={store ?? own}>{children}</StarContext.Provider>
	);
}

export function useStarStore(): StarStore {
	return useContext(StarContext);
}

function useStarState(): StarState {
	const store = useStarStore();
	return useSyncExternalStore(store.subscribe, store.getState);
}

/** Whether an entry is starred now: the override, else the server's value. */
export function useStarred(entryId: string, base: boolean): boolean {
	return useStarState().overrides.get(entryId) ?? base;
}

/**
 * The currently starred entries: those of `base` (the server's list) that are
 * still starred, after entries starred on this page elsewhere (newest first).
 */
export function useStarredEntries(base: readonly EntryView[]): EntryView[] {
	const { overrides, entries } = useStarState();
	return useMemo(() => {
		const have = new Set(base.map((e) => e.id));
		const added = [...entries.values()]
			.filter((e) => !have.has(e.id) && overrides.get(e.id) === true)
			.reverse();
		const kept = base.filter((e) => overrides.get(e.id) ?? e.starred);
		return [...added, ...kept];
	}, [base, overrides, entries]);
}

const STAR_PATH =
	"M12 3.6l2.55 5.17 5.7.83-4.12 4.02.97 5.68L12 16.62l-5.1 2.68.97-5.68L3.75 9.6l5.7-.83z";

/**
 * A star toggle: optimistic, one `study.star` call per click, rolled back with
 * a notice when the call fails. Its box never changes size.
 */
export function StarButton({
	entryId,
	title,
	starred,
	entry,
}: {
	entryId: string;
	title: string;
	/** The server's value, used until this entry is toggled. */
	starred: boolean;
	/** The whole entry, so a Starred list can show it once starred here. */
	entry?: EntryView;
}) {
	const store = useStarStore();
	const on = useStarred(entryId, starred);
	const [failed, setFailed] = useState(false);
	const busy = useRef(false);

	const toggle = async () => {
		if (busy.current) return;
		busy.current = true;
		const next = !on;
		setFailed(false);
		store.set(entryId, next, entry);
		try {
			await client.study.star({ entryId, starred: next });
		} catch {
			store.set(entryId, !next, entry);
			setFailed(true);
		} finally {
			busy.current = false;
		}
	};

	return (
		<span className="st-star-wrap">
			<button
				type="button"
				className="st-ibtn st-star"
				aria-pressed={on}
				aria-label={`${on ? "Unstar" : "Star"} ${title}`}
				data-star={entryId}
				onClick={toggle}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path d={STAR_PATH} />
				</svg>
			</button>
			{failed && (
				<span className="st-star-notice" role="alert">
					Could not save the star
				</span>
			)}
		</span>
	);
}
