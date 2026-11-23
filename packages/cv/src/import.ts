// Applies a parsed YAML file to the database. See "YAML" in
// docs/designs/submission-manager-sm3.md.
//
// A piece of the file is looked up in the pool by kind, parent, title and
// text; a missing one is added, so importing the same file twice adds nothing
// the second time. The CV shape then makes a version that picks the pieces in
// file order, with the file's link, period and weight as edits where the
// pool's differ. The archive shape only adds to the pool.

import {
	CvInputError,
	type Db,
	type ItemInput,
	type PoolItem,
	setItems,
} from "./pool.ts";
import { cvItems, type Kind } from "./tables.ts";
import {
	createVersion,
	type StoredVersion,
	setVersionItems,
	updateVersion,
	type VersionItemInput,
} from "./versions.ts";
import {
	type ParsedArchive,
	type ParsedCv,
	type ParsedProject,
	parseCvYaml,
} from "./yaml.ts";

export type Imported = {
	/** Pool items the file added. */
	itemsAdded: number;
	/** The version the CV shape made; null for the archive shape. */
	version: StoredVersion | null;
};

/** What the file says about one piece. */
type Piece = {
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

/** The pool while a file is applied: the items, found and added. */
async function openPool(db: Db, now: Date) {
	const items: PoolItem[] = await db.select().from(cvItems);
	let added = 0;

	const clean = (value: string | null | undefined) => {
		const trimmed = value?.trim();
		return trimmed === undefined || trimmed === "" ? null : trimmed;
	};

	/** The pool item that says the same thing, or a new one. */
	async function ensure(piece: Piece): Promise<PoolItem> {
		const found = items.find(
			(item) =>
				item.kind === piece.kind &&
				item.parentId === (piece.parentId ?? null) &&
				item.title === clean(piece.title) &&
				item.text === clean(piece.text),
		);
		if (found) return found;
		const input: ItemInput = {
			kind: piece.kind,
			parentId: piece.parentId ?? null,
			title: piece.title,
			text: piece.text,
			link: piece.link,
			period: piece.period,
			weight: piece.weight,
			note: piece.note,
			archived: piece.archived,
		};
		const [created] = await setItems(db, [input], now);
		if (!created) throw new Error("The CV item was not stored.");
		items.push(created);
		added += 1;
		return created;
	}

	return {
		ensure,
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
		added: () => added,
	};
}

type OpenPool = Awaited<ReturnType<typeof openPool>>;

async function addProject(pool: OpenPool, project: ParsedProject) {
	const item = await pool.ensure({
		kind: "project",
		title: project.title,
		text: project.text,
		link: project.link,
	});
	for (const bullet of project.bullets) {
		await pool.ensure({ kind: "bullet", parentId: item.id, text: bullet });
	}
	return item;
}

async function importCv(
	db: Db,
	file: ParsedCv,
	name: string | undefined,
	now: Date,
): Promise<Imported> {
	if (name === undefined || name.trim() === "") {
		throw new CvInputError(
			"A name is required to import the CV shape: it names the version the file makes.",
		);
	}
	const pool = await openPool(db, now);
	/** The pool item of each piece, with what the file says that may differ. */
	const picks: {
		item: PoolItem;
		link?: string | null;
		period?: string | null;
		weight?: number | null;
	}[] = [];

	for (const { line, text } of file.header) {
		picks.push({
			item: await pool.ensure({ kind: "header", title: line, text }),
		});
	}
	if (file.summary !== null && file.summary.trim() !== "") {
		picks.push({
			item: await pool.ensure({ kind: "summary", text: file.summary }),
		});
	}
	for (const skill of file.skills) {
		picks.push({
			item: await pool.ensure({
				kind: "skill",
				title: skill.title,
				weight: skill.weight,
			}),
			weight: skill.weight,
		});
	}
	for (const experience of file.experiences) {
		const item = await pool.ensure({
			kind: "experience",
			title: experience.title,
			text: experience.context,
			period: experience.period,
		});
		picks.push({ item, period: experience.period });
		for (const bullet of experience.bullets) {
			picks.push({
				item: await pool.ensure({
					kind: "bullet",
					parentId: item.id,
					text: bullet,
				}),
			});
		}
	}
	for (const project of file.projects) {
		const item = await addProject(pool, project);
		picks.push({ item, link: project.link });
		for (const bullet of project.bullets) {
			const found = await pool.ensure({
				kind: "bullet",
				parentId: item.id,
				text: bullet,
			});
			picks.push({ item: found });
		}
	}

	const created = await createVersion(
		db,
		{ name, itemIds: picks.map((pick) => pick.item.id), withBullets: false },
		now,
	);
	const sections = {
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
	let version: StoredVersion = created;
	if (Object.keys(sections).length > 0) {
		version = (await updateVersion(db, created.id, sections, now)) ?? version;
	}

	// Where the file's link, period or weight is not the pool's, the version
	// keeps the file's as an edit.
	const edits: VersionItemInput[] = [];
	for (const pick of picks) {
		const row = version.items.find((item) => item.itemId === pick.item.id);
		if (!row) continue;
		const edit: VersionItemInput = { id: row.id };
		for (const field of ["link", "period", "weight"] as const) {
			const wanted = pick[field];
			if (
				wanted !== undefined &&
				wanted !== null &&
				wanted !== pick.item[field]
			) {
				Object.assign(edit, { [field]: wanted });
			}
		}
		if (Object.keys(edit).length > 1) edits.push(edit);
	}
	if (edits.length > 0) {
		version = (await setVersionItems(db, version.id, edits, now)) ?? version;
	}
	return { itemsAdded: pool.added(), version };
}

async function importArchive(
	db: Db,
	file: ParsedArchive,
	now: Date,
): Promise<Imported> {
	const pool = await openPool(db, now);
	for (const summary of file.summaries) {
		await pool.ensure({
			kind: "summary",
			title: summary.title,
			text: summary.text,
		});
	}
	for (const highlight of file.highlights) {
		await pool.ensure({
			kind: "highlight",
			title: highlight.title,
			text: highlight.text,
		});
	}
	for (const group of file.bulletGroups) {
		const experience =
			pool.findExperience(group.role) ??
			(await pool.ensure({ kind: "experience", title: group.role }));
		for (const bullet of group.bullets) {
			await pool.ensure({
				kind: "bullet",
				parentId: experience.id,
				text: bullet,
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
				kind: "bullet",
				parentId: holder.id,
				text: draft.text,
				note: draft.why,
				archived: true,
			});
		}
	}
	return { itemsAdded: pool.added(), version: null };
}

/**
 * Reads YAML text in either shape and applies it, in one transaction. Throws
 * `YamlError` for a file that cannot be read and the errors of `pool.ts` for
 * anything it cannot store. The CV shape needs `name`.
 */
export async function importYaml(
	db: Db,
	source: string,
	options: { name?: string },
	now: Date,
): Promise<Imported> {
	const file = parseCvYaml(source);
	return db.transaction((tx) =>
		file.shape === "cv"
			? importCv(tx, file, options.name, now)
			: importArchive(tx, file, now),
	);
}
