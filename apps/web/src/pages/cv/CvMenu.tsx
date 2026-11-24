import { type ReactNode, useEffect, useRef, useState } from "react";

/**
 * A small popover menu behind a "more" button. `children` get a function that
 * closes it, for the actions that should. Closes on Esc and on a click
 * outside.
 */
export function CvMenu({
	label,
	children,
}: {
	label: string;
	children: (close: () => void) => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const box = useRef<HTMLSpanElement>(null);

	useEffect(() => {
		if (!open) {
			return;
		}
		function outside(event: MouseEvent) {
			if (box.current && !box.current.contains(event.target as Node)) {
				setOpen(false);
			}
		}
		function onEscape(event: KeyboardEvent) {
			if (event.key === "Escape") {
				setOpen(false);
			}
		}
		document.addEventListener("mousedown", outside);
		document.addEventListener("keydown", onEscape);
		return () => {
			document.removeEventListener("mousedown", outside);
			document.removeEventListener("keydown", onEscape);
		};
	}, [open]);

	return (
		<span className="cvx-menu" ref={box}>
			<button
				type="button"
				className="cvx-q"
				aria-label={label}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen((was) => !was)}
			>
				…
			</button>
			{open && (
				<div className="cvx-menu-list" role="menu">
					{children(() => setOpen(false))}
				</div>
			)}
		</span>
	);
}
