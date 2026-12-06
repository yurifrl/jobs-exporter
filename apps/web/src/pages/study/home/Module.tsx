// The frame of one home component: a title, a one-line reason, a pin button
// and a menu (Pin to top / Unpin, Move up, Move down, Hide from home). The
// frame only calls back; the home's layout lives with the home.

import type { StudyHome } from "@exporter/contract";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

/** What every home component gets from the page: its place in the layout. */
export type Frame = {
	pinned: boolean;
	onTogglePin: () => void;
	onMoveUp: () => void;
	onMoveDown: () => void;
	onHide: () => void;
	canMoveUp: boolean;
	canMoveDown: boolean;
};

export const NOTHING_YET =
	"Nothing here yet. The study update writes topic pages; they show up here.";

/** A new install: no entry of any kind exists. */
export function hasNoEntries(home: Pick<StudyHome, "byKind">): boolean {
	return home.byKind.every((k) => k.total === 0);
}

/** The one line a component shows when it has nothing to list. */
export function EmptyNote({
	home,
	children,
}: {
	home: Pick<StudyHome, "byKind">;
	children: ReactNode;
}) {
	return (
		<p className="st-mod-empty">
			{hasNoEntries(home) ? NOTHING_YET : children}
		</p>
	);
}

export function Module({
	title,
	reason,
	pinned,
	onTogglePin,
	onMoveUp,
	onMoveDown,
	onHide,
	canMoveUp = true,
	canMoveDown = true,
	action,
	children,
}: {
	title: string;
	/** One line saying why this is on the home now. */
	reason: string;
	pinned: boolean;
	onTogglePin: () => void;
	onMoveUp: () => void;
	onMoveDown: () => void;
	onHide: () => void;
	canMoveUp?: boolean;
	canMoveDown?: boolean;
	/** A link at the head's right, e.g. "See all". */
	action?: ReactNode;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const menuId = useId();
	const tools = useRef<HTMLDivElement>(null);
	const menuButton = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpen(false);
				menuButton.current?.focus();
			}
		};
		const onPointer = (event: Event) => {
			if (!tools.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("click", onPointer);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("click", onPointer);
		};
	}, [open]);

	const choose =
		(fn: () => void, hides = false) =>
		() => {
			setOpen(false);
			fn();
			if (!hides) menuButton.current?.focus();
		};

	return (
		<section className={`st-mod${pinned ? " pinned" : ""}`} aria-label={title}>
			<div className="st-mod-head">
				<div className="st-mod-title">
					{/* focusable from code: focus lands here when a component before it is hidden */}
					<h2 tabIndex={-1}>
						{title}
						{pinned && <span className="st-pinned-flag">Pinned</span>}
					</h2>
					<p className="st-mod-why">{reason}</p>
				</div>
				{action && <div className="st-mod-action">{action}</div>}
				<div className="st-mod-tools" ref={tools}>
					<button
						type="button"
						className="st-ibtn st-pin"
						aria-pressed={pinned}
						aria-label={`${pinned ? "Unpin" : "Pin"} ${title}`}
						onClick={onTogglePin}
					>
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path d="M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6" />
						</svg>
					</button>
					<button
						type="button"
						ref={menuButton}
						className="st-ibtn st-menu-btn"
						aria-label={`${title} options`}
						aria-haspopup="true"
						aria-expanded={open}
						aria-controls={menuId}
						onClick={() => setOpen((v) => !v)}
					>
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<circle cx="5" cy="12" r="1.2" />
							<circle cx="12" cy="12" r="1.2" />
							<circle cx="19" cy="12" r="1.2" />
						</svg>
					</button>
					{open && (
						<div className="st-mod-menu" id={menuId}>
							<button type="button" onClick={choose(onTogglePin)}>
								{pinned ? "Unpin" : "Pin to top"}
							</button>
							<button
								type="button"
								disabled={!canMoveUp}
								onClick={choose(onMoveUp)}
							>
								Move up
							</button>
							<button
								type="button"
								disabled={!canMoveDown}
								onClick={choose(onMoveDown)}
							>
								Move down
							</button>
							<hr />
							<button
								type="button"
								className="danger"
								onClick={choose(onHide, true)}
							>
								Hide from home
							</button>
						</div>
					)}
				</div>
			</div>
			{children}
		</section>
	);
}
