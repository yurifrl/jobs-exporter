import { useId, useRef, useState } from "react";
import { client } from "../../client.ts";
import { CvError, type Tagged, useWork } from "./CvState.tsx";

/** What a tag may be: lower case letters, digits and single hyphens, 1 to 24 characters. */
const TAG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TAG_MAX = 24;
const TAGS_MAX = 10;

/** A tag as the person typed it, made into one the API takes. */
function cleanTag(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, "-");
}

/**
 * The tags of one item as small quiet chips. "+ tag" opens a small box with the
 * tags in use to pick from: Enter adds, Backspace on an empty box removes the
 * last one, Esc closes. Tags belong to the item, so a change shows in every
 * CV that has it.
 */
export function CvTags({
	item,
	readOnly = false,
}: {
	item: { id: number } & Tagged;
	readOnly?: boolean;
}) {
	const { run, fail, clearFailure, tags: inUse } = useWork();
	const [adding, setAdding] = useState(false);
	const [draft, setDraft] = useState("");
	const listId = useId();
	const where = `tags:${item.id}`;
	const input = useRef<HTMLInputElement>(null);
	const stored = item.tags;

	const save = (next: string[]) =>
		run(where, () =>
			client.cv.setItems({ items: [{ id: item.id, tags: next }] }),
		);

	async function add() {
		const tag = cleanTag(draft);
		if (tag === "") {
			setAdding(false);
			return;
		}
		if (!TAG_PATTERN.test(tag) || tag.length > TAG_MAX) {
			fail(
				where,
				`A tag is lower case letters, digits and hyphens, up to ${TAG_MAX} characters.`,
			);
			return;
		}
		if (stored.includes(tag)) {
			setDraft("");
			return;
		}
		if (stored.length >= TAGS_MAX) {
			fail(where, `An item has at most ${TAGS_MAX} tags.`);
			return;
		}
		const done = await save([...stored, tag]);
		if (done.ok) {
			setDraft("");
			// The box stays open for the next tag.
			input.current?.focus();
		}
	}

	if (readOnly && item.tags.length === 0) {
		return null;
	}
	return (
		<div className="cvx-tagline">
			{stored.map((tag) => (
				<span key={tag} className="cvx-tagchip">
					{tag}
					{!readOnly && (
						<button
							type="button"
							aria-label={`Remove the tag ${tag}`}
							title="Remove the tag"
							onClick={() => void save(stored.filter((other) => other !== tag))}
						>
							×
						</button>
					)}
				</span>
			))}
			{!readOnly &&
				(adding ? (
					<>
						<input
							ref={input}
							className="cvx-taginput"
							type="text"
							aria-label="New tag"
							list={listId}
							value={draft}
							spellCheck={false}
							maxLength={TAG_MAX + 4}
							// biome-ignore lint/a11y/noAutofocus: the click on "+ tag" asked for the box
							autoFocus
							placeholder="tag"
							onChange={(event) => {
								setDraft(event.target.value);
								clearFailure(where);
							}}
							onKeyDown={(event) => {
								if (event.key === "Enter") {
									event.preventDefault();
									void add();
								} else if (event.key === "Escape") {
									setDraft("");
									setAdding(false);
								} else if (
									event.key === "Backspace" &&
									draft === "" &&
									stored.length > 0
								) {
									event.preventDefault();
									void save(stored.slice(0, -1));
								}
							}}
							onBlur={() => {
								if (draft.trim() === "") {
									setAdding(false);
								} else {
									void add().then(() => setAdding(false));
								}
							}}
						/>
						<datalist id={listId}>
							{inUse
								.filter((entry) => !stored.includes(entry.tag))
								.map((entry) => (
									<option key={entry.tag} value={entry.tag}>
										{entry.count}
									</option>
								))}
						</datalist>
					</>
				) : (
					<button
						type="button"
						className="cvx-tagadd"
						onClick={() => setAdding(true)}
					>
						+ tag
					</button>
				))}
			<CvError where={where} />
		</div>
	);
}

/**
 * Tags as chips to switch on: an item must have every tag switched on. Shows
 * the count beside each when it is given.
 */
export function TagFilter({
	tags,
	on,
	onChange,
	label,
}: {
	tags: { tag: string; count: number }[];
	on: string[];
	onChange: (tags: string[]) => void;
	label?: string;
}) {
	if (tags.length === 0) {
		return null;
	}
	return (
		<div className="cvx-tagfilter">
			{label !== undefined && <span className="muted small">{label}</span>}
			{tags.map(({ tag, count }) => {
				const active = on.includes(tag);
				return (
					<button
						key={tag}
						type="button"
						className={`cvx-tagchip pick ${active ? "on" : ""}`}
						aria-pressed={active}
						onClick={() =>
							onChange(active ? on.filter((t) => t !== tag) : [...on, tag])
						}
					>
						{tag}
						<span className="cvx-tagcount">{count}</span>
					</button>
				);
			})}
			{on.length > 0 && (
				<button type="button" className="cvx-q" onClick={() => onChange([])}>
					Clear
				</button>
			)}
		</div>
	);
}
