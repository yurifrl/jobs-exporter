import type { CvVersionItem } from "@exporter/contract";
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
import { CvNewItem } from "./CvNewItem.tsx";
import type { Sorting } from "./CvReorder.tsx";
import { Marks } from "./CvReview.tsx";
import {
	CvError,
	joinTitle,
	splitTitle,
	useCollapsed,
	useCv,
	usedInLine,
	useFlash,
	validWeight,
	WEIGHT_PROBLEM,
} from "./CvState.tsx";

/** The pieces of the "This CV" column that edit one pick: a row, a role, a skill tag. */

/** The kinds that can have a new wording; a role or a project is edited in place. */
const VERSIONED = ["header", "summary", "skill", "bullet", "highlight"];

type Box = HTMLInputElement | HTMLTextAreaElement;

/** Gives the caret to the item's first box when it was asked for (a new version, a new item). */
function useFocusRequest(id: number, box: RefObject<Box | null>) {
	const { focusRequest, requestFocus } = useCv();
	useEffect(() => {
		if (focusRequest === id && box.current) {
			box.current.focus();
			requestFocus(null);
		}
	}, [focusRequest, id, box, requestFocus]);
}

function Grip({ item, sorting }: { item: CvVersionItem; sorting: Sorting }) {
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

/** The id in small monospace, "-v2" in bold; a click turns it into a box to rename it. */
export function IdLabel({ item }: { item: CvVersionItem }) {
	const { run } = useCv();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(item.slug);
	const cancelled = useRef(false);

	if (editing) {
		const finish = () => {
			setEditing(false);
			if (!cancelled.current && draft.trim() !== item.slug) {
				void run(`item:${item.id}`, () =>
					client.cv.setItems({
						items: [{ id: item.id, slug: draft.trim() }],
					}),
				);
			}
			cancelled.current = false;
		};
		return (
			<input
				className="cvx-inplace cvx-rid-edit"
				// biome-ignore lint/a11y/noAutofocus: the click that opened it asked for the box
				autoFocus
				aria-label="Readable id"
				value={draft}
				spellCheck={false}
				onChange={(event) => setDraft(event.target.value)}
				onBlur={finish}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.currentTarget.blur();
					} else if (event.key === "Escape") {
						cancelled.current = true;
						event.currentTarget.blur();
					}
				}}
			/>
		);
	}
	const root = item.slug.replace(/-v\d+$/, "");
	const version = item.slug.slice(root.length);
	return (
		<button
			type="button"
			className="cvx-rid"
			title="Click to rename the id"
			onClick={() => {
				setDraft(item.slug);
				setEditing(true);
			}}
		>
			{root}
			{version !== "" && <b>{version}</b>}
		</button>
	);
}

/** "v2", "Remove" and the move entries of one pick, for a row and for a role. */
function useActions(item: CvVersionItem) {
	const { cv, run, requestFocus, flash } = useCv();
	const where = item.kind === "skill" ? "skills" : `item:${item.id}`;
	return {
		where,
		async newVersion() {
			const done = await run(where, () =>
				client.cv.newItemVersion({ id: item.id, inVersionId: cv.id }),
			);
			if (done.ok) {
				requestFocus(done.value.item.id);
			}
		},
		async remove() {
			const done = await run(where, () =>
				client.cv.setPicks({ id: cv.id, remove: [item.id] }),
			);
			if (done.ok) {
				flash(item.id);
			}
		},
	};
}

function MoveEntries({
	item,
	sorting,
	close,
	noun,
}: {
	item: CvVersionItem;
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
	item: CvVersionItem;
	sorting: Sorting;
	/** Which field holds the text. */
	field: "text" | "title";
	/** For a header line: its name, before the text. */
	label?: string;
	multiline?: boolean;
}) {
	const { cv, run } = useCv();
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
			className={`cvx-row ${removed ? "is-removed" : ""} ${className} ${flashing.className}`}
			{...drop}
		>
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
			</div>
			<div className="cvx-side">
				<IdLabel item={item} />
				<span className="cvx-acts">
					{!removed && VERSIONED.includes(item.kind) && (
						<button
							type="button"
							className="cvx-q"
							title="New version: keep the original and write a different wording"
							onClick={() => void actions.newVersion()}
						>
							v2
						</button>
					)}
					{!removed && (
						<button
							type="button"
							className="cvx-q danger"
							onClick={() => void actions.remove()}
						>
							Remove
						</button>
					)}
					<CvMenu label="More for this item">
						{(close) => (
							<MoveEntries
								item={item}
								sorting={sorting}
								close={close}
								noun="item"
							/>
						)}
					</CvMenu>
				</span>
			</div>
			<div className="cvx-under">
				<Marks item={item} />
				<div className="cvx-hint">{usedInLine(item, cv.id)}</div>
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
	item: CvVersionItem;
	children: ReactNode;
}) {
	const { cv } = useCv();
	return (
		<div className="cvx-field">
			<span className="cvx-flabel">{label}</span>
			{children}
			<div className="cvx-hint">{usedInLine(item, cv.id)}</div>
		</div>
	);
}

/** An experience or a project: its fields, then its bullets. */
export function RoleBlock({
	item,
	sorting,
}: {
	item: CvVersionItem;
	sorting: Sorting;
}) {
	const { cv, run } = useCv();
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
	const [adding, setAdding] = useState(false);
	const { className, ...drop } = sorting.target(item);
	const split = splitTitle(item.title ?? "");
	const removed = item.pending === "removed";
	const flashing = useFlash<HTMLDivElement>(item.id);

	const save = (patch: Record<string, string | null>) =>
		void run(actions.where, () =>
			client.cv.setItems({ items: [{ id: item.id, ...patch }] }),
		);

	return (
		<div
			ref={flashing.ref}
			className={`cvx-role ${closed ? "closed" : ""} ${removed ? "is-removed" : ""} ${className} ${flashing.className}`}
			{...drop}
		>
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
							title={`Remove the ${isRole ? "role" : "project"} with its bullets`}
							onClick={() => void actions.remove()}
						>
							Remove
						</button>
					)}
					<CvMenu label="More for this item">
						{(close) => (
							<MoveEntries
								item={item}
								sorting={sorting}
								close={close}
								noun={isRole ? "role" : "project"}
							/>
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
					<div className="cvx-sublabel">Bullets · {bullets.length}</div>
					<div className="cvx-rows">
						{bullets.length === 0 && (
							<div className="cvx-empty">
								No bullets in this CV. Add some from the Library, or write a new
								one.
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
					{adding ? (
						<CvNewItem
							kind="bullet"
							parent={item}
							pick
							onClose={() => setAdding(false)}
						/>
					) : (
						<button
							type="button"
							className="cvx-small"
							onClick={() => setAdding(true)}
						>
							New bullet
						</button>
					)}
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
	item: CvVersionItem;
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
			className={`cvx-tag ${item.pending ?? ""} ${low ? "low" : ""} ${className} ${flashing.className}`}
			title={
				low
					? `${item.slug}: left out of the CV, lighter than ${minWeight}`
					: item.slug
			}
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
									void actions.newVersion();
								}}
							>
								New version (v2)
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
					title="Remove from this CV"
					aria-label={`Remove ${item.title ?? "the skill"} from this CV`}
					onClick={() => void actions.remove()}
				>
					×
				</button>
			)}
		</span>
	);
}
