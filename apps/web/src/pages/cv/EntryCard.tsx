import type { CvItem, CvKind } from "@exporter/contract";
import {
	type FormEvent,
	type ReactNode,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type Field,
	type FieldPatch,
	isPlaceholderId,
	type SheetEntry,
} from "./CvSheet.tsx";

/**
 * What a card can do. Every call resolves to a sentence when it is refused,
 * or null when it worked; the page reloads from the server after a write. A
 * missing action is a button the card does not show.
 */
export type EntryActions = {
	mode: "version" | "pool" | "compare";
	/** For `compare`: what to tell Yuri instead of the buttons. */
	readOnlyNote?: string;
	save: (entry: SheetEntry, patch: FieldPatch) => Promise<string | null>;
	rename: (entry: SheetEntry, slug: string) => Promise<string | null>;
	accept?: (entry: SheetEntry) => Promise<string | null>;
	reject?: (entry: SheetEntry) => Promise<string | null>;
	revert?: (entry: SheetEntry) => Promise<string | null>;
	remove?: (entry: SheetEntry) => Promise<string | null>;
	swap?: (entry: SheetEntry, poolId: number) => Promise<string | null>;
	addToVersion?: (entry: SheetEntry) => Promise<string | null>;
	archive?: (entry: SheetEntry, archived: boolean) => Promise<string | null>;
	/** Yuri has read the text Claude wrote in this pool entry. */
	markRead?: (entry: SheetEntry) => Promise<string | null>;
	delete?: (entry: SheetEntry) => Promise<string | null>;
	/** Puts the id into the Review panel's message box. */
	ask?: (entry: SheetEntry) => void;
	/** The pool, for the "Swap" picker. */
	poolItems: readonly CvItem[];
};

/** The fields of each kind, with the label the form shows. */
export const KIND_FIELDS: Record<CvKind, Partial<Record<Field, string>>> = {
	header: { text: "Value" },
	summary: { text: "Paragraph" },
	highlight: { title: "Title", text: "Content" },
	skill: { title: "Skill", weight: "Weight (1 to 10)" },
	experience: { title: "Role - Company", period: "Period", text: "Context" },
	project: { title: "Name", link: "Link", text: "Description" },
	bullet: { text: "Bullet" },
};

const cx = (...names: (string | false | null | undefined)[]) =>
	names.filter(Boolean).join(" ");

const CHANGE_LABEL: Record<string, string> = {
	reworded: "reworded",
	added: "added",
	removed: "removed",
	moved: "moved",
	fromPool: "pool text changed",
	editKept: "your edit kept",
};

/** A line that says what an entry is, for lists. */
function lineOf(entry: {
	title: string | number | null;
	text: string | number | null;
}): string {
	const text =
		String(entry.title ?? "").trim() || String(entry.text ?? "").trim();
	return text.length > 70 ? `${text.slice(0, 69)}…` : text || "(empty)";
}

/**
 * The hover card of an entry. It is drawn inside the entry's own element, so
 * the pointer can move from the entry onto it without leaving, and it is
 * placed with fixed coordinates: below the entry, above when there is no room,
 * and always inside the window. Keyboard focus reaches it after the entry.
 * Made of spans, so it can sit inside a paragraph.
 */
