import {
	AI_CALLERS,
	type CvAuthor,
	type CvItem,
	type CvRevision,
	type CvVersion,
	type CvVersionSummary,
	type StartedBy,
} from "@exporter/contract";
import {
	addRestOfPool,
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	compareRevisions,
	createVersion,
	deleteItem,
	deleteVersion,
	exportYaml,
	getVersion,
	importYaml,
	listItems,
	listVersions,
	merge,
	mergeDistances,
	type PoolItem,
	type RevisionInfo,
	refreshVersion,
	removeVersionItem,
	renderHtml,
	renderText,
	restoreRevision,
	reviewVersion,
	revisionIds,
	type StoredVersion,
	setItems,
	setVersionItems,
	toCv,
	updateVersion,
	usedInCounts,
	type VersionSummary,
	YamlError,
} from "@exporter/cv";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq, inArray } from "drizzle-orm";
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

/** An AI caller (chat, MCP, an agent) writes as Claude; the page and the CLI as Yuri. */
const authorOf = (startedBy: StartedBy): CvAuthor =>
	AI_CALLERS.includes(startedBy) ? "claude" : "yuri";

function toItem(item: PoolItem, usedIn: number): CvItem {
	return {
		id: item.id,
		slug: item.slug,
		contentBy: item.contentBy,
		usedIn,
		kind: item.kind,
		parentId: item.parentId,
		title: item.title,
		text: item.text,
		link: item.link,
		period: item.period,
		weight: item.weight,
		position: item.position,
		note: item.note,
		archived: item.archived,
		createdAt: item.createdAt.toISOString(),
		updatedAt: item.updatedAt.toISOString(),
	};
}

function toRevisionInfo(revision: RevisionInfo): CvRevision {
	return {
		id: revision.id,
		number: revision.number,
		frozen: revision.frozen,
		frozenAt: revision.frozenAt?.toISOString() ?? null,
		note: revision.note,
		skillsTitle: revision.skillsTitle,
		skillsMinWeight: revision.skillsMinWeight,
		projectsTitle: revision.projectsTitle,
		experienceTitle: revision.experienceTitle,
		author: revision.author,
		createdAt: revision.createdAt.toISOString(),
	};
}

export function toVersion(version: StoredVersion): CvVersion {
	const { revision } = version;
	return {
		id: version.id,
		name: version.name,
		submissionId: version.submissionId,
		brief: version.brief,
		pending: version.pending,
		fromVersionId: version.fromVersionId,
		fromVersionName: version.fromVersionName,
		fromRevisionNumber: version.fromRevisionNumber,
		createdBy: version.createdBy,
		revision: toRevisionInfo(revision),
		revisions: version.revisions.map((r) => ({
			id: r.id,
			number: r.number,
			frozen: r.frozen,
			note: r.note,
			author: r.author,
			counts: r.counts,
			merge: r.merge,
			createdAt: r.createdAt.toISOString(),
		})),
		items: version.items,
		...(version.pool === undefined ? {} : { pool: version.pool }),
	};
}

