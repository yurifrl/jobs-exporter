// The home's components in the saved order, hidden ones left out, and the
// layout changes: each one computes the whole new layout and shows it at once.
// Saves go one at a time through `study.setHomeLayout`, each with the newest
// layout (changes made while one is in flight are sent together after it);
// when the newest save fails, the layout goes back to the last one the server
// confirmed, with a notice. The menu moves a component among the visible
// ones; the Edit home sheet moves among all of them.

import type { HomeComponentId, StudyHome } from "@exporter/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { client } from "../../../client.ts";
import { ByKind } from "./ByKind.tsx";
import { EditHome } from "./EditHome.tsx";
import { Highlight } from "./Highlight.tsx";
import { History } from "./History.tsx";
import { Hot } from "./Hot.tsx";
import {
	COMPONENT_NAME,
	canMove,
	move,
	type Slot,
	setOn,
	showAll,
	togglePin,
} from "./layout.ts";
import type { Frame } from "./Module.tsx";
import { NewList } from "./NewList.tsx";
import { Readiness } from "./Readiness.tsx";
import { Starred } from "./Starred.tsx";
import { Topics } from "./Topics.tsx";
import { UpNext } from "./UpNext.tsx";

const COMPONENTS: Record<
	HomeComponentId,
	(props: { home: StudyHome; frame: Frame }) => React.ReactNode
> = {
	highlight: Highlight,
	upNext: UpNext,
	new: NewList,
	hot: Hot,
	topics: Topics,
	starred: Starred,
	byKind: ByKind,
	readiness: Readiness,
	history: History,
};

/** These two take the full width; the rest sit two to a row on a wide screen. */
const FULL: ReadonlySet<HomeComponentId> = new Set(["highlight", "upNext"]);

export function HomeModules({ home }: { home: StudyHome }) {
	const [slots, setSlots] = useState<Slot[]>(home.layout.components);
	const current = useRef(slots);
	const [notice, setNotice] = useState<string | null>(null);
	const [editing, setEditing] = useState(false);
	const editButton = useRef<HTMLButtonElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	const root = useRef<HTMLDivElement>(null);
	/**
	 * Where focus goes once a hidden component is gone: the next component's
	 * heading (or the one before), else Edit home. Left on the body, a
	 * following Enter would start a session (the hero's Enter key).
	 */
	const focusAfter = useRef<HomeComponentId | "edit" | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once the layout has rendered
	useEffect(() => {
		const target = focusAfter.current;
		if (target === null) return;
		focusAfter.current = null;
		const element =
			target === "edit"
				? editButton.current
				: root.current?.querySelector<HTMLElement>(
						`[data-slot="${target}"] h2`,
					);
		element?.focus();
	}, [slots]);

	/** The last layout the server saved, and the newest one not yet sent. */
	const confirmed = useRef(slots);
	const pending = useRef<Slot[] | null>(null);
	const saving = useRef(false);

	const show = useCallback((next: Slot[]) => {
		current.current = next;
		setSlots(next);
	}, []);

	const flush = useCallback(async () => {
		saving.current = true;
		while (pending.current !== null) {
			const sending = pending.current;
			pending.current = null;
			try {
				const saved = await client.study.setHomeLayout({ components: sending });
				confirmed.current = saved.components;
				if (pending.current === null) show(saved.components);
			} catch {
				if (pending.current === null) {
					show(confirmed.current);
					setNotice("Could not save the layout. It is back as it was.");
				}
			}
		}
		saving.current = false;
	}, [show]);

	const apply = useCallback(
		(next: Slot[]) => {
			show(next);
			setNotice(null);
			pending.current = next;
			if (!saving.current) void flush();
		},
		[show, flush],
	);

	function open() {
		opener.current = document.activeElement as HTMLElement | null;
		setEditing(true);
	}
	function close() {
		setEditing(false);
		const back = opener.current?.isConnected
			? opener.current
			: editButton.current;
		// After the sheet is gone, so the opener is focusable again.
		queueMicrotask(() => back?.focus());
	}

	const visible = slots.filter((s) => s.on);
	const hidden = slots.filter((s) => !s.on);

	return (
		<div className="st-modular" ref={root}>
			<div className="st-home-tools">
				{notice && (
					<p className="st-layout-notice" role="alert">
						{notice}
					</p>
				)}
				<button
					type="button"
					className="st-btn small"
					ref={editButton}
					onClick={open}
				>
					Edit home
				</button>
			</div>
			<div className="st-mods-wrap">
				<div className="st-mods">
					{visible.map((slot, i) => {
						const Component = COMPONENTS[slot.id];
						const frame: Frame = {
							pinned: slot.pinned,
							onTogglePin: () => apply(togglePin(current.current, slot.id)),
							onMoveUp: () => apply(move(current.current, slot.id, -1, true)),
							onMoveDown: () => apply(move(current.current, slot.id, 1, true)),
							onHide: () => {
								const next = visible[i + 1] ?? visible[i - 1];
								focusAfter.current = next ? next.id : "edit";
								apply(setOn(current.current, slot.id, false));
							},
							canMoveUp: canMove(slots, slot.id, -1, true),
							canMoveDown: canMove(slots, slot.id, 1, true),
						};
						return (
							<div
								key={slot.id}
								className="st-mod-slot"
								data-slot={slot.id}
								data-span={FULL.has(slot.id) ? "full" : "half"}
							>
								<Component home={home} frame={frame} />
							</div>
						);
					})}
				</div>
			</div>
			{hidden.length > 0 && (
				<p className="st-mods-note">
					{hidden.length} hidden:{" "}
					{hidden.map((s) => COMPONENT_NAME[s.id]).join(", ")} ·{" "}
					<button type="button" onClick={open}>
						Edit home
					</button>
				</p>
			)}
			{editing && (
				<EditHome
					slots={slots}
					onSetOn={(id, on) => apply(setOn(current.current, id, on))}
					onMove={(id, dir) => apply(move(current.current, id, dir, false))}
					onShowAll={() => apply(showAll(current.current))}
					onClose={close}
				/>
			)}
		</div>
	);
}
