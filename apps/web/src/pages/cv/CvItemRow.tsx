import {
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { client } from "../../client.ts";
import { CvInPlace } from "./CvInPlace.tsx";
import { CvMenu } from "./CvMenu.tsx";
import type { Sorting } from "./CvReorder.tsx";
import { Marks } from "./CvReview.tsx";
import {
	CvError,
	joinTitle,
	kindNoun,
	type PickItem,
	slugProblem,
	splitTitle,
	useCollapsed,
	useCv,
	usedInLine,
	useFlash,
	useWork,
	validWeight,
	WEIGHT_PROBLEM,
} from "./CvState.tsx";
import { CvTags } from "./CvTags.tsx";

/** The pieces of the "This CV" column that edit one pick: a row, a role, a skill tag. */

/** The kinds that can have a new wording; a role or a project is edited in place. */
const VERSIONED = ["header", "summary", "skill", "bullet", "highlight"];

type Box = HTMLInputElement | HTMLTextAreaElement;

/** Gives the caret to the item's first box when it was asked for (a new version, a new item). */
export function useFocusRequest(id: number, box: RefObject<Box | null>) {
	const { focusRequest, requestFocus } = useWork();
	useEffect(() => {
		if (focusRequest === id && box.current) {
			box.current.focus();
			requestFocus(null);
		}
	}, [focusRequest, id, box, requestFocus]);
}

/** "This item is in 3 CVs." while the row has the focus, when more than one CV has it. */
function UsedInHint({ item }: { item: PickItem }) {
	const line = usedInLine(item);
	return line === "" ? null : <div className="cvx-hint">{line}</div>;
}

function Grip({ item, sorting }: { item: PickItem; sorting: Sorting }) {
	return (
		<button
			type="button"
			className="cvx-grip"
			aria-label="Move: drag it, or press an arrow key"
			title="Drag to reorder. With the keyboard, press an arrow key."
			{...sorting.grip(item)}
		>
			<svg viewBox="0 0 8 13" aria-hidden="true">
				<circle cx="1.8" cy="2" r="1.1" />
				<circle cx="6.2" cy="2" r="1.1" />
				<circle cx="1.8" cy="6.5" r="1.1" />
				<circle cx="6.2" cy="6.5" r="1.1" />
				<circle cx="1.8" cy="11" r="1.1" />
				<circle cx="6.2" cy="11" r="1.1" />
			</svg>
		</button>
	);
}

/**
 * The id in small monospace; a click turns it into a box to rename it. The
 * box checks the new id as it is typed against the ids of the library: one
 * that another item has, or that breaks the rule, is said so and cannot be
 * saved.
 */
export function IdLabel({ item }: { item: { id: number; slug: string } }) {
	const { run } = useWork();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(item.slug);
	const [taken, setTaken] = useState<ReadonlySet<string> | null>(null);
	const cancelled = useRef(false);

	useEffect(() => {
		if (!editing) {
			return;
		}
		let live = true;
		client.cv.listItems({}).then(
			(done) => {
				if (live) {
					setTaken(
						new Set(
							done.items
								.filter((other) => other.id !== item.id)
								.map((other) => other.slug),
						),
					);
				}
			},
			() => undefined,
		);
		return () => {
			live = false;
		};
	}, [editing, item.id]);

	if (editing) {
		const problem =
			draft.trim() === item.slug || taken === null
				? null
				: slugProblem(draft, taken);
		const unchanged = draft.trim() === item.slug;
		const stop = () => setEditing(false);
		const save = () => {
			stop();
			if (!unchanged && problem === null) {
				void run(`item:${item.id}`, () =>
					client.cv.setItems({
						items: [{ id: item.id, slug: draft.trim() }],
					}),
				);
			}
		};
		return (
			<span className="cvx-rename">
				<span className="cvx-rename-row">
					<input
						className="cvx-inplace cvx-rid-edit"
						// biome-ignore lint/a11y/noAutofocus: the click that opened it asked for the box
						autoFocus
						aria-label="Readable id"
						aria-invalid={problem !== null}
						value={draft}
						spellCheck={false}
						onFocus={(event) => event.currentTarget.select()}
						onChange={(event) => setDraft(event.target.value)}
						onBlur={() => {
							// Leaving the box saves a good id and drops a bad one.
							if (cancelled.current) {
								cancelled.current = false;
								stop();
							} else {
								save();
							}
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								if (problem === null) {
									event.currentTarget.blur();
								}
							} else if (event.key === "Escape") {
								cancelled.current = true;
								event.currentTarget.blur();
							}
						}}
					/>
					<button
						type="button"
						className="cvx-small primary"
						disabled={unchanged || problem !== null || taken === null}
						// Keep the box focused, so the click is not a blur first.
						onMouseDown={(event) => event.preventDefault()}
						onClick={save}
					>
						Save
					</button>
				</span>
				{problem !== null && (
					<span className="cvx-rename-problem" role="alert">
						{problem}
					</span>
				)}
			</span>
		);
	}
	return (
		<button
			type="button"
			className="cvx-rid"
			title="Click to rename the id"
			onClick={() => {
				setDraft(item.slug);
				setTaken(null);
				setEditing(true);
			}}
		>
			{item.slug}
		</button>
	);
}

