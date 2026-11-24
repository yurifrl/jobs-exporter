// Applies a parsed YAML file to the database. See "YAML" in
// docs/designs/submission-manager-sm8.md.
//
// Every piece of the file is found in the library (by its `id`, else by kind,
// parent, title and text, else by title for an experience, a project or a
// highlight the file gives no description for) or created there, so importing
// the same file twice adds nothing the second time. A piece whose `id` names
// an item that says something else is a conflict: it is reported, with its
// bullets it is skipped, and the rest of the file imports. Where the file goes
// is the `target`:
//
// - `newVersion` (the default): a new CV picks every piece in file order.
// - `version`: the pieces the CV lacks are picked into it; nothing is unpicked.
// - `library`: the pieces are added to the library only.
//
// By Claude the picks are marked as its proposal. The file's tags are added to
// the tags an item has.

import {
	CONTENT_FIELDS,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	checkTags,
	type Db,
	type ItemInput,
	type ItemRow,
	setItems,
	storedTagsOf,
} from "./library.ts";
import { type Author, cvItems, type Kind } from "./tables.ts";
import {
	createVersion,
	getVersion,
	type SetPicksInput,
	type StoredVersion,
	setPicks,
	updateVersion,
} from "./versions.ts";
import { type ParsedCv, parseCvYaml } from "./yaml.ts";

export type ImportTarget = "newVersion" | "version" | "library";

export type ImportOptions = {
	/** The new CV's name; needed for `newVersion`. */
	name?: string;
	/** Where the file goes. Not given: `newVersion`. */
	target?: ImportTarget;
	/** The CV `target: "version"` imports into. */
	versionId?: number;
	/** The file's name, named in the reason of what Claude proposes. */
	fileName?: string;
	author: Author;
};

export type Imported = {
	/** Library items the import created. */
	itemsCreated: number;
	/** Library items the file's pieces matched, so none was created. */
	itemsReused: number;
	/** Picks the CV got: all of them for a new CV. */
	picksAdded: number;
	/** Section settings the file set. */
	sectionTitlesSet: number;
	/** The pieces skipped because their `id` names an item that says something else. */
	conflicts: { id: string; reason: string }[];
	/** The CV the file went into; null for the library. */
	version: StoredVersion | null;
};

/** What the file says about one piece. */
type Piece = {
	/** The file's `id` for the piece; a new library item takes it. */
	slug?: string;
	kind: Kind;
	parentId?: number;
	title?: string | null;
	text?: string | null;
	link?: string | null;
	period?: string | null;
	weight?: number | null;
	note?: string | null;
	tags?: string[];
};

/** A piece of the file, with the index of its parent piece. */
type Entry = { piece: Piece; parent: number | null };

/** A kind a title names, whatever its description. */
const describedByTitle = (piece: Piece) =>
	(piece.kind === "experience" ||
		piece.kind === "project" ||
		piece.kind === "highlight") &&
	clean(piece.text) === null;

const clean = (value: string | null | undefined) => {
	const trimmed = value?.trim();
	return trimmed === undefined || trimmed === "" ? null : trimmed;
};

/** What a piece says that the item does not: some field it gives differs. */
function differs(piece: Piece, item: ItemRow): boolean {
	return CONTENT_FIELDS.some((field) => {
		const given = piece[field];
		if (given === undefined || given === null) return false;
		const said = field === "weight" ? given : clean(given as string);
		return said !== null && said !== item[field];
	});
}

/** The library item of a piece, or null when the piece was skipped for a conflict. */
type Resolved = ItemRow | null;

