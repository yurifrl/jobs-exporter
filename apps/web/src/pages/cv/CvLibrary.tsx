import type { CvKind } from "@exporter/contract";
import { useRef, useState } from "react";
import { client } from "../../client.ts";
import { CvInPlace } from "./CvInPlace.tsx";
import { IdLabel, useFocusRequest } from "./CvItemRow.tsx";
import { CvMenu } from "./CvMenu.tsx";
import { CvNewItem } from "./CvNewItem.tsx";
import { NotRead } from "./CvReview.tsx";
import {
	CvError,
	joinTitle,
	kindNoun,
	type LibItem,
	plural,
	splitTitle,
	useCollapsed,
	useCv,
	useFlash,
	validWeight,
	WEIGHT_PROBLEM,
} from "./CvState.tsx";
import { CvTags, TagFilter } from "./CvTags.tsx";

/** The sections of the library, in the order a CV shows them. */
const GROUPS: { kind: CvKind; title: string }[] = [
	{ kind: "header", title: "Header" },
	{ kind: "summary", title: "Summary" },
	{ kind: "skill", title: "Skills" },
	{ kind: "experience", title: "Experience" },
	{ kind: "project", title: "Projects" },
	{ kind: "highlight", title: "Highlights" },
];

const byPlace = (a: LibItem, b: LibItem) =>
	a.position - b.position || a.id - b.id;

/** An experience or project a bullet belongs to: in the library, or one this CV already picks. */
type Parent = {
	item: LibItem | null;
	id: number;
	kind: CvKind;
	slug: string;
	title: string;
	inCv: boolean;
};

/**
 * The Library of the open CV: the items it does not pick, as a plain list
 * grouped like the outline. An item is either in the CV or here, never in
 * both: "Move to CV" takes it out of this list. A change to an item's text
 * shows in every CV that has it.
 */
