import type { CvItemInput } from "@exporter/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { client } from "../../client.ts";
import type { AddTarget } from "./CvState.tsx";
import {
	CvError,
	kindNoun,
	type LibItem,
	shortText,
	siblingsOf,
	splitTitle,
	textOf,
	useCv,
} from "./CvState.tsx";
import { CvTags, TagFilter } from "./CvTags.tsx";

/** The weight a skill made from the search box starts with. */
const NEW_SKILL_WEIGHT = 5;

/** One line for what a result is: the text, or the title with its dates or weight. */
function summaryOf(item: LibItem): string {
	switch (item.kind) {
		case "header":
			return `${item.title}: ${item.text}`;
		case "experience": {
			const { role, company } = splitTitle(item.title ?? "");
			return [role, company, item.period].filter((part) => part).join(" · ");
		}
		case "project":
			return [item.title, item.link].filter((part) => part).join(" · ");
		case "skill":
			return `${item.title} · weight ${item.weight}`;
		default:
			return textOf(item);
	}
}

/** The item a new thing made from the typed text is, or null when the kind cannot be made this way. */
function newItemFrom(target: AddTarget, text: string): CvItemInput | null {
	switch (target.kind) {
		case "bullet":
			return target.parent === null
				? null
				: { kind: "bullet", parentId: target.parent.id, text };
		case "summary":
			return { kind: "summary", text };
		case "skill":
			return { kind: "skill", title: text, weight: NEW_SKILL_WEIGHT };
		case "experience":
			return { kind: "experience", title: text };
		case "project":
			return { kind: "project", title: text };
		case "highlight":
			return { kind: "highlight", title: text };
		default:
			return null;
	}
}

function whereLine(target: AddTarget): string {
	const noun = kindNoun(target.kind);
	const article = /^[aeiou]/.test(noun) ? "an" : "a";
	if (target.place === "end" || target.anchor === null) {
		return target.parent !== null
			? `Add ${article} ${noun} to “${shortText(target.parent)}”`
			: `Add ${article} ${noun}`;
	}
	return `Add ${article} ${noun} ${target.place} “${shortText(target.anchor)}”`;
}

/**
 * The search modal behind "Add above", "Add below" and "Add": finds library
 * items that fit the place and are not in this CV, picks one there, or makes a
 * new one from the typed text. Arrows move, Enter adds and closes, Shift+Enter
 * adds and stays open, Esc closes.
 */