/** The library while a file is applied: its items, found and added. */
async function openLibrary(db: Db, now: Date, author: Author) {
	const items: ItemRow[] = await db.select().from(cvItems);
	let created = 0;
	let reused = 0;
	const counted = new Set<number>();
	const conflicts: { id: string; reason: string }[] = [];

	const sameThing = (piece: Piece, item: ItemRow) =>
		item.kind === piece.kind &&
		item.parentId === (piece.parentId ?? null) &&
		item.title === clean(piece.title);

	/** The item that says the same thing, if there is one. */
	const find = (piece: Piece): ItemRow | undefined =>
		items.find(
			(item) => sameThing(piece, item) && item.text === clean(piece.text),
		) ??
		(describedByTitle(piece)
			? items
					.filter((item) => sameThing(piece, item))
					.sort((a, b) => a.position - b.position || a.id - b.id)[0]
			: undefined);

	async function create(piece: Piece): Promise<ItemRow> {
		const input: ItemInput = {
			slug: piece.slug,
			kind: piece.kind,
			parentId: piece.parentId ?? null,
			title: piece.title,
			text: piece.text,
			link: piece.link,
			period: piece.period,
			weight: piece.weight,
			note: piece.note,
			tags: piece.tags,
		};
		// An id of the file that another item already has is not worth failing
		// the import for: the new item gets a generated one.
		const [made] = await setItems(db, [input], now, author).catch((error) => {
			if (error instanceof CvConflictError && input.slug !== undefined) {
				return setItems(db, [{ ...input, slug: undefined }], now, author);
			}
			throw error;
		});
		if (!made) throw new Error("The CV item was not stored.");
		const { usedIn: _used, tags: _tags, ...row } = made;
		const stored: ItemRow = { ...row, versionOf: null };
		items.push(stored);
		created += 1;
		counted.add(stored.id);
		return stored;
	}

	function reuse(item: ItemRow): ItemRow {
		if (!counted.has(item.id)) {
			counted.add(item.id);
			reused += 1;
		}
		return item;
	}

	return {
		/** The library item of a piece: found, a new wording, or created. */
		async ensure(piece: Piece): Promise<Resolved> {
			const item = await ensureItem(piece);
			if (item === null) return null;
			// The file's tags are added to the item's own, so importing again adds nothing.
			if (piece.tags !== undefined && piece.tags.length > 0) {
				const own = (await storedTagsOf(db, [item.id])).get(item.id) ?? [];
				const wanted = checkTags(piece.tags, `Tags of ${item.slug}`);
				if (wanted.some((tag) => !own.includes(tag))) {
					await setItems(
						db,
						[{ id: item.id, tags: [...new Set([...own, ...wanted])] }],
						now,
						author,
					);
				}
			}
			return item;
		},
		/** The pieces skipped for a conflict. */
		conflicts,
		counts: () => ({
			itemsCreated: created,
			itemsReused: reused,
		}),
	};

	async function ensureItem(piece: Piece): Promise<ItemRow | null> {
		const named =
			piece.slug === undefined
				? undefined
				: items.find(
						(item) => item.slug === piece.slug && item.kind === piece.kind,
					);
		if (named) {
			if (differs(piece, named)) {
				conflicts.push({
					id: named.slug,
					reason: `The library's "${named.slug}" says something else; it was skipped (with its bullets). Edit that item, or give the entry another id.`,
				});
				return null;
			}
			return reuse(named);
		}
		const found = find(piece);
		return found ? reuse(found) : create(piece);
	}
}

type Library = Awaited<ReturnType<typeof openLibrary>>;

/** The pieces of the file in file order, a bullet after its parent. */
function entriesOf(file: ParsedCv): Entry[] {
	const entries: Entry[] = [];
	const add = (piece: Piece, parent: number | null = null) => {
		entries.push({ piece, parent });
		return entries.length - 1;
	};
	for (const { line, text, id, tags } of file.header) {
		add({ slug: id, kind: "header", title: line, text, tags });
	}
	if (file.summary !== null && file.summary.trim() !== "") {
		add({
			slug: file.summaryId,
			kind: "summary",
			text: file.summary,
			tags: file.summaryTags,
		});
	}
	for (const summary of file.summaries) {
		add({
			slug: summary.id,
			kind: "summary",
			title: summary.title,
			text: summary.text,
			note: summary.note,
			tags: summary.tags,
		});
	}
	for (const skill of file.skills) {
		add({
			slug: skill.id,
			tags: skill.tags,
			kind: "skill",
			title: skill.title,
			weight: skill.weight,
		});
	}
	for (const experience of file.experiences) {
		const parent = add({
			slug: experience.id,
			kind: "experience",
			title: experience.title,
			text: experience.context,
			period: experience.period,
			note: experience.note,
			tags: experience.tags,
		});
		for (const bullet of experience.bullets) {
			add(
				{
					slug: bullet.id,
					kind: "bullet",
					text: bullet.text,
					note: bullet.note,
					tags: bullet.tags,
				},
				parent,
			);
		}
	}
	for (const project of file.projects) {
		const parent = add({
			slug: project.id,
			kind: "project",
			title: project.title,
			text: project.text,
			link: project.link,
			note: project.note,
			tags: project.tags,
		});
		for (const bullet of project.bullets) {
			add(
				{
					slug: bullet.id,
					kind: "bullet",
					text: bullet.text,
					note: bullet.note,
					tags: bullet.tags,
				},
				parent,
			);
		}
	}
	for (const highlight of file.highlights) {
		add({
			slug: highlight.id,
			kind: "highlight",
			title: highlight.title,
			text: highlight.text,
			note: highlight.note,
			tags: highlight.tags,
		});
	}
	return entries;
}

/** The section titles and minimum weight the file sets. */
function sectionsOf(file: ParsedCv) {
	return {
		...(file.skillsTitle === null ? {} : { skillsTitle: file.skillsTitle }),
		...(file.skillsMinWeight === null
			? {}
			: { skillsMinWeight: file.skillsMinWeight }),
		...(file.projectsTitle === null
			? {}
			: { projectsTitle: file.projectsTitle }),
		...(file.experienceTitle === null
			? {}
			: { experienceTitle: file.experienceTitle }),
	};
}

function checkMinWeight(sections: { skillsMinWeight?: number }) {
	// The CV validates it too; this gives the message before anything is stored.
	const { skillsMinWeight } = sections;
	if (
		skillsMinWeight !== undefined &&
		(!Number.isInteger(skillsMinWeight) ||
			skillsMinWeight < 1 ||
			skillsMinWeight > 10)
	) {
		throw new CvInputError("skillsMinWeight is a whole number from 1 to 10.");
	}
}

