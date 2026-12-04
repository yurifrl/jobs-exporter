// The home's components in the saved order, hidden ones left out, and the
// layout changes: each one computes the whole new layout, shows it at once and
// sends it to `study.setHomeLayout`; a failed save puts the old layout back
// with a notice. The menu moves a component among the visible ones; the
// Edit home sheet moves among all of them.

import type { HomeComponentId, StudyHome } from "@exporter/contract";
import { useCallback, useRef, useState } from "react";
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
import { UpNext } from "./UpNext.tsx";

const COMPONENTS: Record<
	HomeComponentId,
	(props: { home: StudyHome; frame: Frame }) => React.ReactNode
> = {
	highlight: Highlight,
	upNext: UpNext,
	new: NewList,
	hot: Hot,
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

	const apply = useCallback(async (next: Slot[]) => {
		const previous = current.current;
		current.current = next;
		setSlots(next);
		setNotice(null);
		try {
			await client.study.setHomeLayout({ components: next });
		} catch {
			current.current = previous;
			setSlots(previous);
			setNotice("Could not save the layout. It is back as it was.");
		}
	}, []);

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
		<div className="st-modular">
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
					{visible.map((slot) => {
						const Component = COMPONENTS[slot.id];
						const frame: Frame = {
							pinned: slot.pinned,
							onTogglePin: () => apply(togglePin(slots, slot.id)),
							onMoveUp: () => apply(move(slots, slot.id, -1, true)),
							onMoveDown: () => apply(move(slots, slot.id, 1, true)),
							onHide: () => apply(setOn(slots, slot.id, false)),
							canMoveUp: canMove(slots, slot.id, -1, true),
							canMoveDown: canMove(slots, slot.id, 1, true),
						};
						return (
							<div
								key={slot.id}
								className="st-mod-slot"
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