export function EntryCard({
	entry,
	actions,
	close,
}: {
	entry: SheetEntry;
	actions: EntryActions;
	close: () => void;
}) {
	const root = useRef<HTMLSpanElement>(null);
	const [view, setView] = useState<"main" | "edit" | "swap">("main");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);

	// Placement: recomputed when the page scrolls, the window changes or the
	// card changes size.
	useLayoutEffect(() => {
		const card = root.current;
		const anchor = card?.parentElement;
		if (!card || !anchor) return;
		const place = () => {
			const margin = 8;
			const gap = 12;
			const a = anchor.getBoundingClientRect();
			const c = card.getBoundingClientRect();
			// In the free gutter beside the sheet when there is room, aligned
			// with the entry; else over the page, below the entry or above it.
			const sheet = anchor.closest(".cvs")?.getBoundingClientRect();
			const holder = anchor
				.closest(".cvp-center, .cvp-pool")
				?.getBoundingClientRect();
			let left: number | undefined;
			let top = a.top;
			if (sheet && holder) {
				if (holder.right - sheet.right >= c.width + gap) {
					left = sheet.right + gap;
				} else if (sheet.left - holder.left >= c.width + gap) {
					left = sheet.left - c.width - gap;
				}
			}
			if (left === undefined) {
				top = a.bottom + 2;
				if (top + c.height > window.innerHeight - margin) {
					const above = a.top - c.height - 2;
					top = above >= margin ? above : top;
				}
				left = Math.min(
					Math.max(a.left, margin),
					Math.max(margin, window.innerWidth - c.width - margin),
				);
			}
			top = Math.min(
				Math.max(top, margin),
				Math.max(margin, window.innerHeight - c.height - margin),
			);
			card.style.top = `${top}px`;
			card.style.left = `${left}px`;
			card.style.visibility = "visible";
		};
		place();
		window.addEventListener("scroll", place, true);
		window.addEventListener("resize", place);
		const observer = new ResizeObserver(place);
		observer.observe(card);
		return () => {
			window.removeEventListener("scroll", place, true);
			window.removeEventListener("resize", place);
			observer.disconnect();
		};
	}, []);

	async function run(
		call: (() => Promise<string | null> | undefined) | undefined,
		options: { closeAfter?: boolean } = {},
	) {
		if (call === undefined) return;
		setError(null);
		setBusy(true);
		const refusal = (await call()) ?? null;
		setBusy(false);
		if (refusal !== null) setError(refusal);
		else if (options.closeAfter !== false) close();
	}

	const inVersion = actions.mode !== "pool";
	const compare = actions.mode === "compare";
	const states: { label: string; tone: string }[] = [];
	if (entry.pending && entry.change !== null) {
		states.push({
			label: `pending: ${CHANGE_LABEL[entry.change] ?? entry.change}`,
			tone: entry.change,
		});
	} else if (entry.change !== null) {
		states.push({
			label: CHANGE_LABEL[entry.change] ?? entry.change,
			tone: entry.change,
		});
	}
	if (inVersion && entry.outside) {
		states.push({ label: "not in this CV", tone: "plain" });
	} else if (inVersion && !entry.pending && entry.change === null) {
		states.push(
			entry.overridden.length > 0
				? { label: "edited here", tone: "edited" }
				: entry.poolId === null
					? { label: "only in this CV", tone: "plain" }
					: { label: "from pool", tone: "plain" },
		);
	}
	if (entry.archived) {
		states.push({ label: "archived in the pool", tone: "archived" });
	}
	if (entry.claudeMark) {
		states.push({
			label: "written by Claude, not read yet",
			tone: "claudeText",
		});
	}
	if (entry.poolByClaude) {
		states.push({ label: "pool text written by Claude", tone: "claudeText" });
	}
	if (entry.baseChanged) {
		states.push({ label: "pool text changed", tone: "fromPool" });
	}

	const usedLabel = inVersion
		? `${entry.usedIn} other ${entry.usedIn === 1 ? "version" : "versions"}`
		: `${entry.usedIn} ${entry.usedIn === 1 ? "version" : "versions"}`;

	return (
		<span
			ref={root}
			className="cvc"
			role="dialog"
			aria-label={`Entry ${entry.slug}`}
		>
			<span className="cvc-id">
				{renaming === null ? (
					<button
						type="button"
						className={cx("cvc-slug", isPlaceholderId(entry.slug) && "grey")}
						title={
							compare
								? entry.slug
								: `${entry.slug}${isPlaceholderId(entry.slug) ? " (not named yet)" : ""}. Click to rename.`
						}
						disabled={compare}
						onClick={() => setRenaming(entry.slug)}
					>
						{entry.slug}
					</button>
				) : (
					<input
						className="cvc-input mono"
						aria-label="New id"
						// biome-ignore lint/a11y/noAutofocus: opened by a click on the id
						autoFocus
						value={renaming}
						onChange={(event) => setRenaming(event.target.value)}
						onBlur={() => setRenaming(null)}
						onKeyDown={(event) => {
							event.stopPropagation();
							if (event.key === "Escape") setRenaming(null);
							if (event.key === "Enter") {
								event.preventDefault();
								const next = renaming.trim();
								if (next === entry.slug) {
									setRenaming(null);
								} else {
									setError(null);
									setBusy(true);
									void actions.rename(entry, next).then((refusal) => {
										setBusy(false);
										if (refusal === null) setRenaming(null);
										else setError(refusal);
									});
								}
							}
						}}
					/>
				)}
			</span>

			<span className="cvc-chips">
				<span className="cvc-chip kind">{entry.kind}</span>
				{states.map((state) => (
					<span key={state.label} className={`cvc-chip ${state.tone}`}>
						{state.label}
					</span>
				))}
			</span>

			{view === "main" && (
				<>
					<span className="cvc-facts">
						{entry.parentSlug !== null && (
							<>
								<span className="k">parent</span>
								<span className="v mono">{entry.parentSlug}</span>
							</>
						)}
						{entry.kind === "skill" && (
							<>
								<span className="k">weight</span>
								<span className="v">{entry.weight ?? "none"}</span>
							</>
						)}
						{entry.overridden.length > 0 && (
							<>
								<span className="k">edited</span>
								<span className="v">{entry.overridden.join(", ")}</span>
							</>
						)}
						<span className="k">used in</span>
						<span className="v">{usedLabel}</span>
					</span>

					{entry.reason !== null && (
						<span className="cvc-why">
							<span className="cvc-why-title">
								{/* A merge says where a change came from ("From <version>."). */}
								{entry.reason.startsWith("From ")
									? "Reason"
									: "Claude's reason"}
							</span>
							{entry.reason}
						</span>
					)}

					{entry.pending &&
						entry.change === "reworded" &&
						entry.before !== null &&
						entry.reason?.endsWith("had its own text.") === true && (
							<span className="cvc-why teal">
								<span className="cvc-why-title">This version had</span>
								{lineOf(entry.before)}
							</span>
						)}

					{entry.change === "editKept" && entry.base !== null && (
						<span className="cvc-why teal">
							<span className="cvc-why-title">The pool now says</span>
							{lineOf(entry.base)}
							<span className="cvc-why-title">Your edit</span>
							{lineOf(entry)}
						</span>
					)}

					{entry.change === "fromPool" && entry.before !== null && (
						<span className="cvc-why teal">
							<span className="cvc-why-title">What happened</span>
							The pool changed this entry underneath, and this version took the
							pool's text.
							<span className="cvc-why-title">The pool said</span>
							{lineOf(entry.before)}
						</span>
					)}

					{entry.note !== null && entry.note !== "" && (
						<span className="cvc-note">{entry.note}</span>
					)}

					{compare ? (
						<span className="cvc-note plain">
							{actions.readOnlyNote ?? "Read only: a view of another revision."}
						</span>
					) : entry.pending ? (
						<span className="cvc-actions">
							{actions.accept && (
								<button
									type="button"
									className="accept"
									disabled={busy}
									onClick={() => void run(() => actions.accept?.(entry))}
								>
									Accept
								</button>
							)}
							{actions.reject && (
								<button
									type="button"
									className="reject"
									disabled={busy}
									onClick={() => void run(() => actions.reject?.(entry))}
								>
									Reject
								</button>
							)}
							<button
								type="button"
								disabled={busy}
								onClick={() => setView("edit")}
							>
								Edit
							</button>
						</span>
					) : (
						<span className="cvc-menu">
							{entry.outside && actions.addToVersion && (
								<button
									type="button"
									className="strong"
									disabled={busy}
									onClick={() => void run(() => actions.addToVersion?.(entry))}
								>
									Add to this CV
								</button>
							)}
							{!(entry.outside && inVersion) && (
								<button type="button" onClick={() => setView("edit")}>
									Edit
								</button>
							)}
							{inVersion && !entry.outside && entry.kind !== "header" && (
								<button
									type="button"
									disabled={actions.swap === undefined}
									onClick={() => setView("swap")}
								>
									Swap for another pool entry
								</button>
							)}
							{actions.ask && !entry.outside && (
								<button
									type="button"
									onClick={() => {
										actions.ask?.(entry);
										close();
									}}
								>
									Ask Claude to rewrite
								</button>
							)}
							{actions.revert &&
								!entry.outside &&
								entry.overridden.length > 0 && (
									<button
										type="button"
										disabled={busy}
										onClick={() => void run(() => actions.revert?.(entry))}
									>
										Revert to pool
									</button>
								)}
							{actions.markRead && entry.claudeMark && (
								<button
									type="button"
									className="strong"
									disabled={busy}
									onClick={() => void run(() => actions.markRead?.(entry))}
								>
									Mark as read
								</button>
							)}
							{actions.archive && entry.poolId !== null && (
								<button
									type="button"
									disabled={busy}
									onClick={() =>
										void run(() => actions.archive?.(entry, !entry.archived))
									}
								>
									{entry.archived
										? "Unarchive in the pool"
										: "Archive in the pool"}
								</button>
							)}
							{actions.remove && !entry.outside && (
								<button
									type="button"
									disabled={busy}
									onClick={() => void run(() => actions.remove?.(entry))}
								>
									Remove from this CV
								</button>
							)}
							{actions.delete &&
								(confirmDelete ? (
									<span className="cvc-confirm">
										Delete it and its bullets from the pool? Versions keep their
										copies.
										<span className="cvc-actions">
											<button
												type="button"
												className="reject"
												disabled={busy}
												onClick={() => void run(() => actions.delete?.(entry))}
											>
												Delete
											</button>
											<button
												type="button"
												onClick={() => setConfirmDelete(false)}
											>
												Keep
											</button>
										</span>
									</span>
								) : (
									<button type="button" onClick={() => setConfirmDelete(true)}>
										Delete from the pool
									</button>
								))}
						</span>
					)}
				</>
			)}

			{view === "edit" && (
				<EditForm
					entry={entry}
					withNote={actions.mode === "pool"}
					busy={busy}
					onCancel={() => setView("main")}
					onSave={(patch) => run(() => actions.save(entry, patch))}
				/>
			)}

			{view === "swap" && (
				<Swap
					entry={entry}
					pool={actions.poolItems}
					busy={busy}
					onCancel={() => setView("main")}
					onPick={(poolId) =>
						void run(
							() => actions.swap?.(entry, poolId) ?? Promise.resolve(null),
						)
					}
				/>
			)}

			{error !== null && (
				<span className="cvc-error" role="alert">
					{error}
				</span>
			)}
		</span>
	);
}