/** "Duplicate", "Move to library" and the move entries of one pick, for a row and for a role. */
function useActions(item: PickItem) {
	const { cv, run, requestFocus, flash, startAdd, tagFilter } = useCv();
	const where = item.kind === "skill" ? "skills" : `item:${item.id}`;
	const parent =
		item.kind === "bullet"
			? (cv.items.find((other) => other.id === item.parentId) ?? null)
			: null;
	return {
		where,
		dimmed:
			tagFilter.length > 0 &&
			!tagFilter.every((tag) => item.tags.includes(tag)),
		insert(place: "above" | "below") {
			startAdd({ kind: item.kind, parent, anchor: item, place });
		},
		/** One click: the copy goes into this CV just above the original, with the caret in its text. */
		async duplicate() {
			const done = await run(where, () =>
				client.cv.duplicateItem({ id: item.id, inVersionId: cv.id }),
			);
			if (done.ok) {
				requestFocus(done.value.item.id);
				flash(done.value.item.id);
			}
		},
		async remove() {
			await run(where, () =>
				client.cv.setPicks({ id: cv.id, remove: [item.id] }),
			);
		},
	};
}

/** "Add above" and "Add below": quiet until the row is hovered or has the focus. */
function InsertButtons({
	actions,
	noun,
}: {
	actions: ReturnType<typeof useActions>;
	noun: string;
}) {
	return (
		<>
			<button
				type="button"
				className="cvx-insert above"
				title={`Search the library for a ${noun} to put above this one`}
				onClick={() => actions.insert("above")}
			>
				Add above
			</button>
			<button
				type="button"
				className="cvx-insert below"
				title={`Search the library for a ${noun} to put below this one`}
				onClick={() => actions.insert("below")}
			>
				Add below
			</button>
		</>
	);
}

function InsertEntries({
	actions,
	close,
}: {
	actions: ReturnType<typeof useActions>;
	close: () => void;
}) {
	return (
		<>
			{(["above", "below"] as const).map((place) => (
				<button
					key={place}
					type="button"
					role="menuitem"
					onClick={() => {
						close();
						actions.insert(place);
					}}
				>
					Add {place}
				</button>
			))}
		</>
	);
}

function MoveEntries({
	item,
	sorting,
	close,
	noun,
}: {
	item: PickItem;
	sorting: Sorting;
	close: () => void;
	noun: string;
}) {
	return (
		<>
			{(["up", "down"] as const).map((way) => {
				const delta = way === "up" ? -1 : 1;
				return (
					<button
						key={way}
						type="button"
						role="menuitem"
						disabled={!sorting.canMove(item, delta)}
						onClick={() => {
							close();
							sorting.move(item, delta);
						}}
					>
						Move {noun} {way}
					</button>
				);
			})}
		</>
	);
}

/** A pick with one text: a summary, a bullet, a header line or a highlight. */
export function ItemRow({
	item,
	sorting,
	field,
	label,
	multiline = false,
}: {
	item: PickItem;
	sorting: Sorting;
	/** Which field holds the text. */
	field: "text" | "title";
	/** For a header line: its name, before the text. */
	label?: string;
	multiline?: boolean;
}) {
	const { run } = useCv();
	const actions = useActions(item);
	const box = useRef<Box>(null);
	useFocusRequest(item.id, box);
	const { className, ...drop } = sorting.target(item);
	const value = (field === "text" ? item.text : item.title) ?? "";
	const removed = item.pending === "removed";
	const flashing = useFlash<HTMLDivElement>(item.id);

	return (
		<div
			ref={flashing.ref}
			className={`cvx-row ${removed ? "is-removed" : ""} ${actions.dimmed ? "dim" : ""} ${className} ${flashing.className}`}
			{...drop}
		>
			<InsertButtons actions={actions} noun={kindNoun(item.kind)} />
			<Grip item={item} sorting={sorting} />
			<div className="cvx-main">
				{label !== undefined && <span className="cvx-rowlabel">{label}</span>}
				<CvInPlace
					ref={box}
					mode="text"
					multiline={multiline}
					value={value}
					label={label ?? "Text"}
					onSave={(next) =>
						void run(actions.where, () =>
							client.cv.setItems({ items: [{ id: item.id, [field]: next }] }),
						)
					}
				/>
				<CvTags item={item} />
			</div>
			<div className="cvx-side">
				<IdLabel item={item} />
				<span className="cvx-acts">
					{!removed && VERSIONED.includes(item.kind) && (
						<button
							type="button"
							className="cvx-q"
							title="Copy this item. The copy goes just above it."
							onClick={() => void actions.duplicate()}
						>
							Duplicate
						</button>
					)}
					{!removed && (
						<button
							type="button"
							className="cvx-q danger"
							onClick={() => void actions.remove()}
						>
							Move to library
						</button>
					)}
					<CvMenu label="More for this item">
						{(close) => (
							<>
								<InsertEntries actions={actions} close={close} />
								<MoveEntries
									item={item}
									sorting={sorting}
									close={close}
									noun="item"
								/>
							</>
						)}
					</CvMenu>
				</span>
			</div>
			<div className="cvx-under">
				<Marks item={item} />
				<UsedInHint item={item} />
				<CvError where={actions.where} />
			</div>
		</div>
	);
}

