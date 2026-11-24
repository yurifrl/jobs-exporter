import type { CvItemInput, CvKind } from "@exporter/contract";
import { type FormEvent, type KeyboardEvent, useState } from "react";
import { client } from "../../client.ts";
import { CvError, HEADER_LINES, joinTitle, useCv } from "./CvState.tsx";

type Draft = {
	line: string;
	text: string;
	title: string;
	company: string;
	period: string;
	link: string;
	weight: string;
};

const EMPTY: Draft = {
	line: "email",
	text: "",
	title: "",
	company: "",
	period: "",
	link: "",
	weight: "5",
};

/** The item to create from the form, or the reason it is not ready. */
function itemOf(
	kind: CvKind,
	draft: Draft,
	parentId: number | undefined,
): CvItemInput | string {
	switch (kind) {
		case "header":
			return draft.text.trim() === ""
				? "Write the line."
				: { kind, title: draft.line, text: draft.text.trim() };
		case "summary":
			return draft.text.trim() === ""
				? "Write the summary."
				: { kind, text: draft.text.trim() };
		case "bullet":
			return draft.text.trim() === ""
				? "Write the bullet."
				: { kind, parentId, text: draft.text.trim() };
		case "skill": {
			const weight = Number(draft.weight);
			return draft.title.trim() === ""
				? "Name the skill."
				: !Number.isInteger(weight) || weight < 1 || weight > 10
					? "The weight is a whole number from 1 to 10."
					: { kind, title: draft.title.trim(), weight };
		}
		case "experience":
			return draft.title.trim() === ""
				? "Write the role."
				: {
						kind,
						title: joinTitle(draft.title, draft.company),
						period: draft.period.trim() || null,
						text: draft.text.trim() || null,
					};
		case "project":
			return draft.title.trim() === ""
				? "Name the project."
				: {
						kind,
						title: draft.title.trim(),
						link: draft.link.trim() || null,
						text: draft.text.trim() || null,
					};
		case "highlight":
			return draft.title.trim() === ""
				? "Write the highlight."
				: { kind, title: draft.title.trim(), text: draft.text.trim() || null };
	}
}

/**
 * A small form that writes a new item into the library; with `pick` this CV
 * picks it too (a new bullet under a role). `parent` is the role or project
 * of a new bullet.
 */
export function CvNewItem({
	kind,
	parent,
	pick = false,
	onClose,
}: {
	kind: CvKind;
	parent?: { id: number };
	pick?: boolean;
	onClose: () => void;
}) {
	const { cv, run, flash } = useCv();
	const [draft, setDraft] = useState<Draft>(EMPTY);
	const [problem, setProblem] = useState<string | null>(null);
	const where = `new:${kind}:${parent?.id ?? ""}`;
	const set = (patch: Partial<Draft>) =>
		setDraft((was) => ({ ...was, ...patch }));

	async function submit(event?: FormEvent) {
		event?.preventDefault();
		const item = itemOf(kind, draft, parent?.id);
		if (typeof item === "string") {
			setProblem(item);
			return;
		}
		setProblem(null);
		const done = await run(where, async () => {
			const made = await client.cv.setItems({ items: [item] });
			const id = made.items[0]?.id;
			if (pick && id !== undefined) {
				await client.cv.setPicks({ id: cv.id, add: [{ item: id }] });
			}
			return id;
		});
		if (done.ok) {
			if (!pick && done.value !== undefined) {
				flash(done.value);
			}
			onClose();
		}
	}

	// Enter writes the item; Shift+Enter adds a line break.
	const submitOnEnter = (event: KeyboardEvent) => {
		if (
			event.key === "Enter" &&
			!event.shiftKey &&
			!event.nativeEvent.isComposing
		) {
			event.preventDefault();
			void submit();
		} else if (event.key === "Escape") {
			onClose();
		}
	};

	const text = (
		label: string,
		key: keyof Draft,
		options: { wide?: boolean; first?: boolean } = {},
	) =>
		options.wide ? (
			<textarea
				aria-label={label}
				placeholder={label}
				value={draft[key]}
				rows={3}
				// biome-ignore lint/a11y/noAutofocus: the click that opened the form asked for it
				autoFocus={options.first}
				spellCheck={false}
				onChange={(event) => set({ [key]: event.target.value })}
				onKeyDown={submitOnEnter}
			/>
		) : (
			<input
				type="text"
				aria-label={label}
				placeholder={label}
				value={draft[key]}
				// biome-ignore lint/a11y/noAutofocus: the click that opened the form asked for it
				autoFocus={options.first}
				spellCheck={false}
				onChange={(event) => set({ [key]: event.target.value })}
				onKeyDown={submitOnEnter}
			/>
		);

	return (
		<form className="cvx-newitem" onSubmit={(event) => void submit(event)}>
			{kind === "header" && (
				<select
					aria-label="Which line"
					value={draft.line}
					onChange={(event) => set({ line: event.target.value })}
				>
					{HEADER_LINES.map((line) => (
						<option key={line}>{line}</option>
					))}
				</select>
			)}
			{kind === "header" && text("The line", "text", { first: true })}
			{kind === "summary" &&
				text("The summary", "text", { wide: true, first: true })}
			{kind === "bullet" &&
				text("The bullet", "text", { wide: true, first: true })}
			{kind === "skill" && (
				<div className="cvx-newitem-line">
					{text("Skill", "title", { first: true })}
					<input
						type="number"
						aria-label="Weight, 1 to 10"
						min={1}
						max={10}
						value={draft.weight}
						className="cvx-weight-new"
						onChange={(event) => set({ weight: event.target.value })}
						onKeyDown={submitOnEnter}
					/>
				</div>
			)}
			{kind === "experience" && (
				<>
					{text("Role", "title", { first: true })}
					{text("Company", "company")}
					{text("Dates", "period")}
					{text("Context", "text", { wide: true })}
				</>
			)}
			{kind === "project" && (
				<>
					{text("Title", "title", { first: true })}
					{text("Link", "link")}
					{text("About", "text", { wide: true })}
				</>
			)}
			{kind === "highlight" && (
				<>
					{text("Highlight", "title", { first: true })}
					{text("More about it (optional)", "text", { wide: true })}
				</>
			)}
			<div className="cvx-newitem-acts">
				<button type="submit" className="primary cvx-small">
					{pick ? "Add to this CV" : "Add to the library"}
				</button>
				<button type="button" className="cvx-small" onClick={onClose}>
					Cancel
				</button>
			</div>
			{problem !== null && (
				<p className="cvx-error" role="alert">
					{problem}
				</p>
			)}
			<CvError where={where} />
		</form>
	);
}
