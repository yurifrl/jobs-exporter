// The Edit home sheet: a switch and Move up / Move down per component, the
// fixed Start button row, Show all and Done. A modal dialog: focus moves in
// and stays in, Escape and the scrim close it, focus goes back to the opener.

import type { HomeComponentId } from "@exporter/contract";
import { useEffect, useId, useRef } from "react";
import {
	COMPONENT_NAME,
	COMPONENT_REASON,
	canMove,
	type Slot,
} from "./layout.ts";

const FOCUSABLE =
	'button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

export function EditHome({
	slots,
	onSetOn,
	onMove,
	onShowAll,
	onClose,
}: {
	slots: readonly Slot[];
	onSetOn: (id: HomeComponentId, on: boolean) => void;
	onMove: (id: HomeComponentId, dir: -1 | 1) => void;
	onShowAll: () => void;
	onClose: () => void;
}) {
	const titleId = useId();
	const sheet = useRef<HTMLElement>(null);

	// Focus the sheet on open; the page puts focus back on close.
	useEffect(() => {
		sheet.current?.focus();
	}, []);

	function onKeyDown(event: React.KeyboardEvent) {
		if (event.key === "Escape") {
			event.stopPropagation();
			onClose();
			return;
		}
		if (event.key !== "Tab" || !sheet.current) return;
		const items = [...sheet.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
		const first = items[0];
		const last = items[items.length - 1];
		if (!first || !last) return;
		const active = document.activeElement;
		if (event.shiftKey && (active === first || active === sheet.current)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && active === last) {
			event.preventDefault();
			first.focus();
		}
	}

	return (
		<>
			<div className="st-scrim" onClick={onClose} aria-hidden="true" />
			<aside
				className="st-sheet-panel"
				ref={sheet}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				onKeyDown={onKeyDown}
			>
				<div className="st-sheet-head">
					<h2 id={titleId} className="st-sheet-title">
						Edit home
					</h2>
					<button
						type="button"
						className="st-ibtn"
						aria-label="Close"
						onClick={onClose}
					>
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path d="M6 6l12 12M18 6L6 18" />
						</svg>
					</button>
				</div>
				<div className="st-sheet-body">
					<p>
						Turn components on or off and move them up or down. The Start button
						always stays first.
					</p>
					<ul className="st-edit-list">
						<li className="fixed">
							<span className="st-nm">
								Start button
								<small>Always first: one click and you are studying</small>
							</span>
						</li>
						{slots.map((slot) => (
							<li key={slot.id} className={slot.on ? undefined : "off"}>
								<span className="st-nm">
									{COMPONENT_NAME[slot.id]}
									<small>{COMPONENT_REASON[slot.id]}</small>
								</span>
								<span className="st-edit-tools">
									<button
										type="button"
										className="st-ibtn"
										aria-label={`Move ${COMPONENT_NAME[slot.id]} up`}
										disabled={!canMove(slots, slot.id, -1, false)}
										onClick={() => onMove(slot.id, -1)}
									>
										<svg viewBox="0 0 24 24" aria-hidden="true">
											<path d="M6 14.5l6-6 6 6" />
										</svg>
									</button>
									<button
										type="button"
										className="st-ibtn"
										aria-label={`Move ${COMPONENT_NAME[slot.id]} down`}
										disabled={!canMove(slots, slot.id, 1, false)}
										onClick={() => onMove(slot.id, 1)}
									>
										<svg viewBox="0 0 24 24" aria-hidden="true">
											<path d="M6 9.5l6 6 6-6" />
										</svg>
									</button>
									<button
										type="button"
										role="switch"
										className="st-switch"
										aria-checked={slot.on}
										aria-label={`Show ${COMPONENT_NAME[slot.id]}`}
										onClick={() => onSetOn(slot.id, !slot.on)}
									>
										<i className="st-switch-dot" />
									</button>
								</span>
							</li>
						))}
					</ul>
				</div>
				<div className="st-sheet-foot">
					<button type="button" className="st-btn" onClick={onShowAll}>
						Show all
					</button>
					<button type="button" className="st-btn primary" onClick={onClose}>
						Done
					</button>
				</div>
			</aside>
		</>
	);
}