// The edit form ---------------------------------------------------------------

function EditForm({
	entry,
	withNote,
	busy,
	onCancel,
	onSave,
}: {
	entry: SheetEntry;
	withNote: boolean;
	busy: boolean;
	onCancel: () => void;
	onSave: (patch: FieldPatch) => void;
}) {
	const labels = KIND_FIELDS[entry.kind];
	const fields = (Object.keys(labels) as Field[]).filter(
		(field) => labels[field] !== undefined,
	);
	const [values, setValues] = useState<Record<string, string>>(() =>
		Object.fromEntries(
			fields.map((field) => [field, String(entry[field] ?? "")]),
		),
	);
	const [note, setNote] = useState(entry.note ?? "");
	const prefix = useId();

	function submit(event: FormEvent) {
		event.preventDefault();
		const patch: FieldPatch = {};
		for (const field of fields) {
			const text = values[field] ?? "";
			const was = String(entry[field] ?? "");
			if (text === was) continue;
			const blank = text.trim() === "";
			patch[field] =
				field === "weight"
					? blank
						? null
						: Number(text)
					: blank
						? null
						: text;
		}
		if (withNote && note !== (entry.note ?? "")) {
			patch.note = note.trim() === "" ? null : note;
		}
		onSave(patch);
	}

	return (
		<form className="cvc-form" onSubmit={submit}>
			{fields.map((field) => {
				const multiline = field === "text" && entry.kind !== "header";
				return (
					<label
						className="cvc-field"
						key={field}
						htmlFor={`${prefix}-${field}`}
					>
						<span className="k">{labels[field]}</span>
						{multiline ? (
							<textarea
								id={`${prefix}-${field}`}
								className="cvc-input"
								rows={5}
								value={values[field] ?? ""}
								onChange={(event) =>
									setValues({ ...values, [field]: event.target.value })
								}
							/>
						) : (
							<input
								id={`${prefix}-${field}`}
								className="cvc-input"
								inputMode={field === "weight" ? "numeric" : undefined}
								value={values[field] ?? ""}
								onChange={(event) =>
									setValues({ ...values, [field]: event.target.value })
								}
							/>
						)}
					</label>
				);
			})}
			{withNote && (
				<label className="cvc-field" htmlFor={`${prefix}-note`}>
					<span className="k">Note (kept in the pool, not on the CV)</span>
					<input
						id={`${prefix}-note`}
						className="cvc-input"
						value={note}
						onChange={(event) => setNote(event.target.value)}
					/>
				</label>
			)}
			<span className="cvc-actions">
				<button type="submit" className="accept" disabled={busy}>
					Save
				</button>
				<button type="button" onClick={onCancel}>
					Cancel
				</button>
			</span>
		</form>
	);
}

