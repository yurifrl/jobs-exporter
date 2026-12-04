// The simulated terminal of a shell exercise (ST5, design §7): a fixed-height
// scrollback with the dataset's prompt, pre-filled with the exercise's start
// commands, and an input line. Enter runs the line through `runShell` (pure,
// local, nothing runs anywhere); Up and Down walk the history; `clear`
// empties the scrollback. The scrollback is drawn from the lines typed, so a
// reload that keeps them shows the same screen.

import { runShell, type ShellDataset } from "@exporter/blocks";
import { useEffect, useRef, useState } from "react";

/** The longest line the answer may carry (`commands` in study.answer). */
export const LINE_MAX = 300;

export type Entry = { line: string; output: string };

/**
 * What the scrollback shows after `lines` (the start commands, then the
 * typed ones): each line with its output, from after the last `clear`.
 */
export function scrollback(
	dataset: ShellDataset,
	lines: readonly string[],
): Entry[] {
	let entries: Entry[] = [];
	lines.forEach((line, i) => {
		if (line.trim() === "clear") {
			entries = [];
			return;
		}
		entries.push({
			line,
			output: runShell(dataset, line, lines.slice(0, i)).output,
		});
	});
	return entries;
}

export function promptOf(dataset: ShellDataset): string {
	return `${dataset.user}@${dataset.host}:${dataset.cwd}$`;
}

export function Terminal({
	dataset,
	start,
	lines,
	onLine,
}: {
	dataset: ShellDataset;
	/** Commands already run when the exercise opens. */
	start: readonly string[];
	/** The lines typed so far. */
	lines: readonly string[];
	onLine: (line: string) => void;
}) {
	const [input, setInput] = useState("");
	/** Where Up and Down are in the history; null at the fresh line. */
	const [back, setBack] = useState<number | null>(null);
	const log = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLInputElement>(null);
	const all = [...start, ...lines];
	const entries = scrollback(dataset, all);
	const prompt = promptOf(dataset);

	// A new line scrolls the scrollback to its end, inside the box only.
	useEffect(() => {
		const box = log.current;
		if (box && lines.length >= 0) box.scrollTop = box.scrollHeight;
	}, [lines.length]);

	function run() {
		const line = input.slice(0, LINE_MAX);
		setInput("");
		setBack(null);
		if (line.trim() === "") return;
		onLine(line);
	}

	function walk(step: -1 | 1) {
		if (all.length === 0) return;
		const from = back ?? all.length;
		const to = Math.min(all.length, Math.max(0, from + step));
		setBack(to === all.length ? null : to);
		setInput(to === all.length ? "" : (all[to] ?? ""));
	}

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a click on the screen puts the caret in the input; the keyboard reaches the input directly
		<div
			className="st-shell"
			onClick={() => {
				if (!window.getSelection()?.toString()) field.current?.focus();
			}}
		>
			<div
				ref={log}
				className="st-shell-log"
				role="log"
				aria-live="polite"
				aria-label="Terminal output"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the scrollback scrolls sideways; the keyboard must reach it
				tabIndex={0}
			>
				<div className="st-shell-lines">
					{entries.map((entry, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the scrollback only grows, in order
						<div key={i}>
							<span className="st-shell-prompt">{prompt}</span> {entry.line}
							{entry.output !== "" && `\n${entry.output}`}
						</div>
					))}
				</div>
			</div>
			<label className="st-shell-input">
				<span className="st-shell-prompt" aria-hidden="true">
					{prompt}
				</span>
				<span className="st-sr">Command</span>
				<input
					ref={field}
					value={input}
					maxLength={LINE_MAX}
					spellCheck={false}
					autoCapitalize="off"
					autoCorrect="off"
					autoComplete="off"
					enterKeyHint="send"
					onChange={(event) => {
						setInput(event.target.value);
						setBack(null);
					}}
					onFocus={(event) => {
						// On a phone the keyboard opens: keep the line in view.
						const target = event.currentTarget;
						setTimeout(
							() => target.scrollIntoView?.({ block: "nearest" }),
							300,
						);
					}}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							run();
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							walk(-1);
						} else if (event.key === "ArrowDown") {
							event.preventDefault();
							walk(1);
						}
					}}
				/>
			</label>
		</div>
	);
}