export function CvLibraryView({ onImport }: { onImport: () => void }) {
	const { cv, library } = useCv();
	const [query, setQuery] = useState("");
	const [on, setOn] = useState<string[]>([]);
	const [creating, setCreating] = useState<string | null>(null);
	const filtering = query.trim() !== "" || on.length > 0;

	const parents = new Map<number, Parent>();
	for (const item of cv.items) {
		if (item.kind === "experience" || item.kind === "project") {
			parents.set(item.id, {
				item: null,
				id: item.id,
				kind: item.kind,
				slug: item.slug,
				title: item.title ?? "",
				inCv: true,
			});
		}
	}
	for (const item of library) {
		if (item.kind === "experience" || item.kind === "project") {
			parents.set(item.id, {
				item,
				id: item.id,
				kind: item.kind,
				slug: item.slug,
				title: item.title ?? "",
				inCv: false,
			});
		}
	}

	const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const matches = (item: LibItem) => {
		if (!on.every((tag) => item.tags.includes(tag))) {
			return false;
		}
		const parent =
			item.parentId === null ? undefined : parents.get(item.parentId);
		const haystack = [
			item.title,
			item.text,
			item.slug,
			item.link,
			...item.tags,
			parent?.title,
			parent?.slug,
		]
			.join(" ")
			.toLowerCase();
		return words.every((word) => haystack.includes(word));
	};

	const shown = library.filter(matches);
	const tagCounts = (() => {
		const counts = new Map<string, number>();
		for (const item of library) {
			for (const tag of item.tags) {
				counts.set(tag, (counts.get(tag) ?? 0) + 1);
			}
		}
		return [...counts.entries()]
			.map(([tag, count]) => ({ tag, count }))
			.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
	})();

	return (
		<>
			<section className="panel cvx-libhead">
				<div className="panel-head">
					<h2>
						Library{" "}
						<span className="muted small">
							·{" "}
							{filtering
								? `${shown.length} of ${plural(library.length, "item")}`
								: plural(library.length, "item")}
						</span>
					</h2>
					<button type="button" onClick={onImport}>
						Import YAML
					</button>
				</div>
				<p className="muted small cvx-libnote">
					Items not in {cv.name}. Move one to the CV, or add it from the CV with
					Add above / Add below.
				</p>
				<div className="cvx-libtools">
					<input
						type="text"
						aria-label="Search the library by text, id or tag"
						placeholder="Search by text, id or tag"
						value={query}
						spellCheck={false}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</div>
				<TagFilter
					tags={tagCounts}
					on={on}
					onChange={setOn}
					label={on.length > 0 ? "Items with all of:" : "Tags:"}
				/>
			</section>

			{GROUPS.map(({ kind, title }) => {
				const isParent = kind === "experience" || kind === "project";
				const own = shown.filter((item) => item.kind === kind);
				const visibleParents = isParent
					? [...parents.values()]
							.filter(
								(parent) =>
									parent.kind === kind &&
									((!parent.inCv &&
										own.some((item) => item.id === parent.id)) ||
										shown.some(
											(child) =>
												child.kind === "bullet" && child.parentId === parent.id,
										)),
							)
							.sort(
								(a, b) =>
									(a.item?.position ??
										cv.items.find((x) => x.id === a.id)?.position ??
										0) -
										(b.item?.position ??
											cv.items.find((x) => x.id === b.id)?.position ??
											0) || a.id - b.id,
							)
					: [];
				const total = library.filter((item) => item.kind === kind).length;
				if (filtering && own.length === 0 && visibleParents.length === 0) {
					return null;
				}
				return (
					<section key={kind} className="panel cvx-libgroup">
						<div className="cvx-block-head">
							<h2>{title}</h2>
							<span className="muted small">· {total}</span>
							<span className="cvx-grow" />
							<button
								type="button"
								className="cvx-small"
								onClick={() =>
									setCreating((was) => (was === kind ? null : kind))
								}
							>
								New {kindNoun(kind)}
							</button>
						</div>
						{creating === kind && (
							<CvNewItem kind={kind} onClose={() => setCreating(null)} />
						)}
						{!isParent && (
							<div className="cvx-rows">
								{own.sort(byPlace).map((item) => (
									<LibraryRow key={item.id} item={item} />
								))}
							</div>
						)}
						{isParent && (
							<div className="cvx-roles">
								{visibleParents.map((parent) => (
									<LibraryParent
										key={parent.id}
										parent={parent}
										bullets={shown
											.filter(
												(child) =>
													child.kind === "bullet" &&
													child.parentId === parent.id,
											)
											.sort(byPlace)}
										open={filtering}
										creating={creating === `bullet:${parent.id}`}
										onCreate={() =>
											setCreating((was) =>
												was === `bullet:${parent.id}`
													? null
													: `bullet:${parent.id}`,
											)
										}
										onClose={() => setCreating(null)}
									/>
								))}
							</div>
						)}
						{own.length === 0 && !isParent && (
							<div className="cvx-empty">
								{total === 0
									? "Nothing here: the CV has them all."
									: "No match."}
							</div>
						)}
					</section>
				);
			})}
			{library.length === 0 && (
				<p className="muted">Every item of the library is in this CV.</p>
			)}
			{filtering && shown.length === 0 && library.length > 0 && (
				<p className="muted">Nothing in the library matches.</p>
			)}
		</>
	);
}

/** "Move to CV" and "Duplicate" for an item of the library. */
function useLibraryActions(item: { id: number; kind: CvKind }) {
	const { cv, run, requestFocus, flash } = useCv();
	const where = `item:${item.id}`;
	const bundled = item.kind === "experience" || item.kind === "project";
	return {
		where,
		move: () =>
			run(where, () =>
				client.cv.setPicks({
					id: cv.id,
					add: [
						{
							item: item.id,
							...(bundled ? { withBullets: "yes" as const } : {}),
						},
					],
				}),
			),
		/** One click: the copy sits just above the original in the library, with the caret in its text. */
		async duplicate() {
			const done = await run(where, () =>
				client.cv.duplicateItem({ id: item.id }),
			);
			if (done.ok) {
				requestFocus(done.value.item.id);
				flash(done.value.item.id);
			}
		},
	};
}

/** The "…" menu of a library item: delete it, and mark it read when Claude wrote it. */
function ItemMenu({
	item,
	extra,
	onDelete,
}: {
	item: LibItem;
	extra?: (close: () => void) => React.ReactNode;
	onDelete: () => void;
}) {
	const { run } = useCv();
	return (
		<CvMenu label={`More for ${item.slug}`}>
			{(close) => (
				<>
					{extra?.(close)}
					{item.contentBy === "claude" && (
						<button
							type="button"
							role="menuitem"
							onClick={() => {
								close();
								void run(`item:${item.id}`, () =>
									client.cv.setItems({
										items: [{ id: item.id, reviewed: true }],
									}),
								);
							}}
						>
							Mark as read
						</button>
					)}
					<button
						type="button"
						role="menuitem"
						className="danger"
						onClick={() => {
							close();
							onDelete();
						}}
					>
						Delete…
					</button>
				</>
			)}
		</CvMenu>
	);
}