// The swap picker -------------------------------------------------------------

function Swap({
	entry,
	pool,
	busy,
	onCancel,
	onPick,
}: {
	entry: SheetEntry;
	pool: readonly CvItem[];
	busy: boolean;
	onCancel: () => void;
	onPick: (poolId: number) => void;
}): ReactNode {
	const [query, setQuery] = useState("");
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const matches = pool
		.filter(
			(item) =>
				item.kind === entry.kind &&
				!item.archived &&
				item.id !== entry.poolId &&
				words.every((word) =>
					`${item.slug} ${item.title ?? ""} ${item.text ?? ""}`
						.toLowerCase()
						.includes(word),
				),
		)
		.slice(0, 30);
	return (
		<span className="cvc-form">
			<span className="k">Swap for another {entry.kind} of the pool</span>
			<input
				className="cvc-input"
				placeholder="Search by id or words"
				aria-label="Search the pool"
				// biome-ignore lint/a11y/noAutofocus: opened by a click on Swap
				autoFocus
				value={query}
				onChange={(event) => setQuery(event.target.value)}
			/>
			<span className="cvc-pick">
				{matches.length === 0 && (
					<span className="v">No pool entry matches.</span>
				)}
				{matches.map((item) => (
					<button
						key={item.id}
						type="button"
						disabled={busy}
						onClick={() => onPick(item.id)}
					>
						<span className="mono">{item.slug}</span>
						<span className="v">{lineOf(item)}</span>
					</button>
				))}
			</span>
			<span className="cvc-actions">
				<button type="button" onClick={onCancel}>
					Cancel
				</button>
			</span>
		</span>
	);
}
