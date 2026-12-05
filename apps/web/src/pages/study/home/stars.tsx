// Stars: one small store of overrides (entry id -> starred), so every
// instance of an entry on a page stays in sync and the home's Starred list
// follows. A page wraps itself in a `StarProvider`; the server's own value
// (`entry.starred`) is the base, an override wins over it. The store also
// sends the `study.star` calls, one at a time per entry, so the same entry
// shown in several places never sends racing calls.

import type { EntryView } from "@exporter/contract";
import {
	createContext,
	type ReactNode,
	useContext,
	useMemo,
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
	/**
	 * Shows `starred` at once and saves it: one call at a time per entry, each
	 * with the newest choice (clicks made while one is in flight are sent
	 * together after it). Resolves false when the newest call failed and the
	 * star went back to the last saved value; true when saved or superseded
	 * by a later click. `was` is what the star showed before.
	 */
	toggle(
		entryId: string,
		starred: boolean,
		was: boolean,
		entry?: EntryView,
	): Promise<boolean>;
};

type Flight = {
	saving: boolean;
	pending: { starred: boolean; done: (ok: boolean) => void } | null;
	/** The last value the server saved. */
	confirmed: boolean;
};

export function createStarStore(
	send: (input: { entryId: string; starred: boolean }) => Promise<unknown> = (
		input,
	) => client.study.star(input),
): StarStore {
	let state: StarState = { overrides: new Map(), entries: new Map() };
	const listeners = new Set<() => void>();
	const emit = (next: StarState) => {
		state = next;
		for (const listener of listeners) listener();
	};
	const set = (entryId: string, starred: boolean, entry?: EntryView) => {
		const entries = new Map(state.entries);
		if (entry !== undefined) entries.set(entryId, entry);
		emit({
			overrides: new Map(state.overrides).set(entryId, starred),
			entries,
		});
	};
	const flights = new Map<string, Flight>();
	const flush = async (entryId: string, flight: Flight) => {
		flight.saving = true;
		while (flight.pending !== null) {
			const { starred, done } = flight.pending;
			flight.pending = null;
			try {
				await send({ entryId, starred });
				flight.confirmed = starred;
				done(true);
			} catch {
				if (flight.pending !== null) done(true);
				else {
					set(entryId, flight.confirmed);
					done(false);
				}
			}
		}
		flight.saving = false;
	};
	return {
		getState: () => state,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		set,
		toggle(entryId, starred, was, entry) {
			set(entryId, starred, entry);
			const flight = flights.get(entryId) ?? {
				saving: false,
				pending: null,
				confirmed: was,
			};
			flights.set(entryId, flight);
			flight.pending?.done(true);
			return new Promise<boolean>((done) => {
				flight.pending = { starred, done };
				if (!flight.saving) void flush(entryId, flight);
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
 * A star toggle: optimistic, saved through the store (one call at a time per
 * entry), rolled back with a notice when the newest call fails. Its box never
 * changes size.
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

	const toggle = async () => {
		setFailed(false);
		if (!(await store.toggle(entryId, !on, on, entry))) setFailed(true);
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