/** Delete with a confirm; a refusal from the server shows next to it. */
function DeleteConfirm({
	item,
	what,
	onCancel,
}: {
	item: LibItem;
	what: string;
	onCancel: () => void;
}) {
	const { run, clearFailure } = useCv();
	const where = `item:${item.id}`;
	return (
		<div className="cvx-confirm">
			<span>Delete {what} from the library? It cannot be undone.</span>
			<button
				type="button"
				className="cvx-small danger"
				onClick={() =>
					void run(where, () => client.cv.deleteItem({ id: item.id }))
				}
			>
				Delete
			</button>
			<button
				type="button"
				className="cvx-small"
				onClick={() => {
					clearFailure(where);
					onCancel();
				}}
			>
				Cancel
			</button>
		</div>
	);
}

/** One item with one text: a summary, a bullet, a header line, a skill or a highlight. */
function LibraryRow({ item }: { item: LibItem }) {
	const { run, fail } = useCv();
	const actions = useLibraryActions(item);
	const flashing = useFlash<HTMLDivElement>(item.id);
	const box = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
	useFocusRequest(item.id, box);
	const [confirming, setConfirming] = useState(false);
	const { where } = actions;
	const field = ["skill", "highlight"].includes(item.kind) ? "title" : "text";
	const value = (field === "title" ? item.title : item.text) ?? "";

	const save = (patch: Record<string, string | number | null>) =>
		void run(where, () =>
			client.cv.setItems({ items: [{ id: item.id, ...patch }] }),
		);

	return (
		<div ref={flashing.ref} className={`cvx-lrow2 ${flashing.className}`}>
			<div className="cvx-main">
				{item.kind === "header" && (
					<span className="cvx-rowlabel">{item.title}</span>
				)}
				<div className="cvx-lineedit">
					<CvInPlace
						ref={box}
						mode="text"
						multiline={item.kind === "summary"}
						value={value}
						label={kindNoun(item.kind)}
						onSave={(next) => save({ [field]: next })}
					/>
					{item.kind === "skill" && (
						<CvInPlace
							className="cvx-weight boxed"
							number={{ min: 1, max: 10 }}
							value={String(item.weight ?? "")}
							label={`Weight of ${item.title ?? "the skill"}, 1 to 10`}
							onSave={(next) => {
								if (!validWeight(next)) {
									fail(where, WEIGHT_PROBLEM);
									return;
								}
								save({ weight: Number(next) });
							}}
						/>
					)}
				</div>
				<CvTags item={item} />
				<NotRead item={item} where={where} />
			</div>
			<div className="cvx-side">
				<IdLabel item={item} />
				<span className="cvx-acts">
					<button
						type="button"
						className="cvx-q"
						onClick={() => void actions.move()}
					>
						Move to CV
					</button>
					{item.kind !== "experience" && item.kind !== "project" && (
						<button
							type="button"
							className="cvx-q"
							title="Copy this item. The copy goes just above it."
							onClick={() => void actions.duplicate()}
						>
							Duplicate
						</button>
					)}
					<ItemMenu item={item} onDelete={() => setConfirming(true)} />
				</span>
			</div>
			<div className="cvx-under">
				{confirming && (
					<DeleteConfirm
						item={item}
						what="this item"
						onCancel={() => setConfirming(false)}
					/>
				)}
				<CvError where={where} />
			</div>
		</div>
	);
}

/**
 * An experience or a project and its bullets that the CV does not pick. One
 * the CV picks shows only as a heading: it is edited in the outline.
 */