/** A labelled box of a role or a project. The line under it shows while it has the focus. */
function Field({
	label,
	item,
	children,
}: {
	label: string;
	item: PickItem;
	children: ReactNode;
}) {
	return (
		<div className="cvx-field">
			<span className="cvx-flabel">{label}</span>
			{children}
			<UsedInHint item={item} />
		</div>
	);
}

/** An experience or a project: its fields, then its bullets. */
export function RoleBlock({
	item,
	sorting,
}: {
	item: PickItem;
	sorting: Sorting;
}) {
	const { cv, run, tagFilter, startAdd } = useCv();
	const actions = useActions(item);
	const isRole = item.kind === "experience";
	const [closed, toggle] = useCollapsed(
		`role:${item.id}`,
		// The first role opens by itself; the rest wait.
		cv.items.find((other) => other.kind === item.kind)?.id !== item.id,
	);
	const bullets = cv.items.filter(
		(other) => other.kind === "bullet" && other.parentId === item.id,
	);
	const { className, ...drop } = sorting.target(item);
	const split = splitTitle(item.title ?? "");
	const removed = item.pending === "removed";
	const flashing = useFlash<HTMLDivElement>(item.id);
	const matches = (other: PickItem) =>
		tagFilter.every((tag) => other.tags.includes(tag));
	const dimmed =
		tagFilter.length > 0 && !matches(item) && !bullets.some(matches);

	const save = (patch: Record<string, string | null>) =>
		void run(actions.where, () =>
			client.cv.setItems({ items: [{ id: item.id, ...patch }] }),
		);

	return (
		<div
			ref={flashing.ref}
			className={`cvx-role ${closed ? "closed" : ""} ${removed ? "is-removed" : ""} ${dimmed ? "dim" : ""} ${className} ${flashing.className}`}
			{...drop}
		>
			<InsertButtons actions={actions} noun={isRole ? "role" : "project"} />
			<div className="cvx-role-head">
				<Grip item={item} sorting={sorting} />
				<button
					type="button"
					className="cvx-chev"
					aria-expanded={!closed}
					aria-label={`${closed ? "Expand" : "Collapse"} ${item.title ?? "this item"}`}
					onClick={toggle}
				/>
				<div className="cvx-ttl">
					{isRole ? split.role : item.title}
					<span>
						{isRole
							? [split.company, item.period].filter((part) => part).join(" · ")
							: item.link}
					</span>
				</div>
				<IdLabel item={item} />
				<span className="cvx-acts">
					{!removed && (
						<button
							type="button"
							className="cvx-q danger"
							title={`Move the ${isRole ? "role" : "project"} with its bullets to the library`}
							onClick={() => void actions.remove()}
						>
							Move to library
						</button>
					)}
					<CvMenu label="More for this item">
						{(close) => (
							<>
								<InsertEntries actions={actions} close={close} />
								<MoveEntries
									item={item}
									sorting={sorting}
									close={close}
									noun={isRole ? "role" : "project"}
								/>
							</>
						)}
					</CvMenu>
				</span>
			</div>
			<Marks item={item} />
			<CvError where={actions.where} />
			{!closed && (
				<div className="cvx-role-body">
					{isRole ? (
						<>
							<Field label="Role" item={item}>
								<CvInPlace
									className="boxed"
									value={split.role}
									label="Role"
									onSave={(next) =>
										save({ title: joinTitle(next, split.company) })
									}
								/>
							</Field>
							<Field label="Company" item={item}>
								<CvInPlace
									className="boxed"
									value={split.company}
									label="Company"
									onSave={(next) =>
										save({ title: joinTitle(split.role, next) })
									}
								/>
							</Field>
							<Field label="Dates" item={item}>
								<CvInPlace
									className="boxed"
									value={item.period ?? ""}
									label="Dates"
									onSave={(next) => save({ period: next === "" ? null : next })}
								/>
							</Field>
							<Field label="Context" item={item}>
								<CvInPlace
									className="boxed"
									mode="text"
									multiline
									value={item.text ?? ""}
									label="Context"
									onSave={(next) => save({ text: next === "" ? null : next })}
								/>
							</Field>
						</>
					) : (
						<>
							<Field label="Title" item={item}>
								<CvInPlace
									className="boxed"
									value={item.title ?? ""}
									label="Title"
									onSave={(next) => save({ title: next })}
								/>
							</Field>
							<Field label="Link" item={item}>
								<CvInPlace
									className="boxed"
									value={item.link ?? ""}
									label="Link"
									onSave={(next) => save({ link: next === "" ? null : next })}
								/>
							</Field>
							<Field label="About" item={item}>
								<CvInPlace
									className="boxed"
									mode="text"
									multiline
									value={item.text ?? ""}
									label="About"
									onSave={(next) => save({ text: next === "" ? null : next })}
								/>
							</Field>
						</>
					)}
					<Field label="Tags" item={item}>
						<CvTags item={item} />
					</Field>
					<div className="cvx-sublabel">Bullets · {bullets.length}</div>
					<div className="cvx-rows">
						{bullets.length === 0 && (
							<div className="cvx-empty">
								No bullets in this CV. Use Add to search the library or write a
								new one.
							</div>
						)}
						{bullets.map((bullet) => (
							<ItemRow
								key={bullet.id}
								item={bullet}
								sorting={sorting}
								field="text"
							/>
						))}
					</div>
					<CvError where={`order:bullets:${item.id}`} />
					<button
						type="button"
						className="cvx-small"
						onClick={() =>
							startAdd({
								kind: "bullet",
								parent: item,
								anchor: null,
								place: "end",
							})
						}
					>
						Add
					</button>
				</div>
			)}
		</div>
	);
}

