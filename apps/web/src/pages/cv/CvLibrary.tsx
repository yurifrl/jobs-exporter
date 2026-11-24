import type { CvItem, CvKind } from "@exporter/contract";
import { Fragment, useState } from "react";
import { client } from "../../client.ts";
import { CvMenu } from "./CvMenu.tsx";
import { CvNewItem } from "./CvNewItem.tsx";
import { NotRead } from "./CvReview.tsx";
import { CvError, splitTitle, textOf, useCv, useFlash } from "./CvState.tsx";

/** The groups of the library, in the order the CV shows them. */
const GROUPS: { kind: CvKind; title: string; noun: string }[] = [
	{ kind: "header", title: "Header", noun: "header line" },
	{ kind: "summary", title: "Summary", noun: "summary" },
	{ kind: "skill", title: "Skills", noun: "skill" },
	{ kind: "experience", title: "Experience", noun: "role" },
	{ kind: "project", title: "Projects", noun: "project" },
	{ kind: "highlight", title: "Highlights", noun: "highlight" },
];

type Parent = {
	id: number;
	kind: CvKind;
	slug: string;
	title: string;
	/** The CV picks it. */
	inCv: boolean;
};

const byPlace = (a: CvItem, b: CvItem) =>
	a.position - b.position || a.id - b.id;

/** Versions of one item together: the original first, then -v2, -v3. */
const byVersion = (a: CvItem, b: CvItem) =>
	a.slug.length - b.slug.length || (a.slug < b.slug ? -1 : 1);