/**
 * The library items of the pieces, found or created, in file order. A piece in
 * conflict is null, and so are its bullets.
 */
async function resolveAll(library: Library, entries: Entry[]) {
	const resolved: Resolved[] = [];
	for (const { piece, parent } of entries) {
		const above = parent === null ? undefined : resolved[parent];
		resolved.push(
			parent !== null && above === null
				? null
				: await library.ensure({ ...piece, parentId: above?.id }),
		);
	}
	return resolved;
}

async function importNewVersion(
	db: Db,
	file: ParsedCv,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const { name, author } = options;
	if (name === undefined || name.trim() === "") {
		throw new CvInputError(
			"A name is required to import as a new version: it names the CV the file makes. (target library adds to the library only.)",
		);
	}
	const sections = sectionsOf(file);
	checkMinWeight(sections);
	const library = await openLibrary(db, now, author);
	const resolved = await resolveAll(library, entriesOf(file));
	const ids = [...new Set(resolved.flatMap((item) => (item ? [item.id] : [])))];
	const created = await createVersion(
		db,
		{ name, itemIds: ids, withBullets: false, reason: reasonOf(options) },
		now,
		author,
	);
	if (Object.keys(sections).length > 0) {
		await updateVersion(db, created.id, sections, now, author);
	}
	const version = await getVersion(db, created.id);
	if (!version) throw new Error("The CV was not stored.");
	return {
		...library.counts(),
		picksAdded: ids.length,
		conflicts: library.conflicts,
		sectionTitlesSet: Object.keys(sections).length,
		version,
	};
}

async function importLibrary(
	db: Db,
	file: ParsedCv,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const library = await openLibrary(db, now, options.author);
	await resolveAll(library, entriesOf(file));
	return {
		...library.counts(),
		picksAdded: 0,
		sectionTitlesSet: 0,
		conflicts: library.conflicts,
		version: null,
	};
}

const reasonOf = (options: ImportOptions) =>
	`Imported from YAML${options.fileName ? ` (${options.fileName})` : ""}.`;

async function importIntoVersion(
	db: Db,
	file: ParsedCv,
	versionId: number,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const { author } = options;
	const current = await getVersion(db, versionId);
	if (!current) throw new CvNotFoundError(`No CV with ID ${versionId}.`);
	const sections = sectionsOf(file);
	checkMinWeight(sections);
	const library = await openLibrary(db, now, author);
	const entries = entriesOf(file);
	const resolved = await resolveAll(library, entries);
	const reason = reasonOf(options);

	const picked = new Set(current.items.map((item) => item.id));
	// What the CV lacks, each after the piece before it in the file with the
	// same kind and parent (or at its natural place when there is none).
	const add: NonNullable<SetPicksInput["add"]> = [];
	const groupOf = (index: number) => {
		const entry = entries[index] as Entry;
		return `${entry.piece.kind}|${entry.parent ?? "top"}`;
	};
	const queued = new Set<number>();
	for (const [index, item] of resolved.entries()) {
		if (item === null) continue;
		const id = item.id;
		if (picked.has(id) || queued.has(id)) continue;
		let after: number | undefined;
		for (let before = index - 1; before >= 0; before--) {
			const earlier = resolved[before];
			if (
				earlier &&
				groupOf(before) === groupOf(index) &&
				(picked.has(earlier.id) || queued.has(earlier.id))
			) {
				after = earlier.id;
				break;
			}
		}
		queued.add(id);
		add.push({ item: id, ...(after === undefined ? {} : { after }) });
	}
	if (add.length > 0)
		await setPicks(db, versionId, { add, reason }, now, author);

	const changes = Object.fromEntries(
		Object.entries(sections).filter(
			([key, value]) => current[key as keyof typeof sections] !== value,
		),
	);
	if (Object.keys(changes).length > 0) {
		await updateVersion(db, versionId, changes, now, author);
	}
	const version = await getVersion(db, versionId);
	if (!version) throw new Error("The CV was not stored.");
	return {
		...library.counts(),
		picksAdded: add.length,
		conflicts: library.conflicts,
		sectionTitlesSet: Object.keys(changes).length,
		version,
	};
}

/**
 * Reads YAML text and applies it to the `target`, in one transaction. Throws
 * `YamlError` for a file that cannot be read and the errors of `library.ts`
 * for anything it cannot store. A new CV needs `name`.
 */
export async function importYaml(
	db: Db,
	source: string,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const file = parseCvYaml(source);
	const target = options.target ?? "newVersion";
	if (target === "version" && options.versionId === undefined) {
		throw new CvInputError("target version needs versionId.");
	}
	if (target !== "version" && options.versionId !== undefined) {
		throw new CvInputError("versionId goes with target version.");
	}
	return db.transaction((tx) => {
		if (target === "library") return importLibrary(tx, file, options, now);
		if (target === "version") {
			return importIntoVersion(
				tx,
				file,
				options.versionId as number,
				options,
				now,
			);
		}
		return importNewVersion(tx, file, options, now);
	});
}
