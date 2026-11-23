import type { CvItemInput, CvKind } from "@exporter/contract";
import { type FormEvent, useCallback, useId, useMemo, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { hashOf } from "../../route.ts";
import {
	CvSheet,
	entriesOfPool,
	type FieldPatch,
	type SheetEntry,
} from "./CvSheet.tsx";
import { type EntryActions, EntryCard, KIND_FIELDS } from "./EntryCard.tsx";

const HEADER_LINES = [
	"name",
	"role",
	"location",
	"email",
	"linkedin",
	"github",
	"languages",
] as const;

const sentence = (error: unknown) => failureOf(error).message;

/**
 * The pool as a page (`#cv?view=pool`): every entry of the pool on the sheet,
 * those archived by default faded. Editing in place and from the card changes the pool.
 */
export function CvPool({ demo }: { demo: string | null }) {
	const [hideArchived, setHideArchived] = useState(false);
	const load = useCallback(() => client.cv.listItems({ archived: "all" }), []);
	const loaded = useLoad(load);
	const { reload } = loaded;
	const items = loaded.data?.items ?? [];
	const entries = useMemo(() => entriesOfPool(items), [items]);

	// Every write goes through here: reload from the server after it works.
	const write = useCallback(
		async (call: () => Promise<unknown>): Promise<string | null> => {
			try {
				await call();
				reload({ quiet: true });
				return null;
			} catch (error) {
				return sentence(error);
			}
		},
		[reload],
	);

	const actions = useMemo<EntryActions>(
		() => ({
			mode: "pool",
			poolItems: items,
			save: (entry: SheetEntry, patch: FieldPatch) =>
				write(() =>
					client.cv.setItems({
						items: [{ id: entry.ref, ...patch } as CvItemInput],
					}),
				),
			rename: (entry, slug) =>
				write(() => client.cv.setItems({ items: [{ id: entry.ref, slug }] })),
			archive: (entry, archived) =>
				write(() =>
					client.cv.setItems({ items: [{ id: entry.ref, archived }] }),
				),
			markRead: (entry) =>
				write(() =>
					client.cv.setItems({ items: [{ id: entry.ref, reviewed: true }] }),
				),
			delete: (entry) => write(() => client.cv.deleteItem({ id: entry.ref })),
		}),
		[items, write],
	);

	const renderCard = useCallback(
		(entry: SheetEntry, close: () => void) => (
			<EntryCard entry={entry} actions={actions} close={close} />
		),
		[actions],
	);

	const addSlot = useCallback(
		(kind: CvKind, parent: SheetEntry | null) => (
			<AddEntry
				kind={kind}
				parent={parent}
				onAdded={() => reload({ quiet: true })}
			/>
		),
		[reload],
	);

	return (
		<div className="cvp">
			<div className="cvp-bar">
				<a href="#cv" className="cvp-crumb">
					CV
				</a>
				<span className="cvp-crumb">/</span>
				<h2 className="cvp-name">Pool</h2>
				<span className="muted small">
					{items.length} entries
					{items.some((item) => item.archived) &&
						`, ${items.filter((item) => item.archived).length} archived by default`}
				</span>
				<span className="cvp-spacer" />
				<button type="button" onClick={() => setHideArchived(!hideArchived)}>
					{hideArchived
						? "Show archived by default"
						: "Hide archived by default"}
				</button>
				<a className="cvp-link" href={hashOf("cv", { import: "pool" })}>
					Import YAML
				</a>
			</div>
			<p className="cvp-strip">
				Archived by default only sets how an entry starts when it is added to a
				CV. A CV archives or shows its own entries.
			</p>
			<div className="cvp-pool">
				<LoadGate loaded={loaded} what="the pool">
					{() => (
						<CvSheet
							entries={entries}
							skillsTitle="Skills"
							experienceTitle="Professional Experience"
							projectsTitle="Projects"
							skillsMinWeight={1}
							hideArchived={hideArchived}
							onSave={actions.save}
							renderCard={renderCard}
							addSlot={addSlot}
							pinSlug={demo}
						/>
					)}
				</LoadGate>
			</div>
		</div>
	);
}

/** "Add entry" under a section or an experience or project: a button that opens a small form. */
function AddEntry({
	kind,
	parent,
	onAdded,
}: {
	kind: CvKind;
	parent: SheetEntry | null;
	onAdded: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [values, setValues] = useState<Record<string, string>>({});
	const [slug, setSlug] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const prefix = useId();
	const labels = KIND_FIELDS[kind];
	const fields = Object.keys(labels) as (keyof typeof labels)[];
	const noun = kind === "header" ? "header line" : kind;

	async function submit(event: FormEvent) {
		event.preventDefault();
		const item: Record<string, unknown> = { kind };
		for (const field of fields) {
			const text = (values[field] ?? "").trim();
			if (text === "") continue;
			item[field] = field === "weight" ? Number(text) : text;
		}
		if (kind === "header") item.title = values.title ?? HEADER_LINES[0];
		if (parent !== null) item.parentId = parent.ref;
		if (slug.trim() !== "") item.slug = slug.trim();
		setBusy(true);
		setError(null);
		try {
			await client.cv.setItems({ items: [item as CvItemInput] });
			setValues({});
			setSlug("");
			setOpen(false);
			onAdded();
		} catch (failure) {
			setError(sentence(failure));
		}
		setBusy(false);
	}

	if (!open) {
		return (
			<button type="button" className="cvs-add" onClick={() => setOpen(true)}>
				+ Add {noun}
				{parent !== null ? ` under ${parent.slug}` : ""}
			</button>
		);
	}
	return (
		<form className="cvs-add-form" onSubmit={submit}>
			{kind === "header" && (
				<label className="cvs-add-field">
					<span className="cvs-add-label">Line</span>
					<select
						className="cvs-add-input"
						value={values.title ?? HEADER_LINES[0]}
						onChange={(event) =>
							setValues({ ...values, title: event.target.value })
						}
					>
						{HEADER_LINES.map((line) => (
							<option key={line} value={line}>
								{line}
							</option>
						))}
					</select>
				</label>
			)}
			{fields
				.filter((field) => !(kind === "header" && field === "title"))
				.map((field) => (
					<label
						className="cvs-add-field"
						key={field}
						htmlFor={`${prefix}-${field}`}
					>
						<span className="cvs-add-label">{labels[field]}</span>
						{field === "text" && kind !== "header" ? (
							<textarea
								className="cvs-add-input"
								id={`${prefix}-${field}`}
								rows={3}
								value={values[field] ?? ""}
								onChange={(event) =>
									setValues({ ...values, [field]: event.target.value })
								}
							/>
						) : (
							<input
								className="cvs-add-input"
								id={`${prefix}-${field}`}
								value={values[field] ?? ""}
								onChange={(event) =>
									setValues({ ...values, [field]: event.target.value })
								}
							/>
						)}
					</label>
				))}
			<label className="cvs-add-field" htmlFor={`${prefix}-slug`}>
				<span className="cvs-add-label">
					Id (optional; made from the text when left empty)
				</span>
				<input
					className="cvs-add-input mono"
					id={`${prefix}-slug`}
					value={slug}
					onChange={(event) => setSlug(event.target.value)}
				/>
			</label>
			{error !== null && <p className="field-error">{error}</p>}
			<span className="cvs-add-actions">
				<button type="submit" className="primary" disabled={busy}>
					Add
				</button>
				<button type="button" onClick={() => setOpen(false)}>
					Cancel
				</button>
			</span>
		</form>
	);
}
