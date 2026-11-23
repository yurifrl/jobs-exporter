// Applies a parsed YAML file to the database. See "YAML" in
// docs/designs/submission-manager-sm3.md and the import targets in
// docs/designs/submission-manager-sm7.md.
//
// A piece of the file is looked up in the pool by kind, parent, title and
// text; a missing one is added, so importing the same file twice adds nothing
// the second time. Where the file goes is the `target`:
//
// - `newVersion` (the default): the CV shape makes a version that picks the
//   pieces in file order, with no parent (an orphan), and the file's link,
//   period and weight as edits where the pool's differ.
// - `version`: the CV shape is added to an existing version as ONE new
//   revision, additively: what the version lacks is added in the file's place,
//   what the file names by `id` (or says again with other link, period or
//   weight) gets the file's content as an edit, nothing is removed.
// - `pool`: the pieces are added to the pool only. The archive shape always
//   goes here.

import { and, eq } from "drizzle-orm";
import {
	CONTENT_FIELDS,
	type Content,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	type Db,
	type ItemInput,
	type PoolItem,
	setItems,
} from "./pool.ts";
import {
	type Author,
	cvItems,
	cvRevisionItems,
	cvRevisions,
	type Kind,
	MAX_WEIGHT,
	MIN_WEIGHT,
} from "./tables.ts";
import {
	createVersion,
	getVersion,
	type StoredVersion,
	setVersionItems,
	type VersionItem,
	type VersionItemInput,
} from "./versions.ts";
import {
	type ParsedArchive,
	type ParsedCv,
	type ParsedProject,
	parseCvYaml,
} from "./yaml.ts";

export type ImportTarget = "newVersion" | "version" | "pool";

export type ImportOptions = {
	/** The new version's name; needed for `newVersion` with the CV shape. */
	name?: string;
	/** Where the file goes. Not given: `newVersion`, and the pool for the archive shape. */
	target?: ImportTarget;
	/** The version `target: "version"` imports into. */
	versionId?: number;
	/** Every pool item the import creates is archived. */
	archived?: boolean;
	/** The file's name, kept in the note of the revision `version` makes. */
	fileName?: string;
	author: Author;
};

export type Imported = {
	/** Pool items the import created. */
	poolCreated: number;
	/** Pool items the file's pieces matched, so none was created. */
	poolReused: number;
	/** Entries the version got: all of them for a new version. */
	entriesAdded: number;
	/** Entries of the version that got the file's content as an edit. */
	entriesChanged: number;
	/** Section titles the file set (`version` target, Yuri only). */
	sectionTitlesSet: number;
	/** The version the CV shape went into; null for the pool and the archive shape. */
	version: StoredVersion | null;
	/** The revision this import made: 1 for a new version; null when none was made. */
	revision: number | null;
};

/** What the file says about one piece. */
type Piece = {
	/** The file's `id` for the piece; a new pool item takes it. */
	slug?: string;
	kind: Kind;
	parentId?: number;
	title?: string | null;
	text?: string | null;
	link?: string | null;
	period?: string | null;
	weight?: number | null;
	note?: string | null;
	archived?: boolean;
};

/** A piece of the CV shape, with the index of its parent piece. */
type Entry = { piece: Piece; parent: number | null };

const clean = (value: string | null | undefined) => {
	const trimmed = value?.trim();
	return trimmed === undefined || trimmed === "" ? null : trimmed;
};

/** The pool while a file is applied: the items, found and added. */
async function openPool(
	db: Db,
	now: Date,
	author: Author,
	archivedByDefault: boolean,
) {
	const items: PoolItem[] = await db.select().from(cvItems);
	let created = 0;
	let reused = 0;
	const counted = new Set<number>();

	/** The pool item that says the same thing, if there is one. */
	const find = (piece: Piece): PoolItem | undefined =>
		items.find(
			(item) =>
				item.kind === piece.kind &&
				item.parentId === (piece.parentId ?? null) &&
				item.title === clean(piece.title) &&
				item.text === clean(piece.text),
		);

	async function create(piece: Piece): Promise<PoolItem> {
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
			archived: piece.archived ?? (archivedByDefault ? true : undefined),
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
		items.push(made);
		created += 1;
		counted.add(made.id);
		return made;
	}

	/** Counts a pool item the file matched, once. */
	function reuse(item: PoolItem): PoolItem {
		if (!counted.has(item.id)) {
			counted.add(item.id);
			reused += 1;
		}
		return item;
	}

	return {
		/** The pool item that says the same thing, or a new one. */
		async ensure(piece: Piece): Promise<PoolItem> {
			const found = find(piece);
			return found ? reuse(found) : create(piece);
		},
		find,
		create,
		reuse,
		bySlug: (slug: string) => items.find((item) => item.slug === slug),
		byId: (id: number) => items.find((item) => item.id === id),
		/** The first experience with this title, preferring a visible one. */
		findExperience: (title: string) =>
			items
				.filter((item) => item.kind === "experience" && item.title === title)
				.sort(
					(a, b) =>
						Number(a.archived) - Number(b.archived) ||
						a.position - b.position ||
						a.id - b.id,
				)[0],
		counts: () => ({ poolCreated: created, poolReused: reused }),
	};
}