function toSummary(
	version: VersionSummary,
	distance?: { behindParent: number; aheadOfParent: number },
): CvVersionSummary {
	return {
		...version,
		behindParent: distance?.behindParent ?? null,
		aheadOfParent: distance?.aheadOfParent ?? null,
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
	/** The version, or the NOT_FOUND for it (and the revision asked for). */
	async function load(
		id: number,
		revision?: number,
		withPool = false,
	): Promise<StoredVersion> {
		const version = await getVersion(db, id, revision, { withPool });
		if (!version) {
			throw new ORPCError("NOT_FOUND", {
				message:
					revision === undefined
						? `No CV version with ID ${id}`
						: `No revision ${revision} of CV version ${id}`,
			});
		}
		return version;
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
		listItems: os.cv.listItems.handler(async ({ input }) => ({
			items: (
				await listItems(db, { kind: input.kind, archived: input.archived })
			).map((item) => toItem(item, item.usedIn)),
		})),

		setItems: os.cv.setItems.handler(({ input, context }) =>
			mapped(async () => {
				const items = await setItems(
					db,
					input.items,
					now(),
					authorOf(context.startedBy),
				);
				const used = await usedInCounts(
					db,
					items.map((item) => item.id),
				);
				return {
					items: items.map((item) => toItem(item, used.get(item.id) ?? 0)),
				};
			}),
		),

		deleteItem: os.cv.deleteItem.handler(async ({ input }) => {
			if (!(await deleteItem(db, input.id))) {
				throw notFound("CV item", input.id);
			}
			return {};
		}),

		listVersions: os.cv.listVersions.handler(async () => {
			const distances = await mergeDistances(db);
			return {
				versions: (await listVersions(db)).map((version) =>
					toSummary(version, distances.get(version.id)),
				),
			};
		}),

		getVersion: os.cv.getVersion.handler(async ({ input }) =>
			toVersion(await load(input.id, input.revision, input.withPool === "yes")),
		),

		compare: os.cv.compare.handler(({ input }) =>
			mapped(async () => {
				const result = await compareRevisions(db, input.id, {
					revision: input.revision,
					withRevision: input.withRevision,
					withVersionId: input.withVersionId,
				});
				const side = (s: typeof result.shown) => ({
					versionId: s.versionId,
					versionName: s.versionName,
					revision: toRevisionInfo(s.revision),
				});
				return {
					shown: side(result.shown),
					other: side(result.other),
					entries: result.entries,
					counts: result.counts,
				};
			}),
		),

		createVersion: os.cv.createVersion.handler(({ input, context }) =>
			mapped(async () => {
				await checkSubmission(input.submissionId);
				return toVersion(
					await createVersion(db, input, now(), authorOf(context.startedBy)),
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
				if (!updated) throw notFound("CV version", id);
				return toVersion(updated);
			}),
		),

		deleteVersion: os.cv.deleteVersion.handler(async ({ input }) => {
			await load(input.id);
			const revisions = await revisionIds(db, input.id);
			const attached = await db
				.select({
					id: submissions.id,
					title: submissions.title,
					companyName: submissions.companyName,
				})
				.from(submissions)
				.where(inArray(submissions.cvRevisionId, revisions));
			if (attached.length > 0) {
				throw new ORPCError("CONFLICT", {
					message: `CV version ${input.id} is attached to ${attached
						.map((s) => `submission ${s.id} (${s.title}, ${s.companyName})`)
						.join(", ")}; detach it first`,
				});
			}
			await deleteVersion(db, input.id);
			return {};
		}),

		setVersionItems: os.cv.setVersionItems.handler(({ input, context }) =>
			mapped(async () => {
				const version = await setVersionItems(
					db,
					input.id,
					input.items,
					now(),
					authorOf(context.startedBy),
				);
				if (!version) throw notFound("CV version", input.id);
				return toVersion(version);
			}),
		),

		removeVersionItem: os.cv.removeVersionItem.handler(
			async ({ input, context }) => {
				const version = await removeVersionItem(
					db,
					input.id,
					input.itemId,
					now(),
					authorOf(context.startedBy),
					input.reason,
				);
				if (!version) {
					throw new ORPCError("NOT_FOUND", {
						message: `No CV version ${input.id} with item ${input.itemId} in its newest revision`,
					});
				}
				return toVersion(version);
			},
		),

		refreshVersion: os.cv.refreshVersion.handler(async ({ input, context }) => {
			const result = await refreshVersion(
				db,
				input.id,
				now(),
				authorOf(context.startedBy),
			);
			if (!result) throw notFound("CV version", input.id);
			return {
				version: toVersion(result.version),
				refreshed: result.refreshed,
				changedUnderOverride: result.changedUnderOverride,
			};
		}),

		// Only Yuri decides (the operation is `attendedOnly`), so the decision is
		// always his: the first one on a revision of Claude's makes a revision of
		// his.
		review: os.cv.review.handler(({ input }) =>
			mapped(async () => {
				const decided = await reviewVersion(
					db,
					input.id,
					input.decisions === undefined
						? { all: "accept" }
						: { decisions: input.decisions },
					now(),
					"yuri",
				);
				if (!decided) throw notFound("CV version", input.id);
				return toVersion(decided);
			}),
		),

		restoreRevision: os.cv.restoreRevision.handler(({ input, context }) =>
			mapped(async () => {
				// The version and the revision asked for must exist: a clear message.
				await load(input.id, input.revision);
				const restored = await restoreRevision(
					db,
					input.id,
					input.revision,
					now(),
					authorOf(context.startedBy),
				);
				if (!restored) throw notFound("CV version", input.id);
				return toVersion(restored);
			}),
		),

		// Open to every caller: an AI's merge lands as pending changes like its
		// other edits, and only Yuri accepts them (`cv.review`).
		merge: os.cv.merge.handler(({ input, context }) =>
			mapped(async () => {
				const result = await merge(
					db,
					{
						targetVersionId: input.id,
						sourceVersionId: input.fromVersionId,
						dryRun: input.dryRun === "yes",
					},
					now(),
					authorOf(context.startedBy),
				);
				const { targetVersionId, targetVersionName, ...rest } = result;
				return {
					versionId: targetVersionId,
					versionName: targetVersionName,
					...rest,
				};
			}),
		),

		// Open to every caller: an AI's entries are pending "added" changes.
		addRestOfPool: os.cv.addRestOfPool.handler(({ input, context }) =>
			mapped(async () => {
				const done = await addRestOfPool(
					db,
					input.id,
					now(),
					authorOf(context.startedBy),
				);
				if (!done) throw notFound("CV version", input.id);
				return { version: toVersion(done.version), added: done.added };
			}),
		),

		exportYaml: os.cv.exportYaml.handler(async ({ input }) => {
			const withIds = input.withIds === "yes";
			const version = await load(input.id, input.revision);
			// The notes of the pool items are written with the ids, to read back.
			const notes = withIds
				? new Map(
						(await listItems(db, { archived: "all" })).flatMap((item) =>
							item.note ? [[item.id, item.note] as const] : [],
						),
					)
				: undefined;
			return { text: exportYaml(version, { withIds, notes }) };
		}),

		importYaml: os.cv.importYaml.handler(({ input, context }) =>
			mapped(async () => {
				const { version, ...counts } = await importYaml(
					db,
					input.text,
					{
						name: input.name,
						target: input.target,
						versionId: input.versionId,
						archived: input.archived === "yes",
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

		html: os.cv.html.handler(async ({ input }) => ({
			text: renderHtml(
				toCv(await load(input.id, input.revision)),
				input.template,
			),
		})),

		text: os.cv.text.handler(async ({ input }) => ({
			text: renderText(toCv(await load(input.id, input.revision))),
		})),
	};
}