/** A skill: a tag with its weight, a small menu for the id, a new version and moving, and a cross. */
export function SkillTag({
	item,
	sorting,
	minWeight,
}: {
	item: PickItem;
	sorting: Sorting;
	minWeight: number;
}) {
	const { run, fail } = useCv();
	const actions = useActions(item);
	const box = useRef<Box>(null);
	useFocusRequest(item.id, box);
	const { className, ...drop } = sorting.target(item, true);
	const weight = item.weight ?? 0;
	const low = weight < minWeight;
	const flashing = useFlash<HTMLSpanElement>(item.id);

	return (
		<span
			ref={flashing.ref}
			className={`cvx-tag ${item.pending ?? ""} ${low ? "low" : ""} ${actions.dimmed ? "dim" : ""} ${className} ${flashing.className}`}
			title={[
				item.slug,
				low ? `left out of the CV, lighter than ${minWeight}` : "",
				item.tags.length > 0 ? `tags: ${item.tags.join(", ")}` : "",
			]
				.filter((part) => part !== "")
				.join(" · ")}
			{...drop}
		>
			<Grip item={item} sorting={sorting} />
			<CvInPlace
				ref={box}
				className="cvx-tag-text"
				fit
				value={item.title ?? ""}
				label="Skill"
				onSave={(next) =>
					void run(actions.where, () =>
						client.cv.setItems({ items: [{ id: item.id, title: next }] }),
					)
				}
			/>
			<CvInPlace
				className="cvx-weight"
				number={{ min: 1, max: 10 }}
				value={String(weight)}
				label={`Weight of ${item.title ?? "the skill"}, 1 to 10`}
				onSave={(next) => {
					if (!validWeight(next)) {
						fail(actions.where, WEIGHT_PROBLEM);
						return;
					}
					void run(actions.where, () =>
						client.cv.setItems({
							items: [{ id: item.id, weight: Number(next) }],
						}),
					);
				}}
			/>
			<CvMenu label={`More for ${item.title ?? "the skill"}`}>
				{(close) => (
					<>
						<div className="cvx-menu-id">
							<IdLabel item={item} />
						</div>
						{item.pending !== "removed" && (
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									close();
									void actions.duplicate();
								}}
							>
								Duplicate
							</button>
						)}
						<MoveEntries
							item={item}
							sorting={sorting}
							close={close}
							noun="skill"
						/>
					</>
				)}
			</CvMenu>
			{item.pending !== "removed" && (
				<button
					type="button"
					className="cvx-tag-x"
					title="Move to the library"
					aria-label={`Move ${item.title ?? "the skill"} to the library`}
					onClick={() => void actions.remove()}
				>
					×
				</button>
			)}
		</span>
	);
}