type OpenPool = Awaited<ReturnType<typeof openPool>>;

async function addProject(pool: OpenPool, project: ParsedProject) {
	const item = await pool.ensure({
		slug: project.id,
		kind: "project",
		title: project.title,
		text: project.text,
		link: project.link,
	});
	for (const bullet of project.bullets) {
		await pool.ensure({
			slug: bullet.id,
			kind: "bullet",
			parentId: item.id,
			text: bullet.text,
		});
	}
	return item;
}

/** The pieces of the CV shape in file order, a bullet after its parent. */
function entriesOf(file: ParsedCv): Entry[] {
	const entries: Entry[] = [];
	const add = (piece: Piece, parent: number | null = null) => {
		entries.push({ piece, parent });
		return entries.length - 1;
	};
	for (const { line, text, id } of file.header) {
		add({ slug: id, kind: "header", title: line, text });
	}
	if (file.summary !== null && file.summary.trim() !== "") {
		add({ slug: file.summaryId, kind: "summary", text: file.summary });
	}
	for (const skill of file.skills) {
		add({
			slug: skill.id,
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
		});
		for (const bullet of experience.bullets) {
			add({ slug: bullet.id, kind: "bullet", text: bullet.text }, parent);
		}
	}
	for (const project of file.projects) {
		const parent = add({
			slug: project.id,
			kind: "project",
			title: project.title,
			text: project.text,
			link: project.link,
		});
		for (const bullet of project.bullets) {
			add({ slug: bullet.id, kind: "bullet", text: bullet.text }, parent);
		}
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
	const { skillsMinWeight } = sections;
	if (
		skillsMinWeight !== undefined &&
		(skillsMinWeight < MIN_WEIGHT || skillsMinWeight > MAX_WEIGHT)
	) {
		throw new CvInputError(
			`skillsMinWeight is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}.`,
		);
	}
}

/** The pool items of the pieces, added or found, in file order. */
async function poolItemsOf(pool: OpenPool, entries: Entry[]) {
	const items: PoolItem[] = [];
	for (const { piece, parent } of entries) {
		items.push(
			await pool.ensure({
				...piece,
				parentId: parent === null ? undefined : items[parent]?.id,
			}),
		);
	}
	return items;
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
			"A name is required to import the CV shape as a new version: it names the version the file makes. (target pool adds to the pool only.)",
		);
	}
	const pool = await openPool(db, now, author, options.archived === true);
	const entries = entriesOf(file);
	const items = await poolItemsOf(pool, entries);

	const created = await createVersion(
		db,
		// An orphan: no version it was copied from.
		{ name, itemIds: items.map((item) => item.id), withBullets: false },
		now,
		author,
	);
	const sections = sectionsOf(file);
	// The file is the first revision itself, so what it says is written into
	// that revision directly: it is no edit of Claude's to review.
	const [first] = await db
		.select({ id: cvRevisions.id })
		.from(cvRevisions)
		.where(eq(cvRevisions.versionId, created.id));
	if (!first) throw new Error("The CV revision was not stored.");
	if (Object.keys(sections).length > 0) {
		checkMinWeight(sections);
		await db
			.update(cvRevisions)
			.set(sections)
			.where(eq(cvRevisions.id, first.id));
	}

	// Where the file's link, period or weight is not the pool's, the version
	// keeps the file's as an edit.
	let changed = 0;
	for (const [index, entry] of entries.entries()) {
		const item = items[index] as PoolItem;
		const { piece } = entry;
		const edit: Partial<typeof cvRevisionItems.$inferInsert> = {};
		if (piece.link != null && piece.link !== item.link) {
			edit.overrideLink = piece.link;
		}
		if (piece.period != null && piece.period !== item.period) {
			edit.overridePeriod = piece.period;
		}
		if (piece.weight != null && piece.weight !== item.weight) {
			if (piece.weight < MIN_WEIGHT || piece.weight > MAX_WEIGHT) {
				throw new CvInputError(
					`The weight of ${item.title ?? "an item"} is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}.`,
				);
			}
			edit.overrideWeight = piece.weight;
		}
		if (Object.keys(edit).length === 0) continue;
		changed += 1;
		await db
			.update(cvRevisionItems)
			.set(edit)
			.where(
				and(
					eq(cvRevisionItems.revisionId, first.id),
					eq(cvRevisionItems.itemId, item.id),
				),
			);
	}
	const version = await getVersion(db, created.id);
	if (!version) throw new Error("The CV version was not stored.");
	return {
		...pool.counts(),
		entriesAdded: items.length,
		entriesChanged: changed,
		sectionTitlesSet: Object.keys(sections).length,
		version,
		revision: version.revision.number,
	};
}