export function CvAddModal({
	target,
	onClose,
}: {
	target: AddTarget;
	onClose: () => void;
}) {
	const { cv, run, flash, requestFocus, library: items } = useCv();
	const dialog = useRef<HTMLDialogElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const [query, setQuery] = useState("");
	const [tags, setTags] = useState<string[]>([]);
	const [active, setActive] = useState(0);
	/** The item added last while the modal stays open: the next one goes after it. */
	const [lastAdded, setLastAdded] = useState<number | null>(null);
	const where = "add";

	const search = useRef<HTMLInputElement>(null);
	useEffect(() => {
		dialog.current?.showModal();
		search.current?.focus();
	}, []);

	/** Library items that fit the place: a bullet belongs to its role, so only that role's bullets. */
	const fitting = useMemo(
		() =>
			items
				.filter((item) => item.kind === target.kind)
				.filter(
					(item) =>
						target.kind !== "bullet" || item.parentId === target.parent?.id,
				)
				.sort((a, b) => a.position - b.position || a.id - b.id),
		[items, target],
	);

	const tagCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const item of fitting) {
			for (const tag of item.tags) {
				counts.set(tag, (counts.get(tag) ?? 0) + 1);
			}
		}
		return [...counts.entries()]
			.map(([tag, count]) => ({ tag, count }))
			.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
	}, [fitting]);

	const results = useMemo(() => {
		const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		return fitting.filter((item) => {
			if (!tags.every((tag) => item.tags.includes(tag))) {
				return false;
			}
			const haystack = [
				item.title,
				item.text,
				item.slug,
				item.link,
				item.period,
				...item.tags,
			]
				.join(" ")
				.toLowerCase();
			return words.every((word) => haystack.includes(word));
		});
	}, [fitting, query, tags]);

	const typed = query.trim();
	const canCreate = typed !== "" && newItemFrom(target, typed) !== null;
	const rows = results.length + (canCreate ? 1 : 0);
	const current = Math.min(active, Math.max(rows - 1, 0));

	// Keep the chosen row in view while the arrows move.
	// biome-ignore lint/correctness/useExhaustiveDependencies: moves with the chosen row
	useEffect(() => {
		list.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest" });
	}, [current, results]);

	/** The item the new pick goes after: null for first, undefined for its natural place. */
	function placeAfter(): number | null | undefined {
		if (lastAdded !== null) {
			return lastAdded;
		}
		const group = siblingsOf(cv.items, target.kind, target.parent?.id ?? null);
		if (target.place === "below" && target.anchor !== null) {
			return target.anchor.id;
		}
		if (target.place === "above" && target.anchor !== null) {
			const at = group.findIndex((other) => other.id === target.anchor?.id);
			return at > 0 ? (group[at - 1]?.id ?? null) : null;
		}
		return group.length > 0 ? group[group.length - 1]?.id : undefined;
	}

	async function finish(id: number, keepOpen: boolean) {
		if (keepOpen) {
			setLastAdded(id);
			setQuery("");
			setActive(0);
		} else {
			flash(id);
			onClose();
		}
	}

	async function add(
		item: LibItem,
		options: { keepOpen: boolean; bullets?: boolean },
	) {
		const done = await run(where, async () => {
			const withBullets =
				item.kind === "experience" || item.kind === "project"
					? { withBullets: options.bullets === false ? "no" : "yes" }
					: {};
			const after = placeAfter();
			await client.cv.setPicks({
				id: cv.id,
				add: [
					{
						item: item.id,
						...(after === undefined ? {} : { after }),
						...withBullets,
					} as { item: number; after?: number | null },
				],
			});
		});
		if (done.ok) {
			await finish(item.id, options.keepOpen);
		}
	}

	async function create(keepOpen: boolean) {
		const input = newItemFrom(target, typed);
		if (input === null) {
			return;
		}
		const done = await run(where, async () => {
			const made = await client.cv.setItems({ items: [input] });
			const id = made.items[0]?.id;
			if (id === undefined) {
				return null;
			}
			const after = placeAfter();
			await client.cv.setPicks({
				id: cv.id,
				add: [{ item: id, ...(after === undefined ? {} : { after }) }],
			});
			return id;
		});
		if (done.ok && done.value !== null) {
			if (!keepOpen) {
				// A new bullet or title: put the caret in it, so it can be worded now.
				requestFocus(done.value);
			}
			await finish(done.value, keepOpen);
		}
	}

	function choose(index: number, keepOpen: boolean) {
		const item = results[index];
		if (item !== undefined) {
			void add(item, { keepOpen });
		} else if (canCreate) {
			void create(keepOpen);
		}
	}

	const noun = kindNoun(target.kind);
	const subtitle =
		target.parent !== null
			? `Under ${shortText(target.parent)}`
			: target.place === "end"
				? "At the end of the list"
				: null;

	return (
		<dialog
			ref={dialog}
			className="cvx-dialog cvx-addmodal"
			aria-labelledby="cvx-add-title"
			onClose={onClose}
			onMouseDown={(event) => {
				if (event.target === dialog.current) {
					onClose();
				}
			}}
		>
			<div className="panel-head">
				<div>
					<h2 id="cvx-add-title">{whereLine(target)}</h2>
					{subtitle !== null && <div className="muted small">{subtitle}</div>}
				</div>
				<button type="button" className="cvx-q" onClick={onClose}>
					Close
				</button>
			</div>
			<input
				type="text"
				ref={search}
				className="cvx-addsearch"
				role="combobox"
				aria-expanded="true"
				aria-controls="cvx-add-results"
				aria-label="Search the library by text, id or tag"
				placeholder={`Search ${noun}s in the library by text, id or tag`}
				value={query}
				spellCheck={false}
				onChange={(event) => {
					setQuery(event.target.value);
					setActive(0);
				}}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault();
						if (rows > 0) {
							const step = event.key === "ArrowDown" ? 1 : -1;
							setActive((current + step + rows) % rows);
						}
					} else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
						event.preventDefault();
						choose(current, event.shiftKey);
					}
				}}
			/>
			<TagFilter
				tags={tagCounts}
				on={tags}
				onChange={(next) => {
					setTags(next);
					setActive(0);
				}}
			/>
			<div
				className="cvx-addresults"
				id="cvx-add-results"
				role="listbox"
				aria-label="Matching library items"
				ref={list}
			>
				{results.length === 0 && (
					<div className="cvx-empty">
						{fitting.length === 0
							? `The library has no ${noun} that this CV lacks${target.kind === "bullet" ? " for this role" : ""}.`
							: "Nothing in the library matches."}
					</div>
				)}
				{results.map((item, index) => {
					const bundled = item.kind === "experience" || item.kind === "project";
					return (
						// biome-ignore lint/a11y/useKeyWithClickEvents: the search box handles the keys
						<div
							key={item.id}
							role="option"
							tabIndex={-1}
							aria-selected={index === current}
							className={`cvx-addrow ${index === current ? "active" : ""}`}
							onMouseMove={() => setActive(index)}
							onClick={(event) => {
								if (!(event.target as HTMLElement).closest("button")) {
									void add(item, { keepOpen: event.shiftKey });
								}
							}}
						>
							<div className="cvx-addmain">
								<span className="cvx-rid left">{item.slug}</span>
								<div className="cvx-addtext">{summaryOf(item)}</div>
								<CvTags item={item} readOnly />
							</div>
							<span className="cvx-addacts">
								<button
									type="button"
									className="cvx-add"
									onClick={(event) =>
										void add(item, { keepOpen: event.shiftKey })
									}
								>
									Add
								</button>
								{bundled && (
									<button
										type="button"
										className="cvx-q"
										title="Add it without its bullets"
										onClick={(event) =>
											void add(item, {
												keepOpen: event.shiftKey,
												bullets: false,
											})
										}
									>
										Without bullets
									</button>
								)}
							</span>
						</div>
					);
				})}
				{canCreate && (
					// biome-ignore lint/a11y/useKeyWithClickEvents: the search box handles the keys
					<div
						role="option"
						tabIndex={-1}
						aria-selected={current === results.length}
						className={`cvx-addrow create ${current === results.length ? "active" : ""}`}
						onMouseMove={() => setActive(results.length)}
						onClick={(event) => void create(event.shiftKey)}
					>
						<div className="cvx-addmain">
							<div className="cvx-addtext">
								Create “{typed.length > 60 ? `${typed.slice(0, 60)}…` : typed}”
								as a new {noun}
							</div>
							<div className="muted small">
								It is added to the library and this CV, at this place.
							</div>
						</div>
						<span className="cvx-addacts">
							<button type="button" className="cvx-add">
								Create
							</button>
						</span>
					</div>
				)}
				{target.kind === "header" && typed !== "" && (
					<div className="cvx-empty">
						A header line needs to say which line it is: make it on the Library
						page.
					</div>
				)}
			</div>
			<CvError where={where} />
			<p className="muted small cvx-addhint">
				Up and down choose, Enter adds, Shift+Enter adds and stays open to add
				more, Esc closes.
			</p>
		</dialog>
	);
}