function LibraryParent({
	parent,
	bullets,
	open,
	creating,
	onCreate,
	onClose,
}: {
	parent: Parent;
	bullets: LibItem[];
	/** Open while searching, so a match is in view. */
	open: boolean;
	creating: boolean;
	onCreate: () => void;
	onClose: () => void;
}) {
	const { run } = useCv();
	const item = parent.item;
	const isRole = parent.kind === "experience";
	const [closed, toggle] = useCollapsed(`lib:${parent.id}`, parent.inCv);
	const flashing = useFlash<HTMLDivElement>(parent.id);
	const box = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
	useFocusRequest(parent.id, box);
	const [confirming, setConfirming] = useState(false);
	const actions = useLibraryActions({ id: parent.id, kind: parent.kind });
	const { where } = actions;
	const split = splitTitle(parent.title);
	const hidden = closed && !open;

	const save = (patch: Record<string, string | null>) =>
		void run(where, () =>
			client.cv.setItems({ items: [{ id: parent.id, ...patch }] }),
		);

	return (
		<div
			ref={flashing.ref}
			className={`cvx-role ${hidden ? "closed" : ""} ${flashing.className}`}
		>
			<div className="cvx-role-head">
				<button
					type="button"
					className="cvx-chev"
					aria-expanded={!hidden}
					aria-label={`${hidden ? "Expand" : "Collapse"} ${parent.title}`}
					onClick={toggle}
				/>
				<div className="cvx-ttl">
					{isRole ? split.role : parent.title}
					<span>
						{isRole
							? [split.company, item?.period].filter((part) => part).join(" · ")
							: item?.link}
					</span>
				</div>
				<span className="muted small">
					{parent.inCv ? "in this CV · " : ""}
					{plural(bullets.length, "bullet")}
				</span>
				{item !== null ? (
					<IdLabel item={item} />
				) : (
					<span className="cvx-rid">{parent.slug}</span>
				)}
				<span className="cvx-acts">
					{item !== null && (
						<button
							type="button"
							className="cvx-q"
							title="Move it to the CV with its bullets"
							onClick={() => void actions.move()}
						>
							Move to CV
						</button>
					)}
					{item !== null ? (
						<ItemMenu
							item={item}
							onDelete={() => setConfirming(true)}
							extra={(close) => (
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										close();
										onCreate();
									}}
								>
									New bullet
								</button>
							)}
						/>
					) : (
						<CvMenu label={`More for ${parent.slug}`}>
							{(close) => (
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										close();
										onCreate();
									}}
								>
									New bullet
								</button>
							)}
						</CvMenu>
					)}
				</span>
			</div>
			{item !== null && (
				<div className="cvx-roleinfo">
					<CvTags item={item} />
					<CvError where={where} />
					{confirming && (
						<DeleteConfirm
							item={item}
							what="this item and its bullets"
							onCancel={() => setConfirming(false)}
						/>
					)}
				</div>
			)}
			{!hidden && (
				<div className="cvx-role-body">
					{item !== null && (
						<>
							{isRole ? (
								<>
									<div className="cvx-field">
										<span className="cvx-flabel">Role</span>
										<CvInPlace
											ref={box}
											className="boxed"
											value={split.role}
											label="Role"
											onSave={(next) =>
												save({ title: joinTitle(next, split.company) })
											}
										/>
									</div>
									<div className="cvx-field">
										<span className="cvx-flabel">Company</span>
										<CvInPlace
											className="boxed"
											value={split.company}
											label="Company"
											onSave={(next) =>
												save({ title: joinTitle(split.role, next) })
											}
										/>
									</div>
									<div className="cvx-field">
										<span className="cvx-flabel">Dates</span>
										<CvInPlace
											className="boxed"
											value={item.period ?? ""}
											label="Dates"
											onSave={(next) =>
												save({ period: next === "" ? null : next })
											}
										/>
									</div>
								</>
							) : (
								<>
									<div className="cvx-field">
										<span className="cvx-flabel">Title</span>
										<CvInPlace
											ref={box}
											className="boxed"
											value={item.title ?? ""}
											label="Title"
											onSave={(next) => save({ title: next })}
										/>
									</div>
									<div className="cvx-field">
										<span className="cvx-flabel">Link</span>
										<CvInPlace
											className="boxed"
											value={item.link ?? ""}
											label="Link"
											onSave={(next) =>
												save({ link: next === "" ? null : next })
											}
										/>
									</div>
								</>
							)}
							<div className="cvx-field">
								<span className="cvx-flabel">
									{isRole ? "Context" : "About"}
								</span>
								<CvInPlace
									className="boxed"
									mode="text"
									multiline
									value={item.text ?? ""}
									label={isRole ? "Context" : "About"}
									onSave={(next) => save({ text: next === "" ? null : next })}
								/>
							</div>
						</>
					)}
					<div className="cvx-sublabel">Bullets · {bullets.length}</div>
					{creating && (
						<CvNewItem
							kind="bullet"
							parent={{ id: parent.id }}
							onClose={onClose}
						/>
					)}
					<div className="cvx-rows">
						{bullets.map((bullet) => (
							<LibraryRow key={bullet.id} item={bullet} />
						))}
						{bullets.length === 0 && (
							<div className="cvx-empty">No bullets here.</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
}