async function importPool(
	db: Db,
	file: ParsedCv,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const pool = await openPool(
		db,
		now,
		options.author,
		options.archived === true,
	);
	await poolItemsOf(pool, entriesOf(file));
	return {
		...pool.counts(),
		entriesAdded: 0,
		entriesChanged: 0,
		sectionTitlesSet: 0,
		version: null,
		revision: null,
	};
}

/** What a piece says that differs from the content it is compared with. */
function differences(piece: Piece, content: Content): Partial<Content> {
	const diff: Partial<Content> = {};
	for (const field of CONTENT_FIELDS) {
		const given = piece[field];
		if (given === undefined || given === null) continue;
		const said = field === "weight" ? given : clean(given as string);
		if (said !== null && said !== content[field]) {
			Object.assign(diff, { [field]: said });
		}
	}
	return diff;
}

const REASON = "Imported from YAML.";

async function importIntoVersion(
	db: Db,
	file: ParsedCv,
	versionId: number,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const { author } = options;
	const current = await getVersion(db, versionId);
	if (!current) throw new CvNotFoundError(`No CV version ${versionId}.`);
	const rows = current.items;
	const pool = await openPool(db, now, author, options.archived === true);
	const entries = entriesOf(file);

	/** Where each piece of the file is: its entry in the version, its pool item, or neither yet. */
	const found: { row?: VersionItem; item?: PoolItem }[] = [];
	const inputs: VersionItemInput[] = [];
	let added = 0;
	let changed = 0;
	/** Pool items already queued to be added, so a piece said twice adds once. */
	const queued = new Set<number>();

	// Positions: the new entry goes right after the piece before it in the
	// file, among the entries with the same kind and parent.
	const positions = new Map<string, number[]>();
	const placed = new Map<string, number>();
	const groupOf = (
		kind: Kind,
		parent: { row?: VersionItem; item?: PoolItem },
	) =>
		`${kind}|${parent.row ? `r${parent.row.id}` : parent.item ? `p${parent.item.id}` : "top"}`;
	for (const row of rows) {
		const key = `${row.kind}|${row.parentId === null ? "top" : `r${row.parentId}`}`;
		positions.set(key, [...(positions.get(key) ?? []), row.position]);
	}

	for (const { piece, parent } of entries) {
		const above = parent === null ? undefined : found[parent];
		const topLevel = parent === null;
		// A bullet of an entry that exists only in the version cannot be a pool item.
		const parentIsOwn = above?.row !== undefined && above.item === undefined;
		const parentRowId = topLevel ? null : above?.row?.id;
		const parentItemId = topLevel ? null : above?.item?.id;

		let row: VersionItem | undefined;
		let item: PoolItem | undefined;
		if (piece.slug !== undefined) {
			row = rows.find((r) => r.kind === piece.kind && r.slug === piece.slug);
			if (row?.itemId != null) item = pool.byId(row.itemId);
			if (row === undefined) {
				const named = pool.bySlug(piece.slug);
				if (named?.kind === piece.kind) item = named;
			}
		}
		if (row === undefined && item === undefined) {
			if (parentRowId !== undefined) {
				row = rows.find(
					(r) =>
						r.kind === piece.kind &&
						r.parentId === parentRowId &&
						r.title === clean(piece.title) &&
						r.text === clean(piece.text),
				);
			}
			if (row?.itemId != null) item = pool.byId(row.itemId);
			if (row === undefined && !parentIsOwn && parentItemId !== undefined) {
				item = pool.find({ ...piece, parentId: parentItemId ?? undefined });
			}
		}
		const own = row === undefined && item === undefined && parentIsOwn;
		if (row === undefined && item === undefined && !own) {
			item = await pool.create({
				...piece,
				parentId: parentItemId ?? undefined,
			});
		} else if (item !== undefined) {
			pool.reuse(item);
		}
		if (row === undefined && item !== undefined) {
			const itemId = item.id;
			row = rows.find((r) => r.itemId === itemId);
		}
		found.push({ row, item });

		const group = groupOf(piece.kind, above ?? {});
		if (row !== undefined) {
			placed.set(group, row.position);
			const diff = differences(piece, row);
			if (Object.keys(diff).length > 0) {
				inputs.push({ id: row.id, reason: REASON, ...diff });
				changed += 1;
			}
			continue;
		}
		if (item !== undefined && queued.has(item.id)) continue;

		// A new entry: where it stands is right after the piece before it.
		const taken = positions.get(group) ?? [];
		const before = placed.get(group);
		const position =
			before === undefined
				? taken.length === 0
					? undefined
					: Math.min(...taken) - 1
				: taken.includes(before + 1)
					? before
					: before + 1;
		if (position !== undefined) {
			positions.set(group, [...taken, position]);
			placed.set(group, position);
		}
		if (item !== undefined) {
			queued.add(item.id);
			inputs.push({
				itemId: item.id,
				reason: REASON,
				...(options.archived === true ? { archived: true } : {}),
				...(position === undefined ? {} : { position }),
				...differences(piece, item),
			});
		} else {
			inputs.push({
				kind: piece.kind,
				parentId: above?.row?.id,
				reason: REASON,
				...(options.archived === true ? { archived: true } : {}),
				...(position === undefined ? {} : { position }),
				...differences(piece, {
					title: null,
					text: null,
					link: null,
					period: null,
					weight: null,
				}),
			});
		}
		added += 1;
	}

	// Section titles are Yuri's: an AI caller's file leaves them as they are.
	const sections = author === "yuri" ? sectionsOf(file) : {};
	checkMinWeight(sections);
	const titles = Object.fromEntries(
		Object.entries(sections).filter(
			([key, value]) =>
				current.revision[key as keyof typeof sections] !== value,
		),
	);
	const titlesSet = Object.keys(titles).length;
	const counts = pool.counts();
	if (inputs.length === 0 && titlesSet === 0) {
		return {
			...counts,
			entriesAdded: 0,
			entriesChanged: 0,
			sectionTitlesSet: 0,
			version: current,
			revision: null,
		};
	}

	const note = `import of YAML${options.fileName ? ` (${options.fileName})` : ""}`;
	const result = await setVersionItems(db, versionId, inputs, now, author, {
		newRevisionNote: note,
	});
	if (!result) throw new CvNotFoundError(`No CV version ${versionId}.`);
	if (titlesSet > 0) {
		await db
			.update(cvRevisions)
			.set(titles)
			.where(eq(cvRevisions.id, result.revision.id));
	}
	const version = await getVersion(db, versionId);
	if (!version) throw new Error("The CV version was not stored.");
	return {
		...counts,
		entriesAdded: added,
		entriesChanged: changed,
		sectionTitlesSet: titlesSet,
		version,
		revision: version.revision.number,
	};
}

