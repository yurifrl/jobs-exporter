// The exercises' code editor (ST5, design §7): a plain monospace textarea,
// no syntax colouring and no editor dependency (L38). Tab and Shift+Tab
// indent and outdent by two spaces; Esc leaves the editor (so Esc, then Tab,
// moves on); ⌘⏎ or Ctrl+Enter runs and ⌘⇧⏎ checks. Its height is fixed, so
// typing never moves anything; it scrolls sideways itself. A manifest's
// editor has a line-number gutter that scrolls with it and marks lines.

import { type KeyboardEvent, type Ref, useId, useRef } from "react";

const INDENT = "  ";

/** The text after Tab or Shift+Tab, with the new selection. */
export function indent(
	text: string,
	start: number,
	end: number,
	outdent: boolean,
): { text: string; start: number; end: number } {
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	// A plain Tab with no selection inserts two spaces at the caret.
	if (!outdent && start === end) {
		return {
			text: text.slice(0, start) + INDENT + text.slice(end),
			start: start + INDENT.length,
			end: start + INDENT.length,
		};
	}
	// Otherwise every line the selection touches moves by two spaces.
	const last = end > start && text[end - 1] === "\n" ? end - 1 : end;
	const newline = text.indexOf("\n", last);
	const blockEnd = newline === -1 ? text.length : newline;
	const lines = text.slice(lineStart, blockEnd).split("\n");
	let first = 0;
	let total = 0;
	const moved = lines.map((line, i) => {
		if (!outdent) {
			if (i === 0) first = INDENT.length;
			total += INDENT.length;
			return INDENT + line;
		}
		const cut = line.startsWith(INDENT) ? 2 : line.startsWith(" ") ? 1 : 0;
		if (i === 0) first = -cut;
		total -= cut;
		return line.slice(cut);
	});
	const next =
		text.slice(0, lineStart) + moved.join("\n") + text.slice(blockEnd);
	return {
		text: next,
		start: Math.max(lineStart, start + first),
		end: start === end ? Math.max(lineStart, start + first) : end + total,
	};
}

export type LineMark = "bad" | "ok";

export function CodeEditor({
	value,
	onChange,
	label,
	onRun,
	onCheck,
	gutter = false,
	marks = {},
	ref,
}: {
	value: string;
	onChange: (text: string) => void;
	/** The textarea's accessible name: "Your query", "Your manifest". */
	label: string;
	/** ⌘⏎ or Ctrl+Enter: Run, or Run tests. */
	onRun?: () => void;
	/** ⌘⇧⏎ or Ctrl+Shift+Enter: Check. */
	onCheck?: () => void;
	/** Line numbers beside the text (the manifest editor). */
	gutter?: boolean;
	/** Gutter marks by 1-based line: a failing assertion's line, a YAML error's line. */
	marks?: Record<number, LineMark>;
	ref?: Ref<HTMLTextAreaElement>;
}) {
	const hint = useId();
	const numbers = useRef<HTMLDivElement>(null);

	function key(event: KeyboardEvent<HTMLTextAreaElement>) {
		const area = event.currentTarget;
		if (event.key === "Escape") {
			// Leaves the editor; the player's second Esc ends the session.
			event.preventDefault();
			area.blur();
			return;
		}
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			if (event.shiftKey) onCheck?.();
			else onRun?.();
			return;
		}
		if (
			event.key === "Tab" &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey
		) {
			event.preventDefault();
			const next = indent(
				area.value,
				area.selectionStart,
				area.selectionEnd,
				event.shiftKey,
			);
			onChange(next.text);
			// Applied after React writes the new value.
			requestAnimationFrame(() => area.setSelectionRange(next.start, next.end));
		}
	}

	const count = Math.max(1, value.split("\n").length);
	return (
		<div className={gutter ? "st-code with-gutter" : "st-code"}>
			{gutter && (
				<div className="st-gutter" ref={numbers} aria-hidden="true">
					{Array.from({ length: count }, (_, i) => (
						<span
							// biome-ignore lint/suspicious/noArrayIndexKey: one number per line
							key={i}
							className={marks[i + 1] ? `st-ln-${marks[i + 1]}` : undefined}
						>
							{i + 1}
						</span>
					))}
				</div>
			)}
			<textarea
				ref={ref}
				className="st-editor"
				value={value}
				aria-label={label}
				aria-describedby={hint}
				wrap="off"
				spellCheck={false}
				autoCapitalize="off"
				autoCorrect="off"
				autoComplete="off"
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={key}
				onScroll={(event) => {
					if (numbers.current)
						numbers.current.scrollTop = event.currentTarget.scrollTop;
				}}
			/>
			<span id={hint} className="st-sr">
				Tab indents. Press Escape, then Tab, to leave the editor.
				{onRun ? " Command or Control and Enter runs." : ""}
				{onCheck ? " With Shift, it checks." : ""}
			</span>
		</div>
	);
}
