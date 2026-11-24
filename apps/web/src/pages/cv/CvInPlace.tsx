import {
	type KeyboardEvent,
	type Ref,
	useEffect,
	useRef,
	useState,
} from "react";

type Props = {
	value: string;
	/** Called on blur or Enter when the text changed. The text stays in the box if the save fails. */
	onSave: (value: string) => void;
	/**
	 * `line`: one line; Enter saves. `text`: wraps; Enter saves and Shift+Enter
	 * adds a line break, except with `multiline`, where Enter adds a break and
	 * Ctrl or Cmd+Enter saves.
	 */
	mode?: "line" | "text";
	multiline?: boolean;
	className?: string;
	label: string;
	placeholder?: string;
	/** For a number box (a skill's weight). */
	number?: { min: number; max: number };
	/** A box as wide as its text, for a tag. */
	fit?: boolean;
	ref?: Ref<HTMLInputElement | HTMLTextAreaElement>;
};

/**
 * Text edited where it is shown, in the app's input look: nothing around it
 * until it is hovered or focused. Saves on blur or Enter, Esc puts the saved
 * text back. A later reload does not touch the box while it has the focus.
 */
export function CvInPlace({
	value,
	onSave,
	mode = "line",
	multiline = false,
	className,
	label,
	placeholder,
	number,
	fit = false,
	ref,
}: Props) {
	const [draft, setDraft] = useState(value);
	const focused = useRef(false);
	const cancelled = useRef(false);
	const own = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

	useEffect(() => {
		if (!focused.current) {
			setDraft(value);
		}
	}, [value]);

	// A browser that cannot size a textarea to its text needs it done by hand.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the draft changes the height
	useEffect(() => {
		const element = own.current;
		if (
			mode === "text" &&
			element instanceof HTMLTextAreaElement &&
			!CSS.supports("field-sizing", "content")
		) {
			element.style.height = "auto";
			element.style.height = `${element.scrollHeight + 2}px`;
		}
	}, [draft, mode]);

	function commit() {
		if (cancelled.current) {
			cancelled.current = false;
			setDraft(value);
			return;
		}
		const next = multiline ? draft : draft.replace(/\s*\n\s*/g, " ");
		if (next.trim() !== value.trim()) {
			onSave(next.trim());
		} else {
			setDraft(value);
		}
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Escape") {
			cancelled.current = true;
			(event.currentTarget as HTMLElement).blur();
			return;
		}
		if (event.key !== "Enter" || event.nativeEvent.isComposing) {
			return;
		}
		const saves = multiline
			? event.metaKey || event.ctrlKey
			: mode === "line" || !event.shiftKey;
		if (saves) {
			event.preventDefault();
			(event.currentTarget as HTMLElement).blur();
		}
	}

	function bind(element: HTMLInputElement | HTMLTextAreaElement | null) {
		own.current = element;
		if (typeof ref === "function") {
			ref(element);
		} else if (ref) {
			ref.current = element;
		}
	}

	const shared = {
		className: `cvx-inplace ${className ?? ""}`.trim(),
		value: draft,
		"aria-label": label,
		placeholder,
		spellCheck: false,
		onChange: (event: { target: { value: string } }) =>
			setDraft(event.target.value),
		onFocus: () => {
			focused.current = true;
		},
		onBlur: () => {
			focused.current = false;
			commit();
		},
		onKeyDown,
	};

	return mode === "text" ? (
		<textarea {...shared} ref={bind} rows={1} title={label} />
	) : (
		<input
			{...shared}
			ref={bind}
			type={number ? "number" : "text"}
			min={number?.min}
			max={number?.max}
			style={
				fit && !CSS.supports("field-sizing", "content")
					? { width: `${Math.max(2, draft.length + 1)}ch` }
					: undefined
			}
		/>
	);
}