async function importArchive(
	db: Db,
	file: ParsedArchive,
	options: ImportOptions,
	now: Date,
): Promise<Imported> {
	const pool = await openPool(
		db,
		now,
		options.author,
		options.archived === true,
	);
	for (const summary of file.summaries) {
		await pool.ensure({
			slug: summary.id,
			kind: "summary",
			title: summary.title,
			text: summary.text,
		});
	}
	for (const highlight of file.highlights) {
		await pool.ensure({
			slug: highlight.id,
			kind: "highlight",
			title: highlight.title,
			text: highlight.text,
		});
	}
	for (const group of file.bulletGroups) {
		const experience =
			pool.findExperience(group.role) ??
			(await pool.create({ kind: "experience", title: group.role }));
		for (const bullet of group.bullets) {
			await pool.ensure({
				slug: bullet.id,
				kind: "bullet",
				parentId: experience.id,
				text: bullet.text,
			});
		}
	}
	for (const project of file.projects) await addProject(pool, project);
	if (file.declined.length > 0) {
		const holder = await pool.ensure({
			kind: "experience",
			title: "Declined drafts",
			archived: true,
		});
		for (const draft of file.declined) {
			await pool.ensure({
				slug: draft.id,
				kind: "bullet",
				parentId: holder.id,
				text: draft.text,
				note: draft.why,
				archived: true,
			});
		}
	}
	return {
		...pool.counts(),
		entriesAdded: 0,
		entriesChanged: 0,
		sectionTitlesSet: 0,
		version: null,
		revision: null,
	};
}

/**
 * Reads YAML text in either shape and applies it to the `target`, in one
 * transaction. Throws `YamlError` for a file that cannot be read and the
 * errors of `pool.ts` for anything it cannot store. The CV shape as a new
 * version needs `name`; the archive shape only goes to the pool, so `version`
 * refuses it.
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
	if (file.shape === "archive" && target === "version") {
		throw new CvInputError(
			"The file is in the shape of cv_archive.yml, which only adds to the pool: import it with target pool.",
		);
	}
	return db.transaction((tx) => {
		if (file.shape === "archive") return importArchive(tx, file, options, now);
		if (target === "pool") return importPool(tx, file, options, now);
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