/** The library column: what this CV does not pick, with "Add", search and "New item". */
export function CvLibrary({ onImport }: { onImport: () => void }) {
	const { cv, library } = useCv();
	const [query, setQuery] = useState("");
	const [creating, setCreating] = useState<string | null>(null);

	// The experiences and projects a bullet can belong to, picked or not.
	const parents = new Map<number, Parent>();
	for (const item of cv.items) {
		if (item.kind === "experience" || item.kind === "project") {
			parents.set(item.id, {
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
				id: item.id,
				kind: item.kind,
				slug: item.slug,
				title: item.title ?? "",
				inCv: false,
			});
		}
	}

	const needle = query.trim().toLowerCase();
	const matches = (item: CvItem) => {
		if (needle === "") {
			return true;
		}
		const parent =
			item.parentId === null ? undefined : parents.get(item.parentId);
		return [
			item.title,
			item.text,
			item.slug,
			item.link,
			parent?.title,
			parent?.slug,
		]
			.join(" ")
			.toLowerCase()
			.includes(needle);
	};

	const shown = library.filter(matches);
	const of = (kind: CvKind) =>
		shown.filter((item) => item.kind === kind).sort(byPlace);

	/** The experiences or projects to list: those the library holds, and those the CV picks that still have bullets here. */
	const parentsOf = (kind: "experience" | "project") => {
		const out: Parent[] = [];
		for (const parent of parents.values()) {
			if (parent.kind !== kind) {
				continue;
			}
			const own = !parent.inCv && shown.some((item) => item.id === parent.id);
			const bullets = shown.some(
				(item) => item.kind === "bullet" && item.parentId === parent.id,
			);
			if (own || bullets) {
				out.push(parent);
			}
		}
		const place = (parent: Parent) =>
			library.find((item) => item.id === parent.id)?.position ??
			cv.items.find((item) => item.id === parent.id)?.position ??
			0;
		return out.sort((a, b) => place(a) - place(b) || a.id - b.id);
	};

	const create = (key: string, kind: CvKind, parent?: { id: number }) =>
		creating === key ? (
			<CvNewItem
				kind={kind}
				parent={parent}
				onClose={() => setCreating(null)}
			/>
		) : null;

	const empty = shown.length === 0;

	return (
		<>
			<div className="panel-head">
				<h2>Library</h2>
				<span className="muted small">
					{needle === ""
						? `${library.length} items, not in this CV`
						: `${shown.length} of ${library.length}`}
				</span>
			</div>
			<div className="cvx-libtools">
				<input
					type="text"
					aria-label="Search the library"
					placeholder="Search the library"
					value={query}
					spellCheck={false}
					onChange={(event) => setQuery(event.target.value)}
				/>
				<button type="button" className="cvx-small" onClick={onImport}>
					Import YAML
				</button>
			</div>
			<div className="cvx-liblist">
				{GROUPS.map(({ kind, title, noun }) => {
					const isParent = kind === "experience" || kind === "project";
					const rows = isParent ? [] : of(kind);
					const roles = isParent ? parentsOf(kind) : [];
					if (needle !== "" && rows.length === 0 && roles.length === 0) {
						return null;
					}
					return (
						<section key={kind}>
							<div className="cvx-lg">
								<span>{title}</span>
								<button
									type="button"
									className="cvx-q"
									onClick={() =>
										setCreating((was) => (was === kind ? null : kind))
									}
								>
									New {noun}
								</button>
							</div>
							{create(kind, kind)}
							<VersionedRows items={rows} />
							{roles.map((parent) => (
								<LibraryParent
									key={parent.id}
									parent={parent}
									bullets={shown
										.filter(
											(item) =>
												item.kind === "bullet" && item.parentId === parent.id,
										)
										.sort(byPlace)}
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
						</section>
					);
				})}
				{empty && (
					<div className="cvx-empty">
						{needle === ""
							? "Every item of the library is in this CV."
							: "Nothing in the library matches."}
					</div>
				)}
			</div>
		</>
	);
}

/** Items of one kind and parent: versions of an item together, the other versions indented under the original. */
function VersionedRows({ items }: { items: CvItem[] }) {
	const { cv } = useCv();
	const groups = new Map<number, CvItem[]>();
	for (const item of items) {
		const root = item.versionOf?.id ?? item.id;
		groups.set(root, [...(groups.get(root) ?? []), item]);
	}
	return (
		<>
			{[...groups.entries()].map(([root, members]) => {
				members.sort(byVersion);
				const first = members[0];
				const inCv = cv.items.filter(
					(picked) =>
						(picked.versionOf?.id ?? picked.id) === root &&
						picked.kind === first?.kind &&
						picked.parentId === first?.parentId,
				);
				return (
					<Fragment key={root}>
						{inCv.length > 0 && (
							<div className="cvx-stub">
								Other versions are in this CV:{" "}
								<span className="mono">
									{inCv.map((picked) => picked.slug).join(", ")}
								</span>
							</div>
						)}
						{members.map((item, index) => (
							<LibraryRow
								key={item.id}
								item={item}
								indent={inCv.length > 0 || index > 0}
							/>
						))}
					</Fragment>
				);
			})}
		</>
	);
}

/** An experience or a project of the library with its bullets that this CV does not pick. */
function LibraryParent({
	parent,
	bullets,
	creating,
	onCreate,
	onClose,
}: {
	parent: Parent;
	bullets: CvItem[];
	creating: boolean;
	onCreate: () => void;
	onClose: () => void;
}) {
	const { cv, library, run, flash } = useCv();
	const own = library.find((item) => item.id === parent.id);
	const flashing = useFlash<HTMLDivElement>(parent.id);
	const [confirming, setConfirming] = useState(false);
	const where = `lib:${parent.id}`;
	const label =
		parent.kind === "experience"
			? splitTitle(parent.title)
			: { role: parent.title, company: "" };

	const add = (withBullets: "yes" | "no") =>
		run(where, () =>
			client.cv.setPicks({
				id: cv.id,
				add: [{ item: parent.id, withBullets }],
			}),
		).then((done) => {
			if (done.ok) {
				flash(parent.id);
			}
		});

	return (
		<>
			<div ref={flashing.ref} className={`cvx-lrole ${flashing.className}`}>
				<div className="cvx-grow">
					<span className="cvx-lrole-title">{label.role}</span>
					{label.company !== "" && (
						<span className="muted"> · {label.company}</span>
					)}
					<div className="cvx-rid left">
						{parent.slug}
						{parent.inCv ? " · in this CV" : ""}
					</div>
				</div>
				<span className="cvx-lacts">
					{!parent.inCv && (
						<>
							<button
								type="button"
								className="cvx-add"
								title="Add it with its bullets"
								onClick={() => void add("yes")}
							>
								Add
							</button>
							<button
								type="button"
								className="cvx-q"
								title="Add it without its bullets"
								onClick={() => void add("no")}
							>
								Add alone
							</button>
						</>
					)}
					<CvMenu label={`More for ${label.role}`}>
						{(close) => (
							<>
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
								{own !== undefined && (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											close();
											setConfirming(true);
										}}
									>
										Delete from the library…
									</button>
								)}
							</>
						)}
					</CvMenu>
				</span>
			</div>
			<CvError where={where} />
			{confirming && own !== undefined && (
				<DeleteConfirm
					item={own}
					what="this item and its bullets"
					onCancel={() => setConfirming(false)}
				/>
			)}
			{bullets.length === 0 && !creating && parent.inCv && (
				<div className="cvx-stub">No other bullets in the library.</div>
			)}
			<VersionedRows items={bullets} />
			{creating ? (
				<CvNewItem kind="bullet" parent={parent} onClose={onClose} />
			) : (
				<button
					type="button"
					className="cvx-q cvx-newbullet"
					onClick={onCreate}
				>
					New bullet
				</button>
			)}
		</>
	);
}

/** One library item: its text, id, who else has it, "Add", and a menu to delete it. */
function LibraryRow({ item, indent }: { item: CvItem; indent: boolean }) {
	const { cv, run, flash } = useCv();
	const flashing = useFlash<HTMLDivElement>(item.id);
	const [confirming, setConfirming] = useState(false);
	const where = `lib:${item.id}`;
	const others = item.usedIn.filter((used) => used.id !== cv.id);
	const text = textOf(item);
	const isLine = item.kind === "skill" || item.kind === "header";

	return (
		<div
			ref={flashing.ref}
			className={`cvx-lrow ${indent ? "v" : ""} ${flashing.className}`}
		>
			<div className="cvx-lmain">
				<span className="cvx-rid left">
					{item.slug}
					{item.kind === "header" && ` · ${item.title}`}
					{item.kind === "skill" && ` · weight ${item.weight}`}
				</span>
				<div
					className={isLine ? "cvx-lt line" : "cvx-lt"}
					title={item.text ?? text}
				>
					{item.kind === "header" || item.kind === "highlight"
						? [item.kind === "highlight" ? item.title : null, item.text]
								.filter((part) => part)
								.join(": ")
						: text}
				</div>
				{others.length > 0 && (
					<div className="cvx-lalso muted">
						Also in {others.map((used) => used.name).join(", ")}
					</div>
				)}
				<NotRead item={item} where={where} />
			</div>
			<span className="cvx-lacts">
				<button
					type="button"
					className="cvx-add"
					onClick={() =>
						void run(where, () =>
							client.cv.setPicks({ id: cv.id, add: [{ item: item.id }] }),
						).then((done) => {
							if (done.ok) {
								flash(item.id);
							}
						})
					}
				>
					Add
				</button>
				<CvMenu label={`More for ${item.slug}`}>
					{(close) => (
						<button
							type="button"
							role="menuitem"
							onClick={() => {
								close();
								setConfirming(true);
							}}
						>
							Delete from the library…
						</button>
					)}
				</CvMenu>
			</span>
			<div className="cvx-lunder">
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

/** "Delete for good?" with the server's refusal shown when a CV picks the item. */
function DeleteConfirm({
	item,
	what,
	onCancel,
}: {
	item: CvItem;
	what: string;
	onCancel: () => void;
}) {
	const { run, clearFailure } = useCv();
	return (
		<div className="cvx-confirm">
			<span>Delete {what} from the library? It cannot be undone.</span>
			<button
				type="button"
				className="cvx-small danger"
				onClick={() =>
					void run(`lib:${item.id}`, () =>
						client.cv.deleteItem({ id: item.id }),
					)
				}
			>
				Delete
			</button>
			<button
				type="button"
				className="cvx-small"
				onClick={() => {
					clearFailure(`lib:${item.id}`);
					onCancel();
				}}
			>
				Cancel
			</button>
		</div>
	);
}
