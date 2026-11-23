// Applies a parsed YAML file to the database. See "YAML" in
// docs/designs/submission-manager-sm3.md.
//
// A piece of the file is looked up in the pool by kind, parent, title and
// text; a missing one is added, so importing the same file twice adds nothing
// the second time. The CV shape then makes a version that picks the pieces in
// file order, with the file's link, period and weight as edits where the
// pool's differ. The archive shape only adds to the pool.

import { and, eq } from "drizzle-orm";
import {
	CvConflictError,
	CvInputError,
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
import { createVersion, getVersion, type StoredVersion } from "./versions.ts";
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

/** The pool while a file is applied: the items, found and added. */
async function openPool(db: Db, now: Date, author: Author) {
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
			slug: piece.slug,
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
		// An id of the file that another item already has is not worth failing
		// the import for: the new item gets a generated one.
		const [created] = await setItems(db, [input], now, author).catch(
			(error) => {
				if (error instanceof CvConflictError && input.slug !== undefined) {
					return setItems(db, [{ ...input, slug: undefined }], now, author);
				}
				throw error;
			},
		);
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

async function importCv(
	db: Db,
	file: ParsedCv,
	name: string | undefined,
	now: Date,
	author: Author,
): Promise<Imported> {
	if (name === undefined || name.trim() === "") {
		throw new CvInputError(
			"A name is required to import the CV shape: it names the version the file makes.",
		);
	}
	const pool = await openPool(db, now, author);
	/** The pool item of each piece, with what the file says that may differ. */
	const picks: {
		item: PoolItem;
		link?: string | null;
		period?: string | null;
		weight?: number | null;
	}[] = [];

	for (const { line, text, id } of file.header) {
		picks.push({
			item: await pool.ensure({ slug: id, kind: "header", title: line, text }),
		});
	}
	if (file.summary !== null && file.summary.trim() !== "") {
		picks.push({
			item: await pool.ensure({
				slug: file.summaryId,
				kind: "summary",
				text: file.summary,
			}),
		});
	}
	for (const skill of file.skills) {
		picks.push({
			item: await pool.ensure({
				slug: skill.id,
				kind: "skill",
				title: skill.title,
				weight: skill.weight,
			}),
			weight: skill.weight,
		});
	}
	for (const experience of file.experiences) {
		const item = await pool.ensure({
			slug: experience.id,
			kind: "experience",
			title: experience.title,
			text: experience.context,
			period: experience.period,
		});
		picks.push({ item, period: experience.period });
		for (const bullet of experience.bullets) {
			picks.push({
				item: await pool.ensure({
					slug: bullet.id,
					kind: "bullet",
					parentId: item.id,
					text: bullet.text,
				}),
			});
		}
	}
	for (const project of file.projects) {
		const item = await addProject(pool, project);
		picks.push({ item, link: project.link });
		for (const bullet of project.bullets) {
			const found = await pool.ensure({
				slug: bullet.id,
				kind: "bullet",
				parentId: item.id,
				text: bullet.text,
			});
			picks.push({ item: found });
		}
	}

	const created = await createVersion(
		db,
		{ name, itemIds: picks.map((pick) => pick.item.id), withBullets: false },
		now,
		author,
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
	// The file is the first revision itself, so what it says is written into
	// that revision directly: it is no edit of Claude's to review.
	const [first] = await db
		.select({ id: cvRevisions.id })
		.from(cvRevisions)
		.where(eq(cvRevisions.versionId, created.id));
	if (!first) throw new Error("The CV revision was not stored.");
	if (Object.keys(sections).length > 0) {
		const { skillsMinWeight } = sections;
		if (
			skillsMinWeight !== undefined &&
			(skillsMinWeight < MIN_WEIGHT || skillsMinWeight > MAX_WEIGHT)
		) {
			throw new CvInputError(
				`skillsMinWeight is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}.`,
			);
		}
		await db
			.update(cvRevisions)
			.set(sections)
			.where(eq(cvRevisions.id, first.id));
	}

	// Where the file's link, period or weight is not the pool's, the version
	// keeps the file's as an edit.
	for (const pick of picks) {
		const edit: Partial<typeof cvRevisionItems.$inferInsert> = {};
		if (pick.link != null && pick.link !== pick.item.link) {
			edit.overrideLink = pick.link;
		}
		if (pick.period != null && pick.period !== pick.item.period) {
			edit.overridePeriod = pick.period;
		}
		if (pick.weight != null && pick.weight !== pick.item.weight) {
			if (pick.weight < MIN_WEIGHT || pick.weight > MAX_WEIGHT) {
				throw new CvInputError(
					`The weight of ${pick.item.title ?? "an item"} is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}.`,
				);
			}
			edit.overrideWeight = pick.weight;
		}
		if (Object.keys(edit).length === 0) continue;
		await db
			.update(cvRevisionItems)
			.set(edit)
			.where(
				and(
					eq(cvRevisionItems.revisionId, first.id),
					eq(cvRevisionItems.itemId, pick.item.id),
				),
			);
	}
	const version = await getVersion(db, created.id);
	if (!version) throw new Error("The CV version was not stored.");
	return { itemsAdded: pool.added(), version };
}

async function importArchive(
	db: Db,
	file: ParsedArchive,
	now: Date,
	author: Author,
): Promise<Imported> {
	const pool = await openPool(db, now, author);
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
			(await pool.ensure({ kind: "experience", title: group.role }));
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
	options: { name?: string; author: Author },
	now: Date,
): Promise<Imported> {
	const file = parseCvYaml(source);
	return db.transaction((tx) =>
		file.shape === "cv"
			? importCv(tx, file, options.name, now, options.author)
			: importArchive(tx, file, now, options.author),
	);
}
