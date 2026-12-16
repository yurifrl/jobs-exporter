import {
	AI_CALLERS,
	type CvAuthor,
	type CvItem,
	type CvVersion,
	type CvVersionSummary,
	type StartedBy,
} from "@exporter/contract";
import {
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	createVersion,
	deleteItem,
	deleteVersion,
	duplicateLibraryItem,
	exportToFile,
	exportYaml,
	getSnapshot,
	getSnapshotById,
	getVersion,
	importYaml,
	type LibraryItem,
	listItems,
	listTags,
	listVersions,
	renderHtml,
	renderText,
	reviewVersion,
	type StoredVersion,
	setItems,
	setPicks,
	toCv,
	updateVersion,
	type VersionSummary,
	YamlError,
} from "@exporter/cv";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

export type CvDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
};

function notFound(
	what: string,
	id: number | string,
): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No ${what} with ID ${id}` });
}

/** An AI caller (chat, MCP, an agent) writes as Claude; the page and the CLI as the user. */
const authorOf = (startedBy: StartedBy): CvAuthor =>
	AI_CALLERS.includes(startedBy) ? "claude" : "user";

function toItem(item: LibraryItem): CvItem {
	return {
		id: item.id,
		slug: item.slug,
		contentBy: item.contentBy,
		usedIn: item.usedIn,
		tags: item.tags,
		kind: item.kind,
		parentId: item.parentId,
		title: item.title,
		text: item.text,
		link: item.link,
		period: item.period,
		weight: item.weight,
		position: item.position,
		note: item.note,
		createdAt: item.createdAt.toISOString(),
		updatedAt: item.updatedAt.toISOString(),
	};
}

export function toVersion(version: StoredVersion): CvVersion {
	return {
		id: version.id,
		name: version.name,
		submissionId: version.submissionId,
		brief: version.brief,
		fromVersionId: version.fromVersionId,
		fromVersionName: version.fromVersionName,
		createdBy: version.createdBy,
		template: version.template,
		needsApproval: version.needsApproval,
		pending: version.pending,
		snapshot:
			version.snapshot === null
				? null
				: {
						id: version.snapshot.id,
						number: version.snapshot.number,
						frozenAt: version.snapshot.frozenAt.toISOString(),
						note: version.snapshot.note,
					},
		skillsTitle: version.skillsTitle,
		skillsMinWeight: version.skillsMinWeight,
		projectsTitle: version.projectsTitle,
		experienceTitle: version.experienceTitle,
		exportPath: version.exportPath,
		createdAt: version.createdAt.toISOString(),
		updatedAt: version.updatedAt.toISOString(),
		items: version.items,
	};
}

function toSummary(version: VersionSummary): CvVersionSummary {
	return {
		...version,
		sentAt: version.sentAt?.toISOString() ?? null,
		updatedAt: version.updatedAt.toISOString(),
	};
}

/** Turns what the package refuses into the API's errors. */
async function mapped<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof CvNotFoundError) {
			throw new ORPCError("NOT_FOUND", { message: error.message });
		}
		if (error instanceof CvConflictError) {
			throw new ORPCError("CONFLICT", { message: error.message });
		}
		if (error instanceof CvInputError || error instanceof YamlError) {
			throw new ORPCError("BAD_REQUEST", { message: error.message });
		}
		throw error;
	}
}

export function cvRouter({ db, now }: CvDeps) {
	/** The CV, or a snapshot of it (by number), or the NOT_FOUND for it. */
	async function load(id: number, snapshot?: number): Promise<StoredVersion> {
		const version =
			snapshot === undefined
				? await getVersion(db, id)
				: await getSnapshot(db, id, snapshot);
		if (!version) {
			throw new ORPCError("NOT_FOUND", {
				message:
					snapshot === undefined
						? `No CV with ID ${id}`
						: `No snapshot ${snapshot} of CV ${id}`,
			});
		}
		return version;
	}

	/** What a render reads: a CV, a snapshot of it, or a snapshot by its ID. */
	async function loadForRender(input: {
		id?: number;
		snapshot?: number;
		snapshotId?: number;
	}) {
		if (input.snapshotId !== undefined) {
			const found = await getSnapshotById(db, input.snapshotId);
			if (!found) {
				throw new ORPCError("NOT_FOUND", {
					message: `No snapshot with ID ${input.snapshotId}`,
				});
			}
			return found;
		}
		return load(input.id as number, input.snapshot);
	}

	async function checkSubmission(id: number | null | undefined) {
		if (typeof id !== "number") return;
		const [found] = await db
			.select({ id: submissions.id })
			.from(submissions)
			.where(eq(submissions.id, id));
		if (!found) throw notFound("submission", id);
	}

	return {
		listItems: os.cv.listItems.handler(({ input }) =>
			mapped(async () => ({
				items: (
					await listItems(db, {
						kind: input.kind,
						notInVersionId: input.notInVersionId,
						tag: input.tag,
					})
				).map(toItem),
			})),
		),

		listTags: os.cv.listTags.handler(async () => ({
			tags: await listTags(db),
		})),

		setItems: os.cv.setItems.handler(({ input, context }) =>
			mapped(async () => ({
				items: (
					await setItems(db, input.items, now(), authorOf(context.startedBy))
				).map(toItem),
			})),
		),

		duplicateItem: os.cv.duplicateItem.handler(({ input, context }) =>
			mapped(async () => {
				const made = await duplicateLibraryItem(
					db,
					input,
					now(),
					authorOf(context.startedBy),
				);
				return {
					item: toItem(made.item),
					version: made.version === null ? null : toVersion(made.version),
				};
			}),
		),

		deleteItem: os.cv.deleteItem.handler(({ input }) =>
			mapped(async () => {
				if (!(await deleteItem(db, input.id))) {
					throw notFound("CV item", input.id);
				}
				return {};
			}),
		),

		listVersions: os.cv.listVersions.handler(async () => ({
			versions: (await listVersions(db)).map(toSummary),
		})),

		getVersion: os.cv.getVersion.handler(async ({ input }) =>
			toVersion(await load(input.id, input.snapshot)),
		),

		createVersion: os.cv.createVersion.handler(({ input, context }) =>
			mapped(async () => {
				await checkSubmission(input.submissionId);
				return toVersion(
					await createVersion(
						db,
						{
							name: input.name,
							fromVersionId: input.fromVersionId,
							itemIds: input.itemIds,
							withBullets: input.withBullets !== "no",
							submissionId: input.submissionId,
							brief: input.brief,
							reason: input.reason,
						},
						now(),
						authorOf(context.startedBy),
					),
				);
			}),
		),

		updateVersion: os.cv.updateVersion.handler(({ input, context }) =>
			mapped(async () => {
				const { id, ...changes } = input;
				await checkSubmission(changes.submissionId);
				const updated = await updateVersion(
					db,
					id,
					changes,
					now(),
					authorOf(context.startedBy),
				);
				if (!updated) throw notFound("CV", id);
				return toVersion(updated);
			}),
		),

		// What was sent stays: the snapshots outlive the CV.
		deleteVersion: os.cv.deleteVersion.handler(async ({ input }) => {
			if (!(await deleteVersion(db, input.id))) {
				throw notFound("CV", input.id);
			}
			return {};
		}),

		setPicks: os.cv.setPicks.handler(({ input, context }) =>
			mapped(async () => {
				const version = await setPicks(
					db,
					input.id,
					{
						add: input.add?.map((entry) => ({
							item: entry.item,
							after: entry.after,
							withBullets: entry.withBullets === "yes",
						})),
						remove: input.remove,
						order: input.order,
						reason: input.reason,
					},
					now(),
					authorOf(context.startedBy),
				);
				if (!version) throw notFound("CV", input.id);
				return toVersion(version);
			}),
		),

		// Only the user decides (the operation is `attendedOnly`).
		review: os.cv.review.handler(({ input }) =>
			mapped(async () => {
				const decided = await reviewVersion(
					db,
					input.id,
					input.decisions === undefined
						? { all: "accept" }
						: { decisions: input.decisions },
					now(),
				);
				if (!decided) throw notFound("CV", input.id);
				return toVersion(decided);
			}),
		),

		exportYaml: os.cv.exportYaml.handler(async ({ input }) => ({
			text: exportYaml(await load(input.id, input.snapshot), {
				withIds: input.withIds === "yes",
			}),
		})),

		// Writes a file on this machine, at a path from the request: the page and
		// the CLI only (the operation is `attendedOnly`).
		exportToFile: os.cv.exportToFile.handler(({ input }) =>
			mapped(() =>
				exportToFile(db, input.id, {
					path: input.path,
					write: input.write !== "no",
				}),
			),
		),

		importYaml: os.cv.importYaml.handler(({ input, context }) =>
			mapped(async () => {
				const { version, ...counts } = await importYaml(
					db,
					input.text,
					{
						name: input.name,
						target: input.target,
						versionId: input.versionId,
						fileName: input.fileName,
						author: authorOf(context.startedBy),
					},
					now(),
				);
				return {
					...counts,
					version: version === null ? null : toVersion(version),
				};
			}),
		),

		html: os.cv.html.handler(async ({ input }) => {
			const source = await loadForRender(input);
			return {
				text: renderHtml(toCv(source), input.template ?? source.template),
			};
		}),

		text: os.cv.text.handler(async ({ input }) => ({
			text: renderText(toCv(await loadForRender(input))),
		})),
	};
}
